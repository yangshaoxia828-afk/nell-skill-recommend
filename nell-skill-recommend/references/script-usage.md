# 脚本用法与产出

## 命令

```bash
bash scripts/run.sh <关键词...> [选项]
# 等价于
node scripts/skill-scan.mjs <关键词...> [选项]
```

`run.sh` 只做一件事：按 `SKILL_SCAN` 环境变量 → 包内 `scripts/skill-scan.mjs` 的顺序找到脚本并执行。

## 脚本内部流水线

```
freshnessRows() 数据源新鲜度检查（阈值 --fresh-days）→ 过期就重新拉取
  → search*（新增 skillmd 与 claudeskills.club 榜单）
loadKwFile()   读关键词组
  → analyseKeywords()  核心词命中 / 词数 / 泛化词 / 组间重叠 → 选出最优组
  → 写关键词清单文档（清单 + 分析 + 命中数）
search*（skills.sh / ClawHub / KillerSkills / Linkly / 3 个浏览器站）
  → 中文增强（仅当关键词组含中文）：GitHub 仓库搜索 + 中文社区线索
  → curate()      合并去重、剔除高危/长尾/子技能噪声，分首选·补强·需自审·Caution
  → audit()       skills.sh tele/audit + 五家明细 → 综合分 + 逐条理由
  → reputation()  GitHub / ClawHub / SkillsReview → 口碑分 → 综合分 → TOP10
  → render*()     Markdown / JSON / HTML（HTML 带关键词切换器）
```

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
| `--kw-file <file>` | 关键词组 JSON（多关键词模式：逐组搜索、自动选最优组、结果页可切换） |
| `--kw-doc <file>` | 关键词清单文档输出路径（默认与 `--kw-file` 同名 `.md`） |
| `--kw-limit <n>` | 每组在结果页显示多少条命中（默认 12） |
| `--kw-candidates <n>` | 送去审计的候选上限（默认 30，按安装量截取，控制 GitHub 限流风险） |
| `--kw-plan` | 只做关键词分析并落清单文档，不搜索（试词、调口径用） |
| `--kw-pick <组id或关键词>` | **手动指定选中组**，覆盖评分自动选优（按 id 或 label 匹配，忽略大小写）——评分只是参考，模型或用户判断某组更贴需求时用它 |
| `--kw-confirm` | **关键词先确认再检索**：只分析不检索，打印候选表并落一份待确认 JSON；终端里现场确认，agent 环境停在确认这一步 |
| `--kw-confirm-file <path>` | 待确认 JSON 落盘位置（默认与 `--kw-file` 同名 `.待确认.json`） |
| `--extra-candidates <file>` | **网页搜索兜底候选**：JSON 数组或 `{candidates:[...]}`，每条给 `name`/`repo`/`url`/`desc`；能定位到 GitHub 仓库的解析出真实 skill slug 并进审计与排名，定位不到的只作线索 |
| `--need-check <需求原话\|关键词文件>` | **需求体检**：只打分（0–100，7 个维度）+ 缺口建议，不生成关键词、不检索。建议 ≥80 分再进入关键词生成（见 `requirement-check.md`） |
| `--serve [端口]` | **按需检索模式**：只检索最佳关键词组，其余组在页面上点一下才检索（默认端口 8977）。会启动本地服务并自动打开浏览器，Ctrl+C 停止 |
| `--open` | 写完 HTML 后自动用系统默认浏览器打开结果页（macOS `open` / Windows `start` / Linux `xdg-open`） |
| `--usage <file>` | 传入 token 用量 JSON，页面的「本次运行消耗」会显示（脚本自己测不到 LLM token） |
| `--render <scan.json>` | 不重新检索，用已有 JSON 重渲染结果页（补 token 用量后刷新页面用） |
| `--fresh-days <n>` | 数据源新鲜度阈值（默认 7 天），超期快照自动重拉 |
| `--fresh-check` | 只做数据源新鲜度检查并输出表格，不检索 |
| `--sources <file>` | 登记候选数据源（发现步骤用）：探活、判定取数方式、写进 registry |
| `--sources-doc <file>` | 数据源清单文档输出路径 |
| `--sources-check` | 只看已登记数据源与上次发现时间 |
| `--out-dir <dir>` | **结构化输出**：按关键词分组写进一个目录（同一个关键词的产物放一个文件夹，见下节） |
| `--conclusion <file>` | 把模型写的结论（markdown）渲染成结果页顶部的「结论」区块；每个关键词的独立页也会带上 |
| `--dict-file <file>` | 把手工译文（`{"英文原文": "中文译文"}`）合并进本地词典 `~/.cache/skill-scan/zh-dict.json` |
| `--stdout <full\|summary\|quiet>` | **标准输出模式，默认 `summary`**：`summary` 只打印需求、关键词候选、TOP10 表与明细、产出文件路径、本次消耗；`full` 打印整份 Markdown；`quiet` 不打印。`--md` 文件始终是完整内容 |

