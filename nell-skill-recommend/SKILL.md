---
name: nell-skill-recommend
description: |
  Nell 的 skill 推荐流程：需求分析（必要时补问）→ 生成关键词组合 → 跑 skill-scan.mjs → 综合安全分与口碑分给出 TOP10 推荐，并保留全量结果入口。
  触发场景：用户说 "帮我找 XXX 相关的 skill" "有什么技能能做 X" "推荐几个 skill" "这些 skill 哪个值得装" "帮我评估这些技能安不安全" "按安全分排个 TOP10" "重新跑一次 skill 推荐"。
  也适用于：用户给出一批技能名要排序、要安全评分、要口碑对比、要生成可视化推荐页。
  触发禁用：用户要安装/卸载某个具体技能（直接给命令即可）、要创建或修改技能本身（用 skill-creator）、要写 skill 生态调研报告（那是资料整理，不是推荐）。
---

# Nell skill 推荐流程

把一句「我想找 XXX 相关的 skill」变成 **TOP10 推荐 + 全量结果可查看入口**。搜索与打分全部交给包内脚本，本技能负责需求澄清、关键词设计和结果解读。

## 运行脚本

脚本位置按顺序解析（`scripts/run.sh` 已实现）：

1. 环境变量 `SKILL_SCAN`（指向任意 `skill-scan.mjs`）
2. 包内 `scripts/skill-scan.mjs`

```bash
bash scripts/run.sh upwork "upwork proposal" freelance --audit \
  --md scan-upwork.md --json scan-upwork.json --html upwork-综合推荐.html
```

依赖：Node 18+（自带 fetch）、全局 playwright（脚本用 `createRequire` 引用，路径可用 `SKILL_SCAN_NODE_MODULES` 覆盖）。**不要为了跑这个流程安装任何软件**——缺依赖就报告缺什么，让用户决定。

## 第 1 步：需求分析与补问

先拆需求，落到「需求卡」：

| 维度 | 说明 | 例 |
|---|---|---|
| 领域 / 平台 | 服务于哪个市场或工具 | Upwork、Fiverr、GitHub |
| 用户角色 | 决定选哪类技能 | 自由职业者 / 客户（招聘方）/ 机构 |
| 任务阶段 | 同角色的不同环节 | 找单 → 筛选 → 提案 → 沟通 → 交付 → 收款 |
| 硬约束 | 不可妥协的条件 | 只要 Verified、必须中文、要有 GitHub 仓库 |
| 输出偏好 | 语言、条数、是否落盘 | 中文、TOP10、生成 md + html |
| 时间范围 | 只看近期活跃 | 近 30 天有更新 |

补问规则（只问会改变关键词或筛选标准的问题）：

1. 一次最多 3 个问题，每题给 2–4 个选项并标一个推荐项；
2. 用户没答但流程能继续 → 按默认假设推进，并在结果开头一行写明假设；
3. 已有上下文能回答的不要再问。

最容易漏的是**角色**：自由职业者找单和客户招人关键词完全不同（`upwork proposal` vs `hire on upwork`），不问清楚会跑偏。

需求卡模板：

```markdown
- 需求：<一句话>
- 平台 / 领域：<...>
- 角色：<...> ｜ 任务阶段：<...>
- 硬约束：<...>（无则写「无」）
- 输出偏好：<语言 / TOP N / 是否落盘>
- 假设（未问答默认）：<...>
```

## 第 2 步：生成关键词组合 → 存成清单文档 → 分析

不要只搜一个词。用「核心词 × 场景词 × 同义词/平台别名」生成 **3–8 组**，并保留 1 个宽泛词兜底召回。

| 类型 | 作用 | 例（upwork 接单） |
|---|---|---|
| 核心词 | 主召回 | `upwork` |
| 场景词 | 对齐任务阶段 | `upwork proposal`、`upwork bid`、`clients` |
| 同义词 / 平台别名 | 补漏 | `freelance`、`gig`、`contract` |
| 宽泛词 | 找「热门但名字里没有」的 | `job` |

**先落成文件，再交给脚本分析。** 把关键词组写成 JSON（格式见 `examples/keywords.example.json`）：

