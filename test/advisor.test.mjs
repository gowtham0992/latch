import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRules, draftsFrom, parseSettings, advisorProblems } from '../plugin/lib/advisor.mjs';
import { receiptText } from '../plugin/lib/receipt.mjs';

const RULES = `Network Rules:  (version 11, 9 chunks)

  Chunk: 96eff259-b2f4-49a3-b756-90b2f5c1dcf3
  Status: pending
  Rule: allow_parcel_desk_example_8711
  Binary: /usr/bin/curl
  Confidence: 50%
  Rationale: Allow curl to connect to parcel-desk.example:8711.
  Prover: prover: no new findings
  Endpoints: parcel-desk.example:8711 [L4, no HTTP method/path filter]
  Binaries: /usr/bin/curl
  Hits: 89 (first seen 2026-12-17 09:07:51, last seen 2026-12-22 23:33:56)

  Chunk: 87e4a5e4-fd79-4dec-b6d4-08cc60b40d07
  Status: pending
  Rule: allow_weather_example_443
  Binary: /usr/bin/curl
  Prover: prover: no new findings
  Endpoints: weather.example:443 [L4, no HTTP method/path filter]

  Chunk: bbf6ece2-cd86-47a5-a054-d7f0bd39fd08
  Status: rejected
  Rule: school_page_2
  Binary: /usr/bin/curl
  Endpoints: Parcel-Desk.example:8711 [L7 rest, allow GET /notices]
`;
const denied = (host, port) => ({ verdict: 'denied', host, port });

test('reads OpenShell’s drafted rules', () => {
  const r = parseRules(RULES);
  assert.equal(r.length, 3);
  assert.deepEqual(r[0], { id: '96eff259-b2f4-49a3-b756-90b2f5c1dcf3', status: 'pending', rule: 'allow_parcel_desk_example_8711', binary: '/usr/bin/curl', endpoints: ['parcel-desk.example:8711'], prover: 'prover: no new findings' });
  assert.deepEqual(parseRules(''), []); assert.deepEqual(parseRules('No network rules.'), []);
});
test('only pending drafts for destinations this run was refused are picked', () => {
  const r = parseRules(RULES);
  assert.deepEqual(draftsFrom(r, [denied('parcel-desk.example', 8711)]).map((c) => c.rule), ['allow_parcel_desk_example_8711']);
  assert.deepEqual(draftsFrom(r, [{ verdict: 'allowed', host: 'parcel-desk.example', port: 8711 }]), [], 'an allowed request causes nothing');
  assert.deepEqual(draftsFrom(r, [denied('parcel-desk.example', 80)]), [], 'another port is another destination');
  assert.deepEqual(draftsFrom(r, []), [], 'a draft from some other run is left for a person');
  assert.deepEqual(draftsFrom([{ status: 'pending', endpoints: [] }], [denied('x', 1)]), [], 'a draft with no readable destination is left alone');
});
test('automatic approval and assistant proposals are both problems', () => {
  const s = parseSettings('Settings:\n  agent_policy_proposals_enabled = <unset> (unset)\n  ocsf_json_enabled = true (global)\n  proposal_approval_mode = <unset> (unset)');
  assert.deepEqual(s, { ocsf_json_enabled: 'true' }); assert.deepEqual(advisorProblems(s), []);
  assert.equal(advisorProblems({ proposal_approval_mode: 'auto' }).length, 1);
  assert.equal(advisorProblems({ agent_policy_proposals_enabled: 'true' }).length, 1);
  assert.equal(advisorProblems({ proposal_approval_mode: 'manual', agent_policy_proposals_enabled: 'false' }).length, 0);
});
test('the receipt says which standing request Latch rejected', () => {
  const t = receiptText({ run: { opened: 1, latched: 2, closed: 2 }, cards: [], reply: '', rejectedDrafts: [{ binary: '/usr/bin/curl', endpoints: ['parcel-desk.example:8711'] }] });
  assert.match(t, /OpenShell had drafted a rule to let curl reach parcel-desk\.example:8711 from now on, and Latch rejected it\./);
  assert.match(receiptText({ run: { why: 'OpenShell would approve drafted rules without a person' }, cards: [], reply: '' }), /approve new rules without a person/);
});

// Explicit deny rules: the prover is asked whether the deny alone keeps strangers' mail out.
import { widened, denyHolds } from '../plugin/lib/prove.mjs';
import { existsSync } from 'node:fs';
const PROVER = ['/opt/homebrew/bin/openshell-prover', '/usr/local/bin/openshell-prover'].find((p) => existsSync(p));
const policy = (deny) => ({ version: 1, filesystem_policy: { include_workdir: true, read_only: ['/usr'], read_write: ['/tmp'] }, process: { run_as_user: 'sandbox', run_as_group: 'sandbox' },
  network_policies: { home: { endpoints: [{ host: 'h.example', port: 8710, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/inbox/family' } }], ...(deny ? { deny_rules: deny } : {}) }], binaries: [{ path: '/usr/bin/curl' }] } } });
const others = [{ host: 'h.example', port: 8710, method: 'GET', path: '/inbox/others', binaries: ['/usr/bin/curl'] }];
test('widening keeps the deny rules and replaces the allows', () => {
  const W = widened(policy([{ method: '*', path: '/inbox/others' }]));
  assert.deepEqual(W.network_policies.home.endpoints[0].rules, [{ allow: { method: '*', path: '/**' } }]);
  assert.deepEqual(W.network_policies.home.endpoints[0].deny_rules, [{ method: '*', path: '/inbox/others' }]);
  assert.deepEqual(widened(policy()).network_policies.home.endpoints[0].rules, [{ allow: { method: 'GET', path: '/inbox/family' } }], 'no deny, nothing widened');
});
test('the prover confirms a deny that covers the read, and says nothing for one that does not', { skip: !PROVER }, async () => {
  assert.equal((await denyHolds(PROVER, policy([{ method: '*', path: '/inbox/others' }]), others)).length, 1);
  assert.equal((await denyHolds(PROVER, policy([{ method: 'DELETE', path: '/calendar/**' }]), others)).length, 0);
  assert.equal((await denyHolds(PROVER, policy(), others)).length, 0);
});
