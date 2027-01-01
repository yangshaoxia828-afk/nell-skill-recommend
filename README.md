# Nell skill 推荐（nell-skill-recommend）

**说一句「我想找 XX 相关的 skill」，它在已接入的 skill 源里翻一圈，按「安全分 + 口碑分」排出 TOP10，再给你一张能点开的结果页。**

装好之后你不用碰任何命令——在 MCode 里说一句话就行。

![结果页首屏：左边是目录，右边是结论](docs/screenshot-top.png)

## 三步上手

**1. 放进技能目录**（需要 MCode 桌面端；不需要装任何软件）

```bash
cp -R nell-skill-recommend ~/.minimax/skills/
```

**2. 对 MCode 说一句话**，比如：

```
帮我找公众号个人账号定位相关的 skill
```

**3. 看结果**。它会先跟你确认需求、再确认关键词，然后才去搜；搜完自动打开结果页。

## 它跟普通搜索不一样的地方：先确认，再搜

普通搜索是一句话直接出结果，搜偏了只能重来。这个技能有三道闸：

| 闸门 | 它在做什么 | 谁说了算 |
|---|---|---|
| **① 需求体检** | 给需求打 0–100 分（平台 20 / 阶段 20 / 角色 10 / 产出物 15 / 排除项 15 / 语言 10 / 目标 10）；不满 80 分就给具体修改建议 + 一份需求模板 | 你填完/确认才往下走 |
| **② 关键词确认** | 生成 3–8 组候选关键词（每组带推荐理由），先给你看，只分析不检索 | 你选主关键词、或直接改词 |
| **③ 检索** | 逐组搜、送五家安全审计、算口碑分、出 TOP10 + 结论文档 | 跑完自动打开结果页 |

需求越长越具体，它给的关键词越准。照着模板填就行：

```
我是 <个人博主 / 代运营团队 / 品牌方>，
主做 <小红书 / 公众号 / 抖音 / YouTube / 全平台>，
现在要 <选赛道 / 人设定位 / 内容选题 / 竞品调研>；
找能帮我做 <赛道调研 / 需求验证 / 竞品对比> 的 skill；
不要 <内容生成 / 排版发布 / 采集 RPA>；
语言：<中文优先 / 英文优先 / 中英文都收>；
最后要能 <选出 3 个候选赛道>。
```

一句话里带上这些信息，召回更准：

- **平台 / 领域**：小红书、公众号、抖音、YouTube、upwork、简历……
- **你的角色**：个人博主还是代运营团队（关键词完全不同）
- **任务阶段**：选赛道 → 定位 → 选题 → 竞品调研
- **不要什么**：内容生成、排版发布、采集 RPA
- **语言**：中文优先 / 英文优先 / 中英文都收

## 它给你什么

**结果页**（自动打开的网页），左侧是目录，从上到下依次是：

1. **结论**——一段人话判断：TOP10 里哪些真值得装、哪些是噪声、怎么组合用（这是模型写的，不是评分表给的）
2. **搜索关键词**——点一下切换另一组关键词的结果；每组下面有「推荐理由」

   ![关键词切换器](docs/screenshot-keywords.png)

3. **TOP10 推荐**——每条带综合分 / 安全分 / 口碑分 / 中文功能说明 / GitHub 地址
4. **其余带安全分的技能**——第 11 名往后
5. **待补安全评分**——功能对得上、但没有第三方安全分的（不参与排名）
6. **评分口径**、**数据源新鲜度**、**数据源清单**、**本次运行消耗**

**文件**（都在你指定的输出目录）：

| 文件 | 是什么 |
|---|---|
| `推荐页.html` | 上面那个网页，单文件离线可开 |
| `扫描结果.md` | 全量原始结果（含被剔除的条目） |
| `结果.json` | 结构化数据 |
| `关键词清单.md` | 每组关键词的得分与推荐理由、命中统计 |
| `结论.md` | 模型综合判断的原文 |
| `索引.md` | 每个关键词一个文件夹的入口（用了 `--out-dir` 时） |

## 先看懂 5 个词

| 词 | 意思 |
|---|---|
| **skill** | 一个可安装的技能包（一个文件夹，里面有 `SKILL.md`） |
| **安全分** | 来自 skills.sh 的五家审计（Gen / Socket / Snyk / Runlayer / ZeroLeaks），100 分起按最差等级扣分 |
| **口碑分** | GitHub 星标 + fork + ClawHub 星标与评论 + SkillsReview 评价数，0–100 |
| **综合分** | **安全分 × 0.6 + 口碑分 × 0.4**，TOP10 就按它排 |
| **待补安全评分** | 没有第三方安全分的技能——不下载源码自评，**不参与排名**，单独列出来让你自己看 |

