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

脚本位置按顺序解析：环境变量 `SKILL_SCAN` → 包内 `scripts/skill-scan.mjs`（`scripts/run.sh` 已实现这个顺序）。

依赖：Node 18+（自带 fetch）、全局 playwright（脚本用 `createRequire` 引用，路径可用 `SKILL_SCAN_NODE_MODULES` 覆盖）。**不要为了跑这个流程安装任何软件**——缺依赖就报告缺什么，让用户决定。Windows 用户看 `references/windows.md`。

## 第 1 步：需求体检 → 补问 → 迭代到 ≥80 分

**先体检需求，再生成关键词。** 分数由脚本算（7 个维度，0–100），不靠拍脑袋：

```bash
node scripts/skill-scan.mjs --need-check "<需求原话>"
```

- **< 80 分**：按输出里的「还差什么」（按权重排序）给用户 **2–3 条具体修改建议**（每条一句话、能直接抄），并把输出里的**需求模板**一起给用户；用户答完再体检，直到 **≥ 80 分**；
- **≥ 80 分**：**先确认需求文本，不要直接生成关键词** —— 把体检后的需求原话写成一段、连同「关键词方向预览」给用户确认（「按这段需求搜，可以吗？」）；用户确认后再进入第 2 步生成关键词；
- 用户说「就按现在这样搜」→ 也可以搜，但要在结果开头写明假设。

体检输出还会给两样东西（`references/requirement-check.md` 里有完整示例）：
- **关键词方向预览**：按你写的平台 / 阶段，列出「会按这个方向出关键词」（例：平台=小红书 → 小红书 定位、小红书 起号、xiaohongshu niche、rednote growth）——只是方向，不是最终关键词；
- **需求模板**：复制填空（角色 / 平台 / 阶段 / 产出物 / 排除项 / 语言 / 可验证目标）。

| 维度 | 权重 | 判定 |
|---|---|---|
| 平台 / 生态 | 20 | 点名平台（小红书/公众号/抖音/B站/YouTube/TikTok）；「全平台」只给 15 |
| 任务阶段 | 20 | 选赛道 / 人设定位 / 内容选题 / 竞品调研 / 涨粉变现 |
| 角色 / 场景 | 10 | 个人博主 / 代运营团队 / 品牌方 |
| 要的产出物 | 15 | 调研分析类（赛道调研/需求验证/竞品对比）还是生成类（写文案/出脚本） |
| 排除项 | 15 | 「不要什么」——内容生成 / 排版发布 / 采集 RPA |
| 语言偏好 | 10 | 中文优先 / 英文优先 / 中英文都收 |
| 可验证目标 | 10 | 「最后能选出 3 个候选赛道」这类明确结果 |

输出里还会提醒：**需求原文里的英文词会让含该词的组白拿 +16 分**（需求原文命中），所以需求原文建议用中文写，英文词留给关键词组。

完整的评分词表、合格/不合格示例、迭代话术见 `references/requirement-check.md`。需求卡维度与模板见 `references/flow.md`。

补问规则（只问会改变关键词或筛选标准的问题）：

1. 一次最多 3 个问题，每题给 2–4 个选项并标一个推荐项；
2. 用户没答但流程能继续 → 按默认假设推进，并在结果开头一行写明假设；
3. 已有上下文能回答的不要再问。

最容易漏的是**角色**：自由职业者找单和客户招人关键词完全不同（`upwork proposal` vs `hire on upwork`），不问清楚会跑偏。

## 第 2 步：生成关键词组合 → 存成清单文档 → 分析

不要只搜一个词。用「核心词 × 场景词 × 同义词/平台别名」生成 **3–8 组**，并保留 1 个宽泛词兜底召回（各类词的作用与例子见 `references/flow.md`）。

**关键词从体检的「关键词方向预览」里取**：平台方向若干组 + 阶段方向若干组 + 1 个宽泛兜底。不要 8 组全是 `niche` 同义词——那样等于只搜了一个词。

