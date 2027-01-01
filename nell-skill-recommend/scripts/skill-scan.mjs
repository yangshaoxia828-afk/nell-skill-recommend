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
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';

const require = createRequire(process.env.SKILL_SCAN_NODE_MODULES || '/opt/homebrew/lib/node_modules/');
const CACHE_DIR = join(process.env.HOME, '.cache', 'skill-scan');

const KW_MIN_GROUPS = 3;
const KW_MAX_GROUPS = 8;
const KW_DEFAULT_LIMIT = 12;
const KW_DEFAULT_CANDIDATES = 30;

/* ───────────────────────── 参数 ───────────────────────── */

const argv = process.argv.slice(2);
const FLAGS = new Set();
const POS = [];
const VALFLAGS = new Set(['--json', '--md', '--html', '--kw-file', '--kw-doc', '--kw-limit', '--kw-candidates', '--usage', '--render', '--fresh-days', '--sources', '--sources-doc', '--out-dir', '--sources-drop', '--conclusion', '--dict-file', '--stdout', '--kw-pick', '--serve', '--kw-confirm-file', '--extra-candidates', '--need-check']);
let JSON_OUT = null;
let MD_OUT = null;
let HTML_OUT = null;
let KW_FILE = null;
let KW_DOC = null;
let KW_LIMIT = KW_DEFAULT_LIMIT;
let KW_CANDIDATES = KW_DEFAULT_CANDIDATES;
let USAGE_FILE = null;
let RENDER_FROM = null;
let FRESH_DAYS = 7;
let SOURCES_FILE = null;
let SOURCES_DOC = null;
let SOURCES_DROP = null;
let CONCLUSION_FILE = null;
let DICT_FILE = null;
let OUT_DIR = null;
let STDOUT_MODE = 'summary';   // full | summary | quiet（默认 summary，避免整份 md 灌进模型上下文）
let KW_PICK = '';              // --kw-pick <组id或关键词>：手动指定选中组，覆盖评分自动选优
let KW_CONFIRM_FILE = null;    // --kw-confirm-file <path>：待确认关键词文件落盘位置
let EXTRA_CANDIDATES = null;  // --extra-candidates <file>：网页搜索兜底候选（直接进审计与排名）
let NEED_CHECK = null;        // --need-check <需求原话或关键词文件>：只做需求体检打分，不生成关键词、不检索
let SERVE_PORT = 0;            // --serve [端口]：启动本地服务，其它关键词点击后按需检索
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (!a.startsWith('--')) { POS.push(a); continue; }
  FLAGS.add(a);
  if (VALFLAGS.has(a)) {
    const v = argv[++i];
    if (a === '--json') JSON_OUT = v;
    else if (a === '--html') HTML_OUT = v;
    else if (a === '--kw-file') KW_FILE = v;
    else if (a === '--kw-doc') KW_DOC = v;
    else if (a === '--usage') USAGE_FILE = v;
    else if (a === '--render') RENDER_FROM = v;
    else if (a === '--fresh-days') FRESH_DAYS = Number.isFinite(Number(v)) ? Math.max(1, Number(v)) : 7;
    else if (a === '--sources') SOURCES_FILE = v;
    else if (a === '--sources-doc') SOURCES_DOC = v;
    else if (a === '--sources-drop') SOURCES_DROP = v;
    else if (a === '--conclusion') CONCLUSION_FILE = v;
    else if (a === '--dict-file') DICT_FILE = v;
    else if (a === '--out-dir') OUT_DIR = v;
    else if (a === '--stdout') STDOUT_MODE = (v === 'full' || v === 'quiet') ? v : 'summary';
    else if (a === '--kw-pick') KW_PICK = v || '';
    else if (a === '--kw-confirm-file') KW_CONFIRM_FILE = v || null;
    else if (a === '--extra-candidates') EXTRA_CANDIDATES = v || null;
    else if (a === '--need-check') NEED_CHECK = v || '';
    else if (a === '--serve') SERVE_PORT = Number(v) > 0 ? Number(v) : 8977;
    else if (a === '--kw-limit') KW_LIMIT = Math.max(1, Number(v) || KW_DEFAULT_LIMIT);
    else if (a === '--kw-candidates') KW_CANDIDATES = Math.max(1, Number(v) || KW_DEFAULT_CANDIDATES);
    else MD_OUT = v;
  }
}
const KEYWORDS = POS.length ? POS : ['upwork'];
const USE_BROWSER = !FLAGS.has('--no-browser');
let FORCE_LINKLY = FLAGS.has('--linkly-refresh');
const CURATE_ONLY = FLAGS.has('--curate');
const AUDIT = FLAGS.has('--audit');

/* ───────────────────────── 工具 ───────────────────────── */

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 skill-scan/1.0';

/* 运行消耗统计：请求数 / 缓存命中 / 翻译调用 / 分阶段耗时 */
const STATS = { requests: 0, failures: 0, cacheHits: 0, cacheMiss: 0, translations: 0, retries: 0, translationFailures: 0, translationFallback: 0, translationQuota: false, translationNote: '' };
const TIMINGS = [];
const mark = (stage, ms) => { TIMINGS.push({ stage, ms: Math.round(ms) }); };
const fmtMs = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒` : `${(ms / 1000).toFixed(1)} 秒`);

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
    STATS.requests += 1;
    const r = await fetch(url, { signal: ctl.signal, headers });
    const text = await r.text();
    if (!r.ok) {
      STATS.failures += 1;
      if (r.status === 403 && /rate limit/i.test(text)) {
        const err = new Error('GitHub API 限流（未认证 60 次/小时）。设置 GITHUB_TOKEN 环境变量可提升到 5000 次/小时');
        err.rateLimited = true;
        throw err;
      }
      return null;
    }
    try { return JSON.parse(text); } catch { return text; }
  } catch (e) {
    STATS.failures += 1;
    if (e.rateLimited) throw e;
    return null;
  }
}

async function getText(url, { timeout = 30000 } = {}) {
  const j = await getJSON(url, { timeout });
  return typeof j === 'string' ? j : null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 打开一个 URL（按需检索模式用；macOS open / Windows start / Linux xdg-open） */
function openUrlInBrowser(url) {
  try {
    const plat = process.platform;
    let cmd; let args;
    if (plat === 'darwin') { cmd = 'open'; args = [url]; }
    else if (plat === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', url]; }
    else { cmd = 'xdg-open'; args = [url]; }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* 没装默认浏览器就算了 */ });
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/** 跑完后用系统默认浏览器打开结果页（macOS open / Windows start / Linux xdg-open） */
function openInBrowser(file) {
  try {
    const p = resolve(String(file));
    if (!existsSync(p)) return false;
    const plat = process.platform;
    let cmd; let args;
    if (plat === 'darwin') { cmd = 'open'; args = [p]; }
    else if (plat === 'win32') { cmd = 'cmd'; args = ['/c', 'start', '', p]; }
    else { cmd = 'xdg-open'; args = [p]; }
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* 没装默认浏览器就算了，不影响主流程 */ });
    child.unref();
    return true;
  } catch (e) {
    return false;
  }
}

/** 读 --usage 传入的 token 用量（可含 tokens/input/output/model/source/note） */
function readUsageFile(file) {
  if (!file) return null;
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const t = d.tokens || d;
    if (t == null || typeof t !== 'object') return null;
    return {
      total: t.total ?? t.tokens ?? null,
      input: t.input ?? t.input_tokens ?? null,
      output: t.output ?? t.output_tokens ?? null,
      cumulative: t.cumulative ?? null,
      model: t.model || '',
      source: t.source || '',
      note: t.note || '',
      raw: d,
    };
  } catch (e) {
    console.error(`⚠️ usage 文件读不了，已忽略：${file}`);
    return null;
  }
}

/** 本次运行的消耗快照：耗时分阶段 + 请求/缓存计数 + token */
function usageSnapshot(totalMs, tokens) {
  return {
    totalMs: Math.round(totalMs),
    stages: TIMINGS.slice(),
    requests: STATS.requests,
    failures: STATS.failures,
    cacheHits: STATS.cacheHits,
    cacheMiss: STATS.cacheMiss,
    translations: STATS.translations,
    translationFailures: STATS.translationFailures,
    translationFallback: STATS.translationFallback,
    translationQuota: STATS.translationQuota,
    translationNote: STATS.translationNote,
    tokens: tokens || null,
  };
}

/** 翻译状态：说明中文描述是怎么来的、哪些没译出来 */
function translationText(u) {
  if (!u) return '未记录';
  const bits = [`翻译调用 ${u.translations || 0} 次`];
  if (u.translationFallback) bits.push(`备用源成功 ${u.translationFallback} 次`);
  if (u.translationFailures) bits.push(`失败 ${u.translationFailures} 条（保持英文原文）`);
  if (u.translationQuota) bits.push(u.translationNote || 'MyMemory 今日免费额度已用尽');
  bits.push('中文描述来自 MyMemory / Google gtx，译好后缓存在本地词典，重跑不再重复请求');
  return bits.join('；');
}

function tokenText(t) {
  if (!t) return '未采集（脚本自身不调用 LLM；用 <code>--usage</code> 传入本次运行的 token 用量）';
  const bits = [];
  const num = (v) => (v == null ? '' : Number(v).toLocaleString('en-US'));
  if (t.total != null) bits.push(`本次消耗 ${num(t.total)} tokens`);
  else bits.push('本次消耗未测到');
  if (t.input != null) bits.push(`输入 ${num(t.input)}`);
  if (t.output != null) bits.push(`输出 ${num(t.output)}`);
  if (t.cumulative != null) bits.push(`账号累计 ${num(t.cumulative)} tokens`);
  if (t.model) bits.push(`模型 ${t.model}`);
  if (t.source) bits.push(`来源：${t.source}`);
  if (t.note) bits.push(t.note);
  return bits.join('；') || '未提供';
}

/** tokenText 的纯文本版（摘要输出用，不带 HTML 标签） */
function tokenTextPlain(t) {
  if (!t) return '未采集';
  const bits = [];
  const num = (v) => (v == null ? '' : Number(v).toLocaleString('en-US'));
  if (t.total != null) bits.push(`本次消耗 ${num(t.total)} tokens`);
  else bits.push('本次消耗未测到');
  if (t.input != null) bits.push(`输入 ${num(t.input)}`);
  if (t.output != null) bits.push(`输出 ${num(t.output)}`);
  if (t.cumulative != null) bits.push(`账号累计 ${num(t.cumulative)} tokens`);
  if (t.model) bits.push(`模型 ${t.model}`);
  if (t.note) bits.push(t.note);
  return bits.join('；') || '未提供';
}

function cachePath(key) {
  mkdirSync(CACHE_DIR, { recursive: true });
  return join(CACHE_DIR, key);
}
function cacheRead(key, maxAgeH = 24) {
  const p = cachePath(key);
  if (!existsSync(p)) { STATS.cacheMiss += 1; return null; }
  const age = (Date.now() - Date.parse(require('node:fs').statSync(p).mtimeMs)) / 36e5;
  if (age > maxAgeH) { STATS.cacheMiss += 1; return null; }
  STATS.cacheHits += 1;
  return readFileSync(p, 'utf8');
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

/* ───────────────────────── 数据源新鲜度检查 ───────────────────────── */

/* ───────────────────────── 源 5：skillmd（API，一个站覆盖热门/评价/打分三类） ───────────────────────── */

const SKILLMD_VERDICT = { pass: 'safe', caution: 'medium', warn: 'medium', fail: 'critical', blocked: 'critical' };

async function searchSkillMd(kw) {
  const out = { source: 'skillmd', items: [], note: '' };
  const d = await getJSON(`https://skillmd.com/api/search?q=${encodeURIComponent(kw)}`);
  if (!d || !Array.isArray(d.items)) { out.note = '搜索 API 无响应'; return out; }
  for (const it of d.items) {
    const slug = String(it.slug || '');
    const owner = slug.includes('/') ? slug.split('/')[0] : (it.owner_handle || '');
    const name = slug.includes('/') ? slug.split('/').slice(1).join('/') : slug;
    const risk = SKILLMD_VERDICT[String(it.verdict || '').toLowerCase()] || '';
    out.items.push({
      name: name || it.title || slug,
      repo: slug,
      owner,
      installs: Number(it.install_count || 0),
      link: `https://skillmd.com/skills/${slug}`,
      summary: String(it.description || '').slice(0, 110),
      // 第三方 AI 审计结论 → 映射到统一风险位，参与安全分
      score: { gen: risk || '?', socket: '?', snyk: '?' },
      raw: `rating ${it.avg_rating || 0}x${it.rating_count || 0} · ${it.verdict || '无判定'} · ${it.updated_at || ''}`,
      rating: it.avg_rating || 0,
      ratingCount: it.rating_count || 0,
      repoStars: it.repo_stars || 0,
    });
  }
  out.note = `命中 ${d.items.length}（含安装量、社区评分与 AI 审计判定）`;
  return out;
}

/* ───────────────────────── 源 6：claudeskills.club 榜单（静态 HTML） ───────────────────────── */

async function searchClaudeSkillsLeaderboard(kw) {
  const out = { source: 'claudeskills.club 榜单', items: [], note: '' };
  const html = await getText('https://claudeskills.club/leaderboard');
  if (!html) { out.note = '榜单页无响应'; return out; }
  const kwl = kw.toLowerCase();
  const rows = html.match(/<tr[^>]*class="[^"]*leaderboard-row[^"]*"[\s\S]*?<\/tr>/g) || [];
  const strip = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/\s+/g, ' ').trim();
  let matched = 0;
  for (const tr of rows) {
    const nameM = tr.match(/class="skill-name">([^<]+)</);
    const srcM = tr.match(/class="source-link"[\s\S]*?<span>([^<]+)<\/span>/);
    const instM = tr.match(/class="installs-value">([^<]+)</);
    const hrefM = tr.match(/class="skill-link" href="([^"]+)"/);
    const name = nameM ? strip(nameM[1]) : '';
    const repo = srcM ? strip(srcM[1]) : '';
    if (!name) continue;
    const joined = `${name} ${repo}`.toLowerCase();
    if (!joined.includes(kwl)) continue;
    matched += 1;
    out.items.push({
      name,
      repo,
      owner: repo.includes('/') ? repo.split('/')[0] : '',
      installs: instM ? instM[1].trim() : '',
      link: hrefM ? `https://claudeskills.club${hrefM[1]}` : `https://claudeskills.club/skills/${repo}-${name}`,
      summary: `安装量 ${instM ? instM[1].trim() : '—'} · 来源 ${repo || '—'}`,
      score: {},
      raw: `${repo} ${instM ? instM[1].trim() : ''}`,
    });
  }
  out.items.sort((a, b) => numOf(b.installs) - numOf(a.installs));
  out.note = `榜单 ${rows.length} 行，按关键词命中 ${matched} 条（每日重建）`;
  return out;
}

/* ───────────────────────── 数据源清单（registry） ───────────────────────── */

const SOURCES_REGISTRY = 'sources.json';   // ~/.cache/skill-scan/sources.json
const DISCOVERY_DAYS = 7;                  // 发现节奏：一周一次

/** 已接入的源（脚本内置的适配器 + 说明） */
const BUILTIN_SOURCES = [
  { name: 'skills.sh 搜索 API', url: 'https://skills.sh', category: '热门榜单', kind: 'api', status: '已接入' },
  { name: 'ClawHub 搜索 API', url: 'https://clawhub.ai', category: '热门榜单', kind: 'api', status: '已接入' },
  { name: 'KillerSkills', url: 'https://killerskills.ai', category: '热门榜单 / 第三方打分', kind: 'browser', status: '已接入' },
  { name: 'Linkly 跨源 CSV', url: 'https://linkly.ai/skills', category: '热门榜单', kind: 'snapshot', status: '已接入' },
  { name: 'skillmd.com', url: 'https://skillmd.com', category: '热门榜单 / 人工评价 / 第三方打分', kind: 'api', status: '已接入' },
  { name: 'claudeskills.club 榜单', url: 'https://claudeskills.club/leaderboard', category: '热门榜单', kind: 'html', status: '已接入' },
  { name: 'LobeHub', url: 'https://lobehub.com/skills', category: '热门榜单 / 人工评价', kind: 'browser', status: '已接入' },
  { name: 'TopRank Skills', url: 'https://www.toprankskills.com/skill', category: '热门榜单', kind: 'browser', status: '已接入' },
  { name: 'Skill Leaderboard', url: 'https://www.skillleaderboard.com', category: '热门榜单', kind: 'browser', status: '已接入' },
  { name: 'GitHub API', url: 'https://github.com', category: '人工评价', kind: 'api', status: '已接入' },
  { name: 'SkillsReview', url: 'https://skills-review.com', category: '人工评价', kind: 'api', status: '已接入' },
  { name: 'skills.sh 五家审计', url: 'https://skills.sh', category: '第三方打分', kind: 'api', status: '已接入' },
  { name: 'GitHub 仓库搜索（中文）', url: 'https://github.com', category: '中文生态', kind: 'api', status: '已接入（含中文关键词才启用）' },
  { name: 'CSDN 文章搜索', url: 'https://so.csdn.net', category: '中文社区', kind: 'api', status: '已接入（线索，不参与评分）' },
  { name: 'B站视频搜索', url: 'https://search.bilibili.com', category: '中文社区', kind: 'api', status: '已接入（线索，需 buvid3 cookie）' },
  { name: '少数派 / HelloGitHub / 阮一峰 RSS', url: 'https://sspai.com/feed', category: '中文社区', kind: 'snapshot', status: '已接入（线索，关键词过滤）' },
];

/**
 * 已发现未接的源：为什么还没接 + 简单接入方案。
 * reason  = 未接入原因（实测口径，不夸大）
 * approach= 简要接入方案（含实测可用的端点）
 * ease    = 接入难度：简单 / 中等 / 难 / 阻塞
 * verified= 该方案是否已实测通过
 * 接入 = 在本文件写一个适配器函数；registry 里登记 ≠ 已接入
 */
const UNCONNECTED_NOTES = {
  'verified-skill.com': {
    ease: '简单', verified: true,
    reason: '登记时按静态页探活，只拿到首页，评分字段在前端渲染里没暴露；当时未翻它的 JSON 接口。',
    approach: '已有 JSON API：GET https://verified-skill.com/api/v1/skills?search=<关键词>&limit=100（search 真过滤，q 不过滤；每页 20，limit 上限 100）。返回 certTier(VERIFIED)/certScore/trustScore/trustTier/vskillInstalls/githubStars/trendingScore7d/30d/isTainted/evalScore/evalVerdict/provenanceVerified。写约 60 行适配器：certTier 判安全分、trustScore 进口碑分、isTainted=true 直接剔除。',
  },
  'agentskills.cv': {
    ease: '简单', verified: true,
    reason: '登记时只探了 /docs/agent-skills 文档页，评分字段在技能列表页，没找到接口。',
    approach: '已有 JSON API：GET https://agentskills.cv/api/skills?q=<关键词>（返回 data/total/limit/offset）。字段 avgRating/ratingCount/starsCount/forksCount/downloadCount/githubUrl/author/category/lastCommitAt。avgRating 直接进口碑分。注意：它目录里确实没有 upwork 类技能（q=upwork 返回 0 条），空结果是目录没有、不是接口坏了。',
  },
  'skillsafe.ai': {
    ease: '中等', verified: true,
    reason: '登记时按静态页探活；站点主体是 skill/app 目录页，评分分散在各技能详情页。',
    approach: '已有 JSON API：GET https://api.skillsafe.ai/v1/skills/search?q=<关键词>&sort=popular&limit=20（另有 /v1/search?q= 一站搜 skills+apps+publishers、/v1/skills/{ns}/{name}/files 读全文、/v1/skill/… 详情）。信任三态 verified/divergent/critical 可映射安全分。限制：api 域 robots.txt 对通用 UA 是 Disallow:/，仅 GPTBot/Claude-Web/anthropic-ai/PerplexityBot/Applebot-Extended 被放行，脚本要用被放行的 UA 并限速，否则不合规。',
  },
  'skillbay.sh': {
    ease: '简单', verified: true,
    reason: '登记时按静态页探活，没翻它的 llms.txt 与 openapi.json。',
    approach: '有完整 JSON API + OpenAPI 3.1：GET https://skillbay.sh/api/v1/skills?q=<关键词>（参数 q/category/free/limit，q 过滤实测有效）、/api/v1/skills/{slug} 详情，另有全量目录快照 GET https://skillbay.sh/api（一个 JSON 文档含全部已上架技能）。每条都有人工审核 + before/after 证据，适合进口碑分。',
  },
  'suedeai.directory': {
    ease: '简单', verified: true,
    reason: '登记时按静态页探活，只看到目录页，没翻它自述的 /api/ 数据页。',
    approach: '有静态 JSON 索引：GET https://suedeai.directory/search-index.json（实测 3.6MB / 4,094 条）。字段 name/repo/description/category/license/grade(A–C)/score(0–99)/install/installs/snapshot(数据日期)/updated；另有 /installs.json、/weekly.json、/kinds.json 与每技能 report.json。方案：整份索引落本地缓存（按 snapshot 判新鲜度），按关键词过滤，score 直接当第三方质量分、安全扫描状态单列。',
  },
  'oathe.ai': {
    ease: '简单（但属审计层）', verified: true,
    reason: '登记时直连 ERR_CONNECTION_CLOSED，误判为只能走浏览器层；实际有 REST API。',
    approach: '有 JSON API，但不支持关键词搜索、只按仓库 slug 查：GET https://audit-engine.oathe.ai/api/skill/{owner}/{repo}/summary，匿名可调。实测 anthropics/skills → score 92 / SAFE / 0 critical；obra/superpowers → 77 / CAUTION / 2 high。定位应放在「审计层」：对已有候选按 owner/repo 补安全分，而不是当发现层。注意免费额度按调用计，批量跑要限速。',
  },
  'skillpi.com': {
    ease: '难', verified: true,
    reason: '没有公开 JSON 接口：llms.txt 404、/api/reviews 与 /api/skills 全 404；/reviews/ 是服务端渲染的卡片列表，评价正文在分页里，每页 DOM 都不一样。',
    approach: '只能写专用 HTML 解析器：抓 /reviews/ 全部分页 → 正则/cheerio 拆出技能名、星级、评论正文、日期 → 评分归一到 0–100 后并入口碑分，正文进本地缓存供中文摘要。风险：站点改版就断，必须带「解析失败即跳过该源」的降级，不能让它拖垮整轮检索。',
  },
  'skill-signal.org': {
    ease: '难', verified: true,
    reason: '没有 JSON 接口：/api/skills 404、/llms.txt 404、/top-100.json 等候选路径全 404；只有一份 44KB 的 Top100 报告 HTML（20 个链接）。',
    approach: '只能解析 /reports/top-100-agent-skills 的 HTML，取 Top100 名单 + 每条「首个风险」→ 作为第三方风险信号挂到候选上。注意它只有 Top100 快照，命中率取决于站方收录范围，适合当补充信号、不适合当主检索源。',
  },
  'tessl.ai': {
    ease: '难', verified: true,
    reason: '站点已跳转 tessl.io/registry/discover（Next.js 应用）。api.tessl.io 存在且返回 JSON 404，但公开路径未暴露（/v1/skills、/registry 等全 404）。',
    approach: '要么逆向 Next 的 RSC/内嵌数据（脆弱且随时失效），要么等官方公布 API。当前只能当浏览器层兜底浏览，不建议投入适配器。',
  },
  'skillselion.com': {
    ease: '中等', verified: true,
    reason: 'Cloudflare 人机校验：curl 直接 403（"Just a moment…"），浏览器层能打开页面但状态不稳定。',
    approach: '走浏览器层（playwright 已在本脚本里）读榜单 DOM，解析 83,987 工具 / 59,147 skills / 249M 安装这类总量数据。属于反爬站：低频访问、当日缓存一次快照、失败即跳过，不要每次检索都跑。',
  },
  'ModelsAtlas': {
    ease: '阻塞', verified: true,
    reason: 'Cloudflare 校验 403（首页与 /llms.txt 都是）；浏览器层 /search/?q= 路由等 3/5/8 秒都不回结果，搜索框交互不稳定，两条路都拿不到稳定数据。',
    approach: '暂缓。等站点开放公开 API 或挑战能稳定通过再写适配器；现在任何接入承诺都兑现不了，别写「已支持」。',
  },
  'MCP Skills': {
    ease: '简单', verified: true,
    reason: '来自手写清单 skill-数据源.md，登记时按静态页探活，没翻它的 llms.txt 与公开数据集。',
    approach: '有静态 JSON 数据集 + 单仓门禁接口（实测 2026-12-31）：GET https://mcpskills.io/data/latest.json → 3,484 行，字段 key/repo/package/composite/tier/mode/license/stars/forks/description；GET https://mcpskills.io/api/gate/<owner>/<repo> → {proceed, reason, tier, composite}（实测 anthropics/skills → proceed:false / reason「Blocked: no license」/ composite 6.4）。免费档 10 次扫描/天。注意口径差异：它把「无许可证」直接判 Blocked，与 skills.sh 五家不一致 —— 按现有规则取最差，不要平均。',
  },
  'AgentGid': {
    ease: '简单', verified: true,
    reason: '来自手写清单 skill-数据源.md，登记时只探了首页。',
    approach: '有免 JS 的 Markdown 搜索接口（实测）：GET https://agentgid.com/app/api/search.md?q=<关键词> → 直接返回 Markdown 结果（无分页、无鉴权）；每张卡片还有 <路径>/agent.md 的静态 Markdown。另有 MCP 服务（find_skills(query)）。注意它是 agent/MCP/API/模型混合目录，接入时只取 skill 卡片，别把模型价格混进 skill 榜。',
  },
  'MrTechKing': {
    ease: '难', verified: true,
    reason: 'llms.txt 里全是博客与工具测评文章，没有 skill 搜索接口；安装量榜页是服务端渲染 HTML。',
    approach: '只能解析 https://www.mrtechking.com/most-installed-ai-agent-skills-github 的 HTML（榜单 + 恶意软件扫描标注），每站一个解析器。价值一般：它跟 skills.sh / Linkly 的安装量口径高度重叠，建议放最后。',
  },
  'SkillHub CN': {
    ease: '中等', verified: true,
    reason: '中文站（9.8 万 skill，宣称 100% 安全准入 + 腾讯云科恩实验室扫描）；CLI 需注册，按规则不装，只能走网页/API，但登记时还没确认有没有公开 JSON 接口。',
    approach: '先翻 https://skillhub.cn/llms.txt（实测 200）确认是否有公开搜索接口或静态数据集；若有，做一个 API 适配器并把「科恩实验室扫描结论」映射成安全分位。若没有公开接口，只能走浏览器层，且要评估合规与稳定性再决定。',
  },
  'thereisanagentforthis': {
    ease: '难', verified: true,
    reason: '站点主体是 agent / API 目录，不是 skill 打分站；/agent/clawhub 是把 X 上的公开讨论做情感倾向汇总的页面。',
    approach: '只能解析该聚合页的 HTML，取它对 skill 的情感倾向（正/负/中性计数）当弱口碑信号，不参与安全分。价值有限，且它对「未被讨论过的 skill」没有覆盖。',
  },
  'SkillEmall': {
    ease: '阻塞', verified: true,
    reason: '本机访问不稳定：探活时 fetch aborted，复测有一次 200（287KB）随后又 000 超时。',
    approach: '先确认可达性与是否有公开 API 再谈接入。它主打 Process rating 十项参数 + Safety/Quality 拆分，如果接口能稳定拿到，分项评分对「值不值得用」很有价值；现在只能等它稳定。',
  },
  'OpenClaw Directory': {
    ease: '难', verified: true,
    reason: '原以为有 /skills 列表页，实测 404；站点实际是 OpenClaw 的指南 / 博客站（/guides、/blog、/advertise），没有 skill 目录。',
    approach: '与 skill 搜索无关，建议从数据源清单里移除或标「非 skill 源」；如果以后它真出 skill 列表再登记。',
  },
  'Skill Registry': {
    ease: '阻塞', verified: true,
    reason: '本机两次请求都直接连接失败（http=000），站点自身也标注「稳定性差」。',
    approach: '先确认域名是否还活着（DNS/证书）再谈接入；如果只是偶发不可达，可等网络恢复后再探一次。在探活通过前不要写任何接入计划。',
  },
};

