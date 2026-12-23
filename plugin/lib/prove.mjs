// Latch's promise, proved with OpenShell's own prover (`openshell-prover check`), not only tested.
//
// The prover answers one question: is every request a candidate policy allows also allowed by a
// boundary policy? It covers the network (host, port, method, path), filesystem, process and
// Landlock settings, and gives a counterexample when the answer is no. Latch asks it:
//
//   at set-up   read-only allows only reads, and only on hosts the policies already name
//               the stop policy allows nothing beyond read-only
//               the task policy can't reach any untrusted source (each one checked on its own)
//   at run time the live policy, after every switch, allows nothing beyond the file Latch loaded
//               (plus a credential provider's read rules, which OpenShell adds under every policy)
//               Sam's one-off policy allows nothing beyond read-only plus his one request
//
// Anything but "within_boundary" (exceeds, unsupported, a timeout, no answer) counts as not proved.
import { execFile } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from 'yaml';

const PROVIDER = /^_provider_/;
const READ = new Set(['GET', 'HEAD']);
const clone = (x) => JSON.parse(JSON.stringify(x ?? {}));

// Runs the prover. Resolves { ok, result, counterexample, reason }; never throws.
export function prove(prover, boundaryFile, candidateFile, timeout = '10s') {
  return new Promise((resolve) => {
    execFile(prover, ['check', '-o', 'json', '--timeout', timeout, '--boundary', boundaryFile, candidateFile], { timeout: 30_000 }, (err, stdout) => {
      let j = null; try { j = JSON.parse(stdout); } catch {}
      if (!j) return resolve({ ok: false, result: 'no answer', reason: err?.message?.split('\n')[0] ?? 'the prover gave no answer' });
      resolve({ ok: j.result === 'within_boundary', result: j.result, counterexample: j.counterexample ?? null, reason: j.reason ?? null });
    });
  });
}

// A short, plain description of the prover's counterexample.
export function describeCounterexample(c) {
  if (!c) return '';
  if (typeof c === 'string') return c;
  const n = c.network ?? c;
  if (n?.method || n?.host) return `${n.method ?? ''} ${n.host ?? ''}${n.path ?? ''}`.trim();
  return JSON.stringify(c).slice(0, 160);
}

// Writes policies for the prover into a fresh folder and returns their paths.
export function writeAll(docs) {
  const dir = mkdtempSync(join(tmpdir(), 'latch-prove-'));
  return Object.fromEntries(Object.entries(docs).map(([k, d]) => { const f = join(dir, `${k}.yaml`); writeFileSync(f, typeof d === 'string' ? d : YAML.stringify(d)); return [k, f]; }));
}

// The live policy from `openshell policy get --full -o json`, as a policy file the prover reads.
export function livePolicy(live) {
  const p = clone(live?.policy);
  for (const v of Object.values(p.network_policies ?? {})) delete v?.name;
  return p;
}

// Could two host patterns match the same name? Two wildcards may, unless they end differently.
export function hostsMeet(a, b) {
  const re = (p) => new RegExp(`^${p.split('**').map((x) => x.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^.]*')).join('.*')}$`, 'i');
  if (a.includes('*') && b.includes('*')) { const end = (p) => p.slice(p.lastIndexOf('*') + 1).toLowerCase(); return end(a).endsWith(end(b)) || end(b).endsWith(end(a)); }
  return a.includes('*') ? re(a).test(b) : b.includes('*') ? re(b).test(a) : a === b;
}

// A missing port can match any port.
const portsMeet = (a, b) => a == null || b == null || Number(a) === Number(b);

// Every host and port any of these policies name, with the programs allowed there.
function hostsOf(docs) {
  const out = new Map();
  for (const d of docs) for (const p of Object.values(d?.network_policies ?? {})) for (const e of p?.endpoints ?? []) {
    const k = `${String(e.host).toLowerCase()}:${e.port}`;
    const bins = out.get(k)?.bins ?? new Set();
    for (const b of p?.binaries ?? []) bins.add(b?.path ?? b);
    out.set(k, { host: String(e.host).toLowerCase(), port: e.port, bins });
  }
  return [...out.values()];
}