**先落成文件，再交给脚本分析。** 把关键词组写成 JSON（格式见 `examples/keywords.example.json`）：

```json
{
  "requirement": "<需求一句话>",
  "core": ["upwork"],
  "groups": [
    { "id": "g1", "label": "upwork proposal", "terms": ["upwork", "proposal"], "note": "<这组想召回什么>" }
  ]
}
```

- `requirement`：需求原话，用于清单文档和结果页标题；
- `core`：需求核心词，命中它的组在分析里加权；
- `groups[].label`：真正拿去搜的关键词；`terms` 是补充词，参与分析打分；
- `groups[].score`：可选，你对这组的先验判断（0–100），脚本按 30% 权重并入。

脚本会**自动分析并选出最优组**：命中需求核心词、词数宽窄合适、泛化词少、组间不重复的组得分高，选中后用它跑完整搜索（含浏览器层）。清单文档（`--kw-doc`）里写明每组得分与理由。

**每一组候选都带推荐理由**，不只选中那组：理由 = 关键词文件里写的人工说明（`note`「这组想召回什么」）+ 脚本算出的逐条评分理由（命中核心词、词数宽窄、需求原文命中、组间重叠、模型先验分）。终端的候选表后面有「每组推荐理由」清单，清单文档有「各组推荐理由」小节，结果页每个关键词组下有「推荐理由」折叠块，切换器按钮悬停也有摘要。

**评分只是参考**：它衡量的是关键词与需求原文字面重合度，不是「哪组结果更对」。需求原文里如果先写了某个英文词，包含它的组会额外加分。判断不准时用 `--kw-pick "<组id或关键词>"` 手动指定选中组（它决定浏览器层跑哪组）；依据是清单文档「各组实际命中」表里的命中数与「有第三方评分」条数。

**关键词先确认，再检索**（默认流程）：检索前先把候选表给用户看，确认或调整之后才开始搜。

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --kw-confirm
```

这一步**只分析、不检索**：打印候选表（组 / 关键词 / 分析分 / 结论），并写一份待确认 JSON `keywords.待确认.json`（结构与输入文件兼容，可直接改 `label`/`terms`、增删组）。

- **用户自己在终端跑** → 现场交互确认：回车 = 用推荐组直接搜；`g1,g3` = 只搜这几组（第一个当主关键词）；`!新关键词` = 加一组；`q` = 放弃不搜。
- **你在 agent / 后台环境跑**（没有交互终端）→ 脚本停在确认这一步、不检索。把候选表贴给用户，问他用哪组、要不要加词或改词；用户确认后重跑：

```bash
node scripts/skill-scan.mjs --kw-file keywords.待确认.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

用户确认「换另一组当主关键词」→ 再加 `--kw-pick "<关键词>"`；用户改了待确认 JSON → 直接用改后的文件重跑（先验分不丢）。

## 第 3 步：跑脚本

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

- `--kw-file`：关键词组 JSON（走这条路径时每个组都单独搜一遍，结果页可切换）；
- `--kw-doc`：关键词清单文档输出路径（默认与 `--kw-file` 同名 `.md`）；
- `--audit` 必加：没有它就没有分档、五家审计、口碑与综合推荐；
- `--open` 必加：跑完自动用系统默认浏览器打开结果页，用户不用自己找文件；
- `--out-dir <目录>`：**结构化输出**——同一个关键词的产物放一个文件夹，每个关键词各存一份（`索引.md` / `关键词清单.md` / `推荐页.html` 总览 + 每个关键词一个子文件夹，含它自己的 `关键词.md`·`推荐页.html`·`扫描结果.md`·`结果.json`）。配 `--render` 可以不重新检索就重组目录。
- `--stdout <full|summary|quiet>`：**控制标准输出，默认 `summary`**——只打印需求、关键词候选、TOP10 表与明细、产出文件路径、本次消耗；`full` 打印整份 Markdown（会灌满上下文，按需再用）；`quiet` 完全不打印。完整 Markdown 始终写进 `--md`，不受这个选项影响。
- `--serve [端口]`：**按需检索**——首屏只搜最佳关键词组，其余组在页面上点一下才检索（页面显示「正在检索…」），省掉 7/8 的请求与时间。启动本地服务并自动开浏览器，Ctrl+C 停止；不加这个选项则所有组一次搜完，页面是纯静态单文件。
- `--extra-candidates <file>`：**网页搜索兜底候选**——把网页搜索找到的仓库/工具写进 JSON（`name`/`repo`/`url`/`desc`），能定位到 GitHub 仓库的会解析出真实 skill slug 并**进审计与排名**；定位不到的只作线索列出。