```json
{
  "requirement": "<需求一句话>",
  "core": ["upwork"],
  "groups": [
    { "id": "g1", "label": "upwork proposal", "terms": ["upwork", "proposal"], "note": "<这组想召回什么>" },
    { "id": "g2", "label": "freelance proposal", "terms": ["freelance", "proposal"], "note": "..." }
  ]
}
```

- `requirement`：需求原话，用于清单文档和结果页标题；
- `core`：需求核心词，命中它的组在分析里加权；
- `groups[].label`：真正拿去搜的关键词；`terms` 是补充词，参与分析打分；
- `groups[].score`：可选，你对这组的先验判断（0–100），脚本按 30% 权重并入。

脚本会**自动分析并选出最优组**：命中需求核心词、词数宽窄合适、泛化词少、组间不重复的组得分高，选中后用它跑完整搜索（含浏览器层）。清单文档（`--kw-doc`）里写明每组得分与理由。

## 第 3 步：跑脚本

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

- `--kw-file`：关键词组 JSON（走这条路径时每个组都单独搜一遍，结果页可切换）；
- `--kw-doc`：关键词清单文档输出路径（默认与 `--kw-file` 同名 `.md`）；
- `--audit` 必加：没有它就没有分档、五家审计、口碑与综合推荐；
- `--open` 必加：跑完自动用系统默认浏览器打开结果页，用户不用自己找文件；
- `--usage <file>`：传入本次运行的 token 用量 JSON（`{"total":123,"input":80,"output":43,"model":"...","source":"..."}`），页面的「本次运行消耗」会显示它；
- `--render <scan.json>`：不重新检索，直接用已有 JSON 重渲染结果页（事后补 token 用量、事后补结论时用，避免重跑一遍）；
- `--dict-file <file>`：把手工译文（`{"英文原文": "中文译文"}`）合并进本地词典，翻译额度用尽时用它补齐；
- `--conclusion <file>`：**把你的结论写进结果页**（markdown 文件，渲染成页面顶部「结论」区块，每个关键词的独立页也会带上）。第 4 步的综合判断必须落成这个文件，不能只写在聊天里。
- `--out-dir <目录>`：**结构化输出**——同一个关键词的产物放一个文件夹，每个关键词各存一份（`索引.md` / `关键词清单.md` / `推荐页.html` 总览 + 每个关键词一个子文件夹，含它自己的 `关键词.md`·`推荐页.html`·`扫描结果.md`·`结果.json`）。配 `--render` 可以不重新检索就重组目录。
- `--fresh-days <n>`：数据源新鲜度阈值（默认 7 天）。超过阈值的本地快照会在检索前自动重新拉取；
- `--fresh-check`：只做新鲜度检查并输出表格，不检索（排查数据源用）；
- `--sources <file>`：登记候选数据源并探活（发现步骤用，与检索互不影响）；
- `--sources-doc <file>`：数据源清单文档输出路径；
- `--sources-check`：只看已登记的数据源与上次发现时间（判断该不该跑发现）；
- `--curate` 只打印推荐分档；`--no-browser` 跳过 3 个 SPA 站点（快约 15 秒，代价是没有 LobeHub / TopRank / Leaderboard 数据）；
- 全流程约 3 分钟（浏览器层占大头），超过 60 秒会转后台，等完成通知即可；
- 关键词组越多耗时越长；`--kw-limit` 控制每组在结果页显示多少条，`--kw-candidates` 控制送去审计的候选上限。

脚本内部流水线：

```
freshnessRows() 数据源新鲜度检查（阈值 --fresh-days）→ 过期就重新拉取
  → search*（新增 skillmd 与 claudeskills.club 榜单）
loadKwFile()   读关键词组
  → analyseKeywords()  核心词命中 / 词数 / 泛化词 / 组间重叠 → 选出最优组
  → 写关键词清单文档（清单 + 分析 + 命中数）
search*（skills.sh / ClawHub / KillerSkills / Linkly / 3 个浏览器站）
  → curate()      合并去重、剔除高危/长尾/子技能噪声，分首选·补强·需自审·Caution
  → audit()       skills.sh tele/audit + 五家明细 → 综合分 + 逐条理由
  → reputation()  GitHub / ClawHub / SkillsReview → 口碑分 → 综合分 → TOP10
  → render*()     Markdown / JSON / HTML（HTML 带关键词切换器）
```

产出文件与选项细节见 `references/script-usage.md`。

## 第 4 步：综合分析 → TOP10 → **写结论文件**

