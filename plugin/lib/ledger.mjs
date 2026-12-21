// Latch's ledger: one line per finished run, approved change, stop and resume, in a local file.
// Each line carries the SHA-256 of the line before it, so editing, removing or reordering an
// earlier line breaks every hash after it. It proves the file was not quietly changed after the
// fact; it does not stop someone who can rewrite the whole file and every hash (keep a copy
// elsewhere for that).
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

const GENESIS = '0'.repeat(64);
const hashOf = (prev, body) => createHash('sha256').update(`${prev}\n${JSON.stringify(body)}`).digest('hex');
export const sha = (text) => createHash('sha256').update(String(text ?? '')).digest('hex');

export function readLedger(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return { broken: l }; } });
}

// Checks every line against the one before it. Returns how many lines are intact, and the first bad one.
export function verifyLedger(entries) {
  let prev = GENESIS;
  for (let i = 0; i < entries.length; i++) {
    const { hash, ...body } = entries[i];
    if (entries[i].broken !== undefined || body.prev !== prev || body.seq !== i + 1 || hashOf(prev, body) !== hash) return { ok: false, count: entries.length, badAt: i + 1 };
    prev = hash;
  }
  return { ok: true, count: entries.length, badAt: null };
}

// Appends one entry. Calls are queued, so two finishing runs can't take the same place.
export function ledger(file) {
  let queue = Promise.resolve();
  const append = (entry) => (queue = queue.then(() => {
    const all = readLedger(file);
    const last = all.at(-1);
    const prev = last?.hash ?? GENESIS;
    const body = { seq: all.length + 1, at: Date.now(), ...entry, prev };
    const line = { ...body, hash: hashOf(prev, body) };
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    return line;
  }).catch((err) => { queue = Promise.resolve(); throw err; }));
  return { append, read: () => readLedger(file), verify: () => verifyLedger(readLedger(file)) };
}

// The firewall_rule versions in a run's OCSF events. Not the sandbox policy version that `policy set`
// reports (on 0.1.12 they differ: 345 in the log for policy 415), so the ledger doesn't show these.
export function policyVersions(events) {
  const v = new Set();
  for (const e of events ?? []) { const n = Number(e.raw?.firewall_rule?.version ?? e.policyVersion); if (Number.isFinite(n) && n > 0) v.add(n); }
  return [...v].sort((a, b) => a - b);
}

const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const versions = (p) => (p?.length ? ` (OpenShell confirmed policy ${p.map((n) => `v${n}`).join(', ')})` : '');

// One entry as a line a person can read in a chat.
export function ledgerLine(e, names = {}) {
  const who = (e.by === 'helper' ? names.helper : e.by === 'owner' ? names.owner : null) ?? 'Latch';
  const chat = e.chat === 'helper' ? `${names.helper ?? 'helper'}'s chat` : e.chat === 'owner' ? `${names.owner ?? 'owner'}'s chat` : 'a scheduled run';
  const head = `#${e.seq} ${when(e.at)}`;
  if (e.kind === 'stop') return `${head}: ${who} stopped everything. OpenShell allowed no changes and no outside connections${e.policy ? ` (policy v${e.policy})` : ''}; ${e.killed ?? 0} process${e.killed === 1 ? '' : 'es'} ended.`;
  if (e.kind === 'resume') return `${head}: ${who} turned Latch back on, read-only${e.policy ? ` (policy v${e.policy})` : ''}.`;
  if (e.kind === 'change' && e.status === 'expired') return `${head}: the question to ${names.helper ?? 'helper'} about ${e.method ?? ''} ${e.path ?? ''} closed unanswered; nothing was changed.`;
  if (e.kind === 'change') {
    const did = e.status === 'done' && e.uses > 0 ? 'made' : e.status === 'refused' ? 'refused' : e.status === 'stopped' ? 'cancelled by a stop' : 'not made';
    return `${head}: ${names.helper ?? 'helper'}'s approved change, ${e.method ?? ''} ${e.path ?? ''}, was ${did}${versions(e.policies)}.`;
  }
  const mode = { task: 'could make changes', locked: 'locked to read-only after reading outside email', read: 'read-only' }[e.mode] ?? e.mode;
  return `${head}: ${chat}, ${mode}. OpenShell allowed ${e.allowed ?? 0} and blocked ${e.denied ?? 0} request${e.denied === 1 ? '' : 's'}${versions(e.policies)}${e.proved ? ', each proved by openshell-prover' : ''}.`;
}
