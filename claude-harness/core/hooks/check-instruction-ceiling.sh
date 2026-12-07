#!/usr/bin/env bash
# SessionStart — say so when the repository's instruction file is over its line ceiling.
#
# The instruction file is loaded into every session, so each line costs context every time.
# The ceiling is 200 lines unless the file states its own:
#
#   <!-- agent-pipx:instruction-ceiling 286 (reason) -->
#
# A file that was already longer states its current length and only moves the number down.
# `agent-pipx check` applies the same ceiling (APX-RUL-022); this hook is the reminder nobody
# has to remember to run. Advisory: it prints a line of context and never blocks.
set -uo pipefail

DEFAULT_CEILING=200

payload=$(cat)

dir="${CLAUDE_PROJECT_DIR:-}"
if [ -z "$dir" ]; then
  dir=$(printf '%s' "$payload" | jq -r '.cwd // empty' 2>/dev/null) || exit 0
fi
[ -n "$dir" ] && [ -d "$dir" ] || exit 0

over=""
seen=""
for name in AGENTS.md CLAUDE.md; do
  file="$dir/$name"
  [ -f "$file" ] && [ -r "$file" ] || continue

  # CLAUDE.md is often a symlink to AGENTS.md; report one file once.
  real=$(realpath "$file" 2>/dev/null || printf '%s' "$file")
  case "$seen" in *"|$real|"*) continue ;; esac
  seen="$seen|$real|"

  lines=$(grep -c '' "$file" 2>/dev/null) || continue
  ceiling=$(grep -Eo 'agent-pipx:instruction-ceiling[[:space:]]+[0-9]+' "$file" 2>/dev/null \
    | head -n 1 | grep -Eo '[0-9]+$')
  case "$ceiling" in '' | *[!0-9]*) ceiling=$DEFAULT_CEILING ;; esac

  if [ "$lines" -gt "$ceiling" ]; then
    over="${over}${over:+; }$name is $lines lines, over its ceiling of $ceiling"
  fi
done

[ -z "$over" ] && exit 0

printf 'Instruction file over its ceiling: %s. Every line of it is loaded into every session. Tell the user, and do not add to the file; move detail into a scoped doc or a skill, or cut it. Raising the ceiling is the user'"'"'s decision.\n' "$over"
exit 0
