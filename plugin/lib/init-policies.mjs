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

const PROVIDER = /^_provider_/;
const READ = new Set(['GET', 'HEAD']);

// Every rule in a policy, numbered, with what it allows. Provider rules (added by OpenShell for a
// credential provider, and in force under every policy anyway) are left out.
export function rulesOf(doc) {
  const out = [];
  for (const [name, p] of Object.entries(doc?.network_policies ?? {})) {
    if (PROVIDER.test(name)) continue;
    (p?.endpoints ?? []).forEach((e, ei) => {
      const where = `${e.host}${e.port ? `:${e.port}` : ''}`;
      if (!Array.isArray(e.rules)) { out.push({ name, ei, ri: null, where, method: 'ANY', path: '/**', read: false, whole: true }); return; }
      e.rules.forEach((r, ri) => {
        const method = String(r?.allow?.method ?? '*').toUpperCase(), path = String(r?.allow?.path ?? '/**');
        out.push({ name, ei, ri, where, method, path, read: READ.has(method), whole: false });
      });
    });
  }
  return out.map((r, i) => ({ ...r, n: i + 1, text: `${r.method} ${r.where}${r.path}` }));
}

const clone = (x) => JSON.parse(JSON.stringify(x));
// The policy with only the rules `keep` says yes to. Endpoints left with no rules are removed,
// and policies left with no endpoints too (an endpoint with an empty rule list would allow nothing
// on some versions and everything on others, so it is never written).
function filtered(doc, keep) {
  const out = clone(doc);
  delete out.network_policies;
  const net = {};
  const rules = rulesOf(doc);
  for (const [name, p] of Object.entries(doc?.network_policies ?? {})) {
    if (PROVIDER.test(name)) continue;
    const endpoints = [];
    (p?.endpoints ?? []).forEach((e, ei) => {
      const mine = rules.filter((r) => r.name === name && r.ei === ei);
      const kept = mine.map((r) => ({ r, k: keep(r) })).filter((x) => x.k);
      if (!kept.length) return;
      const copy = clone(e);
      if (Array.isArray(e.rules)) copy.rules = kept.flatMap(({ r, k }) => (k === true ? [e.rules[r.ri]] : k));
      endpoints.push(copy);
    });
    if (endpoints.length) net[name] = { ...clone(p), endpoints };
  }
  out.network_policies = net;
  return out;
}

// untrusted: the numbers (from rulesOf) of the reads the user doesn't trust.
export function splitPolicy(doc, untrusted) {
  const rules = rulesOf(doc), bad = new Set(untrusted.map(Number));
  const warnings = [];
  for (const n of bad) {
    const r = rules.find((x) => x.n === n);
    if (!r) throw new Error(`there is no rule ${n}`);
    if (!r.read) throw new Error(`rule ${n} (${r.text}) is not a read; only reads can be untrusted`);
  }
  if (!bad.size) warnings.push('Nothing is marked untrusted, so Latch will never need to switch to read-only.');
  for (const r of rules) {
    if (r.whole) warnings.push(`${r.where} allows any request with no method or path rules, so read-only can't include it. Add rules for it (protocol: rest) to let read-only read it.`);
    if (!r.whole && r.method === '*') warnings.push(`${r.text} allows every method; read-only keeps only GET and HEAD on it.`);
    if (r.read && /\*\*?$/.test(r.path) && !bad.has(r.n) && rules.some((x) => bad.has(x.n) && x.where === r.where && x.n !== r.n)) warnings.push(`${r.text} is trusted, and it is on the same address as a source you don't trust. If it covers that source, split it into narrower rules by hand.`);
  }
  const task = filtered(doc, (r) => !bad.has(r.n));
  const read = filtered(doc, (r) => (r.whole ? false : r.read ? true : r.method === '*' ? ['GET', 'HEAD'].map((m) => ({ allow: { method: m, path: r.path } })) : false));
  const stop = filtered(doc, () => false);
  stop.network_policies = {};
  return { task, read, stop, warnings, rules };
}

const HEAD = {
  task: '# Task policy, written by `latch init` from the sandbox\'s own policy: everything it allowed,\n# minus the reads marked untrusted. Latch loads it when the owner starts a task.\n',
  read: '# Read-only policy, written by `latch init`: every read the sandbox allowed, including the\n# untrusted ones, and no change of any kind. Latch loads it before an untrusted read, and at rest.\n',
  stop: '# Stop policy, written by `latch init`: no network rules. Loaded by /latch stop. (A credential\n# provider\'s own rules still apply under every policy.)\n',
};
export const yamlOf = (which, doc) => HEAD[which] + YAML.stringify(doc, { lineWidth: 0 });
