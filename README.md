# Nell skill 推荐（nell-skill-recommend）

一个把「我想找 XXX 相关的 skill」变成 **TOP10 推荐 + 全量结果入口** 的技能包：需求分析（必要时补问）→ 关键词组合 → 跑 `skill-scan.mjs` → 综合安全分与口碑分给出 TOP10。

装到技能目录后，你只需要把需求说给 MCode，剩下的它自己完成——你不需要碰脚本。

## 快速上手

```bash
# 1. 装到技能目录（全局，所有项目可用）
cp -R nell-skill-recommend ~/.minimax/skills/
```

然后在 MCode 里说一句话：

```
帮我找 upwork 接单相关的 skill
```

它会补问（最多 3 个问题）、自动生成关键词组合、搜索打分，最后给你 **TOP10 推荐 + 全量结果入口**。完整流程见下面。

## 怎么用这个 skill

### 1. 把需求说出来

| 你说 | 它会做什么 |
|---|---|
| 帮我找 upwork 接单相关的 skill | 补问角色/阶段 → 生成关键词组合 → 搜索打分 → 给 TOP10 |
| 有什么技能能做简历优化 | 同上，按「简历」领域召回 |
| 这些 skill 哪个值得装 | 只做分档 + 安全评分，输出排序和逐条理由 |
| 帮我评估这些技能安不安全 | 只看安全维度排序，标出高危项 |
| 按安全分排个 TOP10 | 只按安全分排 |
| 重新跑一次 skill 推荐 | 带缓存重跑，并对比上次的变化 |

一句话里带上这些信息，召回更准：

- **平台 / 领域**：upwork、Fiverr、GitHub、简历、写作……
- **你的角色**：自由职业者找单，还是客户招人（两者的关键词完全不同，不问清会跑偏）
- **任务阶段**：接单 → 筛选 → 提案 → 沟通 → 交付 → 收款
- **硬约束**：只要 Verified、必须中文、必须有 GitHub 仓库
- **要几条**：默认 TOP10

### 2. 它会先问你最多 3 个问题

只在「答案会改变关键词或筛选标准」时才问，一次最多 3 题，每题给 2–4 个选项并标一个推荐项。一轮大概长这样：

> **你**：帮我找 upwork 接单相关的 skill
>
> **它**：想确认三件事，选完我就开始搜：
> 1. 你的角色是？① 自由职业者找单（推荐）② 客户招人 ③ 机构批量采购
> 2. 卡在哪一步？① 提案撰写（推荐）② 客户沟通 ③ 报价议价 ④ 交付与收款
> 3. 有硬约束吗？① 无（推荐）② 只要 Verified ③ 必须中文 ④ 必须有 GitHub 仓库

不答也能继续——它会按默认假设往下跑，并在结果开头一行写明假设：

```markdown
- 需求：找 upwork 接单相关的 skill
- 平台 / 领域：Upwork
- 角色：自由职业者 ｜ 任务阶段：提案撰写
- 硬约束：无
- 输出偏好：中文 / TOP10 / 落盘
- 假设（未问答默认）：按自由职业者找单 + 提案阶段处理
```

### 3. 它给你什么

固定五段结构：

1. **需求卡**（含你未回答时的假设）
2. **关键词组合表**（# / 关键词 / 类型 / 目的 / 预期命中）
3. **TOP10 表**（# / 技能 / 功能（中文）/ 综合 / 安全 / 口碑 / GitHub 地址）
4. **TOP10 明细**——每条给综合分、中文功能、安全理由、口碑信号、来源链接与 GitHub 地址：

```markdown
**1. upwork-profile-optimizer** — 综合 82（安全 97 · 口碑 60）
- 功能：审计并改进 Upwork 自由职业者档案（标题、简介、作品集、技能、数据），给出评分与修改建议。
- 安全：Snyk：LOW · Risk: LOW · No issues；Gen / Socket：SAFE（无风险项）
- 口碑：GitHub 158★ / 16 fork / 1 open issue（2026-12-15 最后 push）
- 来源：补强 · https://skills.sh/abullaisi/upwork-skills/upwork-profile-optimizer
- GitHub：https://github.com/abullaisi/upwork-skills
```

5. **其它结果查看入口**——全量原始表格、结构化 JSON、推荐分档、安全评测逐条理由分别在哪个文件

被剔除的条目、待补安全分的清单不会混在 TOP10 里，而是放在入口文件里等你翻。

### 4. 它不做的事

- 不会替你安装任何 skill（安装命令它会给，装不装你决定）
- 不会下载源码做自评（没有第三方安全分的标「需自检」，不进排名）
- 不会绕过 GitHub API 限流
- 不会为了跑这个流程安装任何软件

## 目录结构

```
skill-recommend/                       ← 本仓库（GitHub 仓库根）
├── README.md                          本文件（人类文档，不进 skill 包）
├── .gitignore
├── LICENSE                            MIT 许可证
├── nell-skill-recommend.skill         可分发 zip 包
└── nell-skill-recommend/              ← skill 包本体（官方 lint 针对这一层）
    ├── SKILL.md                       技能主文件（frontmatter + 四步流程）
    ├── .gitignore
    ├── references/
    │   ├── flow.md                    完整四步流程与产出物清单
    │   ├── scoring.md                 打分口径、硬规则、解读注意事项
    │   └── script-usage.md            命令、选项、产出文件、缓存与限流
    ├── scripts/
    │   ├── skill-scan.mjs             多源搜索 + 分档 + 五家审计 + 口碑 + TOP10 + HTML
    │   └── run.sh                     定位并执行脚本的包装
    └── evals/
        └── evals.json                 3 个触发用例（未跑过）
```

