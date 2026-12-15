// `--baseline` — accept the findings a repo already has so CI can gate on NEW ones only.
//
// Adopting a checker on an established repo otherwise means either fixing everything on day one
// or turning the gate off. A baseline records what was already there; anything new still fails.
// Suppressed findings are counted in the summary, never hidden silently.
import path from 'node:path';
import { FAIL, WARN } from './findings.js';
import { readText } from './detect.js';
import { writeRepoFile } from './safe-write.js';

export const DEFAULT_BASELINE = '.agent-pipx-baseline.json';

// A finding's identity across runs: WHICH rule fired and WHERE. Deliberately not the message —
// wording is rewritten between releases and often carries a count that changes on every edit.
// One rule can fire several times in one file (a secret per line), so the baseline also records
// HOW MANY: more findings than were accepted means a new one, and the group is reported in full.
// Not the line number (an unrelated edit would un-accept it) and not the value (a secret).
export const fingerprint = (f) => `${f.id || f.category}|${f.file || ''}`;

const isIssue = (f) => f.severity === WARN || f.severity === FAIL;

/** Sorted entries, one per rule + file, with how many warnings/failures each has now. */
export function collectEntries(findings) {
  const seen = new Map();
  for (const f of findings.items.filter(isIssue)) {
    const key = fingerprint(f);
    const entry = seen.get(key) || { id: f.id || null, category: f.category, file: f.file || null, count: 0 };
    entry.count++;
    seen.set(key, entry);
  }
  return [...seen.values()].sort((a, b) =>
    `${a.id}${a.file}`.localeCompare(`${b.id}${b.file}`),
  );
}

/** Serialize a baseline. No timestamps or tool versions: re-running must produce a stable file. */
export function serializeBaseline(findings) {
  return `${JSON.stringify({ version: 2, entries: collectEntries(findings) }, null, 2)}\n`;
}

/**
 * @returns {Map<string, number>} fingerprint → how many findings it accepts. A v1 entry has no
 * count and accepts one: v1 files were de-duplicated, so a larger number cannot be known and
 * guessing high would hide new findings. Throws on an unreadable/invalid file.
 */
export function loadBaseline(file) {
  const text = readText(file);
  if (!text) throw new Error(`baseline not found or empty: ${file}`);
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`baseline is not valid JSON: ${file}`);
  }
  if (!parsed || !Array.isArray(parsed.entries)) {
    throw new Error(`baseline has no entries array: ${file}`);
  }
  const accepted = new Map();
  for (const e of parsed.entries) {
    const key = fingerprint({ id: e.id, category: e.category, file: e.file });
    const count = Number.isInteger(e.count) && e.count > 0 ? e.count : 1;
    accepted.set(key, (accepted.get(key) || 0) + count);
  }
  return accepted;
}

/**
 * Drop baselined warnings/failures from `findings` and record how many went. A rule + file with
 * more findings than the baseline accepted is kept in full: which one is new cannot be told.
 * Passes are never suppressed — a baseline hides known problems, it does not manufacture green.
 * @returns {number} how many findings were suppressed
 */
export function applyBaseline(findings, file) {
  const accepted = loadBaseline(file);
  const current = new Map();
  for (const f of findings.items.filter(isIssue)) {
    current.set(fingerprint(f), (current.get(fingerprint(f)) || 0) + 1);
  }
  const covered = (f) => {
    const key = fingerprint(f);
    return accepted.has(key) && current.get(key) <= accepted.get(key);
  };
  const kept = findings.items.filter((f) => !(isIssue(f) && covered(f)));
  const suppressed = findings.items.length - kept.length;
  findings.items = kept;
  findings.suppressed = suppressed;
  return suppressed;
}

/**
 * `agent-pipx baseline` — write the accept-list. Refuses to clobber an existing file without
 * --yes. Returns what happened; printing belongs to the CLI, not here.
 * @returns {{ ok: boolean, file: string, count: number, reason?: string }}
 */
export function writeBaselineFile(repo, findings, { out, apply = false } = {}) {
  const file = out || DEFAULT_BASELINE;
  const abs = path.isAbsolute(file) ? file : path.join(repo, file);
  const count = collectEntries(findings).length;
  if (readText(abs) && !apply) {
    return { ok: false, file, count, reason: 'exists' };
  }
  writeRepoFile(repo, abs, serializeBaseline(findings));
  return { ok: true, file, count };
}
