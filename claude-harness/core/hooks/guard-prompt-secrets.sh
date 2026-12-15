#!/usr/bin/env bash
# UserPromptSubmit — block a prompt that looks like it carries a credential.
#
# What it matches:
#   1. the provider-token patterns guard-secrets.sh uses for file writes;
#   2. an email address followed by `/` or `:` and a string (`name@example.com / value`);
#   3. the word password / passwd / credential followed by `:`, `=` or "is" and a value that
#      has a letter plus a digit or symbol.
# What it cannot match: a bare password with no marker next to it, or one written as an
# ordinary word. The block message says so.
#
# Limit: a block keeps the text from the model only. The hooks reference says a blocked prompt
# can still be in local files such as the session transcript and the prompt history, so the
# message tells the user to rotate the credential anyway. There is no bypass flag.
#
# Stack-agnostic — belongs in core. Fails open when the payload cannot be parsed.
set -uo pipefail

payload=$(cat)

# The patterns live in jq (Oniguruma) rather than grep so BSD and GNU behave the same and the
# prompt never touches a command line. bash 3.2 (macOS) misparses quotes and parentheses
# inside $(...), so the program is read from a heredoc first.
IFS= read -r -d '' PROGRAM <<'JQ' || true
  def email: "(?<![A-Za-z0-9._%+/-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}";
  # `/` then a string that is not itself an address, or `:` glued to a token with no slash in
  # it — so `a@example.com / b@example.com` and `git@github.com:owner/repo.git` pass. A `:`
  # followed by a space is common in prose, so there the token must also look like a secret
  # (a letter plus a digit or symbol): `a@example.com: thanks again` passes.
  def email_pair: email + "(?:\\s*/\\s*(?![A-Za-z0-9._%+-]+@)[^\\s/]{4,}|:[^\\s/:]{6,}(?=\\s|$)"
    + "|:\\s+(?![A-Za-z0-9._%+-]+@)(?!\\$)(?=[^\\s/]*[0-9!@#%^&*])(?=[^\\s/]*[A-Za-z])"
    + "[^\\s/:\"'`(){}<>\\[\\]]{6,}(?=\\s|$))";
  # The value must look like a secret, not like code: no brackets, no leading `$`, and at
  # least one letter and one digit or symbol. `password: string` and `password = $DB_PASS` pass.
  def keyword_value:
    "(?:password|passwd|credentials?)[\"'`]?(?:\\s*[:=]\\s*|\\s+is\\s+)[\"'`]?"
    + "(?!\\$)(?=[^\\s\"'`]*[0-9!@#%^&*])(?=[^\\s\"'`]*[A-Za-z])"
    + "[^\\s\"'`(){}<>\\[\\]]{6,}(?=[\\s\"'`]|$)";

  (.prompt // "") as $p
  | if ($p | type) != "string" or $p == "" then ""
    else
      [
        (if ($p | test("-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"))
            and ($p | test("(?:^|\\n)[A-Za-z0-9+/]{40,}={0,2}\\r?(?:\\n|$)"))
         then "private key block" else empty end),
        (if $p | test("AKIA[0-9A-Z]{16}")             then "AWS access key id" else empty end),
        (if $p | test("gh[pousr]_[A-Za-z0-9]{36,}")   then "GitHub token" else empty end),
        (if $p | test("github_pat_[A-Za-z0-9_]{40,}") then "GitHub fine-grained PAT" else empty end),
        (if $p | test("xox[baprs]-[A-Za-z0-9-]{12,}") then "Slack token" else empty end),
        (if $p | test("sk-(?:ant-)?[A-Za-z0-9_-]{24,}") then "AI provider API key (sk-)" else empty end),
        (if $p | test("AIza[0-9A-Za-z_-]{35}")        then "Google API key" else empty end),
        (if $p | test(email_pair)                     then "an email address followed by a separator and a string" else empty end),
        (if $p | test(keyword_value; "i")             then "the word password or credential followed by a value" else empty end)
      ] | join(", ")
    end
JQ

hit=$(printf '%s' "$payload" | jq -r "$PROGRAM" 2>/dev/null) || exit 0

[ -z "$hit" ] && exit 0

jq -n --arg h "$hit" '{
  decision: "block",
  reason: (
    "Prompt blocked: it looks like it contains a credential (" + $h + "). It was not sent to the model.\n"
    + "The text may still be in local files (the session transcript and the prompt history), so "
    + "rotate the credential anyway.\n"
    + "Send the request again without the value and name where the secret lives instead (an "
    + "environment variable, a secret store). There is no bypass.\n"
    + "This check only sees marked values: a bare password with nothing next to it is not detected."
  ),
  hookSpecificOutput: {
    hookEventName: "UserPromptSubmit",
    suppressOriginalPrompt: true
  }
}'
exit 0