## 安装

把 `nell-skill-recommend/` 整个目录复制到技能目录即可（只复制这一层，不要带仓库根的 README）：

```bash
# 项目级（仅当前项目可用）
cp -R nell-skill-recommend <项目>/.minimax/skills/

# 全局（所有项目可用）
cp -R nell-skill-recommend ~/.minimax/skills/
```

也可以直接下载仓库根目录的 `nell-skill-recommend.skill` 分发包，解压后把里面的 `nell-skill-recommend/` 放进技能目录。

## 依赖

- Node 18+（脚本用内置 `fetch`）
- 全局安装的 playwright（脚本通过 `createRequire` 引用，默认路径 `/opt/homebrew/lib/node_modules/`，可用环境变量 `SKILL_SCAN_NODE_MODULES` 覆盖；Windows 路径见 SKILL.md 的「Windows (win32) 说明」）
- 可选：`GITHUB_TOKEN`（把 GitHub API 配额从 60 次/小时提到 5000 次/小时）

不需要 `npm install`，也不要为了跑这个流程安装任何软件。

## 评分口径

安全分 = 100 起，按五家审计（Gen / Socket / Snyk / Runlayer / ZeroLeaks）最差等级扣分（critical −45 / high −30 / medium −12 / low −3）；口碑分 = GitHub 星标 + fork + ClawHub 星标与评论 + SkillsReview 评价数；综合分 = 安全分 × 0.6 + 口碑分 × 0.4。详见 `nell-skill-recommend/references/scoring.md`。

## 已知限制

- ClawHub 站内评论正文拿不到（公开 API 只有计数），口碑主要靠 GitHub 与 SkillsReview；
- 没有第三方安全分的技能标「需自检」，不参与排名，也不下载源码补分；
- 首次运行会建缓存（`~/.cache/skill-scan/`），之后更快；GitHub 未认证 60 次/小时，缓存可缓解。

## 进阶：直接跑脚本

想绕开对话直接跑，或者在别的项目里复用这个脚本：

```bash
bash scripts/run.sh <关键词...> [选项]
# 等价于
node scripts/skill-scan.mjs <关键词...> [选项]
```

常用示例：

```bash
# 完整跑一遍并落盘
bash scripts/run.sh upwork "upwork proposal" freelance --audit \
  --md scan-upwork.md --json scan-upwork.json --html upwork-综合推荐.html

# 只想快速看推荐清单（跳过浏览器层，快约 15 秒）
bash scripts/run.sh upwork --audit --no-browser --curate --md scan-upwork.md
```

不写关键词时默认搜 `upwork`。选项：

| 选项 | 作用 |
|---|---|
| `--audit` | **必加**。跑 skills.sh 五家安全审计 + 口碑评分 + TOP10；不加就没有分档和分数 |
| `--curate` | 只打印推荐分档，不打印各源原始表 |
| `--no-browser` | 跳过 3 个 SPA 站点（快约 15 秒，代价是没有 LobeHub / TopRank / Leaderboard 数据） |
| `--linkly-refresh` | 强制重拉 Linkly 全部 CSV（默认优先读本地缓存，不吃 GitHub 限流额度） |
| `--md <file>` | 写入 Markdown 全量结果 |
| `--json <file>` | 写入结构化 JSON |
| `--html <file>` | 写入可视化网页（需同时加 `--audit`，否则只提示） |

产出文件：

| 文件 | 内容 |
|---|---|
| `scan-<kw>.md` | 全量：各源表格 + 推荐分档 + 安全评测 + 综合推荐 |
| `scan-<kw>.json` | 同上结构化：`sources / browser / curated / audit / reputation` |
| `<kw>-综合推荐.html` | 可视化网页（TOP10 卡片 + 排名表 + 待补清单 + 评分口径） |

跑不动的时候：

| 现象 | 原因与做法 |
|---|---|
| 报找不到 playwright | 脚本需要全局 playwright；把全局 node_modules 路径写进 `SKILL_SCAN_NODE_MODULES` 环境变量（Windows 见 SKILL.md 的「Windows (win32) 说明」） |
| GitHub API 限流 | 脚本优先读缓存；可加 `--no-browser` 或设置 `GITHUB_TOKEN`（提到 5000 次/小时），不要绕过限流 |
| 命令超过 60 秒 | 正常，会自动转后台，等完成通知即可，不要重复启动 |
| 第一次特别慢 | 首次要建缓存（`~/.cache/skill-scan/`），之后会快很多 |

## 命名说明

技能包目录名与 frontmatter `name` 都用 `nell-skill-recommend`（小写 kebab-case）。`Nell` 这个品牌不体现在技能标识符里，而是写在 `description`、正文标题和本文件中。

原因：官方校验器 `skill-creator/scripts/lint-skill.js` 有三条硬规则，目录名和 `name` 必须同时满足：

1. `name` 必须匹配 `^[a-z][a-z0-9-]*$`（小写 kebab-case，以字母开头）；
2. `name` 必须**等于所在目录名**；
3. skill 目录内**不允许出现 `README.md`**（skill 面向 LLM，人类文档放仓库根）。

所以本仓库采用两层结构：`README.md` 在仓库根，skill 包在 `nell-skill-recommend/` 子目录。`Nell-` 大写前缀在本机运行时也能正常加载（技能列表里带大写名照样能用），但过不了官方 lint 与官方打包器，也不符合要求小写命名的市场，故统一改为小写。

校验命令：

```bash
node ~/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js nell-skill-recommend
```

## 许可

MIT，见 [`LICENSE`](LICENSE)。
