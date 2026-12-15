// The core harness hooks that guard the prompt box and the context window. Each test feeds a hook
// the stdin payload Claude Code sends and reads what the hook prints. The hooks need `jq`, as the
// other core hooks do; without it they stay silent, so the tests skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = path.join(ROOT, 'claude-harness', 'core', 'hooks');
const hasJq = spawnSync('jq', ['--version']).status === 0;
const opts = { skip: hasJq ? false : 'jq is not on PATH' };

function run(hook, payload, env = {}) {
  const clean = { ...process.env };
  delete clean.CLAUDE_PROJECT_DIR;
  const res = spawnSync(path.join(HOOKS, hook), [], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...clean, ...env },
  });
  return { code: res.status, out: res.stdout, err: res.stderr };
}

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

// ---- guard-prompt-secrets.sh ---------------------------------------------------------------

const prompt = (text) => ({ hook_event_name: 'UserPromptSubmit', prompt: text });

// Invented values, assembled at run time so no token-shaped literal sits in this file.
const BLOCKED = {
  'an email, a slash and a string': 'log in with name@example.com / hunter-two and check the page',
  'an email, a colon and a string': 'the account is name@example.com:Summer2024x',
  'an email, a spaced colon and a string': 'the account is name@example.com: Summer2024x',
  'password: value': 'password: Summer2024!',
  'an env-style password assignment': 'DB_PASSWORD=s3cretvalue',
  'password is value': 'the password is hunter2x',
  'a quoted credential value': 'credential = "Tr0ub4dor&3"',
  'an AWS access key id': `use ${'AKIA'}${'A'.repeat(16)} for the bucket`,
  'a GitHub token': `my token is ${'ghp_'}${'a1'.repeat(18)}`,
  'an sk- API key': `key ${'sk-'}${'ant-'}${'b2'.repeat(14)}`,
};

for (const [name, text] of Object.entries(BLOCKED)) {
  test(`guard-prompt-secrets blocks ${name}`, opts, () => {
    const { code, out } = run('guard-prompt-secrets.sh', prompt(text));
    assert.equal(code, 0);
    const json = JSON.parse(out);
    assert.equal(json.decision, 'block');
    assert.equal(json.hookSpecificOutput.hookEventName, 'UserPromptSubmit');
    assert.equal(json.hookSpecificOutput.suppressOriginalPrompt, true);
    assert.match(json.reason, /rotate the credential/);
    assert.match(json.reason, /transcript and the prompt history/);
    assert.match(json.reason, /no bypass/);
  });
}

test('guard-prompt-secrets never repeats the prompt in its message', opts, () => {
  const { out } = run('guard-prompt-secrets.sh', prompt('name@example.com / hunter-two'));
  assert.ok(!out.includes('hunter-two'), 'the matched value is not echoed');
  assert.ok(!out.includes('name@example.com'), 'the address is not echoed');
});

const ALLOWED = {
  'talk about a password flow': 'fix the password reset flow; credential storage is wrong',
  'a typed field': 'the schema has password: string and email: string',
  'a validator': 'password: z.string().min(8)',
  'an env reference': 'set password = $DB_PASS1 in the compose file',
  'a git remote': 'clone git@github.com:owner/repo.git please',
  'an scp path': 'scp build.tar user@host.example.com:/var/www/releases/',
  'two addresses': 'name@example.com / other@example.com are the admins',
  'an address in a sentence': 'email me at name@example.com, thanks',
  'an address, a colon and prose': 'write to name@example.com: thanks again for the review',
  'a URL with a user': 'open https://user@example.com/path/page',
  'a non-English prompt': 'plan ရေးပါ',
};

for (const [name, text] of Object.entries(ALLOWED)) {
  test(`guard-prompt-secrets allows ${name}`, opts, () => {
    const { code, out } = run('guard-prompt-secrets.sh', prompt(text));
    assert.equal(code, 0);
    assert.equal(out, '');
  });
}

test('guard-prompt-secrets fails open on a payload it cannot parse', opts, () => {
  for (const payload of ['not json', '{}', '{"prompt": 7}']) {
    const { code, out } = run('guard-prompt-secrets.sh', payload);
    assert.equal(code, 0);
    assert.equal(out, '');
  }
});

// ---- context-meter.sh ----------------------------------------------------------------------

const assistant = (usage, extra = {}) =>
  JSON.stringify({ type: 'assistant', isSidechain: false, message: { role: 'assistant', usage }, ...extra });
const usage = (input, read, creation) => ({
  input_tokens: input,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: creation,
  output_tokens: 10,
});

function meter(lines) {
  const file = path.join(tmp('ac-meter-'), 'session.jsonl');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return run('context-meter.sh', { hook_event_name: 'UserPromptSubmit', prompt: 'next', transcript_path: file });
}

test('context-meter is quiet under the threshold', opts, () => {
  const { code, out } = meter([assistant(usage(2, 150000, 6000))]);
  assert.equal(code, 0);
  assert.equal(out, '');
});

test('context-meter is quiet at exactly the threshold', opts, () => {
  assert.equal(meter([assistant(usage(0, 200000, 0))]).out, '');
});

test('context-meter prints one instruction over the threshold', opts, () => {
  const { code, out } = meter([
    assistant(usage(2, 90000, 1000)),
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'go on' } }),
    assistant(usage(3, 195000, 6000)),
  ]);
  assert.equal(code, 0);
  assert.equal(out.trim().split('\n').length, 1);
  assert.match(out, /201003 tokens/);
  assert.match(out, /200000-token threshold/);
  assert.match(out, /keep working in this session/);
  assert.match(out, /bring it up to date/);
  assert.doesNotMatch(out, /tell the user to start a new session|Do not start new work/);
});

