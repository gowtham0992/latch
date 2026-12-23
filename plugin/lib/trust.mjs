// What counts as untrusted, worked out from the two OpenShell policies the user already wrote.
//
//   trusted   = a request the task policy allows (the user said a task may do this)
//   untrusted = a request the read-only policy allows and the task policy does not
//               (the user lets the assistant read it, but never while it can make changes)
//   neither   = a request no policy allows; OpenShell refuses it, so Latch has nothing to do
//
// So nothing about any one home, inbox or website is written into Latch. OpenShell still
// enforces both policies; this only lets Latch switch to read-only before an untrusted read
// instead of letting OpenShell refuse it.
import { readFileSync } from 'node:fs';
import YAML from 'yaml';
import { PRESETS } from './init-policies.mjs';

// A policy file -> its network endpoints: { policy, host, port, rules } where rules is a list of
// { method, path }, or null when the endpoint has no L7 rules (every method and path allowed).
export function endpointsOf(text) {
  return endpointsOfDoc(YAML.parse(text) ?? {});
}
// The same from an already-parsed policy (for example OpenShell's `policy get -o json`).
export function endpointsOfDoc(doc) {
  const out = [];
  for (const [policy, p] of Object.entries(doc.network_policies ?? {})) {
    for (const e of p?.endpoints ?? []) {
      if (!e?.host) continue;
      const rules = Array.isArray(e.rules) ? e.rules.map((r) => r?.allow).filter(Boolean).map((a) => ({ method: String(a.method ?? '*').toUpperCase(), path: String(a.path ?? '/**') })) : (PRESETS[e.access]?.map((method) => ({ method, path: '/**' })) ?? null);
      out.push({ policy, host: String(e.host).toLowerCase(), port: e.port == null ? null : Number(e.port), rules });
    }
  }
  return out;
}
export const endpointsIn = (file) => endpointsOf(readFileSync(file, 'utf8'));

// Glob as OpenShell writes it: `*` stays within one path segment (or host label), `**` crosses them.
function glob(pattern, sep) {
  const body = String(pattern).split('**').map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join(`[^${sep}]*`)).join('.*');
  return new RegExp(`^${body}$`, 'i');
}

export function allows(endpoints, req) {
  return endpoints.some((e) => glob(e.host, '.').test(req.host)
    && (e.port === null || e.port === req.port)
    && (e.rules === null || e.rules.some((r) => (r.method === '*' || r.method === req.method) && glob(r.path, '/').test(req.path))));
}

// For a request seen in OpenShell's log, where the port may be missing: a missing port matches any.
export function allowsLoose(endpoints, req) {
  return endpoints.some((e) => glob(e.host, '.').test(req.host)
    && (e.port === null || req.port == null || e.port === Number(req.port))
    && (e.rules === null || e.rules.some((r) => (r.method === '*' || r.method === req.method) && glob(r.path, '/').test(req.path))));
}
// The same request as a URL, for labels.
export const urlOf = (q) => `${Number(q.port) === 443 ? 'https' : 'http'}://${q.host}${q.port && ![80, 443].includes(Number(q.port)) ? `:${q.port}` : ''}${q.path ?? '/'}`;

