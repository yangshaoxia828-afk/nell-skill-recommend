#!/usr/bin/env bash
# 自检：语法 → 重复顶层声明 → 安装副本一致性 → 官方 lint
# 用法：bash scripts/preflight.sh
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SKILL_DIR="$ROOT/nell-skill-recommend"
MAIN="$SKILL_DIR/scripts/skill-scan.mjs"
LINT="$HOME/.minimax/.builtin-skills/skill-creator/scripts/lint-skill.js"
fail=0

say()  { printf '%s\n' "$*"; }
ok()   { printf '  ✅ %s\n' "$*"; }
bad()  { printf '  ❌ %s\n' "$*"; fail=1; }

say "1) 语法检查"
if node --check "$MAIN"; then ok "skill-scan.mjs 语法通过"; else bad "skill-scan.mjs 语法不通过（node --check 报错见上）"; fi

say "2) 顶层重复声明检查"
node -e '
const fs = require("fs");
const src = fs.readFileSync(process.argv[1], "utf8").split("\n");
const seen = new Map(); const dup = [];
src.forEach((line, i) => {
  let m = line.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
  if (!m) m = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=/);
  if (!m) return;
  const name = m[1];
  if (seen.has(name)) dup.push(`${name}（第 ${seen.get(name)} 行与第 ${i + 1} 行）`);
  else seen.set(name, i + 1);
});
if (dup.length) { console.log("  ❌ 顶层重复声明：" + dup.join("；")); process.exit(1); }
console.log("  ✅ 没有重复的顶层声明（" + seen.size + " 个）");
' "$MAIN" && ok "顶层声明唯一" || bad "有重复的顶层声明"

say "3) 安装副本一致性"
INSTALL_DIR="${SKILL_SCAN_INSTALL:-$ROOT/../.minimax/skills/nell-skill-recommend}"
if [ -d "$INSTALL_DIR" ]; then
  for f in scripts/skill-scan.mjs SKILL.md; do
    if [ ! -f "$INSTALL_DIR/$f" ]; then
      bad "安装副本缺少 $f"
    elif diff -q "$SKILL_DIR/$f" "$INSTALL_DIR/$f" > /dev/null 2>&1; then
      ok "$f 与安装副本一致"
    else
      bad "$f 与安装副本不一致（改完脚本忘了同步？）"
    fi
  done
  if diff -rq "$SKILL_DIR/references" "$INSTALL_DIR/references" > /dev/null 2>&1; then
    ok "references/ 与安装副本一致"
  else
    bad "references/ 与安装副本不一致"
  fi
else
  say "  （没有安装副本目录 $INSTALL_DIR，跳过）"
fi

say "4) 官方 lint"
if [ -f "$LINT" ]; then
  if node "$LINT" "$SKILL_DIR" | tail -3; then ok "官方 lint 通过"; else bad "官方 lint 不通过"; fi
else
  say "  （找不到 $LINT，跳过）"
fi

say ""
if [ "$fail" -eq 0 ]; then
  say "✅ preflight 全部通过"
else
  say "❌ preflight 有失败项，先修再提交"
fi
exit "$fail"