test('context-meter reads the main thread, not a subagent', opts, () => {
  const { out } = meter([assistant(usage(2, 50000, 0)), assistant(usage(2, 400000, 0), { isSidechain: true })]);
  assert.equal(out, '');
});

test('context-meter does not judge a compacted session by its size before the compaction', opts, () => {
  const { out } = meter([
    assistant(usage(2, 400000, 0)),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary' }),
    JSON.stringify({ type: 'user', isCompactSummary: true, message: { role: 'user', content: 'summary' } }),
  ]);
  assert.equal(out, '');
});

test('context-meter prints nothing and exits 0 when the transcript cannot be read', opts, () => {
  const missing = path.join(tmp('ac-meter-'), 'absent.jsonl');
  for (const payload of [
    { prompt: 'x', transcript_path: missing },
    { prompt: 'x' },
    'not json',
  ]) {
    const { code, out } = run('context-meter.sh', payload);
    assert.equal(code, 0);
    assert.equal(out, '');
  }
});

test('context-meter prints nothing and exits 0 when the usage fields are missing or renamed', opts, () => {
  const cases = [
    ['{ not a json line', 'still not json'],
    [JSON.stringify({ type: 'assistant', message: { role: 'assistant' } })],
    [assistant({ prompt_tokens: 500000 })],
    [assistant({ input_tokens: '500000', cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })],
    [JSON.stringify({ type: 'user', message: { usage: usage(0, 500000, 0) } })],
    [''],
  ];
  for (const lines of cases) {
    const { code, out } = meter(lines);
    assert.equal(code, 0);
    assert.equal(out, '');
  }
});

// ---- compact-keep.sh / compact-resume.sh ---------------------------------------------------

test('compact-keep tells the summary what to keep', opts, () => {
  const { code, out } = run('compact-keep.sh', { hook_event_name: 'PreCompact', trigger: 'auto', custom_instructions: null });
  assert.equal(code, 0);
  for (const kept of [/tracked ID/, /exit-gate condition/, /uncommitted changes/, /user's decisions/]) {
    assert.match(out, kept);
  }
  assert.ok(out.length < 10000, 'under the documented limit for PreCompact stdout');
});

test('compact-resume sends the agent back to the plan and the progress log after a compaction', opts, () => {
  const { code, out } = run('compact-resume.sh', { hook_event_name: 'SessionStart', source: 'compact' });
  assert.equal(code, 0);
  assert.match(out, /plan section/);
  assert.match(out, /progress-log entry/);
  assert.match(out, /keep working in this session/);
  assert.doesNotMatch(out, /write the handoff|tell the user to start a new session/);
});

test('compact-resume is quiet for any other session start', opts, () => {
  for (const source of ['startup', 'resume', 'clear', 'fork']) {
    assert.equal(run('compact-resume.sh', { hook_event_name: 'SessionStart', source }).out, '');
  }
  assert.equal(run('compact-resume.sh', 'not json').out, '');
});

// ---- check-instruction-ceiling.sh ----------------------------------------------------------

const body = (n, first = '# Project') => [first, ...Array.from({ length: n - 1 }, (_, i) => `- rule ${i}`)].join('\n') + '\n';

function ceiling(files, { viaEnv = false, link } = {}) {
  const dir = tmp('ac-ceiling-');
  for (const [rel, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, rel), content);
  if (link) fs.symlinkSync(link.to, path.join(dir, link.from));
  const payload = { hook_event_name: 'SessionStart', source: 'startup', cwd: viaEnv ? os.tmpdir() : dir };
  return run('check-instruction-ceiling.sh', payload, viaEnv ? { CLAUDE_PROJECT_DIR: dir } : {});
}

test('check-instruction-ceiling is quiet at the default ceiling', opts, () => {
  const { code, out } = ceiling({ 'AGENTS.md': body(200) });
  assert.equal(code, 0);
  assert.equal(out, '');
});

test('check-instruction-ceiling says so one line over the default ceiling', opts, () => {
  const { code, out } = ceiling({ 'AGENTS.md': body(201) });
  assert.equal(code, 0);
  assert.match(out, /AGENTS\.md is 201 lines, over its ceiling of 200/);
});

test('check-instruction-ceiling honours a ceiling the file states', opts, () => {
  const marker = '<!-- agent-pipx:instruction-ceiling 286 (already longer when the rule landed) -->';
  assert.equal(ceiling({ 'AGENTS.md': body(286, marker) }).out, '');
  assert.match(ceiling({ 'AGENTS.md': body(287, marker) }).out, /AGENTS\.md is 287 lines, over its ceiling of 286/);
  const low = '<!-- agent-pipx:instruction-ceiling 50 -->';
  assert.match(ceiling({ 'AGENTS.md': body(51, low) }).out, /over its ceiling of 50/);
});

test('check-instruction-ceiling reads CLAUDE.md, and the project directory from the environment', opts, () => {
  const { out } = ceiling({ 'CLAUDE.md': body(230) }, { viaEnv: true });
  assert.match(out, /CLAUDE\.md is 230 lines, over its ceiling of 200/);
});

test('check-instruction-ceiling reports a symlinked CLAUDE.md once', opts, () => {
  const { out } = ceiling({ 'AGENTS.md': body(210) }, { link: { from: 'CLAUDE.md', to: 'AGENTS.md' } });
  assert.match(out, /AGENTS\.md is 210 lines/);
  assert.ok(!out.includes('CLAUDE.md'), 'the same file is not reported twice');
});

test('check-instruction-ceiling is quiet with no instruction file or no directory', opts, () => {
  assert.equal(ceiling({}).out, '');
  const { code, out } = run('check-instruction-ceiling.sh', 'not json');
  assert.equal(code, 0);
  assert.equal(out, '');
});
