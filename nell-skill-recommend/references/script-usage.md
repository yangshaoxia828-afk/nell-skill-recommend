# 脚本用法与产出

## 命令

```bash
bash scripts/run.sh <关键词...> [选项]
# 等价于
node scripts/skill-scan.mjs <关键词...> [选项]
```

`run.sh` 只做一件事：按 `SKILL_SCAN` 环境变量 → 包内 `scripts/skill-scan.mjs` 的顺序找到脚本并执行。

## 选项

| 选项 | 作用 |
|---|---|
| `--audit` | 在分档之后跑 skills.sh 五家审计 + 人工口碑 + 综合推荐 TOP10（**推荐流程必加**） |
| `--curate` | 只输出「最终推荐清单」及后续分档 / 评测，不打印各源原始表 |
| `--no-browser` | 跳过浏览器层 3 个 SPA 站点（快约 15 秒，但没有 LobeHub / TopRank / Skill Leaderboard 数据） |
| `--linkly-refresh` | 强制重拉 Linkly 全部 CSV（默认优先读本地缓存，不吃 GitHub 限流额度） |
| `--json <file>` | 写入结构化 JSON |
| `--md <file>` | 写入 Markdown |
| `--html <file>` | 写入可视化网页（需同时加 `--audit`，否则只提示） |

## 产出文件（按关键词命名，例 `upwork`）

| 文件 | 内容 | 生成方式 |
|---|---|---|
| `scan-<kw>.md` | 全量：各源表格 + 推荐分档 + 安全评测 + 综合推荐 | `--md` |
| `scan-<kw>.json` | 同上结构化：`sources / browser / curated / audit / reputation` | `--json` |
| `<kw>-综合推荐.html` | 可视化网页（TOP10 卡片 + 排名表 + 待补清单 + 评分口径） | `--html` |
| `<kw>-curated.md` | 只含推荐分档 + 安全评测 + 综合推荐 | `--curate --md` |

`reputation` 字段里每条含：`securityScore / grade / reasons / providers`（五家各自的判定）、`reputationScore`、`combined`、`desc`（原文）与 `descZh`（中文译文）。

## 耗时

- API 层（skills.sh + ClawHub + KillerSkills + Linkly）约 10–15 秒；
- 浏览器层 3 个站点约 2.5 分钟；
- `--audit` 的审计与口碑抓取再约 30–60 秒（首次会慢，之后命中缓存）；
- 命令超过 60 秒会自动转后台，等完成通知即可，不要重复启动。

## 缓存与限流

| 缓存 | 位置 | 时效 |
|---|---|---|
| Linkly CSV | `~/.cache/skill-scan/linkly-*.csv` | 不限时（命中就不联网） |
| GitHub 仓库信息 / 目录树 / SKILL.md 描述 | `~/.cache/skill-scan/gh-*.json`、`tree-*`、`desc-*` | 12–24 小时 |
| ClawHub 站内统计、SkillsReview | `~/.cache/skill-scan/ch-*`、`sr-*` | 12 小时 |
| 中文翻译词典 | `~/.cache/skill-scan/zh-dict.json` | 长期（可手动补充） |

GitHub API 未认证只有 60 次/小时；脚本优先读缓存，限流时不要绕过，改用 `--no-browser` 或等重置（也可设置 `GITHUB_TOKEN` 提到 5000 次/小时）。

## 环境变量

| 变量 | 作用 |
|---|---|
| `SKILL_SCAN` | 指向另一个 `skill-scan.mjs`（例如项目里的最新版） |
| `SKILL_SCAN_NODE_MODULES` | playwright 所在的全局 node_modules 路径（默认 `/opt/homebrew/lib/node_modules/`） |
| `GITHUB_TOKEN` | 提升 GitHub API 配额 |
