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

它会补问（最多 3 个问题）、自动生成关键词组合、搜索打分，最后给你 **TOP10 推荐 + 全量结果入口 + 可视化结果页**。完整流程见下面。

## 怎么用这个 skill

### 1. 把需求说出来

| 你说 | 它会做什么 |
|---|---|
| 帮我找 upwork 接单相关的 skill | 补问角色/阶段 → 生成关键词组合 → 搜索打分 → 给 TOP10 + 结果页 |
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

它还会顺手打开一个**可视化结果页**：左侧固定导航、关键词切换器、数据源清单与新鲜度、以及本次运行的耗时与缓存消耗。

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
    ├── SKILL.md                       技能主文件（frontmatter + 五步流程）
    ├── .gitignore
    ├── examples/
    │   └── keywords.example.json      关键词组文件示例（多关键词模式）
    ├── references/
    │   ├── flow.md                    完整四步流程与产出物清单
    │   ├── scoring.md                 打分口径、硬规则、解读注意事项
    │   ├── script-usage.md            命令、选项、产出文件、缓存与限流、自动探测与退出机制
    │   ├── discovery-prompts.md       数据源发现的三类搜索提示词
    │   ├── data-sources.md            数据源全景（站点清单 + 当前接入状态）
    │   ├── skill-数据源.md             原始手写版数据源笔记（内容一字未改）
    │   ├── source-candidates.json     累积候选清单（19 个站 + 端点）
    │   ├── registry-snapshot.md       登记快照（脚本生成，每次发现刷新）
    │   ├── unconnected-sources.md     已发现未接源的原因与接入方案
    │   └── security-audit.md          零安装的单 skill 安全评测流程
    ├── scripts/
    │   ├── skill-scan.mjs             多源搜索 + 关键词分析 + 分档 + 五家审计 + 口碑 + TOP10 + HTML
    │   └── run.sh                     定位并执行脚本的包装
    └── evals/
        └── evals.json                 4 个触发用例（未跑过）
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

## 进阶：直接跑脚本

想绕开对话直接跑，或者在别的项目里复用这个脚本：

### 多关键词模式（推荐）

先写关键词组文件，再交给脚本：脚本会分析每组关键词、选出最优组去搜，其余组也各搜一遍供结果页切换。

```json
{
  "requirement": "找 upwork 接单相关的 skill",
  "core": ["upwork"],
  "groups": [
    { "id": "g1", "label": "upwork proposal", "terms": ["upwork", "proposal"], "note": "提案生成" },
    { "id": "g2", "label": "freelance", "terms": [], "note": "跨平台兜底" }
  ]
}
```

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --open
```

产出：`keywords.md`（关键词清单 + 分析理由 + 各组命中数）、`scan.md`、`scan.json`、`推荐页.html`（**带关键词切换器**，可切换到其它组的结果，并有「用这组关键词完整重搜」的命令与「重新生成关键词」说明）。加了 `--open` 会在写完后自动用系统默认浏览器打开结果页。

**每一组候选关键词都带推荐理由**：理由 = 关键词文件里写的人工说明（`note`「这组想召回什么」）+ 脚本算出的逐条评分理由（命中需求核心词、词数宽窄、需求原文命中、组间重叠、模型先验分）。终端候选表后有「每组推荐理由」清单，关键词清单文档有「各组推荐理由」小节，结果页每个关键词组下有「推荐理由」折叠块，切换器按钮悬停也有摘要。

**先体检需求，再生成关键词**：`node scripts/skill-scan.mjs --need-check "<需求原话>"` 给需求打 0–100 分（平台 20 / 阶段 20 / 角色 10 / 产出物 15 / 排除项 15 / 语言 10 / 可验证目标 10），并指出缺哪几项；**建议迭代到 ≥80 分再生成关键词**。见 `nell-skill-recommend/references/requirement-check.md`。

**关键词先确认，再检索**（推荐用法）：加 `--kw-confirm` 后脚本只做分析、不检索，输出候选表和一份可编辑的待确认 JSON `keywords.待确认.json`；确认（或改完那个文件）之后，再用 `--kw-file keywords.待确认.json` 重跑才开始搜。终端里跑会现场交互确认（回车=用推荐组，`g1,g3`=只搜这几组，`!新关键词`=加一组）。

```bash
# 阶段一：只分析，拿候选表
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --kw-confirm
# 阶段二：确认之后才检索
node scripts/skill-scan.mjs --kw-file keywords.待确认.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --open
```

**按需检索**（省时间）：加 `--serve` 后首屏只搜最佳关键词组，其余组在结果页上点一下才检索，页面会提示「正在检索…」。

**中文需求**：关键词组里带中文时自动多跑两条路——GitHub 仓库搜索（中文 query，命中的仓库解析出 SKILL.md 里的真实 skill slug，因此**中文命名的 skill 也能进 TOP10**）与中文社区线索（CSDN 文章 / B站视频 / 少数派·HelloGitHub·阮一峰 RSS，只作线索不参与评分）。英文需求零额外开销。长尾需求用网页搜索兜底：`--extra-candidates 网页搜索候选.json`，能定位到 GitHub 仓库的候选会进审计与排名。实测记录（含搜狗微信 / 知乎 / V2EX / Gitee 拿不到的原因）见 `nell-skill-recommend/references/chinese-sources.md`。

再加 `--out-dir <目录>` 会得到**按关键词分组的结构化输出**：同一个关键词的产物放进同一个文件夹，每个关键词各存一份。

```
<目录>/
├── 索引.md            # 每个关键词文件夹一览
├── 关键词清单.md       # 全部组的分析与命中统计
├── 推荐页.html         # 总览（带切换器）
├── 扫描结果.md / 结果.json
├── upwork proposal/    # 每个关键词一个文件夹
│   ├── 关键词.md       # 这组关键词、分析理由、各源命中
│   ├── 推荐页.html     # 这组关键词的独立结果页
│   ├── 扫描结果.md
│   └── 结果.json
└── upwork job/ …
```

### 单关键词模式（旧写法，仍可用）

```bash
bash scripts/run.sh upwork "upwork proposal" freelance --audit \
  --md scan-upwork.md --json scan-upwork.json --html upwork-综合推荐.html
