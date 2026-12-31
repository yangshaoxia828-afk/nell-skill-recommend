#!/usr/bin/env node
/**
 * skill-scan.mjs — 多数据源 skill 搜索聚合器
 *
 * 用法：node skill-scan.mjs <关键词...> [选项]
 *
 * 选项：
 *   --no-browser        跳过浏览器层（3 个 SPA 站点）
 *   --curate            只输出「最终推荐清单」及后续分档 / 评测
 *   --audit             在 curate 之后跑 skills.sh 五家审计 + 人工口碑 + 综合推荐 TOP10
 *   --linkly-refresh    强制重拉 Linkly 全部 CSV（默认优先读本地缓存）
 *   --json <file>       写入结构化 JSON
 *   --md <file>         写入 Markdown
 *   --html <file>       写入可视化网页（需同时加 --audit）
 *
 * 数据源分层：
 *   API 层    skills.sh（搜索 + 审计 + 五家明细）/ ClawHub / KillerSkills /
 *             Linkly 跨源 CSV / GitHub API（star、SKILL.md 描述）
 *   口碑层    GitHub 仓库 / ClawHub 站内 / SkillsReview
 *   浏览器层  Skill Leaderboard / TopRank Skills / LobeHub（均为 SPA）
 *
 * 处理流水线：
 *   search* → curate（合并去重分档） → audit（五家审计 + 综合分） → reputation（口碑 + TOP10 综合推荐）
 *
 * 输出：终端 Markdown + 可选 JSON / Markdown 文件
 */

import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

const require = createRequire(process.env.SKILL_SCAN_NODE_MODULES || '/opt/homebrew/lib/node_modules/');
const CACHE_DIR = join(process.env.HOME, '.cache', 'skill-scan');

/* ───────────────────────── 参数 ───────────────────────── */

const argv = process.argv.slice(2);
const FLAGS = new Set();
const POS = [];
const VALFLAGS = new Set(['--json', '--md', '--html']);
let JSON_OUT = null;
let MD_OUT = null;
let HTML_OUT = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { POS.push(a); continue; }
  FLAGS.add(a);
  if (VALFLAGS.has(a)) {
    const v = argv[++i];
    if (a === '--json') JSON_OUT = v;
    else if (a === '--html') HTML_OUT = v;
    else MD_OUT = v;
  }
}
const KEYWORDS = POS.length ? POS : ['upwork'];
const USE_BROWSER = !FLAGS.has('--no-browser');
const FORCE_LINKLY = FLAGS.has('--linkly-refresh');
const CURATE_ONLY = FLAGS.has('--curate');
const AUDIT = FLAGS.has('--audit');

/* ───────────────────────── 工具 ───────────────────────── */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 skill-scan/1.0';

const GH_TOKEN = process.env.GITHUB_TOKEN || '';

async function getJSON(url, { timeout = 30000 } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  const headers = { 'User-Agent': UA, Accept: 'application/json,text/html,*/*' };
  // GitHub 未认证只有 60 次/小时，配了 token 则是 5000 次/小时
  if (GH_TOKEN && url.includes('api.github.com')) {
    headers.Authorization = `Bearer ${GH_TOKEN}`;
    headers['X-GitHub-Api-Version'] = '2022-11-28';
  }
  try {
    const r = await fetch(url, { signal: ctl.signal, headers });
    const text = await r.text();
    if (!r.ok) {
      if (r.status === 403 && /rate limit/i.test(text)) {
        const err = new Error('GitHub API 限流（未认证 60 次/小时）。设置 GITHUB_TOKEN 环境变量可提升到 5000 次/小时');
        err.rateLimited = true;
        throw err;
      }
      return null;
    }
    try { return JSON.parse(text); } catch { return text; }
  } catch (e) {
    if (e.rateLimited) throw e;
    return null;
  }
}