### 标准输出模式（`--stdout`）

脚本默认**不再把整份 Markdown 打到标准输出**——一次多关键词运行的全量 md 约 196 KB（约 12.5K tokens），会整块灌进模型上下文。默认的 `summary` 只输出：

1. 需求与核心关键词；
2. 关键词候选表（组 / 关键词 / 分析分 / 命中 / 是否选中）；
3. TOP10 表（技能 / 功能 / 综合分 / 安全分 / 口碑分 / 来源）；
4. TOP10 明细（功能、安全理由、口碑信号、来源链接）；
5. 结论（如果传了 `--conclusion`）；
6. 产出文件路径；
7. 本次运行消耗（耗时、请求数、翻译次数、token）。

完整内容始终在 `--md` / `--json` / `--html` / `--out-dir` 产出的文件里，需要全文时显式加 `--stdout full`。

### 数据源清单（registry）

- 已接入的源写在脚本的 `BUILTIN_SOURCES`（有适配器，能真的取数）；
- 发现步骤登记的候选写在 `~/.cache/skill-scan/sources.json`，状态一律是「已发现未接」——**登记 ≠ 接入**，接一个源要写一个适配器函数；
- 包内两份配套文件：`references/source-candidates.json`（**累积候选清单**，新站追加进去，每个 endpoint 都是探活过的）与 `references/registry-snapshot.md`（`--sources-doc` 刷新的**当前登记快照**）；
- `--sources` 会逐个探活候选端点：带 `{kw}` 占位符的按关键词取、路径含 api/search 的带 `q` 参数查、其余静态页只看可达性；
- 页面「数据源清单」区块会显示已接入的源、已发现未接的站、上次发现时间与是否超期（>7 天提示该跑发现）；
- 每个未接源为什么没接、怎么接，写在脚本的 `UNCONNECTED_NOTES` 常量里，页面「为什么还没接」折叠块与 `references/unconnected-sources.md` 同源。

### 自动探测与自动判定（每次登记都会重跑）

`--sources` 不只探活声明的端点，还会**自动**做两件事，结论因此不必手工维护：

1. **常见公开入口探测**：`/llms.txt`、`/openapi.json`、`/.well-known/api-catalog`、`/api/skills`、`/api/v1/skills`、`/api/search`、`/api`；
2. **顺着 llms.txt 挖接口**：读站点自己的结构说明，把里面提到的数据地址（`.json` / `.csv` / `/api/…` / `/data/…` 等）也抓一遍。

然后按实测结果派生「未接入原因 / 简单接入方案 / 难度」：

| 实测结果 | 派生结论 |
|---|---|
| 登记端点就是 JSON 且关键词能过滤 | 简单：直接用该端点写适配器 |
| 自动探到 JSON 接口 | 简单：按该接口写适配器（过滤参数待验） |
| 有 OpenAPI / api-catalog 描述 | 简单：按描述实现取数函数 |
| llms.txt 里给的数据端点能取到含关键词的内容 | 简单：用该端点取数并按其格式解析 |
| 只有 llms.txt，没有可用数据端点 | 中等：读 llms.txt 找接口或静态数据集 |
| 登记入口就是 403（或全部探测都 403） | 中等：走浏览器层 + 当日缓存 |
| 域名连不上 | 阻塞：先确认站点是否还活着 |
| 登记路径 404 | 难：重新定位入口（可能不是 skill 源） |
| 只有静态页可达 | 难：写该站专用 HTML 解析器 |

**优先级：已人工核实的手写结论 > 自动判定 > 未核实的手写结论。** 页面「为什么还没接」折叠块最后一列会显示这次探测的证据（如 `llms.txt 200`、`自动发现 JSON：…/api/v1/skills`），手写结论与自动判定不一致时能直接看出来。

> 注意：`--sources` 会多发一批探测请求（每个站约 7–20 个），不可达的站每个最多等 7 秒；整轮发现通常 1–3 分钟。日常检索不受影响。