```

常用选项：`--audit`（必加，否则没有分档与评分）、`--curate`（只打印推荐分档）、`--no-browser`（跳过 3 个 SPA 站点，快约 15 秒）、`--open`（跑完自动用系统浏览器打开结果页）、`--kw-file` / `--kw-doc` / `--kw-limit` / `--kw-candidates` / `--usage` / `--render`。

### 数据源清单与「数据源发现」

页面有「数据源清单」区块：已接入的源（12 个）、已发现但还没写适配器的站（11 个）、上次发现时间与是否超期。

**发现步骤是独立的**，不随每次检索跑，一周一次：

```bash
# ① 读 references/discovery-prompts.md 里的三类提示词 → web_search → 写 sources-candidates.json
# ② 登记 + 探活
node scripts/skill-scan.mjs --sources references/source-candidates.json --sources-doc references/registry-snapshot.md
# ③ 只看状态
node scripts/skill-scan.mjs --sources-check
```

提示词在 `references/discovery-prompts.md`：热门 skill 搜索源 / 人工评价来源 / 第三方人工半人工打分站各 3–4 条，全部实测命中过。脚本自己不会联网搜索（没有可用搜索 API），所以由模型跑提示词、脚本负责探活与登记。

**登记 ≠ 接入**：接一个新源要写一个适配器函数。已接入的两个新源：

| 源 | 取数方式 | 覆盖 | 说明 |
|---|---|---|---|
| skillmd.com | JSON API | 热门 / 人工评价 / 第三方打分 | 一个站覆盖三类，安装量、社区评分、AI 审计判定都带；`verdict` 映射为统一风险位参与安全分 |
| claudeskills.club 榜单 | 静态 HTML | 热门 | 全站安装量总榜，每日重建；不支持关键词过滤，只在命中总榜时才有条目 |

### 结果页长什么样

- **左侧固定导航栏**（宽度 ≥1181px 显示，窄屏自动隐藏）：按区块列目录与条目数，滚动时自动高亮当前区块；
- **数据源新鲜度**区块：检索前的检查结果——各源的数据有多旧，超期快照已自动重拉；
- **搜索关键词**切换器：点一下就换另一组关键词的结果；
- **本次运行消耗**：分阶段耗时、网络请求与缓存计数、模型 token。

### 数据源新鲜度（检索前自动检查）

每次检索前先查各数据源的数据年龄，超过阈值（默认 7 天，`--fresh-days` 可调）的本地快照会**自动重新拉取**；拉取失败则沿用旧快照并在页面标注原因。状态出现在日志、清单文档、结果页与 JSON 的 `freshness` 字段。

只看状态不检索：`node scripts/skill-scan.mjs --fresh-check`。

### 本次运行消耗

页面底部有一张消耗表：**总耗时与分阶段耗时**（关键词分析 / 每组检索 / 浏览器层 / 安全评测 / 人工评价）、**网络请求数与失败数**、**缓存命中/未命中**、**翻译调用次数**——这些都由脚本实测。

模型 token 由脚本自己测不到（脚本不调用 LLM，描述翻译走 MyMemory 公共接口），靠 `--usage` 传入：

```json
{ "total": 12345, "input": 8000, "output": 4345, "model": "MiniMax-M3.1-Flash", "source": "账号 Token Plan 日计数增量" }
```

事后补 token 时不必重跑检索，用 `--render` 重渲染即可：

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --usage usage.json --open
```

产出：`scan-<kw>.md`（全量）、`scan-<kw>.json`（结构化）、`<kw>-综合推荐.html`（可视化网页）。

### 跑不动的时候

| 现象 | 原因与做法 |
|---|---|
| 报找不到 playwright | 脚本需要全局 playwright；把全局 node_modules 路径写进 `SKILL_SCAN_NODE_MODULES` 环境变量（Windows 见 SKILL.md 的「Windows (win32) 说明」） |
| GitHub API 限流 | 脚本优先读缓存；可加 `--no-browser` 或设置 `GITHUB_TOKEN`（提到 5000 次/小时），不要绕过限流 |
| 命令超过 60 秒 | 正常，会自动转后台，等完成通知即可，不要重复启动 |
| 第一次特别慢 | 首次要建缓存（`~/.cache/skill-scan/`），之后会快很多 |

## 评分口径

安全分 = 100 起，按五家审计（Gen / Socket / Snyk / Runlayer / ZeroLeaks）最差等级扣分（critical −45 / high −30 / medium −12 / low −3）；口碑分 = GitHub 星标 + fork + ClawHub 星标与评论 + SkillsReview 评价数；综合分 = 安全分 × 0.6 + 口碑分 × 0.4。详见 `nell-skill-recommend/references/scoring.md`。

## 已知限制

- ClawHub 站内评论正文拿不到（公开 API 只有计数），口碑主要靠 GitHub 与 SkillsReview；
- 没有第三方安全分的技能标「需自检」，不参与排名，也不下载源码补分；
- 首次运行会建缓存（`~/.cache/skill-scan/`），之后更快；GitHub 未认证 60 次/小时，缓存可缓解。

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
