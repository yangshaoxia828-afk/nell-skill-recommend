# 完整四步流程

```
需求
 └─ 1 需求分析（必要时补问） → 需求卡
       └─ 2 生成关键词组合（3–8 组）→ 写成关键词文件 → 脚本分析选出最优组 → 清单文档
             └─ 3 脚本执行（--kw-file --audit） → 各组原始结果 + 分档 + 审计 + 口碑
                   └─ 4 综合分析 → TOP10 推荐 + 可切换关键词的结果页 + 其它结果入口
```

## 第 1 步：需求分析与补问

拆解维度、需求卡模板与补问规则见 `SKILL.md`。核心是：**只在答案会改变关键词或筛选标准时提问**，最多 3 题，用户没答就按假设推进并写明假设。

## 第 2 步：生成关键词组合 → 落文件 → 分析

核心词 × 场景词 × 同义词/平台别名，3–8 组，外加 1 个宽泛词兜底。

写成 JSON 文件（`requirement` / `core` / `groups[]`，格式见 `examples/keywords.example.json`），交给脚本：

- 脚本分析每组：命中需求核心词、词数宽窄、需求原文是否出现该词、泛化词、组间重叠、是否比别的组更宽；
- 选出最优组 → 用它跑**完整**搜索（含浏览器层）；其余组跑 API 层检索，供结果页切换；
- 关键词清单文档（`--kw-doc`）落盘：需求、每组得分与理由、选中组、备选组、各组命中数、复现命令。

分析与复现命令细节见 `script-usage.md`。

## 第 2.5 步：数据源新鲜度检查（脚本自动做）

检索前脚本先检查各数据源的数据年龄，超过 `--fresh-days`（默认 7 天）的本地快照自动重新拉取；拉取失败则沿用旧快照并在页面标注。状态出现在日志、清单文档、结果页与 JSON 的 `freshness` 字段。

## 第 3 步：脚本执行

```bash
node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md \
  --audit --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open
```

单关键词的旧写法仍然可用：

```bash
bash scripts/run.sh <kw...> --audit --md scan-<kw>.md --json scan-<kw>.json --html <kw>-综合推荐.html
```

流水线、选项与产出见 `script-usage.md`。

## 第 4 步：综合分析 → TOP10

打分口径与硬规则见 `scoring.md`。输出结构固定为：需求卡 → 关键词表 → TOP10 表 → TOP10 明细 → 其它结果查看入口。

## 一页速查

```
1 需求 → 需求卡（缺信息就问，最多 3 个问题）
2 需求卡 → 3–8 组关键词 → 写 keywords.json → 脚本分析选出最优组并落清单文档
3 node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --audit --md ... --json ... --html ... --open
4 结果 → TOP10（安全 0.6 + 口碑 0.4）+ 结果页可切换关键词 + 全量入口文件
5 结果页已自动打开（--open）→ 直接在页面里看 / 继续追问
6 补 token：读账号 Token Plan 用量增量 → 写 usage.json → --render 刷新页面（不重跑检索）
```

## 其它结果查看入口

| 想看什么 | 去哪看 |
|---|---|
| 关键词清单与分析理由 | `keywords.md`（`--kw-doc` 输出） |
| 全量原始条目（4 源 + 3 浏览器站） | `scan.md` 前半部分 |
| 所有条目的结构化数据 | `scan.json`（含 `keywords` / `keywords_searched` / `curated` / `audit` / `reputation`） |
| 推荐分档（首选 / 补强 / 需自审 / Caution / 高危 / 噪声） | `scan.md` 的「最终推荐清单」段 |
| 安全评测逐条理由 | `scan.md` 的「安全评测」段 |
| 待补安全评分清单 | `scan.md` 的「人工评价与综合推荐」段末尾 |
| 可视化页面（带关键词切换器） | `推荐页.html` |
| 某个关键词单独的一份结果 | `--out-dir` 生成的 `<结果目录>/<关键词>/`（`推荐页.html`·`扫描结果.md`·`结果.json`·`关键词.md`） |
| 结果目录一览 | `--out-dir` 生成的 `索引.md` |
| 换一组关键词重搜 | 结果页每组自带命令，或 `node scripts/skill-scan.mjs "<关键词>" --audit --html 结果.html` |
| 重跑 | `node scripts/skill-scan.mjs --kw-file keywords.json --kw-doc keywords.md --audit --curate` |

## 当前状态

- 步骤 1、2 的**关键词生成**由模型（读本技能）完成；步骤 2 的**分析与选优**已脚本化；
- 步骤 3、4 由 `scripts/skill-scan.mjs` 实现（curate / audit / 口碑 / 翻译 / HTML / 关键词切换）。
