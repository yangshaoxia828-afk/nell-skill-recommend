# 数据源清单

上次发现：2026-12-31　（节奏：每 7 天一次）

## 已接入的源（脚本内置适配器）

| 源 | 类别 | 取数方式 |
|----|------|----------|
| skills.sh 搜索 API | 热门榜单 | api |
| ClawHub 搜索 API | 热门榜单 | api |
| KillerSkills | 热门榜单 / 第三方打分 | browser |
| Linkly 跨源 CSV | 热门榜单 | snapshot |
| skillmd.com | 热门榜单 / 人工评价 / 第三方打分 | api |
| claudeskills.club 榜单 | 热门榜单 | html |
| LobeHub | 热门榜单 / 人工评价 | browser |
| TopRank Skills | 热门榜单 | browser |
| Skill Leaderboard | 热门榜单 | browser |
| GitHub API | 人工评价 | api |
| SkillsReview | 人工评价 | api |
| skills.sh 五家审计 | 第三方打分 | api |

## 本次登记的候选

| 源 | 类别 | 状态 | 端点 | 说明 | 未接入原因 | 简单接入方案 | 难度 |
|----|------|------|------|------|------------|------------|------|
| oathe.ai | 第三方打分 | 已发现未接 | https://oathe.ai/skills<br>静态页可达（本身不支持关键词过滤） | verdict 四档（SAFE/CAUTION/DANGEROUS/MALICIOUS）+ trust score + 安装建议；有 /report/<owner>/<repo> 审计报告页。实测：curl 直连被拒（403/断连），浏览器层偶尔能打开但搜索框交互不稳定，暂未接入 | 登记时直连 ERR_CONNECTION_CLOSED，误判为只能走浏览器层；实际有 REST API。 | 有 JSON API，但不支持关键词搜索、只按仓库 slug 查：GET https://audit-engine.oathe.ai/api/skill/{owner}/{repo}/summary，匿名可调。实测 anthropics/skills → score 92 / SAFE / 0 critical；obra/superpowers → 77 / CAUTION / 2 high。定位应放在「审计层」：对已有候选按 owner/repo 补安全分，而不是当发现层。注意免费额度按调用计，批量跑要限速。 | 简单（但属审计层） |
| ModelsAtlas | 第三方打分 | 已发现未接 | https://modelsatlas.com/search/?q=upwork<br>HTTP 403 | 18,389 个已审计 skill；grade A/B + trust score + findings（含 CWE）+ 审计 commit 哈希，仓库变化会重审。实测：curl 直连 403，浏览器层 /search/?q= 路由不返回结果，暂未接入 | Cloudflare 校验 403（首页与 /llms.txt 都是）；浏览器层 /search/?q= 路由等 3/5/8 秒都不回结果，搜索框交互不稳定，两条路都拿不到稳定数据。 | 暂缓。等站点开放公开 API 或挑战能稳定通过再写适配器；现在任何接入承诺都兑现不了，别写「已支持」。 | 阻塞 |
| skillpi.com | 人工评价 | 已发现未接 | https://skillpi.com/reviews<br>静态页可达（本身不支持关键词过滤） | 1,180 条真人评价 / 990 个 skill / 均分 6.1，评价正文可读。实测：页面 200 可达，但无公开 JSON 接口，只能抓 HTML | 没有公开 JSON 接口：llms.txt 404、/api/reviews 与 /api/skills 全 404；/reviews/ 是服务端渲染的卡片列表，评价正文在分页里，每页 DOM 都不一样。 | 只能写专用 HTML 解析器：抓 /reviews/ 全部分页 → 正则/cheerio 拆出技能名、星级、评论正文、日期 → 评分归一到 0–100 后并入口碑分，正文进本地缓存供中文摘要。风险：站点改版就断，必须带「解析失败即跳过该源」的降级，不能让它拖垮整轮检索。 | 难 |
| agentskills.cv | 人工评价 | 已发现未接 | https://agentskills.cv/docs/agent-skills<br>静态页可达（本身不支持关键词过滤） | 社区 5 星评分 + 文字评论（部分评论者是 agent）。实测：页面 200 可达 | 登记时只探了 /docs/agent-skills 文档页，评分字段在技能列表页，没找到接口。 | 已有 JSON API：GET https://agentskills.cv/api/skills?q=<关键词>（返回 data/total/limit/offset）。字段 avgRating/ratingCount/starsCount/forksCount/downloadCount/githubUrl/author/category/lastCommitAt。avgRating 直接进口碑分。注意：它目录里确实没有 upwork 类技能（q=upwork 返回 0 条），空结果是目录没有、不是接口坏了。 | 简单 |
| skillsafe.ai | 第三方打分 | 已发现未接 | https://skillsafe.ai/<br>静态页可达（本身不支持关键词过滤） | 逐条扫描报告（PI/EX/TT/RA/YR 规则编号 + 严重度）。实测：页面 200 可达 | 登记时按静态页探活；站点主体是 skill/app 目录页，评分分散在各技能详情页。 | 已有 JSON API：GET https://api.skillsafe.ai/v1/skills/search?q=<关键词>&sort=popular&limit=20（另有 /v1/search?q= 一站搜 skills+apps+publishers、/v1/skills/{ns}/{name}/files 读全文、/v1/skill/… 详情）。信任三态 verified/divergent/critical 可映射安全分。限制：api 域 robots.txt 对通用 UA 是 Disallow:/，仅 GPTBot/Claude-Web/anthropic-ai/PerplexityBot/Applebot-Extended 被放行，脚本要用被放行的 UA 并限速，否则不合规。 | 中等 |
| skill-signal.org | 热门榜单 / 第三方打分 | 已发现未接 | https://skill-signal.org/reports/top-100-agent-skills<br>请求失败：This operation was aborted | Top100 快照 + 每条 profile 含「首个风险」。实测：页面 200 可达 | 没有 JSON 接口：/api/skills 404、/llms.txt 404、/top-100.json 等候选路径全 404；只有一份 44KB 的 Top100 报告 HTML（20 个链接）。 | 只能解析 /reports/top-100-agent-skills 的 HTML，取 Top100 名单 + 每条「首个风险」→ 作为第三方风险信号挂到候选上。注意它只有 Top100 快照，命中率取决于站方收录范围，适合当补充信号、不适合当主检索源。 | 难 |
| suedeai.directory | 热门榜单 / 第三方打分 | 已发现未接 | https://suedeai.directory/top<br>静态页可达（本身不支持关键词过滤） | Top100 安装量 + 「Suede Skill Check」A/B/C 评级。实测：页面 200 可达 | 登记时按静态页探活，只看到目录页，没翻它自述的 /api/ 数据页。 | 有静态 JSON 索引：GET https://suedeai.directory/search-index.json（实测 3.6MB / 4,094 条）。字段 name/repo/description/category/license/grade(A–C)/score(0–99)/install/installs/snapshot(数据日期)/updated；另有 /installs.json、/weekly.json、/kinds.json 与每技能 report.json。方案：整份索引落本地缓存（按 snapshot 判新鲜度），按关键词过滤，score 直接当第三方质量分、安全扫描状态单列。 | 简单 |
| skillselion.com | 热门榜单 | 已发现未接 | https://skillselion.com/state-of-ai-agent-skills-2026<br>HTTP 403 | 83,987 工具 / 59,147 skills / 249M 安装 + 安全普查。实测：curl 403，浏览器层可访问 | Cloudflare 人机校验：curl 直接 403（"Just a moment…"），浏览器层能打开页面但状态不稳定。 | 走浏览器层（playwright 已在本脚本里）读榜单 DOM，解析 83,987 工具 / 59,147 skills / 249M 安装这类总量数据。属于反爬站：低频访问、当日缓存一次快照、失败即跳过，不要每次检索都跑。 | 中等 |
| verified-skill.com | 第三方打分 | 已发现未接 | https://verified-skill.com/<br>静态页可达（本身不支持关键词过滤） | 三级认证 + quality score。实测：页面 200 可达 | 登记时按静态页探活，只拿到首页，评分字段在前端渲染里没暴露；当时未翻它的 JSON 接口。 | 已有 JSON API：GET https://verified-skill.com/api/v1/skills?search=<关键词>&limit=100（search 真过滤，q 不过滤；每页 20，limit 上限 100）。返回 certTier(VERIFIED)/certScore/trustScore/trustTier/vskillInstalls/githubStars/trendingScore7d/30d/isTainted/evalScore/evalVerdict/provenanceVerified。写约 60 行适配器：certTier 判安全分、trustScore 进口碑分、isTainted=true 直接剔除。 | 简单 |
| tessl.ai | 第三方打分 | 已发现未接 | https://tessl.ai/<br>静态页可达（本身不支持关键词过滤） | quality score / impact score / risk level。实测：页面 200 可达 | 站点已跳转 tessl.io/registry/discover（Next.js 应用）。api.tessl.io 存在且返回 JSON 404，但公开路径未暴露（/v1/skills、/registry 等全 404）。 | 要么逆向 Next 的 RSC/内嵌数据（脆弱且随时失效），要么等官方公布 API。当前只能当浏览器层兜底浏览，不建议投入适配器。 | 难 |
| skillbay.sh | 人工评价 | 已发现未接 | https://skillbay.sh/<br>静态页可达（本身不支持关键词过滤） | 人工策展（每条由本人审过），上架量小。实测：页面 200 可达 | 登记时按静态页探活，没翻它的 llms.txt 与 openapi.json。 | 有完整 JSON API + OpenAPI 3.1：GET https://skillbay.sh/api/v1/skills?q=<关键词>（参数 q/category/free/limit，q 过滤实测有效）、/api/v1/skills/{slug} 详情，另有全量目录快照 GET https://skillbay.sh/api（一个 JSON 文档含全部已上架技能）。每条都有人工审核 + before/after 证据，适合进口碑分。 | 简单 |
| AgentGid | 热门榜单 | 已发现未接 | https://agentgid.com/<br>静态页可达（本身不支持关键词过滤） | 安装量分布研究。实测待探活 | 来自手写清单 skill-数据源.md，登记时只探了首页。 | 有免 JS 的 Markdown 搜索接口（实测）：GET https://agentgid.com/app/api/search.md?q=<关键词> → 直接返回 Markdown 结果（无分页、无鉴权）；每张卡片还有 <路径>/agent.md 的静态 Markdown。另有 MCP 服务（find_skills(query)）。注意它是 agent/MCP/API/模型混合目录，接入时只取 skill 卡片，别把模型价格混进 skill 榜。 | 简单 |
| MrTechKing | 热门榜单 / 第三方打分 | 已发现未接 | https://www.mrtechking.com/most-installed-ai-agent-skills-github<br>静态页可达（本身不支持关键词过滤） | 安装量榜 + 恶意软件扫描。实测待探活 | llms.txt 里全是博客与工具测评文章，没有 skill 搜索接口；安装量榜页是服务端渲染 HTML。 | 只能解析 https://www.mrtechking.com/most-installed-ai-agent-skills-github 的 HTML（榜单 + 恶意软件扫描标注），每站一个解析器。价值一般：它跟 skills.sh / Linkly 的安装量口径高度重叠，建议放最后。 | 难 |
| Skill Registry | 热门榜单 | 已发现未接 | https://skillregistry.io/<br>请求失败：fetch failed | 独立注册表（稳定性差）。实测待探活 | 本机两次请求都直接连接失败（http=000），站点自身也标注「稳定性差」。 | 先确认域名是否还活着（DNS/证书）再谈接入；如果只是偶发不可达，可等网络恢复后再探一次。在探活通过前不要写任何接入计划。 | 阻塞 |
| OpenClaw Directory | 热门榜单 | 已发现未接 | https://www.openclawdirectory.dev/skills<br>HTTP 404 | OpenClaw 目录。实测待探活 | 原以为有 /skills 列表页，实测 404；站点实际是 OpenClaw 的指南 / 博客站（/guides、/blog、/advertise），没有 skill 目录。 | 与 skill 搜索无关，建议从数据源清单里移除或标「非 skill 源」；如果以后它真出 skill 列表再登记。 | 难 |
| SkillHub CN | 热门榜单 | 已发现未接 | https://skillhub.cn/<br>静态页可达（本身不支持关键词过滤） | 中文 skill 站；CLI 需注册，技能不安装它，只用网页/API | 中文站（9.8 万 skill，宣称 100% 安全准入 + 腾讯云科恩实验室扫描）；CLI 需注册，按规则不装，只能走网页/API，但登记时还没确认有没有公开 JSON 接口。 | 先翻 https://skillhub.cn/llms.txt（实测 200）确认是否有公开搜索接口或静态数据集；若有，做一个 API 适配器并把「科恩实验室扫描结论」映射成安全分位。若没有公开接口，只能走浏览器层，且要评估合规与稳定性再决定。 | 中等 |
| SkillEmall | 第三方打分 | 已发现未接 | https://skillemall.ai/<br>请求失败：This operation was aborted | Process rating 十项参数 + Safety/Quality 拆分。实测待探活 | 本机访问不稳定：探活时 fetch aborted，复测有一次 200（287KB）随后又 000 超时。 | 先确认可达性与是否有公开 API 再谈接入。它主打 Process rating 十项参数 + Safety/Quality 拆分，如果接口能稳定拿到，分项评分对「值不值得用」很有价值；现在只能等它稳定。 | 阻塞 |
| MCP Skills | 第三方打分 | 已发现未接 | https://mcpskills.io/<br>静态页可达（本身不支持关键词过滤） | Trust score：Alive / Legit / Solid / Usable 四维。实测待探活 | 来自手写清单 skill-数据源.md，登记时按静态页探活，没翻它的 llms.txt 与公开数据集。 | 有静态 JSON 数据集 + 单仓门禁接口（实测 2026-12-31）：GET https://mcpskills.io/data/latest.json → 3,484 行，字段 key/repo/package/composite/tier/mode/license/stars/forks/description；GET https://mcpskills.io/api/gate/<owner>/<repo> → {proceed, reason, tier, composite}（实测 anthropics/skills → proceed:false / reason「Blocked: no license」/ composite 6.4）。免费档 10 次扫描/天。注意口径差异：它把「无许可证」直接判 Blocked，与 skills.sh 五家不一致 —— 按现有规则取最差，不要平均。 | 简单 |
| thereisanagentforthis | 第三方打分 | 已发现未接 | https://thereisanagentforthis.com/agent/clawhub<br>静态页可达（本身不支持关键词过滤） | 汇总 X 公开讨论做情感倾向统计。实测待探活 | 站点主体是 agent / API 目录，不是 skill 打分站；/agent/clawhub 是把 X 上的公开讨论做情感倾向汇总的页面。 | 只能解析该聚合页的 HTML，取它对 skill 的情感倾向（正/负/中性计数）当弱口碑信号，不参与安全分。价值有限，且它对「未被讨论过的 skill」没有覆盖。 | 难 |

新站（此前未登记）**0** 个：无