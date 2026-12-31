# 已发现未接的数据源：原因与接入方案

对应脚本里 `UNCONNECTED_NOTES` 常量（`scripts/skill-scan.mjs`）。页面「数据源清单 → 为什么还没接」折叠块与本文件同源。

> **本表是手写的「人工核实结论」；脚本每次跑 `--sources` 还会自动探活并派生一套结论**，两者并存，冲突时以人工核实为准。最新一次自动判定见 `references/registry-snapshot.md` 的「自动判定」列（带探测证据）。
>
> 源失效了要清掉：`--sources-prune` 看哪些源连续失败，`--sources-drop "<源名>"` 移除（registry 与候选清单一起删）。本表里已经移除的源应同步删掉对应小节。

**「已发现未接」= 登记过、但脚本里还没有适配器函数。** 登记 ≠ 接入；接入要写代码（一个取数函数 + 字段映射），不是配置能解决的。所有接口结论都是**实测**出来的，没实测的写明了。

## 总览

| # | 源 | 类别 | 未接入原因 | 简单接入方案 | 难度 | 方案已实测 |
|---|---|---|---|---|---|---|
| 1 | verified-skill.com | 第三方打分 | 登记时按静态页探活，评分字段在前端渲染里没暴露，当时没翻它的 JSON 接口 | `GET /api/v1/skills?search=<kw>&limit=100` → certTier/certScore/trustScore/trustTier/isTainted/evalScore | 简单 | ✅ |
| 2 | agentskills.cv | 人工评价 | 登记时只探了文档页，评分在技能列表页 | `GET /api/skills?q=<kw>` → avgRating/ratingCount/starsCount/downloads | 简单 | ✅ |
| 3 | skillsafe.ai | 第三方打分 | 站点主体是 skill/app 目录页，评分散在各技能详情页 | `GET https://api.skillsafe.ai/v1/skills/search?q=<kw>`，信任三态 verified/divergent/critical | 中等 | ✅ |
| 4 | skillbay.sh | 人工评价 | 登记时按静态页探活，没翻 llms.txt 与 openapi.json | `GET /api/v1/skills?q=<kw>`（q/category/free/limit）+ 全量快照 `GET /api` | 简单 | ✅ |
| 5 | suedeai.directory | 热门榜单 / 第三方打分 | 登记时只看目录页，没翻它自述的 `/api/` 数据页 | `GET /search-index.json`（3.6MB / 4,094 条）→ grade/score/installs | 简单 | ✅ |
| 6 | oathe.ai | 第三方打分 | 登记时直连 `ERR_CONNECTION_CLOSED`，误判为只能走浏览器层 | `GET https://audit-engine.oathe.ai/api/skill/{owner}/{repo}/summary`（匿名可调，**只按仓库 slug 查**） | 简单（属审计层） | ✅ |
| 7 | skillpi.com | 人工评价 | 无 JSON 接口：llms.txt 404、`/api/*` 全 404；评价正文在服务端渲染的分页卡片里 | 只能写专用 HTML 解析器：抓 `/reviews/` 分页 → 星级/正文/日期 → 进口碑分 | 难 | ✅（确认无接口） |
| 8 | skill-signal.org | 热门榜单 / 第三方打分 | 无 JSON：`/api/skills`、`/llms.txt`、候选 `.json` 全 404 | 只能解析 `/reports/top-100-agent-skills`（44KB HTML）取 Top100 + 首个风险 | 难 | ✅（确认无接口） |
| 9 | tessl.ai | 第三方打分 | 站点已跳 tessl.io/registry/discover（Next.js），api.tessl.io 存在但公开路径未暴露 | 逆向 Next 的 RSC 数据（脆弱）或等官方 API；暂不建议投入 | 难 | ✅（确认路径未暴露） |
| 10 | skillselion.com | 热门榜单 | Cloudflare 人机校验，curl 直接 403，浏览器层可开但不稳 | 走浏览器层读榜单 DOM，当日缓存一次快照，失败即跳过 | 中等 | ✅（确认 403） |
| 11 | ModelsAtlas | 第三方打分 | Cloudflare 403；浏览器层 `/search/?q=` 等 3/5/8 秒都不回结果 | 暂缓：等公开 API 或挑战能稳定通过再写适配器 | 阻塞 | ✅（确认拿不到） |