## 它不做什么

- 不会替你装任何 skill（装不装你决定）
- 不会下载源码做自评
- 不会绕过 GitHub API 限流
- 不会为了跑这个流程往你机器上装任何软件

## 常见问题

| 现象 | 原因与做法 |
|---|---|
| 报找不到 playwright | 脚本需要全局 playwright；把全局 node_modules 路径写进环境变量 `SKILL_SCAN_NODE_MODULES` |
| GitHub API 限流（60 次/小时） | 设 `GITHUB_TOKEN` 提到 5000 次/小时；或等一小时重置。脚本会先读缓存，限流时口碑分会缺一行提示，不会整轮崩 |
| 第一次特别慢 | 首次要建缓存（`~/.cache/skill-scan/`），之后会快很多 |
| 命令行跑超过 60 秒 | 正常，会自动转后台，等完成通知即可，不要重复启动 |
| 中文搜索结果少 | 中文 skill 生态本身就少；关键词组带中文时会自动加 GitHub 中文仓库搜索 + CSDN / B站 / 中文社区线索（见下）。详见「缺点与限制」 |
| 搜不到 / 结果都不对 | 先换词或放宽约束；还不行就直接问 **DeepSeek** 这类大模型要候选，写进 `--extra-candidates` 喂回来审计 |
| 为什么有的分组搜不到结果 | 该组关键词太窄或太泛；改关键词（第 ② 道闸就能改）比重新跑更快 |

## 安装

```bash
# 项目级（仅当前项目可用）
cp -R nell-skill-recommend <项目>/.minimax/skills/

# 全局（所有项目可用）
cp -R nell-skill-recommend ~/.minimax/skills/
```

也可以下载仓库根目录的 `nell-skill-recommend.skill` 分发包，解压后把里面的 `nell-skill-recommend/` 放进技能目录。
**只复制 `nell-skill-recommend/` 这一层**（仓库根的 README 不用带）。

### 依赖

- Node 18+（脚本用内置 `fetch`）
- 全局安装的 playwright（脚本用 `createRequire` 引用，默认路径 `/opt/homebrew/lib/node_modules/`，可用 `SKILL_SCAN_NODE_MODULES` 覆盖）
- 可选：`GITHUB_TOKEN`（GitHub 配额 60 → 5000 次/小时，**中文仓库搜索需要它**）

不用 `npm install`。Windows 用户看 `nell-skill-recommend/references/windows.md`。

## 进阶：直接跑脚本（给会用命令行的人）

### 1. 体检需求

```bash
node scripts/skill-scan.mjs --need-check "<需求原话>"
```

打分 + 缺口建议 + 需求模板 + 关键词方向预览；只打分不检索。**≥80 分再往下走。**

### 2. 生成关键词并确认（只分析不检索）

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --kw-confirm
```

打印候选表（每组带推荐理由）并写一份可编辑的 `keywords.待确认.json`。终端里是交互确认（回车=用推荐，`g1,g3`=只搜这几组，`!新词`=加一组，`q`=放弃）；没有交互终端时它会停下，等你确认后重跑。

### 3. 完整检索

```bash
node scripts/skill-scan.mjs --kw-file keywords.待确认.json --kw-doc keywords.md \
  --kw-pick "公众号 定位" --audit \
  --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

- `--audit` 必加：没有它就没有分档、五家审计、口碑与 TOP10
- `--open` 必加：跑完自动打开结果页
- `--kw-pick "<关键词>"`：手动指定主关键词（决定浏览器层跑哪组）
- `--serve`：按需检索——首屏只搜最佳组，其余组在页面上点一下才搜（省 7/8 请求）
- `--extra-candidates 网页搜索候选.json`：网页搜索兜底候选，能定位到 GitHub 仓库的进审计与排名
- 其余选项见 `nell-skill-recommend/references/script-usage.md`

### 中文需求

关键词组带中文时自动多跑两条路（英文需求零额外开销）：

- **GitHub 仓库搜索（中文 query）** → 解析仓库里的 `SKILL.md` 得到真实 skill slug → 送审计 → **能进 TOP10**
- **中文社区线索**（CSDN 文章 / B站视频 / 少数派·HelloGitHub·阮一峰 RSS）→ 只作线索，不参与评分

实测记录（含搜狗微信 / 知乎 / V2EX / Gitee 为什么拿不到）见 `nell-skill-recommend/references/chinese-sources.md`。

### 数据源

