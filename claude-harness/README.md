# Claude Code harness (optional adapter)

A reusable, rule-governed environment for **Claude Code**. Any repository — any stack — can link
this harness and immediately run under the same guardrails, workflows, and orchestration.

This ships **inside the `agent-pipx` tool** as its optional Claude Code integration. The
`agent-pipx` checker itself is tool-neutral and works for any agent; this harness adds the
hooks, commands, and subagents that are specific to Claude Code.

## Layers

The harness is four layers. A project consumes the layers it needs.

1. **Rules** — the repo's `AGENTS.md` is the single source of truth. Claude Code reads it via a
   thin `CLAUDE.md` (`@AGENTS.md`). Nearest instructions win.
2. **Guardrails** — Claude Code hooks. A stack-agnostic **core** plus optional per-stack
   **packs**. Hooks block or warn on unsafe actions (secrets, forced pushes, forbidden patterns)
   at the moment they happen.
3. **Workflows** — reusable slash commands (`/ship`, `/handoff`, `/plan`, `/config-check`) that
   behave the same in every repo.
4. **Orchestration** — reusable subagents (`reviewer`, `test-runner`, `config-auditor`) plus
   conventions for multi-step autonomous work.

## Config checking

`/config-check` and the `config-auditor` subagent both drive the `agent-pipx` CLI:

```
npx agent-pipx check      # human summary + exit 0/1/2 (CI-ready)
npx agent-pipx report     # JSON findings + a judgement prompt for the agent
```

The CLI does the deterministic pass (adapters bridge to `AGENTS.md`, settings/hooks valid,
style + environment checks); the subagent adds the judgement calls a linter cannot.

## Repository layout

```
claude-harness/
├── README.md               # this file
├── core/                   # stack-agnostic
│   ├── hooks/              # tool guards, prompt guard, context and compaction hooks (below)
│   ├── commands/          # ship, handoff, plan, config-check
│   ├── agents/            # reusable subagents (reviewer, test-runner, config-auditor)
│   ├── skills/            # extension point (empty by default; structure audited by agent-pipx)
│   └── settings.json      # base permissions + hook wiring (template)
├── packs/
│   ├── web-ts/            # any/console.log/@ts-ignore, proxy.ts, tailwind v4
│   └── swiftui/           # print/try!/as!, Xcode-managed files
└── install-harness.sh      # per-project installer (link | vendor)
```

## Core hooks

| Hook | Event | What it does |
|---|---|---|
| `guard-push.sh` | `PreToolUse` (Bash) | Refuses a push while CI is running on the branch. |
| `guard-env.sh` | `PreToolUse` (Bash, Read, Grep, Glob) | Keeps `.env` files out of the agent's context. |
| `guard-secrets.sh` | `PreToolUse` (Write, Edit) | Refuses to write a live-looking credential into a file. |
| `check-hygiene.sh` | `PostToolUse` (Edit, Write) | Flags merge-conflict markers and commit-blocking notes. |
| `guard-prompt-secrets.sh` | `UserPromptSubmit` | Blocks a prompt that looks like it carries a credential. |
| `context-meter.sh` | `UserPromptSubmit` | Over 200,000 tokens of context, tells the agent to keep its progress record current and keep working. |
| `compact-keep.sh` | `PreCompact` | Tells the compaction summary what it must keep. |
| `compact-resume.sh` | `SessionStart` (`compact`) | Sends the agent back to the plan and the progress log. |
| `check-instruction-ceiling.sh` | `SessionStart` | Says so when `AGENTS.md` / `CLAUDE.md` is over its line ceiling. |

All of them need `jq`. Without it, or on a payload they cannot parse, they stay silent.

**The prompt guard and its limit.** `guard-prompt-secrets.sh` matches the provider-token patterns
of `guard-secrets.sh`, an email address followed by `/` or `:` and a string, and the word
password / credential followed by `:`, `=` or "is" and a value with a letter plus a digit or
symbol. It cannot see a bare password with nothing next to it. A block keeps the text from the
model only: Claude Code may still write a blocked prompt to the local transcript and the prompt
history, so the message says to rotate the credential anyway. There is no bypass flag; rephrase
the prompt without the value.

**The context meter.** It adds the input-side token counts of the latest main-thread assistant
message in the session transcript. Those fields are not documented, so when they cannot be read
the hook prints nothing. The threshold is the one number at the top of the script. The meter
instructs the agent; it does not end the session, and it never tells the agent to hand off: the
session goes on and compacts when its window fills.