难度分布：**简单 5 个**（verified-skill、agentskills.cv、skillbay.sh、suedeai.directory、oathe.ai）、**中等 2 个**（skillsafe.ai、skillselion.com）、**难 3 个**（skillpi、skill-signal、tessl）、**阻塞 1 个**（ModelsAtlas）。

> 上表是第一轮发现（`web_search` 搜出来的新站）。第二轮把手写清单 `skill-数据源.md` 里的站点也登记进来了，共 8 个，见文末「第二轮登记的 8 个」。

## 第二轮登记的 8 个（来自手写清单 skill-数据源.md）

| 源 | 类别 | 未接入原因 | 简单接入方案 | 难度 | 方案已实测 |
|---|---|---|---|---|---|
| MCP Skills | 第三方打分 | 登记时只探了首页，没翻 llms.txt 与公开数据集 | `GET /data/latest.json`（3,484 行静态数据集）+ `GET /api/gate/<owner>/<repo>`（单仓门禁判定） | 简单 | ✅ |
| AgentGid | 热门榜单 | 登记时只探了首页 | `GET https://agentgid.com/app/api/search.md?q=<关键词>` → 直接返回 Markdown | 简单 | ✅ |
| SkillHub CN | 热门榜单 | 中文站，CLI 需注册不装；未确认公开接口 | 先翻 llms.txt 确认有无公开搜索接口 / 静态数据集 | 中等 | ✅（llms.txt 200） |
| MrTechKing | 热门榜单 / 第三方打分 | llms.txt 全是博客，没有 skill 搜索接口 | 只能解析榜单页 HTML | 难 | ✅（确认无接口） |
| thereisanagentforthis | 第三方打分 | 主体是 agent/API 目录，聚合页是 HTML | 只能解析 /agent/clawhub 的情感倾向页，弱口碑信号 | 难 | ✅（确认只有 HTML） |
| OpenClaw Directory | 热门榜单 | /skills 实测 404，站点其实是指南/博客 | 建议从清单移除（非 skill 源） | 难 | ✅（确认无 skills 页） |
| SkillEmall | 第三方打分 | 访问不稳：探活 fetch aborted，复测一次 200 后又超时 | 先确认可达与有无公开 API | 阻塞 | ✅（确认不稳） |
| Skill Registry | 热门榜单 | 两次请求都 http=000 连不上，站点自述稳定性差 | 先确认域名是否还活着 | 阻塞 | ✅（确认连不上） |

### MCP Skills —— 简单，接口已实测

- **方案**（2026-12-31 实测）：
  - `GET https://mcpskills.io/data/latest.json` → 静态数据集，`rows` 3,484 条，字段 `key / repo / package / composite / tier / mode / license / stars / forks / description`；
  - `GET https://mcpskills.io/api/gate/<owner>/<repo>` → `{proceed, reason, tier, composite, verified, page_url, scored_at, algorithm_version}`。实测 `anthropics/skills` → `proceed:false`、`reason:"Blocked: no license"`、`composite:6.4`；
  - 免费档 10 次扫描/天，批量跑要限速。
- **口径提醒**：它把「没有许可证」直接判成 Blocked，和 skills.sh 五家的口径不一样。按评分规则**取最差、不做平均**；但要在页面上注明是它自己的判定，不要让人以为是五家共识。

### AgentGid —— 简单，接口已实测

- **方案**：`GET https://agentgid.com/app/api/search.md?q=<关键词>` → 直接返回 Markdown 搜索结果（无 JS、无鉴权）；每张卡片还有 `<路径>/agent.md` 的静态 Markdown；另有 MCP 服务（`find_skills(query)`）。
- **注意**：它是 agent / MCP / API / 模型混合目录，接入时只取 skill 卡片，别把模型价格之类混进 skill 榜。

### SkillHub CN —— 中等