### 关键词选优与 `--kw-pick`

脚本按「命中需求核心词 + 词数宽窄 + 需求原文命中 + 组间重叠」给每组关键词打分并自动选最优组。**这个评分只是参考**——它衡量的是「关键词与需求原文字面重合度」，不是「哪组结果更对」。

需求原文里如果先写了某个英文关键词（例：`找自媒体选赛道的 skill（niche finder）`），包含它的组会额外加分；反过来，用纯中文描述需求时，所有组都会因为「需求原文里出现」这条拿不到分，相对差距会被放大。

```bash
# 手动指定选中组：按组 id 或关键词匹配，忽略大小写
node scripts/skill-scan.mjs --kw-file keywords.json --kw-pick "social media niche" --audit ...
```

- 匹配不到会打印警告并回退到评分自动选优；
- 选中组决定**浏览器层跑哪组关键词**（最贵的一步，3 个 SPA 站点），以及清单文档与结果页上「选中」标记；
- 其余组仍会跑 API 层检索，备选切换不受影响。

> 判断依据不够时，先看各组实际命中数与「有第三方评分」的条数（清单文档「各组实际命中」表），再决定用 `--kw-pick` 指定哪组。

### 关键词确认（`--kw-confirm`）

检索前先把候选关键词给用户看，确认或调整之后才开始搜：

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --kw-confirm
```

这一步**只分析、不检索**。产出两样东西：

1. **候选表**（终端打印）：组 / 关键词 / 补充词 / 命中核心词 / 分析分 / 结论（选中还是备选），表后附「每组推荐理由」清单——**每一组都带理由**，理由 = 关键词文件里的人工说明（`note`「这组想召回什么」）+ 逐条评分理由（命中核心词、词数宽窄、需求原文命中、组间重叠、模型先验分）；
2. **待确认 JSON**（默认 `keywords.待确认.json`）：结构与输入的 `keywords.json` 兼容，每组附 `分析分` / `结论` / `分析理由`；用户可以直接改 `label`、`terms`、增删组，改完用 `--kw-file` 指回这个文件重跑（先验分 `score` 会保留）。

| 环境 | 行为 |
|---|---|
| 交互终端（用户在终端里跑） | 现场问：回车 = 用推荐组直接检索；`g1,g3` = 只搜这几组（第一个当主关键词）；`!新关键词` 或直接写关键词 = 加一组（最多加 3 组）；`q` = 放弃不检索 |
| 无交互终端（agent / 后台 / 管道） | 打印候选表与待确认 JSON 路径后**停下，不检索**；把候选表给用户确认，确认后用待确认 JSON 重跑 |

**两阶段重跑**（agent 环境的标准用法）：

```bash
# 阶段一：只分析，拿到候选表
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --kw-confirm

# 阶段二：用户确认（或改完待确认 JSON）之后才检索
node scripts/skill-scan.mjs --kw-file keywords.待确认.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

用户在阶段一之后说「用 social media niche 那组」→ 阶段二加 `--kw-pick "social media niche"`；用户说「加一组 xxx」→ 阶段一在终端里用 `!xxx`，或在待确认 JSON 里直接加一组。

> `--kw-plan` 是更轻的版本（只分析、只打印表、不落待确认 JSON）；`--kw-confirm` 是带确认环节的版本。

### 中文增强源与网页搜索兜底

关键词组里**带中文**时，脚本自动多跑两条路（英文需求零额外开销、零额外 GitHub 配额）：

| 路径 | 做什么 | 命中条目的去向 |
|---|---|---|
| **GitHub 仓库搜索（中文）** | `api.github.com/search/repositories?q=<中文关键词>` → 命中的仓库再用 `git/trees` 找 SKILL.md → 推出真实 skill slug | **进五家审计 + 口碑 + TOP10 排名**（中文命名的 skill 因此能被排上） |
| **中文社区线索** | CSDN 文章搜索 / B站视频搜索 / 少数派·HelloGitHub·阮一峰 RSS | 只作**线索**（页面的「中文社区线索」折叠块），**不参与评分** |