打分口径与硬规则见 `references/scoring.md`（脚本已实现，汇报时原样引用，不要自己改权重）。

**结论必须同时进页面**：把综合判断写成 markdown 文件（结论.md），再用 `--conclusion` 渲染进去——页面上要有「结论」区块，用户不用回看聊天记录。

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html \
  --conclusion 结论.md --usage usage.json --open
```

结论文件该写什么（这才是模型的价值所在，评分表给不了）：

1. **先说结论**：一句话讲清这批结果里真正值得装的是什么；
2. **真正该看的那几条**：尤其是「待补安全评分」里功能最贴需求的（按口径它们不参与排名，但往往更对）；
3. **怎么组合用**：这个生态没有一站式工具时，给出组合顺序；
4. **排名里的噪声**：同分的、同仓库的、跑题领域的，明确标出来别装错；
5. **限制说明**：无第三方安全分、ClawHub 评论正文拿不到等。

**输出结构**（固定）：

1. 需求卡（含假设）
2. 关键词组合表
3. TOP10 表：# / 技能 / 功能（中文）/ 综合 / 安全 / 口碑 / GitHub 地址
4. TOP10 明细：每条给综合分、中文功能、安全理由、口碑信号、来源链接与 GitHub 地址
5. 「其它结果查看入口」表：全量原始表、结构化 JSON、分档、安全评测各在哪个文件

汇报时先给结论再给细节，并把两条限制讲清楚：**首选档的 ClawHub 技能多数没有第三方安全分**；**ClawHub 站内评论正文拿不到**（公开 API 只有计数），口碑实际靠 GitHub 星标与 SkillsReview。

## 数据源发现（独立步骤，一周一次，不是每次都跑）

日常检索只读**已登记的数据源清单**，不跑发现。什么时候跑：距上次发现超过 7 天，或用户要求看看有没有新源。

发现步骤的提示词在 `references/discovery-prompts.md`（三类各 3–4 条），流程：

1. 读 `references/discovery-prompts.md`，按三类提示词调用 `web_search`；
2. 把找到的候选站**追加**进 `references/source-candidates.json`（累积清单，格式见 `references/discovery-prompts.md`；已有 19 个站，别重写整份，只追加新站）；
3. 登记 + 探活（脚本负责，不联网搜索）：

```bash
node scripts/skill-scan.mjs --sources references/source-candidates.json --sources-doc references/registry-snapshot.md
```

4. 看清单：哪些站可达、哪些只是「已发现未接」。**接一个新源要写适配器**（脚本里 SOURCES 的一个函数），不是配置能解决的；
5. 只看状态、不重跑：`node scripts/skill-scan.mjs --sources-check`；
6. 处理失效的源（清单不能只增不减）：`--sources-prune` 看建议（连续 2 轮失败标「疑似失效」、3 轮标「建议移除」、时好时坏标「不稳定」），`--sources-drop "<源名>"` 移除（同时删 registry 与候选清单，不会复活）。脚本只给建议，删除永远是显式动作。

已接入的源（12 个）在结果页「数据源清单」区块里列着；已发现但还没写适配器的也列着，标「已发现未接」，并在「为什么还没接」折叠块里写明**未接入原因**与**简单接入方案**（细节见 `references/unconnected-sources.md`）。

站点全景（还有哪些站、每一类干什么）在 `references/data-sources.md`；要手工审某一个 skill 时看 `references/security-audit.md`。

> 三个别搞混：`references/data-sources.md` 是**手写整理的站点全景**（静态）；`references/source-candidates.json` 是**累积候选清单**（手写追加）；`references/registry-snapshot.md` 是 `--sources-doc` **每次登记时按 registry 重新生成**的快照。

## 第 5 步：打开结果页 + 补 token

脚本带 `--open` 时会在写完 HTML 后自动用系统默认浏览器打开（macOS `open` / Windows `start` / Linux `xdg-open`）。

- 命令跑完后**确认页面确实打开了**：日志里应有「已在浏览器打开 …」；若显示「打开失败」，说明系统没有默认浏览器关联，直接把文件路径告诉用户；
- 跑在 MCode 桌面端时，除系统浏览器外还可用应用内浏览器打开同一个文件路径，方便用户边看边问；
- 不要重复启动第二次跑；同一个结果页反复开是浪费。

**token 用量（脚本测不到，由你补）**：脚本自身不调用 LLM，耗时与请求数它自己会测；token 只有运行时知道。做法：

1. 跑之前记一次账号 Token Plan 用量作基线（桌面端用 `usage_get` 工具读）；
2. 跑完再读一次，差额就是这次跑消耗的 token；
3. 写成 `usage.json`：`{"total": 12345, "source": "账号 Token Plan 日计数增量", "model": "<本次用的模型>"}`；
4. 不必重跑检索，用重渲染刷新页面：

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --usage usage.json --open
```

