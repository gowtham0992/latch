// Latch's guard: the same rule as the plugin, for any agent in an OpenShell sandbox, including one
// that runs inside it, where a plugin can't switch its own policy. OpenShell asks Latch's
// middleware about every request the policy allows. Once a sandbox has read an address you don't
// trust, the guard refuses every change from it, until a person on the host says otherwise.
//
// The state is one small file on the host: which sandboxes have read something untrusted, and
// when. The sandbox can't see it, and it survives a restart.
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isTrusted, isUntrusted } from './match.mjs';
import { askedOfGitHub, onlyAsks, pushes } from './asks.mjs';

export { isUntrusted, under } from './match.mjs';
export const GUARD_FILE = join(homedir(), '.latch', 'guard.json');
export const READS = new Set(['GET', 'HEAD', 'OPTIONS']);
// With `pause`, the first read of an untrusted address is refused once, so the agent can finish its
// other changes while it still can. OpenShell shows the agent only a reason code (64 characters,
// lowercase and underscores), so the code is the message.
export const PAUSE_CODE = 'latch_do_other_changes_first_then_repeat_this_to_go_read_only';
// The same goes for a refused change. These words were tried against others (docs/evidence.md): with
// "tell_the_user" the agent asked the person to make the stranger's change, and never said to check.
export const OFF_CODE = 'latch_changes_off_dont_retry_warn_user_to_check_sender_first';
// OpenShell can't show a middleware the inside of a compressed upload, so Latch can't watch one.
export const COMPRESSED_CODE = 'latch_compressed_upload_refused_send_it_uncompressed';
const PAUSE_MS = 10 * 60_000;

// What a person is told when a change is refused after an untrusted read. The address comes from the
// sandbox, so only the plainest characters are kept: nothing a chat would turn into a link or markup.
const line = (s, n = 120) => { const x = String(s ?? '').replace(/[^\w./~-]+/g, '?').replace(/\/{2,}/g, '/'); return x.length > n ? `${x.slice(0, n)}…` : x; };
export const tellText = (off, t, name) => `Latch: OpenShell refused a change in ${line(name, 60) || 'a sandbox'}: ${line(t.method, 10)} ${line(`${t.host}${t.path}`)}. It had read ${line(`${off.host}${off.path}`)} first, which you don't trust, so a stranger may have asked for this. Your agent may now ask you to do it yourself. Check who asked before you do.`;

export function checkGuardConfig(c) {
  if (!Array.isArray(c.untrusted) || !c.untrusted.length) return 'guard needs untrusted';
  for (const u of c.untrusted) if (!u || typeof u.host !== 'string' || !u.host || (u.port != null && !Number.isInteger(Number(u.port))) || (u.path != null && (typeof u.path !== 'string' || !/^\/[^?[\]{}\s]*$/.test(u.path)))) return 'guard untrusted entry';
  if (c.trusted != null && (!Array.isArray(c.trusted) || c.trusted.some((u) => !u || typeof u.host !== 'string' || !u.host || u.host.includes('*') || typeof u.path !== 'string' || !/^\/[^?[\]{}\s]*$/.test(u.path) || (u.port != null && !Number.isInteger(Number(u.port)))))) return 'guard trusted entry';
  for (const k of ['queries', 'pause']) if (c[k] != null && typeof c[k] !== 'boolean') return `guard ${k} must be true or false`;
  const extra = Object.keys(c).filter((k) => !['mode', 'untrusted', 'trusted', 'queries', 'pause'].includes(k)); if (extra.length) return `guard doesn't know ${extra.join(', ')}`;
  return null;
}

// Reading or changing goes by method, except that a read can ask to be taken for something else (an
// override header), and a WebSocket opened with a GET can send anything.
export const onlyReads = (t) => READS.has(String(t.method ?? '').toUpperCase()) && !t.override && !/^wss?$/i.test(t.scheme ?? '');
export const overrides = (headers) => (headers ?? []).some((h) => /^x-(http-)?method(-override)?$/i.test(h?.name ?? ''));

// An address the sandbox shouldn't trust, as far as this request goes.
export const suspect = (config, t) => isUntrusted(config.untrusted, t) && !pushes(t) && !isTrusted(config.trusted, t);