**中文需求**：关键词组里带中文时，脚本自动额外启用**中文增强源**——GitHub 仓库搜索（中文 query，命中的仓库再解析 SKILL.md 得到真实 slug，中文命名的 skill 因此能进 TOP10）+ 中文社区线索（CSDN 文章 / B站视频 / 少数派·HelloGitHub·阮一峰 RSS，只作线索不参与评分）。英文需求零额外开销。中文源实测记录、拿不到的源（搜狗微信 / 知乎 / V2EX / Gitee）与兜底办法见 `references/chinese-sources.md`。
- `--kw-confirm`：**关键词先确认再检索**——只分析不检索，打印候选表并落一份待确认 JSON；终端里现场确认，agent 环境停下来等用户确认后重跑（见第 2 步）。
- `--kw-confirm-file <路径>`：待确认 JSON 落盘位置（默认与 `--kw-file` 同名 `.待确认.json`）。

其余选项（`--usage` `--render` `--conclusion` `--dict-file` `--fresh-check` `--sources*` `--kw-plan` `--kw-pick` `--curate` `--no-browser` 等）见 `references/script-usage.md`；中文需求与网页搜索兜底见 `references/chinese-sources.md`；需求体检见 `references/requirement-check.md`。

全流程约 3 分钟（浏览器层占大头），超过 60 秒会转后台，等完成通知即可；关键词组越多耗时越长。

脚本内部流水线（数据源新鲜度检查 → 检索 → 关键词分析 → 分档 → 五家审计 → 口碑 → 综合分 → 渲染）细节见 `references/script-usage.md`。

## 第 4 步：综合分析 → TOP10 → **写结论文件**

打分口径与硬规则见 `references/scoring.md`（脚本已实现，汇报时原样引用，不要自己改权重）。

**结论必须同时进页面**：把综合判断写成 markdown 文件（结论.md），再用 `--conclusion` 渲染进去——页面上要有「结论」区块，用户不用回看聊天记录。

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html \
  --conclusion 结论.md --usage usage.json --open
```

结论文件该写什么（这才是模型的价值所在，评分表给不了）：**先说结论** → **真正该看的那几条**（尤其「待补安全评分」里功能最贴需求的）→ **怎么组合用** → **排名里的噪声**（同分的、同仓库的、跑题领域的）→ **限制说明**。完整清单与固定输出结构见 `references/flow.md`。

汇报时先给结论再给细节，并把两条限制讲清楚：**首选档的 ClawHub 技能多数没有第三方安全分**；**ClawHub 站内评论正文拿不到**（公开 API 只有计数），口碑实际靠 GitHub 星标与 SkillsReview。

## 数据源发现（独立步骤，一周一次，不是每次都跑）

日常检索只读**已登记的数据源清单**，不跑发现。什么时候跑：距上次发现超过 7 天（`--sources-check` 会提示），或用户要求看看有没有新源。流程、提示词、三份配套文件的区别、失效源处理（`--sources-prune` / `--sources-drop`）全在 `references/data-source-discovery.md`。

已接入的源（12 个）与「已发现未接」的源都列在结果页的「数据源清单」区块里；后者带**未接入原因**与**简单接入方案**（逐源分节见 `references/unconnected-sources.md`）。**接一个新源要写适配器**（脚本里 `SOURCES` 的一个函数），不是配置能解决的。

## 第 5 步：打开结果页 + 补 token

脚本带 `--open` 时会在写完 HTML 后自动用系统默认浏览器打开。**确认页面确实打开了**（日志应有「已在浏览器打开 …」）；若显示「打开失败」，直接把文件路径告诉用户。跑在 MCode 桌面端时也可用应用内浏览器打开同一路径。

**token 用量（脚本测不到，由你补）**：脚本自身不调用 LLM，耗时与请求数它自己会测；token 只有运行时知道。做法：跑前读一次账号 Token Plan 用量作基线 → 跑完再读一次 → 差额写成 `usage.json`（`{"total":12345,"source":"账号 Token Plan 日计数增量","model":"..."}`）→ **不必重跑检索**，用重渲染刷新页面：

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --usage usage.json --open
```

