// End-to-end checks over synthetic repos built in a temp dir. No fixtures committed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChecks } from '../src/cli.js';
import { FAIL, WARN } from '../src/findings.js';

function mkrepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-test-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    if (content === '@symlink:AGENTS.md') fs.symlinkSync(path.join(dir, 'AGENTS.md'), full);
    else fs.writeFileSync(full, content);
  }
  return dir;
}

const AGENTS = '# Test project\n\nReal rules here that are clearly long enough to pass the emptiness check.\n';
const has = (f, sev, re) => f.items.some((x) => x.severity === sev && re.test(x.message));

test('clean repo: AGENTS.md + CLAUDE.md=@AGENTS.md → no failures', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, 'CLAUDE.md': '@AGENTS.md\n' });
  const f = runChecks(repo);
  assert.equal(f.count(FAIL), 0, JSON.stringify(f.items, null, 2));
  assert.ok(has(f, 'pass', /imports AGENTS\.md/), 'CLAUDE.md recognized as bridged');
});

test('symlinked bridge: CLAUDE.md -> AGENTS.md → recognized as no-duplication', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, 'CLAUDE.md': '@symlink:AGENTS.md' });
  const f = runChecks(repo);
  assert.ok(has(f, 'pass', /symlink to AGENTS\.md/), 'symlink bridge recognized');
  assert.equal(f.count(FAIL), 0);
});

test('drift: CLAUDE.md with its own rules (no import) → Config warning', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, 'CLAUDE.md': '# Claude\n\nSeparate duplicated rules.\n' });
  const f = runChecks(repo);
  assert.ok(has(f, WARN, /may be duplicated and drift/), 'drift warned');
});

test('missing SSOT: adapters present but no AGENTS.md → Rules failure', () => {
  const repo = mkrepo({ 'CLAUDE.md': '# Claude\n\nrules\n' });
  const f = runChecks(repo);
  assert.ok(has(f, FAIL, /no single source of truth/), 'SSOT-missing failure');
});

test('gemini tilde import: @~/… → Config failure (unresolvable)', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, 'GEMINI.md': '@~/somewhere/AGENTS.md\n' });
  const f = runChecks(repo);
  assert.ok(has(f, FAIL, /cannot resolve.*~ expansion|~ expansion/), 'tilde import failure');
});

test('template placeholders in AGENTS.md → Rules failure', () => {
  const repo = mkrepo({ 'AGENTS.md': '# {{PROJECT_NAME}}\n\nstub content long enough to exist here.\n' });
  const f = runChecks(repo);
  assert.ok(has(f, FAIL, /PLACEHOLDER/), 'placeholder failure');
});

test('cursor: plain .md in .cursor/rules → warned as ignored', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, '.cursor/rules/foo.md': '# not a real rule\n' });
  const f = runChecks(repo);
  assert.ok(has(f, WARN, /Cursor ignores it/), 'plain md warned');
});

test('cursor: .mdc without --- frontmatter line → warned', () => {
  const repo = mkrepo({
    'AGENTS.md': AGENTS,
    '.cursor/rules/bad.mdc': '---not-really-frontmatter\n# rule\n',
  });
  const f = runChecks(repo);
  assert.ok(has(f, WARN, /no frontmatter/), 'loose --- prefix must not pass as frontmatter');
  assert.ok(!has(f, 'pass', /bad\.mdc is a valid Cursor rule/), 'must not false-pass');
});

test('cursor: .mdc with proper frontmatter → pass', () => {
  const repo = mkrepo({
    'AGENTS.md': AGENTS,
    '.cursor/rules/good.mdc': '---\ndescription: x\nglobs:\nalwaysApply: true\n---\n# rule\n',
  });
  const f = runChecks(repo);
  assert.ok(has(f, 'pass', /good\.mdc is a valid Cursor rule/));
});

test('absolute @/…/AGENTS.md import → Config warning (not repo SSOT)', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS, 'CLAUDE.md': '@/tmp/elsewhere/AGENTS.md\n' });
  const f = runChecks(repo);
  assert.ok(has(f, WARN, /absolute path/), 'absolute import warned');
  assert.ok(!has(f, 'pass', /imports AGENTS\.md via @/), 'must not count as bridged');
});

