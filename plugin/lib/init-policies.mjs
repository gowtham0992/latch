// latch init: turns the policy a sandbox already runs into the three Latch needs, so nobody has to
// write them by hand. The user answers one question: which reads come from people or places they
// don't trust. Then:
//
//   task.yaml       everything the sandbox allows now, minus those untrusted reads
//   read-only.yaml  every read (trusted and untrusted), no change of any kind
//   stop.yaml       no network rules at all
//
// That gives Latch's rule by construction: no policy allows an untrusted read and a change.
import YAML from 'yaml';
import { hostsOverlap, under } from './match.mjs';

const PROVIDER = /^_provider_/;
const READ = new Set(['GET', 'HEAD']);
// OpenShell's access presets for HTTP, spelled out as rules. `full` stays as it is: it means anything.
export const PRESETS = { 'read-only': ['GET', 'HEAD', 'OPTIONS'], 'read-write': ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH'] };
const allow = (methods, path = '/**') => methods.map((method) => ({ allow: { method, path } }));
const whereOf = (e) => `${e.host}${e.port ? `:${e.port}` : ''}`;

// Every rule in a policy, numbered, with what it allows. Provider rules (added by OpenShell for a
// credential provider, and in force under every policy anyway) are left out.
//   read    it only reads
//   whole   it is an endpoint that allows changes and has no rules of its own to choose from:
//           no protocol (OpenShell then ignores any rules), or a preset that includes changes
//   http    OpenShell can look inside it, so it can be cut down to GET and HEAD
export function rulesOf(doc) {
  const out = [];
  for (const [name, p] of Object.entries(doc?.network_policies ?? {})) {
    if (PROVIDER.test(name)) continue;
    (p?.endpoints ?? []).forEach((e, ei) => {
      const where = whereOf(e), at = { where, host: String(e.host ?? ''), port: e.port ?? null }, http = Boolean(e.host) && e.tls !== 'skip' && (!e.protocol || e.protocol === 'rest');
      if (e.protocol && Array.isArray(e.rules)) {
        e.rules.forEach((r, ri) => {
          const method = String(r?.allow?.method ?? '*').toUpperCase(), path = String(r?.allow?.path ?? '/**');
          out.push({ name, ei, ri, ...at, method, path, read: READ.has(method), whole: false, http });
        });
      } else if (e.protocol === 'rest' && e.access === 'read-only') out.push({ name, ei, ri: null, ...at, method: 'GET', path: '/**', read: true, whole: false, http });
      else out.push({ name, ei, ri: null, ...at, method: 'ANY', path: '/**', read: false, whole: true, http });
    });
  }
  return out.map((r, i) => ({ ...r, n: i + 1, text: `${r.method} ${r.where}${r.path}` }));
}

const clone = (x) => JSON.parse(JSON.stringify(x));
// The policy with only the rules `keep` says yes to: true keeps a rule as it is, a list replaces
// it. Endpoints left with no rules are removed, and policies left with no endpoints too (an
// endpoint with an empty rule list would allow nothing on some versions and everything on others,
// so it is never written). Presets are written out as rules, so what is allowed can be read.
function filtered(doc, keep) {
  const out = clone(doc);
  delete out.network_policies;
  const net = {};
  const rules = rulesOf(doc);
  for (const [name, p] of Object.entries(doc?.network_policies ?? {})) {
    if (PROVIDER.test(name)) continue;
    const endpoints = [];
    (p?.endpoints ?? []).forEach((e, ei) => {
      const kept = rules.filter((r) => r.name === name && r.ei === ei).map((r) => ({ r, k: keep(r) })).filter((x) => x.k);
      if (!kept.length) return;
      const copy = clone(e), preset = e.protocol === 'rest' ? PRESETS[e.access] : null;
      if (kept[0].r.ri !== null) copy.rules = kept.flatMap(({ r, k }) => (k === true ? [e.rules[r.ri]] : k));
      else if (Array.isArray(kept[0].k)) { delete copy.access; Object.assign(copy, { protocol: 'rest', enforcement: 'enforce', rules: kept[0].k }); }
      else if (preset) { delete copy.access; copy.rules = allow(preset); }
      endpoints.push(copy);
    });
    if (endpoints.length) net[name] = { ...clone(p), endpoints };
  }
  out.network_policies = net;
  return out;
}
const endpoints = (doc) => Object.values(doc.network_policies ?? {}).flatMap((p) => p.endpoints ?? []);

// Picks rules by number, or by host. A number is one read. A host is everything there: its reads
// are untrusted, and its changes (`drop`) leave the task policy too, so a task never talks to it.
export function pick(rules, words) {
  const untrusted = new Set(), drop = new Set();
  for (const w of words) {
    if (/^\d+$/.test(w)) { untrusted.add(Number(w)); continue; }
    const here = rules.filter((r) => r.where === w || r.host === w || `${r.where}${r.path}` === w), reads = here.filter((r) => r.read || r.whole || r.method === '*');
    if (!reads.length) throw new Error(here.length ? `nothing can be read on ${w}: this policy only sends to it` : `this policy doesn't name ${w}`);
    for (const r of here) (reads.includes(r) ? untrusted : drop).add(r.n);
  }
  return { untrusted: [...untrusted], drop: [...drop] };
}

// untrusted: the numbers (from rulesOf) of the reads the user doesn't trust.
// drop: changes on an untrusted host, left out of every policy.
export function splitPolicy(source, untrusted, drop = []) {
  const doc = clone(source), warnings = [];
  // `tls: terminate` is an older spelling of the default, and OpenShell 0.1.12 refuses it.
  const old = endpoints(doc).filter((e) => e.tls === 'terminate'); old.forEach((e) => delete e.tls);
  if (old.length) warnings.push(`Left out \`tls: terminate\` on ${old.length} endpoint${old.length === 1 ? '' : 's'}: it is OpenShell's default now, and its linter refuses the old spelling.`);
  const rules = rulesOf(doc), bad = new Set(untrusted.map(Number)), gone = new Set(drop.map(Number));
  if (gone.size) warnings.push(`${rules.filter((r) => gone.has(r.n)).map((r) => r.text).join(', ')} ${gone.size === 1 ? 'is a change on a host' : 'are changes on hosts'} you don't trust, so no policy allows ${gone.size === 1 ? 'it' : 'them'} now. To keep ${gone.size === 1 ? 'it' : 'them'} in tasks, pick single reads by number instead of the host.`);
  for (const n of bad) {
    const r = rules.find((x) => x.n === n);
    if (!r) throw new Error(`there is no rule ${n}`);
    if (!r.read && !r.whole && r.method !== '*') throw new Error(`rule ${n} (${r.text}) is not a read; only reads can be untrusted`);
    if (!r.http) throw new Error(`rule ${n} (${r.text}) is not plain HTTP that OpenShell can look inside, so it can't be cut down to reads`);
  }
  if (!bad.size) warnings.push('Nothing is marked untrusted, so Latch will never need to switch to read-only.');
  const open = rules.filter((r) => r.whole && !bad.has(r.n) && !gone.has(r.n));
  if (open.length) warnings.push(`${[...new Set(open.map((r) => r.where))].join(', ')} ${open.length === 1 ? 'allows' : 'allow'} changes, with no rule that only reads, so read-only leaves ${open.length === 1 ? 'it' : 'them'} out. Add read rules there (protocol: rest) if the assistant should still read ${open.length === 1 ? 'it' : 'them'} between tasks.`);
  for (const r of rules) {
    if (!r.whole && r.method === '*') warnings.push(`${r.text} allows every method; read-only keeps only GET and HEAD on it.`);
    if (r.read && /\*\*?$/.test(r.path) && !bad.has(r.n) && rules.some((x) => bad.has(x.n) && x.where === r.where && x.n !== r.n)) warnings.push(`${r.text} is trusted, and it is on the same address as a source you don't trust. If it covers that source, split it into narrower rules by hand.`);
  }
  const reads = (r) => allow(['GET', 'HEAD'], r.path);
  const task = filtered(doc, (r) => !bad.has(r.n) && !gone.has(r.n));
  const read = filtered(doc, (r) => (r.whole ? (bad.has(r.n) ? reads(r) : false) : r.ri === null ? reads(r) : r.read ? true : r.method === '*' && r.http ? reads(r) : false));
  // Read-only has to be enforced, not logged, and OpenShell wants one host written one way.
  for (const e of endpoints(read)) { e.enforcement = 'enforce'; delete e.tls; }
  // So does the task policy wherever it shares an address with an untrusted read.
  const badAt = new Set(rules.filter((r) => bad.has(r.n)).map((r) => r.where)), logged = new Set();
  for (const e of endpoints(task)) if (badAt.has(whereOf(e)) && e.protocol && e.protocol !== 'tcp' && e.enforcement !== 'enforce') { e.enforcement = 'enforce'; logged.add(whereOf(e)); }
  if (logged.size) warnings.push(`The rules for ${[...logged].join(', ')} were only logged, not enforced. Both policies now enforce them, or the untrusted read would still get through.`);
  // Say the untrusted reads out loud as well: OpenShell applies a deny over any allow, so a wider
  // allow added to the task policy later still can't let them in. Exact paths only, because a deny
  // on a pattern could also cover something the task needs.
  for (const e of endpoints(task)) {
    if (!Array.isArray(e.rules) || !e.protocol) continue;
    const here = rules.filter((r) => bad.has(r.n) && r.where === whereOf(e) && !/[*?[{]/.test(r.path));
    const add = [...new Set(here.map((r) => r.path))].flatMap((path) => (e.rules.some((k) => k.allow?.path === path) ? ['GET', 'HEAD'] : ['*']).map((method) => ({ method, path })));
    if (add.length) e.deny_rules = [...(e.deny_rules ?? []), ...add];
  }
  const stop = filtered(doc, () => false);
  stop.network_policies = {};
  return { task, read, stop, warnings, rules };
}

// The guard matches addresses itself, so it can be told of part of a host the policy allows whole,
// such as api.github.com/repos/**. The host must be one the policy names.
export function pickForGuard(rules, words) {
  const parts = [], rest = [];
  for (const w of words) {
    const m = w.match(/^([^/\s]+?)(?::(\d+))?(\/\S*)$/); if (!m) { rest.push(w); continue; }
    const [, host, port, asked] = m, path = asked.endsWith('/') ? `${asked}**` : asked, here = rules.filter((r) => r.host.toLowerCase() === host.toLowerCase() && (!port || String(r.port) === port));
    if (!here.length) throw new Error(`this policy doesn't name ${host}${port ? `:${port}` : ''}`);
    if (/[?[\]{}]/.test(path)) throw new Error(`${w}: use * for one part of a path and ** for any number`);
    parts.push({ host, ...(port ? { port: Number(port) } : {}), ...(path === '/**' ? {} : { path }) });
  }
  return { untrusted: pick(rules, rest).untrusted, parts };
}

// A stranger's text can often be reached another way than the one that was marked: an issue is also
// on github.com, and in the answer to a GraphQL query. This names what the policy allows beside an
// address marked in part, and any GitHub host left unmarked beside one that is.
const GITHUB = /(^|\.)github(usercontent)?\.com$/i;
export function besideMarked(rules, untrusted) {
  const at = (u, r) => hostsOverlap(u.host, r.host) && (u.port == null || !r.port || Number(u.port) === Number(r.port)), whole = (r) => untrusted.some((u) => at(u, r) && u.path == null);
  const wider = rules.filter((r) => !whole(r) && untrusted.some((u) => at(u, r) && u.path !== r.path && under(r.path || '/**', u.path.replace(/\*+/g, 'x'))));
  const twin = untrusted.some((u) => GITHUB.test(u.host)) ? rules.filter((r) => GITHUB.test(r.host) && !untrusted.some((u) => at(u, r))) : [];
  return [...new Set([...wider, ...twin].map((r) => r.where.replace(/:443$/, '')))];
}
export const besideText = (hosts) => `This policy also allows addresses on ${hosts.join(' and ')} that you didn't mark, and reading those leaves changes on. If the same people's text is there too, mark the whole host. (On GitHub it is: mark both github.com and api.github.com.)`;

// The guard's one policy: what the sandbox allows now, with Latch's middleware on every address, so
// OpenShell can look inside each request and ask. `always` are hosts the agent can't work without
// (its own model): left as they are, and never asked about.
export function guardPolicy(source, untrusted, { parts = [], trusted = [], always = [], name = 'latch', queries = false, pause = false } = {}) {
  const doc = clone(source), rules = rulesOf(doc), bad = new Set(untrusted.map(Number)), keep = new Set(always.map((h) => h.toLowerCase()));
  if (!bad.size && !parts.length) throw new Error('name at least one address you don\'t trust, or the guard has nothing to watch for');
  const on = (e) => !keep.has(String(e.host ?? '').toLowerCase());
  const missing = always.filter((h) => !endpoints(doc).some((e) => String(e.host).toLowerCase() === h.toLowerCase())); if (missing.length) throw new Error(`this policy doesn't name ${missing.join(', ')}`);
  const both = [...rules.filter((r) => bad.has(r.n)).map((r) => r.host), ...parts.map((u) => u.host)].filter((h) => [...keep].some((k) => hostsOverlap(h, k))); if (both.length) throw new Error(`${both[0]} can't be both untrusted and always open`);
  // OpenShell never asks about a host the exclusion covers, even one that is also listed.
  const hidden = endpoints(doc).find((e) => e.host && on(e) && [...keep].some((k) => hostsOverlap(e.host, k))); if (hidden) throw new Error(`--always ${[...keep].find((k) => hostsOverlap(hidden.host, k))} also covers ${hidden.host}, so OpenShell would never ask about it. Name only the agent's own model`);
  const blind = endpoints(doc).filter((e) => on(e) && (!e.host || e.tls === 'skip' || (e.protocol && e.protocol !== 'rest')));
  if (blind.length) throw new Error(`OpenShell can't ask about each request to ${[...new Set(blind.map(whereOf))].join(', ')} (it isn't plain HTTP), so a change could slip past. Take it out of the policy, or pass --always if the agent needs it and you accept that`);
  const opened = [];
  for (const e of endpoints(doc)) {
    if (e.tls === 'terminate') delete e.tls;
    if (!on(e)) continue;
    if (!e.protocol) { opened.push(whereOf(e)); e.protocol = 'rest'; if (!e.rules?.length && !e.access) e.access = 'full'; }
    e.enforcement = 'enforce';
  }
  const seen = new Set(), list = [];
  for (const r of rules.filter((x) => bad.has(x.n))) {
    const { host, port } = r, exact = /^\/[^*?[{]*(\/\*\*)?$/.test(r.path) && r.path !== '/**';
    const u = { host, ...(port ? { port: Number(port) } : {}), ...(exact ? { path: r.path } : {}) }, k = JSON.stringify(u); if (!seen.has(k)) { seen.add(k); list.push(u); }
  }
  list.push(...parts);
  // Part of an untrusted host that only you can write. A whole host, or one nobody marked, makes no sense here.
  const own = trusted.length ? pickForGuard(rules, trusted) : { parts: [], untrusted: [] }, odd = own.untrusted.length || own.parts.some((u) => !u.path || u.host.includes('*')) ? 'give a host and a path that only you can write' : own.parts.some((u) => !list.some((x) => hostsOverlap(x.host, u.host))) ? 'it isn\'t on an address you marked untrusted, so it is trusted already' : ''; if (odd) throw new Error(`--trusted ${trusted.join(',')}: ${odd}`);
  // OpenShell takes 32 hosts per entry. Hosts that overlap stay in one, or one request would be asked about twice.
  const hosts = [...new Set(endpoints(doc).filter(on).map((e) => String(e.host).toLowerCase()))], groups = []; let kin = [];
  for (const h of hosts) { const near = kin.filter((k) => k.some((x) => hostsOverlap(x, h))); kin = [...kin.filter((k) => !near.includes(k)), [...near.flat(), h]]; }
  for (const k of kin) { if (k.length > 32) throw new Error(`more than 32 addresses overlap (${k.slice(0, 3).join(', ')}, …), and OpenShell takes 32 in one entry`); const g = groups.find((x) => x.length + k.length <= 32); if (g) g.push(...k); else groups.push([...k]); }
  if (groups.length > 10) throw new Error('more addresses than OpenShell lets one middleware cover (320)');
  doc.network_middlewares = { ...(doc.network_middlewares ?? {}) };
  const order = Math.max(0, ...Object.values(doc.network_middlewares).map((m) => Number(m?.order ?? 0))) + 1;
  groups.forEach((include, i) => { doc.network_middlewares[groups.length > 1 ? `latch-guard-${i + 1}` : 'latch-guard'] = { middleware: name, order: order + i, config: { mode: 'guard', untrusted: list, ...(own.parts.length ? { trusted: own.parts } : {}), ...(queries ? { queries: true } : {}), ...(pause ? { pause: true } : {}) }, on_error: 'fail_closed', endpoints: { include, ...(keep.size ? { exclude: [...keep] } : {}) } }; });
  for (const n of Object.keys(doc.network_policies ?? {})) if (PROVIDER.test(n)) delete doc.network_policies[n];
  // NemoClaw wants a name on every rule group; OpenShell doesn't mind one.
  for (const [n, p] of Object.entries(doc.network_policies ?? {})) doc.network_policies[n] = { name: p.name ?? n, ...p };
  return { policy: doc, untrusted: list, hosts, opened: [...new Set(opened)], beside: besideMarked(rules, list) };
}

const HEAD = {
  guard: '# Written by `latch init --guard`: what this sandbox allowed before, with Latch\'s middleware on\n# every address. Once the sandbox reads an untrusted address, every change is refused until a\n# person runs `latch reset`.\n',
  task: '# Task policy, written by `latch init` from the sandbox\'s own policy: everything it allowed,\n# minus the reads marked untrusted. Latch loads it when the owner starts a task.\n',
  read: '# Read-only policy, written by `latch init`: every read the sandbox allowed, including the\n# untrusted ones, and no change of any kind. Latch loads it before an untrusted read, and at rest.\n',
  stop: '# Stop policy, written by `latch init`: no network rules. Loaded by /latch stop. (A credential\n# provider\'s own rules still apply under every policy.)\n',
};
export const yamlOf = (which, doc) => HEAD[which] + YAML.stringify(doc, { lineWidth: 0 });