- 9.8 万 skill、宣称 100% 安全准入（腾讯云科恩实验室扫描）+ 实名认证。CLI 需注册，按规则**不装**，只能走网页/API。
- `https://skillhub.cn/llms.txt` 实测 200，先确认它有没有公开搜索接口或静态数据集，再决定要不要写适配器。

### 其余四个的结论

- **MrTechKing**：llms.txt 里全是博客与工具测评，没有 skill 搜索接口；跟 skills.sh / Linkly 的安装量口径高度重叠，建议排最后。
- **thereisanagentforthis**：不是 skill 打分站，是 agent/API 目录；`/agent/clawhub` 把 X 上的讨论做情感倾向汇总，只能当弱口碑信号，且对「没人讨论过的 skill」没有覆盖。
- **OpenClaw Directory**：`/skills` 实测 404，站点实际是 OpenClaw 指南/博客（`/guides`、`/blog`），建议从清单里移除或标「非 skill 源」。
- **SkillEmall**：访问不稳（一次 200、一次超时）。它主打 Process rating 十项参数 + Safety/Quality 拆分，如果接口能稳定拿到，价值很高，值得等它稳定。
- **Skill Registry**：两次都连不上（http=000），先确认域名是否还活着。

## 逐个说明

### 1. verified-skill.com —— 简单，接口已实测

- **原因**：登记时探活用的是首页静态页，分数字段（certTier / trustScore）在前端渲染，HTML 里读不到；当时没去找它的 JSON 接口。
- **方案**：`GET https://verified-skill.com/api/v1/skills?search=<关键词>&limit=100`
  - `search` 才是真过滤参数（`q=` 会返回不过滤的全量）；
  - 每页 20 条，`limit` 上限 100；全站总量 2,438,825；
  - 关键字段：`certTier`（VERIFIED）、`certScore`、`trustScore`、`trustTier`（如 T2）、`vskillInstalls`、`githubStars`、`trendingScore7d` / `trendingScore30d`、`isTainted`、`evalScore` / `evalVerdict`、`provenanceVerified`；
  - 还有 `skillSlug` / `ownerSlug` / `repoSlug`，可直接与候选对齐。
- **落点**：`certTier=VERIFIED` 与 `provenanceVerified` 参与安全分，`trustScore` 进口碑分，`isTainted=true` 直接剔除，`trendingScore*` 当热度参考。

### 2. agentskills.cv —— 简单，接口已实测

- **原因**：登记时探活的是 `/docs/agent-skills` 文档页，评分在技能列表页。
- **方案**：`GET https://agentskills.cv/api/skills?q=<关键词>`
  - 返回 `{data:[], total, limit, offset}`，分页 `limit` / `offset`；
  - 字段：`avgRating`、`ratingCount`、`starsCount`、`forksCount`、`downloadCount`、`githubUrl`、`author`、`category`、`lastCommitAt`。
- **注意**：`?q=upwork` 返回 0 条是**它目录里确实没有 upwork 类技能**，不是接口坏了。写适配器时要区分「空结果」和「请求失败」。
- **落点**：`avgRating`（5 分制）归一到 0–100 进口碑分；`downloadCount` 与 `starsCount` 做交叉验证。

### 3. skillsafe.ai —— 中等（接口好，但 UA 有合规限制）

- **原因**：站点主体是 skill / app 目录页，安全扫描结果在每技能详情页，静态探活拿不到。
- **方案**：
  - `GET https://api.skillsafe.ai/v1/skills/search?q=<关键词>&sort=popular&limit=20`（`sort` 支持 popular/recent/verified/trending/hot/stars/newest/installs/relevance/updated/eval_score）；
  - `GET https://api.skillsafe.ai/v1/search?q=<关键词>` —— 一站搜 skills + apps + publishers，返回每个来源的命中总数；
  - `GET https://api.skillsafe.ai/v1/skills/{ns}/{name}/files` —— 读公开技能全文（含 `references/`、`scripts/`）。
