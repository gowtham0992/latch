// `openclaw latch check` and the security-audit findings: what they report, and that they only read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { findings, checkAll, readySandboxes, reportText } from '../plugin/lib/check.mjs';
import { guardPolicy, splitPolicy } from '../plugin/lib/init-policies.mjs';
import plugin from '../plugin/index.js';

const before = YAML.parse(readFileSync(new URL('./fixtures/before-latch.yaml', import.meta.url), 'utf8'));
const ids = (f) => f.map((x) => x.checkId.replace('latch.', '')).sort();
const clone = (x) => JSON.parse(JSON.stringify(x));

test('a policy that reads and changes together is reported, and split policies are not', () => {
  assert.deepEqual(ids(findings({ box: 'b', policy: before })), ['read_and_change_together']);
  const s = splitPolicy(before, [2, 7]);
  assert.deepEqual(ids(findings({ box: 'b', policy: s.read })), ['ok'], 'read-only makes no change');
  assert.deepEqual(ids(findings({ box: 'b', policy: s.task, configured: true })), ['ok'], 'with Latch set up, a task policy is expected');
});
test('an address where anything goes counts as a read and a change, with or without Latch set up', () => {
  const open = { version: 1, network_policies: { g: { endpoints: [{ host: 'api.github.com', port: 443, access: 'full' }] } } };
  const f = findings({ box: 'b', policy: open }); assert.deepEqual(ids(f), ['read_and_change_together']); assert.match(f[0].detail, /anything on api\.github\.com:443/);
  assert.deepEqual(ids(findings({ box: 'b', policy: open, configured: true, untrusted: ['GET api.github.com:443/repos/**'] })), ['not_in_force']);
  assert.deepEqual(ids(findings({ box: 'b', policy: open, configured: true, untrusted: ['GET other.example:443/x'] })), ['ok']);
});
test('the guard is recognised, unless it fails open or misses an address that can be changed', () => {
  const g = guardPolicy(before, [2]).policy; assert.deepEqual(ids(findings({ box: 'b', policy: g })), ['guard_on']);
  const open = clone(g); Object.values(open.network_middlewares)[0].on_error = 'fail_open'; assert.ok(ids(findings({ box: 'b', policy: open })).includes('read_and_change_together'));
  const part = clone(g); part.network_policies.x = { endpoints: [{ host: 'model.example', port: 443, protocol: 'rest', enforcement: 'enforce', access: 'full' }] };
  assert.deepEqual(ids(findings({ box: 'b', policy: part })), ['guard_leaves_open']);
});
test('Latch set up but not running is critical: the live policy still has the read it must never have', () => {
  const untrusted = ['GET host.openshell.internal:8710/inbox/others'];
  assert.deepEqual(ids(findings({ box: 'b', policy: before, configured: true, untrusted })), ['not_in_force']);
  assert.deepEqual(ids(findings({ box: 'b', policy: splitPolicy(before, [2, 7]).task, configured: true, untrusted })), ['ok']);
  assert.deepEqual(ids(findings({ box: 'b', policy: splitPolicy(before, [2, 7]).read, configured: true, untrusted })), ['ok']);
});
test('rules that are only logged are critical, whether audit is written or left as the default', () => {
  for (const mode of ['audit', undefined]) {
    const p = clone(before); const e = Object.values(p.network_policies)[0].endpoints[0]; if (mode) e.enforcement = mode; else delete e.enforcement;
    const f = findings({ box: 'b', policy: p }); assert.equal(f.find((x) => x.checkId === 'latch.rules_not_enforced')?.severity, 'critical');
  }
});
test('rules with no protocol do nothing in OpenShell, so they are critical too', () => {
  const p = clone(before); delete Object.values(p.network_policies)[0].endpoints[0].protocol;
  assert.ok(ids(findings({ box: 'b', policy: p })).includes('rules_not_enforced'));
});
test('provider writes, automatic approval and waiting drafts are each reported', () => {
  const p = clone(before); p.network_policies._provider_home = { endpoints: [{ host: 'h', port: 1, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'POST', path: '/x' } }] }] };
  const f = findings({ box: 'b', policy: p, settings: { proposal_approval_mode: 'auto' }, rules: [{ status: 'pending', endpoints: ['parcel.example:80'], rule: 'r' }, { status: 'rejected', endpoints: ['x:1'], rule: 'q' }] });
  assert.deepEqual(ids(f), ['drafts_approved_automatically', 'drafts_waiting', 'provider_can_change', 'read_and_change_together']);
  assert.match(f.find((x) => /drafts_waiting/.test(x.checkId)).detail, /1 drafted .*parcel\.example:80/);
});
test('check asks OpenShell only to read, and a sandbox it cannot read is a warning, not a pass', async () => {
  const calls = [];
  const sh = async (a) => { calls.push(a.join(' ')); if (a[0] === 'sandbox') return 'NAME STATUS\ngood Ready\nbad Ready\nold Stopped\n'; if (a.includes('bad')) throw new Error('no such sandbox'); if (a[0] === 'policy') return JSON.stringify({ policy: before }); if (a[0] === 'service') return '{"services":[]}'; return ''; };
  const f = await checkAll({ sh });
  assert.deepEqual(ids(f), ['not_checked', 'read_and_change_together']);
  assert.ok(calls.every((c) => /^(sandbox list|policy get|settings get|rule get|service list)/.test(c)), calls.join('\n'));
  assert.match(reportText(f), /2 to look at\. Nothing was changed\./);
  assert.deepEqual(ids(await checkAll({ sh: async () => { throw new Error('gateway down'); } })), ['openshell_unreachable']);
  assert.deepEqual(readySandboxes('NAME STATUS\na Ready\nb Error\n'), ['a']);
});
test('a port opened into a sandbox is reported: the policy does not show it', async () => {
  // As `openshell service list <sandbox> -o json` printed it on 0.1.12.
  const services = [{ application_url: '', authorization_mode: 'strip', gateway_url: 'http://default--b--web.openshell.localhost:17670/', sandbox: 'b', service: 'web', target_port: 8088, url: 'http://default--b--web.openshell.localhost:17670/', workspace: 'default' }];
  const sh = (list) => async (a) => (a[0] === 'policy' ? JSON.stringify({ policy: splitPolicy(before, [2, 7]).read }) : a[0] === 'service' ? list : '');
  const f = await checkAll({ sh: sh(JSON.stringify({ services })), sandbox: 'b' }); assert.deepEqual(ids(f), ['service_open']); assert.match(f[0].detail, /port 8088 \(web\) at http:/);
  assert.deepEqual(ids(await checkAll({ sh: sh('{"services":[]}'), sandbox: 'b' })), ['ok']);
  assert.deepEqual(ids(await checkAll({ sh: sh('error: gateway'), sandbox: 'b' })), ['not_checked'], 'no answer is not a pass');
});
test('init also denies the untrusted reads in the task policy, without taking away a kept rule', () => {
  const s = splitPolicy(before, [2, 7]); const deny = (d) => Object.values(d.network_policies).flatMap((p) => p.endpoints).flatMap((e) => e.deny_rules ?? []);
  assert.deepEqual(deny(s.task), [{ method: '*', path: '/inbox/others' }]); assert.deepEqual(deny(s.read), []);
  const doc = { version: 1, network_policies: { docs: { endpoints: [{ host: 'd', port: 443, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/page' } }, { allow: { method: 'PUT', path: '/page' } }, { allow: { method: 'GET', path: '/shared/**' } }] }] } } };
  assert.deepEqual(deny(splitPolicy(doc, [1, 3]).task), [{ method: 'GET', path: '/page' }, { method: 'HEAD', path: '/page' }], 'the PUT stays allowed; a pattern gets no deny');
});
test('installed but not set up, or loaded for help or an audit, Latch registers its commands and touches nothing', () => {
  for (const [mode, config] of [['full', {}], ['discovery', { readOnlyPolicy: '/r', taskPolicy: '/t' }], ['cli-metadata', {}]]) {
    const seen = [], warned = [];
    const api = new Proxy({ registrationMode: mode, pluginConfig: config, logger: { warn: (m) => warned.push(m), info() {}, error() {} }, registerCli: () => seen.push('cli') }, { get: (t, k) => { if (k in t) return t[k]; if (typeof k === 'string' && k !== 'then') throw new Error(`touched api.${k} in ${mode}`); } });
    plugin.register(api); assert.deepEqual(seen, ['cli']);
    if (mode === 'full') assert.match(warned.join(), /not set up.*latch init/);
  }
});
test('openclaw security audit gets the findings without starting the plugin', async () => {
  assert.equal(plugin.securityAuditCollectors.length, 1);
  const f = await plugin.securityAuditCollectors[0]({ config: { plugins: { entries: { latch: { config: { openshell: '/nonexistent/openshell' } } } } } });
  assert.deepEqual(ids(f), ['openshell_unreachable']);
});
test('the plugin installs from the repo root or from plugin/: both manifests say the same', () => {
  const j = (f) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
  assert.deepEqual(j('openclaw.plugin.json'), j('plugin/openclaw.plugin.json'));
  const root = j('package.json'), sub = j('plugin/package.json');
  assert.deepEqual(root.dependencies, sub.dependencies); assert.deepEqual(root.peerDependencies, sub.peerDependencies); assert.equal(root.name, sub.name); assert.deepEqual(root.openclaw.extensions, ['./plugin/index.js']);
});
