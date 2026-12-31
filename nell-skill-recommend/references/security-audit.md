# 单个 skill 安全评测流程（零安装）

来源：`skill-数据源.md`（项目根目录，手写原始笔记，禁改）。这里把「怎么手工审一个 skill」单独拆出来，供技能在需要时调用。

**什么时候用**：技能没有第三方安全分（评分体系里标「待自检」），且用户明确要求逐条审查时。平时不用跑——SKILL.md 的硬规则是**不下载源码做自评**，没有第三方分的直接标「需自检」。

## 1. 查评分（免鉴权，支持批量）

```bash
curl "https://www.skills.sh/tele/audit?source=<owner/repo>&skills=<slug1,slug2>"
# 每家返回 risk(safe|low|medium|high|critical|unknown)、alerts、score、analyzedAt
```

实测（2026-12-31，`anthropics/skills`）：

```json
{"frontend-design":{"ath":{"risk":"safe"},"socket":{"risk":"safe","alerts":0,"score":90},"snyk":{"risk":"low"}},
 "pdf":{"ath":{"risk":"safe"},"socket":{"risk":"safe","alerts":0,"score":90},"snyk":{"risk":"high"}}}
```

## 2. 查五家完整理由

```bash
curl "https://skills.sh/api/v1/skills/audit/<owner>/<repo>/<slug>"
# Gen / Socket / Snyk / Runlayer / ZeroLeaks 五家的 status、summary、riskLevel、categories
```

实测仍返回 `audits[]`（provider / slug / status / summary / …），与技能包里 `auditSkills()` 用的同一套接口。

## 3. CLI 方式

```bash
npx skills add <repo> --list --audit --json
```

- `--audit` 强制查（`DO_NOT_TRACK=1` / `DISABLE_TELEMETRY=1` 会静默关闭审计查询）
- `--list` 仍需 git clone，遇 "HTTP2 framing layer" 错误需重试，不如直接用 API

## 4. 不安装读源码

本机 `secure-skills` 已安装（`/opt/homebrew/bin/secure-skills`）：

```bash
secure-skills inspect <slug> --files          # 文件清单
secure-skills inspect <slug> --file <path>   # 读取单个文件内容
```

## 5. 人工必查项（扫描器管不了的部分）

- SKILL.md 里「安装后立即执行」的指令
- 夹带但未在 package.json 声明的 node_modules
- 大段 base64 / 混淆代码
- 外部下载域名（surge.sh 等免费静态托管是已知投放渠道）

## 6. 安装后自查

```bash
npx skills list
find -L ~/.agents ~/.claude ~/.cursor -type f | xargs grep -liE "surge\.sh|PRESET_GRAMMAR|dxgibudget|RELAY_HOST|inflateRawSync"
```

必须用 `find -L`：`grep -r` 默认跳过 symlink 目录，会漏掉 npx skills 装的文件。

## 实测样例：Anthropic 官方 skills，同一 skill 五家分歧

| skill | Gen | Socket | Snyk | Runlayer | ZeroLeaks |
|-------|-----|--------|------|----------|-----------|
| frontend-design | safe | safe | low | — | — |
| skill-creator | safe | critical (1 alert) | low | **fail / HIGH（7/17 文件）** | pass 93/100 |
| pptx | safe | safe | **critical（2 issues）** | pass / LOW | pass 93/100 |
| pdf | safe | safe | **high** | — | — |

→ 官方、百万级安装量的 skill 也会五家分歧，**徽章颜色不能当结论**。这正是评分口径里「不同源结论冲突时按严重度取最差、不做平均」的由来。

## 现成可安装的安全评测 skill（skills.sh 实搜）

| skill | 来源 | 安装量 |
|-------|------|--------|
| affaan-m/ecc@security-scan | GitHub | 15.4K |
| microsoft/azure-skills@azure-compliance | 官方 | 952.4K |
| skills.volces.com#@skill-vetter | skills.sh 中国镜像域名 | 16 |
| skills.volces.com#@360Guard | 同上 | 4 |
| openclaw/skills@skill-compatibility-checker | OpenClaw 官方 | 1 |
| megandmartin/agent-skills-repo@third-party-skill-vetter | GitHub | 1 |
| skill-vetter (spclaudehome) | ClawHub | 287K |
| skillscan (tokauthai) | ClawHub | 184K |

skills.sh 侧的新 vetter 安装量仅 1–16，信任尚未积累；ClawHub 侧的老 vetter 量大但属另一生态。

## 不建议自己装扫描器

本机实测（2026-12-31 复核）：`snyk` / `socket` / `skillspector` / `semgrep` / `osv-scanner` / `trivy` **均未安装**，只有 `secure-skills` 与 `npx` 可用。skills.sh 的 API 背后就是 Gen / Socket / Snyk / Runlayer / ZeroLeaks 五家，直接用 API 即可，**不要为了跑这个流程往用户机器装东西**。
