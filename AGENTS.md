# AGENTS.md

`nell-skill-recommend` —— 把「我想找 XXX 相关的 skill」变成 **TOP10 推荐 + 全量结果入口**。搜索、打分、渲染全在包内一个 Node 脚本里，技能说明在 `SKILL.md`。

## 硬规则（这几条是踩过坑之后写下来的，别再违反）

1. **改 `scripts/skill-scan.mjs` 前先查重名**。这是单文件 4000+ 行脚本，顶层重名会直接 `SyntaxError: Identifier 'x' has already been declared`。新顶层名字先用 `grep -n "function <名字>\|const <名字>\|let <名字>"` 查一遍；确实要同名就加前缀。
2. **每改一次就跑 `node --check scripts/skill-scan.mjs`**，不通过不继续下一步。
3. **写文件用 `write` 工具，不要用 heredoc**（`cat > f <<EOF`）。含中文或长文本的 heredoc 在传输中会被破坏，出现过命令内容整体丢失、只剩提示文本的情况。
4. **长任务先落盘再看**：`> /tmp/run.log 2>&1` 然后 `tail` 文件；**不要**把长命令接到 `| tail`（会缓冲到结束才输出，中途看不到进度、像卡死）。后台任务用 `run_in_background` + `task_output`。
5. **改完脚本的固定四步，一步都不能省**：① 同步安装副本 ② 重建 `.skill` 分发包 ③ 跑 `bash scripts/preflight.sh` ④ 提交并推送。
6. **GitHub API 未认证只有 60 次/小时**。新增 GitHub 调用必须限流 + 走缓存（`~/.cache/skill-scan/`，树结构缓存 24 小时）。
7. **新数据源先实测再写进包**：用 `curl` 实际打一遍，记下 HTTP 码与返回结构；抓不到的源只在 `references/` 里如实写「拿不到 + 为什么」，不要写进检索管线。
8. **中文增强源只在关键词组含中文时启用**（`hasCJK`），英文需求零额外请求、零额外 GitHub 配额。
9. **不往用户机器装任何软件**（不 `pip install`、不装 CLI）；缺依赖就报告缺什么，让用户决定。
10. **两份文件不许改**：`references/skill-数据源.md`（用户手写笔记，内容一字不改）与 `references/registry-snapshot.md` 留在包内，只在 `SKILL.md` 留指针。
11. **任何搜索需求都先体检再生成关键词**：`node scripts/skill-scan.mjs --need-check "<需求原话>"`，分数 < 80 就给用户 2–3 条具体修改建议 + 需求模板并迭代，≥ 80 后**先把需求文本和「关键词方向预览」给用户确认，不要直接生成关键词**；确认后才生成关键词组（评分表见 `references/requirement-check.md`）。别跳过直接搜。

## 评分与数据口径（改代码时不能改的语义）

- 综合分 = 安全分 × 0.6 + 口碑分 × 0.4；安全分来自 skills.sh 五家审计。
- 没有第三方安全分 → 标「待补安全评分」，**不参与排名**，也不下载源码补分。
- 不同源结论冲突 → 保留分歧、按严重度取最差，不做平均。
- token 用量：账号 Token Plan 日计数不是实时的，脚本测不到本次增量 → 如实写「本次消耗未测到」+ 账号累计参考值。
- 中文社区里的文章 / 视频只是**线索**（没有可审计的 skill 仓库，不参与评分）；带 GitHub 仓库的会解析出真实 skill slug，转成正常候选送审计。

## 常用命令

```bash
# 自检（语法 + 重复顶层声明 + 安装副本一致性 + 官方 lint）
bash scripts/preflight.sh

# 官方技能校验（纯 Node，无需装包）
node ~/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js nell-skill-recommend

# 关键词先确认再检索（只分析不检索）
node scripts/skill-scan.mjs --kw-file k.json --kw-doc k.md --kw-confirm

# 完整流程（审计 + 口碑 + 页面 + 结构化输出）
node scripts/skill-scan.mjs --kw-file k.json --kw-doc k.md --kw-pick "<关键词>" --audit \
  --md scan.md --json scan.json --html 推荐页.html --out-dir 结果目录 --open

# 按需检索（首屏只搜最佳组，其余点一下才搜）
node scripts/skill-scan.mjs --kw-file k.json --audit --html 推荐页.html --serve

# 重建分发包 + 同步安装副本
rm -f nell-skill-recommend.skill && zip -r -X nell-skill-recommend.skill nell-skill-recommend \
  -x "nell-skill-recommend/evals/*" "nell-skill-recommend/README.md" "*/.DS_Store"
cp -r nell-skill-recommend/. ../.minimax/skills/nell-skill-recommend/
```

## 目录

- `nell-skill-recommend/SKILL.md` — 技能说明（agent 读的那份）
- `nell-skill-recommend/scripts/skill-scan.mjs` — 全部逻辑：检索 / 分档 / 审计 / 口碑 / 翻译 / 页面渲染 / `--serve` 本地服务
- `nell-skill-recommend/references/` — 数据源清单、评分口径、流程、中文源实测记录
- `nell-skill-recommend/evals/evals.json` — 4 个触发用例（**至今没跑过**）
- `scripts/preflight.sh` — 自检脚本
- `nell-skill-recommend.skill` — 分发包（zip，提交进仓库）

## 提交约定

- 分支直接用 `main`；提交信息用 conventional commits（`feat:` / `fix:` / `docs:` / `refactor:`）。
- 改完脚本 → preflight 通过 → 提交 → **推送**（用户已要求保持 GitHub 与本地同步）。
- `skill-数据源.md` 与 `registry-snapshot.md` 属于用户明确要求留在包内的文件，不要因为「瘦身」建议删掉。
