// AGENTS.md quality checks: size and empty sections.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runChecks } from '../src/cli.js';
import { WARN } from '../src/findings.js';

function mkrepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-qual-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}
const has = (f, sev, re) => f.items.some((x) => x.severity === sev && re.test(x.message));

test('empty section in AGENTS.md → warning naming it', () => {
  const md = [
    '# Project',
    '',
    'A real intro line long enough to clear the near-empty threshold comfortably here.',
    '',
    '## Filled',
    '',
    'Has content.',
    '',
    '## Empty',
    '',
    '## Also filled',
    '',
    'Yes.',
    '',
  ].join('\n');
  const f = runChecks(mkrepo({ 'AGENTS.md': md }));
  assert.ok(has(f, WARN, /empty section.*Empty/), JSON.stringify(f.items.filter((i) => i.category === 'Rules'), null, 2));
});

test('oversized AGENTS.md (>200 lines) → warning', () => {
  const md = '# Project\n\n' + Array.from({ length: 210 }, (_, i) => `- rule ${i}`).join('\n') + '\n';
  const f = runChecks(mkrepo({ 'AGENTS.md': md }));
  assert.ok(has(f, WARN, /lines — agent adherence drops/), 'size warning fires');
});

test('well-formed AGENTS.md → no quality warnings', () => {
  const md = '# Project\n\n## Rules\n\n- Always run tests before committing.\n- Keep the diff focused.\n';
  const f = runChecks(mkrepo({ 'AGENTS.md': md }));
  assert.ok(!has(f, WARN, /empty section|adherence drops/), 'no false-positive quality warnings');
});

// ---- instruction-file ceiling (APX-RUL-022) ------------------------------------------------

const sized = (n, first = '# Project') =>
  [first, ...Array.from({ length: n - 1 }, (_, i) => `- rule ${i}`)].join('\n') + '\n';
const byId = (f, id) => f.items.filter((x) => x.id === id);

test('AGENTS.md one line over the ceiling it states → APX-RUL-022 warning', () => {
  const marker = '<!-- agent-pipx:instruction-ceiling 286 (already longer when the rule landed) -->';
  const f = runChecks(mkrepo({ 'AGENTS.md': sized(287, marker) }));
  const hits = byId(f, 'APX-RUL-022');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, WARN);
  assert.match(hits[0].message, /AGENTS\.md is 287 lines, over its ceiling of 286/);
  assert.equal(byId(f, 'APX-RUL-008').length, 0, 'the stated ceiling replaces the default size warning');
});

test('AGENTS.md at the ceiling it states → no size finding', () => {
  const marker = '<!-- agent-pipx:instruction-ceiling 286 -->';
  const f = runChecks(mkrepo({ 'AGENTS.md': sized(286, marker) }));
  assert.equal(byId(f, 'APX-RUL-022').length, 0);
  assert.equal(byId(f, 'APX-RUL-008').length, 0);
});

test('a stated ceiling under 200 is enforced too', () => {
  const f = runChecks(mkrepo({ 'AGENTS.md': sized(51, '<!-- agent-pipx:instruction-ceiling 50 -->') }));
  assert.match(byId(f, 'APX-RUL-022')[0].message, /over its ceiling of 50/);
});

test('a CLAUDE.md with its own text over the default ceiling → APX-RUL-022 warning', () => {
  const f = runChecks(mkrepo({ 'AGENTS.md': sized(20), 'CLAUDE.md': '@AGENTS.md\n' + sized(201) }));
  const hits = byId(f, 'APX-RUL-022');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].file, 'CLAUDE.md');
  assert.match(hits[0].message, /CLAUDE\.md is 202 lines, over its ceiling of 200/);
});

test('a CLAUDE.md that only imports AGENTS.md → no ceiling finding', () => {
  const f = runChecks(mkrepo({ 'AGENTS.md': sized(20), 'CLAUDE.md': '@AGENTS.md\n' }));
  assert.equal(byId(f, 'APX-RUL-022').length, 0);
});