// Is everything `candidate` allows allowed by `boundary` too? The prover can't take a boundary that
// has both wildcard and exact hosts (they treat private addresses differently), so those two halves
// are proved on their own: wildcard hosts within wildcard hosts, exact within exact. If both hold,
// so does the whole. In a real policy an exact host's rules can say less than a wildcard that also
// covers it, so where the two meet there is no answer, unless the boundary is only an idea
// (`ideal`: "any read on these hosts"), where adding the halves up is what is meant.
const wild = (e) => String(e?.host ?? '').includes('*');
const endsOf = (doc) => Object.values(doc?.network_policies ?? {}).flatMap((p) => p?.endpoints ?? []);
export async function proveWithin(prover, boundary, candidate, { ideal = false } = {}) {
  const B = endsOf(boundary), C = endsOf(candidate), whole = () => { const f = writeAll({ boundary, candidate }); return prove(prover, f.boundary, f.candidate); };
  if (!B.some(wild) || B.every(wild) || [...B, ...C].some((e) => !e?.host) || boundary.network_middlewares || candidate.network_middlewares) return whole();
  if (!ideal) for (const w of B.filter(wild)) for (const x of B.filter((e) => !wild(e))) if (portsMeet(w.port, x.port) && hostsMeet(String(w.host).toLowerCase(), String(x.host).toLowerCase())) return { ok: false, result: 'unsupported', counterexample: null, reason: `the prover can't compare ${w.host} and ${x.host} in one policy` };
  const half = (doc, want) => { const d = clone(doc); for (const [n, p] of Object.entries(d.network_policies ?? {})) { p.endpoints = (p.endpoints ?? []).filter((e) => wild(e) === want); if (!p.endpoints.length) delete d.network_policies[n]; } return d; };
  const f = writeAll({ bw: half(boundary, true), cw: half(candidate, true), be: half(boundary, false), ce: half(candidate, false) });
  const both = await Promise.all([prove(prover, f.bw, f.cw), prove(prover, f.be, f.ce)]);
  return both.find((p) => !p.ok) ?? both[0];
}