**Compaction.** A `PreCompact` hook cannot give the agent a turn, so the work is split:
`compact-keep.sh` shapes the summary (tracked ID, open exit-gate conditions, uncommitted files,
the user's decisions), and `compact-resume.sh` has the agent read the durable records again.

**The instruction-file ceiling.** An instruction file is loaded into every session. The ceiling
is 200 lines unless the file states its own, with the reason:

```
<!-- agent-pipx:instruction-ceiling 286 (already longer when the rule landed) -->
```

A file that was already longer states its current length and only moves the number down. The
hook and `agent-pipx check` (`APX-RUL-022`, a warning) read the same marker.

## Review on ship

`/ship` runs the `reviewer` subagent once on the new commit when the repository's instruction
file names risk paths. A finding blocks the push only when it names what it breaks: a line of a
binding document, an input with the wrong result it gives, or a named source that contradicts a
stated fact. Everything else is a suggestion.

## Core vs pack — the split rule

A check belongs in **core** if it is true for essentially every repository regardless of
language: no secrets in commits, no force-push over shared history, no unsafe push while CI is in
flight. A check belongs in a **pack** if it names a language, framework, or file that only some
repos have: `any`/`@ts-ignore`/`console.log`, `proxy.ts` vs `middleware.ts`, Tailwind v4 config,
SwiftUI lifecycle. When in doubt, start in a pack; promote to core once a rule proves universal.

## Install modes

A project's committed `.claude/settings.json` references hooks by
`$CLAUDE_PROJECT_DIR/.claude/hooks/...`. That forces a choice about where those hook files live:

- **link mode** (default) — `install-harness.sh` symlinks the repo's `.claude/hooks`,
  `.claude/commands`, etc. back to this harness. One edit propagates to every linked repo.
- **vendor mode** (repos that must be self-contained: shared, CI-run, teammate clones) — the
  installer copies the harness in and writes a manifest recording which pack and version.
  `install-harness.sh <repo> --update` refreshes a vendored repo.

In either mode the installer writes only inside `<repo>`. Before its first write it checks every
path it would write (`.claude/` and its folders, `settings.json`, the manifest, and the seeds it
would create): a symlink that resolves outside the repo, or a dangling one, stops the install
with exit 2 and nothing written. A link that stays inside the repo is followed. It needs
`realpath`.

## Plugin route (Claude Code plugins)

`core`, `packs/web-ts` and `packs/swiftui` are also Claude Code plugin roots. Each
`.claude-plugin/plugin.json` wires the same hooks as that root's `settings.json`, with
`${CLAUDE_PLUGIN_ROOT}/hooks/…` in place of `$CLAUDE_PROJECT_DIR/.claude/hooks/…`, and
`test/harness-plugin.test.js` fails if the two drift apart. A marketplace serves a root with a
`git-subdir` source pinned to a commit:

```json
{ "name": "core",
  "source": { "source": "git-subdir", "url": "https://github.com/kyizinlatt/agent-pipx.git",
              "path": "claude-harness/core", "ref": "main", "sha": "<commit>" } }
```

- The manifests carry **no `version`**, so the pinned commit is the version. A fixed `version`
  makes `claude plugin update` ignore a new `sha`.
- Plugin commands are namespaced (`/core:ship`, `/core:handoff`), so they sit next to a repo's own
  `.claude/commands` rather than replacing them.
- A plugin cannot carry `permissions`. Keep the `settings.json` allow/deny lists in the repo.
- Use one route per repo. If a repo still wires vendored hooks while the plugin is enabled, each
  hook runs twice.

## Per-project flow

```
install-harness.sh <repo> --pack web-ts [--mode link|vendor]
```

The installer ensures `<repo>/.claude/` exists, wires core hooks/commands/skills/agents (plus the
chosen pack), merges a base `settings.json` (preserving existing entries), records a manifest, and
seeds a thin `AGENTS.md` + `PROGRESS.md` from `project-template/` if absent (never overwriting).

## Non-goals

- Not a replacement for a project's own `AGENTS.md` — the harness enforces and automates; the
  project declares its stack, domain rules, and release policy.
- Not tool-neutral machinery — hooks/commands/agents target Claude Code. The tool-neutral checker
  is the `agent-pipx` CLI one level up.
- Not a secret store, CI system, or deploy tool. It guards those actions; it does not perform them.
