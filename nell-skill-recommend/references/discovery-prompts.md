# 数据源发现 · 搜索提示词

「数据源发现」是**独立步骤**，不随每次检索跑，一周跑一次。

脚本自己不会联网搜索（没有可用的搜索 API），所以分工是：

```
① 我（模型）用下面的提示词调用 web_search  →  ② 把新站**追加**进 references/source-candidates.json
③ 跑 skill-scan.mjs --sources references/source-candidates.json --sources-doc references/registry-snapshot.md
   →  ④ 脚本探活、判定取数方式、登记进 registry，并刷新 registry-snapshot.md
```

> `references/source-candidates.json` 是**累积清单**（现在 19 个站，含每个站的端点与备注）。跑发现时**只追加新站**，不要重写整份——里面每个 endpoint 都是探活过的，重写等于把没探过的地址塞回脚本。

日常检索只读**已登记的数据源清单**，不跑发现步骤。

---

## 提示词（英文，直接贴进 web_search）

### 类别一：热门 skill 搜索源（按安装量/热度排行的榜单与目录）

| 编号 | 提示词 | 命中过什么 |
|---|---|---|
| P1.1 | `agent skills leaderboard ranking most installed skills marketplace` | claudeskills.club/leaderboard、skill-signal.org、skillselion.com、linkly.ai/skills、suedeai.directory/top |
| P1.2 | `skills.sh ClawHub SkillHub CN SkillsMP marketplace comparison installs` | 腾讯 SkillHub CN、SkillsMP、各站口径对比文 |
| P1.3 | `top 100 agent skills most installed weekly snapshot` | 各站「本周 Top100」快照类页面 |
| P1.4 | `site:*.club OR site:*.directory "skills leaderboard" "installs" "updated"` | 新的榜单域名（*.club / *.directory 常见） |

### 类别二：人工评价来源（真人写的评分/评论）

| 编号 | 提示词 | 命中过什么 |
|---|---|---|
| P2.1 | `agent skill user reviews ratings comments marketplace feedback site` | agentskills.cv（5 星+评论）、skillpi.com/reviews（1,180 条评价）、LobeHub 评分+评论、Sigrix、Skillbay |
| P2.2 | `which skill directory shows user reviews of agent skills` | iconikai 综述（点名哪个站有真人评价） |
| P2.3 | `skills.sh clawhub skill review discussion reddit hacker news` | 社区讨论（口碑弱信号） |
| P2.4 | `site:*.com/skills "reviews" "rating" agent skills` | 站点评分区页 |

### 类别三：第三方人工/半人工打分站（对 skill 本身出安全/质量结论）

| 编号 | 提示词 | 命中过什么 |
|---|---|---|
| P3.1 | `agent skill security review manual audit verified verdict trust score directory` | oathe.ai（verdict 四档+trust score）、ModelsAtlas（grade+findings）、skillsafe.ai、skillmd.com、verified-skill.com、SkillCritic、Tessl、Suede Skill Check |
| P3.2 | `agent skills quality score rubric verified certification tier` | 认证分级类目录 |
| P3.3 | `site:*.com "trust score" OR "grade" agent skill audit findings CWE` | 带分数与 CWE 的审计报告站 |
| P3.4 | `agent skills security census malicious skills report` | 全景普查报告 |

---

## 基线（已收录，命中就跳过）

| 类别 | 已收录 |
|---|---|
| 热门榜单 | skills.sh、ClawHub 搜索、KillerSkills、Linkly 跨源 CSV、LobeHub、TopRank、Skill Leaderboard、claudeskills.club、suedeai.directory、skill-signal.org、skillselion.com、AgentGid、MrTechKing、Skill Registry、SkillHub CN |
| 人工评价 | GitHub ★/fork、ClawHub 站内评论计数、SkillsReview、skillmd.com、agentskills.cv、skillpi.com、skillbay.sh、thereisanagentforthis |
| 第三方打分 | skills.sh 五家审计（Gen/Socket/Snyk/Runlayer/ZeroLeaks）、KillerSkills Verified、skillmd.com AI 审计、oathe.ai、ModelsAtlas、skillsafe.ai、verified-skill.com、tessl.ai、SkillEmall、MCP Skills |

完整清单见 `references/source-candidates.json`（候选，带端点与探活备注）与 `references/registry-snapshot.md`（当前登记状态）。

**已排除（实测不是 skill 源，别再捡回来）**：OpenClaw Directory（`/skills` 404，站点是指南/博客）。已被 `--sources-drop` 移除。

## 候选文件格式（`references/source-candidates.json`）

```json
{
  "foundAt": "2026-12-31",
  "candidates": [
    {
      "name": "skillmd.com",
      "url": "https://skillmd.com",
      "category": "热门榜单 / 人工评价 / 第三方打分",
      "note": "唯一带 JSON API 的站，一个站覆盖三类",
      "endpoints": [
        { "url": "https://skillmd.com/api/search?q=upwork", "method": "GET", "kind": "api" }
      ]
    }
  ]
}
```

- `category` 用上面三类之一，可用 `/` 表示多类；
- `endpoints` 里写清真实取数地址，脚本会逐个探活（状态码、是否 JSON、能否按关键词命中）；
- 没探活的站记 `kind: "unknown"`，脚本会标「需人工确认」。

## 脚本用法

```bash
# 登记 + 探活（写进 ~/.cache/skill-scan/sources.json，并刷新包内的 registry-snapshot.md）
node scripts/skill-scan.mjs --sources references/source-candidates.json --sources-doc references/registry-snapshot.md

# 只看登记状态与上次发现时间（判断该不该这周再跑一次）
node scripts/skill-scan.mjs --sources-check
```

登记结果会出现在结果页的「数据源清单」区块：已接入的源、上次发现时间、距今多少天（超过 7 天会提示该跑发现了）、本次新登记/待接的站。

**每轮发现同时维护「退出」**：探活历史会累积，连续 2 轮失败标「疑似失效」、3 轮标「建议移除」、时好时坏标「不稳定」；用 `--sources-prune` 看建议、用 `--sources-drop "<源名>"` 移除（同时删候选清单，不会复活）。脚本不会自动删任何源。

**跑完 `--sources` 后，「未接入原因 / 简单接入方案 / 难度」是自动派生的**（脚本会探测常见公开入口并顺着 llms.txt 挖接口，见 `script-usage.md` 的「自动探测与自动判定」）。所以每轮发现后不用再手工维护结论——只有当自动判定和实际情况不符（比如接口在另一个子域、需要登录、有反爬）时，才在脚本的 `UNCONNECTED_NOTES` 里补一条人工核实过的说明。