- **限制（必须遵守）**：`api.skillsafe.ai/robots.txt` 对通用 UA 是 `User-agent: * / Disallow: /`，只放行 GPTBot、Claude-Web、anthropic-ai、PerplexityBot、Applebot-Extended。脚本要用被放行的 UA 身份请求并限速，否则属于未授权抓取。
- **落点**：信任三态 `verified` / `divergent` / `critical` 映射安全分；`/v1/health`、`/v1/stats` 可用于探活。

### 4. skillbay.sh —— 简单，接口已实测

- **原因**：登记时按静态页探活，没翻它的 `llms.txt` 和 `openapi.json`。
- **方案**：
  - `GET https://skillbay.sh/api/v1/skills?q=<关键词>` —— 参数 `q` / `category` / `free` / `limit`，`q` 过滤实测有效（`q=upwork` 返回 `[]`，`q=inference` 正常返回）；
  - `GET https://skillbay.sh/api/v1/skills/{slug}` —— 单条详情；
  - `GET https://skillbay.sh/api` —— **全量目录快照**（一个 JSON 文档，含全部已上架技能 + 免费技能的 SKILL.md），适合一次性建本地索引；
  - 另有 `GET https://skillbay.sh/openapi.json`（OpenAPI 3.1）可用来自动对齐字段。
- **落点**：每条都有人工审核 + before/after 证据，「是否有人在用、是否值这个价」这类口碑信号它最合适。

### 5. suedeai.directory —— 简单，静态 JSON 索引

- **原因**：登记时只看目录页，没翻它 `llms.txt` 里自述的 `/api/` 数据页。
- **方案**：
  - `GET https://suedeai.directory/search-index.json` —— 实测 3.6MB、4,094 条；
  - 字段：`name`、`repo`、`description`、`category`、`license`、`grade`（A/B/C）、`score`（0–99）、`install`（npx 命令）、`installs`、`snapshot`（数据日期，用它判新鲜度）、`updated`、`report`（每技能报告路径）、`flags`、`topics`；
  - 另有 `/installs.json`、`/weekly.json`、`/kinds.json`、`/state-of-agent-skills/data.json`、每技能 `report.json`。
- **方案要点**：整份索引落本地缓存（3.6MB，别每次检索都拉），按关键词本地过滤；`score` 当第三方质量分；「安全扫描状态」在它站上单列，别和 `score` 混为一谈。
- **落点**：与候选按 `repo` 对齐；`grade` + `score` 可作为「质量分」参与排序，但不越权替代安全分。

### 6. oathe.ai —— 简单，但只能当审计层

- **原因**：登记时直连报 `ERR_CONNECTION_CLOSED`，误判为只能走浏览器层；实际有公开 REST API。
- **方案**：`GET https://audit-engine.oathe.ai/api/skill/{owner}/{repo}/summary`，匿名可调。
  - 实测：`anthropics/skills` → `score 92 / verdict SAFE / recommendation INSTALL / critical 0 / high 0 / audited_at 2026-11-13`；
  - 实测：`obra/superpowers` → `score 77 / verdict CAUTION / recommendation INSTALL_WITH_CAUTION / high 2 / audited_at 2026-06-26`；
  - 另有 `GET /api/skill/{owner}/{repo}/latest`（完整报告）、`GET /api/badge/{owner}/{repo}`（Shields.io 徽章）。
- **定位**：**不支持关键词搜索**，只能按仓库 slug 查 → 放在「审计层」，对已有候选补安全分，不能当发现层。
- **注意**：免费额度按调用计（文档写 10 次/月免费档），批量跑要限速 + 缓存。

### 7. skillpi.com —— 难，只能写 HTML 解析器

- **原因**：**没有公开 JSON 接口**：`/llms.txt` 404、`/api/reviews` 404、`/api/skills` 404、`/data/reviews.json` 404；`/reviews/` 是服务端渲染的卡片列表，评价正文在分页里。
- **方案**：写专用 HTML 解析器 —— 抓 `/reviews/` 的全部分页 → 正则或轻量 DOM 解析拆出「技能名 / 星级 / 评论正文 / 日期」→ 星级归一到 0–100 后并入口碑分，正文进本地缓存供中文摘要。
- **风险**：站点改版就断。必须带「解析失败即跳过该源」的降级，绝不能让它拖垮整轮检索。1,180 条评价 / 990 个 skill / 均分 6.1 的量级，值得做但排在后面。

