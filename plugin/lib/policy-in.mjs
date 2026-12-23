// Finds the OpenShell policy in the text people actually have: a policy file, what
// `openshell policy get --full` prints, a NemoClaw preset, or a config with a policy inside it.
// Used by `latch init --from`, `latch check --from` and the page at docs/check.html.
import YAML from 'yaml';

export function policyIn(text) {
  // `openshell policy get --full` prints a few lines about the policy, then `---`, then the policy.
  let docs; try { docs = YAML.parseAllDocuments(text).map((d) => { if (d.errors.length) throw d.errors[0]; return d.toJS(); }).filter((d) => d && typeof d === 'object'); } catch (err) { throw new Error(`This isn't valid YAML: ${String(err.message).split('\n')[0].replace(/:$/, '.')}`); }
  if (!docs.length) throw new Error('There is no policy here yet.');
  const doc = docs.find((d) => d.network_policies) ?? docs.find((d) => d.grant) ?? docs.at(-1);
  if (doc.network_policies) return doc;
  if (Array.isArray(doc.grant?.endpoints)) return { version: 1, network_policies: { [String(doc.name ?? 'preset').replace(/[^\w-]/g, '_')]: { endpoints: doc.grant.endpoints, ...(doc.grant.binaries ? { binaries: doc.grant.binaries } : {}) } } };
  const find = (x, depth = 0) => { if (!x || typeof x !== 'object' || depth > 8) return null; if (x.network_policies) return x; for (const v of Object.values(x)) { const f = find(v, depth + 1); if (f) return f; } return null; };
  const inside = find(doc); if (inside) return inside;
  throw new Error('No `network_policies` found. Use a policy from `openshell policy get <sandbox> --full`, a policy file, or a NemoClaw preset.');
}