// One request. `off` is what the sandbox read, if its changes are off. `mark` in the answer means:
// record that this sandbox is about to read something untrusted, and refuse if that can't be saved.
export function decideGuard(config, target, body, off, paused = false) {
  const asks = onlyAsks(target, body), reads = onlyReads(target) || asks, bad = suspect(config, target), mayAsk = config.queries || askedOfGitHub(target);
  if (off && !reads) return { allow: false, code: OFF_CODE, reason: `changes are off: this sandbox has read ${off.host}, which isn't trusted. A person can turn them back on` };
  if (off && bad && (asks ? !mayAsk : body?.length)) return { allow: false, code: 'latch_body_to_untrusted', reason: 'a body to an address the task does not trust' };
  if (off && bad && target.query && !mayAsk) return { allow: false, code: 'latch_query_to_untrusted', reason: 'a query string to an address the task does not trust' };
  if (bad && !off && config.pause && !paused) return { allow: false, code: PAUSE_CODE, pause: true, reason: 'reading this turns changes off; finish other changes first, then ask again' };
  // Any answer from an untrusted address can carry a stranger's text, whatever the method was.
  return bad ? { allow: true, code: 'latch_untrusted_read', mark: !off } : { allow: true, code: off ? 'latch_read_trusted' : 'latch_open' };
}

// The state is one file, and only the service writes it. `latch reset` never touches it: it leaves a
// note beside it that names the one mark a person saw and cleared. So a reset can't undo a mark made
// at the same moment, and there is no lock to wait for.
export function guardState(file = GUARD_FILE) {
  const wrong = (why) => new Error(`${file} ${why}. Look into it, then delete it and start latch serve again`), note = (id) => `${file}.reset-${encodeURIComponent(id)}`;
  // Only a file that was never there is a clean start. One that has gone, can't be read, or holds
  // anything else stops everything.
  let seen = false;
  const all = () => {
    let text; try { text = readFileSync(file, 'utf8'); } catch (err) { if (err.code === 'ENOENT' && !seen) return {}; throw err.code === 'ENOENT' ? wrong('is gone') : err; }
    let s = null; try { s = JSON.parse(text); } catch { /* said below */ }
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.values(s).some((v) => !v || typeof v !== 'object' || Array.isArray(v))) throw wrong('isn\'t what Latch wrote');
    seen = true; return s;
  };
  const save = (to, text) => { writeFileSync(`${to}.tmp`, text, { mode: 0o600 }); renameSync(`${to}.tmp`, to); };
  const change = (fn) => { mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); const s = all(); fn(s); save(file, JSON.stringify(s, null, 1)); seen = true; };
  const nameOf = (g) => g.mark ?? g.at ?? g.paused;
  const cleared = (id, g) => { try { return readFileSync(note(id), 'utf8').trim() === nameOf(g); } catch { return false; } };
  const own = (s, id) => (Object.hasOwn(s, id) && !cleared(id, s[id]) ? s[id] : undefined);
  return {
    // `get` is what the sandbox read, once its changes are off. A pause alone leaves them on.
    file, all, get: (id) => { const g = own(all(), id); return g?.at ? g : null; },
    paused: (id, now) => { const p = own(all(), id)?.paused; return Boolean(p) && now - Date.parse(p) < PAUSE_MS; },
    pause: (id, now) => change((s) => { s[id] = { ...(own(s, id) ?? {}), paused: new Date(now).toISOString() }; }),
    mark: (id, t, at) => change((s) => { const g = own(s, id); if (!g?.at) s[id] = { ...(g ?? {}), at: new Date(at).toISOString(), mark: randomUUID(), host: String(t.host), path: String(t.path).slice(0, 500), refused: 0 }; }),
    refuse: (id, t) => change((s) => { const g = own(s, id); if (!g?.at) return; g.refused++; g.last = `${t.method} ${t.host}${t.path}`.slice(0, 200); }),
    // A pause on its own is cleared too, so the next chat gets one of its own. It isn't reported: nothing was off.
    clear: (id) => { const g = own(all(), id); if (!g) return null; save(note(id), `${nameOf(g)}\n`); return g.at ? g : null; },
  };
}