已接入 12 个源（skills.sh / ClawHub / KillerSkills / Linkly / skillmd / claudeskills.club / GitHub / SkillsReview / 五家审计 / LobeHub / TopRank / Skill Leaderboard）+ 中文增强源。
「数据源发现」是独立步骤，一周跑一次，见 `nell-skill-recommend/references/data-source-discovery.md`。

## 目录结构

```
skill-recommend/                       ← 本仓库（GitHub 仓库根）
├── README.md                          本文件（人类看的）
├── LICENSE                            MIT
├── nell-skill-recommend.skill         可分发 zip 包
├── docs/                              本 README 用的截图
└── nell-skill-recommend/              ← skill 包本体（官方 lint 针对这一层）
    ├── SKILL.md                       技能主文件（给 AI 读的流程）
    ├── examples/keywords.example.json 关键词组文件示例
    ├── references/                    13 份文档：流程 / 评分口径 / 选项 / 需求体检 / 中文源 / 数据源 / Windows 等
    ├── scripts/skill-scan.mjs         全部逻辑：搜索 + 审计 + 口碑 + 渲染 + 本地服务
    └── evals/evals.json               4 个触发用例（未跑过）
```

## 评分口径

- 安全分 = 100 起，按五家审计最差等级扣分（critical −45 / high −30 / medium −12 / low −3）
- 口碑分 = GitHub 星标（≤40）+ fork（≤20）+ ClawHub 星标（≤15）+ 评论（≤15）+ SkillsReview 评价数（≤10）
- 综合分 = 安全分 × 0.6 + 口碑分 × 0.4
- 没有第三方安全分 → 标「待补安全评分」，不参与排名，不下载源码补分
- 不同源结论冲突 → 保留分歧、按严重度取最差，不做平均

详见 `nell-skill-recommend/references/scoring.md`。

## 缺点与限制（先把话说清楚）

- **不是全量索引，不能"筛选全部 skill"**：只覆盖已接入的源（skills.sh / ClawHub / skillmd / GitHub / 浏览器层 3 个站 / 中文源），没接入的站搜不到；每个源自己还有取数上限（skills.sh 取前 28–40 条、GitHub 搜索每页 10 条…）。**"搜不到" ≠ "不存在"**。
- **中文生态不够友好**：中文命名的 skill 本身少；中文增强源能用的只有 GitHub 中文仓库搜索（需 `GITHUB_TOKEN`，否则 60 次/小时会被限流）+ CSDN / B站 / 中文社区 RSS 三条线索线，搜狗微信、知乎、V2EX、Gitee 都拿不到（原因见 `references/chinese-sources.md`）。中文关键词在英文源里也只能靠字面命中。
- **分数只说明"安全 + 口碑"，不说明"适合你"**：综合分 = 安全 × 0.6 + 口碑 × 0.4，看的是审计结果和社区热度，**不代表功能贴合你的需求**；没有第三方安全分的（标「待补安全评分」）不参与排名，也不下载源码自评。
- **找不到的时候，直接问大模型**：换词、放宽约束之后还没有，就用 **DeepSeek / ChatGPT 这类大模型**直接问——让它给候选清单，再写进 `--extra-candidates` 喂回来（有 GitHub 仓库的会解析出真实 slug、进审计与排名；没仓库的只作线索）。这比硬拼关键词更快。
- **限流与依赖**：GitHub 未认证 60 次/小时（`GITHUB_TOKEN` 可提到 5000），限流时口碑分会缺并标注；ClawHub 站内评论正文拿不到（公开 API 只有计数）；首次运行要建缓存（`~/.cache/skill-scan/`），之后更快。

### 它更像一个「扫描器」

**角色定位：动手做 skill 之前，先扫一遍。**

- 想看「这件事有没有人做过 / 做到什么程度 / 值不值得做」→ 用它扫；搜不到、或只搜到几条烂的，说明可能有空位；
- 想「找个现成的直接用」→ 也行，但先看结论区的判断（TOP10 里哪些是字面命中噪声）；
- 它不是「造 skill」的工具（造 skill 用 `skill-creator`），也不是「装 skill」的工具（安装命令它会给，装不装你决定）。

## 命名说明（开发者看）

技能包目录名与 frontmatter `name` 都用 `nell-skill-recommend`（小写 kebab-case）。原因：官方校验器有三条硬规则——`name` 必须小写 kebab-case、必须等于目录名、skill 目录内不允许出现 `README.md`。

校验命令：

```bash
node ~/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js nell-skill-recommend
```

## 许可

MIT，见 [`LICENSE`](LICENSE)。
