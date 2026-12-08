#!/usr/bin/env bash
# UserPromptSubmit — when the session's context is large, tell the agent to keep its progress
# record current so a compaction loses nothing, and to keep working in this session.
#
# Reads the latest main-thread assistant `usage` from the transcript and adds its input-side
# counts (input + cache read + cache creation). Over the threshold it prints one instruction,
# which Claude Code adds to the agent's context. It instructs; it does not stop the session,
# and it repeats on every prompt while the session stays over.
#
# The transcript's usage fields are not documented. When the transcript, or those fields,
# cannot be read the hook prints nothing and exits 0.
set -uo pipefail

# The one number to tune: context size, in tokens, above which the reminder prints. It is not a
# limit: the session goes on and compacts when the window fills. An earlier version told the agent
# to hand off here, which split one piece of work across many sessions.
THRESHOLD=200000

payload=$(cat)

transcript=$(printf '%s' "$payload" | jq -r '.transcript_path // empty' 2>/dev/null) || exit 0
[ -n "$transcript" ] && [ -f "$transcript" ] && [ -r "$transcript" ] || exit 0

# Last usage wins. A compaction after it resets the reading, so the first prompt after a
# compaction is not judged by the pre-compaction size. Sidechain (subagent) messages and
# zero-usage synthetic messages are skipped.
tokens=$(tail -n 400 "$transcript" 2>/dev/null | jq -R -n -r '
  reduce (inputs | fromjson? | select(type == "object")) as $l (null;
    if ($l.type == "system" and $l.subtype == "compact_boundary") or $l.isCompactSummary == true then null
    elif $l.type == "assistant" and $l.isSidechain != true then
      ($l.message.usage? // null) as $u
      | if ($u | type) == "object"
           and ([$u.input_tokens, $u.cache_read_input_tokens, $u.cache_creation_input_tokens] | all(type == "number"))
        then (($u.input_tokens + $u.cache_read_input_tokens + $u.cache_creation_input_tokens) as $n
              | if $n > 0 then $n else . end)
        else . end
    else . end)
  | if type == "number" then floor else empty end
' 2>/dev/null) || exit 0

case "$tokens" in '' | *[!0-9]*) exit 0 ;; esac
[ "$tokens" -gt "$THRESHOLD" ] || exit 0

printf 'Context meter: this session holds about %s tokens of context, over the %s-token threshold. This is not a limit: keep working in this session, and do not hand off or ask the user to start a new session because of this reading. If the progress record is behind, bring it up to date (tracked ID or bug, what is done, what is left, uncommitted files, how to reproduce what is open) so a compaction loses nothing.\n' "$tokens" "$THRESHOLD"
exit 0
