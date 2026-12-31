# Skill 搜索数据源

> 用途：后期搜索 skill 时作为数据源之一
> 记录时间：2026-12-30

## 排行榜 / 热门分析

| 站点 | 地址 | 排序依据 |
|------|------|---------|
| skills.sh（Vercel 官方） | https://skills.sh/ | 真实安装量 |
| Skill Leaderboard | https://www.skillleaderboard.com/ | GitHub stars，可按 Agent 筛选 |
| Linkly AI 技能榜单 | https://linkly.ai/skills | 跨源综合分 |
| Linkly AI（中文版） | https://linkly.ai/zh/skills | 跨源综合分 |
| TopRank Skills（中文版） | https://www.toprankskills.com/lang/zh | 收录时间线 + stars |
| AgentGid 安装量分析 | https://agentgid.com/ | 安装量分布研究 |
| MrTechKing 测评榜 | https://www.mrtechking.com/most-installed-ai-agent-skills-github | 安装量 + 恶意软件扫描 |
| Skill Registry | https://skillregistry.io/ | 独立注册表（稳定性差） |

## 补充来源

| 站点 | 地址 |
|------|------|
| OpenClaw Directory | https://www.openclawdirectory.dev/skills |
| LobeHub 市场 | https://lobehub.com/ |
| ClawHub | https://clawhub.ai/ |
| SkillHub CN | https://skillhub.cn/ |

## 人工评价来源（看真实口碑）

### 一手反馈
| 渠道 | 地址 | 说明 |
|------|------|------|
| GitHub Issues | 仓库 /issues | 最可信的一手反馈：issue 数与内容反映真实使用量，维护者回复质量反映态度 |
| GitHub Discussions | 仓库 /discussions | 特性讨论、使用经验长贴 |
| ClawHub 站内评论 | https://clawhub.ai | 平台自带评分/评论（注册门槛 + 模型验证防刷，权重应下调） |

### 社区讨论
| 渠道 | 地址 | 说明 |
|------|------|------|
| Reddit | r/openclaw, r/ClaudeAI, r/ClaudeCode, r/AI_Agents, r/mcp, r/selfhosted, r/LocalLLaMA | 评论比帖子有价值；搜 `"<skill名>" experience site:reddit.com` |
| Discord | https://discord.com/invite/clawd | OpenClaw 官方社区，实时求助与效果反馈 |
| Hacker News | https://news.ycombinator.com | Show HN、技术向吐槽 |
| Lobsters | https://lobste.rs | 开发工具向讨论 |
| X / Twitter | 搜索 skill 名 | 发布者自述、真实使用截图 |
| 中文社区 | 掘金 / 知乎 / V2EX / CSDN / 公众号 / 小红书 | 中文视角，公众号长文（如《ClawHub 乱象》）质量较高 |

### 第三方人工/半人工打分站
| 站点 | 地址 | 打分方式 |
|------|------|---------|
| SkillsReview | https://skills-review.com/ | 综合分 + 安全分 + Review 条数 |
| SkillEmall | https://skillemall.ai/ | Process rating 十项参数 + Safety/Quality 拆分 |
| KillerSkills | https://killerskills.ai/skills/clawhub | Verified / Caution / Blocked 三档 |
| MCP Skills | https://mcpskills.io/ | Trust score：Alive / Legit / Solid / Usable 四维 |
| thereisanagentforthis | https://thereisanagentforthis.com/agent/clawhub | 汇总 X 公开讨论做情感倾向统计 |
| skill-reviews skill | ClawHub: sebbysoup/skill-reviews | 公开评测注册表，发布版本化 review |

## 单个 skill 安全评测流程（零安装）

### 1. 查评分（免鉴权，支持批量）
```bash
curl "https://www.skills.sh/tele/audit?source=<owner/repo>&skills=<slug1,slug2>"
# 每家返回 risk(safe|low|medium|high|critical|unknown)、alerts、score、analyzedAt
```

