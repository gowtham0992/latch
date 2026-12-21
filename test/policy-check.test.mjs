// The read-back check: the live policy OpenShell reports must be the file Latch loaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { checkLive } from '../plugin/lib/policy-check.mjs';

const read = readFileSync(new URL('../policy/read-only.yaml', import.meta.url), 'utf8');
const live = (more = {}, policy = YAML.parse(read)) => ({ active_version: 420, status: 'effective', policy_source: 'sandbox', scope: 'sandbox', policy, ...more });
const provider = { binaries: [{ path: '/usr/bin/curl' }], endpoints: [{ host: 'host.openshell.internal', port: 8710, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/calendar' } }] }] };

test('the live policy matches its file, with the credential provider\'s own rule allowed', () => {
  const p = YAML.parse(read); p.network_policies._provider_family_home = provider;
  assert.deepEqual(checkLive(live({}, p), read, 420), []);
});

test('an extra rule, a missing rule, a wrong version and a global policy are each caught', () => {
  const extra = YAML.parse(read); extra.network_policies.family_home.endpoints[0].rules.push({ allow: { method: 'DELETE', path: '/calendar/events/dentist' } });
  assert.match(checkLive(live({}, extra), read, 420).join(), /allows family_home host.openshell.internal:8710 rest\/enforce \[\/usr\/bin\/curl\] DELETE \/calendar\/events\/dentist/);
  const missing = YAML.parse(read); delete missing.network_policies.school_page;
  assert.match(checkLive(live({}, missing), read, 420).join(), /missing school_page/);
  assert.match(checkLive(live(), read, 421).join(), /said version 421 but version 420/);
  assert.match(checkLive(live({ policy_source: 'global' }), read, 420).join(), /global policy is in force/);
  assert.match(checkLive(live({ status: 'pending' }), read, 420).join(), /not in force/);
  assert.match(checkLive(null, read, 420).join(), /did not return/);
});

test('an endpoint with no rules counts as allowing everything there', () => {
  const open = YAML.parse(read); delete open.network_policies.school_page.endpoints[0].rules;
  assert.match(checkLive(live({}, open), read, 420).join(), /ANY \/\*\*/);
});

test('what else the read-back catches: audit-only rules, other programs, filesystem changes, a provider that can change things, missing facts', () => {
  const audit = YAML.parse(read); audit.network_policies.school_page.endpoints[0].enforcement = 'audit';
  assert.match(checkLive(live({}, audit), read, 420).join(), /rest\/audit/);
  const bins = YAML.parse(read); bins.network_policies.family_home.binaries = [{ path: '/usr/bin/python3' }];
  assert.match(checkLive(live({}, bins), read, 420).join(), /\/usr\/bin\/python3/);
  const fs = YAML.parse(read); fs.filesystem_policy.read_write.push('/sandbox');
  assert.match(checkLive(live({}, fs), read, 420).join(), /filesystem_policy\.read_write/);
  const prov = YAML.parse(read); prov.network_policies._provider_family_home = { ...provider, endpoints: [{ ...provider.endpoints[0], rules: [{ allow: { method: 'POST', path: '/messages/robin' } }] }] };
  assert.match(checkLive(live({}, prov), read, 420).join(), /credential provider allows POST/);
  const { status, policy_source, ...bare } = live();
  assert.match(checkLive({ ...bare, active_version: undefined }, read, 420).join(), /unknown status.*unknown source.*no version/);
});
