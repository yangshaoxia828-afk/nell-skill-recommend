# Skill 搜索数据源（站点全景）

来源：`references/skill-数据源.md`（你的原始手写笔记，内容一字未改）。这里是它的**整理版**：把「有哪些站、每一类干什么」补上当前的接入状态。原始版只做原始记录，状态以本文件与 `registry-snapshot.md` 为准。

**这份文件回答「有哪些源」**；**「为什么某个源还没接、怎么接」在 `unconnected-sources.md`**；**「已接入的源清单」在结果页的「数据源清单」区块**（由脚本的 `BUILTIN_SOURCES` 生成）。

## 一、排行榜 / 热门分析

| 站点 | 地址 | 排序依据 | 状态 |
|------|------|---------|------|
| skills.sh（Vercel 官方） | https://skills.sh/ | 真实安装量 | ✅ 已接入（搜索 API + 五家审计） |
| Skill Leaderboard | https://www.skillleaderboard.com/ | GitHub stars，可按 Agent 筛选 | ✅ 已接入（浏览器层） |
| Linkly AI 技能榜单 | https://linkly.ai/skills | 跨源综合分 | ✅ 已接入（CSV 快照） |
| Linkly AI（中文版） | https://linkly.ai/zh/skills | 跨源综合分 | ➖ 与英文版同源，不必单独接 |
| TopRank Skills（中文版） | https://www.toprankskills.com/lang/zh | 收录时间线 + stars | ✅ 已接入（浏览器层，取英文版路由） |
| AgentGid 安装量分析 | https://agentgid.com/ | 安装量分布研究 | 🟡 已发现未接（有 Markdown 搜索接口，见 unconnected-sources.md） |
| MrTechKing 测评榜 | https://www.mrtechking.com/most-installed-ai-agent-skills-github | 安装量 + 恶意软件扫描 | 🟡 已发现未接（只有 HTML） |
| Skill Registry | https://skillregistry.io/ | 独立注册表（稳定性差） | 🟡 已发现未接（本机连不上） |

## 二、补充来源

| 站点 | 地址 | 状态 |
|------|------|------|
| OpenClaw Directory | https://www.openclawdirectory.dev/skills | ⛔ 已退出（实测 404，站点是指南/博客不是 skill 目录，已 `--sources-drop` 移除） |
| LobeHub 市场 | https://lobehub.com/ | ✅ 已接入（浏览器层） |
| ClawHub | https://clawhub.ai/ | ✅ 已接入（搜索 API） |
| SkillHub CN | https://skillhub.cn/ | 🟡 已发现未接（中文站，CLI 需注册不装） |
| claudeskills.club 榜单 | https://claudeskills.club/leaderboard | ✅ 已接入（静态 HTML） |
| suedeai.directory | https://suedeai.directory/ | 🟡 已发现未接（有静态 JSON 索引） |

## 三、人工评价来源（看真实口碑）

### 3.1 一手反馈

| 渠道 | 地址 | 说明 |
|------|------|------|
| GitHub Issues | 仓库 /issues | 最可信的一手反馈：issue 数与内容反映真实使用量，维护者回复质量反映态度 |
| GitHub Discussions | 仓库 /discussions | 特性讨论、使用经验长贴 |
| ClawHub 站内评论 | https://clawhub.ai | 平台自带评分/评论（注册门槛 + 模型验证防刷，权重应下调）。**注意：公开 API 只给计数，评论正文拿不到** |

### 3.2 社区讨论（脚本不爬，需要时由模型用 web_search 查）

| 渠道 | 地址 | 说明 |
|------|------|------|
| Reddit | r/openclaw, r/ClaudeAI, r/ClaudeCode, r/AI_Agents, r/mcp, r/selfhosted, r/LocalLLaMA | 评论比帖子有价值；搜 `"<skill名>" experience site:reddit.com` |
| Discord | https://discord.com/invite/clawd | OpenClaw 官方社区，实时求助与效果反馈 |
| Hacker News | https://news.ycombinator.com | Show HN、技术向吐槽 |
| Lobsters | https://lobste.rs | 开发工具向讨论 |
| X / Twitter | 搜索 skill 名 | 发布者自述、真实使用截图 |
| 中文社区 | 掘金 / 知乎 / V2EX / CSDN / 公众号 / 小红书 | 中文视角，公众号长文（如《ClawHub 乱象》）质量较高 |

### 3.3 第三方人工/半人工打分站

| 站点 | 地址 | 打分方式 | 状态 |
|------|------|---------|------|
| SkillsReview | https://skills-review.com/ | 综合分 + 安全分 + Review 条数 | ✅ 已接入 |
| SkillEmall | https://skillemall.ai/ | Process rating 十项参数 + Safety/Quality 拆分 | 🟡 已发现未接（访问不稳） |
| KillerSkills | https://killerskills.ai/skills/clawhub | Verified / Caution / Blocked 三档 | ✅ 已接入（实测长期无响应） |
| MCP Skills | https://mcpskills.io/ | Trust score：Alive / Legit / Solid / Usable 四维 | 🟡 已发现未接（有静态 JSON + gate 接口） |
| thereisanagentforthis | https://thereisanagentforthis.com/agent/clawhub | 汇总 X 公开讨论做情感倾向统计 | 🟡 已发现未接（只有 HTML） |
| skill-reviews skill | ClawHub: sebbysoup/skill-reviews | 公开评测注册表，发布版本化 review | ⬜ 未登记（ClawHub 上的 skill，需单独查） |

## 四、生态观察与判断口径（写进结论时用）

- skills.sh 榜单分 All Time / Trending(24h) / Hot 三个维度；
- **安装量不等于可靠**：组织内批量分发会刷高数字；
- 安装前务必读 SKILL.md，确认所需权限；
- **生态现状：人工评分机制基本缺失**，主流榜单全是安装量/热度代理指标；
- 生态实况：ClawHub 11778 个技能中 341 个恶意（ClawHavoc）；约 8000 个非恶意技能多是用 AI 包装现有功能，价值有限；
- 值得装的特征：创造全新能力，或显著提升现有工作流；组合使用优于单个；
- 第三方实测稳定档：self-improving-agent、deep-research-pro、coding-agent、humanizer、smart-web-scraper、edge-tts；
- 需手动调教档：email-daily-summary、multi-agent-cn、blog-writer、n8n-automation、pdf（复杂排版会解析错乱）；
- **五家审计会分歧**：官方、百万级安装量的 skill 也会出现 Gen safe / Socket critical / Snyk low 的情况，徽章颜色不能当结论（样例见 `security-audit.md`）。

## 五、状态图例

| 标记 | 含义 |
|---|---|
| ✅ 已接入 | 脚本里有适配器函数，检索时真的在用 |
| 🟡 已发现未接 | 登记在 registry，页面「为什么还没接」里写了原因与方案 |
| ⬜ 未登记 | 还没进 registry，跑一次数据源发现就会登记 |
| ⛔ 已退出 | 实测不是 skill 源或长期不可达，已用 `--sources-drop` 移除 |
| ➖ 同源 | 与已接入的源是同一份数据，不必重复接 |
