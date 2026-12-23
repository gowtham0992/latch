// `openclaw latch check`, and Latch's findings in `openclaw security audit`.
//
// It works on any OpenShell sandbox, before Latch is set up, and only reads: it asks OpenShell for
// the live policy, settings and drafted rules, and reports what would let text from a stranger
// turn into an action. It never switches a policy and never prints a credential.
import { rulesOf } from './init-policies.mjs';
import { parseRules, parseSettings, advisorProblems } from './advisor.mjs';

const PROVIDER = /^_provider_/;
const list = (xs, n = 4) => xs.slice(0, n).join(', ') + (xs.length > n ? ` and ${xs.length - n} more` : '');

// The sandboxes that are ready, from `openshell sandbox list`.
export const readySandboxes = (text) => String(text ?? '').split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((w) => w[0] && w.at(-1) === 'Ready').map((w) => w[0]);

// Findings for one sandbox. `configured`: Latch has its policies and is switched on.
// `untrusted`: with Latch set up, the reads its task policy must never have, as "GET host:port/path".
export function findings({ box, policy, settings = {}, rules = [], configured = false, untrusted = [] }) {
  const out = [];
  const add = (checkId, severity, title, detail, remediation) => out.push({ checkId: `latch.${checkId}`, severity, title, detail: `${box}: ${detail}`, ...(remediation ? { remediation } : {}) });
  const doc = JSON.parse(JSON.stringify(policy ?? {}));
  const all = rulesOf(doc), reads = all.filter((r) => r.read), changes = all.filter((r) => !r.read);

  if (reads.length && changes.length && !configured) add('read_and_change_together', 'warn', 'The assistant can read and make changes under the same policy',
    `it may read ${list(reads.map((r) => r.text))}, and may also ${list(changes.map((r) => r.text))}. If any of those reads carries text from people you don't trust (email, web pages, shared files), that text can ask for any of those changes and OpenShell will allow it.`,
    'Run `openclaw latch init` to split the policy, so an untrusted read and a change are never allowed together.');

  const denied = new Set(Object.values(doc.network_policies ?? {}).flatMap((p) => (p?.endpoints ?? []).flatMap((e) => (e.deny_rules ?? []).map((d) => `${e.host}${e.port ? `:${e.port}` : ''}${d.path}`))));
  const live = reads.filter((r) => untrusted.includes(r.text) && !denied.has(`${r.where}${r.path}`));
  if (configured && live.length && changes.length) add('not_in_force', 'critical', 'Latch is set up, but this sandbox is not running its policies', `right now it may read ${list(live.map((r) => r.text))} and may also ${list(changes.map((r) => r.text))}.`, 'Start or restart OpenClaw\'s gateway, then look for "latch: read confirmed" in its log.');

  // `enforcement` defaults to audit: OpenShell logs a request the rules don't allow, and lets it through.
  const loose = [];
  for (const [name, p] of Object.entries(doc.network_policies ?? {})) for (const e of p?.endpoints ?? []) if ((e.rules?.length || (e.access && e.access !== 'full')) && (!e.protocol || e.enforcement !== 'enforce')) loose.push(`${e.host}${e.port ? `:${e.port}` : ''} (${name})`);
  if (loose.length) add('rules_not_enforced', 'critical', 'Some OpenShell rules are only logged, not enforced', `${list(loose)}. A request those rules don't allow is still sent.`, 'Set `protocol: rest` and `enforcement: enforce` on each of these endpoints.');

  // A credential provider's own rules are in force under every policy, so no switch takes them away.
  const provider = [];
  for (const [name, p] of Object.entries(doc.network_policies ?? {})) {
    if (!PROVIDER.test(name)) continue;
    for (const e of p?.endpoints ?? []) for (const r of Array.isArray(e.rules) ? e.rules : [{ allow: { method: 'ANY', path: '' } }]) {
      const m = String(r?.allow?.method ?? '*').toUpperCase(); if (m !== 'GET' && m !== 'HEAD') provider.push(`${m} ${e.host}${e.port ? `:${e.port}` : ''}${r?.allow?.path ?? ''}`);
    }
  }
  if (provider.length) add('provider_can_change', 'warn', 'A credential provider allows changes under every policy', `${list(provider)}. Switching the sandbox to a stricter policy does not take this away.`, 'Give the provider profile read-only rules, and allow changes in the sandbox policy instead.');

  const adv = advisorProblems(settings);
  if (adv.length) add('drafts_approved_automatically', 'critical', 'OpenShell can add rules without a person', `${adv.join('; ')}.`, 'Run `openshell settings set <sandbox> --key proposal_approval_mode --value manual`, and set agent_policy_proposals_enabled to false.');
  const drafts = rules.filter((c) => c.status === 'pending');
  if (drafts.length) add('drafts_waiting', 'warn', 'Drafted rules are waiting for approval', `${drafts.length} drafted by OpenShell from connections it refused: ${list(drafts.map((c) => c.endpoints.join(' + ') || c.rule))}. A stranger's email or a web page may have caused some of these, and \`openshell rule approve-all\` would allow them all.`, 'Look at each with `openshell rule get <sandbox> --status pending`, and reject what you did not ask for.');

  if (!out.length) add('ok', 'info', 'Nothing found that lets a stranger\'s text turn into an action', configured ? 'Latch is set up for this sandbox.' : 'no untrusted-read risk, unenforced rule, provider write or waiting draft.');
  return out;
}