// The boundary "reads only": GET and HEAD on any path, on the hosts the read-only policy names, with
// its own filesystem and process settings. Read-only within this means it can change nothing.
export function readsBoundary(readDoc) {
  const b = clone(readDoc); b.network_policies = {};
  hostsOf([readDoc]).forEach((h, i) => {
    b.network_policies[`reads_${i}`] = { endpoints: [{ host: h.host, port: h.port, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/**' } }, { allow: { method: 'HEAD', path: '/**' } }] }], binaries: [...h.bins].map((path) => ({ path })) };
  });
  return b;
}

// A policy as it applies to one host, at its widest: what a "can it reach this?" question has to be
// asked of. The prover says a request "exceeds" when any version of it is refused, so a limit the
// question doesn't mention (some IP addresses only, a query, a wildcard host that leaves private
// addresses out) would look like "can't reach" when it can. Those limits are taken off first, and
// wildcard hosts that cover the host are read as the host itself.
const says = (v) => v != null && v !== '' && !(typeof v === 'object' && !Object.keys(v).length);
export function atHost(doc, host, port) {
  const d = clone(doc), h = String(host).toLowerCase();
  for (const [n, p] of Object.entries(d.network_policies ?? {})) {
    p.endpoints = (p.endpoints ?? []).filter((e) => portsMeet(e.port, port) && (!e.host || hostsMeet(String(e.host).toLowerCase(), h)));
    for (const e of p.endpoints) {
      e.host = h; delete e.allowed_ips;
      for (const r of e.rules ?? []) if (r?.allow) for (const k of Object.keys(r.allow)) if (!['method', 'path'].includes(k)) delete r.allow[k];
      if (e.deny_rules) { e.deny_rules = e.deny_rules.filter((r) => Object.entries(r ?? {}).every(([k, v]) => ['method', 'path'].includes(k) || !says(v))); if (!e.deny_rules.length) delete e.deny_rules; }
    }
    if (!p.endpoints.length) delete d.network_policies[n];
  }
  return d;
}

// A policy that allows exactly one request: used as a candidate ("can the task policy do this?")
// or added to a boundary ("read-only plus this one request").
export function oneRequest(base, { host, port, method, path, binaries = ['/usr/bin/curl'] }) {
  const b = clone(base); b.network_policies = {};
  b.network_policies.one_request = { endpoints: [{ host, port, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method, path } }] }], binaries: binaries.map((p) => ({ path: p })) };
  return b;
}
export function plus(doc, extra) {
  const b = clone(doc); b.network_policies = { ...(b.network_policies ?? {}), ...clone(extra.network_policies) }; return b;
}

// The untrusted reads: rules the read-only policy allows and the task policy doesn't. Each is
// proved unreachable from the task policy on its own.
export function untrustedRules(taskDoc, readDoc) {
  const key = (e, r) => `${String(e.host).toLowerCase()}:${e.port} ${String(r?.allow?.method).toUpperCase()} ${r?.allow?.path}`;
  const inTask = new Set();
  for (const p of Object.values(taskDoc?.network_policies ?? {})) for (const e of p?.endpoints ?? []) for (const r of e.rules ?? []) for (const m of String(r?.allow?.method ?? '*') === '*' ? ['GET', 'HEAD'] : [r.allow.method]) inTask.add(key(e, { allow: { method: m, path: r?.allow?.path ?? '/**' } }));
  const out = [];
  for (const [name, p] of Object.entries(readDoc?.network_policies ?? {})) {
    if (PROVIDER.test(name)) continue;
    for (const e of p?.endpoints ?? []) for (const r of e.rules ?? []) {
      if (!READ.has(String(r?.allow?.method).toUpperCase()) || inTask.has(key(e, r))) continue;
      out.push({ host: String(e.host).toLowerCase(), port: e.port, method: String(r.allow.method).toUpperCase(), path: r.allow.path, binaries: (p.binaries ?? []).map((b) => b?.path ?? b) });
    }
  }
  return out;
}

// The set-up proofs, on the three policy texts. Returns [{ name, ok, result, detail }].
export async function proveSetup(prover, { task, read, stop }) {
  const T = YAML.parse(task) ?? {}, R = YAML.parse(read) ?? {}, S = stop ? (YAML.parse(stop) ?? {}) : null;
  const out = [];
  const add = async (name, boundary, candidate, opts) => {
    const p = await proveWithin(prover, boundary, candidate, opts);
    out.push({ name, ok: p.ok, result: p.result, detail: describeCounterexample(p.counterexample) || p.reason || '' });
  };
  await add('read-only allows only reads', readsBoundary(R), R, { ideal: true });
  if (S) await add('the stop policy allows nothing beyond read-only', R, S);
  const bad = untrustedRules(T, R);
  if (!bad.length) out.push({ name: 'there is an untrusted source to keep from the task policy', ok: false, result: 'none', detail: 'read-only allows nothing the task policy does not' });
  out.push(...(await separation(prover, T, bad, { providers: false })));
  out.push(...(await denyHolds(prover, T, bad)));
  return out;
}

// Where the task policy also says "deny" for an untrusted read, prove the deny holds on its own:
// widen every allow rule on that endpoint to any method and any path, and the read is still out.
// So a careless later edit to the allow rules can't let strangers' mail into a task. Reported
// only where it holds; the proofs above are what Latch depends on.
export function widened(T) {
  const W = clone(T);
  for (const p of Object.values(W.network_policies ?? {})) for (const e of p?.endpoints ?? []) if (e.deny_rules?.length) e.rules = [{ allow: { method: '*', path: '/**' } }];
  return W;
}
export async function denyHolds(prover, T, bad) {
  const out = [], W = widened(T);
  const denies = (u) => Object.values(T.network_policies ?? {}).some((p) => (p?.endpoints ?? []).some((e) => e.deny_rules?.length && String(e.host).toLowerCase() === u.host && Number(e.port) === Number(u.port)));
  for (const u of bad.filter((x) => !/\*/.test(x.path) && !/\*/.test(x.host) && denies(x))) {
    const bins = [...new Set(Object.values(T.network_policies ?? {}).flatMap((p) => (p?.binaries ?? []).map((b) => b?.path ?? b)))];
    const f = writeAll({ wide: atHost(W, u.host, u.port), ...Object.fromEntries(bins.map((bin, i) => [`probe${i}`, oneRequest(T, { ...u, binaries: [bin] })])) });
    const results = []; for (let i = 0; i < bins.length; i++) results.push(await prove(prover, f.wide, f[`probe${i}`]));
    if (results.length && results.every((r) => r.result === 'exceeds_boundary')) out.push({ name: `an explicit deny keeps ${u.method} ${u.host}:${u.port}${u.path} out of the task policy even with every allow rule there widened to anything`, ok: true, result: 'exceeds_boundary', detail: '' });
  }
  return out;
}

// Each untrusted source, kept from a task policy T (its file: taskFile). For the live task policy
// (providers: true) a credential provider's endpoints count too: they apply under every policy,
// so a provider rule that reads an untrusted source would carry it past the switch.
export async function separation(prover, T, bad, { providers = true } = {}) {
  const out = [];
  const add = async (name, boundary, candidate) => {
    const p = await prove(prover, boundary, candidate);
    out.push({ name, ok: p.result === 'exceeds_boundary', result: p.result, detail: p.reason || '' });
  };
  // One probe per program: a probe naming two programs would "exceed" if either were refused,
  // even when the task policy lets the other one reach the source.
  const taskBins = [...new Set(Object.values(T.network_policies ?? {}).flatMap((p) => (p?.binaries ?? []).map((b) => b?.path ?? b)))];
  const taskEnds = Object.entries(T.network_policies ?? {}).filter(([n]) => providers || !PROVIDER.test(n)).flatMap(([, p]) => p?.endpoints ?? []);
  for (const u of bad) {
    // A probe asks about one request. For an exact path, "the task policy refuses this request" is
    // the whole answer; for a wildcard path or host it only says some request is refused, not all
    // of them. So a wildcard source must be kept apart from the task policy entirely: no endpoint
    // in the task policy may share its port and a host it could match.
    if (/\*/.test(u.path) || /\*/.test(u.host)) {
      const near = taskEnds.filter((e) => portsMeet(e.port, u.port) && hostsMeet(String(e.host).toLowerCase(), u.host));
      out.push({ name: `the task policy names nothing on ${u.host}:${u.port}, so it can't reach ${u.method} ${u.path} there`, ok: !near.length, result: near.length ? 'overlap' : 'separate',
        detail: near.length ? `the task policy has ${near.map((e) => `${e.host}:${e.port}`).join(', ')}; use exact paths for untrusted reads there` : '' });
      continue;
    }
    const bins = [...new Set([...u.binaries, ...taskBins])];
    // No programs named means no probe, and no probe must not mean "proved".
    if (!bins.length) { out.push({ name: `the task policy can't reach ${u.method} ${u.host}:${u.port}${u.path}`, ok: false, result: 'no programs', detail: 'neither policy names the programs allowed, so there is nothing to probe with' }); continue; }
    for (const bin of bins) {
      const f = writeAll({ here: atHost(T, u.host, u.port), probe: oneRequest(T, { ...u, binaries: [bin] }) });
      await add(`the task policy can't reach ${u.method} ${u.host}:${u.port}${u.path} (with ${bin})`, f.here, f.probe);
    }
  }
  return out;
}
