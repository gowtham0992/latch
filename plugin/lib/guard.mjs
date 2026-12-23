// Latch's guard: the same rule as the plugin, for any agent in an OpenShell sandbox, including one
// that runs inside it, where a plugin can't switch its own policy. OpenShell asks Latch's
// middleware about every request the policy allows. Once a sandbox has read an address you don't
// trust, the guard refuses every change from it, until a person on the host says otherwise.
//
// The state is one small file on the host: which sandboxes have read something untrusted, and
// when. The sandbox can't see it, and it survives a restart.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const GUARD_FILE = join(homedir(), '.latch', 'guard.json');
const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

// `*` stays within one label, `**` crosses them, as in OpenShell.
const hostRe = (p) => new RegExp(`^${String(p).split('**').map((x) => x.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^.]*')).join('.+')}$`, 'i');
// Paths are compared loosely on purpose: another spelling of an untrusted path is still untrusted.
const plain = (p) => { let s = String(p ?? ''); for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(s); if (d === s) break; s = d; } catch { break; } } const out = []; for (const x of s.split('/')) { if (x === '..') out.pop(); else if (x && x !== '.') out.push(x); } return `/${out.join('/')}`.toLowerCase(); };
// `*` is one path segment and a whole-segment `**` is any number of them, none included.
const pathRe = (p) => new RegExp(`^${plain(p).split('/').slice(1).map((x) => (x === '**' ? '(?:/.*)?' : `/${x.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}`)).join('')}$`);
const under = (pattern, path) => pattern == null || pathRe(pattern).test(plain(path));
export const isUntrusted = (list, t) => list.some((u) => hostRe(u.host).test(String(t.host ?? '')) && (u.port == null || Number(u.port) === Number(t.port)) && under(u.path, t.path));

export function checkGuardConfig(c) {
  if (!Array.isArray(c.untrusted) || !c.untrusted.length) return 'guard needs untrusted';
  for (const u of c.untrusted) if (!u || typeof u.host !== 'string' || !u.host || (u.port != null && !Number.isInteger(Number(u.port))) || (u.path != null && (typeof u.path !== 'string' || !/^\/[^?[\]{}\s]*$/.test(u.path)))) return 'guard untrusted entry';
  if (c.queries != null && typeof c.queries !== 'boolean') return 'guard queries must be true or false';
  const extra = Object.keys(c).filter((k) => !['mode', 'untrusted', 'queries'].includes(k)); if (extra.length) return `guard doesn't know ${extra.join(', ')}`;
  return null;
}

// One request. `off` is what the sandbox read, if its changes are off. `mark` in the answer means:
// record that this sandbox is about to read something untrusted, and refuse if that can't be saved.
export function decideGuard(config, target, body, off) {
  const method = String(target.method ?? '').toUpperCase(), reads = READS.has(method), bad = isUntrusted(config.untrusted, target);
  if (off && !reads) return { allow: false, code: 'latch_changes_off', reason: `changes are off: this sandbox has read ${off.host}, which isn't trusted. A person can turn them back on` };
  if (off && bad && body?.length) return { allow: false, code: 'latch_body_to_untrusted', reason: 'a body to an address the task does not trust' };
  if (off && bad && target.query && !config.queries) return { allow: false, code: 'latch_query_to_untrusted', reason: 'a query string to an address the task does not trust' };
  // Any answer from an untrusted address can carry a stranger's text, whatever the method was.
  return bad ? { allow: true, code: 'latch_untrusted_read', mark: !off } : { allow: true, code: off ? 'latch_read_trusted' : 'latch_open' };
}

export function guardState(file = GUARD_FILE) {
  // A file that is there but can't be read stops everything, rather than looking like a clean start.
  const all = () => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  const save = (s) => { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(`${file}.tmp`, JSON.stringify(s, null, 1), { mode: 0o600 }); renameSync(`${file}.tmp`, file); };
  return {
    file, all, get: (id) => all()[id] ?? null,
    mark: (id, t, at) => { const s = all(); s[id] ??= { at: new Date(at).toISOString(), host: String(t.host), path: String(t.path), refused: 0 }; save(s); },
    refuse: (id, t) => { const s = all(); if (!s[id]) return; s[id].refused++; s[id].last = `${t.method} ${t.host}${t.path}`.slice(0, 200); save(s); },
    clear: (id) => { const s = all(), had = s[id] ?? null; delete s[id]; save(s); return had; },
  };
}