- GitHub 未认证只有 60 次/小时，口碑层也要用，所以中文增强有独立预算（每次运行 20 次）：用完就在日志里写明「本次 GitHub 调用预算用尽，中文仓库搜索跳过」；
- 拿不到的源（搜狗微信 / 知乎 / V2EX / Gitee）与实测口径见 `chinese-sources.md`；
- 长尾需求用网页搜索兜底：

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --extra-candidates 网页搜索候选.json --audit ...
```

```json
[
  { "name": "md2wechat", "repo": "geekjourneyx/md2wechat-skill", "desc": "Markdown 转微信公众号 HTML" }
]
```

### 按需检索模式（`--serve`）

多关键词运行时，**默认会把每组关键词都搜一遍**（8 组 ≈ 8 倍的 API 请求与时间）。`--serve` 改成按需：

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --audit --html 推荐页.html --serve
```

| 行为 | 说明 |
|---|---|
| 首屏 | **只检索最佳组**（含浏览器层 + 五家审计 + 口碑），其余组显示「未检索 · 点击后按需检索」 |
| 点击其它组 | 页面显示「正在检索「xxx」…」的转圈提示；服务端实时跑这组的 API 层 + 审计 + 口碑，回填该组结果 |
| 缓存 | 检索过的组再点一次直接返回（毫秒级）；同一组并发点多次只跑一次 |
| 同步刷新 | 「其余带安全分的技能」「待补安全评分」两张全局表与侧栏计数随已加载的组一起更新 |
| 服务 | 只监听 `127.0.0.1`（不对外暴露），默认端口 8977，`--serve 9000` 可改；端口被占用会自动往后找（8977→8978…，最多 10 个）并在日志里说明；Ctrl+C 停止 |
| 页面 | 从 `http://127.0.0.1:<端口>/` 打开（不是 `file://`——按需检索需要服务在跑；端口换了你按日志里的实际地址打开） |

不带 `--serve` 时行为不变：所有组都检索一遍，页面是纯静态单文件，双击就能打开。

> 审计与口碑结果在服务进程内跨组复用（同一仓库不重复请求 GitHub / skills.sh 审计 API）。

### 退出机制（移除与剪枝）

清单不能只增不减。每轮登记都会把结果写进探活历史（保留最近 5 轮），据此自动判生命周期：

| 状态 | 触发条件 | 含义 |
|---|---|---|
| 正常 | 最近一轮取到了东西 | 继续留着 |
| 疑似失效 | 连续 2 轮探活失败 | 先观察一轮 |
| 建议移除 | 连续 3 轮探活失败 | 该删了 |
| 不稳定 | 最近的轮次里时好时坏 | 站点在抽风，接入要加缓存与降级 |

两种命令：

```bash
# 只看建议：连续失败的源 + 建议动作（不删任何东西）
node scripts/skill-scan.mjs --sources-prune

# 移除一个源：同时删掉 registry 条目与候选清单里的同名条目，避免下一轮复活
node scripts/skill-scan.mjs --sources-drop "OpenClaw Directory"
```

- `--sources-drop` 会在包内 `references/source-candidates.json` 与工作目录的 `sources-candidates.json` 里同步删除同名条目；两个文件都没有该条目时只删 registry。
- **不会自动删除任何源**：判定只给建议，删除永远是显式动作——避免把「今天抽风」的站误删。
- 「不是 skill 源」这类判断也要用 `--sources-drop` 手动清（例如 OpenClaw Directory 实测是指南/博客站，没有 /skills 列表页）。
- 已接入的源（BUILTIN_SOURCES）不在候选流程里；某个已接入源失效时，先在页面「数据源新鲜度」里看到，再用适配器里的降级逻辑处理。
- 生命周期状态会出现在：结果页「数据源清单」折叠块（源名后的标签）、`--sources-check` 输出、`registry-snapshot.md` 的「生命周期」列。

## 多关键词模式（`--kw-file`）

关键词文件格式（也可参考包内 `examples/keywords.example.json`）：

```json
{
  "requirement": "<需求一句话>",
  "core": ["upwork"],
  "groups": [
    { "id": "g1", "label": "upwork proposal", "terms": ["upwork", "proposal"], "note": "<召回意图>" },
    { "id": "g2", "label": "freelance", "terms": [], "note": "..." }
  ]
}
```

