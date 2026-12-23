// OpenShell's Policy Advisor drafts a rule for every connection it refuses: "allow curl to reach
// parcel-desk.example". The draft waits as "pending" until a person approves or rejects it, and
// `openshell rule approve-all` approves every one. So a stranger's email that makes the assistant
// try an address leaves behind a standing request to open that address.
//
// Latch closes that: drafts caused by a chat that had read something untrusted are rejected,
// through OpenShell's own `rule reject`, with the reason kept in OpenShell's rule history.
// Latch also refuses to run with automatic approval, or with the assistant allowed to propose
// its own rules.

// `openshell rule get <sandbox>` as text -> [{ id, status, rule, binary, endpoints: ['host:port'], prover }]
export function parseRules(text) {
  const out = [];
  for (const block of String(text ?? '').split(/^\s*Chunk:\s*/m).slice(1)) {
    const field = (name) => block.match(new RegExp(`^\\s*${name}:\\s*(.*)$`, 'm'))?.[1].trim() ?? null;
    const endpoints = (field('Endpoints') ?? '').split(',').map((e) => e.trim().match(/^([^\s:\[]+):(\d+)/)).filter(Boolean).map((m) => `${m[1].toLowerCase()}:${m[2]}`);
    out.push({ id: block.split(/\s/)[0], status: field('Status'), rule: field('Rule'), binary: field('Binary'), endpoints, prover: field('Prover') });
  }
  return out.filter((c) => /^[0-9a-f-]{8,}$/i.test(c.id));
}

// The pending drafts this run caused: a draft for a destination OpenShell refused during the run.
export function draftsFrom(chunks, events) {
  const refused = new Set((events ?? []).filter((e) => e.verdict === 'denied' && e.host && e.port != null).map((e) => `${e.host}:${e.port}`));
  return (chunks ?? []).filter((c) => c.status === 'pending' && c.endpoints.length > 0 && c.endpoints.every((e) => refused.has(e)));
}

// `openshell settings get` as text -> { key: value } with unset keys left out.
export function parseSettings(text) {
  const out = {};
  for (const m of String(text ?? '').matchAll(/^\s*([a-z_]+)\s*=\s*(\S+)/gm)) if (m[2] !== '<unset>') out[m[1]] = m[2];
  return out;
}
// What is wrong with the advisor settings, if anything, in plain words.
export function advisorProblems(settings) {
  const on = (v) => /^(true|yes|1)$/i.test(String(v ?? ''));
  const out = [];
  if (String(settings.proposal_approval_mode ?? 'manual').toLowerCase() === 'auto') out.push('OpenShell is set to approve drafted rules automatically (proposal_approval_mode = auto)');
  if (on(settings.agent_policy_proposals_enabled)) out.push('the assistant is allowed to propose its own rules (agent_policy_proposals_enabled)');
  return out;
}
export const REASON = 'Latch: first asked for by a chat that had read something from outside the family';