test('dangling AGENTS.md symlink → treated as absent (SSOT missing)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-dang-agents-'));
  fs.symlinkSync(path.join(dir, 'missing-agents.md'), path.join(dir, 'AGENTS.md'));
  fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '@AGENTS.md\n');
  const f = runChecks(dir);
  assert.ok(has(f, FAIL, /no single source of truth/), 'dangling SSOT must not count as present');
});

test('config: dangling symlink under .claude/ → Config failure', () => {
  const repo = mkrepo({ 'AGENTS.md': AGENTS });
  const claude = path.join(repo, '.claude');
  fs.mkdirSync(claude);
  fs.writeFileSync(path.join(claude, 'settings.json'), '{}\n');
  fs.symlinkSync(path.join(claude, 'missing.sh'), path.join(claude, 'broken-link'));
  const f = runChecks(repo);
  assert.ok(has(f, FAIL, /dangling symlink.*broken-link/), JSON.stringify(f.items, null, 2));
});

test('config: symlinked .claude/ outside repo → warn, skip settings', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cfg-out-'));
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'settings.json'), '{}\n');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), AGENTS);
  fs.symlinkSync(outside, path.join(repo, '.claude'));
  const f = runChecks(repo);
  assert.ok(has(f, WARN, /symlink outside the repo/), 'must warn on escape');
  assert.ok(!has(f, 'pass', /settings\.json is valid JSON/), 'must not read outside settings');
});

// QUAL-2: valid JSON of the wrong shape must produce a finding, never a crash — a stack trace
// loses the --json / --sarif output CI reads.
test('config: wrong-shape JSON in .mcp.json and settings.json never crashes the check', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const bin = fileURLToPath(new URL('../bin/agent-pipx.js', import.meta.url));
  const okHook = { type: 'command', command: '${CLAUDE_PROJECT_DIR}/.claude/hooks/ok.sh' };
  const hooks = (entries) => JSON.stringify({ hooks: { PreToolUse: entries } });
  const cases = [
    { name: 'null .mcp.json', files: { '.mcp.json': 'null' }, id: 'APX-CFG-010', severity: 'warn' },
    { name: 'array .mcp.json', files: { '.mcp.json': '[]' }, id: 'APX-CFG-010', severity: 'warn' },
    { name: 'null settings.json', files: { '.claude/settings.json': 'null' }, id: 'APX-CFG-013', severity: 'fail' },
    { name: 'null matcher entry', files: { '.claude/settings.json': hooks([null, { hooks: [okHook] }]) } },
    { name: 'non-array hooks', files: { '.claude/settings.json': hooks([{ hooks: 5 }, { hooks: [okHook] }]) } },
    { name: 'null hook', files: { '.claude/settings.json': hooks([{ hooks: [null, okHook] }]) } },
    { name: 'non-string command', files: { '.claude/settings.json': hooks([{ hooks: [{ type: 'command', command: 5 }, okHook] }]) } },
  ];
  for (const c of cases) {
    const repo = mkrepo({ 'AGENTS.md': AGENTS, '.claude/hooks/ok.sh': '#!/bin/sh\n', ...c.files });
    fs.chmodSync(path.join(repo, '.claude/hooks/ok.sh'), 0o755);
    const r = spawnSync(process.execPath, [bin, 'check', '--json', '--path', repo], { encoding: 'utf8' });
    assert.ok(!/TypeError|\n\s+at /.test(r.stderr), `${c.name}: no stack trace (${r.stderr.split('\n')[0]})`);
    const out = JSON.parse(r.stdout);
    if (c.id) {
      assert.ok(out.findings.some((f) => f.id === c.id && f.severity === c.severity && /not a JSON object/.test(f.message)), `${c.name}: ${c.id} reported`);
    } else {
      assert.ok(out.findings.some((f) => f.severity === 'pass' && /hook wired: \.claude\/hooks\/ok\.sh/.test(f.message)), `${c.name}: the well-formed hook is still checked`);
    }
  }
});
