// After every policy switch, Latch reads the sandbox's live policy back from OpenShell and checks
// it is the file Latch asked for. `policy set --wait` saying "loaded" is not enough on its own:
// OpenShell has open reports of a failed load that does not fail closed (#6749) and of a global
// policy silently taking the place of a sandbox's own (#6750). If the read-back doesn't match,
// Latch treats the switch as failed: a task doesn't open and the untrusted read doesn't happen.
//
// What this can't catch: the read-back asks the same OpenShell gateway that said "loaded". It
// checks what the gateway says is in force, not what the sandbox's proxy enforces.
import YAML from 'yaml';

// Rules OpenShell adds itself for a credential provider. They apply under every policy, so they
// may be extra in the live policy, but only if they read: a provider rule that can change
// something would carry that change past every switch. The exception is a provider Latch attaches
// for a task and detaches before anything untrusted is read.
const PROVIDER = /^_provider_/;
const READ = new Set(['GET', 'HEAD']);

// One line per thing a policy allows on the network, with how it is enforced and for which programs.
export function allowLines(doc, { skipProviders = false } = {}) {
  const out = new Set();
  for (const [name, p] of Object.entries(doc?.network_policies ?? {})) {
    if (skipProviders && PROVIDER.test(name)) continue;
    const bins = (p?.binaries ?? []).map((b) => b?.path ?? b).sort().join(',') || 'any program';
    for (const e of p?.endpoints ?? []) {
      const where = `${name} ${String(e?.host).toLowerCase()}:${e?.port ?? '*'} ${e?.protocol ?? 'tcp'}/${e?.enforcement ?? 'unset'} [${bins}]`;
      for (const d of e?.deny_rules ?? []) out.add(`${where} DENY ${JSON.stringify(sorted(d))}`);
      if (!Array.isArray(e?.rules)) out.add(`${where} ${e?.access && e.access !== 'full' ? `${e.access} preset` : 'ANY /**'}`);
      else for (const r of e.rules) {
        const a = r?.allow ?? {};
        const extra = Object.keys(a).filter((k) => k !== 'method' && k !== 'path').sort().map((k) => `${k}=${JSON.stringify(a[k])}`).join(' ');
        out.add(`${where} ${String(a.method ?? '*').toUpperCase()} ${a.path ?? '/**'}${extra ? ` ${extra}` : ''}`);
      }
    }
  }
  return out;
}

const sorted = (v) => (Array.isArray(v) ? v.map(sorted).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);

// live: the parsed JSON of `openshell policy get <box> --full -o json`.
// fileText: the YAML Latch loaded. version: the number `policy set --wait` gave, or null.
// Returns a list of problems in plain words; empty means the live policy is the file.
// keys: credential providers Latch itself attaches for a task (cfg.taskProviders), by rule name.
// Only while the task policy is in force may their rules change something.
export const providerRule = (name) => `_provider_${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
export function checkLive(live, fileText, version = null, keys = []) {
  const problems = [];
  if (!live || typeof live !== 'object' || !live.policy) return ['OpenShell did not return the live policy'];
  if (live.status !== 'effective') problems.push(`the live policy is "${live.status ?? 'of unknown status'}", not in force`);
  if (live.policy_source !== 'sandbox' || (live.scope ?? 'sandbox') !== 'sandbox') problems.push(`a ${live.policy_source ?? 'policy of unknown source'} policy is in force instead of the sandbox's own`);
  const now = Number(live.active_version ?? live.version);
  if (!Number.isFinite(now)) problems.push('OpenShell gave no version for the live policy');
  else if (version != null && now !== Number(version)) problems.push(`OpenShell said version ${version} but version ${now} is in force`);
  const file = YAML.parse(fileText) ?? {};
  const want = allowLines(file, { skipProviders: true });
  const have = allowLines(live.policy, { skipProviders: true });
  for (const l of have) if (!want.has(l)) problems.push(`it allows ${l}, which the file doesn't`);
  for (const l of want) if (!have.has(l)) problems.push(`it is missing ${l}`);
  for (const [name, p] of Object.entries(live.policy.network_policies ?? {})) {
    if (!PROVIDER.test(name)) continue;
    for (const e of p?.endpoints ?? []) {
      const where = `${e?.host}:${e?.port ?? '*'}`;
      if (e?.enforcement !== 'enforce') problems.push(`a credential provider's rule for ${where} is not enforced`);
      if (!Array.isArray(e?.rules)) problems.push(`a credential provider allows any request to ${where} under every policy`);
      else if (!keys.includes(name)) for (const r of e.rules) if (!READ.has(String(r?.allow?.method ?? '*').toUpperCase())) problems.push(`a credential provider allows ${r?.allow?.method ?? 'any method'} ${where}${r?.allow?.path ?? ''} under every policy`);
    }
  }
  // Filesystem and process settings: whatever the file sets must be what is in force.
  for (const part of ['filesystem_policy', 'process']) {
    for (const [k, v] of Object.entries(file[part] ?? {})) {
      if (JSON.stringify(sorted(live.policy[part]?.[k])) !== JSON.stringify(sorted(v))) problems.push(`${part}.${k} is ${JSON.stringify(live.policy[part]?.[k])}, not ${JSON.stringify(v)}`);
    }
  }
  return problems;
}