function registryPath() { return join(CACHE_DIR, SOURCES_REGISTRY); }

/** 数据源清单摘要（给页面与文档用） */
function sourcesInfo() {
  const reg = readRegistry();
  const days = reg.lastDiscovery
    ? Math.floor((Date.now() - Date.parse(`${reg.lastDiscovery}T00:00:00Z`)) / 864e5)
    : null;
  // 合并「未接入原因 + 简单接入方案」：
  // 优先级 = 已人工核实的手写结论 > 自动探活派生 > 未核实的手写结论
  const discovered = (reg.discovered || []).map((d) => {
    const n = UNCONNECTED_NOTES[d.name] || UNCONNECTED_NOTES[d.name.toLowerCase()] || {};
    const a = d.autoNote || {};
    const pick = (field, fallback) => (d[field] !== undefined && d[field] !== null && d[field] !== '' ? d[field] : fallback);
    const manualVerified = n.verified === true;
    const reason = manualVerified ? (n.reason || a.reason) : (a.reason || n.reason);
    const approach = manualVerified ? (n.approach || a.approach) : (a.approach || n.approach);
    const ease = manualVerified ? (n.ease || a.ease) : (a.ease || n.ease);
    return {
      // 字段白名单：不要把 registry 条目整份展开（probes/auto 里可能有大段正文）
      name: d.name, url: d.url, category: d.category, status: d.status, at: d.at,
      note: d.note || '',
      endpoints: (d.endpoints || []).map((e) => (typeof e === 'string' ? e : e.url)),
      probes: (d.probes || []).map(slimProbe),
      auto: (d.auto || []).map(slimProbe),
      autoNote: d.autoNote || {},
      probeHistory: d.probeHistory || [],
      failStreak: d.failStreak || 0,
      flapping: !!d.flapping,
      reason: pick('reason', reason || '（未记录原因）'),
      approach: pick('approach', approach || ''),
      ease: pick('ease', ease || ''),
      verified: manualVerified,
      lifecycle: lifecycleOf(d),
      autoEase: a.ease || '',
      autoReason: a.reason || '',
      autoApproach: a.approach || '',
      evidence: a.evidence || [],
    };
  });
  return {
    builtin: BUILTIN_SOURCES,
    discovered,
    registered: reg.registered || [],
    lastDiscovery: reg.lastDiscovery || null,
    ageDays: days,
    overdue: days === null ? true : days > DISCOVERY_DAYS,
  };
}

function readRegistry() {
  try {
    const d = JSON.parse(readFileSync(registryPath(), 'utf8'));
    if (d && typeof d === 'object') return migrateRegistry(d);
  } catch { /* 没有或读不了 */ }
  return { lastDiscovery: null, discovered: [], registered: [] };
}

/**
 * 自愈迁移：旧版 registry 把探测响应全文（单条可达 400KB）存进 probes/auto，
 * 18 个候选就膨胀到 14MB。探测正文只在探测当场有用，落地只留证据摘要。
 */
function migrateRegistry(reg) {
  let dirty = false;
  for (const e of (reg.discovered || [])) {
    for (const k of ['probes', 'auto']) {
      if (!Array.isArray(e[k])) continue;
      const before = e[k].some((x) => x && typeof x.text === 'string');
      if (before) { e[k] = e[k].map(slimProbe); dirty = true; }
    }
  }
  if (dirty) {
    try { writeFileSync(registryPath(), JSON.stringify(reg, null, 2)); } catch { /* 写不了就下次再说 */ }
  }
  return reg;
}

/** 探活一个候选端点：状态码 / 是否 JSON / 能否按关键词命中 */
async function probeEndpoint(url, kw, declaredKind = 'unknown') {
  // 三种端点：带 {kw} 占位符的（按关键词取）· 路径含 api/search 的（带 q 参数查）· 其余静态页（只看可达）
  const hasPlaceholder = url.includes('{kw}');
  const isQueryable = hasPlaceholder || /\bapi\b|search|listing/i.test(url);
  const sep = url.includes('?') ? '&' : '?';
  const testUrl = hasPlaceholder
    ? url.replace('{kw}', encodeURIComponent(kw))
    : (isQueryable ? `${url}${sep}q=${encodeURIComponent(kw)}` : url);
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 12000);
    const r = await fetch(testUrl, { signal: ctl.signal, headers: { 'User-Agent': UA, Accept: 'application/json,text/html,*/*' } });
    clearTimeout(t);
    const text = await r.text();
    const looksJson = /^\s*[[{]/.test(text);
    let count = null;
    if (looksJson) {
      try {
        const j = JSON.parse(text);
        const arr = j.items || j.results || j.skills || j.data || (Array.isArray(j) ? j : null);
        if (Array.isArray(arr)) count = arr.length;
      } catch { /* 不是合法 JSON */ }
    }
    const hit = new RegExp(kw, 'i').test(text);
    if (!isQueryable) {
      return {
        url: testUrl, status: r.status, json: looksJson, count, keywordHit: hit,
        kind: looksJson ? 'api' : 'html', ok: r.ok, queryable: false,
        note: r.ok ? '静态页可达（本身不支持关键词过滤）' : `HTTP ${r.status}`,
      };
    }
    return {
      url: testUrl, status: r.status, json: looksJson, count, keywordHit: hit,
      kind: looksJson ? 'api' : 'html', ok: r.ok && hit, queryable: true,
      note: r.ok ? (hit ? '可达且关键词命中' : '可达但关键词没命中') : `HTTP ${r.status}`,
    };
  } catch (e) {
    return { url: testUrl, status: 0, json: false, count: null, keywordHit: false, kind: 'unknown', ok: false, note: `请求失败：${e.message.slice(0, 60)}` };
  }
}

/** 探测响应正文只在探测当场有用；写进 registry 前只留证据摘要 */
function slimProbe(p) {
  if (!p || typeof p !== 'object') return p;
  const { text, ...rest } = p;
  if (!text) return rest;
  return { ...rest, snippet: String(text).slice(0, 400), textBytes: String(text).length };
}

/** 取 URL 的 origin */
function originOf(u) {
  try { return new URL(u).origin; } catch { return ''; }
}

/** 自动探测时尝试的常见公开入口（相对路径） */
const AUTO_PROBE_PATHS = [
  '/llms.txt',            // 站点结构说明：llms.txt 约定
  '/openapi.json',        // OpenAPI 描述
  '/.well-known/api-catalog',
  '/api/skills',
  '/api/v1/skills',
  '/api/search',
  '/api',
];