async function getText(url, { timeout = 30000 } = {}) {
  const j = await getJSON(url, { timeout });
  return typeof j === 'string' ? j : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cachePath(key) {
  mkdirSync(CACHE_DIR, { recursive: true });
  return join(CACHE_DIR, key);
}
function cacheRead(key, maxAgeH = 24) {
  const p = cachePath(key);
  if (!existsSync(p)) return null;
  const age = (Date.now() - Date.parse(require('node:fs').statSync(p).mtimeMs)) / 36e5;
  return age > maxAgeH ? null : readFileSync(p, 'utf8');
}
function cacheWrite(key, data) {
  try { writeFileSync(cachePath(key), data); } catch { /* ignore */ }
}
/** 列出缓存目录里所有匹配前缀的文件，返回 [{file, date, content}] */
function cacheList(prefix) {
  const out = [];
  try {
    const dir = CACHE_DIR;
    const files = readdirSync(dir).filter((f) => f.startsWith(prefix)).sort();
    for (const f of files) {
      const m = f.match(/(\d{4}-\d{2}-\d{2})/);
      out.push({ file: f, date: m ? m[1] : '未知', content: readFileSync(join(dir, f), 'utf8') });
    }
  } catch { /* ignore */ }
  return out;
}

/* ───────────────────────── 源 1：skills.sh ───────────────────────── */

async function searchSkillsSh(kw) {
  const out = { source: 'skills.sh', items: [], note: '' };
  const d = await getJSON(`https://skills.sh/api/search?q=${encodeURIComponent(kw)}`);
  if (!d || !Array.isArray(d.skills)) { out.note = '搜索 API 无响应'; return out; }

  const skills = d.skills.slice(0, 40);
  // 按 repo 分组批量查审计评分（API 支持逗号分隔多个 slug）
  const bySource = new Map();
  for (const s of skills) {
    if (!bySource.has(s.source)) bySource.set(s.source, []);
    bySource.get(s.source).push(s.skillId);
  }
  const audit = new Map();
  for (const [src, ids] of bySource) {
    const a = await getJSON(
      `https://www.skills.sh/tele/audit?source=${encodeURIComponent(src)}&skills=${encodeURIComponent(ids.join(','))}`
    );
    if (a && typeof a === 'object') {
      for (const id of ids) audit.set(`${src}/${id}`, a[id] || {});
    }
  }

  for (const s of skills) {
    const a = audit.get(`${s.source}/${s.skillId}`) || {};
    const ath = a.ath?.risk ?? '?';
    const sock = a.socket?.risk ?? '?';
    const snyk = a.snyk?.risk ?? '?';
    out.items.push({
      name: s.skillId,
      repo: s.source,
      installs: s.installs ?? 0,
      score: { gen: ath, socket: sock, snyk },
      link: `https://skills.sh/${s.source}/${s.skillId}`,
    });
  }
  out.note = `命中 ${d.count}，取前 ${skills.length}；评分来自 Gen/Socket/Snyk`;
  return out;
}

/* ───────────────────────── 源 2：ClawHub ───────────────────────── */

async function searchClawHub(kw) {
  const out = { source: 'ClawHub', items: [], note: '' };
  const d = await getJSON(`https://clawhub.ai/api/search?q=${encodeURIComponent(kw)}&limit=50`);
  if (!d || !Array.isArray(d.results)) { out.note = '搜索 API 无响应'; return out; }
  for (const r of d.results) {
    const tr = r.trust || {};
    const trustBits = [
      tr.clawHubVerdict ? `verdict=${tr.clawHubVerdict}` : 'verdict=无',
      tr.installability ? `可安装=${tr.installability}` : null,
      tr.upstreamScanners ? `上游扫描=${tr.upstreamScanners}` : '上游扫描=无',
    ].filter(Boolean).join(' / ');
    out.items.push({
      name: r.slug,
      repo: r.ownerHandle ? `${r.ownerHandle}/${r.slug}` : (r.publisher || '?'),
      installs: r.downloads ?? r.metrics?.rolling60DayInstalls ?? 0,
      score: { clawhub: trustBits },
      summary: (r.summary || '').slice(0, 110),
      link: `https://clawhub.ai${r.canonicalUrl || ''}`,
    });
  }
  out.note = `命中 ${d.results.length}（API 单次上限内）`;
  return out;
}

/* ───────────────────────── 源 3：KillerSkills ───────────────────────── */

async function searchKillerSkills(kw) {
  const out = { source: 'KillerSkills', items: [], note: '' };
  const html = await getText(`https://killerskills.ai/skills/clawhub?q=${encodeURIComponent(kw)}`);
  if (!html) { out.note = '页面无响应'; return out; }

  const trs = html.match(/<tr\b[\s\S]*?<\/tr>/g) || [];
  const strip = (s) => s.replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, ' ').replace(/\s+/g, ' ').trim();
  for (const tr of trs) {
    const m = tr.match(/<a[^>]*href="(\/skills\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/);
    if (!m) continue;
    const tds = (tr.match(/<td[^>]*>[\s\S]*?<\/td>/g) || []).map(strip);
    if (tds.length < 7) continue;
    const pub = (tr.match(/href="\/publishers\/([^"]+)"/) || [])[1] || '';
    const verdict = (tr.match(/>(Verified|Unverified|Risky|Unknown|Malicious)<\/span>/) || [])[1] || '';
    out.items.push({
      name: strip(m[2]),
      repo: pub,
      installs: tds[3],
      score: { killerskills: tds[5], verdict: verdict || tds[6] },
      desc: `${tds[4]} · ${tds[7] || ''}`,
      link: `https://killerskills.ai${m[1]}`,
    });
  }
  const total = html.match(/of\s+([\d,]+)\s+for\s+/i);
  out.note = total ? `命中 ${total[1]}` : `抓到 ${out.items.length} 条`;
  return out;
}

/* ───────────────────────── 源 4：Linkly 跨源 CSV ───────────────────────── */

async function searchLinkly(kw) {
  const out = { source: 'Linkly 跨源数据', items: [], note: '' };
  const kwl = kw.toLowerCase();
  const csvs = new Map();   // file -> csv
  let date = '缓存';

  // 优先用本地缓存（不限 24h，GitHub 限流时也能跑），避免每次都打 GitHub API
  if (!FORCE_LINKLY) {
    for (const hit of cacheList('linkly-')) {
      const f = hit.file.replace(/^linkly-\d{4}-\d{2}-\d{2}-/, '');
      csvs.set(f, hit.content);
      date = hit.date;
    }
  }

  if (!csvs.size) {
    try {
      const tree = await getJSON('https://api.github.com/repos/LinklyAI/best-skills/git/trees/HEAD?recursive=1');
      if (!tree || !tree.tree) { out.note = '取仓库树失败'; return out; }
      const dates = [...new Set(tree.tree
        .map((t) => (t.path.match(/^data\/(\d{4}-\d{2}-\d{2})\//) || [])[1])
        .filter(Boolean))].sort();
      if (!dates.length) { out.note = '无数据日期'; return out; }
      date = dates[dates.length - 1];
      // 拉该日期目录下全部 CSV（跨源聚合，7~12 个源）
      const csvPaths = tree.tree
        .map((t) => t.path)
        .filter((p) => p.startsWith(`data/${date}/`) && p.endsWith('.csv'));
      for (const p of csvPaths) {
        const f = p.split('/').pop();
        try {
          const c = await getJSON(`https://api.github.com/repos/LinklyAI/best-skills/contents/${p}`);
          if (!c || !c.content) continue;
          const csv = Buffer.from(c.content, 'base64').toString('utf8');
          cacheWrite(`linkly-${date}-${f}`, csv);
          csvs.set(f, csv);
        } catch (e) {
          out.note = `部分失败（${f}）：${e.message}`;
        }
      }
    } catch (e) {
      out.note = `跳过：${e.message}`;
      return out;
    }
  }

  // 每个 CSV 表头不同，逐个文件按表头解析；关键词在任意字段命中即算
  for (const [f, csv] of csvs) {
    const rows = parseCsv(csv);
    if (!rows.length) continue;
    const header = rows[0].map((x) => x.trim().toLowerCase());
    const idx = (...names) => {
      for (const n of names) { const i = header.indexOf(n); if (i >= 0) return i; }
      return -1;
    };
    const iSlug = idx('slug', 'skill_key', 'skill', 'slug_clawhub');
    const iName = idx('display_name', 'skill', 'repo', 'name');
    const iSum = idx('summary', 'description', 'featured_skill');
    const iDl = idx('downloads', 'downloads_clawhub', 'install', 'installs');
    const iInst = idx('installs', 'installs_skillssh', 'total_installs_or_downloads');
    const iStars = idx('stars');
    const iVer = idx('latest_version');
    for (const cells of rows.slice(1)) {
      const joined = cells.join(' ').toLowerCase();
      if (!joined.includes(kwl)) continue;
      const name = cells[iName] || cells[iSlug] || cells[0] || '';
      const sum = cells[iSum] || '';
      out.items.push({
        name: String(name).slice(0, 60),
        repo: `${f.replace('.csv', '')}/${cells[iSlug] || ''}`,
        installs: cells[iInst] || cells[iDl] || '',
        stars: cells[iStars] || '',
        version: cells[iVer] || '',
        score: {},
        desc: String(sum).slice(0, 100),
        raw: `${cells[iSlug] || ''} ${cells[iInst] || cells[iDl] || ''}`.trim(),
      });
    }
  }
  out.items.sort((a, b) => Number(b.installs || 0) - Number(a.installs || 0));
  out.note = `数据日期 ${date}，覆盖 ${csvs.size} 个榜单 CSV（各源 Top1000，接单类技能多在榜外）`;
  return out;
}

/** 极简 CSV 解析（支持双引号包裹的含逗号字段） */
function parseCsv(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field.length || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/* ───────────────────────── 浏览器层 ───────────────────────── */

async function withPage(fn) {
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({ userAgent: UA });
  const page = await ctx.newPage();
  try { return await fn(page); }
  finally { await browser.close(); }
}

/** 打开站点 → 填搜索框 →（可选）回车 → 轮询等待关键词命中数上升 */
async function siteSearch(page, { url, sel, enter = false, waitUrl, waitRe, kw = 'upwork', itemRe = '', kwRe = '', timeout = 25000 }) {
  // LobeHub 这类站点需要 URL 先带上关键词，再触发一次输入才会真正执行搜索
  const target = url.includes('?') ? `${url}&q=${encodeURIComponent(kw)}` : `${url}?q=${encodeURIComponent(kw)}`;
  await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 45000 });

  // 页面上常有隐藏的重复输入框（桌面/移动版），只取可见的那个
  const loc = page.locator(sel);
  const total = await loc.count();
  let box = null;
  for (let i = 0; i < total; i++) {
    if (await loc.nth(i).isVisible().catch(() => false)) { box = loc.nth(i); break; }
  }
  if (!box) throw new Error(`没找到可见的搜索框（${sel}，共 ${total} 个候选）`);

  const bodyText = () => page.evaluate(() => document.body.innerText);
  const hits = (t) => (t.match(new RegExp(kw, 'gi')) || []).length;
  const baseline = hits(await bodyText());

  await box.fill(kw);
  await sleep(600);
  if (enter) {
    await page.keyboard.press('Enter');
    if (waitUrl) {
      await page.waitForURL((u) => u.toString().includes(waitUrl), { timeout: 15000 }).catch(() => {});
    }
  }

  // 轮询：等关键词命中数超过搜索前基线（比等固定特征文本可靠）
  const deadline = Date.now() + timeout;
  let text = '';
  while (Date.now() < deadline) {
    text = await bodyText();
    if (hits(text) > baseline) break;
    if (waitRe && waitRe.test(text)) break;
    await sleep(700);
  }
  await sleep(1500);
  text = await bodyText();
  const items = itemRe ? await extractItems(page, itemRe, kwRe) : [];
  return { url: page.url(), text, baseline, items };
}

function parseCount(text) {
  const pats = [
    /Showing\s+([\d,]+)\s*[–\-—]\s*([\d,]+)\s+of\s+([\d,]+)/i,
    /([\d,]+)\s+repositor(?:y|ies)/i,
    /([\d,]+)\s+results?/i,
    /Showing\s+([\d,]+)\s*[–\-—]/i,
  ];
  for (const p of pats) {
    const m = text.match(p);
    if (m) return `命中 ${m[m.length - 1]}`;
  }
  return '';
}

/** 提取"Upwork"附近的条目行，尽量还原成 名称 + 描述 */
function extractUpworkEntries(text) {
  const lines = text.split('\n').map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!/upwork|freelance|proposal/i.test(l)) continue;
    // 跳过导航/页脚噪声
    if (/^(Browse|FAQ|Frequently|What |How |Can |Which |Who |Search|Home|All$)/i.test(l)) continue;
    const name = l.length <= 60 ? l : l.slice(0, 60);
    const desc = lines[i + 1] && lines[i + 1].length > 25 ? lines[i + 1].slice(0, 140) : '';
    out.push({ name, desc });
    if (out.length >= 25) break;
  }
  return out;
}

/** 在页面里按 href 形态抓条目（名称 + 描述），比按正文行切分可靠得多 */
async function extractItems(page, itemRe, keywordRe) {
  return await page.evaluate(({ itemRe, keywordRe }) => {
    const re = new RegExp(itemRe);
    const kw = keywordRe ? new RegExp(keywordRe, 'i') : null;
    const seen = new Set();
    const items = [];
    for (const a of document.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href') || '';
      if (!re.test(href)) continue;
      const raw = (a.innerText || '').trim();
      const lines = raw.split('\n').map((s) => s.trim()).filter(Boolean);
      if (!lines.length) continue;
      let name = lines[0];
      let rest = lines.slice(1);
      // 排行榜类站点锚文本形如 "3\nowner/repo\n\n描述"
      if (/^\d+$/.test(name) && lines[1]) { name = lines[1]; rest = lines.slice(2); }
      if (name.length > 90) continue;
      if (/^(View skill|Read more|Details|More|Categories|Sign in)/i.test(name)) continue;
      if (/^Current\s*#?\d+/i.test(name)) continue;
      const key = href;
      if (seen.has(key)) continue;
      seen.add(key);
      // 描述优先取卡片里的段落，其次取锚文本剩余部分
      let el = a, desc = rest.join(' ').trim();
      for (let i = 0; i < 6 && el; i++) {
        el = el.parentElement;
        if (!el) break;
        const p = el.querySelector('p');
        if (p && p.innerText && p.innerText.trim().length > 10) { desc = p.innerText.trim(); break; }
        const t = (el.innerText || '').trim().replace(/\s+/g, ' ');
        if (!desc && t.length > name.length + 20 && t.length < 600) { desc = t.replace(name, '').trim(); }
      }
      items.push({ name, desc: desc.slice(0, 160), href });
    }
    const filtered = kw ? items.filter((i) => kw.test(i.name + ' ' + i.desc + ' ' + i.href)) : items;
    return filtered.slice(0, 40);
  }, { itemRe, keywordRe });
}

async function browserLayer(kw) {
  const targets = [
    {
      key: 'Skill Leaderboard',
      url: 'https://www.skillleaderboard.com/',
      sel: 'input[type="search"]',
      enter: false,
      waitRe: /\d+\s+repositor|No skills|results?/i,
      itemRe: '^/skill/[^/?]+$',
      kwRe: '',
      linkBase: 'https://www.skillleaderboard.com',
    },
    {
      key: 'TopRank Skills',
      url: 'https://www.toprankskills.com/skill',
      sel: 'input[name="search"]',
      enter: true,
      waitUrl: '/skill/search',
      waitRe: /Showing\s+[\d,]+\s*[–\-—]/i,
      itemRe: '/skill/[^/?]+\\.html$',
      linkBase: '',
    },
    {
      key: 'LobeHub',
      url: 'https://lobehub.com/skills',
      sel: 'input[placeholder*="Search by name"]',
      enter: true,
      itemRe: '^/skills/',
      linkBase: 'https://lobehub.com',
    },
  ];
  const results = [];
  for (const t of targets) {
    let lastErr = '';
    let done = false;
    for (let attempt = 1; attempt <= 3 && !done; attempt++) {
      try {
        const r = await withPage((page) => siteSearch(page, { ...t, kw }));
        const entries = r.items.length
          ? r.items.map((i) => ({
              name: i.name,
              desc: i.desc,
              link: i.href.startsWith('http') ? i.href : (t.linkBase || '') + i.href,
            }))
          : extractUpworkEntries(r.text);
        results.push({
          site: t.key,
          url: r.url,
          count: parseCount(r.text),
          entries,
          snippet: r.text.slice(0, 1200),
        });
        done = true;
      } catch (e) {
        lastErr = e.message.split('\n')[0];
        await sleep(2500);
      }
    }
    if (!done) results.push({ site: t.key, url: t.url, count: '', entries: [], snippet: `失败：${lastErr}`, error: true });
  }
  return results;
}

/* ───────────────────────── 最终推荐清单（curate） ───────────────────────── */

const CURATE = {
  longTail: 3,          // skills.sh 安装量 ≤ 3 → 长尾剔除
  minTier2Installs: 50, // skills.sh 进「补强」的最低安装量
  minReviewInstalls: 200, // 无评级项进「需自审」的最低安装量
  noiseGroupMin: 4,     // 浏览器层同一仓库前缀出现 ≥ 4 条 → 子技能噪声
};

const RISKY = new Set(['high', 'critical']);
const numOf = (v) => Number(String(v).replace(/[^0-9.]/g, '')) || 0;
const normRisk = (v) => (!v || v === '?' || v === 'unknown' ? '' : String(v));

/** 把多源结果合并、去重、按可信度分档 */
function curate(all, browserResults) {
  const entries = new Map();
  const get = (key) => {
    if (!entries.has(key)) {
      entries.set(key, {
        key, name: '', owner: '', repo: '', installs: 0, link: '', desc: '',
        gen: '', socket: '', snyk: '', ksScore: 0, verdict: '',
        srcs: new Set(),
      });
    }
    return entries.get(key);
  };

  for (const s of all) {
    if (s.source === 'skills.sh') {
      for (const it of s.items) {
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.gen = normRisk(it.score?.gen) || e.gen;
        e.socket = normRisk(it.score?.socket) || e.socket;
        e.snyk = normRisk(it.score?.snyk) || e.snyk;
        e.srcs.add('skills.sh');
      }
    } else if (s.source === 'ClawHub') {
      for (const it of s.items) {
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.srcs.add('ClawHub');
      }
    } else if (s.source === 'KillerSkills') {
      for (const it of s.items) {
        const e = get(`${(it.repo || '')}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = it.repo || e.owner;
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.ksScore = numOf(it.score?.killerskills) || e.ksScore;
        e.verdict = it.score?.verdict || e.verdict;
        e.srcs.add('KillerSkills');
      }
    }
  }

  // 浏览器层：按链接末段的前 3 个连字符 token 分组，同组条目 ≥ 阈值视为同一仓库拆出的子技能
  const browserEntries = [];
  for (const b of browserResults) {
    for (const e of (b.entries || [])) {
      browserEntries.push({ site: b.site, name: e.name, desc: e.desc || '', link: e.link || '' });
    }
  }
  const groupKey = (link) => ((link || '').split('/').pop() || '').split('-').slice(0, 3).join('-');
  const groupCount = new Map();
  for (const e of browserEntries) groupCount.set(groupKey(e.link), (groupCount.get(groupKey(e.link)) || 0) + 1);
  const noiseGroup = [...groupCount.entries()].filter(([, n]) => n >= CURATE.noiseGroupMin).map(([k]) => k);
  const browserKept = browserEntries.filter((e) => !noiseGroup.includes(groupKey(e.link)));
  const browserNoise = browserEntries.length - browserKept.length;

  const tiers = { top: [], secondary: [], review: [], caution: [], high: [], longTail: [] };
  for (const e of entries.values()) {
    if ([e.gen, e.socket, e.snyk].some((v) => RISKY.has(v))) { tiers.high.push(e); continue; }
    if (e.verdict === 'Verified') { tiers.top.push(e); continue; }
    if (e.verdict === 'Caution') { tiers.caution.push(e); continue; }
    const safeTriple = e.gen === 'safe' && e.socket === 'safe' && ['safe', 'low', 'medium'].includes(e.snyk);
    if (e.srcs.has('skills.sh')) {
      if (safeTriple && e.installs >= CURATE.minTier2Installs) { tiers.secondary.push(e); continue; }
      if (!e.gen && e.installs >= CURATE.minReviewInstalls) { tiers.review.push(e); continue; }
      tiers.longTail.push(e);
      continue;
    }
    if (!e.verdict) {
      if (e.installs >= CURATE.minReviewInstalls) tiers.review.push(e);
      else tiers.longTail.push(e);
    }
  }
  const byInstalls = (a, b) => b.installs - a.installs;
  for (const k of Object.keys(tiers)) tiers[k].sort(byInstalls);
  browserKept.sort((a, b) => (b.desc.length || 0) - (a.desc.length || 0));

  return {
    tiers,
    browser: { kept: browserKept, noise: browserNoise, noiseGroups: noiseGroup },
  };
}

function renderCurate(cur, keyword) {
  const { tiers, browser } = cur;
  const L = [];
  L.push(`\n## 最终推荐清单　关键词「${keyword}」`);
  L.push(`\n筛选规则：剔除高危（gen/socket/snyk 出现 high/critical）→ 按 KillerSkills 判定与 skills.sh 三评分档；`
    + `skills.sh 安装量 ≤ ${CURATE.longTail} 的长尾剔除；浏览器层同一仓库 ≥ ${CURATE.noiseGroupMin} 条的子技能视为噪声。`);

  const table = (title, rows, headers, cells) => {
    L.push(`\n### ${title}（${rows.length} 条）`);
    if (!rows.length) { L.push('\n_无_'); return; }
    L.push('');
    L.push(`| ${headers.join(' | ')} |`);
    L.push(`|${headers.map(() => '------').join('|')}|`);
    for (const it of rows) {
      L.push(`| ${cells.map((fn) => fn(it)).join(' | ')} |`);
    }
  };

  const link = (it) => `[${it.name}](${it.link || '#'})`;
  const owner = (it) => it.owner || '—';
  const inst = (it) => (it.installs ? it.installs.toLocaleString('en-US') : '—');
  const ks = (it) => `${it.ksScore} · ${it.verdict}`;
  const triple = (it) => `${it.gen || '?'} / ${it.socket || '?'} / ${it.snyk || '?'}`;

  table('首选 · KillerSkills Verified', tiers.top,
    ['技能', '发布者', '安装量', '评分'], [link, owner, inst, ks]);
  table('补强 · skills.sh 三评全绿', tiers.secondary,
    ['技能', '仓库', '安装量', 'Gen / Socket / Snyk'], [link, owner, inst, triple]);
  table('需自审 · 无评级', tiers.review,
    ['技能', '来源', '安装量'], [link, (it) => [...it.srcs].join(' + '), inst]);
  table('不推荐首装 · Caution', tiers.caution,
    ['技能', '发布者', '安装量', '判定'], [link, owner, inst, ks]);
  table('已剔除 · 高危', tiers.high,
    ['技能', '仓库', '安装量', '告警'], [link, owner, inst, triple]);

  if (browser.kept.length) {
    L.push(`\n### 浏览器层 · 未评级（${browser.kept.length} 条）`);
    L.push('');
    L.push('| 技能 | 站点 | 说明 |');
    L.push('|------|------|------|');
    for (const e of browser.kept.slice(0, 20)) {
      L.push(`| ${e.link ? `[${e.name}](${e.link})` : e.name} | ${e.site} | ${(e.desc || '').slice(0, 100)} |`);
    }
  }
  L.push(`\n_已剔除：高危 ${tiers.high.length} 条 / skills.sh 长尾及其他 ${tiers.longTail.length} 条 / 浏览器层噪声 ${browser.noise} 条（分组 ${browser.noiseGroups.join('、') || '无'}）_`);
  return L.join('\n');
}

/* ───────────────────────── 安全评测（skills.sh 五家审计） ───────────────────────── */

const PROVIDERS = [
  ['Gen Agent Trust Hub', 'Gen'],
  ['Socket', 'Socket'],
  ['Snyk', 'Snyk'],
  ['Runlayer', 'Runlayer'],
  ['ZeroLeaks', 'ZeroLeaks'],
];

/** 对推荐列表逐条查 skills.sh 审计：先批量 tele/audit 拿 risk，再逐条拉五家明细 */
async function auditSkills(entries) {
  const out = [];
  const byRepo = new Map();
  for (const e of entries) {
    if (!e.repo || !e.repo.includes('/')) continue;
    if (!byRepo.has(e.repo)) byRepo.set(e.repo, []);
    byRepo.get(e.repo).push(e.name);
  }
  const batch = new Map();
  for (const [repo, slugs] of byRepo) {
    const d = await getJSON(`https://www.skills.sh/tele/audit?source=${encodeURIComponent(repo)}&skills=${encodeURIComponent(slugs.join(','))}`);
    if (d && typeof d === 'object') for (const slug of slugs) batch.set(`${repo}/${slug}`, d[slug] || null);
  }
  for (const e of entries) {
    let detail = null;
    if (e.repo) {
      detail = await getJSON(`https://skills.sh/api/v1/skills/audit/${e.repo}/${e.name}`);
    }
    out.push({
      name: e.name, owner: e.owner, repo: e.repo || '', tier: e.tier || '', verdict: e.verdict || '',
      ksScore: e.ksScore || 0, installs: e.installs || 0, link: e.link || '', desc: e.desc || '',
      batch: e.repo ? (batch.get(`${e.repo}/${e.name}`) || null) : null,
      audits: detail && Array.isArray(detail.audits) ? detail.audits : [],
    });
  }
  return out;
}

function auditVerdict(row) {
  const risks = [];
  if (row.batch) {
    for (const k of ['ath', 'socket', 'snyk']) {
      const r = String((row.batch[k] && row.batch[k].risk) || '').toLowerCase();
      if (r && r !== 'unknown') risks.push(r);
    }
  }
  for (const a of row.audits) {
    const st = String(a.status || '').toLowerCase();
    const rl = String(a.riskLevel || '').toLowerCase();
    if (rl) risks.push(rl);
    else if (st === 'fail') risks.push('critical');
    else if (st === 'warn') risks.push('medium');
  }
  if (!risks.length) return { label: '无审计数据', cls: '无' };
  if (risks.includes('critical') || risks.includes('high')) return { label: '高风险', cls: '高' };
  if (risks.includes('medium')) return { label: '需留意', cls: '中' };
  return { label: '通过', cls: '低' };
}

function providerCell(row, providerName) {
  const batchKey = providerName === 'Gen Agent Trust Hub' ? 'ath' : (providerName === 'Socket' ? 'socket' : (providerName === 'Snyk' ? 'snyk' : ''));
  const batchRisk = batchKey && row.batch && row.batch[batchKey] ? row.batch[batchKey].risk : '';
  const a = row.audits.find((x) => x.provider === providerName);
  if (!a) return batchRisk || '—';
  const st = String(a.status || '').toLowerCase();
  const rl = a.riskLevel ? String(a.riskLevel).toLowerCase() : (batchRisk || '');
  const tag = rl || st || '?';
  return st === 'fail' ? `**${tag} (fail)**` : tag;
}

const AUDIT_DEDUCT = { critical: 45, high: 30, medium: 12, low: 3 };
const RISK_RANK = { safe: 0, low: 1, medium: 2, high: 3, critical: 4 };

/** 把五家评分合成一个 0-100 综合分 + 理由 */
function auditScore(row) {
  const map = new Map();
  const put = (name, risk, summary) => {
    if (!risk) return;
    const cur = map.get(name);
    if (!cur) { map.set(name, { risk, summary: summary || '' }); return; }
    const nr = RISK_RANK[risk] ?? 0;
    const cr = RISK_RANK[cur.risk] ?? 0;
    if (nr > cr) map.set(name, { risk, summary: summary || cur.summary || '' });
    else if (nr === cr && summary && !cur.summary) cur.summary = summary;
  };
  if (row.batch) {
    put('Gen', normRisk(row.batch.ath && row.batch.ath.risk));
    put('Socket', normRisk(row.batch.socket && row.batch.socket.risk));
    put('Snyk', normRisk(row.batch.snyk && row.batch.snyk.risk));
  }
  for (const a of row.audits) {
    const name = a.provider === 'Gen Agent Trust Hub' ? 'Gen' : (a.provider || a.slug || '?');
    const st = String(a.status || '').toLowerCase();
    let rl = normRisk(String(a.riskLevel || '').toLowerCase());
    if (!rl) rl = st === 'fail' ? 'critical' : st === 'warn' ? 'medium' : st === 'pass' ? 'safe' : '';
    put(name, rl, a.summary || '');
  }
  if (!map.size) {
    return {
      score: null, grade: '需自检', worst: '',
      reasons: ['skills.sh 无五家审计记录（未通过 skills.sh 安装过）；按约定未下载源码，装前请自行按流程第 4/5 步检查'],
    };
  }
  let score = 100;
  let worst = 'safe';
  const reasons = [];
  const clean = [];
  for (const [name, v] of map) {
    score -= AUDIT_DEDUCT[v.risk] || 0;
    if ((RISK_RANK[v.risk] ?? 0) > (RISK_RANK[worst] ?? 0)) worst = v.risk;
    if (v.risk !== 'safe') {
      const sum = String(v.summary || '').replace(/\s+/g, ' ').slice(0, 120);
      reasons.push(`${name}：${v.risk.toUpperCase()}${sum ? ` · ${sum}` : ''}`);
    } else {
      clean.push(name);
    }
  }
  if (clean.length) reasons.push(`${clean.join(' / ')}：SAFE（无风险项）`);
  score = Math.max(0, score);
  const grade = worst === 'critical' || worst === 'high' ? '高风险' : worst === 'medium' ? '需留意' : '通过';
  if (!reasons.length) reasons.push('五家均未报风险（全部 safe）');
  return { score, grade, worst, reasons };
}

function renderAudit(rows) {
  const L = [];
  L.push(`\n## 安全评测 · skills.sh 五家审计（${rows.length} 条）`);
  L.push('\n流程：`tele/audit` 批量取 risk → `api/v1/skills/audit/<owner>/<repo>/<slug>` 取五家明细（Gen / Socket / Snyk / Runlayer / ZeroLeaks）。综合分算法：100 分起，按每家最差等级扣分（critical −45 / high −30 / medium −12 / low −3）；评级：任何一家 critical 或 high → 高风险，medium → 需留意，其余 → 通过。无审计记录的标「需自检」，不下载源码。');
  L.push('');
  L.push('| 技能 | 档位 | 综合分 | 评级 | Gen | Socket | Snyk | Runlayer | ZeroLeaks | KillerSkills |');
  L.push('|------|------|--------|------|-----|--------|------|----------|-----------|--------------|');
  const scored = rows.map((r) => ({ r, s: auditScore(r) }));
  for (const { r, s } of scored) {
    const tier = r.tier || (r.verdict === 'Verified' ? '首选' : (r.repo ? '补强' : '需自审'));
    const sc = s.score === null ? '—' : String(s.score);
    const ks = r.verdict ? `${r.ksScore} · ${r.verdict}` : '—';
    L.push(`| [${r.name}](${r.link || '#'}) | ${tier} | ${sc} | ${s.grade} | ${providerCell(r, 'Gen Agent Trust Hub')} | ${providerCell(r, 'Socket')} | ${providerCell(r, 'Snyk')} | ${providerCell(r, 'Runlayer')} | ${providerCell(r, 'ZeroLeaks')} | ${ks} |`);
  }
  L.push('');
  L.push('### 逐条理由');
  for (const { r, s } of scored) {
    const head = s.score === null ? `${r.name} — 需自检` : `${r.name} — ${s.score} 分 · ${s.grade}`;
    L.push(`\n**${head}**`);
    for (const why of s.reasons) L.push(`- ${why}`);
  }
  const noData = scored.filter((x) => x.s.score === null).length;
  L.push(`\n_汇总：${rows.length} 条中 ${rows.length - noData} 条有第三方审计并给出综合分，${noData} 条需自检。_`);
  return L.join('\n');
}

function serialiseAudit(rows) {
  return rows.map((r) => {
    const scored = auditScore(r);
    return {
      name: r.name, owner: r.owner, repo: r.repo, tier: r.tier, ksScore: r.ksScore, verdict: r.verdict,
      installs: r.installs, link: r.link,
      score: scored.score, grade: scored.grade, reasons: scored.reasons,
      audits: r.audits.map((a) => ({ provider: a.provider, status: a.status, riskLevel: a.riskLevel || '', summary: a.summary || '' })),
      batch: r.batch || null,
    };
  });
}

/* ───────────────────────── 人工评价（口碑）+ 综合推荐 ───────────────────────── */

async function ghRepo(repo) {
  if (!repo || !repo.includes('/')) return null;
  const key = `gh-${repo.replace('/', '__')}`;
  const c = cacheRead(key, 12);
  if (c) { try { return JSON.parse(c); } catch { /* ignore */ } }
  const d = await getJSON(`https://api.github.com/repos/${repo}`);
  if (!d || d.stargazers_count === undefined) return null;
  const out = {
    stars: d.stargazers_count, forks: d.forks_count,
    openIssues: d.open_issues_count, pushedAt: d.pushed_at || '',
  };
  cacheWrite(key, JSON.stringify(out));
  return out;
}

async function clawhubStats(owner, slug) {
  const key = `ch-${owner}__${slug}`;
  const c = cacheRead(key, 12);
  if (c) { try { return JSON.parse(c); } catch { /* ignore */ } }
  const d = await getJSON(`https://clawhub.ai/api/search?q=${encodeURIComponent(slug)}&limit=20`);
  if (!d || !Array.isArray(d.results)) return null;
  const hit = d.results.find((r) => r.slug === slug && r.ownerHandle === owner);
  if (!hit) return null;
  const st = (hit.native && hit.native.skill && hit.native.skill.stats) || {};
  const out = {
    stars: st.stars || 0, comments: st.comments || 0,
    installs: st.installs || 0, downloads: st.downloads || 0,
    summary: hit.summary || '',
  };
  cacheWrite(key, JSON.stringify(out));
  return out;
}

async function skillsReview(slug) {
  const key = `sr-${slug}`;
  const c = cacheRead(key, 12);
  if (c) { try { return JSON.parse(c); } catch { /* ignore */ } }
  const d = await getJSON(`https://skills-review.com/api/skills/search?q=${encodeURIComponent(slug)}&limit=50`);
  let out = null;
  if (d && Array.isArray(d.skills)) {
    const hit = d.skills.find((x) => x.slug === slug);
    if (hit) {
      out = {
        rating: hit.rating ?? null, reviews: hit.reviews ?? 0,
        securityScore: hit.securityScore ?? null, compositeScore: hit.compositeScore ?? null,
        syncedAt: hit.syncedAt || '',
      };
    }
  }
  cacheWrite(key, JSON.stringify(out));
  return out;
}

function reputationScore(rep) {
  if (!rep) return 0;
  const ghS = (rep.github && rep.github.stars) || 0;
  const ghF = (rep.github && rep.github.forks) || 0;
  const chS = (rep.clawhub && rep.clawhub.stars) || 0;
  const chC = (rep.clawhub && rep.clawhub.comments) || 0;
  const srR = (rep.skillsReview && rep.skillsReview.reviews) || 0;
  let s = 0;
  s += Math.min(40, Math.log10(ghS + 1) * 20);
  s += Math.min(20, ghF * 1.5);
  s += Math.min(15, chS * 5);
  s += Math.min(15, chC * 5);
  if (srR > 0) s += Math.min(10, Math.log10(srR + 1) * 5);
  return Math.round(Math.min(100, s));
}

/** 从 GitHub 仓库 SKILL.md 的 frontmatter 取一句话描述（带缓存） */
async function ghSkillDesc(repo, slug) {
  if (!repo || !repo.includes('/')) return '';
  const ck = `desc-${repo.replace('/', '__')}__${slug}`;
  const cached = cacheRead(ck, 24);
  if (cached !== null) return cached;
  const tk = `tree-${repo.replace('/', '__')}`;
  let paths = null;
  const tc = cacheRead(tk, 24);
  if (tc) { try { paths = JSON.parse(tc); } catch { /* ignore */ } }
  if (!paths) {
    const t = await getJSON(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
    if (t && Array.isArray(t.tree)) {
      paths = t.tree.map((x) => x.path).filter((p) => p.toLowerCase().endsWith('skill.md'));
      cacheWrite(tk, JSON.stringify(paths));
    }
  }
  let desc = '';
  const path = paths && paths.find((p) => p.includes(`/${slug}/`) || p.startsWith(`${slug}/`));
  if (path) {
    const cont = await getJSON(`https://api.github.com/repos/${repo}/contents/${path}`);
    if (cont && cont.content) {
      const txt = Buffer.from(cont.content, 'base64').toString('utf8');
      const fm = txt.match(/^---\s*\n([\s\S]*?)\n---/);
      if (fm) {
        const lines = fm[1].split('\n');
        const di = lines.findIndex((l) => /^description:\s*/.test(l));
        if (di >= 0) {
          let v = lines[di].replace(/^description:\s*/, '').trim();
          if (/^[>|][+-]?$/.test(v)) {
            const buf = [];
            for (let i = di + 1; i < lines.length && /^\s+/.test(lines[i]); i++) buf.push(lines[i].trim());
            v = buf.join(' ');
          }
          desc = v.replace(/^['"]|['"]$/g, '').replace(/\s+/g, ' ').trim();
        }
      }
      if (!desc) {
        const body = txt.replace(/^---[\s\S]*?---/, '').trim();
        const para = body.split('\n\n').map((x) => x.trim()).find((x) => x && !x.startsWith('#'));
        desc = para ? para.replace(/\s+/g, ' ').slice(0, 160) : '';
      }
    }
  }
  desc = desc.slice(0, 160);
  cacheWrite(ck, desc);
  return desc;
}

/* 功能描述中文翻译：先查本地词典，再试 MyMemory，失败保留原文 */
let ZH_DICT = null;
function zhDict() {
  if (ZH_DICT) return ZH_DICT;
  ZH_DICT = {};
  try {
    const p = cachePath('zh-dict.json');
    if (existsSync(p)) ZH_DICT = JSON.parse(readFileSync(p, 'utf8'));
  } catch { ZH_DICT = {}; }
  return ZH_DICT;
}
function zhDictSave() {
  try { writeFileSync(cachePath('zh-dict.json'), JSON.stringify(zhDict(), null, 1)); } catch { /* ignore */ }
}
const hasCJK = (s) => /[\u4e00-\u9fff]/.test(String(s || ''));

async function translateToZh(text) {
  const t = String(text || '').trim();
  if (!t || hasCJK(t)) return '';
  const d = zhDict();
  if (d[t]) return d[t];
  try {
    const r = await getJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(t)}&langpair=en|zh-CN`, { timeout: 15000 });
    const q = r && r.responseData && r.responseData.translatedText;
    if (typeof q === 'string' && hasCJK(q) && !/MYMEMORY WARNING/i.test(q)) {
      d[t] = q.replace(/\s+/g, ' ').trim();
      zhDictSave();
      return d[t];
    }
  } catch { /* ignore */ }
  return '';
}

/** 逐条收集人工口碑信号并计算 综合分 = 安全分 × 0.6 + 口碑分 × 0.4 */
async function collectReputation(auditRows) {
  const out = [];
  for (const r of auditRows) {
    const rep = {};
    if (r.repo) rep.github = await ghRepo(r.repo);
    if (r.owner && !r.repo) rep.clawhub = await clawhubStats(r.owner, r.name);
    rep.skillsReview = await skillsReview(r.name);
    const scored = auditScore(r);
    const repScore = reputationScore(rep);
    const combined = scored.score === null ? null : Math.round(scored.score * 0.6 + repScore * 0.4);
    const desc = r.desc || (rep.clawhub && rep.clawhub.summary) || (r.repo ? await ghSkillDesc(r.repo, r.name) : '');
    const descZh = desc && !hasCJK(desc) ? await translateToZh(desc) : '';
    out.push({
      name: r.name, owner: r.owner, repo: r.repo, tier: r.tier, link: r.link, installs: r.installs,
      desc, descZh, securityScore: scored.score, grade: scored.grade, securityReasons: scored.reasons,
      providers: {
        gen: providerCell(r, 'Gen Agent Trust Hub'), socket: providerCell(r, 'Socket'), snyk: providerCell(r, 'Snyk'),
        runlayer: providerCell(r, 'Runlayer'), zeroleaks: providerCell(r, 'ZeroLeaks'),
      },
      reputation: rep, reputationScore: repScore, combined,
    });
  }
  return out;
}

function repSignals(rep) {
  const bits = [];
  if (rep.github) bits.push(`GitHub ${rep.github.stars}★ / ${rep.github.forks} fork / ${rep.github.openIssues} open issue（${rep.github.pushedAt.slice(0, 10)} 最后 push）`);
  if (rep.clawhub) bits.push(`ClawHub ${rep.clawhub.stars}★ / ${rep.clawhub.comments} 评论 / ${rep.clawhub.installs} 次安装`);
  if (rep.skillsReview && rep.skillsReview.reviews > 0) bits.push(`SkillsReview ${rep.skillsReview.rating} 分（${rep.skillsReview.reviews} 条评价，安全分 ${rep.skillsReview.securityScore}）`);
  else if (rep.skillsReview) bits.push('SkillsReview 收录但 0 条评价');
  if (!bits.length) bits.push('无人工评价信号');
  return bits.join('；');
}

function renderReputation(rows, keyword) {
  const clip = (s, n) => {
    const t = String(s || '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : (t || '—');
  };
  const sorted = rows.filter((r) => r.combined !== null).sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const pending = rows.filter((r) => r.combined === null);
  const L = [];
  L.push(`\n## 人工评价与综合推荐　关键词「${keyword}」`);
  L.push('\n口碑分：GitHub 星标（最多 40）+ fork（最多 20）+ ClawHub 站内星标（最多 15）+ 站内评论（最多 15）+ SkillsReview 评价数（最多 10）。');
  L.push('综合分 = 安全分 × 0.6 + 口碑分 × 0.4；无第三方安全分的不参与排序，标「待补安全评分」。');
  L.push('\n### TOP10 推荐');
  const top10 = sorted.slice(0, 10);
  top10.forEach((r, i) => {
    L.push(`\n**${i + 1}. ${r.name}** — 综合 ${r.combined}（安全 ${r.securityScore} · 口碑 ${r.reputationScore}）`);
    L.push(`- 功能：${clip(r.descZh || r.desc, 200)}`);
    L.push(`- 安全：${r.securityReasons.join('；')}`);
    L.push(`- 口碑：${repSignals(r.reputation)}`);
    L.push(`- 来源：${r.tier || '—'} · ${r.link || ''}`);
    if (r.repo) L.push(`- GitHub：https://github.com/${r.repo}`);
  });
  if (sorted.length > top10.length) {
    L.push(`\n### 其余带安全分的技能（${sorted.length - top10.length} 条）`);
    L.push('');
  } else {
    L.push('\n### 全部带安全分的技能');
  }
  L.push('\n| 排名 | 技能 | 功能 | 综合分 | 安全分 | 口碑分 | 口碑信号 |');
  L.push('|------|------|------|--------|--------|--------|----------|');
  sorted.forEach((r, i) => {
    L.push(`| ${i + 1} | [${r.name}](${r.link || '#'}) | ${clip(r.descZh || r.desc, 80).replace(/\|/g, '/')} | ${r.combined} | ${r.securityScore} | ${r.reputationScore} | ${repSignals(r.reputation)} |`);
  });
  if (pending.length) {
    L.push(`\n### 待补安全评分（${pending.length} 条）`);
    L.push('');
    L.push('| 技能 | 功能 | 口碑分 | 口碑信号 |');
    L.push('|------|------|--------|----------|');
    for (const r of pending.sort((a, b) => b.reputationScore - a.reputationScore)) {
      L.push(`| [${r.name}](${r.link || '#'}) | ${clip(r.descZh || r.desc, 80).replace(/\|/g, '/')} | ${r.reputationScore} | ${repSignals(r.reputation)} |`);
    }
  }
  return L.join('\n');
}

function serialiseReputation(rows) {
  return rows.map((r) => ({
    name: r.name, owner: r.owner, repo: r.repo, tier: r.tier, link: r.link, installs: r.installs, desc: r.desc || '', descZh: r.descZh || '',
    securityScore: r.securityScore, grade: r.grade, reputationScore: r.reputationScore,
    combined: r.combined, providers: r.providers || {}, reputation: r.reputation, securityReasons: r.securityReasons,
  }));
}


function htmlEsc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function htmlChipClass(v) {
  const t = String(v || '').toLowerCase();
  if (!t || t === '—') return '';
  if (t.includes('critical') || t.includes('high')) return 'bad';
  if (t.includes('medium') || t.includes('warn')) return 'warn';
  return 'good';
}

const HTML_STYLE = `
  :root{
    --paper:#f6f2ea; --paper-2:#efe9dc; --ink:#1c1a17; --ink-2:#57514a; --ink-3:#8a8278;
    --line:#d8cfbf; --accent:#c8452a; --accent-ink:#9c3520;
    --good:#2f6b4f; --good-bg:#e4efe6; --warn:#a4620f; --warn-bg:#f6ead6; --bad:#a52b25; --bad-bg:#f5e0dd;
    --serif:"Songti SC","Noto Serif SC","Source Han Serif SC","STSong",serif;
    --sans:"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;
    --mono:"SF Mono",ui-monospace,Menlo,Consolas,monospace;
  }
  *{box-sizing:border-box}
  html{scroll-behavior:smooth}
  body{margin:0;background:var(--paper);color:var(--ink);font-family:var(--sans);line-height:1.65;
    background-image:radial-gradient(rgba(28,26,23,.05) 1px,transparent 1px);background-size:5px 5px;}
  .wrap{max-width:900px;margin:0 auto;padding:56px 24px 96px}
  .kicker{font-family:var(--mono);font-size:12px;letter-spacing:.18em;color:var(--accent-ink);text-transform:uppercase}
  h1{font-family:var(--serif);font-weight:700;font-size:clamp(32px,5.4vw,52px);line-height:1.15;margin:14px 0 16px;letter-spacing:-.01em}
  .lede{font-size:16px;color:var(--ink-2);max-width:640px;margin:0}
  .meta{margin-top:22px;display:flex;flex-wrap:wrap;gap:10px 22px;font-family:var(--mono);font-size:12px;color:var(--ink-3)}
  .meta b{color:var(--ink-2);font-weight:600}
  nav.sticky{position:sticky;top:0;z-index:5;margin:28px -24px 0;padding:10px 24px;background:rgba(246,242,234,.88);
    backdrop-filter:blur(6px);border-top:1px solid var(--line);border-bottom:1px solid var(--line);display:flex;gap:20px;flex-wrap:wrap}
  nav.sticky a{color:var(--ink-2);text-decoration:none;font-size:13px;font-family:var(--mono)}
  nav.sticky a:hover{color:var(--accent-ink)}
  section{padding-top:52px}
  .sec-head{display:flex;align-items:baseline;gap:12px;border-bottom:2px solid var(--ink);padding-bottom:8px;margin-bottom:26px}
  .sec-head h2{font-family:var(--serif);font-size:22px;margin:0}
  .sec-head .n{font-family:var(--mono);font-size:12px;color:var(--ink-3);margin-left:auto}
  h3{font-family:var(--serif);font-size:19px;margin:0 0 6px}
  /* TOP10 */
  .row{display:grid;grid-template-columns:64px 1fr 210px;gap:20px;padding:22px 0;border-bottom:1px solid var(--line)}
  .row:first-of-type{border-top:1px solid var(--line)}
  .rank{font-family:var(--serif);font-size:44px;line-height:1;color:var(--ink);font-weight:700;letter-spacing:-.03em}
  .rank span{font-size:13px;font-family:var(--mono);color:var(--ink-3);display:block;margin-top:6px;letter-spacing:0}
  .name{font-weight:600;font-size:17px;text-decoration:none;color:var(--ink);font-family:var(--mono);letter-spacing:-.01em}
  .name:hover{color:var(--accent-ink)}
  .repo{font-size:12px;color:var(--ink-3);margin-left:8px;font-family:var(--mono)}
  .d{font-size:14px;color:var(--ink-2);margin:8px 0 10px}
  .tags{display:flex;flex-wrap:wrap;gap:6px}
  .tag{display:inline-block;font-size:12px;padding:2px 8px;border:1px solid var(--line);border-radius:2px;background:var(--paper-2);color:var(--ink-2);font-family:var(--mono)}
  .tag.good{color:var(--good);background:var(--good-bg);border-color:transparent}
  .tag.warn{color:var(--warn);background:var(--warn-bg);border-color:transparent}
  .tag.bad{color:var(--bad);background:var(--bad-bg);border-color:transparent}
  .links{margin-top:10px;display:flex;gap:14px;font-size:12px;flex-wrap:wrap}
  .links a{color:var(--ink-2);text-decoration:none;border-bottom:1px solid var(--line)}
  .links a:hover{color:var(--accent-ink);border-color:var(--accent-ink)}
  .score{text-align:right}
  .big{font-family:var(--serif);font-size:42px;font-weight:700;line-height:1}
  .big small{font-family:var(--mono);font-size:11px;color:var(--ink-3);font-weight:400}
  .bar{height:6px;background:var(--paper-2);margin:10px 0 8px;border-radius:2px;overflow:hidden}
  .bar i{display:block;height:100%;background:var(--accent)}
  .barb{display:flex;gap:8px;justify-content:flex-end;font-family:var(--mono);font-size:11px;color:var(--ink-3)}
  .barb b{color:var(--ink-2);font-weight:600}
  /* tables */
  table{width:100%;border-collapse:collapse;font-size:13px}
  th{font-family:var(--mono);font-size:11px;letter-spacing:.08em;color:var(--ink-3);text-align:left;padding:8px 10px;border-bottom:1px solid var(--ink);white-space:nowrap}
  td{padding:10px;border-bottom:1px solid var(--line);vertical-align:top}
  td.n,th.n{text-align:right;font-family:var(--mono)}
  td a{color:var(--ink);text-decoration:none;border-bottom:1px solid var(--line)}
  td a:hover{color:var(--accent-ink)}
  .small{font-size:12px;color:var(--ink-2)}
  details{border-bottom:1px solid var(--line)}
  details summary{cursor:pointer;padding:12px 0;font-weight:600;font-family:var(--sans);list-style:none;display:flex;align-items:baseline;gap:10px}
  details summary::-webkit-details-marker{display:none}
  details summary::before{content:"+";font-family:var(--mono);color:var(--accent-ink)}
  details[open] summary::before{content:"–"}
  details summary .s{margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--ink-3)}
  .note{font-size:12px;color:var(--ink-3);margin-top:10px}
  /* method */
  .cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
  .card{border:1px solid var(--line);background:var(--paper-2);padding:16px}
  .card h4{margin:0 0 6px;font-size:14px}
  .card p{margin:0;font-size:13px;color:var(--ink-2)}
  code{font-family:var(--mono);font-size:12px;background:var(--paper-2);padding:1px 5px;border:1px solid var(--line);border-radius:2px}
  footer{margin-top:70px;border-top:1px solid var(--line);padding-top:20px;font-size:12px;color:var(--ink-3);font-family:var(--mono)}
  @media (max-width:720px){
    .row{grid-template-columns:44px 1fr;gap:14px}
    .rank{font-size:34px}
    .score{grid-column:1 / -1;text-align:left;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    .bar{flex:1;min-width:120px}
    .barb{justify-content:flex-start}
  }
`;

function renderHtmlReputation(rows, curated, keyword) {
  const sorted = rows.filter((r) => r.combined !== null).sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const top = sorted.slice(0, 10);
  const rest = sorted.slice(10);
  const pending = rows.filter((r) => r.combined === null).sort((a, b) => b.reputationScore - a.reputationScore);
  const highCount = curated && curated.tiers && curated.tiers.high ? curated.tiers.high.length : 0;
  const today = new Date().toISOString().slice(0, 10);

  const provLabels = { gen: 'Gen', socket: 'Socket', snyk: 'Snyk', runlayer: 'Runlayer', zeroleaks: 'ZeroLeaks' };
  const chips = (r) => {
    const out = [];
    for (const k of Object.keys(provLabels)) {
      const v = r.providers && r.providers[k];
      if (!v || v === '—') continue;
      out.push(`<span class="tag ${htmlChipClass(v)}">${provLabels[k]} ${htmlEsc(v)}</span>`);
    }
    const gh = r.reputation && r.reputation.github;
    if (gh) out.push(`<span class="tag">GitHub ${gh.stars}★ · ${gh.forks} fork</span>`);
    const ch = r.reputation && r.reputation.clawhub;
    if (ch) out.push(`<span class="tag">ClawHub ${ch.stars}★ · ${ch.installs} 安装</span>`);
    return out.join('');
  };

  const card = (r, i) => `<div class="row">
      <div class="rank">${String(i + 1).padStart(2, '0')}<span>#${i + 1}</span></div>
      <div>
        <a class="name" href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a><span class="repo">${htmlEsc(r.repo || r.owner || '')}</span>
        <p class="d">${htmlEsc(r.descZh || r.desc || '')}</p>
        <div class="tags">${chips(r)}</div>
        <div class="links"><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">skills.sh</a>${r.repo ? `<a href="https://github.com/${htmlEsc(r.repo)}" target="_blank" rel="noopener">GitHub ↗</a>` : ''}</div>
      </div>
      <div class="score"><div class="big">${r.combined}<small> / 100</small></div><div class="bar"><i style="width:${Math.max(0, Math.min(100, r.combined))}%"></i></div><div class="barb"><span>安全 <b>${r.securityScore}</b></span><span>口碑 <b>${r.reputationScore}</b></span></div></div>
    </div>`;

  const restRows = rest.map((r, i) => `<tr>
      <td class="n">${i + 11}</td>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a><div class="small">${htmlEsc(r.repo || r.owner || '')}</div></td>
      <td class="small">${htmlEsc(r.descZh || r.desc || '')}</td>
      <td class="n">${r.combined}</td><td class="n">${r.securityScore}</td><td class="n">${r.reputationScore}</td>
    </tr>`).join('');

  const pendingRows = pending.map((r) => `<tr>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a></td>
      <td class="small">${htmlEsc(r.descZh || r.desc || '')}</td>
      <td class="n">${r.reputationScore}</td>
      <td class="small">${htmlEsc((r.reputation && r.reputation.clawhub) ? `ClawHub ${r.reputation.clawhub.stars}★ · ${r.reputation.clawhub.installs} 次安装` : '')}</td>
    </tr>`).join('');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEsc(keyword)} 技能推荐 · TOP10</title>
<style>${HTML_STYLE}</style>
</head>
<body>
<div class="wrap">
  <div class="kicker">${htmlEsc(keyword)} · Skill 推荐 · ${today}</div>
  <h1>10 个值得装的<br>${htmlEsc(keyword)} 技能</h1>
  <p class="lede">按「安全分 × 0.6 + 口碑分 × 0.4」排出的 TOP10。安全分取自 skills.sh 五家审计，口碑分取自 GitHub 星标、fork 与站内评论。每条都带中文功能说明和仓库地址。</p>
  <div class="meta">
    <span><b>${rows.length}</b> 个候选</span>
    <span><b>${sorted.length}</b> 条有第三方审计</span>
    <span><b>${pending.length}</b> 条待补安全评分</span>
    <span><b>${highCount}</b> 条高危已剔除</span>
  </div>
  <nav class="sticky"><a href="#top10">TOP10</a><a href="#others">其余 ${rest.length} 条</a><a href="#pending">待补安全评分 ${pending.length}</a><a href="#method">评分口径</a></nav>
  <section id="top10">
    <div class="sec-head"><h2>TOP10 推荐</h2><span class="n">按综合分排序</span></div>
    ${top.map(card).join('')}
  </section>
  <section id="others">
    <div class="sec-head"><h2>其余带安全分的技能</h2><span class="n">${rest.length} 条</span></div>
    <table>
      <thead><tr><th>#</th><th>技能</th><th>功能</th><th class="n">综合</th><th class="n">安全</th><th class="n">口碑</th></tr></thead>
      <tbody>${restRows}</tbody>
    </table>
  </section>
  <section id="pending">
    <div class="sec-head"><h2>待补安全评分</h2><span class="n">${pending.length} 条 · 不参与排名</span></div>
    <details open>
      <summary>这 ${pending.length} 条暂时没有第三方审计分数<span class="s">点开查看</span></summary>
      <p class="note">这些技能未通过 skills.sh 安装过，五家扫描器没有生成记录。装前请自行按「单个 skill 安全评测流程」第 4/5 步检查。</p>
      <table>
        <thead><tr><th>技能</th><th>功能</th><th class="n">口碑</th><th>口碑信号</th></tr></thead>
        <tbody>${pendingRows}</tbody>
      </table>
    </details>
  </section>
  <section id="method">
    <div class="sec-head"><h2>评分口径</h2><span class="n">可复现</span></div>
    <div class="cards">
      <div class="card"><h4>安全分 · 0–100</h4><p>100 分起，按 Gen / Socket / Snyk / Runlayer / ZeroLeaks 五家中最差等级扣：critical −45、high −30、medium −12、low −3。无第三方审计 → 不计分。</p></div>
      <div class="card"><h4>口碑分 · 0–100</h4><p>GitHub 星标（≤40，log 刻度）+ fork（≤20）+ ClawHub 站内星标（≤15）+ 站内评论（≤15）+ SkillsReview 评价数（≤10）。</p></div>
      <div class="card"><h4>综合分</h4><p>安全分 × 0.6 + 口碑分 × 0.4。同分按安装量排序；没有第三方安全分的进「待补安全评分」，不参与排名。</p></div>
      <div class="card"><h4>硬性剔除</h4><p>五家审计出现 high / critical → 直接剔除；KillerSkills 判定 Caution → 不进推荐；skills.sh 安装量 ≤3 的长尾与子技能噪声一起清掉。</p></div>
    </div>
    <p class="note">数据来源：skills.sh 审计 API、GitHub API、ClawHub 站内、SkillsReview。生成脚本：<code>skill-scan.mjs --curate --audit --html</code>。</p>
  </section>
  <footer>${htmlEsc(keyword)} 技能推荐 · 由 skill-scan.mjs 生成 · 单文件离线可用</footer>
</div>
</body>
</html>`;
}

function serialiseCurate(cur) {
  const enc = (e) => ({
    name: e.name, owner: e.owner, installs: e.installs, link: e.link,
    gen: e.gen, socket: e.socket, snyk: e.snyk, ksScore: e.ksScore, verdict: e.verdict,
    sources: [...e.srcs],
  });
  const tiers = {};
  for (const [k, v] of Object.entries(cur.tiers)) tiers[k] = v.map(enc);
  return { tiers, browser: cur.browser };
}

/* ───────────────────────── 主流程 ───────────────────────── */

const SOURCES = {
  'skills.sh': searchSkillsSh,
  'ClawHub': searchClawHub,
  'KillerSkills': searchKillerSkills,
  'Linkly 跨源数据': searchLinkly,
};

async function main() {
  const all = [];
  for (const kw of KEYWORDS) {
    console.error(`\n🔍 关键词：${kw}`);
    for (const [name, fn] of Object.entries(SOURCES)) {
      process.stderr.write(`  → ${name} ... `);
      const t0 = Date.now();
      let r;
      try {
        r = await fn(kw);
      } catch (e) {
        r = { source: name, items: [], note: `失败：${e.message}` };
      }
      console.error(`${r.items.length} 条 / ${((Date.now() - t0) / 1000).toFixed(1)}s ${r.note ? `(${r.note})` : ''}`);
      all.push({ keyword: kw, ...r });
    }
  }

  let browserResults = [];
  if (USE_BROWSER) {
    console.error('  → 浏览器层 (SPA 站点) ...');
    browserResults = await browserLayer(KEYWORDS[0]);
    console.error(`  完成，${browserResults.length} 个站点`);
  }

  const curated = curate(all, browserResults);
  let auditRows = null;
  if (AUDIT) {
    console.error('  → 安全评测 (skills.sh 审计 API) ...');
    const targets = [
      ...curated.tiers.top.map((e) => ({ ...e, tier: '首选' })),
      ...curated.tiers.secondary.map((e) => ({ ...e, tier: '补强' })),
      ...curated.tiers.review.map((e) => ({ ...e, tier: '需自审' })),
    ];
    auditRows = await auditSkills(targets);
    console.error(`  完成，${auditRows.length} 条（其中 ${auditRows.filter((r) => r.audits.length).length} 条有审计记录）`);
  }
  let reputationRows = null;
  if (auditRows) {
    console.error('  → 人工评价（GitHub / ClawHub / SkillsReview）...');
    reputationRows = await collectReputation(auditRows);
    console.error(`  完成，${reputationRows.length} 条`);
  }
  let md = renderMarkdown(all, browserResults);
  md += renderCurate(curated, KEYWORDS[0]);
  if (auditRows) md += renderAudit(auditRows);
  if (reputationRows) md += renderReputation(reputationRows, KEYWORDS[0]);
  if (CURATE_ONLY) {
    md = renderCurate(curated, KEYWORDS[0]).trimStart();
    if (auditRows) md += renderAudit(auditRows);
    if (reputationRows) md += renderReputation(reputationRows, KEYWORDS[0]);
  }
  console.log(md);

  if (JSON_OUT) {
    writeFileSync(JSON_OUT, JSON.stringify({
      keywords: KEYWORDS, sources: all, browser: browserResults,
      curated: serialiseCurate(curated),
      ...(auditRows ? { audit: serialiseAudit(auditRows) } : {}),
      ...(reputationRows ? { reputation: serialiseReputation(reputationRows) } : {}),
    }, null, 2));
    console.error(`\nJSON 已写入 ${JSON_OUT}`);
  }
  if (MD_OUT) {
    writeFileSync(MD_OUT, md);
    console.error(`Markdown 已写入 ${MD_OUT}`);
  }
  if (HTML_OUT) {
    if (!reputationRows) {
      console.error('HTML 需要 --audit（会一起跑口碑与综合推荐）');
    } else {
      writeFileSync(HTML_OUT, renderHtmlReputation(reputationRows, curated, KEYWORDS[0]));
      console.error(`HTML 已写入 ${HTML_OUT}`);
    }
  }
}

function renderMarkdown(all, browserResults) {
  const L = [];
  L.push(`# Skill 搜索结果聚合`);
  L.push(`\n关键词：${KEYWORDS.join('、')}　生成时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`);
  L.push(`\n> 数据源：skills.sh / ClawHub / KillerSkills / Linkly 跨源数据 / 浏览器层 SPA 站点`);

  for (const s of all) {
    L.push(`\n## ${s.source}　关键词「${s.keyword}」`);
    L.push(`\n${s.note || ''}　条数：${s.items.length}`);
    if (!s.items.length) { L.push('\n_无结果_\n'); continue; }
    L.push('\n| 技能 | 来源仓库 | 安装量 | 评分 | 说明 |');
    L.push('|------|---------|--------|------|------|');
    for (const it of s.items.slice(0, 30)) {
      const sc = Object.entries(it.score || {}).filter(([, v]) => v && v !== '?')
        .map(([k, v]) => `${k}=${v}`).join(' / ') || '—';
      L.push(`| [${it.name}](${it.link || '#'}) | ${it.repo || '—'} | ${it.installs ?? '—'} | ${sc} | ${it.summary || it.raw || ''} |`);
    }
    if (s.items.length > 30) L.push(`\n_…另有 ${s.items.length - 30} 条未显示_`);
  }

  if (browserResults.length) {
    L.push(`\n## 浏览器层（SPA 站点）`);
    for (const b of browserResults) {
      L.push(`\n### ${b.site}${b.count ? `　${b.count}` : ''}`);
      L.push(`\nURL: ${b.url}`);
      if (b.entries?.length) {
        L.push('\n| 条目 | 说明 |');
        L.push('|------|------|');
        for (const e of b.entries.slice(0, 20)) L.push(`| ${e.link ? `[${e.name}](${e.link})` : e.name} | ${e.desc} |`);
      } else {
        L.push('\n```');
        L.push(b.snippet.slice(0, 900));
        L.push('```');
      }
    }
  }
  return L.join('\n');
}

main().catch((e) => { console.error('致命错误:', e); process.exit(1); });