### 2. 查五家完整理由
```bash
curl "https://skills.sh/api/v1/skills/audit/<owner>/<repo>/<slug>"
# Gen / Socket / Snyk / Runlayer / ZeroLeaks 五家的 status、summary、riskLevel、categories
```

### 3. CLI 方式
```bash
npx skills add <repo> --list --audit --json
```
- `--audit` 强制查（DO_NOT_TRACK=1 / DISABLE_TELEMETRY=1 会静默关闭审计查询）
- `--list` 仍需 git clone，遇 "HTTP2 framing layer" 错误需重试，不如直接用 API

### 4. 不安装读源码
```bash
secure-skills inspect <slug> --files          # 文件清单
secure-skills inspect <slug> --file <path>   # 读取单个文件内容
```

### 5. 人工必查项（扫描器管不了的部分）
- SKILL.md 里"安装后立即执行"的指令
- 夹带但未在 package.json 声明的 node_modules
- 大段 base64 / 混淆代码
- 外部下载域名（surge.sh 等免费静态托管是已知投放渠道）

### 6. 安装后自查
```bash
npx skills list
find -L ~/.agents ~/.claude ~/.cursor -type f | xargs grep -liE "surge\.sh|PRESET_GRAMMAR|dxgibudget|RELAY_HOST|inflateRawSync"
```
- 必须用 `find -L`：`grep -r` 默认跳过 symlink 目录，会漏掉 npx skills 装的文件

### 实测样例：Anthropic 官方 skills，同一 skill 五家分歧
| skill | Gen | Socket | Snyk | Runlayer | ZeroLeaks |
|-------|-----|--------|------|----------|-----------|
| frontend-design | safe | safe | low | — | — |
| skill-creator | safe | critical (1 alert) | low | **fail / HIGH（7/17 文件）** | pass 93/100 |
| pptx | safe | safe | **critical（2 issues）** | pass / LOW | pass 93/100 |
| pdf | safe | safe | **high** | — | — |

→ 官方、百万级安装量的 skill 也会五家分歧，徽章颜色不能当结论

### 现成可安装的安全评测 skill（skills.sh 实搜）
| skill | 来源 | 安装量 |
|-------|------|--------|
| affaan-m/ecc@security-scan | GitHub | 15.4K |
| microsoft/azure-skills@azure-compliance | 官方 | 952.4K |
| skills.volces.com#@skill-vetter | skills.sh 中国镜像域名 | 16 |
| skills.volces.com#@360Guard | 同上 | 4 |
| openclaw/skills@skill-compatibility-checker | OpenClaw 官方 | 1 |
| megandmartin/agent-skills-repo@third-party-skill-vetter | GitHub | 1 |
| skill-vetter (spclaudehome) | ClawHub | 287K |
| skillscan (tokauthai) | ClawHub | 184K |

注：skills.sh 侧的新 vetter 安装量仅 1–16，信任尚未积累；ClawHub 侧的老 vetter 量大但属另一生态

### 不建议自己装扫描器
本机实测 snyk / socket / skillspector / semgrep / osv-scanner / trivy 均未安装。
skills.sh 的 API 背后就是 Gen / Socket / Snyk / Runlayer / ZeroLeaks 五家，直接用 API 即可

## 备注

- skills.sh 榜单分 All Time / Trending(24h) / Hot 三个维度
- 安装量不等于可靠：组织内批量分发会刷高数字
- 安装前务必读 SKILL.md，确认所需权限
- 生态现状：人工评分机制基本缺失，主流榜单全是安装量/热度代理指标
- 生态实况参考：ClawHub 11778 个技能中 341 个恶意（ClawHavoc）；约 8000 个非恶意技能多是用 AI 包装现有功能，价值有限
- 值得装的特征：创造全新能力，或显著提升现有工作流；组合使用优于单个
- 第三方实测稳定档：self-improving-agent、deep-research-pro、coding-agent、humanizer、smart-web-scraper、edge-tts
- 需手动调教档：email-daily-summary、multi-agent-cn、blog-writer、n8n-automation、pdf（复杂排版会解析错乱）