const URL_RE = /\bhttps?:\/\/[^\s'"`<>|;)\\]+/gi;
// Commands that can reach the network without a literal address Latch can read.
const NET_TOOLS = /(^|[\s;&|(`$/])(curl|wget|nc|ncat|socat|telnet|ssh|scp|python3?|node|perl|ruby|php|busybox)\b/;

// The requests a shell command will make, as far as its text shows. `unknown` is set when it
// uses a network tool and Latch can't read where to: Latch then treats it as untrusted.
export function requestsIn(command) {
  const cmd = String(command ?? '');
  const explicit = cmd.match(/(?:-X|--request)[\s=]*['"]?([A-Za-z]+)/)?.[1];
  const method = (explicit ?? (/\s(-I|--head)\b/.test(cmd) ? 'HEAD' : /\s(-d|--data[\w-]*|-F|--form|--json|-T|--upload-file)\b/.test(cmd) ? 'POST' : 'GET')).toUpperCase();
  const reqs = [];
  for (const raw of cmd.match(URL_RE) ?? []) {
    try {
      const u = new URL(raw);
      reqs.push({ url: `${u.protocol}//${u.host}${u.pathname}`, host: u.hostname.toLowerCase(), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80), method, path: decodeURIComponent(u.pathname) || '/', query: u.search.length > 1 });
    } catch { return { reqs, unknown: true }; }
  }
  // A literal address is only trusted if the command can't also reach somewhere else unseen:
  // a variable or `$(...)` outside a header or body value, eval, base64, or piping into a shell.
  const unknown = NET_TOOLS.test(cmd) && (!reqs.length || hiddenTarget(cmd));
  return { reqs, unknown };
}

const VALUE_FLAGS = new Set(['-H', '--header', '-d', '--data', '--data-raw', '--data-binary', '--data-urlencode', '--json', '-F', '--form', '-u', '--user', '-A', '--user-agent', '-o', '--output', '-w', '--write-out', '-m', '--max-time', '-X', '--request']);
// Shell words, roughly: quotes kept together. Enough to see which flag a value belongs to.
const words = (cmd) => cmd.match(/(?:[^\s'"]+|'[^']*'|"(?:\\.|[^"\\])*")+/g) ?? [];
function hiddenTarget(cmd) {
  if (/\beval\b|base64|\|\s*(ba|da|z)?sh\b|\bsource\b/.test(cmd)) return true;
  const w = words(cmd);
  return w.some((t, i) => /\$[{(A-Za-z_]|`/.test(t) && !VALUE_FLAGS.has(w[i - 1]) && !/^--?[\w-]+=/.test(t));
}

// Does this command send anything of its own to an untrusted address? A read-only policy can't
// stop it: OpenShell's path rules ignore the query string, and a query matcher in 0.1.12 still
// lets unlisted parameters through, so a page Latch may read would receive whatever a request
// carries (checked live, 20 December). Latch refuses the plain forms: a query string, a header
// other than Authorization (OpenShell only sends the credential to its provider's host), a body,
// cookies, a referrer or a user agent. It reads the command's text, so it is a backstop.
// Not a list of flags to refuse but a list to allow: anything else (an unlisted flag, a config
// file, a variable, a user part in the address) is refused, since curl has too many ways to send.
const CURL_FLAGS = new Set(['--silent', '--show-error', '--location', '--fail', '--include', '--head', '--verbose', '--compressed', '--globoff']);
const CURL_LETTERS = new Set([...'sSLfiIv']);
const CURL_VALUE = { '-m': 'n', '--max-time': 'n', '--connect-timeout': 'n', '--retry': 'n', '-o': 'file', '--output': 'file', '-w': 'out', '--write-out': 'out', '-X': 'method', '--request': 'method', '-H': 'header', '--header': 'header' };
const unq = (t) => t.replace(/^(['"])(.*)\1$/s, '$2');
function valueOk(kind, v) {
  if (kind === 'n') return /^\d+(\.\d+)?$/.test(v);
  if (kind === 'method') return /^(GET|HEAD)$/i.test(v);
  if (kind === 'header') return /^authorization:\s*bearer \$\{?HOME_TOKEN\}?$/i.test(v.replace(/['"]/g, ''));
  if (kind === 'file') return /^[\w./-]+$/.test(v) && !/(^|\/)\.\.(\/|$)/.test(v);
  return !/[$`]/.test(v);   // -w: printed locally
}
function curlArgsOk(args) {
  for (let i = 0; i < args.length; i++) {
    const t = unq(args[i]);
    if (/^https?:\/\//i.test(t)) {
      if (/[$`]/.test(t)) return 'something Latch cannot read in its address';
      try { const u = new URL(t); if (u.username || u.password) return 'data in its address'; if (u.search.length > 1 || t.includes('?')) return 'data in its address'; } catch { return 'an address Latch cannot read'; }
      continue;
    }
    const long = t.match(/^(--[\w-]+)(?:=(.*))?$/s);
    if (long) {
      if (CURL_FLAGS.has(long[1]) && long[2] === undefined) continue;
      const kind = CURL_VALUE[long[1]]; if (!kind) return `an option Latch does not allow (${long[1]})`;
      const v = long[2] ?? unq(args[++i] ?? ''); if (!valueOk(kind, v)) return kind === 'header' ? 'a header of its own' : `a value Latch does not allow for ${long[1]}`;
      continue;
    }
    if (/^-[A-Za-z]/.test(t)) {
      for (let j = 1; j < t.length; j++) {
        const flag = `-${t[j]}`;
        if (CURL_LETTERS.has(t[j])) continue;
        const kind = CURL_VALUE[flag]; if (!kind) return `an option Latch does not allow (${flag})`;
        const v = t.slice(j + 1) || unq(args[++i] ?? ''); if (!valueOk(kind, v)) return kind === 'header' ? 'a header of its own' : `a value Latch does not allow for ${flag}`;
        break;
      }
      continue;
    }
    if (t === '') continue;
    // Redirections are local: 2>&1, >file, 2>/dev/null, or > followed by a file.
    if (/^\d*>>?(&\d+)?$/.test(t)) { if (!/&/.test(t)) i++; continue; }
    if (/^\d*>>?[\w./-]+$/.test(t)) continue;
    return 'an argument Latch cannot check';
  }
  return null;
}
// Only addresses the read-only policy would let through matter: anything it refuses, OpenShell
// refuses and logs (that log is what receipts and Sam's questions are built from).
export function sendsData(command, untrusted, read = null) {
  const targets = untrusted.filter((u) => u.url && (!read || allows(read, u)));
  if (!targets.length) return null;
  if (targets.some((u) => u.query)) return 'data in its address';
  // Each command in a chain on its own. Only curl may reach an untrusted address, and only plainly.
  for (const seg of String(command ?? '').split(/&&|\|\||(?<![>&])&(?![>&])|[;|\n]/)) {
    const w = words(seg.trim()); let k = 0;
    while (k < w.length && /^[A-Za-z_]\w*=/.test(w[k])) k++;   // VAR=value before the program
    if (k >= w.length) continue;
    const prog = unq(w[k]).split('/').pop();
    if (prog === 'curl') { const why = curlArgsOk(w.slice(k + 1)); if (why) return why; }
    else if (NET_TOOLS.test(` ${prog}`)) return `a program Latch cannot check (${prog})`;
  }
  return null;
}

// Labels: [{ url: 'http://host:8710/inbox/others', label: 'email from people outside the family' }].
// The longest matching prefix wins; otherwise the label names the address.
export function labelFor(req, labels = []) {
  const hit = labels.filter((l) => req.url.toLowerCase().startsWith(String(l.url).toLowerCase())).sort((a, b) => b.url.length - a.url.length)[0];
  return hit?.label ?? `content from ${req.host}`;
}

// One command -> what it reads that this task doesn't trust.
// strict: for a run without changes, where the sandbox may let a read through that Latch misread.
// Then anything the task policy doesn't allow counts as untrusted, so a command Latch can't read
// properly (quotes spliced into an address, `{a,b}` globs, `&&` chains with another method, `//`)
// still marks the chat. With changes on, the task policy itself refuses what Latch misreads.
export function classify(command, { task, read, labels }, { strict = false } = {}) {
  const { reqs, unknown } = requestsIn(command);
  const untrusted = [], trusted = [];
  for (const r of reqs) {
    if (allows(task, r)) trusted.push(r);
    else if (strict || allows(read, r)) untrusted.push({ ...r, label: labelFor(r, labels) });
  }
  if (unknown) untrusted.push({ url: null, host: null, label: 'something Latch could not trace (a command whose address it could not read)' });
  return { untrusted, trusted };
}
