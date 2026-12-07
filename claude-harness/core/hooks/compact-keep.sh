#!/usr/bin/env bash
# PreCompact — say what the compaction summary must keep.
#
# A PreCompact hook cannot give the agent a turn before compaction. Its stdout is used as
# instructions for the summary, so this prints the list of things a summary tends to lose.
# compact-resume.sh is the other half, after the compaction.
set -uo pipefail

cat >/dev/null

cat <<'EOF'
Keep these in the summary, word for word where they are identifiers:
- The tracked ID of the work in progress (plan section or finding ID) and its current state.
- Every exit-gate condition that is still open, and the evidence recorded on the ones already met.
- The files with uncommitted changes, and the branch they are on.
- The user's decisions and corrections in this session, including what they refused or have not yet authorized (commit, push, merge, deploy).
- The next step that was about to be taken.
EOF
exit 0