// `sh(args)` runs openshell and resolves to its stdout. A sandbox that can't be read is a finding, not a pass.
export async function checkAll({ sh, configured = false, sandbox, untrusted = [] }) {
  let boxes;
  try { boxes = sandbox ? [sandbox] : readySandboxes(await sh(['sandbox', 'list'])); }
  catch (err) { return [{ checkId: 'latch.openshell_unreachable', severity: 'warn', title: 'Latch could not ask OpenShell anything', detail: String(err.message).split('\n')[0].slice(0, 200), remediation: 'Check that OpenShell\'s gateway is running and `openshell` is on your PATH.' }]; }
  if (!boxes.length) return [{ checkId: 'latch.no_sandbox', severity: 'info', title: 'No OpenShell sandbox is running', detail: 'Latch checks assistants that run in an OpenShell sandbox.' }];
  let shared = {}; const sharedError = [];
  try { shared = parseSettings(await sh(['settings', 'get', '--global'])); } catch (err) { sharedError.push(err); }
  const out = [];
  for (const box of boxes) {
    try {
      const live = JSON.parse(await sh(['policy', 'get', box, '--full', '-o', 'json']));
      const own = parseSettings(await sh(['settings', 'get', box]));
      const rules = parseRules(await sh(['rule', 'get', box, '--status', 'pending']));
      out.push(...findings({ box, policy: live.policy, settings: { ...own, ...shared }, rules, configured, untrusted }));
      if (sharedError.length) throw new Error('OpenShell\'s gateway-wide settings could not be read');
    } catch (err) { out.push({ checkId: 'latch.not_checked', severity: 'warn', title: 'A sandbox could not be fully checked', detail: `${box}: ${String(err.message).split('\n')[0].slice(0, 200)}` }); }
  }
  return out;
}

export function reportText(fs) {
  const mark = { critical: 'CRITICAL', warn: 'WARNING', info: 'OK' };
  const lines = [];
  for (const f of fs) { lines.push(`${mark[f.severity] ?? f.severity}: ${f.title}`, `  ${f.detail}`); if (f.remediation) lines.push(`  Fix: ${f.remediation}`); lines.push(''); }
  const bad = fs.filter((f) => f.severity !== 'info').length;
  lines.push(bad ? `${bad} to look at. Nothing was changed.` : 'Nothing was changed.');
  return lines.join('\n');
}