刷新后的页面「本次运行消耗」区块会同时显示**分阶段耗时、网络与缓存计数、token 用量**。

## 参考文件

| 文件 | 什么时候读 |
|---|---|
| `references/flow.md` | 完整四步流程、需求卡模板、关键词类型表、产出物清单、一页速查 |
| `references/requirement-check.md` | 需求体检：评分表词表、合格/不合格示例、迭代话术（`--need-check`） |
| `references/script-usage.md` | 全部选项、脚本流水线、标准输出模式、缓存与限流排查 |
| `references/scoring.md` | 汇报分数、解释为什么某条被剔除或降级 |
| `references/data-source-discovery.md` | 跑数据源发现（流程 + 三份配套文件的区别 + 失效源处理）；提示词在 `discovery-prompts.md` |
| `references/unconnected-sources.md` | 「为什么这个源没接」或决定接哪个新源（按源分节 + 索引） |
| `references/data-sources.md` | 还有哪些站点可以找 skill（全景 + 接入状态）；`skill-数据源.md` 是原始手写版（未改），`source-candidates.json` 是候选清单，`registry-snapshot.md` 是登记快照 |
| `references/security-audit.md` | 用户要求手工审一个具体 skill 时 |
| `references/windows.md` | 在 Windows 上运行时 |

## 边界与注意

- **不要安装软件**：LobeHub CLI、SkillHub CN CLI 都要注册或 `curl|bash`，一律跳过。
- **搜不到 ≠ 不存在**：只能覆盖已接入的源，且每个源都有取数上限（skills.sh 取前 28–40 条、GitHub 搜索每页 10 条）。找不到时先换词 / 放宽约束，再建议用户**直接问大模型**（DeepSeek / ChatGPT 等）要候选，写进 `--extra-candidates` 回灌审计。
- **中文生态不友好**：中文命名的 skill 少；中文增强源只覆盖 GitHub 中文仓库搜索（需 `GITHUB_TOKEN`）+ CSDN / B站 / RSS 线索；搜狗微信 / 知乎 / V2EX / Gitee 拿不到。
- **定位是扫描器**：动手做 skill 之前先扫一遍——有没有人做过、做到什么程度、值不值得做。不是造 skill（用 `skill-creator`）、不是装 skill 的工具；不要向用户承诺「全量」。
- **功能描述非中文时**脚本会自动翻译（本地词典 → MyMemory → Google gtx，译好缓存进词典）。**MyMemory 每日免费额度有限，用尽时页面会如实标注**；这时由模型把译文写进词典再重渲染（`--dict-file` + `--render`），不要把英文描述留给用户——描述是推荐页上最该有中文的部分。
- **GitHub API 未认证 60 次/小时**：仓库信息、目录树、SKILL.md 描述都有 12–24 小时缓存；限流时用 `--no-browser` 或等重置，不要绕过限流。
- **不下载源码做自评**：没有第三方安全分的技能标「需自检」即可，除非用户明确要求按 `references/security-audit.md` 手工审查。

其余细节（缓存路径、索引口径、措辞规范）见 `references/flow.md`。
