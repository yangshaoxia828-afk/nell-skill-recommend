#!/usr/bin/env bash
# 找到 skill-scan.mjs 并执行。用法：bash scripts/run.sh <关键词...> [选项]
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ -n "${SKILL_SCAN:-}" ] && [ -f "${SKILL_SCAN}" ]; then
  script="${SKILL_SCAN}"
elif [ -f "${here}/skill-scan.mjs" ]; then
  script="${here}/skill-scan.mjs"
else
  echo "找不到 skill-scan.mjs：设置 SKILL_SCAN 环境变量，或确认包内 scripts/skill-scan.mjs 存在" >&2
  exit 1
fi

exec node "${script}" "$@"
