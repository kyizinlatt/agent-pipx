// install-harness.sh writes only inside the target repository. A repo can ship symlinks in the
// paths the installer writes (`.claude/hooks`, `.claude/settings.json`, a dangling `AGENTS.md`);
// the installer must refuse those before it writes anything, rather than write through them.
// Each test builds a scratch repo next to an "outside" folder and checks the outside folder is
// untouched. The installer needs `jq`; without it the tests skip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER = path.join(ROOT, 'claude-harness', 'install-harness.sh');
const hasJq = spawnSync('jq', ['--version']).status === 0;
const opts = { skip: hasJq ? false : 'jq is not on PATH' };

/** A scratch dir holding `repo/` and `outside/` (with one sentinel file). */
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ap-install-'));
  const repo = path.join(dir, 'repo');
  const outside = path.join(dir, 'outside');
  fs.mkdirSync(repo);
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'sentinel.json'), '{"keep":true}\n');
  return { dir, repo, outside };
}

const install = (repo, ...args) =>
  spawnSync('bash', [INSTALLER, repo, ...args], { encoding: 'utf8' });

const listing = (dir) => fs.readdirSync(dir).sort();

function assertRefused(res, outside, name) {
  assert.equal(res.status, 2, `exit 2 expected; stderr: ${res.stderr}`);
  assert.match(res.stderr, new RegExp(name.replace(/[.]/g, '\\.')));
  assert.match(res.stderr, /outside the repository/);
  assert.deepEqual(listing(outside), ['sentinel.json'], 'nothing written outside the repo');
  assert.equal(fs.readFileSync(path.join(outside, 'sentinel.json'), 'utf8'), '{"keep":true}\n');
}

for (const mode of ['vendor', 'link']) {
  test(`install-harness (${mode}) refuses a .claude/hooks symlink that leaves the repo`, opts, () => {
    const { repo, outside } = sandbox();
    fs.mkdirSync(path.join(repo, '.claude'));
    fs.symlinkSync(outside, path.join(repo, '.claude', 'hooks'));
    assertRefused(install(repo, '--mode', mode), outside, '.claude/hooks');
  });
}

test('install-harness refuses a .claude directory symlink that leaves the repo', opts, () => {
  const { repo, outside } = sandbox();
  fs.symlinkSync(outside, path.join(repo, '.claude'));
  assertRefused(install(repo, '--mode', 'vendor'), outside, '.claude');
});

test('install-harness refuses a settings.json symlink that leaves the repo', opts, () => {
  const { repo, outside } = sandbox();
  fs.mkdirSync(path.join(repo, '.claude'));
  fs.symlinkSync(path.join(outside, 'sentinel.json'), path.join(repo, '.claude', 'settings.json'));
  assertRefused(install(repo), outside, '.claude/settings.json');
});

test('install-harness refuses a dangling AGENTS.md symlink', opts, () => {
  const { repo, outside } = sandbox();
  fs.symlinkSync(path.join(outside, 'AGENTS.md'), path.join(repo, 'AGENTS.md'));
  assertRefused(install(repo), outside, 'AGENTS.md');
  assert.equal(fs.existsSync(path.join(repo, '.claude')), false, 'refused before the first write');
});

test('install-harness follows a .claude symlink that stays inside the repo', opts, () => {
  const { repo, outside } = sandbox();
  fs.mkdirSync(path.join(repo, 'config', 'claude'), { recursive: true });
  fs.symlinkSync(path.join('config', 'claude'), path.join(repo, '.claude'));
  const res = install(repo, '--mode', 'vendor');
  assert.equal(res.status, 0, res.stderr);
  assert.ok(fs.existsSync(path.join(repo, 'config', 'claude', 'hooks', 'guard-env.sh')));
  assert.ok(fs.existsSync(path.join(repo, 'config', 'claude', 'settings.json')));
  assert.deepEqual(listing(outside), ['sentinel.json']);
});

test('install-harness keeps an AGENTS.md that links to an existing file outside the repo', opts, () => {
  const { repo, outside } = sandbox();
  fs.writeFileSync(path.join(outside, 'AGENTS.md'), '# shared\n');
  fs.symlinkSync(path.join(outside, 'AGENTS.md'), path.join(repo, 'AGENTS.md'));
  const res = install(repo, '--mode', 'vendor');
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /AGENTS\.md: kept existing/);
  assert.equal(fs.readFileSync(path.join(outside, 'AGENTS.md'), 'utf8'), '# shared\n');
});

test('install-harness installs into a plain repo', opts, () => {
  const { repo, outside } = sandbox();
  const res = install(repo, '--mode', 'vendor');
  assert.equal(res.status, 0, res.stderr);
  assert.ok(fs.existsSync(path.join(repo, '.claude', 'hooks', 'guard-env.sh')));
  assert.ok(fs.existsSync(path.join(repo, '.claude', '.harness-manifest')));
  assert.deepEqual(listing(outside), ['sentinel.json']);
});
