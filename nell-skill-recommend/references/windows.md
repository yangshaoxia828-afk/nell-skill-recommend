# Windows (win32) 说明

只有 Windows 用户需要读这份；macOS / Linux 忽略。

- 脚本本体是跨平台 Node 脚本，Windows 上直接 `node scripts/skill-scan.mjs <关键词...> --audit` 即可，**不需要 bash**。
- `scripts/run.sh` 是 bash 包装：Windows 用 Git Bash 执行（`bash scripts/run.sh ...`），或绕过它直接调 node。
- 全局 playwright 的引用路径在 Windows 上通常不是 `/opt/homebrew/lib/node_modules/`，用环境变量覆盖：
  - PowerShell：`$env:SKILL_SCAN_NODE_MODULES = "$env:APPDATA\npm\node_modules"`
  - cmd：`set SKILL_SCAN_NODE_MODULES=%APPDATA%\npm\node_modules`
- 缓存目录同样来自 `HOME`：Windows 上 `HOME` 可能为空，此时用 `%USERPROFILE%\.cache\skill-scan` 或设置 `HOME` 环境变量。
- 产出文件名含中文（如 `upwork-综合推荐.html`）在 Windows 上正常可用；若用旧版 cmd 打开需注意编码。
- 结果页自动打开用 `start`（脚本已按平台选择），若没弹出来直接双击 `推荐页.html` 即可。