/** 轻量抓一个地址：状态码 / 内容类型 / 是否 JSON / 关键词是否出现在正文 */
async function fetchProbe(url, kw, timeoutMs = 7000) {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': UA, Accept: 'application/json,text/plain,text/html,*/*' } });
    clearTimeout(t);
    const ct = (r.headers.get('content-type') || '').split(';')[0].trim();
    const text = await r.text();
    const json = /^\s*[[{]/.test(text) && r.ok;
    return {
      url, status: r.status, ok: r.ok, ct, size: text.length, json,
      keywordHit: kw ? new RegExp(kw, 'i').test(text) : false,
      error: '',
      text: text.length <= 400000 ? text : '',
    };
  } catch (e) {
    return { url, status: 0, ok: false, ct: '', size: 0, json: false, keywordHit: false, error: e.name === 'AbortError' ? '超时' : '连接失败', text: '' };
  }
}

/** 从 llms.txt 里挑出可能的数据接口地址：数据文件优先，页面路径靠后 */
function extractEndpoints(text) {
  const scored = new Map();
  const push = (u) => {
    const s = String(u || '').trim().replace(/[.,;:)\]]+$/, '');
    if (!s || scored.has(s)) return;
    if (/\.(png|jpe?g|gif|svg|webp|css|ico|woff2?|ttf|mp4|webm)$/i.test(s)) return;
    if (!/(api|search|skills|data|index|rating|review|score|\.json|\.ndjson|\.csv|\.tsv|\.txt|\.md)/i.test(s)) return;
    let w = 0;
    if (/\.(json|ndjson|csv|tsv)(\?|$)/i.test(s)) w += 5;          // 静态数据集：最值钱
    else if (/\/data\//i.test(s)) w += 4;
    else if (/\/api\//i.test(s)) w += 3;
    else if (/\.md$|\.txt$/i.test(s)) w += 1;
    if (/\.(json|ndjson|csv|tsv|md|txt)(\?|$)/i.test(s)) w += 2;   // 带扩展名
    if (/\/$/.test(s)) w -= 2;                                      // 目录/页面路径价值低
    scored.set(s, w);
  };
  for (const m of (text.match(/https?:\/\/[^\s"'`<>)\]]+/g) || [])) push(m);
  for (const m of (text.match(/(?:^|[\s(`"'])(\/[A-Za-z0-9._~%/-]+[A-Za-z0-9._~%/?=&{}-]*)/g) || [])) push(m[1]);
  return [...scored.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([u]) => u);
}

/** 对一个站的 origin 批量试常见公开入口，并顺着 llms.txt 挖接口 */
async function autoProbe(origins, kw) {
  const out = [];
  for (const origin of origins) {
    const fixed = await Promise.all(AUTO_PROBE_PATHS.map((p) => fetchProbe(origin + p, kw)));
    out.push(...fixed);
    const llmsRes = fixed.find((p) => /llms\.txt$/.test(p.url) && p.ok && p.text);
    if (llmsRes) {
      const eps = extractEndpoints(llmsRes.text);
      const derived = await Promise.all(eps.map((u) => fetchProbe(u.startsWith('http') ? u : origin + u, kw)));
      out.push(...derived);
    }
  }
  return out;
}

/**
 * 从探活结果派生「为什么没接 + 怎么接 + 难度」。
 * 规则全部基于实测，不猜；手写备注（UNCONNECTED_NOTES）优先级更高。
 */
function deriveAuto({ probes = [], auto = [] }) {
  const evidence = [];
  let ease = '';
  let reason = '';
  let approach = '';

  const declaredOk = probes.find((p) => p.ok);
  const declaredJson = probes.find((p) => p.json && p.ok);
  const declaredJsonHit = probes.find((p) => p.json && p.ok && p.keywordHit);
  const declaredBlocked = probes.find((p) => p.status === 403);
  const declaredMissing = probes.find((p) => p.status === 404);
  const declaredDead = probes.find((p) => p.status === 0);

  // 猜测路径上的 403 多数是 WAF 拦「不像首页的路径」，不能据此判定整站反爬：
  // 只有「登记的入口就是 403」或「所有探测全 403」才算反爬。
  const allBlocked = [...probes, ...auto].every((p) => p.status === 403 || p.status === 0) && [...probes, ...auto].length > 0;
  const blocked = declaredBlocked || (allBlocked ? (auto.find((p) => p.status === 403) || auto.find((p) => p.status === 0)) : null);

  const fixedJson = auto.filter((p) => p.ok && p.json);
  const llms = auto.find((p) => p.ok && /llms\.txt$/.test(p.url));
  const openapi = auto.find((p) => p.ok && /(openapi\.json|api-catalog)/.test(p.url));
  // 从 llms.txt 挖到的、能按关键词命中的接口（JSON / Markdown / CSV 都算）
  const dataHit = auto.find((p) => p.ok && p.size > 40 && p.keywordHit && !/llms\.txt$/.test(p.url));
  const llmsJson = fixedJson.find((p) => !/(openapi|api-catalog)/.test(p.url));
  // 静态数据集（.json / .ndjson / .csv / .tsv）：下载到本地再过滤，是最省事的接法
  const dataset = auto.find((p) => p.ok && /\.(json|ndjson|csv|tsv)(\?|$)/i.test(p.url) && !/(openapi|api-catalog|llms\.txt)/i.test(p.url));

  if (declaredJsonHit) {
    ease = '简单';
    reason = '登记的端点就是 JSON 接口且关键词能过滤，但还没写适配器函数';
    approach = `直接用 ${declaredJsonHit.url}（实测返回 JSON，关键词命中 ${declaredJsonHit.count ?? '—'} 条）`;
  } else if (llmsJson) {
    ease = '简单';
    reason = `自动探测发现公开 JSON 接口（${llmsJson.url.replace(/^https?:\/\//, '')}），之前没登记`;
    approach = `按 ${llmsJson.url} 写适配器（关键词过滤参数未验证，先试 ?q= / ?search=）`;
  } else if (openapi) {
    ease = '简单';
    reason = `站点公开 API 描述（${openapi.url.replace(/^https?:\/\//, '')}），但还没实现适配器`;
    approach = `按 ${openapi.url} 的 OpenAPI 描述实现取数函数`;
  } else if (dataset) {
    ease = '简单';
    reason = `站点提供静态数据集（${dataset.url.replace(/^https?:\/\//, '')}），整份拉下来就能本地过滤`;
    approach = `拉 ${dataset.url} 到本地缓存（注意体积：${(dataset.size / 1024 / 1024).toFixed(1)}MB），按关键词本地过滤`;
  } else if (dataHit) {
    ease = '简单';
    reason = `站点文档里给出的数据端点可直接取到含关键词的数据（${dataHit.url.replace(/^https?:\/\//, '')}），只是格式不是 JSON`;
    approach = `用 ${dataHit.url} 取数并按其格式解析（实测正文含关键词，${dataHit.ct || '未知类型'}）`;
  } else if (llms) {
    ease = '中等';
    reason = '页面可达，但自动探测没找到可直接取的数据接口；站点提供了 llms.txt（机器可读结构说明）';
    approach = `读 ${llms.url} 找公开接口或静态数据集，再决定怎么接`;
  } else if (declaredDead) {
    ease = '阻塞';
    reason = `站点不可达（${declaredDead.error || `HTTP ${declaredDead.status}`}）`;
    approach = '先确认域名是否还活着（DNS / 证书 / 是否换站），通了再谈接入';
  } else if (blocked) {
    ease = '中等';
    reason = '反爬：直接请求被拒（HTTP 403）';
    approach = '走浏览器层（playwright）读页面 DOM，当日缓存一次快照，失败即跳过';
  } else if (declaredMissing && !declaredOk) {
    ease = '难';
    reason = '登记的路径返回 404（站点结构可能不同，或本来就不是 skill 源）';
    approach = '重新定位它的列表页 / 接口路径，确认是 skill 源再登记';
  } else if (declaredOk) {
    ease = '难';
    reason = '页面可达，但自动探测没找到公开数据接口（llms.txt / openapi.json / api/skills / api/v1/skills 均未命中）';
    approach = '写该站专用的 HTML 解析器；必须带「解析失败即跳过」的降级';
  }

  const ev = [];
  if (declaredJsonHit) ev.push(`${declaredJsonHit.url.replace(/^https?:\/\//, '')} JSON 命中`);
  if (dataset) ev.push(`静态数据集：${dataset.url.replace(/^https?:\/\//, '')}`);
  if (llmsJson) ev.push(`自动发现 JSON：${llmsJson.url.replace(/^https?:\/\//, '')}`);
  if (openapi) ev.push('有 OpenAPI 描述');
  if (dataHit) ev.push(`文档里的数据端点可用：${dataHit.url.replace(/^https?:\/\//, '')}`);
  if (llms) ev.push('llms.txt 200');
  if (blocked) ev.push('403 反爬');
  if (declaredDead) ev.push('不可达');
  if (declaredMissing && !declaredOk) ev.push('路径 404');
  if (!ev.length && declaredOk) ev.push('仅静态 HTML');
  evidence.push(...ev);

  return { ease, reason, approach, evidence };
}

/** 清单文档里的候选表（登记与查看共用，来源都是 registry 里的条目） */
function registryDocRows(rows) {
  const L = [];
  L.push('| 源 | 生命周期 | 类别 | 状态 | 端点 | 说明 | 未接入原因 | 简单接入方案 | 难度 | 自动判定 | 探测证据 |');
  L.push('|----|----------|------|------|------|------|------------|------------|------|---------|---------|');
  for (const r of rows) {
    const n = UNCONNECTED_NOTES[r.name] || UNCONNECTED_NOTES[r.name.toLowerCase()] || {};
    const a = r.autoNote || {};
    const life = lifecycleOf(r);
    const reason = n.reason || a.reason || '';
    const approach = n.approach || a.approach || '';
    const ease = (n.verified ? n.ease : (a.ease || n.ease)) || '';
    const eps = (r.probes || []).map((p) => `${p.url}<br>${p.note}`).join('<br>') || '—';
    L.push(`| ${r.name} | ${life.state}${life.hint ? `（${life.hint}）` : ''} | ${r.category || ''} | 已发现未接 | ${eps} | ${(r.note || '').replace(/\|/g, '/')} | ${(reason || '').replace(/\|/g, '/')} | ${(approach || '').replace(/\|/g, '/')} | ${ease} | ${a.ease || '—'} | ${(a.evidence || []).join(' · ').replace(/\|/g, '/')} |`);
  }
  return L;
}

/** 生命周期：连续失败 2 轮 → 疑似失效；3 轮 → 建议移除；时好时坏 → 不稳定 */
function lifecycleOf(d) {
  const streak = d.failStreak || 0;
  if (streak >= 3) return { state: '建议移除', cls: 'warn', hint: `连续 ${streak} 轮探活失败` };
  if (streak >= 2) return { state: '疑似失效', cls: 'warn', hint: `连续 ${streak} 轮探活失败` };
  if (d.flapping) return { state: '不稳定', cls: 'warn', hint: '时好时坏，最近几轮结果不一致' };
  return { state: '正常', cls: 'good', hint: '' };
}

/** 合并手工译文到本地词典（{"英文原文": "中文译文", ...}） */
function mergeDict(file) {
  let pairs;
  try {
    pairs = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`词典文件读不了：${file}（${e.message}）`);
    process.exit(1);
  }
  const list = Array.isArray(pairs) ? pairs : Object.entries(pairs || {}).map(([en, zh]) => ({ en, zh }));
  const d = zhDict();
  let added = 0;
  for (const it of list) {
    const en = String(it.en ?? it.source ?? it[0] ?? '').trim();
    const zh = String(it.zh ?? it.target ?? it[1] ?? '').trim();
    if (!en || !zh) continue;
    if (!d[en]) { d[en] = zh; added++; }
  }
  zhDictSave();
  console.log(`已合并 ${list.length} 条译文到本地词典（新增 ${added}，词典共 ${Object.keys(d).length} 条）`);
  console.log(`词典位置：${cachePath('zh-dict.json')}`);
  console.log('提示：之后跑检索会自动用这些译文；页面渲染时也会回查词典。');
}

/** 退出机制：把一个源从 registry 与候选清单里一起删掉（否则下一轮又被登记回来） */
function dropSource(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) { console.error('--sources-drop 需要一个源名'); process.exit(1); }
  const reg = readRegistry();
  const before = reg.discovered.length;
  const hit = reg.discovered.filter((d) => String(d.name || '').toLowerCase() === key);
  reg.discovered = reg.discovered.filter((d) => String(d.name || '').toLowerCase() !== key);
  reg.registered = (reg.registered || []).filter((d) => String(d.name || '').toLowerCase() !== key);
  const removed = before - reg.discovered.length;

  // 候选清单同步删除：包内 references/source-candidates.json 与工作目录下的 sources-candidates.json
  const candidatesFiles = [
    join(dirname(new URL(import.meta.url).pathname), '..', 'references', 'source-candidates.json'),
    join(process.cwd(), 'sources-candidates.json'),
    join(process.cwd(), 'references', 'source-candidates.json'),
  ];
  const touched = [];
  for (const f of candidatesFiles) {
    try {
      if (!existsSync(f)) continue;
      const data = JSON.parse(readFileSync(f, 'utf8'));
      const list = data.candidates || [];
      const keep = list.filter((c) => String(c.name || '').toLowerCase() !== key);
      if (keep.length !== list.length) {
        data.candidates = keep;
        writeFileSync(f, JSON.stringify(data, null, 2));
        touched.push(f);
      }
    } catch { /* 读不了就跳过 */ }
  }
  try { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(registryPath(), JSON.stringify(reg, null, 2)); } catch (e) { /* ignore */ }
  console.log(`\n已移除「${name}」：registry 删掉 ${removed} 条`);
  if (hit.length && hit[0].autoNote) console.log(`  移除前的判定：${hit[0].autoNote.ease || '—'}　${(hit[0].autoNote.evidence || []).join(' · ')}`);
  if (touched.length) for (const f of touched) console.log(`  候选清单已同步删除：${f}`);
  if (!removed && !touched.length) console.log('  没找到同名条目（可能本来就没登记）');
  console.log('  下次跑 --sources 不会再把它登记回来。');
}

/** 退出机制：列出连续多轮探活失败的源（只报告，不自动删） */
function pruneSources() {
  const reg = readRegistry();
  const rows = (reg.discovered || []).map((d) => ({
    name: d.name,
    streak: d.failStreak || 0,
    ease: (d.autoNote && d.autoNote.ease) || '',
    evidence: ((d.autoNote && d.autoNote.evidence) || []).join(' · '),
    last: (d.probeHistory || []).slice(-1)[0] || null,
  })).filter((r) => r.streak > 0).sort((a, b) => b.streak - a.streak);

  console.log('\n## 建议移除的源（连续探活失败）\n');
  if (!rows.length) { console.log('没有连续失败的源。'); return; }
  console.log('| 源 | 连续失败 | 难度 | 证据 | 建议 |');
  console.log('|----|----------|------|------|------|');
  for (const r of rows) {
    const advice = r.streak >= 3 ? '建议移除（--sources-drop）' : '再观察一轮';
    console.log(`| ${r.name} | ${r.streak} 轮 | ${r.ease || '—'} | ${r.evidence || '—'} | ${advice} |`);
  }
  console.log('\n> 规则：连续 2 轮探活失败 → 标「疑似失效」；连续 3 轮 → 建议移除。');
  console.log('> 移除是显式动作：`node scripts/skill-scan.mjs --sources-drop "<源名>"`，会同时删掉 registry 与候选清单里的条目。');
}

/** 登记候选源：探活后写进 registry */
async function registerSources(file, docPath, kw) {
  let data;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    console.error(`候选文件读不了：${file}（${e.message}）`);
    process.exit(1);
  }
  const candidates = (data.candidates || []).map((c) => ({
    name: c.name || c.url || '(未命名)',
    url: c.url || '',
    category: c.category || '未分类',
    note: c.note || '',
    endpoints: (c.endpoints || []).map((e) => (typeof e === 'string' ? { url: e, method: 'GET', kind: 'unknown' } : e)),
  }));

  console.error(`\n📇 数据源登记：${candidates.length} 个候选`);
  const results = [];
  for (const c of candidates) {
    console.error(`\n  · ${c.name}（${c.category}）`);
    const probes = [];
    for (const ep of c.endpoints.length ? c.endpoints : [{ url: c.url, method: 'GET', kind: 'unknown' }]) {
      const pr = await probeEndpoint(ep.url, kw, ep.kind || 'unknown');
      probes.push({ ...pr, declaredKind: ep.kind || 'unknown' });
      console.error(`    ${pr.ok ? '✅' : '⚠️ '} ${pr.url}\n       ${pr.note}${pr.count !== null ? ` · 命中 ${pr.count} 条` : ''}`);
    }
    /* 自动探测：这个站有没有公开接口 / llms.txt / OpenAPI 描述 */
    const origins = [...new Set([...c.endpoints.map((e) => originOf(e.url)), originOf(c.url)].filter(Boolean))].slice(0, 2);
    const auto = await autoProbe(origins, kw);
    const derived = deriveAuto({ probes, auto });
    console.error(`    🔎 自动探测：${derived.ease || '未知'}　${derived.evidence.join(' · ') || '无额外线索'}`);
    const best = probes.find((p) => p.ok) || probes[0] || null;
    results.push({
      ...c,
      probes: probes.map(slimProbe),
      auto: (auto || []).map(slimProbe),
      autoNote: derived,
      kind: best ? (best.declaredKind !== 'unknown' ? best.declaredKind : best.kind) : 'unknown',
      status: probes.some((p) => p.ok) ? '可达' : (probes.length ? '需人工确认' : '未探活'),
    });
  }

  const reg = readRegistry();
  const prevNames = new Set([...BUILTIN_SOURCES.map((b) => b.name.toLowerCase()), ...reg.discovered.map((d) => d.name.toLowerCase())]);
  const fresh = results.filter((r) => !prevNames.has(r.name.toLowerCase()));
  reg.lastDiscovery = new Date().toISOString().slice(0, 10);
  // 重复登记也要刷新探活结果（同名覆盖，不追加）
  const merged = [];
  for (const r of results) {
    const i = reg.discovered.findIndex((d) => d.name.toLowerCase() === r.name.toLowerCase());
    const prev = i >= 0 ? reg.discovered[i] : null;
    // 这一轮算不算「取到了东西」：登记端点可达，或自动探到可用接口
    const ok = !!(r.probes.some((p) => p.ok) || r.autoNote.ease === '简单');
    const hist = [...((prev && prev.probeHistory) || []), { at: reg.lastDiscovery, ok, ease: r.autoNote.ease }].slice(-5);
    let streak = 0;
    for (let k = hist.length - 1; k >= 0; k--) { if (!hist[k].ok) streak++; else break; }
    const flapping = hist.some((h) => h.ok) && hist.some((h) => !h.ok);
    const entry = { ...r, status: '已发现未接', at: reg.lastDiscovery, probeHistory: hist, failStreak: streak, flapping };
    if (i >= 0) reg.discovered[i] = { ...reg.discovered[i], ...entry };
    else merged.push(entry);
  }
  reg.discovered = [...reg.discovered, ...merged];
  reg.registered = results.map((r) => ({ name: r.name, url: r.url, category: r.category, status: '已发现未接', at: reg.lastDiscovery }));
  try { mkdirSync(CACHE_DIR, { recursive: true }); writeFileSync(registryPath(), JSON.stringify(reg, null, 2)); } catch (e) { /* ignore */ }

  if (docPath) {
    const L = [];
    L.push('# 数据源清单');
    L.push(`\n上次发现：${reg.lastDiscovery}　（节奏：每 ${DISCOVERY_DAYS} 天一次）`);
    L.push('\n> 「自动判定」由脚本探活派生：每次跑 `--sources` 重新探测并刷新，无需手工维护。');
    L.push('\n## 已接入的源（脚本内置适配器）');
    L.push('\n| 源 | 类别 | 取数方式 |');
    L.push('|----|------|----------|');
    for (const b of BUILTIN_SOURCES) L.push(`| ${b.name} | ${b.category} | ${b.kind} |`);
    L.push('\n## 本次登记的候选');
    L.push(...registryDocRows(results));
    L.push('\n> 生命周期由探活历史自动维护：连续 2 轮失败 → 疑似失效；3 轮 → 建议移除；时好时坏 → 不稳定。');
    L.push('> 移除用 `node scripts/skill-scan.mjs --sources-drop "<源名>"`（同时删 registry 与候选清单）；只看建议用 `--sources-prune`。');
    L.push(`\n新站（此前未登记）**${fresh.length}** 个：${fresh.map((f) => f.name).join('、') || '无'}`);
    writeFileSync(docPath, L.join('\n'));
    console.error(`\n数据源清单已写入 ${docPath}`);
  }
  console.error(`\n已登记 ${results.length} 个候选，其中新站 ${fresh.length} 个；registry：${registryPath()}`);
  return reg;
}

/** 只看登记状态与上次发现时间 */
function showSources(docPath) {
  const reg = readRegistry();
  const days = reg.lastDiscovery
    ? Math.floor((Date.now() - Date.parse(`${reg.lastDiscovery}T00:00:00Z`)) / 864e5)
    : null;
  console.log(`\n## 数据源清单\n`);
  console.log(`上次发现：${reg.lastDiscovery || '从未'}${days !== null ? `（距今 ${days} 天${days > DISCOVERY_DAYS ? '，已超期，该跑一次发现' : ''}）` : ''}`);
  console.log(`\n已接入的源（${BUILTIN_SOURCES.length} 个）：`);
  for (const b of BUILTIN_SOURCES) console.log(`  · ${b.name}　[${b.category}]　${b.kind}`);
  if (reg.discovered.length) {
    console.log(`\n登记过的候选（${reg.discovered.length} 个）：`);
    for (const d of reg.discovered) {
      const life = lifecycleOf(d);
      const flag = life.state === '正常' ? '' : `　⚠️ ${life.state}（${life.hint}）`;
      console.log(`  · ${d.name}　[${d.category}]　${d.status}${flag}`);
    }
    const suspects = reg.discovered.filter((d) => lifecycleOf(d).state !== '正常');
    if (suspects.length) {
      console.log(`\n其中 ${suspects.length} 个需要处理：`);
      for (const d of suspects) console.log(`  · ${d.name}　${lifecycleOf(d).state} —— ${lifecycleOf(d).hint}`);
      console.log('  建议移除：node scripts/skill-scan.mjs --sources-drop "<源名>"');
    }
  }
  if (docPath) {
    const L = [`# 数据源清单\n`, `上次发现：${reg.lastDiscovery || '从未'}${days !== null ? `（距今 ${days} 天）` : ''}\n`];
    L.push('## 已接入的源\n');
    L.push('| 源 | 类别 | 取数方式 |\n|----|------|----------|');
    for (const b of BUILTIN_SOURCES) L.push(`| ${b.name} | ${b.category} | ${b.kind} |`);
    if (reg.discovered.length) {
      L.push('\n## 登记过的候选\n');
      L.push(...registryDocRows(reg.discovered));
      L.push('\n> 生命周期由探活历史自动维护：连续 2 轮失败 → 疑似失效；3 轮 → 建议移除；时好时坏 → 不稳定。');
      L.push('> 移除用 `node scripts/skill-scan.mjs --sources-drop "<源名>"`（同时删 registry 与候选清单）；只看建议用 `--sources-prune`。');
    }
    writeFileSync(docPath, L.join('\n'));
    console.error(`\n数据源清单已写入 ${docPath}`);
  }
}

/* ───────────────────────── 数据源清单（registry） ───────────────────────── */

/** 本地 Linkly 快照：数据日期、距今天数、文件数 */
function linklySnapshot() {
  const hits = cacheList('linkly-');
  if (!hits.length) return { date: '', ageDays: null, files: 0 };
  const dates = [...new Set(hits.map((h) => h.date))].filter((d) => d !== '未知').sort();
  const date = dates[dates.length - 1] || '';
  const files = hits.filter((h) => h.date === date).length;
  const ageDays = date ? Math.max(0, Math.floor((Date.now() - Date.parse(`${date}T00:00:00Z`)) / 864e5)) : null;
  return { date, ageDays, files };
}

/** 各数据源的取数方式与新鲜度（阈值：FRESH_DAYS 天） */
function freshnessRows() {
  const lk = linklySnapshot();
  const rows = [
    { source: 'skills.sh 搜索 API', mode: '实时', detail: '每次检索都联网取', ageDays: null, state: 'live' },
    { source: 'ClawHub 搜索 API', mode: '实时', detail: '每次检索都联网取', ageDays: null, state: 'live' },
    { source: 'KillerSkills', mode: '实时', detail: '每次检索都联网取', ageDays: null, state: 'live' },
    { source: 'Linkly 跨源 CSV', mode: '本地快照', detail: '', ageDays: lk.ageDays, state: 'live' },
    { source: 'GitHub 仓库信息 / 目录树 / SKILL.md 描述', mode: '本地缓存', detail: '缓存 12–24 小时，过期自动重取', ageDays: null, state: 'auto' },
    { source: 'ClawHub 站内统计 · SkillsReview 评价', mode: '本地缓存', detail: '缓存 12 小时，过期自动重取', ageDays: null, state: 'auto' },
  ];
  const row = rows[3];
  if (lk.ageDays === null) {
    row.state = 'miss';
    row.detail = '本地无快照（首次会联网拉取）';
  } else if (lk.ageDays > FRESH_DAYS) {
    row.state = 'stale';
    row.detail = `数据日期 ${lk.date}，距今 ${lk.ageDays} 天，超过 ${FRESH_DAYS} 天阈值`;
  } else {
    row.state = 'fresh';
    row.detail = `数据日期 ${lk.date}，距今 ${lk.ageDays} 天（阈值 ${FRESH_DAYS} 天）`;
  }
  return rows;
}

/** 过期就重新拉取：目前只有 Linkly 快照需要手动触发，其余源本来就是实时或短缓存 */
function planRefresh(rows) {
  const actions = [];
  for (const r of rows) {
    if (r.state === 'stale' && r.source.startsWith('Linkly')) {
      FORCE_LINKLY = true;
      actions.push(`${r.source}：${r.detail} → 重新拉取最新快照`);
    }
  }
  return actions;
}

/** 检索完用真实结果回填状态（拿到新的数据日期、实时源是否无响应） */
function applySearchOutcome(rows, all, forced) {
  const lkRes = all.find((s) => s.source === 'Linkly 跨源数据');
  const row = rows.find((r) => r.source.startsWith('Linkly'));
  if (row) {
    const m = (lkRes && (lkRes.note || '').match(/数据日期 (\d{4}-\d{2}-\d{2})/));
    if (m) {
      const ageDays = Math.max(0, Math.floor((Date.now() - Date.parse(`${m[1]}T00:00:00Z`)) / 864e5));
      row.ageDays = ageDays;
      row.detail = `数据日期 ${m[1]}，距今 ${ageDays} 天（阈值 ${FRESH_DAYS} 天）`;
      row.state = forced ? 'refreshed' : (ageDays > FRESH_DAYS ? 'stale' : 'fresh');
    } else if (lkRes && /失败|无响应|跳过/.test(lkRes.note || '')) {
      row.state = 'stale';
      row.detail = `刷新失败，沿用旧快照（${(lkRes.note || '').slice(0, 50)}）`;
    }
  }
  for (const s of all) {
    const r = rows.find((x) => x.source === s.source || x.source.startsWith(s.source));
    if (r && r.state === 'live' && /无响应|失败/.test(s.note || '')) {
      r.state = 'dead';
      r.detail = `本次无响应（${String(s.note).slice(0, 40)}）`;
    }
  }
  return rows;
}

const FRESH_STATE_TEXT = {
  live: '实时',
  fresh: '最新',
  stale: '已过期',
  refreshed: '已重新拉取',
  miss: '无快照',
  auto: '过期自动重取',
  dead: '本次无响应',
};

function printFreshness(rows, actions) {
  console.error(`\n🔎 数据源新鲜度检查（阈值 ${FRESH_DAYS} 天）`);
  for (const r of rows) {
    console.error(`  · ${r.source}　[${r.mode}]　${r.detail}　→ ${FRESH_STATE_TEXT[r.state] || r.state}`);
  }
  if (actions.length) {
    for (const a of actions) console.error(`  ↻ ${a}`);
  }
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
  let csvs = new Map();   // file -> csv
  let date = '缓存';

  // 本地缓存始终读一份：既是常规路径，也是刷新失败时的回退
  const cachedCsvs = new Map();
  let cachedDate = '';
  for (const hit of cacheList('linkly-')) {
    const f = hit.file.replace(/^linkly-\d{4}-\d{2}-\d{2}-/, '');
    cachedCsvs.set(f, hit.content);
    cachedDate = hit.date;
  }

  // 优先用本地缓存（不限 24h，GitHub 限流时也能跑），避免每次都打 GitHub API
  if (!FORCE_LINKLY) {
    for (const [f, c] of cachedCsvs) csvs.set(f, c);
    if (csvs.size) date = cachedDate;
  }

  if (!csvs.size) {
    try {
      const tree = await getJSON('https://api.github.com/repos/LinklyAI/best-skills/git/trees/HEAD?recursive=1');
      if (!tree || !tree.tree) { out.note = '取仓库树失败'; if (cachedCsvs.size) { csvs = cachedCsvs; date = cachedDate; out.note += `，沿用 ${date} 的本地快照`; } return out; }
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
      if (cachedCsvs.size) {
        csvs = cachedCsvs;
        date = cachedDate;
        out.note += `；刷新失败，沿用 ${date} 的本地快照`;
      }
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
    } else if (s.source === 'skillmd') {
      for (const it of s.items) {
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.gen = normRisk(it.score?.gen) || e.gen;
        e.socket = normRisk(it.score?.socket) || e.socket;
        e.snyk = normRisk(it.score?.snyk) || e.snyk;
        e.srcs.add('skillmd');
      }
    } else if (s.source === 'claudeskills.club 榜单') {
      for (const it of s.items) {
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.srcs.add('claudeskills.club');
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
    } else if (s.source === 'GitHub 仓库搜索') {
      for (const it of s.items) {
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.ghStars = numOf(it.ghStars) || e.ghStars;
        e.ghSearch = true;
        e.srcs.add('GitHub 仓库搜索');
      }
    } else if (s.source === '中文社区') {
      for (const it of s.items) {
        if (!it.repo) continue;
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.installs = Math.max(e.installs, numOf(it.installs));
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.cn = true;
        e.cnSite = it.cnSite || '中文社区';
        e.srcs.add('中文社区');
      }
    } else if (s.source === '外部候选') {
      for (const it of s.items) {
        if (!it.repo) continue;
        const owner = (it.repo || '').split('/')[0];
        const e = get(`${owner}/${it.name}`.toLowerCase());
        e.name = it.name; e.owner = owner;
        e.repo = e.repo || it.repo || '';
        e.link = e.link || it.link;
        e.desc = e.desc || it.summary || '';
        e.external = true;
        e.srcs.add('外部候选');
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
      if (e.ghSearch || e.cn || e.external) { tiers.review.push(e); continue; }   // 中文 / 外部来源：没有安装量口径，但一定要送审计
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
    ['技能', '来源', '安装量'], [link, (it) => [...(it.srcs || it.sources || [])].join(' + '), inst]);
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

/** 对推荐列表逐条查 skills.sh 审计：先批量 tele/audit 拿 risk，再逐条拉五家明细
 *  memo：可选的 Map（键 repo/name），跨关键词组复用审计结果，避免同一仓库重复请求 */
async function auditSkills(entries, memo = null) {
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
    const memoKey = e.repo ? `${e.repo}/${e.name}` : '';
    if (memo && memoKey && memo.has(memoKey)) { out.push(memo.get(memoKey)); continue; }
    let detail = null;
    if (e.repo) {
      detail = await getJSON(`https://skills.sh/api/v1/skills/audit/${e.repo}/${e.name}`);
    }
    const row = {
      name: e.name, owner: e.owner, repo: e.repo || '', tier: e.tier || '', verdict: e.verdict || '',
      ksScore: e.ksScore || 0, installs: e.installs || 0, link: e.link || '', desc: e.desc || '',
      batch: e.repo ? (batch.get(`${e.repo}/${e.name}`) || null) : null,
      audits: detail && Array.isArray(detail.audits) ? detail.audits : [],
    };
    if (memo && memoKey) memo.set(memoKey, row);
    out.push(row);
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
    try {
      const t = await getJSON(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
      if (t && Array.isArray(t.tree)) {
        paths = t.tree.map((x) => x.path).filter((p) => p.toLowerCase().endsWith('skill.md'));
        cacheWrite(tk, JSON.stringify(paths));
      }
    } catch (e) {
      if (e && e.rateLimited) throw e;   // 限流交给上层处理
      return '';                            // 其它错误不致命：描述拿不到就算了
    }
  }
  let desc = '';
  const path = paths && paths.find((p) => p.includes(`/${slug}/`) || p.startsWith(`${slug}/`));
  if (path) {
    try {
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
    } catch (e) {
      /* 描述拿不到就算了，不让整轮挂掉 */
      desc = '';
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

/** 取中文描述：优先已存的译文 → 本地词典 → 在线翻译 */
function zhOf(desc, existing) {
  if (existing && hasCJK(existing)) return existing;
  const raw = String(desc || '');
  const t = raw.trim();
  if (!t) return '';
  if (hasCJK(t)) return t;            // 原文本来就是中文，直接用
  const d = zhDict();
  // 词典键可能是原始串（带尾部空格）也可能是 trim 过的，两种都试
  return d[raw] || d[t] || '';
}

/** 在线翻译：MyMemory 为主，Google gtx 为备；两者都失败时记下原因，不静默吞掉 */
async function translateToZh(text) {
  const t = String(text || '').trim();
  if (!t || hasCJK(t)) return '';
  const d = zhDict();
  if (d[t]) return d[t];
  STATS.translations += 1;

  // 主：MyMemory（免鉴权，有每日免费额度）
  try {
    const r = await getJSON(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(t)}&langpair=en|zh-CN`, { timeout: 15000 });
    const q = r && r.responseData && r.responseData.translatedText;
    if (typeof q === 'string' && hasCJK(q) && !/MYMEMORY WARNING/i.test(q)) {
      d[t] = q.replace(/\s+/g, ' ').trim();
      zhDictSave();
      return d[t];
    }
    if (/MYMEMORY WARNING|QUOTA/i.test(String(q || '')) || r.responseStatus === 429) {
      STATS.translationQuota = true;
      STATS.translationNote = 'MyMemory 今日免费翻译额度已用尽';
    }
  } catch (e) {
    STATS.translationFailures += 1;
  }

  // 备：Google gtx（部分网络不通，失败就跳过）
  try {
    const r2 = await getJSON(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=zh-CN&dt=t&q=${encodeURIComponent(t.slice(0, 900))}`, { timeout: 12000 });
    const arr = Array.isArray(r2) && Array.isArray(r2[0]) ? r2[0].map((x) => (x && x[0]) || '').join('') : '';
    if (arr && hasCJK(arr)) {
      d[t] = arr.replace(/\s+/g, ' ').trim();
      zhDictSave();
      STATS.translationFallback += 1;
      return d[t];
    }
  } catch { /* 备用源不可达就算了 */ }

  STATS.translationFailures += 1;
  return '';
}

/** 逐条收集人工口碑信号并计算 综合分 = 安全分 × 0.6 + 口碑分 × 0.4
 *  memo：可选的 Map（键 owner/name），跨关键词组复用，避免重复请求 GitHub */
async function collectReputation(auditRows, memo = null) {
  const out = [];
  let ghLimited = false;     // GitHub 限流后不再发请求，整轮继续跑（不因为配额把整轮结果丢掉）
  for (const r of auditRows) {
    const memoKey = `${String(r.owner || '').toLowerCase()}/${String(r.name || '').toLowerCase()}`;
    if (memo && memo.has(memoKey)) { out.push(memo.get(memoKey)); continue; }
    const rep = {};
    let ghNote = '';
    if (r.repo && !ghLimited) {
      try {
        rep.github = await ghRepo(r.repo);
      } catch (e) {
        if (e && e.rateLimited) { ghLimited = true; ghNote = 'GitHub API 限流（未认证 60 次/小时），本条起 GitHub 口碑缺失'; }
        else ghNote = `GitHub 读取失败：${e.message}`;
      }
    } else if (r.repo && ghLimited) {
      ghNote = 'GitHub API 限流，口碑信号缺失';
    }
    if (r.owner && !r.repo) rep.clawhub = await clawhubStats(r.owner, r.name);
    rep.skillsReview = await skillsReview(r.name);
    const scored = auditScore(r);
    const repScore = reputationScore(rep);
    const combined = scored.score === null ? null : Math.round(scored.score * 0.6 + repScore * 0.4);
    const desc = r.desc || (rep.clawhub && rep.clawhub.summary) || (r.repo ? await ghSkillDesc(r.repo, r.name) : '');
    const descZh = desc && !hasCJK(desc) ? await translateToZh(desc) : '';
    const row = {
      name: r.name, owner: r.owner, repo: r.repo, tier: r.tier, link: r.link, installs: r.installs,
      desc, descZh, securityScore: scored.score, grade: scored.grade, securityReasons: scored.reasons,
      providers: {
        gen: providerCell(r, 'Gen Agent Trust Hub'), socket: providerCell(r, 'Socket'), snyk: providerCell(r, 'Snyk'),
        runlayer: providerCell(r, 'Runlayer'), zeroleaks: providerCell(r, 'ZeroLeaks'),
      },
      reputation: rep, reputationScore: repScore, combined, note: ghNote,
    };
    if (memo) memo.set(memoKey, row);
    out.push(row);
  }
  if (ghLimited) console.error('  ⚠️ GitHub API 限流：口碑信号缺失，但安全分与结果照常输出（可设 GITHUB_TOKEN 提升到 5000 次/小时）');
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

function repSplit(rows) {
  const sorted = rows.filter((r) => r.combined !== null).sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const pending = rows.filter((r) => r.combined === null);
  return { sorted, pending };
}

function repClip(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : (t || '—');
}

/** TOP10 段（摘要与全文共用） */
function renderTop10(rows, keyword) {
  const clip = repClip;
  const { sorted } = repSplit(rows);
  const L = [];
  const top10 = sorted.slice(0, 10);
  L.push(`\n## 人工评价与综合推荐　关键词「${keyword}」`);
  L.push('\n口碑分：GitHub 星标（最多 40）+ fork（最多 20）+ ClawHub 站内星标（最多 15）+ 站内评论（最多 15）+ SkillsReview 评价数（最多 10）。');
  L.push('综合分 = 安全分 × 0.6 + 口碑分 × 0.4；无第三方安全分的不参与排序，标「待补安全评分」。');
  L.push('\n### TOP10 推荐');
  top10.forEach((r, i) => {
    L.push(`\n**${i + 1}. ${r.name}** — 综合 ${r.combined}（安全 ${r.securityScore} · 口碑 ${r.reputationScore}）`);
    L.push(`- 功能：${clip(zhOf(r.desc, r.descZh) || r.desc, 200)}`);
    L.push(`- 安全：${r.securityReasons.join('；')}`);
    L.push(`- 口碑：${repSignals(r.reputation)}`);
    L.push(`- 来源：${r.tier || '—'} · ${r.link || ''}`);
    if (r.repo) L.push(`- GitHub：https://github.com/${r.repo}`);
  });
  return { md: L.join('\n'), top10, sorted };
}

/** 其余段：其余带安全分的表格 + 待补安全评分 */
function renderRest(rows) {
  const clip = repClip;
  const { sorted, pending } = repSplit(rows);
  const top10n = Math.min(10, sorted.length);
  const L = [];
  if (sorted.length > top10n) {
    L.push(`\n### 其余带安全分的技能（${sorted.length - top10n} 条）`);
    L.push('');
  } else {
    L.push('\n### 全部带安全分的技能');
  }
  L.push('\n| 排名 | 技能 | 功能 | 综合分 | 安全分 | 口碑分 | 口碑信号 |');
  L.push('|------|------|------|--------|--------|--------|----------|');
  sorted.forEach((r, i) => {
    L.push(`| ${i + 1} | [${r.name}](${r.link || '#'}) | ${clip(zhOf(r.desc, r.descZh) || r.desc, 80).replace(/\|/g, '/')} | ${r.combined} | ${r.securityScore} | ${r.reputationScore} | ${repSignals(r.reputation)} |`);
  });
  if (pending.length) {
    L.push(`\n### 待补安全评分（${pending.length} 条）`);
    L.push('');
    L.push('| 技能 | 功能 | 口碑分 | 口碑信号 |');
    L.push('|------|------|--------|----------|');
    for (const r of pending.sort((a, b) => b.reputationScore - a.reputationScore)) {
      L.push(`| [${r.name}](${r.link || '#'}) | ${clip(zhOf(r.desc, r.descZh) || r.desc, 80).replace(/\|/g, '/')} | ${r.reputationScore} | ${repSignals(r.reputation)} |`);
    }
  }
  return L.join('\n');
}

function renderReputation(rows, keyword) {
  const { md } = renderTop10(rows, keyword);
  return md + '\n' + renderRest(rows);
}

/**
 * 摘要输出（--stdout summary，默认）：需求与关键词 + TOP10 表 + TOP10 明细 + 产出路径 + 本次消耗。
 * 目的是不把整份 md 灌进模型上下文；完整内容仍然写进 --md / --json / --html / --out-dir。
 */
function renderSummary({ requirement, core, groups, bestLabel, rows, keyword, outputs, usage, conclusion }) {
  const L = [];
  const clip = repClip;
  L.push('# 推荐结果摘要');
  if (requirement) L.push(`\n需求：${requirement}`);
  if (core && core.length) L.push(`核心关键词：${Array.isArray(core) ? core.join('、') : core}`);
  if (bestLabel) L.push(`选中关键词：**${bestLabel}**`);

  if (groups && groups.length) {
    L.push('\n## 关键词候选\n');
    L.push('| 组 | 关键词 | 分析分 | 命中 | 结论 |');
    L.push('|----|--------|--------|------|------|');
    for (const g of groups) {
      L.push(`| ${g.id} | ${g.label} | ${g.score} | ${g.hits ?? 0} | ${g.best ? '**选中（已完整搜索）**' : '备选（可切换）'} |`);
    }
  }

  if (rows && rows.length) {
    const { sorted, pending } = repSplit(rows);
    const top10 = sorted.slice(0, 10);
    L.push(`\n## TOP10 推荐　关键词「${keyword || ''}」\n`);
    L.push('| # | 技能 | 综合分 | 安全分 | 口碑分 | 来源 |');
    L.push('|---|------|--------|--------|--------|------|');
    top10.forEach((r, i) => {
      L.push(`| ${i + 1} | ${r.name} | ${r.combined} | ${r.securityScore} | ${r.reputationScore} | ${r.tier || '—'} |`);
    });
    if (pending.length) L.push(`\n_另有 ${pending.length} 条无第三方安全分，标「待补安全评分」，见结果文件。_`);

    L.push('\n## TOP10 明细\n');
    top10.forEach((r, i) => {
      L.push(`**${i + 1}. ${r.name}** — 综合 ${r.combined}（安全 ${r.securityScore} · 口碑 ${r.reputationScore}）`);
      L.push(`功能：${clip(zhOf(r.desc, r.descZh) || r.desc, 90)}`);
      L.push(`安全：${clip((r.securityReasons || []).join('；'), 70)}　口碑：${clip(repSignals(r.reputation), 70)}`);
      L.push(`来源：${r.tier || '—'}${r.repo ? ` · https://github.com/${r.repo}` : ` · ${r.link || ''}`}`);
    });
  }

  if (conclusion) {
    const c = String(conclusion).trim();
    if (c) {
      // 结论文件自带标题时不再重复加一层
      if (!/^#{1,3}\s/m.test(c)) L.push('\n## 结论（模型综合判断）\n');
      L.push(c);
      L.push('');
    }
  }

  if (outputs && outputs.length) {
    L.push('\n## 产出文件\n');
    for (const o of outputs) L.push(`- ${o}`);
  }

  if (usage) {
    L.push('\n## 本次运行消耗\n');
    L.push(`- 总耗时：${fmtMs(usage.totalMs || 0)}`);
    L.push(`- 网络请求：${usage.requests || 0} 次（失败 ${usage.failures || 0}，缓存命中 ${usage.cacheHits || 0}）`);
    L.push(`- 描述翻译：${usage.translations || 0} 次（失败 ${usage.translationFailures || 0}，备用源 ${usage.translationFallback || 0}）`);
    if (usage.translationQuota) L.push(`- ⚠️ ${usage.translationNote || 'MyMemory 今日免费额度已用尽'}`);
    L.push(`- Token：${usage.tokens ? tokenTextPlain(usage.tokens) : '未采集（脚本自身不调用 LLM；用 --usage 传入本次运行的 token 用量）'}`);
  }

  L.push('\n_完整结果见 --md / --json / --html / --out-dir 产出文件；加 `--stdout full` 可打印完整 Markdown。_');
  return L.join('\n');
}

/** 按 --stdout 模式输出 */
function emitStdout(fullMd, summaryMd) {
  if (STDOUT_MODE === 'quiet') return;
  console.log(STDOUT_MODE === 'full' ? fullMd : summaryMd);
}


function serialiseReputation(rows) {
  return rows.map((r) => ({
    name: r.name, owner: r.owner, repo: r.repo, tier: r.tier, link: r.link, installs: r.installs, desc: r.desc || '', descZh: zhOf(r.desc, r.descZh),
    securityScore: r.securityScore, grade: r.grade, reputationScore: r.reputationScore,
    combined: r.combined, providers: r.providers || {}, reputation: r.reputation, securityReasons: r.securityReasons,
  }));
}


/** 迷你 Markdown → HTML：够写结论（标题/列表/表格/加粗/代码/链接/分隔线） */
function mdToHtml(md) {
  const inline = (t) => htmlEsc(t)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  const lines = String(md || '').split(/\r?\n/);
  let list = null;      // 'ul' | 'ol'
  let table = null;     // 表头数组
  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const closeTable = () => {
    if (table) {
      const head = table.head; const rows = table.rows;
      out.push(`<table class="concl"><thead><tr>${head.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      table = null;
    }
  };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (/^[-: |]+$/.test(line.replace(/[|]/g, ''))) continue;   // 分隔行
      closeList();
      if (!table) { table = { head: cells, rows: [] }; }
      else table.rows.push(cells);
      continue;
    }
    closeTable();
    if (!line.trim()) { closeList(); continue; }
    const h = line.match(/^(#{2,4})\s+(.*)$/);
    if (h) { closeList(); out.push(`<h3>${inline(h[2])}</h3>`); continue; }
    if (/^\s*([-*])\s+/.test(line)) {
      if (list !== 'ul') { closeList(); out.push('<ul>'); list = 'ul'; }
      out.push(`<li>${inline(line.replace(/^\s*[-*]\s+/, ''))}</li>`); continue;
    }
    const o = line.match(/^\s*\d+\.\s+(.*)$/);
    if (o) {
      if (list !== 'ol') { closeList(); out.push('<ol>'); list = 'ol'; }
      out.push(`<li>${inline(o[1])}</li>`); continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) { closeList(); out.push('<hr>'); continue; }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList(); closeTable();
  return out.join('\n');
}

/** 读模型写的结论文件（markdown），渲染成页面顶部的「结论」区块 */
function readConclusion(file) {
  if (!file) return null;
  try {
    const md = readFileSync(file, 'utf8');
    if (!md.trim()) return null;
    return { file, md, html: mdToHtml(md) };
  } catch (e) {
    console.error(`⚠️ 结论文件读不了，已忽略：${file}（${e.message}）`);
    return null;
  }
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
  td{padding:10px;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere;word-break:break-word}
  .conclbody{font-size:14px;line-height:1.75;color:var(--ink-2)}
  .conclbody h3{font-family:var(--serif);font-size:17px;margin:16px 0 6px}
  .conclbody ul,.conclbody ol{margin:6px 0 12px;padding-left:22px}
  .conclbody li{margin:4px 0}
  .conclbody p{margin:8px 0}
  .conclbody code{font-family:var(--mono);font-size:12px;background:var(--paper-2);padding:1px 5px;border-radius:3px}
  .conclbody strong{color:var(--ink)}
  .conclbody hr{border:none;border-top:1px solid var(--line);margin:16px 0}
  table.concl{margin:8px 0 12px}
  table.srcfold{table-layout:fixed}
  table.srcfold th:nth-child(1),table.srcfold td:nth-child(1){width:13%}
  table.srcfold th:nth-child(2),table.srcfold td:nth-child(2){width:26%}
  table.srcfold th:nth-child(3),table.srcfold td:nth-child(3){width:30%}
  table.srcfold th:nth-child(4),table.srcfold td:nth-child(4){width:8%}
  table.srcfold th:nth-child(5),table.srcfold td:nth-child(5){width:23%}
  td.n,th.n{text-align:right;font-family:var(--mono)}
  td a{color:var(--ink);text-decoration:none;border-bottom:1px solid var(--line)}
  td a:hover{color:var(--accent-ink)}
  .small{font-size:12px;color:var(--ink-2)}
  td a .ext{font-size:10px;color:var(--ink-3);margin-left:5px;vertical-align:2px}
  td a:hover .ext{color:var(--accent-ink)}
  #sources tbody td:first-child a{border-bottom-color:var(--line)}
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
  /* 关键词 */
  .kwbar{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0 22px}
  .kwchip{font-family:var(--mono);font-size:13px;padding:7px 12px;border:1px solid var(--line);background:var(--paper-2);
    color:var(--ink-2);cursor:pointer;border-radius:2px;text-align:left;line-height:1.35}
  .kwchip:hover{border-color:var(--accent);color:var(--accent-ink)}
  .kwchip b{font-weight:600;color:var(--ink)}
  .kwchip span{display:block;font-size:11px;color:var(--ink-3)}
  .kwchip em{font-style:normal;font-size:10px;background:var(--accent);color:#fff;padding:1px 5px;border-radius:2px;margin-left:6px}
  .kwchip.active{border-color:var(--accent);background:#fff;box-shadow:inset 0 0 0 1px var(--accent)}
  .kwchip.active b{color:var(--accent-ink)}
  .kwchip em.pend{background:var(--ink-3)}
  .kwchip.lazy{border-style:dashed}
  .kwchip.loading{border-color:var(--accent);background:#fff}
  .kwchip.loading span{color:var(--accent-ink)}
  .kwview[hidden]{display:none}
  .kwpending{border:1px dashed var(--line);background:var(--paper-2);padding:18px 20px;border-radius:2px;margin:0 0 18px}
  .kwpendmsg{font-family:var(--mono);font-size:13px;color:var(--ink-2);margin:0 0 12px}
  .kwpendmsg.err{color:var(--danger,#b3261e)}
  .kwrun{font-family:var(--mono);font-size:12px;padding:7px 14px;border:1px solid var(--accent);background:var(--accent);color:#fff;
    cursor:pointer;border-radius:2px}
  .kwrun:hover{filter:brightness(1.08)}
  .kwreasons ul{margin:6px 0 14px;padding-left:18px;font-size:12px;color:var(--ink-2)}
  .kwreasons li{margin:3px 0}
  .kwreasons li:first-child{color:var(--ink)}
  .spinner{display:inline-block;width:11px;height:11px;border:2px solid var(--line);border-top-color:var(--accent);
    border-radius:50%;animation:kwspin .7s linear infinite;vertical-align:-1px;margin-right:7px}
  @keyframes kwspin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){ .spinner{animation:none} }
  .kwmeta{font-family:var(--mono);font-size:12px;color:var(--ink-3);margin:0 0 16px}
  .cmdrow{display:flex;align-items:flex-start;gap:10px;margin:10px 0}
  .cmdrow code{flex:1;word-break:break-all;white-space:pre-wrap;line-height:1.5}
  .cmdrow button{font-family:var(--mono);font-size:12px;padding:4px 10px;border:1px solid var(--line);background:var(--paper-2);
    color:var(--ink-2);cursor:pointer;border-radius:2px}
  .cmdrow button:hover{border-color:var(--accent);color:var(--accent-ink)}
  /* 左侧固定导航 */
  .sidenav{position:fixed;top:0;left:0;bottom:0;width:216px;padding:26px 16px 26px 22px;border-right:1px solid var(--line);
    background:rgba(246,242,234,.93);backdrop-filter:blur(8px);overflow-y:auto;z-index:6}
  .sidenav .navtitle{font-family:var(--mono);font-size:11px;letter-spacing:.16em;color:var(--ink-3);text-transform:uppercase;margin-bottom:4px}
  .sidenav .navsub{font-family:var(--mono);font-size:11px;color:var(--ink-3);margin-bottom:16px;line-height:1.5}
  .sidenav a{display:flex;align-items:baseline;gap:8px;padding:8px 10px;margin-bottom:2px;font-size:13px;color:var(--ink-2);
    text-decoration:none;border-left:2px solid transparent;border-radius:0 2px 2px 0;transition:color .15s,border-color .15s,background .15s}
  .sidenav a:hover{color:var(--accent-ink);border-left-color:var(--line);background:var(--paper-2)}
  .sidenav a.active{color:var(--accent-ink);border-left-color:var(--accent);font-weight:600;background:var(--paper-2)}
  .sidenav .n{margin-left:auto;font-family:var(--mono);font-size:11px;color:var(--ink-3)}
  .sidenav a.active .n{color:var(--accent-ink)}
  .sidenav .foot{margin-top:22px;padding-top:14px;border-top:1px solid var(--line);font-family:var(--mono);font-size:11px;color:var(--ink-3);line-height:1.6}
  @media (max-width:1180px){ .sidenav{display:none} }
  @media (min-width:1181px){ body{padding-left:234px} }
  footer{margin-top:70px;border-top:1px solid var(--line);padding-top:20px;font-size:12px;color:var(--ink-3);font-family:var(--mono)}
  @media (max-width:720px){
    .row{grid-template-columns:44px 1fr;gap:14px}
    .rank{font-size:34px}
    .score{grid-column:1 / -1;text-align:left;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    .bar{flex:1;min-width:120px}
    .barb{justify-content:flex-start}
  }
`;

/** 单条技能卡片（TOP10 里的一条） */
function htmlSkillCard(r, i) {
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
  return `<div class="row">
      <div class="rank">${String(i + 1).padStart(2, '0')}<span>#${i + 1}</span></div>
      <div>
        <a class="name" href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a><span class="repo">${htmlEsc(r.repo || r.owner || '')}</span>
        <p class="d">${htmlEsc(zhOf(r.desc, r.descZh) || r.desc || '')}</p>
        <div class="tags">${chips(r)}</div>
        <div class="links"><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">skills.sh</a>${r.repo ? `<a href="https://github.com/${htmlEsc(r.repo)}" target="_blank" rel="noopener">GitHub ↗</a>` : ''}</div>
      </div>
      <div class="score">${r.combined === null || r.combined === undefined
    ? '<div class="big">—<small> 未评分</small></div><div class="bar"><i style="width:0%"></i></div><div class="barb"><span>该组只做了检索，未做五家审计</span></div>'
    : `<div class="big">${r.combined}<small> / 100</small></div><div class="bar"><i style="width:${Math.max(0, Math.min(100, r.combined))}%"></i></div><div class="barb"><span>安全 <b>${r.securityScore}</b></span><span>口碑 <b>${r.reputationScore}</b></span></div>`}</div>
    </div>`;
}

/**
 * 一组关键词的「推荐理由」：人工说明（这组想召回什么）+ 脚本评分理由（逐条）。
 * 所有候选组都带理由，不只是选中那一组。
 */
function groupReasons(g) {
  const out = [];
  if (g.note) out.push(`这组想召回什么：${g.note}`);
  for (const r of (g.reasons || [])) out.push(String(r));
  return out;
}

/** 组视图里的「推荐理由」折叠块 */
function renderReasonsBlock(g) {
  const list = groupReasons(g);
  if (!list.length) return '';
  return `<details class="kwreasons"><summary>推荐理由<span class="s">${list.length} 条</span></summary>`
    + `<ul>${list.map((r) => `<li>${htmlEsc(r)}</li>`).join('')}</ul></details>`;
}

/**
 * 单个关键词组的结果视图。
 * 既用于首屏渲染，也用于「点击其它关键词后按需检索」拿到结果时的回填（服务端复用本函数）。
 */
function renderGroupView(g, opts = {}) {
  const searchCmd = opts.searchCmd || `node skill-scan.mjs "${g.label}" --audit --md scan-${g.id}.md --json scan-${g.id}.json --html 推荐-${g.id}.html`;
  const items = g.items || [];

  if (g.loaded === false) {
    return `<div class="kwview" data-g="${htmlEsc(g.id)}" data-loaded="0"${g.best ? '' : ' hidden'}>
        <p class="kwmeta">分析分 ${g.score}${g.note ? `　·　${htmlEsc(g.note)}` : ''}</p>
        ${renderReasonsBlock(g)}
        <div class="kwpending">
          <p class="kwpendmsg">这组还没检索过。点上面的「${htmlEsc(g.label)}」按钮开始检索（约 30–90 秒，含 API 层 + 五家审计 + 口碑）。</p>
          <button type="button" class="kwrun" data-run="${htmlEsc(g.id)}">检索「${htmlEsc(g.label)}」</button>
        </div>
        <details>
          <summary>用这组关键词完整重搜<span class="s">含浏览器层与五家审计</span></summary>
          <div class="cmdrow"><code>${htmlEsc(searchCmd)}</code><button type="button" data-copy>复制命令</button></div>
        </details>
      </div>`;
  }

  const scored = items.filter((i) => i.rep && i.combined !== null)
    .sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const unscored = items.filter((i) => i.rep && i.combined === null);
  const hitRows = items.map((i, idx) => `<tr>
        <td class="n">${idx + 1}</td>
        <td><a href="${htmlEsc(i.link || '#')}" target="_blank" rel="noopener">${htmlEsc(i.name)}</a><div class="small">${htmlEsc(i.repo || i.owner || '')}</div></td>
        <td><span class="tag">${htmlEsc(i.tier || '—')}</span></td>
        <td class="n">${i.installs || '—'}</td>
        <td class="n">${i.combined === null ? '—' : i.combined}</td>
        <td class="small">${htmlEsc(i.rep ? (zhOf(i.rep.desc, i.rep.descZh) || i.rep.desc || '') : (zhOf(i.desc) || i.desc || ''))}</td>
      </tr>`).join('');

  const cnLeads = g.cnLeads || [];
  const cnSection = cnLeads.length ? `
        <details>
          <summary>中文社区线索<span class="s">${cnLeads.length} 条 · 中文来源</span></summary>
          <p class="note">中文社区里提到过的内容（文章 / 视频）。没有指向具体 skill 仓库的条目<b>不参与评分</b>——这是「中文视角下大家在用什么」的线索；带 GitHub 仓库的已经转成候选并送去审计打分。</p>
          <table>
            <thead><tr><th>来源</th><th>标题</th><th>作者</th><th class="n">播放/浏览</th><th>相关仓库</th></tr></thead>
            <tbody>${cnLeads.map((l) => `<tr>
              <td class="small">${htmlEsc(l.site)}</td>
              <td><a href="${htmlEsc(l.link || '#')}" target="_blank" rel="noopener">${htmlEsc(l.title)}</a><div class="small">${htmlEsc((l.summary || '').slice(0, 90))}</div></td>
              <td class="small">${htmlEsc(l.author)}</td>
              <td class="n">${l.views ? Number(l.views).toLocaleString('en-US') : '—'}</td>
              <td class="small">${(l.repos || []).map((r) => `<a href="https://github.com/${htmlEsc(r)}" target="_blank" rel="noopener">${htmlEsc(r)}</a>`).join('、') || '—'}</td>
            </tr>`).join('')}</tbody>
          </table>
        </details>` : '';

  return `<div class="kwview" data-g="${htmlEsc(g.id)}" data-loaded="1"${g.best ? '' : ' hidden'}>
        <p class="kwmeta">分析分 ${g.score}${g.note ? `　·　${htmlEsc(g.note)}` : ''}</p>
        ${renderReasonsBlock(g)}
        ${scored.length
    ? `<h3>该组 TOP${Math.min(10, scored.length)}（按综合分）</h3>${scored.slice(0, 10).map((i) => htmlSkillCard(i.rep, scored.slice(0, 10).indexOf(i))).join('')}`
    : '<p class="note">该组命中的技能都没有第三方审计记录，按约定不下载源码、不参与评分。</p>'}
        ${unscored.length ? `<p class="note">该组另有 ${unscored.length} 条待补安全评分（不参与排名）：${unscored.map((i) => i.name).slice(0, 6).join('、')}${unscored.length > 6 ? ' 等' : ''}</p>` : ''}
        ${cnSection}
        <details open>
          <summary>该组命中明细<span class="s">${items.length} 条</span></summary>
          <table>
            <thead><tr><th>#</th><th>技能</th><th>分档</th><th class="n">安装量</th><th class="n">综合</th><th>功能</th></tr></thead>
            <tbody>${hitRows}</tbody>
          </table>
        </details>
        <details>
          <summary>用这组关键词完整重搜<span class="s">含浏览器层与五家审计</span></summary>
          <div class="cmdrow"><code>${htmlEsc(searchCmd)}</code><button type="button" data-copy>复制命令</button></div>
          <p class="note">这组目前只跑了 API 层检索；完整重搜会另存一套 md / json / html 结果。</p>
        </details>
      </div>`;
}

/** 「其余带安全分的技能」表格（按需加载时也要能单独重渲染） */
function renderRestTable(rows) {
  const sorted = rows.filter((r) => r.combined !== null).sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const rest = sorted.slice(10);
  return rest.map((r, i) => `<tr>
      <td class="n">${i + 11}</td>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a><div class="small">${htmlEsc(r.repo || r.owner || '')}</div></td>
      <td class="small">${htmlEsc(zhOf(r.desc, r.descZh) || r.desc || '')}</td>
      <td class="n">${r.combined}</td><td class="n">${r.securityScore}</td><td class="n">${r.reputationScore}</td>
    </tr>`).join('');
}

/** 「待补安全评分」表格 */
function renderPendingTable(rows) {
  const pending = rows.filter((r) => r.combined === null).sort((a, b) => b.reputationScore - a.reputationScore);
  return pending.map((r) => `<tr>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a></td>
      <td class="small">${htmlEsc(zhOf(r.desc, r.descZh) || r.desc || '')}</td>
      <td class="n">${r.reputationScore}</td>
      <td class="small">${htmlEsc((r.reputation && r.reputation.clawhub) ? `ClawHub ${r.reputation.clawhub.stars}★ · ${r.reputation.clawhub.installs} 次安装` : '')}</td>
    </tr>`).join('');
}

function renderHtmlReputation(rows, curated, keyword, kwInfo = null, usage = null, freshRows = null, srcInfo = null, conclusion = null) {
  const sorted = rows.filter((r) => r.combined !== null).sort((a, b) => (b.combined - a.combined) || (b.installs - a.installs));
  const top = sorted.slice(0, 10);
  const rest = sorted.slice(10);
  const pending = rows.filter((r) => r.combined === null).sort((a, b) => b.reputationScore - a.reputationScore);
  const highCount = curated && curated.tiers && curated.tiers.high ? curated.tiers.high.length : 0;
  const today = new Date().toISOString().slice(0, 10);
  const kwGroups = kwInfo ? kwInfo.groups : [];
  const kwBest = kwGroups.find((g) => g.best);
  const lazyGroups = kwGroups.filter((g) => g.loaded === false).length;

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

  const card = htmlSkillCard;

  const restRows = rest.map((r, i) => `<tr>
      <td class="n">${i + 11}</td>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a><div class="small">${htmlEsc(r.repo || r.owner || '')}</div></td>
      <td class="small">${htmlEsc(zhOf(r.desc, r.descZh) || r.desc || '')}</td>
      <td class="n">${r.combined}</td><td class="n">${r.securityScore}</td><td class="n">${r.reputationScore}</td>
    </tr>`).join('');

  const pendingRows = pending.map((r) => `<tr>
      <td><a href="${htmlEsc(r.link || '#')}" target="_blank" rel="noopener">${htmlEsc(r.name)}</a></td>
      <td class="small">${htmlEsc(zhOf(r.desc, r.descZh) || r.desc || '')}</td>
      <td class="n">${r.reputationScore}</td>
      <td class="small">${htmlEsc((r.reputation && r.reputation.clawhub) ? `ClawHub ${r.reputation.clawhub.stars}★ · ${r.reputation.clawhub.installs} 次安装` : '')}</td>
    </tr>`).join('');

  /* 关键词切换器：每个组一个视图，切换即换一组结果 */
  const kwChips = kwGroups.map((g) => `<button class="kwchip${g.best ? ' active' : ''}${g.loaded === false ? ' lazy' : ''}" data-g="${htmlEsc(g.id)}" data-label="${htmlEsc(g.label)}" data-note="${htmlEsc(`${g.hits} 条命中 · ${g.scored} 条有第三方评分`)}" data-loaded="${g.loaded === false ? '0' : '1'}" title="${htmlEsc(groupReasons(g).join('；'))}" type="button">
      <b>${htmlEsc(g.label)}</b>${g.best ? '<em>最优</em>' : ''}${g.loaded === false ? '<em class="pend">未检索</em>' : ''}<span>${g.loaded === false ? '点击后按需检索' : `${g.hits} 条命中 · ${g.scored} 条有第三方评分`}</span></button>`).join('');

  const kwViews = kwGroups.map((g) => renderGroupView(g, { searchCmd: `node skill-scan.mjs "${g.label}" --audit --md scan-${g.id}.md --json scan-${g.id}.json --html 推荐-${g.id}.html` })).join('');

  const regenPanel = kwInfo ? `<details id="regen">
      <summary>重新生成关键词<span class="s">改关键词文件后重跑</span></summary>
      <p class="note">关键词由模型按需求生成，静态页面无法自己重生成。流程：① 让模型按需求重写关键词文件（${htmlEsc(kwInfo.docPath || 'keywords.json')}）② 用新文件重跑脚本。页面上每个关键词组都附了「用这组关键词完整重搜」的命令。</p>
      <div class="cmdrow"><code>${htmlEsc(kwInfo.cmd || '')}</code><button type="button" data-copy>复制命令</button></div>
      ${kwInfo.requirement ? `<p class="note">当前需求：${htmlEsc(kwInfo.requirement)}${kwInfo.core && kwInfo.core.length ? `（核心词：${htmlEsc(kwInfo.core.join('、'))}）` : ''}</p>` : ''}
    </details>` : '';

  const conclusionSection = conclusion && conclusion.html ? `<section id="conclusion">
    <div class="sec-head"><h2>结论</h2><span class="n">模型综合判断 · 非评分</span></div>
    <div class="conclbody">${conclusion.html}</div>
    <p class="note">这一节是模型对本次结果的解读（哪些真值得装、哪些是同分噪声、怎么组合用），与下面的评分表是两回事——分数只反映安全与口碑，不代表贴合你的需求。</p>
  </section>` : '';

  const kwSection = kwInfo ? `<section id="keywords">
      <div class="sec-head"><h2>搜索关键词</h2><span class="n">${kwGroups.length} 组 · 清单文档 ${htmlEsc(kwInfo.docPath || '')}</span></div>
      ${kwGroups.length > 1 ? `<div class="kwbar">${kwChips}</div>
      <p class="kwmeta" id="kwhint">点上面的关键词可切换结果。${lazyGroups > 0 ? `其中 <b>${lazyGroups}</b> 组还没检索，点一下才会按需搜索（页面会提示「搜索中」）。` : '每个关键词都单独搜过，切换后显示该组自己的命中与评分。'}</p>` : `<p class="kwmeta">本页只含一组关键词「${htmlEsc((kwGroups[0] || {}).label || '')}」的结果${kwGroups[0] ? `（${kwGroups[0].hits} 条命中 · ${kwGroups[0].scored} 条有第三方评分）` : ''}。</p>`}
      ${regenPanel}
    </section>
    ` : '';

  const topSection = kwInfo
    ? `<div class="kwviews">${kwViews}</div>`
    : top.map(card).join('');

  const topCount = kwBest ? `${kwBest.hits} 条命中 · ${kwBest.scored} 条有第三方评分` : `${top.length} 条`;

  /* 左侧固定导航：按实际存在的区块生成，带条目数 */
  const navItems = [];
  if (conclusion && conclusion.html) navItems.push({ href: '#conclusion', label: '结论', n: null });
  if (kwInfo) navItems.push({ href: '#keywords', label: '搜索关键词', n: kwGroups.length });
  navItems.push({ href: '#top10', label: 'TOP10 推荐', n: top.length });
  navItems.push({ href: '#others', label: '其余带安全分的技能', n: rest.length });
  navItems.push({ href: '#pending', label: '待补安全评分', n: pending.length });
  navItems.push({ href: '#method', label: '评分口径', n: null });
  if (freshRows && freshRows.length) navItems.push({ href: '#fresh', label: '数据源新鲜度', n: freshRows.length });
  if (srcInfo) navItems.push({ href: '#sources', label: '数据源清单', n: srcInfo.builtin.length + srcInfo.discovered.length });
  if (usage) navItems.push({ href: '#cost', label: '本次运行消耗', n: null });

  const sidenav = navItems.length ? `<nav class="sidenav">
    <div class="navtitle">目录</div>
    <div class="navsub">${htmlEsc(keyword)}<br>${today}</div>
    ${navItems.map((it, i) => `<a href="${it.href}"${i === 0 ? ' class="active"' : ''} data-navn="${it.href}">${htmlEsc(it.label)}${it.n !== null ? `<span class="n">${it.n}</span>` : ''}</a>`).join('')}
    <div class="foot">生成脚本<br>skill-scan.mjs<br>单文件离线可用</div>
  </nav>` : '';

  /* 数据源新鲜度：检索前检查的结果 */
  const FRESH_CLS = { live: 'good', fresh: 'good', refreshed: 'good', auto: '', stale: 'warn', miss: 'warn', dead: 'warn' };
  const freshSection = freshRows && freshRows.length ? `<section id="fresh">
    <div class="sec-head"><h2>数据源新鲜度</h2><span class="n">检索前检查 · 阈值 ${FRESH_DAYS} 天</span></div>
    <table>
      <thead><tr><th>数据源</th><th>取数方式</th><th>说明</th><th>状态</th></tr></thead>
      <tbody>${freshRows.map((r) => `<tr>
        <td>${htmlEsc(r.source)}</td>
        <td class="small">${htmlEsc(r.mode)}</td>
        <td class="small">${htmlEsc(r.detail)}</td>
        <td><span class="tag ${FRESH_CLS[r.state] || ''}">${htmlEsc(FRESH_STATE_TEXT[r.state] || r.state)}</span></td>
      </tr>`).join('')}</tbody>
    </table>
    <p class="note">超过 ${FRESH_DAYS} 天的本地快照会自动重新拉取；实时源每次都联网；12–24 小时短缓存过期即自动重取。</p>
  </section>` : '';

  /* 数据源清单：已接入的源 + 上次发现时间 + 已发现未接的站 */
  const srcSection = srcInfo ? `<section id="sources">
    <div class="sec-head"><h2>数据源清单</h2><span class="n">已接入 ${srcInfo.builtin.length} 个${srcInfo.discovered.length ? ` · 已发现未接 ${srcInfo.discovered.length} 个` : ''}</span></div>
    <table>
      <thead><tr><th>源</th><th>类别</th><th>取数方式</th><th>状态</th></tr></thead>
      <tbody>
        ${srcInfo.builtin.map((b) => `<tr><td>${b.url ? `<a href="${htmlEsc(b.url)}" target="_blank" rel="noopener">${htmlEsc(b.name)}<span class="ext">↗</span></a>` : htmlEsc(b.name)}</td><td class="small">${htmlEsc(b.category)}</td><td class="small">${htmlEsc(b.kind)}</td><td><span class="tag good">${htmlEsc(b.status || '已接入')}</span></td></tr>`).join('')}
        ${srcInfo.discovered.map((d) => `<tr><td>${d.url ? `<a href="${htmlEsc(d.url)}" target="_blank" rel="noopener">${htmlEsc(d.name)}<span class="ext">↗</span></a>` : htmlEsc(d.name)}</td><td class="small">${htmlEsc(d.category || '')}</td><td class="small">${htmlEsc(d.kind || '')}</td><td><span class="tag warn">${htmlEsc(d.status || '已发现未接')}</span></td></tr>`).join('')}
      </tbody>
    </table>
    ${srcInfo.discovered.length ? `<details>
      <summary>为什么这 ${srcInfo.discovered.length} 个「已发现未接」的源还没接？（未接入原因 + 简单接入方案）</summary>
      <table class="srcfold">
        <thead><tr><th>源</th><th>未接入原因</th><th>简单接入方案</th><th>难度</th><th>自动探测</th></tr></thead>
        <tbody>
        ${srcInfo.discovered.map((d) => `<tr>
          <td>${d.url ? `<a href="${htmlEsc(d.url)}" target="_blank" rel="noopener">${htmlEsc(d.name)}<span class="ext">↗</span></a>` : htmlEsc(d.name)}${d.lifecycle && d.lifecycle.state !== '正常' ? `<br><span class="tag ${d.lifecycle.cls}">${htmlEsc(d.lifecycle.state)}${d.lifecycle.hint ? ` · ${htmlEsc(d.lifecycle.hint)}` : ''}</span>` : ''}</td>
          <td class="small">${htmlEsc(d.reason || '')}</td>
          <td class="small">${htmlEsc(d.approach || '—')}</td>
          <td><span class="tag ${d.ease === '简单' ? 'good' : (d.ease === '阻塞' ? 'warn' : '')}">${htmlEsc(d.ease || '—')}</span></td>
          <td class="small">${d.evidence && d.evidence.length
            ? `${htmlEsc(d.evidence.join(' · '))}<br><span class="tag">自动判定：${htmlEsc(d.autoEase || '—')}</span>`
            : '<span class="tag warn">未自动探测</span>'}</td>
        </tr>`).join('')}
        </tbody>
      </table>
      <p class="note">「已发现未接」= 登记过但脚本里还没有适配器函数，不是配置能解决的。接入要在 <code>skill-scan.mjs</code> 里写一个适配器；「自动探测」列是每次跑 <code>--sources</code> 重新探测得到的结论（llms.txt / openapi.json / api/skills / api/v1/skills 等公开入口），与手写结论冲突时以「已人工核实」为准。<br>退出机制：源名后带「疑似失效 / 建议移除 / 不稳定」标签的，是探活历史自动判出来的——连续 2 轮失败标疑似失效，3 轮建议移除，时好时坏标不稳定。移除用 <code>--sources-drop "&lt;源名&gt;"</code>（同时删 registry 与候选清单，不会复活），只看建议用 <code>--sources-prune</code>。</p>
    </details>` : ''}
    <p class="note">上次数据源发现：${srcInfo.lastDiscovery || '从未'}${srcInfo.ageDays !== null ? `（距今 ${srcInfo.ageDays} 天）` : ''}${srcInfo.overdue ? '　—　已超过一周，该跑一次「数据源发现」了' : ''}。发现步骤独立执行，用 <code>references/discovery-prompts.md</code> 里的提示词搜索新站，再登记进清单。</p>
  </section>` : '';

  /* 本次运行消耗：耗时（分阶段）+ 请求/缓存 + token */
  const costSection = usage ? `<section id="cost">
    <div class="sec-head"><h2>本次运行消耗</h2><span class="n">${htmlEsc(fmtMs(usage.totalMs))}</span></div>
    <div class="cards">
      <div class="card"><h4>总耗时</h4><p>${usage.partial ? '未记录（重渲染）' : `${htmlEsc(fmtMs(usage.totalMs))}（${(usage.totalMs / 1000).toFixed(1)} 秒）`}</p></div>
      <div class="card"><h4>网络与缓存</h4><p>${usage.partial ? '未记录（重渲染）' : `${usage.requests} 次请求${usage.failures ? `，${usage.failures} 次失败` : '，无失败'}；缓存命中 ${usage.cacheHits} 次 / 未命中 ${usage.cacheMiss} 次；翻译调用 ${usage.translations} 次。`}</p></div>
      <div class="card"><h4>模型 token</h4><p>${tokenText(usage.tokens)}</p></div>
      <div class="card"><h4>描述翻译</h4><p>${usage.partial ? '未记录（重渲染）' : translationText(usage)}</p></div>
    </div>
    ${(usage.stages || []).length ? `<table>
      <thead><tr><th>阶段</th><th class="n">耗时</th></tr></thead>
      <tbody>${usage.stages.map((s) => `<tr><td>${htmlEsc(s.stage)}</td><td class="n">${htmlEsc(fmtMs(s.ms))}</td></tr>`).join('')}</tbody>
    </table>` : '<p class="note">这份页面是重渲染的，原始运行记录里没有分阶段耗时。</p>'}
    <p class="note">耗时由脚本实测；token 用量来自 <code>--usage</code> 传入的运行记录，脚本自身不调用 LLM（描述翻译走 MyMemory 公共接口，不消耗 token）。</p>
  </section>` : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${htmlEsc(keyword)} 技能推荐 · TOP10</title>
<style>${HTML_STYLE}</style>
</head>
<body>
${sidenav}
<div class="wrap">
  <div class="kicker">${htmlEsc(keyword)} · Skill 推荐 · ${today}</div>
  <h1>10 个值得装的<br><span id="kwname">${htmlEsc(keyword)}</span> 技能</h1>
  <p class="lede">按「安全分 × 0.6 + 口碑分 × 0.4」排出的 TOP10。安全分取自 skills.sh 五家审计，口碑分取自 GitHub 星标、fork 与站内评论。每条都带中文功能说明和仓库地址。</p>
  <div class="meta">
    <span><b>${rows.length}</b> 个候选</span>
    <span><b>${sorted.length}</b> 条有第三方审计</span>
    <span><b>${pending.length}</b> 条待补安全评分</span>
    <span><b>${highCount}</b> 条高危已剔除</span>
  </div>
  ${conclusionSection}
  ${kwSection}
  <section id="top10">
    <div class="sec-head"><h2>TOP10 推荐</h2><span class="n" id="kwcount">${htmlEsc(topCount)}</span></div>
    ${topSection}
  </section>
  <section id="others">
    <div class="sec-head"><h2>其余带安全分的技能</h2><span class="n" id="restcount">${rest.length} 条</span></div>
    <table>
      <thead><tr><th>#</th><th>技能</th><th>功能</th><th class="n">综合</th><th class="n">安全</th><th class="n">口碑</th></tr></thead>
      <tbody id="restbody">${restRows}</tbody>
    </table>
  </section>
  <section id="pending">
    <div class="sec-head"><h2>待补安全评分</h2><span class="n" id="pendingcount">${pending.length} 条 · 不参与排名</span></div>
    <details open>
      <summary>这 ${pending.length} 条暂时没有第三方审计分数<span class="s">点开查看</span></summary>
      <p class="note">这些技能未通过 skills.sh 安装过，五家扫描器没有生成记录。装前请自行按「单个 skill 安全评测流程」第 4/5 步检查。</p>
      <table>
        <thead><tr><th>技能</th><th>功能</th><th class="n">口碑</th><th>口碑信号</th></tr></thead>
        <tbody id="pendingbody">${pendingRows}</tbody>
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
  ${freshSection}
  ${srcSection}
  ${costSection}
  <footer>${htmlEsc(keyword)} 技能推荐 · 由 skill-scan.mjs 生成 · 单文件离线可用</footer>
</div>
<script>
(function () {
  var chips = document.querySelectorAll('.kwchip');
  var nameEl = document.getElementById('kwname');
  var countEl = document.getElementById('kwcount');
  var hintEl = document.getElementById('kwhint');

  function viewOf(g) {
    return document.querySelector('.kwview[data-g="' + g + '"]');
  }
  function showView(g) {
    document.querySelectorAll('.kwview').forEach(function (v) { v.hidden = v.getAttribute('data-g') !== g; });
  }
  function selectChip(b) {
    chips.forEach(function (x) { x.classList.toggle('active', x === b); });
    showView(b.getAttribute('data-g'));
    if (nameEl) nameEl.textContent = b.getAttribute('data-label');
    if (countEl) countEl.textContent = b.getAttribute('data-note');
  }

  /* 按需检索：点未检索的关键词 → 后台跑这组 → 回填结果 */
  var running = {};
  function runGroup(g, b) {
    if (running[g]) return;
    running[g] = true;
    var label = b.getAttribute('data-label');
    var view = viewOf(g);
    b.classList.add('loading');
    b.setAttribute('data-note', '搜索中…');
    if (countEl) countEl.textContent = '搜索中…';
    if (view) {
      view.setAttribute('data-loaded', '1');
      var box = view.querySelector('.kwpending');
      if (box) {
        box.innerHTML = '<p class="kwpendmsg"><span class="spinner"></span>正在检索「' + label + '」…（API 层 + 五家审计 + 口碑，约 30–90 秒）</p>';
      }
    }
    fetch('/api/group/' + encodeURIComponent(g))
      .then(function (r) { return r.json(); })
      .then(function (d) {
        running[g] = false;
        b.classList.remove('loading');
        if (!d || !d.ok) {
          if (view) {
            var box2 = view.querySelector('.kwpending');
            if (box2) box2.innerHTML = '<p class="kwpendmsg err">检索失败：' + ((d && d.error) || '未知错误') + '</p>';
          }
          return;
        }
        /* 回填这组的视图 */
        var old = viewOf(g);
        if (old && d.html) {
          var tmp = document.createElement('div');
          tmp.innerHTML = d.html;
          var fresh = tmp.querySelector('.kwview');
          if (fresh && old.parentNode) old.parentNode.replaceChild(fresh, old);
        }
        /* 更新按钮上的统计 */
        b.setAttribute('data-note', d.note || '');
        b.setAttribute('data-loaded', '1');
        b.classList.remove('lazy');
        var em = b.querySelector('em.pend');
        if (em) em.parentNode.removeChild(em);
        var sp = b.querySelector('span');
        if (sp) sp.textContent = d.note || '';
        /* 刷新「其余」与「待补」两张全局表 */
        if (typeof d.restHtml === 'string') {
          var rb = document.getElementById('restbody');
          if (rb) rb.innerHTML = d.restHtml;
          var rc = document.getElementById('restcount');
          if (rc) rc.textContent = (d.restCount || 0) + ' 条';
          var pb = document.getElementById('pendingbody');
          if (pb) pb.innerHTML = d.pendingHtml || '';
          var pc = document.getElementById('pendingcount');
          if (pc) pc.textContent = (d.pendingCount || 0) + ' 条 · 不参与排名';
          /* 侧栏计数同步 */
          var nv = document.querySelector('[data-navn="#others"] .n');
          if (nv) nv.textContent = d.restCount || 0;
          var np = document.querySelector('[data-navn="#pending"] .n');
          if (np) np.textContent = d.pendingCount || 0;
        }
        if (hintEl) {
          var left = document.querySelectorAll('.kwchip[data-loaded="0"]').length;
          hintEl.innerHTML = left
            ? '点上面的关键词可切换结果。其中 <b>' + left + '</b> 组还没检索，点一下才会按需搜索（页面会提示「搜索中」）。'
            : '点上面的关键词可切换结果。每个关键词都单独搜过，切换后显示该组自己的命中与评分。';
        }
        selectChip(b);
        var head = document.getElementById('top10');
        if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
      })
      .catch(function (e) {
        running[g] = false;
        b.classList.remove('loading');
        if (view) {
          var box3 = view.querySelector('.kwpending');
          if (box3) box3.innerHTML = '<p class="kwpendmsg err">检索失败：' + e.message + '</p>';
        }
      });
  }

  chips.forEach(function (b) {
    b.addEventListener('click', function () {
      var g = b.getAttribute('data-g');
      selectChip(b);
      if (b.getAttribute('data-loaded') === '0') {
        runGroup(g, b);
        return;
      }
      var head = document.getElementById('top10');
      if (head) head.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  /* 视图里的「检索这组」按钮 */
  document.querySelectorAll('.kwrun').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var g = btn.getAttribute('data-run');
      var b = document.querySelector('.kwchip[data-g="' + g + '"]');
      if (b) { selectChip(b); runGroup(g, b); }
    });
  });

  // 滚动高亮：哪个区块在视野里就点亮对应的侧栏条目
  var links = Array.prototype.slice.call(document.querySelectorAll('.sidenav a'));
  if (links.length && 'IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        links.forEach(function (l) {
          l.classList.toggle('active', l.getAttribute('href') === '#' + en.target.id);
        });
      });
    }, { rootMargin: '-15% 0px -72% 0px', threshold: 0 });
    links.forEach(function (l) {
      var t = document.querySelector(l.getAttribute('href'));
      if (t) io.observe(t);
    });
  }
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var code = btn.parentNode.querySelector('code');
      if (!code) return;
      var text = code.textContent;
      var done = function () { var old = btn.textContent; btn.textContent = '已复制'; setTimeout(function () { btn.textContent = old; }, 1500); };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
      } else {
        fallback(text, done);
      }
    });
  });
  function fallback(text, done) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { /* 忽略 */ }
    document.body.removeChild(ta);
  }
})();
</script>
</body>
</html>`;
}

function serialiseCurate(cur) {
  const enc = (e) => ({
    name: e.name, owner: e.owner, installs: e.installs, link: e.link,
    gen: e.gen, socket: e.socket, snyk: e.snyk, ksScore: e.ksScore, verdict: e.verdict,
    sources: e.srcs ? [...e.srcs] : (e.sources || []),
  });
  const tiers = {};
  for (const [k, v] of Object.entries(cur.tiers)) tiers[k] = v.map(enc);
  return { tiers, browser: cur.browser };
}

/* ───────────────────────── 关键词组：加载 / 分析 / 落文档 ───────────────────────── */

const GENERIC_TERMS = new Set([
  'ai', 'tool', 'tools', 'app', 'apps', 'best', 'top', 'free', 'online', 'service', 'services',
  'software', 'generator', 'assistant', 'helper', 'kit', 'plugin', 'plugins', 'agent', 'agents',
  'pro', 'smart', 'simple', 'new', 'boilerplate', 'starter', 'template', 'manager', 'hub',
]);

function kwTokens(s) {
  const text = String(s || '').toLowerCase();
  const latin = text
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && t !== 'skill' && t !== 'skills');
  /* 中文关键词不能被当成「0 个词」：保留连续的中文片段当词 */
  const cjk = (text.match(/[\u4e00-\u9fff]+/g) || []).filter((t) => t.length >= 2);
  return [...new Set([...latin, ...cjk])];
}

/** 读关键词文件：{requirement, core, groups:[{label, terms, note, score}]}，也接受纯数组 */
function loadKwFile(file) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`关键词文件读不了：${file}（${e.message}）`);
  }
  const list = Array.isArray(raw) ? raw : (raw.groups || raw.keywords || raw.list || []);
  if (!Array.isArray(list) || !list.length) throw new Error('关键词文件里没有 groups 数组');
  const requirement = (!Array.isArray(raw) && (raw.requirement || raw.need || '')) || '';
  const coreRaw = (!Array.isArray(raw) && (raw.core || raw.coreTerms || raw.core_words || [])) || [];
  const core = (Array.isArray(coreRaw) ? coreRaw : [coreRaw])
    .map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  const groups = list.map((g, i) => {
    const o = typeof g === 'string' ? { label: g } : (g || {});
    const label = String(o.label || o.name || o.keyword || o.term || '').trim();
    let terms = o.terms || o.words || o.keywords || o.tokens || [];
    if (typeof terms === 'string') terms = terms.split(/[\s,，、]+/);
    const termList = (Array.isArray(terms) ? terms : []).map((t) => String(t).trim()).filter(Boolean);
    return {
      id: String(o.id || `g${i + 1}`),
      label: label || termList.join(' '),
      terms: termList,
      note: o.note || o.reason || o.desc || '',
      prior: typeof o.score === 'number' ? o.score : null,
    };
  }).filter((g) => g.label);
  if (!groups.length) throw new Error('关键词文件里没有有效分组');
  return { requirement, core, groups };
}

/**
 * 分析每组关键词：命中需求核心词、词数宽窄、泛化词惩罚、组间重叠惩罚。
 * 模型给的先验分（可选 score 字段）占 30% 权重。
 * pick：手动指定选中组（按 id 或 label 匹配，忽略大小写）——用户/模型判断某组更贴需求时用。
 */
function analyseKeywords(kw, pick = '') {
  const reqText = String(kw.requirement || '').toLowerCase();
  const groups = kw.groups.map((g, i) => {
    const tokens = [...new Set([...kwTokens(g.label), ...g.terms.flatMap(kwTokens)])];
    const reasons = [];
    let score = 40;

    const coreHit = tokens.filter((t) => kw.core.some((c) => c === t || (c.includes(t) && t.length >= 3)));
    if (coreHit.length) { score += 30; reasons.push(`命中需求核心词「${coreHit.join('、')}」+30`); }
    else { score -= 10; reasons.push('未命中需求核心词 −10'); }

    const n = tokens.length;
    const breadth = n === 2 ? 20 : n === 3 ? 16 : n === 1 ? 6 : 8;
    score += breadth;
    reasons.push(`词数 ${n}（${n >= 4 ? '偏宽泛' : n <= 1 ? '过宽，噪声多' : '适中'}）+${breadth}`);

    if (reqText) {
      const inReq = tokens.filter((t) => t.length >= 4 && reqText.includes(t));
      if (inReq.length) {
        const b = Math.min(16, inReq.length * 8);
        score += b;
        reasons.push(`需求原文里出现「${inReq.join('、')}」+${b}`);
      }
    }

    const generic = tokens.filter((t) => GENERIC_TERMS.has(t));
    if (generic.length) {
      const p = Math.min(24, generic.length * 12);
      score -= p;
      reasons.push(`泛化词「${generic.join('、')}」−${p}`);
    }
    const narrow = tokens.filter((t) => t.length >= 18 || /\d/.test(t));
    if (narrow.length) {
      score -= 15;
      reasons.push(`过窄词「${narrow.join('、')}」−15`);
    }

    return {
      ...g, order: i, tokens, reasons,
      staticScore: Math.max(0, Math.round(score)),
    };
  });

  for (const g of groups) {
    let maxOv = 0; let ovWith = '';
    let broaderThan = '';
    for (const o of groups) {
      if (o === g) continue;
      const inter = g.tokens.filter((t) => o.tokens.includes(t)).length;
      const uni = new Set([...g.tokens, ...o.tokens]).size;
      const ov = uni ? inter / uni : 0;
      if (ov > maxOv) { maxOv = ov; ovWith = o.label; }
      // 本组的词是别的组的子集 → 本组更宽，精度更低
      if (g.tokens.length < o.tokens.length && g.tokens.every((t) => o.tokens.includes(t))) broaderThan = o.label;
    }
    g.overlap = Math.round(maxOv * 100) / 100;
    g.overlapWith = ovWith;
    if (maxOv > 0) {
      const p = Math.round(maxOv * 20);
      g.staticScore = Math.max(0, g.staticScore - p);
      g.reasons.push(`与「${ovWith}」词重叠 ${Math.round(maxOv * 100)}% −${p}`);
    }
    if (broaderThan) {
      g.staticScore = Math.max(0, g.staticScore - 12);
      g.reasons.push(`比「${broaderThan}」更宽，精度更低 −12`);
    }
  }

  for (const g of groups) {
    if (g.prior !== null && g.prior !== undefined && Number.isFinite(Number(g.prior))) {
      const p = Math.max(0, Math.min(100, Number(g.prior)));
      g.finalScore = Math.round(g.staticScore * 0.7 + p * 0.3);
      g.reasons.push(`模型先验分 ${p}（占 30% 权重）`);
    } else {
      g.finalScore = g.staticScore;
    }
  }

  let ranked = [...groups].sort((a, b) => (b.finalScore - a.finalScore) || (a.order - b.order));

  /* 手动指定：--kw-pick <组id或关键词>。评分只是参考，用户/模型的判断优先。 */
  if (pick) {
    const want = String(pick).trim().toLowerCase();
    const hit = ranked.find((g) => g.id.toLowerCase() === want || g.label.toLowerCase() === want)
      || ranked.find((g) => g.label.toLowerCase().includes(want));
    if (hit) {
      hit.reasons.push(`手动指定（--kw-pick ${pick}），覆盖评分自动选优`);
      ranked = [hit, ...ranked.filter((g) => g !== hit)];
    } else {
      console.error(`⚠️ --kw-pick "${pick}" 没匹配到任何关键词组，继续用评分自动选优`);
    }
  }

  const best = ranked[0];
  return { groups, ranked, best };
}

/* ─────────────────── 关键词确认（--kw-confirm） ─────────────────── */

/** 终端里逐组打印推荐理由（人工说明 + 评分理由） */
function printGroupReasons(analysis) {
  console.log('\n### 每组推荐理由\n');
  for (const g of analysis.ranked) {
    console.log(`- ${g.id} · ${g.label}（${g.finalScore} 分）：${groupReasons(g).join('；')}`);
  }
}

/* ─────────────────── 需求体检（--need-check） ─────────────────── */

/**
 * 需求体检评分表：把「一句模糊需求」量化成 0–100 分，指出缺哪几项。
 * 建议 ≥80 分（差不多填满 5 项）再进入关键词生成 —— 需求越具体，关键词组越不容易跑偏。
 */
const NEED_RUBRIC = [
  {
    key: 'platform', name: '平台 / 生态', weight: 20,
    re: /小红书|公众号|抖音|视频号|B站|哔哩哔哩|知乎|微博|快手|youtube|tiktok|instagram|twitter|facebook|全平台|upwork|fiverr|freelancer|freelance|guru|toptal|众包|接单平台|自由职业平台/i,
    advice: '补上平台（小红书 / 公众号 / 抖音 / B站 / YouTube / TikTok / 接单平台如 Upwork）或者明确写「全平台」——平台决定要不要生成平台特化词',
  },
  {
    key: 'stage', name: '任务阶段', weight: 20,
    re: /选赛道|赛道|细分领域|垂直领域|起号|人设|账号定位|定位|内容选题|选题|竞品|对标|调研|验证|冷启动|涨粉|变现|矩阵|运营|找单|接单|投标|提案|标书|面试|报价|外包|freelance|proposal/i,
    advice: '写清任务阶段：选赛道 / 人设定位 / 内容选题 / 竞品调研 / 涨粉变现，或接单类的 找单 / 提案 / 面试报价 / 交付——阶段决定关键词的动词层',
  },
  {
    key: 'role', name: '角色 / 场景', weight: 10,
    re: /个人博主|个人|博主|创作者|自媒体人|团队|代运营|MCN|品牌|公司|商家|学生|新手|副业|独立|自由职业|接单者|外包|雇主|招聘/i,
    advice: '补一句你的角色（个人博主 / 代运营团队 / 品牌方，或接单类的 自由职业者 / 雇主）——个人要选赛道，团队要批量定位；找单和招人关键词完全不同',
  },
  {
    key: 'deliverable', name: '要的产出物', weight: 15,
    re: /调研|分析|验证|清单|方案|报告|模板|打分|评分|对比|建议|定位方案|选题库|流程|框架|步骤|体系|方法|提案|proposal|求职信|标书|简历|职位描述/i,
    advice: '说明要调研分析类（赛道调研 / 需求验证 / 竞品对比）、生成类（写文案 / 出脚本 / 写提案）还是流程类（完整定位流程 / 定位框架）——决定关键词用哪类词',
  },
  {
    key: 'exclude', name: '排除项（不要什么）', weight: 15,
    re: /不要|排除|除了|不需要|别给|避免|不含|去掉|不用/,
    advice: '补一句「不要什么」（例：不要内容生成 / 排版发布 / 采集 RPA / 视频脚本）——能直接砍掉下游噪声',
  },
  {
    key: 'language', name: '语言偏好', weight: 10,
    re: /中文|英文|中英文|双语|中文生态|英文生态|国产生态|海外/,
    advice: '说明语言生态：中文优先 / 英文优先 / 中英文都收（中文组会自动启用 GitHub 中文仓库搜索）',
  },
  {
    key: 'goal', name: '可验证目标', weight: 10,
    re: /\d+\s*(个|组|条|周|天|月)|top\s*\d+|前\s*\d+|选出|筛出|目标是|最终要|输出/,
    advice: '给个明确结果，例：「最后能选出 3 个候选赛道」',
  },
];

/** 平台 → 后续会生成的关键词方向（给用户看的方向预览，不是最终关键词） */
const PLATFORM_HINTS = {
  小红书: ['小红书 定位', '小红书 起号', 'xiaohongshu niche', 'rednote growth'],
  公众号: ['公众号 定位', '公众号 选题', 'wechat official account positioning'],
  抖音: ['抖音 定位', '抖音 起号', 'douyin niche', 'tiktok niche'],
  B站: ['B站 定位', 'bilibili niche'],
  YouTube: ['youtube niche', 'youtube channel positioning'],
  TikTok: ['tiktok niche', 'tiktok growth'],
  全平台: ['niche finder', 'niche research', 'social media niche', 'creator niche', '自媒体 定位 · 赛道 调研（中文）'],
  upwork: ['upwork proposal', 'upwork job search', 'freelance proposal writing', 'upwork 接单 找单'],
  fiverr: ['fiverr gig', 'freelance gig setup', 'fiverr 卖家'],
  接单平台: ['upwork proposal', 'freelance job search', '接单 提案 找单', '外包 报价'],
};

/** 任务阶段 → 后续会生成的关键词方向（按需命中，松散匹配） */
const STAGE_HINTS = [
  { name: '选赛道', re: /选赛道|赛道|细分领域|垂直领域/, words: ['niche finder', 'niche research', 'market gap', '赛道 调研'] },
  { name: '人设 / 账号定位', re: /定位|人设/, words: ['personal branding', 'account positioning', 'creator positioning', '自媒体 定位'] },
  { name: '内容选题', re: /选题/, words: ['content ideas', 'content strategy', 'topic research', '选题 库'] },
  { name: '竞品 / 对标调研', re: /竞品|对标/, words: ['competitor analysis', 'social listening', '竞品 分析'] },
  { name: '找单 / 接单', re: /找单|接单|投标/, words: ['upwork job search', 'freelance job finder', 'upwork 找单'] },
  { name: '写提案 / 投标', re: /提案|标书|proposal/i, words: ['upwork proposal', 'proposal writing', 'cover letter', 'upwork 提案'] },
  { name: '面试 / 报价', re: /面试|报价/, words: ['client interview prep', 'freelance rate negotiation', 'upwork 面试 报价'] },
];

/** 需求模板（给用户照着填的） */
const NEED_TEMPLATE = `我是 <角色：自由职业者 / 个人博主 / 代运营团队 / 品牌方 / 雇主>，
主做 <平台：Upwork 等接单平台 / 小红书 / 公众号 / 抖音 / YouTube / 全平台>，
现在要 <阶段：找单写提案 / 面试报价 / 交付维护 / 选赛道 / 人设定位 / 内容选题 / 竞品调研>；
找能帮我做 <要的产出物：求职提案 / 赛道调研 / 需求验证 / 竞品对比> 的 skill；
不要 <排除项：游戏 3D 加密类外包 / 内容生成 / 排版发布 / 采集 RPA>；
语言：<中文优先 / 英文优先 / 中英文都收>；
最后要能 <可验证目标：选出 3 个候选 skill>。`;

/** 体检一条需求原话，返回分数、各项得分与缺口建议 */
function checkRequirement(text) {
  const raw = String(text || '').trim();
  const dims = NEED_RUBRIC.map((d) => {
    const hit = d.re.test(raw);
    let got = hit ? d.weight : 0;
    let note = hit ? '已命中' : `缺：${d.advice}`;
    if (d.key === 'platform' && /全平台/.test(raw) && hit) {
      got = Math.round(d.weight * 0.75);
      note = '写了「全平台」，够用但不具体（想要平台特化关键词，就点名平台）';
    }
    return { key: d.key, name: d.name, weight: d.weight, got, hit, note, advice: d.advice };
  });
  const score = dims.reduce((s, d) => s + d.got, 0);
  const gaps = dims.filter((d) => !d.hit).sort((a, b) => b.weight - a.weight);

  /* 英文词提醒：脚本的关键词评分会给「需求原文里出现」的组 +16，英文词会让评分偏队 */
  const enWords = [...new Set((raw.match(/[A-Za-z][A-Za-z0-9_-]{3,}/g) || []).map((s) => s.toLowerCase()))]
    .filter((w) => !/skill|skills|top|need/.test(w));
  const notes = [];
  if (enWords.length) {
    notes.push(`需求原文里有英文词（${enWords.join('、')}）——脚本会给含这些词的组额外 +16 分（需求原文命中），英文词建议留给关键词组，需求原文用中文写`);
  }
  /* 平台 / 阶段 → 后续关键词方向预览（还没生成关键词，只是方向） */
  const platforms = Object.keys(PLATFORM_HINTS).filter((k) => raw.toLowerCase().includes(k.toLowerCase()));
  /* 阶段命中但写了「选好了 / 已定」→ 那是做完了的阶段，不算当前阶段 */
  const DONE_MARK = '(?:选好了|已选好|已定|定好了|确定了|选完|搞定|做好了|已完成)';
  const stages = STAGE_HINTS.filter((s) => {
    if (!s.re.test(raw)) return false;
    const src = s.re.source.replace(/^\^|\$$/g, '');
    const doneRe = new RegExp(`(?:${src})[^，。；;\\n]{0,6}${DONE_MARK}`);
    return !doneRe.test(raw);
  });
  return { text: raw, score, dims, gaps, notes, ok: score >= 80, platforms, stages };
}

/** 打印需求体检结果（终端 + 建议） */
function printNeedCheck(res) {
  console.log(`\n## 需求体检　${res.score} / 100　${res.ok ? '✅ 可以进入关键词生成了' : '⚠️ 建议先补到 80 分左右'}\n`);
  console.log(`需求原文：${res.text || '（空）'}\n`);
  console.log('| 维度 | 得分 | 说明 |');
  console.log('|------|------|------|');
  for (const d of res.dims) {
    console.log(`| ${d.name} | ${d.got}/${d.weight} | ${d.hit ? (d.got === d.weight ? '已命中' : d.note) : '缺：' + d.note.replace(/^缺：/, '')} |`);
  }
  if (res.gaps.length) {
    console.log('\n### 还差什么（按权重排序，补一项加对应分）\n');
    res.gaps.forEach((d, i) => console.log(`${i + 1}. **${d.name}（${d.weight} 分）**——${d.advice}`));
  }
  if (res.notes.length) {
    console.log('\n### 注意\n');
    for (const n of res.notes) console.log(`- ${n}`);
  }
  if (res.platforms.length || res.stages.length) {
    console.log('\n### 关键词方向预览（确认需求后才生成，现在还没生成）\n');
    console.log('| 维度 | 你写了 | 会按这个方向出关键词 |');
    console.log('|------|--------|----------------------|');
    for (const p of res.platforms) console.log(`| 平台 | ${p} | ${PLATFORM_HINTS[p].join('、')} |`);
    for (const s of res.stages) console.log(`| 阶段 | ${s.name} | ${s.words.join('、')} |`);
  }
  console.log('\n### 需求模板（照着填空，填完发我就行）\n');
  console.log('```');
  console.log(NEED_TEMPLATE);
  console.log('```');
}

/** 打印候选关键词表（给人看的，确认前用） */
function printKeywordTable(kw, analysis) {
  console.log(`\n## 候选关键词（检索前确认）\n\n需求：${kw.requirement || '（未填写）'}\n\n`);
  console.log('| 组 | 关键词 | 补充词 | 命中核心词 | 分析分 | 结论 |');
  console.log('|----|--------|--------|------------|--------|------|');
  for (const g of analysis.ranked) {
    const isBest = g.id === analysis.best.id;
    console.log(`| ${g.id} | ${g.label} | ${g.terms.join(' / ') || '—'} | ${g.coreHitText || '—'} | ${g.finalScore} | ${isBest ? '**选中**' : '备选'} |`);
  }
  console.log(`\n推荐选中：**${analysis.best.id} · ${analysis.best.label}**（${analysis.best.finalScore} 分）`);
  console.log(`理由：${analysis.best.reasons.join('；')}`);
  printGroupReasons(analysis);
}

/**
 * 写「待确认关键词文件」：结构与输入的 keywords.json 兼容，
 * 用户改完（改 label / terms / 增删组）可以直接 --kw-file 回灌检索。
 */
function writePendingKwFile(kw, analysis, file, rerunCmd) {
  const origById = new Map(kw.groups.map((g) => [g.id, g]));
  const out = {
    requirement: kw.requirement || '',
    core: kw.core || [],
    groups: analysis.groups.map((g) => {
      const { prior, ...base } = { ...(origById.get(g.id) || {}) };
      return {
        ...base,
        id: g.id,
        label: g.label,
        terms: g.terms,
        ...(g.note ? { note: g.note } : {}),
        /* 先验分写成 score：loadKwFile 读 score → prior，改完回灌不会丢先验 */
        score: typeof prior === 'number' ? prior : null,
        分析分: g.finalScore,
        结论: g.id === analysis.best.id ? '推荐选中' : '备选',
        分析理由: g.reasons,
      };
    }),
    _确认说明: {
      推荐选中: `${analysis.best.id} · ${analysis.best.label}`,
      怎么改: '直接改 groups 里的 label / terms，或增删整组；改完用下面这条命令重跑。',
      确认后重跑: rerunCmd,
      只换一组: '也可以不改文件，直接加 --kw-pick "<关键词>" 覆盖评分自动选优。',
    },
  };
  try { mkdirSync(dirname(file), { recursive: true }); } catch (e) { /* 目录已存在 */ }
  writeFileSync(file, JSON.stringify(out, null, 2));
  return file;
}

/** 取下一个可用的组 id */
function nextGroupId(groups) {
  let n = 1;
  const used = new Set(groups.map((g) => g.id));
  while (used.has(`g${n}`)) n++;
  return `g${n}`;
}

/** 解析「g1,g3」或「1,3」这种选择（数字按 ranked 顺序，1 起） */
function parsePickList(ans, groups) {
  const tokens = String(ans).split(/[,，、\s]+/).filter(Boolean);
  const picked = [];
  for (const t of tokens) {
    const byId = groups.find((g) => g.id.toLowerCase() === t.toLowerCase());
    if (byId) { picked.push(byId); continue; }
    if (/^\d+$/.test(t)) {
      const idx = Number(t) - 1;
      if (idx >= 0 && idx < groups.length) picked.push(groups[idx]);
      continue;
    }
    const byLabel = groups.find((g) => g.label.toLowerCase() === t.toLowerCase());
    if (byLabel) picked.push(byLabel);
  }
  return picked.filter((g, i) => picked.findIndex((x) => x.id === g.id) === i);
}

/** 读一行（交互确认用）。stdin 意外关闭（Ctrl+D）时返回 __EOF__，由调用方按「放弃」处理 */
async function askLine(question) {
  const { createInterface } = await import('node:readline/promises');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return String(await rl.question(question)).trim();
  } catch (e) {
    return '__EOF__';
  } finally {
    rl.close();
  }
}

/**
 * 关键词确认：分析完先给用户看，确认（或调整）之后才开始检索。
 * - 交互终端：现场问，回车=用推荐，g1,g3=只搜这几组，!新词=加一组，q=放弃
 * - 非交互（agent / 后台 / 管道）：打印候选表 + 落待确认文件后停下，不检索
 * 返回 null / {action:'quit'} 表示不检索。
 */
async function confirmKeywords(kw, analysis, opts) {
  const { pendingPath, rerunCmd } = opts;
  printKeywordTable(kw, analysis);
  writePendingKwFile(kw, analysis, pendingPath, rerunCmd);
  console.log(`\n待确认文件（可改 label / terms / 增删组）：${pendingPath}`);

  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log('\n**当前不是交互终端**：关键词还没确认，已停下，没有开始检索。');
    console.log(`\n确认或改完上面那个文件后，用这条命令重跑：\n\n\`\`\`bash\n${rerunCmd}\n\`\`\``);
    return null;
  }

  let cur = analysis;
  const baseList = analysis.groups.slice();   // 文件里带来的组（已按上限截断）
  const addedList = [];                      // 用户在确认时手动加的组
  for (let round = 0; round < 6; round++) {
    const ans = await askLine(
      `\n确认关键词？回车=用推荐「${cur.best.label}」直接检索 ｜ g1,g3=只搜这几组 ｜ !新关键词=加一组 ｜ 直接写关键词=加一组 ｜ q=放弃\n> `
    );
    if (!ans) return { action: 'continue', analysis: cur, pick: '' };
    if (ans === '__EOF__' || /^q$/i.test(ans)) return { action: 'quit' };

    /* 新增关键词组（!xxx 或直接写关键词） */
    if (ans.startsWith('!') || !/^[gG\d]/.test(ans)) {
      const label = ans.replace(/^!/, '').trim();
      if (!label) continue;
      if (addedList.length >= 3) {
        console.log('手动新增最多 3 组（防止手滑），先用已有的组吧。');
        continue;
      }
      const g = { id: nextGroupId([...baseList, ...addedList]), label, terms: kwTokens(label), note: '用户手动新增' };
      addedList.push(g);
      kw.groups.push(g);
      const regrouped = analyseKeywords({ ...kw, groups: [...baseList, ...addedList] }, KW_PICK);
      for (const x of regrouped.groups) {
        x.coreHitText = x.tokens.filter((t) => kw.core.some((c) => c === t || (c.includes(t) && t.length >= 3))).join('、');
      }
      cur = regrouped;
      writePendingKwFile(kw, cur, pendingPath, rerunCmd);
      printKeywordTable(kw, cur);
      continue;
    }

    /* 只检索选中的几组：第一个作为主关键词 */
    const picked = parsePickList(ans, cur.ranked);
    if (!picked.length) {
      console.log('没匹配到关键词组，请重新输入（可以填 g1 或序号 1）。');
      continue;
    }
    const sub = {
      groups: picked,
      ranked: [...picked].sort((a, b) => (b.finalScore - a.finalScore) || (a.order - b.order)),
      best: picked[0],
    };
    sub.best.reasons.push('手动指定（--kw-confirm 交互确认），覆盖评分自动选优');
    sub.ranked = [sub.best, ...sub.ranked.filter((g) => g !== sub.best)];
    printKeywordTable(kw, sub);
    const ok = await askLine(`\n按上面这 ${sub.groups.length} 组开始检索？回车=开始 ｜ q=放弃\n> `);
    if (/^q$/i.test(ok)) return { action: 'quit' };
    writePendingKwFile(kw, sub, pendingPath, rerunCmd);
    return { action: 'continue', analysis: sub, pick: sub.best.label };
  }
  console.log('\n（确认轮次用尽，按推荐继续检索）');
  return { action: 'continue', analysis: cur, pick: '' };
}

/** 关键词清单文档（人类可读） */
function renderKeywordDoc(kw, analysis, extra = {}) {
  const L = [];
  const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
  L.push('# 关键词清单');
  L.push(`\n需求：${kw.requirement || '（未填写）'}`);
  if (kw.core.length) L.push(`需求核心词：${kw.core.join('、')}`);
  L.push(`生成时间：${now} UTC`);
  L.push(`关键词组数：${analysis.groups.length}（建议 ${KW_MIN_GROUPS}–${KW_MAX_GROUPS} 组）`);

  L.push('\n## 分析表');
  L.push('\n| 组 | 关键词 | 补充词 | 命中核心词 | 词数 | 组间重叠 | 分析分 | 结论 |');
  L.push('|----|--------|--------|------------|------|----------|--------|------|');
  for (const g of analysis.groups) {
    const isBest = g.id === analysis.best.id;
    L.push(`| ${g.id} | ${g.label} | ${g.terms.join(' / ') || '—'} | ${g.coreHitText || '—'} | ${g.tokens.length} | ${g.overlap ? `${Math.round(g.overlap * 100)}%（${g.overlapWith}）` : '—'} | ${g.finalScore} | ${isBest ? '**选中**' : '备选'} |`);
  }

  /* 每组都带推荐理由（人工说明 + 评分理由），不只是选中那组 */
  L.push('\n## 各组推荐理由\n');
  for (const g of analysis.ranked) {
    L.push(`\n**${g.id} · ${g.label}**（分析分 ${g.finalScore}${g.id === analysis.best.id ? '，已选中' : ''}）\n`);
    for (const r of groupReasons(g)) L.push(`- ${r}`);
  }

  const best = analysis.best;
  L.push(`\n## 选中\n\n**${best.id} · ${best.label}**（分析分 ${best.finalScore}）`);
  L.push(`\n理由：\n${best.reasons.map((r) => `- ${r}`).join('\n')}`);
  if (best.note) L.push(`\n补充说明：${best.note}`);

  const alts = analysis.ranked.filter((g) => g.id !== best.id);
  if (alts.length) {
    L.push('\n## 备选（结果页可一键切换）');
    L.push('');
    for (const g of alts) L.push(`- **${g.id} · ${g.label}**（${g.finalScore} 分）${g.note ? `—— ${g.note}` : ''}`);
  }

  if (extra.hits) {
    L.push('\n## 各组实际命中');
    L.push('\n| 组 | 关键词 | 命中条数 | 已评分 |');
    L.push('|----|--------|----------|--------|');
    for (const h of extra.hits) L.push(`| ${h.id} | ${h.label} | ${h.hits} | ${h.scored} |`);
  }

  if (extra.freshness && extra.freshness.length) {
    L.push('\n## 数据源新鲜度（检索前检查）');
    L.push(`\n阈值：${FRESH_DAYS} 天。超过阈值的本地快照会自动重新拉取。\n`);
    L.push('| 数据源 | 取数方式 | 说明 | 状态 |');
    L.push('|--------|----------|------|------|');
    for (const r of extra.freshness) L.push(`| ${r.source} | ${r.mode} | ${r.detail} | ${FRESH_STATE_TEXT[r.state] || r.state} |`);
  }

  L.push('\n## 复现命令');
  L.push(`\n\`\`\`bash\n${extra.cmd || 'node skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --audit --md scan.md --json scan.json --html 推荐页.html'}\n\`\`\``);
  L.push('\n> 换一组关键词重搜：把 `--kw-file` 换成新的关键词文件，或直接 `node skill-scan.mjs "<关键词>" --audit --html 结果.html`。');
  return L.join('\n');
}

/* ───────────────────────── 结构化输出（按关键词分文件夹） ───────────────────────── */

/** 文件夹名：保留中英文，其余压成短横线 */
const slugify = (s) => String(s || '').trim().toLowerCase()
  .replace(/[^a-z0-9一-鿿]+/g, '-')
  .replace(/^-+|-+$/g, '')
  .slice(0, 40) || 'keyword';

/** 同一技能在不同源里的对齐键 */
const entryKey = (e) => `${String(e.owner || '').toLowerCase()}/${String(e.name || '').toLowerCase()}`;

/** 按键集合裁剪分档结果 */
function curateSubset(curated, keys) {
  const src = (curated && curated.tiers) || {};
  const tiers = {};
  for (const k of Object.keys(src)) tiers[k] = (src[k] || []).filter((e) => keys.has(entryKey(e)));
  const br = (curated && curated.browser) || {};
  const kept = (br.kept || []).filter((e) => keys.has(entryKey(e)));
  return { tiers, browser: { kept, noise: br.noise || 0, noiseGroups: br.noiseGroups || [] } };
}

/**
 * 按关键词分组，把结果写成一个文件夹结构（同一个关键词的产物放一个文件夹）：
 *   <dir>/关键词清单.md
 *   <dir>/推荐页.html                    总览（带关键词切换器）
 *   <dir>/<关键词>/关键词.md
 *   <dir>/<关键词>/推荐页.html
 *   <dir>/<关键词>/扫描结果.md
 *   <dir>/<关键词>/结果.json
 */
function writeStructuredOutput(opts) {
  const {
    dir, groups, analysisGroups = [], all = [], curated, auditRows, reputationRows,
    freshRows = null, usage = null, docPath = '', cmd = '', requirement = '', core = [], keywordDoc = '', mergedHtml = '', conclusion = null,
    browserResults = [], mergedKeyword = '',
  } = opts;
  mkdirSync(dir, { recursive: true });
  const written = [];
  const docRef = join(dir, '关键词清单.md');

  if (keywordDoc) {
    const p = join(dir, '关键词清单.md');
    writeFileSync(p, keywordDoc);
    written.push(p);
  }

  /* 索引.md：一眼看清每个关键词文件夹里有什么 */
  const idx = [];
  idx.push('# 结果索引');
  idx.push(`\n生成时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC　关键词组数：${groups.length}`);
  if (requirement) idx.push(`\n需求：${requirement}`);
  idx.push('\n| 文件夹 | 关键词 | 命中 | 有第三方评分 | 里面有什么 |');
  idx.push('|--------|--------|------|--------------|-----------|');
  for (const g of groups) {
    idx.push(`| \`${slugify(g.label)}/\` | ${g.label} | ${g.hits || 0} | ${g.scored || 0} | 关键词.md · 推荐页.html · 扫描结果.md · 结果.json |`);
  }
  idx.push('\n> 每个文件夹是一组关键词的完整结果：推荐页.html 可直接用浏览器打开，扫描结果.md 是文本版，结果.json 是结构化数据。');
  idx.push('> 根目录的 `推荐页.html` 是总览页（带关键词切换器），`关键词清单.md` 是全部组的分析与命中统计。');
  const idxPath = join(dir, '索引.md');
  writeFileSync(idxPath, idx.join('\n'));
  written.push(idxPath);

  if (mergedHtml) {
    const p = join(dir, '推荐页.html');
    writeFileSync(p, mergedHtml);
    written.push(p);
  }

  /* 根目录的合并版扫描结果.md：--render 也能刷新（含结论与中文译文） */
  if (all.length) {
    let M = renderMarkdown(all, browserResults);
    if (conclusion && conclusion.md) M = `## 结论（模型综合判断）\n\n${conclusion.md}\n\n` + M;
    M += renderCurate(curated, mergedKeyword || requirement || '');
    if ((auditRows || []).length) M += renderAudit(auditRows);
    if ((reputationRows || []).length) M += renderReputation(reputationRows, mergedKeyword || requirement || '');
    const mp = join(dir, '扫描结果.md');
    writeFileSync(mp, M);
    written.push(mp);
  }

  for (const g of groups) {
    const keys = new Set((g.items || []).map(entryKey));
    const gCurated = curateSubset(curated, keys);
    const gAudit = (auditRows || []).filter((r) => keys.has(entryKey(r)));
    const gRep = (reputationRows || []).filter((r) => keys.has(entryKey(r)));
    const gSources = all.filter((s) => s.groupId === g.id);
    const gAnalysis = analysisGroups.find((a) => a.id === g.id) || null;

    const folder = join(dir, slugify(g.label));
    mkdirSync(folder, { recursive: true });

    /* 关键词.md：这组关键词、分析与命中 */
    const K = [];
    K.push(`# ${g.label}`);
    K.push(`\n组：${g.id}${g.best ? '（最优组）' : ''}`);
    if (requirement) K.push(`\n需求：${requirement}`);
    if (core && core.length) K.push(`\n需求核心词：${core.join('、')}`);
    if (gAnalysis) {
      K.push(`\n补充词：${(gAnalysis.terms || []).join(' / ') || '—'}`);
      K.push(`\n分析分：${gAnalysis.finalScore}`);
      if (gAnalysis.note) K.push(`\n补充说明：${gAnalysis.note}`);
      if ((gAnalysis.reasons || []).length) K.push(`\n分析理由：\n${gAnalysis.reasons.map((r) => `- ${r}`).join('\n')}`);
    }
    K.push(`\n命中：${g.hits || 0} 条　有第三方评分：${g.scored || 0} 条`);
    if (gSources.length) {
      K.push('\n## 各数据源命中\n');
      K.push('| 数据源 | 命中 | 说明 |');
      K.push('|--------|------|------|');
      for (const s of gSources) K.push(`| ${s.source} | ${(s.items || []).length} | ${(s.note || '').replace(/\|/g, '/')} |`);
    }
    K.push(`\n## 复现命令\n\n\`\`\`bash\n${cmd || `node skill-scan.mjs "${g.label}" --audit --out-dir ${folder}`}\n\`\`\``);
    const kPath = join(folder, '关键词.md');
    writeFileSync(kPath, K.join('\n'));
    written.push(kPath);

    /* 推荐页.html：这组关键词的独立结果页 */
    {
      const gView = { ...g, best: true };
      const html = renderHtmlReputation(gRep, gCurated, g.label, {
        requirement, core, docPath: docRef, bestId: g.id, groups: [gView], cmd,
      }, usage, freshRows, sourcesInfo(), conclusion);
      const hPath = join(folder, '推荐页.html');
      writeFileSync(hPath, html);
      written.push(hPath);
    }

    /* 扫描结果.md */
    const M = [];
    M.push(`# Skill 搜索结果 · ${g.label}`);
    if (conclusion && conclusion.md) M.push(`\n## 结论（模型综合判断）\n\n${conclusion.md}\n`);
    M.push(`\n关键词：${g.label}　生成时间：${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`);
    if (requirement) M.push(`\n需求：${requirement}`);
    M.push(`\n命中：${g.hits || 0} 条　有第三方评分：${g.scored || 0} 条`);
    M.push(renderCurate(gCurated, g.label));
    if (gAudit.length) M.push(renderAudit(gAudit));
    if (gRep.length) M.push(renderReputation(gRep, g.label));
    const mPath = join(folder, '扫描结果.md');
    writeFileSync(mPath, M.join('\n'));
    written.push(mPath);

    /* 结果.json */
    const jPath = join(folder, '结果.json');
    writeFileSync(jPath, JSON.stringify({
      keywords: {
        requirement, core, doc: docRef, best: g.id, bestLabel: g.label,
        groups: gAnalysis ? [gAnalysis] : [],
        views: [{
          id: g.id, label: g.label, best: true, hits: g.hits || 0, scored: g.scored || 0,
          items: (g.items || []).map((i) => ({
            name: i.name, owner: i.owner, repo: i.repo, link: i.link, installs: i.installs,
            tier: i.tier, desc: i.desc,
            combined: i.combined, securityScore: i.securityScore, reputationScore: i.reputationScore,
          })),
        }],
      },
      keywords_searched: gSources.map((s) => ({ keyword: s.keyword, groupId: s.groupId, source: s.source, count: (s.items || []).length, note: s.note || '' })),
      usage, freshness: (freshRows || []).map((r) => ({ source: r.source, mode: r.mode, detail: r.detail, ageDays: r.ageDays, state: r.state })),
      source_registry: sourcesInfo(),
      curated: serialiseCurate(gCurated),
      ...(gAudit.length ? { audit: serialiseAudit(gAudit) } : {}),
      ...(gRep.length ? { reputation: serialiseReputation(gRep) } : {}),
    }, null, 2));
    written.push(jPath);
  }
  return written;
}

/* ───────────────────────── 主流程 ───────────────────────── */

/* ─────────────────── 中文增强源（实测可达的那些） ─────────────────── */

/** 中文关键词切词：整串 + 每个 CJK 片段（够用即可，不做分词器） */
function cjkTokens(s) {
  const text = String(s || '').toLowerCase().trim();
  const out = new Set();
  if (!text) return [];
  if (hasCJK(text)) {
    out.add(text.replace(/\s+/g, ''));
    for (const run of text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+/g) || []) {
      if (run.length >= 2 && run.length <= 8) out.add(run);
    }
  }
  for (const t of kwTokens(text)) out.add(t);
  return [...out];
}

/** 去掉 XML/HTML 标签与常见实体 */
function stripMarkup(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
}

/** 极简 RSS/Atom 条目解析 */
function parseFeedItems(xml, limit = 20) {
  const items = [];
  const blocks = xml.match(/<(item|entry)[\s\S]*?<\/\1>/g) || [];
  for (const b of blocks) {
    const t = stripMarkup((b.match(/<title[^>]*>([\s\S]*?)<\/title>/) || [])[1] || '');
    const l = stripMarkup((b.match(/<link[^>]*>([\s\S]*?)<\/link>/) || [])[1] || '')
      || ((b.match(/<link[^>]*href="([^"]+)"/) || [])[1] || '');
    const d = stripMarkup((b.match(/<(description|summary|content)[^>]*>([\s\S]*?)<\/\1>/) || [])[2] || '');
    if (!t) continue;
    items.push({ title: t, link: l, desc: d.slice(0, 220) });
    if (items.length >= limit) break;
  }
  return items;
}

/** 本次运行里中文增强可用的 GitHub 调用预算（未认证 60 次/小时，别把口碑层的配额吃光） */
let GH_CN_BUDGET = 20;

/**
 * 仓库里到底有哪些 skill：从 SKILL.md 路径反推 slug
 * （根目录 SKILL.md → 仓库名；子目录 skills/x/SKILL.md → x，和 skills.sh 的 slug 口径一致）
 */
async function resolveSkillSlugs(repo) {
  if (!repo || !repo.includes('/')) return [];
  const tk = `tree-${repo.replace('/', '__')}`;
  let paths = null;
  const tc = cacheRead(tk, 24);
  if (tc) { try { paths = JSON.parse(tc); } catch { /* ignore */ } }
  if (!paths) {
    const t = await getJSON(`https://api.github.com/repos/${repo}/git/trees/HEAD?recursive=1`);
    if (t && Array.isArray(t.tree)) {
      paths = t.tree.map((x) => x.path).filter((p) => String(p).toLowerCase().endsWith('skill.md'));
      cacheWrite(tk, JSON.stringify(paths));
    } else {
      return [];
    }
  }
  const slugs = [];
  for (const p of paths) {
    const parts = String(p).split('/');
    parts.pop();
    const slug = parts.length ? parts[parts.length - 1] : repo.split('/').pop();
    if (slug && !slugs.includes(slug)) slugs.push(slug);
  }
  return slugs;
}

/** 从一段文本里抠出 GitHub 仓库（owner/repo） */
function extractRepos(text) {
  const out = [];
  const re = /github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const repo = `${m[1]}/${m[2]}`.replace(/\.git$/, '');
    if (!/^(shields\.io|github\.com)$/.test(m[1]) && !out.includes(repo)) out.push(repo);
    if (out.length >= 5) break;
  }
  return out;
}

/**
 * GitHub 仓库搜索：中文关键词也能命中中文命名的仓库。
 * 命中的仓库再解析出真实 skill slug，才能去审计、才能进排名。
 */
async function searchGitHubRepos(kw, opts = {}) {
  const out = { source: 'GitHub 仓库搜索', items: [], note: '' };
  const repoLimit = opts.repoLimit || 4;
  const perRepo = opts.perRepo || 2;
  if (GH_CN_BUDGET <= 0) { out.note = '本次 GitHub 调用预算用尽，中文仓库搜索跳过'; return out; }
  GH_CN_BUDGET -= 1;
  const queries = [kw];
  let d = await getJSON(`https://api.github.com/search/repositories?q=${encodeURIComponent(queries[0])}&sort=stars&order=desc&per_page=${repoLimit}`);
  if (!d || !Array.isArray(d.items)) { out.note = 'GitHub 搜索 API 无响应'; return out; }
  let repos = 0; let skills = 0;
  const tryRepo = async (r) => {
    if (repos >= repoLimit) return;
    if (GH_CN_BUDGET <= 0) return;
    repos += 1;
    GH_CN_BUDGET -= 1;
    const slugs = await resolveSkillSlugs(r.full_name);
    if (!slugs.length) return;
    for (const slug of slugs.slice(0, perRepo)) {
      skills += 1;
      out.items.push({
        name: slug,
        repo: r.full_name,
        owner: (r.owner && r.owner.login) || String(r.full_name).split('/')[0],
        link: `https://github.com/${r.full_name}`,
        summary: r.description || '',
        ghStars: r.stargazers_count || 0,
        ghSearch: true,
      });
    }
  };
  for (const r of d.items) await tryRepo(r);
  /* 宽泛查询没解析出 skill 时，再补一次更精确的查询（多一个 skill 词） */
  if (!skills && GH_CN_BUDGET > 0) {
    GH_CN_BUDGET -= 1;
    const d2 = await getJSON(`https://api.github.com/search/repositories?q=${encodeURIComponent(`${kw} skill`)}&sort=stars&order=desc&per_page=${repoLimit}`);
    for (const r of (d2 && d2.items) || []) {
      if (out.items.some((x) => x.repo === r.full_name)) continue;
      await tryRepo(r);
    }
    if (d2) out.note += `；补充查询「${kw} skill」命中 ${d2.total_count ?? '?'}`;
  }
  out.note = `仓库搜索命中 ${d.total_count ?? '?'}，看前 ${repos} 个仓库，解析出 ${skills} 个 skill（中文命名仓库也在这条路上）${out.note}`;
  return out;
}

/** B站搜索：需要先拿一个 buvid3 cookie，否则 412 */
let BILI_COOKIE = '';
async function biliCookie() {
  if (BILI_COOKIE) return BILI_COOKIE;
  try {
    const r = await fetch('https://www.bilibili.com/', { headers: { 'User-Agent': UA } });
    const sc = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
    BILI_COOKIE = sc.map((c) => c.split(';')[0]).join('; ');
  } catch { /* 拿不到就算了 */ }
  return BILI_COOKIE;
}

async function searchBilibili(kw, limit = 12) {
  const items = [];
  const run = async (cookie) => {
    const r = await fetch(
      `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(kw)}&page=1`,
      { headers: { 'User-Agent': UA, Referer: 'https://search.bilibili.com/', Cookie: cookie, Accept: 'application/json,*/*' } }
    );
    STATS.requests += 1;
    const t = await r.text();
    return { status: r.status, text: t };
  };
  let res = { status: 0, text: '' };
  try {
    res = await run(await biliCookie());
    if (res.status === 412) {
      /* cookie 失效：刷新一次再试 */
      BILI_COOKIE = '';
      res = await run(await biliCookie());
    }
    if (res.status !== 200) { STATS.failures += 1; return { items, note: `HTTP ${res.status}${res.status === 412 ? '（B站反爬，需要新 cookie）' : ''}` }; }
    const j = JSON.parse(res.text);
    const list = (j.data && j.data.result) || [];
    for (const it of list.slice(0, limit)) {
      const title = stripMarkup(it.title);
      const desc = stripMarkup(it.description);
      items.push({
        name: title, link: it.arcurl || '', summary: desc, author: it.author || '',
        views: it.play || 0, cn: true, cnSite: 'B站', repos: extractRepos(desc),
      });
    }
    return { items, note: `命中 ${(j.data && j.data.numResults) || list.length} 条，取前 ${items.length} 条` };
  } catch (e) {
    STATS.failures += 1;
    return { items, note: `失败：${e.message}` };
  }
}

/** CSDN 文章搜索（中文技术文章） */
async function searchCsdn(kw, limit = 12) {
  const items = [];
  const d = await getJSON(`https://so.csdn.net/api/v3/search?q=${encodeURIComponent(kw)}&t=all&p=1`);
  const rv = (d && (d.result_vos || d.result)) || [];
  for (const it of rv.slice(0, limit)) {
    const title = stripMarkup(it.title || it.title_encoded);
    const desc = stripMarkup(it.description || '');
    items.push({
      name: title, link: it.url || '', summary: desc, author: it.author || '',
      views: it.view_num || 0, cn: true, cnSite: 'CSDN', repos: extractRepos(`${desc} ${it.url || ''}`),
    });
  }
  return { items, note: `命中 ${(d && d.total) ?? '?'} 篇，取前 ${items.length} 篇` };
}

/** 中文技术社区 RSS（少数派 / HelloGitHub / 阮一峰） */
const CN_FEEDS = [
  { name: '少数派', url: 'https://sspai.com/feed' },
  { name: 'HelloGitHub', url: 'https://hellogithub.com/rss' },
  { name: '阮一峰周刊', url: 'https://www.ruanyifeng.com/blog/atom.xml' },
];

async function searchCnFeeds(kw, limit = 12) {
  const items = [];
  const tokens = cjkTokens(kw);
  const hits = [];
  for (const f of CN_FEEDS) {
    const xml = await getText(f.url, { timeout: 20000 });
    if (!xml) continue;
    const parsed = parseFeedItems(xml, 40);
    const matched = parsed.filter((it) => {
      if (!tokens.length) return false;
      const hay = `${it.title} ${it.desc}`.toLowerCase();
      return tokens.some((t) => hay.includes(t));
    });
    hits.push(`${f.name}：${matched.length}/${parsed.length} 条命中`);
    for (const it of matched.slice(0, 4)) {
      items.push({
        name: it.title, link: it.link, summary: it.desc, author: f.name,
        views: 0, cn: true, cnSite: f.name, repos: extractRepos(`${it.desc} ${it.link}`),
      });
    }
    if (items.length >= limit) break;
  }
  return { items: items.slice(0, limit), note: hits.join('；') || '没有命中（社区 RSS 关键词过滤后为空）' };
}

/**
 * 中文社区层：CSDN 文章 + B站视频 + 中文技术社区 RSS。
 * 带 GitHub 仓库的条目会被解析成 skill 候选（能审计、能进排名）；
 * 其余作为「中文社区线索」单独列出来，不参与评分。
 */
async function searchChineseCommunity(kw, opts = {}) {
  const out = { source: '中文社区', items: [], leads: [], note: '' };
  const notes = [];
  const parts = await Promise.all([
    searchCsdn(kw, opts.limit || 12),
    searchBilibili(kw, opts.limit || 12),
    searchCnFeeds(kw, opts.limit || 12),
  ]);
  const csdnNote = parts[0]; const biliNote = parts[1]; const feedNote = parts[2];
  notes.push(`CSDN ${csdnNote.note}`, `B站 ${biliNote.note}`, `社区 RSS ${feedNote.note}`);

  const all = [...csdnNote.items, ...biliNote.items, ...feedNote.items];
  const repoSeen = new Set();
  for (const it of all) {
    let turned = false;
    for (const repo of (it.repos || []).slice(0, 2)) {
      if (repoSeen.size >= 6) break;
      if (GH_CN_BUDGET <= 0) break;
      repoSeen.add(repo);
      GH_CN_BUDGET -= 1;
      const slugs = await resolveSkillSlugs(repo);
      if (!slugs.length) continue;
      turned = true;
      out.items.push({
        name: slugs[0], repo, owner: repo.split('/')[0],
        link: `https://github.com/${repo}`, summary: it.summary || it.name,
        cn: true, cnSite: it.cnSite, cnFrom: it.name, cnLink: it.link,
        ghStars: 0,
      });
      break;
    }
    if (!turned) out.leads.push(it);
  }
  out.note = notes.join('；');
  return out;
}

/**
 * 外部候选（网页搜索兜底）：JSON 数组或 {candidates:[...]}。
 * 每条给 name / repo / url / desc 任意组合；
 * 能定位到 GitHub 仓库的会解析出真实 skill slug，进入审计与排名；
 * 定位不到仓库的只作为线索列出（不参与评分）。
 */
function loadExtraCandidates(file) {
  const out = { items: [], leads: [], note: '' };
  if (!file) return out;
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); }
  catch (e) { out.note = `读不了 ${file}：${e.message}`; return out; }
  const list = Array.isArray(raw) ? raw : (raw.candidates || raw.items || []);
  for (const c of list) {
    const repo = (c.repo && String(c.repo).includes('/')) ? String(c.repo)
      : (extractRepos(c.url || '')[0] || '');
    const item = {
      name: String(c.name || '').trim(),
      repo,
      owner: repo ? repo.split('/')[0] : '',
      link: c.url || (repo ? `https://github.com/${repo}` : ''),
      summary: String(c.desc || c.note || c.description || ''),
      external: true,
      from: c.source || '网页搜索',
    };
    if (repo) out.items.push(item);
    else out.leads.push({
      name: item.name || '(未命名)', link: item.link, summary: item.summary,
      author: item.from, views: 0, cnSite: item.from, repos: [],
    });
  }
  out.note = `读入 ${list.length} 条候选：${out.items.length} 条可审计 / ${out.leads.length} 条只作线索`;
  return out;
}

const SOURCES = {
  'skills.sh': searchSkillsSh,
  'ClawHub': searchClawHub,
  'KillerSkills': searchKillerSkills,
  'Linkly 跨源数据': searchLinkly,
  'skillmd': searchSkillMd,
  'claudeskills.club 榜单': searchClaudeSkillsLeaderboard,
};

async function main() {
  if (FLAGS.has('--need-check')) {
    let text = NEED_CHECK || '';
    if (text && existsSync(text)) {
      try { const j = JSON.parse(readFileSync(text, 'utf8')); text = j.requirement || ''; } catch { /* 不是 JSON 就当需求原文用 */ }
    }
    if (!String(text).trim()) {
      console.error('用法：--need-check "<需求原话>"　或　--need-check <关键词文件.json>');
      process.exit(1);
    }
    printNeedCheck(checkRequirement(text));
    return;
  }
  if (RENDER_FROM) return renderOnly();
  if (DICT_FILE) return mergeDict(DICT_FILE);
  if (SOURCES_DROP) return dropSource(SOURCES_DROP);
  if (FLAGS.has('--sources-prune')) return pruneSources();
  if (SOURCES_FILE) return registerSources(SOURCES_FILE, SOURCES_DOC, POS[0] || 'upwork');
  if (FLAGS.has('--sources-check')) return showSources(SOURCES_DOC);
  if (KW_FILE) return mainKw();
  const runStart = Date.now();
  const freshRows = freshnessRows();
  const freshActions = planRefresh(freshRows);
  printFreshness(freshRows, freshActions);
  if (FLAGS.has('--fresh-check')) {
    console.log('\n## 数据源新鲜度\n\n| 数据源 | 取数方式 | 说明 | 状态 |\n|--------|----------|------|------|');
    for (const r of freshRows) console.log(`| ${r.source} | ${r.mode} | ${r.detail} | ${FRESH_STATE_TEXT[r.state] || r.state} |`);
    return;
  }
  const freshForced = freshActions.length > 0;
  const all = [];
  for (const kw of KEYWORDS) {
    const kStart = Date.now();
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
    mark(`检索 ${kw}`, Date.now() - kStart);
  }

  let browserResults = [];
  if (USE_BROWSER) {
    console.error('  → 浏览器层 (SPA 站点) ...');
    const bStart = Date.now();
    browserResults = await browserLayer(KEYWORDS[0]);
    mark('浏览器层', Date.now() - bStart);
    console.error(`  完成，${browserResults.length} 个站点`);
  }

  applySearchOutcome(freshRows, all, freshForced);
  printFreshness(freshRows, []);
  const curated = curate(all, browserResults);
  let auditRows = null;
  if (AUDIT) {
    console.error('  → 安全评测 (skills.sh 审计 API) ...');
    const targets = [
      ...curated.tiers.top.map((e) => ({ ...e, tier: '首选' })),
      ...curated.tiers.secondary.map((e) => ({ ...e, tier: '补强' })),
      ...curated.tiers.review.map((e) => ({ ...e, tier: '需自审' })),
    ];
    const aStart = Date.now();
    auditRows = await auditSkills(targets);
    mark('安全评测', Date.now() - aStart);
    console.error(`  完成，${auditRows.length} 条（其中 ${auditRows.filter((r) => r.audits.length).length} 条有审计记录）`);
  }
  let reputationRows = null;
  if (auditRows) {
    console.error('  → 人工评价（GitHub / ClawHub / SkillsReview）...');
    const rStart = Date.now();
    reputationRows = await collectReputation(auditRows);
    mark('人工评价', Date.now() - rStart);
    console.error(`  完成，${reputationRows.length} 条`);
  }
  let md = renderMarkdown(all, browserResults);
  const conclusion = readConclusion(CONCLUSION_FILE);
  if (conclusion) { console.error(`📝 已读入结论：${conclusion.file}`); md = `## 结论（模型综合判断）\n\n${conclusion.md}\n\n` + md; }
  md += renderCurate(curated, KEYWORDS[0]);
  if (auditRows) md += renderAudit(auditRows);
  if (reputationRows) md += renderReputation(reputationRows, KEYWORDS[0]);
  if (CURATE_ONLY) {
    md = renderCurate(curated, KEYWORDS[0]).trimStart();
    if (auditRows) md += renderAudit(auditRows);
    if (reputationRows) md += renderReputation(reputationRows, KEYWORDS[0]);
  }
  const summaryMd = renderSummary({
    requirement: '', core: KEYWORDS, groups: [], bestLabel: KEYWORDS[0],
    rows: reputationRows || [], keyword: KEYWORDS[0],
    outputs: [
      JSON_OUT ? `结果 JSON：${JSON_OUT}` : '',
      MD_OUT ? `扫描结果 Markdown：${MD_OUT}` : '',
      HTML_OUT ? `推荐页：${HTML_OUT}` : '',
      OUT_DIR ? `结构化输出目录：${OUT_DIR}` : '',
    ].filter(Boolean),
    usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
    conclusion: conclusion ? conclusion.md : '',
  });
  emitStdout(md, summaryMd);

  if (JSON_OUT) {
    writeFileSync(JSON_OUT, JSON.stringify({
      keywords: KEYWORDS, sources: all, browser: browserResults,
      usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
      freshness: freshRows.map((r) => ({ source: r.source, mode: r.mode, detail: r.detail, ageDays: r.ageDays, state: r.state })),
      source_registry: sourcesInfo(),
      curated: serialiseCurate(curated),
      ...(conclusion ? { conclusion: conclusion.md } : {}),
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
      writeFileSync(HTML_OUT, renderHtmlReputation(reputationRows, curated, KEYWORDS[0], null, usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)), freshRows, sourcesInfo(), conclusion));
      console.error(`HTML 已写入 ${HTML_OUT}`);
      if (FLAGS.has('--open')) {
        console.error(openInBrowser(HTML_OUT) ? `已在浏览器打开 ${HTML_OUT}` : `打开失败（可手动打开 ${HTML_OUT}）`);
      }
    }
  }
  if (OUT_DIR) {
    const items = (reputationRows || []).map((r) => ({
      name: r.name, owner: r.owner, repo: r.repo, link: r.link, installs: r.installs,
      tier: r.tier, desc: r.desc || '', rep: r, combined: r.combined,
      securityScore: r.securityScore, reputationScore: r.reputationScore,
    }));
    const groups = [{
      id: 'g1', label: KEYWORDS[0], note: '', score: 0, reasons: [], best: true,
      hits: items.length, scored: items.filter((i) => i.combined !== null && i.combined !== undefined).length, items,
    }];
    const written = writeStructuredOutput({
      dir: OUT_DIR,
      groups,
      analysisGroups: [{ id: 'g1', label: KEYWORDS[0], terms: KEYWORDS, note: '', finalScore: 0, reasons: [], tokens: [] }],
      all: all.map((s) => ({ ...s, groupId: 'g1' })),
      curated, auditRows, reputationRows,
      freshRows, usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
      docPath: '', cmd: `node skill-scan.mjs "${KEYWORDS[0]}" --audit --out-dir ${OUT_DIR}`,
      requirement: KEYWORDS[0], core: [],
      keywordDoc: `# 关键词清单\n\n关键词：${KEYWORDS[0]}\n\n单关键词模式，没有多组分析。\n`,
    });
    console.error(`\n结构化输出已写入 ${OUT_DIR}（${written.length} 个文件）`);
    for (const p of written) console.error(`  · ${p}`);
  }
}

/* ───────────────────────── 多关键词主流程 ───────────────────────── */

/** 从已有 JSON 重渲染结果页（不重新检索；用于事后补上 token 用量再刷新页面） */
function renderOnly() {
  if (!HTML_OUT && !OUT_DIR) {
    console.error('--render 需要配合 --html <file> 或 --out-dir <目录>：node skill-scan.mjs --render scan.json --html 结果.html [--usage usage.json]');
    process.exit(1);
  }
  let data;
  try {
    data = JSON.parse(readFileSync(RENDER_FROM, 'utf8'));
  } catch (e) {
    console.error(`读不了 ${RENDER_FROM}：${e.message}`);
    process.exit(1);
  }
  const rows = (data.reputation || []).map((r) => ({ ...r, securityReasons: r.securityReasons || [] }));
  const curated = { tiers: { high: (((data.curated || {}).tiers || {}).high) || [] } };
  const kwinfo = data.keywords && !Array.isArray(data.keywords) ? data.keywords : null;

  let kwInfo = null;
  if (kwinfo && Array.isArray(kwinfo.views)) {
    const repByKey = new Map();
    for (const r of rows) repByKey.set(`${String(r.owner || '').toLowerCase()}/${String(r.name || '').toLowerCase()}`, r);
    const groups = kwinfo.views.map((v) => {
      const g = (kwinfo.groups || []).find((x) => x.id === v.id) || {};
      return {
        id: v.id, label: v.label, note: g.note || '', score: g.finalScore ?? 0, reasons: g.reasons || [],
        best: !!v.best, hits: v.hits || 0, scored: v.scored || 0,
        items: (v.items || []).map((it) => {
          const rep = repByKey.get(`${String(it.owner || '').toLowerCase()}/${String(it.name || '').toLowerCase()}`) || null;
          return {
            ...it, rep,
            combined: rep ? rep.combined : it.combined,
            securityScore: rep ? rep.securityScore : it.securityScore,
            reputationScore: rep ? rep.reputationScore : it.reputationScore,
            desc: it.desc || '',
          };
        }),
      };
    });
    kwInfo = {
      requirement: kwinfo.requirement, core: kwinfo.core, docPath: kwinfo.doc,
      bestId: kwinfo.best, groups, cmd: kwinfo.cmd || '',
    };
  }

  const stored = data.usage || null;
  const fileTokens = readUsageFile(USAGE_FILE);
  const usage = stored
    ? { ...stored, tokens: fileTokens || stored.tokens || null }
    : (fileTokens
      ? { totalMs: 0, stages: [], requests: 0, failures: 0, cacheHits: 0, cacheMiss: 0, translations: 0, tokens: fileTokens, partial: true }
      : null);

  const keyword = (kwinfo && kwinfo.bestLabel) || (Array.isArray(data.keywords) ? data.keywords.join(' / ') : '');
  const freshRows = Array.isArray(data.freshness) ? data.freshness : null;
  const conclusion = readConclusion(CONCLUSION_FILE) || (data.conclusion ? { file: '(来自 JSON)', md: data.conclusion, html: mdToHtml(data.conclusion) } : null);
  if (conclusion) console.error(`📝 结论已加载：${conclusion.file}`);
  if (HTML_OUT) {
    try { mkdirSync(dirname(resolve(HTML_OUT)), { recursive: true }); } catch { /* 目录建不了就报错 */ }
    writeFileSync(HTML_OUT, renderHtmlReputation(rows, curated, keyword, kwInfo, usage, freshRows, sourcesInfo(), conclusion));
    console.error(`HTML 已重渲染 ${HTML_OUT}（来自 ${RENDER_FROM}，未重新检索）`);
    if (FLAGS.has('--open')) {
      console.error(openInBrowser(HTML_OUT) ? `已在浏览器打开 ${HTML_OUT}` : `打开失败（可手动打开 ${HTML_OUT}）`);
    }
  }

  /* 结构化输出：从 JSON 重建每个关键词的独立结果 */
  if (OUT_DIR) {
    const fullCurated = { tiers: (((data.curated || {}).tiers) || {}), browser: (data.curated || {}).browser || { kept: [], noise: 0, noiseGroups: [] } };
    const groups = (kwInfo ? kwInfo.groups : []).map((g) => ({
      id: g.id, label: g.label, note: g.note, score: g.score, reasons: g.reasons,
      best: !!g.best, hits: g.hits || 0, scored: g.scored || 0, items: g.items || [],
    }));
    const docPath = (kwinfo && kwinfo.doc) || '';
    let keywordDoc = '';
    try { if (docPath && existsSync(docPath)) keywordDoc = readFileSync(docPath, 'utf8'); } catch { /* 清单不在就重建 */ }
    if (!keywordDoc && kwinfo && Array.isArray(kwinfo.groups)) {
      const ranked = [...kwinfo.groups].sort((a, b) => (b.finalScore || 0) - (a.finalScore || 0));
      const bestG = ranked.find((g) => g.id === kwinfo.best) || ranked[0] || { id: '', label: '', finalScore: 0, reasons: [] };
      keywordDoc = renderKeywordDoc(
        { requirement: kwinfo.requirement || '', core: kwinfo.core || [] },
        { groups: kwinfo.groups, best: bestG, ranked },
        { cmd: kwinfo.cmd || '', hits: (kwinfo.views || []).map((v) => ({ id: v.id, label: v.label, hits: v.hits || 0, scored: v.scored || 0 })), freshness: data.freshness || [] },
      );
    }
    const written = writeStructuredOutput({
      dir: OUT_DIR,
      groups,
      analysisGroups: (kwinfo && kwinfo.groups) || [],
      all: Array.isArray(data.sources) ? data.sources : [],
      curated: fullCurated,
      auditRows: Array.isArray(data.audit) ? data.audit : [],
      reputationRows: rows,
      freshRows, usage,
      docPath, cmd: '', requirement: (kwinfo && kwinfo.requirement) || '',
      core: (kwinfo && kwinfo.core) || [], keywordDoc, conclusion,
      browserResults: Array.isArray(data.browser) ? data.browser : [], mergedKeyword: (kwinfo && kwinfo.bestLabel) || '',
      mergedHtml: HTML_OUT && existsSync(HTML_OUT) ? readFileSync(HTML_OUT, 'utf8') : '',
    });
    console.error(`\n结构化输出已写入 ${OUT_DIR}（${written.length} 个文件）`);
    for (const p of written) console.error(`  · ${p}`);
  }
}

/** 每组关键词各跑一遍 API 层；被选中的那组额外跑浏览器层 */
async function mainKw() {
  const runStart = Date.now();
  const kw = loadKwFile(KW_FILE);
  if (kw.groups.length < KW_MIN_GROUPS) {
    console.error(`⚠️ 关键词只有 ${kw.groups.length} 组（建议 ${KW_MIN_GROUPS}–${KW_MAX_GROUPS} 组）`);
  }
  const capped = kw.groups.slice(0, KW_MAX_GROUPS);
  if (kw.groups.length > KW_MAX_GROUPS) {
    console.error(`⚠️ 关键词 ${kw.groups.length} 组，超过 ${KW_MAX_GROUPS} 组，只取前 ${KW_MAX_GROUPS} 组`);
  }
  let analysis = analyseKeywords({ ...kw, groups: capped }, KW_PICK);
  let best = analysis.best;
  for (const g of analysis.ranked) {
    g.coreHitText = g.tokens.filter((t) => kw.core.some((c) => c === t || (c.includes(t) && t.length >= 3))).join('、');
  }
  mark('关键词分析', Date.now() - runStart);
  console.error(`\n🧠 关键词分析：${analysis.groups.length} 组，最优 = ${best.label}（${best.finalScore} 分）`);

  // 1) 先把关键词清单落文档（清单 + 分析结论）
  const docPath = KW_DOC || KW_FILE.replace(/\.json$/i, '') + '.md';
  try { mkdirSync(dirname(docPath), { recursive: true }); } catch (e) { /* 目录已存在 */ }
  let cmd = `node skill-scan.mjs --kw-file ${KW_FILE}${KW_DOC ? ` --kw-doc ${KW_DOC}` : ''}`
    + `${KW_PICK ? ` --kw-pick "${KW_PICK}"` : ''}`
    + `${AUDIT ? ' --audit' : ''}${MD_OUT ? ` --md ${MD_OUT}` : ''}${JSON_OUT ? ` --json ${JSON_OUT}` : ''}${HTML_OUT ? ` --html ${HTML_OUT}` : ''}`;
  writeFileSync(docPath, renderKeywordDoc(kw, analysis, { cmd }));
  console.error(`  关键词清单已写入 ${docPath}`);

  // 1b) --kw-confirm：关键词先给用户确认（可调整），确认之后才开始检索
  if (FLAGS.has('--kw-confirm')) {
    const pendingPath = KW_CONFIRM_FILE || (KW_FILE.replace(/\.json$/i, '') + '.待确认.json');
    const rerunCmd = `node skill-scan.mjs --kw-file ${pendingPath}${KW_DOC ? ` --kw-doc ${KW_DOC}` : ''}`
      + `${AUDIT ? ' --audit' : ''}${MD_OUT ? ` --md ${MD_OUT}` : ''}${JSON_OUT ? ` --json ${JSON_OUT}` : ''}${HTML_OUT ? ` --html ${HTML_OUT}` : ''}${OUT_DIR ? ` --out-dir ${OUT_DIR}` : ''}`;
    const conf = await confirmKeywords(kw, analysis, { pendingPath, rerunCmd });
    if (!conf || conf.action === 'quit') {
      console.error('\n✋ 关键词未确认，已停止（没有检索任何数据源）');
      return;
    }
    analysis = conf.analysis;
    best = analysis.best;
    if (conf.pick) {
      KW_PICK = conf.pick;
      if (!cmd.includes('--kw-pick')) cmd += ` --kw-pick "${conf.pick}"`;
    }
    writeFileSync(docPath, renderKeywordDoc(kw, analysis, { cmd }));
    console.error(`  ✅ 关键词已确认：${analysis.groups.length} 组，主关键词「${best.label}」`);
  }

  if (FLAGS.has('--kw-plan')) {
    console.log(`\n## 关键词分析（--kw-plan：只分析不搜索）\n\n需求：${kw.requirement || '（未填写）'}\n\n`);
    console.log('| 组 | 关键词 | 分析分 | 结论 |\n|----|--------|--------|------|');
    for (const g of analysis.ranked) {
      console.log(`| ${g.id} | ${g.label} | ${g.finalScore} | ${g.id === best.id ? '**选中**' : '备选'} |`);
    }
    console.log(`\n选中：${best.label}（${best.finalScore} 分）\n理由：${best.reasons.join('；')}`);
    printGroupReasons(analysis);
    return;
  }

  // 2) 检索前的数据源新鲜度检查（超过阈值就重新拉取）
  const freshRows = freshnessRows();
  const freshActions = planRefresh(freshRows);
  printFreshness(freshRows, freshActions);
  if (FLAGS.has('--fresh-check')) {
    console.log('\n## 数据源新鲜度\n\n| 数据源 | 取数方式 | 说明 | 状态 |\n|--------|----------|------|------|');
    for (const r of freshRows) console.log(`| ${r.source} | ${r.mode} | ${r.detail} | ${FRESH_STATE_TEXT[r.state] || r.state} |`);
    return;
  }
  const freshForced = freshActions.length > 0;

  // 3) 逐组搜索
  const all = [];
  const groupResults = {};
  const searchGroup = async (g) => {
    const gStart = Date.now();
    console.error(`\n🔍 [${g.id}] 关键词：${g.label}`);
    const res = [];
    for (const [name, fn] of Object.entries(SOURCES)) {
      process.stderr.write(`  → ${name} ... `);
      const t0 = Date.now();
      let r;
      try {
        r = await fn(g.label);
      } catch (e) {
        r = { source: name, items: [], note: `失败：${e.message}` };
      }
      console.error(`${r.items.length} 条 / ${((Date.now() - t0) / 1000).toFixed(1)}s ${r.note ? `(${r.note})` : ''}`);
      res.push({ keyword: g.label, groupId: g.id, ...r });
    }

    /* 中文增强：关键词里带中文才跑（英文需求零额外开销、零额外配额） */
    const cnHit = hasCJK(g.label) || (g.terms || []).some(hasCJK);
    if (cnHit) {
      process.stderr.write('  → GitHub 仓库搜索（中文） ... ');
      const t1 = Date.now();
      let gh;
      try { gh = await searchGitHubRepos(g.label, { repoLimit: 4, perRepo: 2 }); }
      catch (e) { gh = { source: 'GitHub 仓库搜索', items: [], note: `失败：${e.message}` }; }
      console.error(`${gh.items.length} 条 / ${((Date.now() - t1) / 1000).toFixed(1)}s (${gh.note || ''})`);
      res.push({ keyword: g.label, groupId: g.id, ...gh });

      process.stderr.write('  → 中文社区（CSDN / B站 / RSS） ... ');
      const t2 = Date.now();
      let cn;
      try { cn = await searchChineseCommunity(g.label, { limit: 12 }); }
      catch (e) { cn = { source: '中文社区', items: [], leads: [], note: `失败：${e.message}` }; }
      console.error(`${cn.items.length} 条候选 / ${cn.leads.length} 条线索 / ${((Date.now() - t2) / 1000).toFixed(1)}s`);
      res.push({ keyword: g.label, groupId: g.id, ...cn });
    }

    groupResults[g.id] = res;
    mark(`检索 ${g.label}`, Date.now() - gStart);
    return res;
  };

  /* --serve 模式：只检索最佳组，其余组等用户点开再搜（省 7/8 的请求与时间） */
  const lazyMode = SERVE_PORT > 0;
  const groupsToSearch = lazyMode ? [best] : analysis.groups;
  for (const g of groupsToSearch) {
    const res = await searchGroup(g);
    for (const r of res) all.push(r);
  }
  if (lazyMode && analysis.groups.length > 1) {
    console.error(`\n⏭  已跳过 ${analysis.groups.length - 1} 组（--serve 按需检索模式）`);
  }

  /* 外部候选（网页搜索兜底）：并进候选集，和普通条目一样送审计、一样进排名 */
  if (EXTRA_CANDIDATES) {
    const extra = loadExtraCandidates(EXTRA_CANDIDATES);
    console.error(`\n➕ 外部候选：${extra.note}`);
    for (const it of extra.items) {
      const slugs = await resolveSkillSlugs(it.repo);
      if (slugs.length) it.name = slugs[0];
      else if (!it.name) it.name = it.repo.split('/').pop();
    }
    const src = { keyword: best.label, groupId: best.id, source: '外部候选', items: extra.items, leads: extra.leads, note: extra.note };
    all.push(src);
    if (groupResults[best.id]) groupResults[best.id].push(src);
  }

  // 4) 浏览器层只对选中的那组跑（最贵）
  let browserResults = [];
  if (USE_BROWSER) {
    console.error(`\n  → 浏览器层 (SPA 站点，关键词「${best.label}») ...`);
    const bStart = Date.now();
    browserResults = await browserLayer(best.label);
    mark('浏览器层', Date.now() - bStart);
    console.error(`  完成，${browserResults.length} 个站点`);
  }

  const curated = curate(all, browserResults);
  const groupCur = {};
  // 未检索的组（--serve 模式）给空分档，等按需检索时再补
  for (const g of analysis.groups) groupCur[g.id] = curate(groupResults[g.id] || [], []);

  // 5) 审计 + 口碑（对合并候选集做一次，所有组共享）
  let auditRows = null;
  let reputationRows = null;
  const auditMemo = new Map();     // 跨组复用审计结果（同一仓库不重复请求）
  const repMemo = new Map();       // 跨组复用口碑结果
  if (AUDIT) {
    console.error('  → 安全评测 (skills.sh 审计 API) ...');
    const targets = [
      ...curated.tiers.top.map((e) => ({ ...e, tier: '首选' })),
      ...curated.tiers.secondary.map((e) => ({ ...e, tier: '补强' })),
      ...curated.tiers.review.map((e) => ({ ...e, tier: '需自审' })),
    ]
      // 分档优先（首选 → 补强 → 需自审），档内按安装量；再截断，避免审计与 GitHub 调用爆量
      .sort((a, b) => {
        const rank = { 首选: 0, 补强: 1, 需自审: 2 };
        return (rank[a.tier] - rank[b.tier]) || (b.installs - a.installs);
      })
      .slice(0, KW_CANDIDATES);
    const aStart = Date.now();
    auditRows = await auditSkills(targets, auditMemo);
    mark('安全评测', Date.now() - aStart);
    console.error(`  完成，${auditRows.length} 条（其中 ${auditRows.filter((r) => r.audits.length).length} 条有审计记录）`);
    console.error('  → 人工评价（GitHub / ClawHub / SkillsReview）...');
    const rStart = Date.now();
    reputationRows = await collectReputation(auditRows, repMemo);
    mark('人工评价', Date.now() - rStart);
    console.error(`  完成，${reputationRows.length} 条`);
  }

  // 6) 每组视图：命中条目 + 已算好的分数
  const keyOf = (o) => `${String(o.owner || '').toLowerCase()}/${String(o.name || '').toLowerCase()}`;
  const repByKey = new Map();
  for (const r of (reputationRows || [])) repByKey.set(keyOf(r), r);
  const tierOf = (c, e) => {
    for (const t of ['top', 'secondary', 'review', 'caution']) if (c.tiers[t].includes(e)) {
      return { top: '首选', secondary: '补强', review: '需自审', caution: '需留意' }[t];
    }
    return '';
  };
  /** 由「某组的分档 + 口碑映射」算出该组视图（命中条目、评分、TOP 排序） */
  const buildGroupView = (g, c, repMap, raw) => {
    const entries = [...c.tiers.top, ...c.tiers.secondary, ...c.tiers.review, ...c.tiers.caution]
      .sort((a, b) => b.installs - a.installs);
    const items0 = entries.map((e) => {
      const rep = repMap.get(keyOf(e)) || null;
      return {
        name: e.name, repo: e.repo || '', owner: e.owner || '', link: e.link || '',
        installs: e.installs, desc: e.desc || '', tier: tierOf(c, e), rep,
        combined: rep ? rep.combined : null,
        securityScore: rep ? rep.securityScore : null,
        reputationScore: rep ? rep.reputationScore : null,
      };
    });
    // 有第三方评分的排前面（TOP10 才有内容），其余按安装量
    const items = items0
      .sort((a, b) => ((b.combined === null ? 0 : 1) - (a.combined === null ? 0 : 1))
        || ((b.combined ?? 0) - (a.combined ?? 0)) || (b.installs - a.installs))
      .slice(0, KW_LIMIT);
    /* 中文社区线索：文章 / 视频，没有仓库指向，只作线索不参与评分 */
    const cnLeads = [];
    for (const s of (raw || [])) {
      if (!['中文社区', '外部候选'].includes(s.source) || !Array.isArray(s.leads)) continue;
      for (const l of s.leads) {
        cnLeads.push({
          title: l.name || '', link: l.link || '', site: l.cnSite || '中文社区',
          author: l.author || '', views: l.views || 0, summary: l.summary || '',
          repos: (l.repos || []).slice(0, 2),
        });
      }
    }
    return {
      id: g.id, label: g.label, note: g.note, score: g.finalScore, reasons: g.reasons,
      best: g.id === best.id, hits: entries.length,
      scored: items.filter((i) => i.combined !== null).length, items,
      cnLeads: cnLeads.slice(0, 12),
      loaded: true,
    };
  };
  const groupViews = analysis.groups.map((g) => {
    if (lazyMode && g.id !== best.id) {
      // 未检索：只给分析信息，命中数留空，页面显示「点击后按需检索」
      return {
        id: g.id, label: g.label, note: g.note, score: g.finalScore, reasons: g.reasons,
        best: false, hits: 0, scored: 0, items: [], loaded: false,
      };
    }
    return buildGroupView(g, groupCur[g.id], repByKey, groupResults[g.id]);
  });

  // 7) 关键词清单补上实际命中数
  applySearchOutcome(freshRows, all, freshForced);
  printFreshness(freshRows, []);
  const conclusion = readConclusion(CONCLUSION_FILE);
  if (conclusion) console.error(`\n📝 已读入结论：${conclusion.file}`);
  const docCmd = `node skill-scan.mjs --kw-file ${KW_FILE}${KW_DOC ? ` --kw-doc ${KW_DOC}` : ''}`
    + `${KW_PICK ? ` --kw-pick "${KW_PICK}"` : ''}`
    + `${AUDIT ? ' --audit' : ''}${MD_OUT ? ` --md ${MD_OUT}` : ''}${JSON_OUT ? ` --json ${JSON_OUT}` : ''}${HTML_OUT ? ` --html ${HTML_OUT}` : ''}`
    + `${OUT_DIR ? ` --out-dir ${OUT_DIR}` : ''}${CONCLUSION_FILE ? ` --conclusion ${CONCLUSION_FILE}` : ''}`;
  const keywordDoc = renderKeywordDoc(kw, analysis, {
    cmd: docCmd,
    hits: groupViews.map((v) => ({ id: v.id, label: v.label, hits: v.hits, scored: v.scored })),
    freshness: freshRows,
  });
  writeFileSync(docPath, keywordDoc);

  // 8) 输出
  let md = `\n## 关键词清单　需求：${kw.requirement || '（未填写）'}\n\n`;
  if (conclusion) md += `\n## 结论（模型综合判断）\n\n${conclusion.md}\n`;
  md += `| 组 | 关键词 | 分析分 | 命中 | 结论 |\n|----|--------|--------|------|------|\n`;
  for (const v of groupViews) {
    md += `| ${v.id} | ${v.label} | ${v.score} | ${v.hits} | ${v.best ? '**选中（已完整搜索）**' : '备选（可切换）'} |\n`;
  }
  md += `\n选中关键词：**${best.label}**　清单文档：${docPath}\n`;
  md += renderMarkdown(all, browserResults);
  md += renderCurate(curated, best.label);
  if (auditRows) md += renderAudit(auditRows);
  if (reputationRows) md += renderReputation(reputationRows, best.label);
  const summaryMd = renderSummary({
    requirement: kw.requirement || '', core: kw.core || [],
    groups: groupViews.map((v) => ({ id: v.id, label: v.label, score: v.score, hits: v.hits, best: v.best })),
    bestLabel: best.label,
    rows: reputationRows || [], keyword: best.label,
    outputs: [
      docPath ? `关键词清单：${docPath}` : '',
      MD_OUT ? `扫描结果 Markdown：${MD_OUT}` : '',
      JSON_OUT ? `结果 JSON：${JSON_OUT}` : '',
      HTML_OUT ? `推荐页：${HTML_OUT}` : '',
      OUT_DIR ? `结构化输出目录：${OUT_DIR}` : '',
      USAGE_FILE ? `运行用量：${USAGE_FILE}` : '',
    ].filter(Boolean),
    usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
    conclusion: conclusion ? conclusion.md : '',
  });
  emitStdout(md, summaryMd);

  if (JSON_OUT) {
    writeFileSync(JSON_OUT, JSON.stringify({
      keywords: {
        requirement: kw.requirement, core: kw.core, doc: docPath,
        best: best.id, bestLabel: best.label, cmd: docCmd,
        groups: analysis.groups.map((g) => ({
          id: g.id, label: g.label, terms: g.terms, note: g.note,
          staticScore: g.staticScore, finalScore: g.finalScore, overlap: g.overlap,
          reasons: g.reasons, tokens: g.tokens,
        })),
        views: groupViews.map((v) => ({
          id: v.id, label: v.label, best: v.best, hits: v.hits, scored: v.scored,
          items: v.items.map((i) => ({
            name: i.name, owner: i.owner, repo: i.repo, link: i.link, installs: i.installs,
            tier: i.tier, desc: i.desc,
            combined: i.combined, securityScore: i.securityScore, reputationScore: i.reputationScore,
          })),
        })),
      },
      keywords_searched: all.map((s) => ({ keyword: s.keyword, groupId: s.groupId, source: s.source, count: s.items.length, note: s.note || '' })),
      ...(conclusion ? { conclusion: conclusion.md } : {}),
      usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
      freshness: freshRows.map((r) => ({ source: r.source, mode: r.mode, detail: r.detail, ageDays: r.ageDays, state: r.state })),
      sources: all, browser: browserResults,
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
      const mergedHtml = renderHtmlReputation(reputationRows, curated, best.label, {
        requirement: kw.requirement, core: kw.core, docPath, bestId: best.id,
        groups: groupViews, cmd: docCmd,
      }, usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)), freshRows, sourcesInfo(), conclusion);
      writeFileSync(HTML_OUT, mergedHtml);
      console.error(`HTML 已写入 ${HTML_OUT}`);
      /* --serve：页面要靠本地服务才能按需检索，不能用 file:// 打开（服务起来后开 URL） */
      if (FLAGS.has('--open') && !lazyMode) {
        console.error(openInBrowser(HTML_OUT) ? `已在浏览器打开 ${HTML_OUT}` : `打开失败（可手动打开 ${HTML_OUT}）`);
      }
    }
  }
  if (OUT_DIR) {
    const written = writeStructuredOutput({
      dir: OUT_DIR,
      groups: groupViews,
      analysisGroups: analysis.groups,
      all, curated, auditRows, reputationRows,
      freshRows, usage: usageSnapshot(Date.now() - runStart, readUsageFile(USAGE_FILE)),
      docPath, cmd: docCmd, requirement: kw.requirement, core: kw.core, keywordDoc, conclusion,
      browserResults, mergedKeyword: best.label,
      mergedHtml: HTML_OUT && reputationRows ? readFileSync(HTML_OUT, 'utf8') : '',
    });
    console.error(`\n结构化输出已写入 ${OUT_DIR}（${written.length} 个文件）`);
    for (const p of written) console.error(`  · ${p}`);
  }

  /* --serve：起本地服务，其它关键词点一下才检索 */
  if (lazyMode) {
    await startServeServer({
      port: SERVE_PORT,
      htmlPath: HTML_OUT,
      analysis, best, groupViews, searchGroup, buildGroupView,
      auditMemo, repMemo, all, groupCur,
      initialRows: reputationRows || [],
    });
  }
}

/**
 * 本地服务：页面点其它关键词时按需检索。
 * 只监听 127.0.0.1，不对外暴露；检索到的结果实时渲染成 HTML 回填页面。
 */
async function startServeServer(ctx) {
  const { port, htmlPath, analysis, best, groupViews, searchGroup, buildGroupView, auditMemo, repMemo, all, groupCur, initialRows } = ctx;
  const byId = new Map();
  for (const v of groupViews) byId.set(v.id, v);
  const analysisById = new Map();
  for (const g of analysis.groups) analysisById.set(g.id, g);
  const inflight = new Map();
  /* 已加载各组的口碑结果累积：用于刷新「其余」「待补」两张全局表 */
  const loadedRows = [];
  const seenRows = new Set();
  const addRows = (rows) => {
    for (const r of rows || []) {
      const k = `${String(r.owner || '').toLowerCase()}/${String(r.name || '').toLowerCase()}`;
      if (seenRows.has(k)) continue;
      seenRows.add(k);
      loadedRows.push(r);
    }
  };
  addRows(initialRows);

  const handler = async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    const send = (code, type, body) => {
      res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    try {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        if (!htmlPath || !existsSync(htmlPath)) return send(404, 'text/plain; charset=utf-8', '结果页不存在');
        return send(200, 'text/html; charset=utf-8', readFileSync(htmlPath, 'utf8'));
      }
      const m = url.pathname.match(/^\/api\/group\/([A-Za-z0-9_-]+)$/);
      if (!m) return send(404, 'text/plain; charset=utf-8', 'not found');
      const gid = m[1];
      const g = analysisById.get(gid);
      if (!g) return send(404, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: '没有这一组关键词' }));

      const payloadOf = (view) => {
        const scoredCount = loadedRows.filter((r) => r.combined !== null).length;
        return {
          ok: true,
          html: renderGroupView(view),
          note: `${view.hits} 条命中 · ${view.scored} 条有第三方评分`,
          restHtml: renderRestTable(loadedRows),
          pendingHtml: renderPendingTable(loadedRows),
          restCount: Math.max(0, scoredCount - 10),
          pendingCount: loadedRows.filter((r) => r.combined === null).length,
        };
      };

      // 已经检索过 → 直接返回缓存
      const cached = byId.get(gid);
      if (cached && cached.loaded) return send(200, 'application/json; charset=utf-8', JSON.stringify(payloadOf(cached)));
      // 正在检索 → 等同一个 promise，避免重复请求
      if (inflight.has(gid)) {
        const view = await inflight.get(gid);
        return send(200, 'application/json; charset=utf-8', JSON.stringify(payloadOf(view)));
      }

      const p = (async () => {
        console.error(`\n🔎 按需检索：[${g.id}] ${g.label}`);
        const res2 = await searchGroup(g);
        for (const r of res2) if (!all.some((x) => x.groupId === g.id && x.source === r.source)) all.push(r);
        const cur = curate(res2, []);
        groupCur[g.id] = cur;

        let repMap = repMemo;
        if (AUDIT) {
          const targets = [
            ...cur.tiers.top.map((e) => ({ ...e, tier: '首选' })),
            ...cur.tiers.secondary.map((e) => ({ ...e, tier: '补强' })),
            ...cur.tiers.review.map((e) => ({ ...e, tier: '需自审' })),
          ]
            .sort((a, b) => {
              const rank = { 首选: 0, 补强: 1, 需自审: 2 };
              return (rank[a.tier] - rank[b.tier]) || (b.installs - a.installs);
            })
            .slice(0, KW_CANDIDATES);
          const ar = await auditSkills(targets, auditMemo);
          const rr = await collectReputation(ar, repMemo);
          addRows(rr);
          repMap = new Map();
          for (const r of rr) repMap.set(`${String(r.owner || '').toLowerCase()}/${String(r.name || '').toLowerCase()}`, r);
        }
        const view = buildGroupView(g, cur, repMap, groupResults[g.id]);
        byId.set(gid, view);
        console.error(`  完成，${view.hits} 条命中 · ${view.scored} 条有第三方评分`);
        return view;
      })();
      inflight.set(gid, p);
      try {
        const view = await p;
        return send(200, 'application/json; charset=utf-8', JSON.stringify(payloadOf(view)));
      } finally {
        inflight.delete(gid);
      }
    } catch (e) {
      console.error(`按需检索失败：${e && e.message ? e.message : e}`);
      return send(500, 'application/json; charset=utf-8', JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }));
    }
  };

  /* 端口被占用就往后找（最多试 10 个）；全被占用才报错 */
  let realPort = port;
  let server = null;
  for (let i = 0; i < 10; i++) {
    const candidate = port + i;
    try {
      server = await new Promise((resolve2, reject2) => {
        const s = createServer(handler);
        s.once('error', reject2);
        s.listen(candidate, '127.0.0.1', () => resolve2(s));
      });
      realPort = candidate;
      if (i > 0) console.error(`\n⚠️ 端口 ${port} 被占用，改用 ${candidate}`);
      break;
    } catch (e) {
      if (e && (e.code === 'EADDRINUSE' || e.code === 'EACCES')) {
        if (i === 9) {
          console.error(`\n❌ 端口 ${port}–${port + 9} 都被占用，起不了本地服务。`);
          console.error('   换个端口重跑：--serve 9100（或关掉占用端口的程序）。');
          return;
        }
        continue;
      }
      throw e;
    }
  }

  const baseUrl = `http://127.0.0.1:${realPort}/`;
  console.error(`\n🌐 本地服务已启动：${baseUrl}`);
  console.error('   页面上其它关键词点一下才会检索（会提示「搜索中…」）；按 Ctrl+C 停止服务。');
  openUrlInBrowser(baseUrl);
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