- 每一组单独跑一遍 API 层检索；**被选中（最优）的那组额外跑浏览器层**；
- 分析口径（基础分 40）：命中需求核心词 +30 / 未命中 −10；词数 2 个 +20、3 个 +16、≥4 个 +8、1 个 +6（过宽）；需求原文里出现该词每个 +8（最多 +16）；泛化词（`ai`/`tool`/`best`/`generator` 等）每个 −12（最多 −24）；过窄词（≥18 字符或含数字）−15；与最相似其它组词重叠 −20×重叠率；比别的组更宽（自己的词是别的组的子集）−12；
- `groups[].score` 是模型先验分（0–100），按 30% 权重并入最终分；几组静态分接近时用它拉开差距；
- 审计与口碑对**合并后的候选集**只做一次，所以切换关键词时分数保持一致；
- 关键词清单文档包含：需求、**每组推荐理由**（人工说明 + 逐条评分理由）、分析表、选中的组、备选组、各组实际命中数、复现命令；
- 结果页（HTML）顶部有关键词切换器，切换即换一组结果；每组带「用这组关键词完整重搜」的命令；「重新生成关键词」面板说明要改关键词文件后重跑（静态页无法自己调用模型）。

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --open
```

`--open` 失败（没关联默认浏览器）不影响主流程，日志会提示手动打开的路径。

## 产出文件（按关键词命名，例 `upwork`）

| 文件 | 内容 | 生成方式 |
|---|---|---|
| `scan-<kw>.md` | 全量：各源表格 + 推荐分档 + 安全评测 + 综合推荐 | `--md` |
| `scan-<kw>.json` | 同上结构化：`sources / browser / curated / audit / reputation` | `--json` |
| `<kw>-综合推荐.html` | 可视化网页（TOP10 卡片 + 排名表 + 待补清单 + 评分口径） | `--html` |
| `<kw>-curated.md` | 只含推荐分档 + 安全评测 + 综合推荐 | `--curate --md` |

`reputation` 字段里每条含：`securityScore / grade / reasons / providers`（五家各自的判定）、`reputationScore`、`combined`、`desc`（原文）与 `descZh`（中文译文）。

## 结构化输出（`--out-dir`）

加了 `--out-dir <目录>` 后，**同一个关键词的产物放进同一个文件夹，每个关键词各存一份**：

```
<目录>/
├── 索引.md            # 一览：每个关键词文件夹、命中数、里面有什么
├── 关键词清单.md       # 全部组的分析（词数 / 核心词命中 / 重叠 / 分析分）与命中统计
├── 推荐页.html         # 总览页（带关键词切换器，等同 --html 的内容）
├── 扫描结果.md         # 合并版文本结果（等同 --md）
├── 结果.json           # 合并版结构化数据（等同 --json）
├── upwork proposal/    # ← 每个关键词一个文件夹，名字取关键词
│   ├── 关键词.md       # 这组关键词、分析理由、各源命中数、复现命令
│   ├── 推荐页.html     # 这组关键词的独立结果页（单页，无切换器）
│   ├── 扫描结果.md     # 这组关键词的分档 / 安全评测 / 综合推荐
│   └── 结果.json       # 这组关键词的结构化数据（只含该组）
├── upwork job/
└── …
```

要点：

- 每组的推荐页是**独立页**：标题、TOP10、其余、待补安全评分都只属于这一组关键词，不会混别的组；
- 每组的结果是按该组命中项从合并结果里裁出来的（审计与口碑数据共用一次拉取，不重复请求）；
- 单独重跑某一组：`node scripts/skill-scan.mjs "upwork proposal" --audit --out-dir <目录>/upwork-proposal`；
- 已经跑过一次、只想改目录结构：加 `--render <结果.json> --out-dir <目录>`，**不重新检索**；
- 目录名由关键词生成（保留中英文，其余压成短横线），同一次运行里若两组关键词同名会互相覆盖，改关键词或改目录名即可。

## 结论区块（`--conclusion`）

模型在第 4 步的综合判断不要只写在聊天里，落成 markdown 文件传进来：

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --conclusion 结论.md --open
```

- 渲染位置：页面顶部、「搜索关键词」之前（总览页与每个关键词的独立页都会有）；
- 支持的 Markdown：`###` 小标题、`-`/`1.` 列表、表格、`**加粗**`、`` `代码` ``、`[文字](链接)`、`---` 分隔线；
- 同时写进 `扫描结果.md`（各关键词分组页里也有一份）与 `结果.json` 的 `conclusion` 字段；
- 结论是「模型综合判断」，页面会明确标注它不是评分——评分只反映安全与口碑，不代表贴合需求。

## 功能描述翻译

推荐页上的功能描述要显示中文。翻译走三级：