刷新后的页面「本次运行消耗」区块会同时显示**分阶段耗时、网络与缓存计数、token 用量**。

## Windows (win32) 说明

- 脚本本体是跨平台 Node 脚本，Windows 上直接 `node scripts/skill-scan.mjs <关键词...> --audit` 即可，不需要 bash。
- `scripts/run.sh` 是 bash 包装：Windows 用 Git Bash 执行（`bash scripts/run.sh ...`），或绕过它直接调 node。
- 全局 playwright 的引用路径在 Windows 上通常不是 `/opt/homebrew/lib/node_modules/`，用环境变量覆盖：
  PowerShell `$env:SKILL_SCAN_NODE_MODULES = "$env:APPDATA\npm\node_modules"`，cmd `set SKILL_SCAN_NODE_MODULES=%APPDATA%\npm\node_modules`。
- 缓存目录同样来自 `HOME`：Windows 上 `HOME` 可能为空，此时用 `%USERPROFILE%\.cache\skill-scan` 或设置 `HOME` 环境变量。
- 产出文件名含中文（如 `upwork-综合推荐.html`）在 Windows 上正常可用；若用旧版 cmd 打开需注意编码。

## 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/flow.md` | 需要完整四步流程、产出物清单、一页速查时 |
| `references/scoring.md` | 汇报分数、解释为什么某条被剔除或降级时 |
| `references/script-usage.md` | 写命令、解释选项、排查缓存与限流时 |
| `references/discovery-prompts.md` | 跑数据源发现步骤时（提示词 + 候选文件格式） |
| `references/unconnected-sources.md` | 用户问「为什么这个源没接」或决定接哪个新源时（未接入原因 + 简单接入方案） |
| `references/data-sources.md` | 需要知道「还有哪些站点可以找 skill」时（榜单 / 补充来源 / 人工评价 / 社区渠道全景 + 接入状态） |
| `references/skill-数据源.md` | 原始手写版数据源笔记（内容一字未改，`data-sources.md` 由它整理而来） |
| `references/source-candidates.json` | 跑数据源发现时（累积候选清单：新站追加进去，脚本逐个探活） |
| `references/registry-snapshot.md` | 想一眼看当前登记了哪些源时（发现步骤用 `--sources-doc` 刷新的快照） |
| `references/security-audit.md` | 用户要求手工审一个具体 skill 时（零安装的安全评测流程与五家分歧样例） |

## 边界与注意

- **不要安装软件**：LobeHub CLI、SkillHub CN CLI 都要注册或 `curl|bash`，一律跳过。
- **功能描述非中文时**脚本会自动翻译：先查本地词典 `~/.cache/skill-scan/zh-dict.json`，再试 MyMemory（主）与 Google gtx（备），译好后缓存进词典、重跑不再请求。**MyMemory 每日免费额度有限，用尽时页面「本次运行消耗 → 描述翻译」会如实标注**；这时由模型把译文写进词典再重渲染：
  ```bash
  node scripts/skill-scan.mjs --dict-file 我的译文.json   # {"英文原文": "中文译文"}
  node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --conclusion 结论.md --open
  ```
  不要因为翻译失败就把英文描述直接留给用户——描述是推荐页上最该有中文的部分。
- **GitHub API 未认证 60 次/小时**：仓库信息、目录树、SKILL.md 描述都有 12–24 小时缓存；限流时先用 `--no-browser` 或等重置，不要绕过限流。
- **不下载源码做自评**：没有第三方安全分的技能标「需自检」即可，除非用户明确要求按 `references/security-audit.md` 第 5/6 节手工审查。
- 脚本对 skills.sh 审计结果按 `source/slug` 建索引，同名技能跨仓库不会串台；评分与页面不符时先怀疑缓存（`~/.cache/skill-scan/`）。
