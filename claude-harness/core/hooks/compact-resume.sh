#!/usr/bin/env bash
# SessionStart(compact) — after a compaction, send the agent back to the records.
#
# The summary is a lossy copy of the session. The plan section and the progress log are the
# durable ones, so the agent reads them again before it goes on. compact-keep.sh is the other
# half, before the compaction.
set -uo pipefail

payload=$(cat)

# The matcher already limits this to source "compact"; the check keeps a mis-wired hook quiet.
source=$(printf '%s' "$payload" | jq -r '.source // empty' 2>/dev/null) || exit 0
[ "$source" = "compact" ] || exit 0

cat <<'EOF'
This session was just compacted, and the summary above may have dropped detail. Before you go on: read the plan section for the tracked ID you are working on and the latest progress-log entry again, run `git status`, and check the open exit-gate conditions against them. If the summary and those records disagree, the records win. Prefer to finish the current step, write the handoff, and tell the user to start a new session.
EOF
exit 0