### 8. skill-signal.org —— 难，HTML + 只有 Top100

- **原因**：**没有 JSON**：`/api/skills` 404、`/llms.txt` 404、`/top-100.json`、`/data/top100.json`、`/reports/top-100-agent-skills.json` 全 404。
- **方案**：解析 `/reports/top-100-agent-skills`（实测 44KB、20 个链接）取 Top100 名单与每条「首个风险」→ 当第三方风险信号挂到候选上。
- **注意**：只有 Top100 快照，命中率取决于站方收录范围，适合当补充信号，不适合当主检索源。

### 9. tessl.ai —— 难，未找到公开接口

- **原因**：站点已跳转 `tessl.io/registry/discover?contentType=skills`（Next.js 应用）。`api.tessl.io` 确实存在并返回 JSON 404，但公开路径未暴露（`/v1/skills`、`/registry`、`/api/skills` 均 404）。
- **方案**：要么逆向 Next 的 RSC / 内嵌数据（脆弱、随时失效），要么等官方公布 API。
- **结论**：当前不值得投入适配器，最多在浏览器层当兜底浏览。

### 10. skillselion.com —— 中等，反爬站

- **原因**：Cloudflare 人机校验 —— curl 直接 403（返回 "Just a moment…" 页面），浏览器层能打开但状态不稳定。
- **方案**：走浏览器层（playwright 已在本脚本里）读榜单 DOM，取 83,987 工具 / 59,147 skills / 249M 安装这类总量数据。
- **注意**：反爬站要低频访问、当日缓存一次快照、失败即跳过，不要每次检索都跑。

### 11. ModelsAtlas —— 阻塞，暂时接不了

- **原因**：Cloudflare 校验 403（首页与 `/llms.txt` 都是）；浏览器层 `/search/?q=` 路由等 3/5/8 秒都不返回结果，搜索框交互不稳定。
- **方案**：**暂缓**。等站点开放公开 API，或挑战能稳定通过再写适配器。现在任何「已支持」的承诺都兑现不了。
- **底线**：不要在文档或页面上写它可用。

## 建议的接入顺序

| 顺序 | 源 | 为什么排这个位置 |
|---|---|---|
| 1 | skillbay.sh | 接口最标准（OpenAPI + q 过滤），人工审核信号质量高，改动量最小 |
| 2 | verified-skill.com | 认证 / 信任分直接对齐现有的安全分口径，替换价值高 |
| 3 | agentskills.cv | 接口简单，avgRating 补口碑分；同时要处理「空结果 vs 请求失败」 |
| 4 | suedeai.directory | 有静态 JSON，但 3.6MB 要先做缓存与新鲜度判定 |
| 5 | skillsafe.ai | 接口好，但要先解决 UA 合规与限速 |
| 6 | oathe.ai | 只补审计层，按 owner/repo 查，需要先有候选集 |
| 7 | skillpi.com | 要写 HTML 解析器，收益大但维护成本高 |
| 8 | skillselion.com | 反爬站，低频兜底即可 |
| — | skill-signal.org / tessl.ai / ModelsAtlas | 暂缓 |

## 接入时的通用要求

1. 写适配器 = 在 `scripts/skill-scan.mjs` 里加一个取数函数，并把它加进 `BUILTIN_SOURCES`；同时在 `UNCONNECTED_NOTES` 里把该源的 `reason` 改成「已接入」说明或直接删掉该条。
2. 新源的字段要**映射到现有口径**：安全分走 `scoring.md` 的统一风险位，口碑分走 0–100 归一；没有第三方安全分的仍标「待自检」，不参与排名。
3. 抓不到的数据要如实写「拿不到」（例：ClawHub 站内评论正文只有计数），不要用估算填补。
4. 每个新源都要接进新鲜度检查（`freshnessRows()`），否则会出现「页面写着最新、其实数据是旧快照」。
5. 接入后跑一次 `--render` 重渲染页面，确认清单区块的源数、链接与折叠说明都对得上。