1. **本地词典**（`~/.cache/skill-scan/zh-dict.json`）：键是英文原文，命中直接用，不再请求；
2. **MyMemory**（主）：免鉴权，有每日免费额度，用尽会返回 429 与警告文案；
3. **Google gtx**（备）：部分网络不通，通则用，不通则跳过。

译好的译文自动写进词典（去重），所以同一个 skill 的描述只翻一次。渲染页面时也会回查词典——**即使这一轮翻译失败，只要词典里有译文，页面照样显示中文**。

**翻译失败要如实标出来**：页面「本次运行消耗 → 描述翻译」会写明「MyMemory 今日免费翻译额度已用尽 / 失败 N 条（保持英文原文）」，不会静默塞一堆英文。

额度用尽时的处理（由模型做）：

```bash
# 1) 把译文写成 JSON（键是英文原文，值是中文）
node scripts/skill-scan.mjs --dict-file 我的译文.json
# 2) 重渲染（不重检索），页面与 md 立刻变中文
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --conclusion 结论.md --open
```

词典键要跟英文原文**完全一致**（含尾部空格）；脚本查找时会同时试原始串与 trim 过的串。

## 数据源新鲜度检查（检索前自动跑）

每次检索前先看各数据源的数据有多旧，超过阈值（默认 7 天，`--fresh-days` 可调）的本地快照会**自动重新拉取**：

| 数据源 | 取数方式 | 过期规则 |
|---|---|---|
| skills.sh / ClawHub 搜索 API | 实时 | 每次检索都联网，没有过期问题 |
| KillerSkills | 实时 | 同上（本次实测页面无响应时会在表里标出） |
| Linkly 跨源 CSV | 本地快照 | 数据日期距今超过阈值 → 重新拉取最新快照；拉取失败则沿用旧快照并在页面标注 |
| GitHub 仓库信息 / 目录树 / SKILL.md 描述 | 本地缓存 | 缓存 12–24 小时，过期自动重取 |
| ClawHub 站内统计 / SkillsReview 评价 | 本地缓存 | 缓存 12 小时，过期自动重取 |

结果会出现在：控制台日志、关键词清单文档的「数据源新鲜度」一节、结果页的「数据源新鲜度」区块、JSON 的 `freshness` 字段。

只看状态不检索：`node scripts/skill-scan.mjs --fresh-check`。

## 本次运行消耗（页面上有）

结果页底部有「本次运行消耗」区块，内容：

| 指标 | 来源 | 说明 |
|---|---|---|
| 总耗时 + 分阶段耗时 | 脚本实测 | 关键词分析 / 每组检索 / 浏览器层 / 安全评测 / 人工评价 |
| 网络请求数、失败数 | 脚本实测 | 每次 HTTP 请求计数 |
| 缓存命中 / 未命中 | 脚本实测 | `~/.cache/skill-scan/` 命中情况 |
| 翻译调用次数 | 脚本实测 | MyMemory 公共接口，不消耗 LLM token |
| 模型 token | `--usage` 传入 | 脚本自身不调用 LLM，token 由运行时统计后传入 |

结果页只有**左侧固定导航栏**（宽度 ≥1181px 显示，窄屏自动隐藏）：按区块列出目录与条目数，滚动时自动高亮当前区块。顶部的横排导航栏已移除（与侧栏重复）。

`--usage` 文件格式：

```json
{ "total": 12345, "input": 8000, "output": 4345, "model": "MiniMax-M3.1-Flash", "source": "账号 Token Plan 日计数增量" }
```

补 token 后刷新页面（不重跑检索）：

```bash
node scripts/skill-scan.mjs --render scan.json --html 推荐页.html --usage usage.json --open
```

## 新增的检索源

| 源 | 取数方式 | 覆盖类别 | 说明 |
|---|---|---|---|
| skillmd | JSON API（`/api/search?q=`） | 热门 / 人工评价 / 第三方打分 | 一个站覆盖三类：安装量、社区评分、AI 审计判定（`verdict` 映射为统一风险位，参与安全分） |
| claudeskills.club 榜单 | 静态 HTML（`/leaderboard`） | 热门 | 全站安装量总榜，每日重建；**不支持关键词过滤**，只在关键词命中总榜时有条目 |

未接入但已登记的站（oathe.ai、ModelsAtlas、skillpi.com、agentskills.cv、skillsafe.ai、skill-signal.org、suedeai.directory、skillselion.com、verified-skill.com、tessl.ai、skillbay.sh）见结果页「数据源清单」。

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
