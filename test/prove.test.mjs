// Latch's promise, proved by OpenShell's own prover. Skipped where openshell-prover isn't installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { hostsMeet, proveSetup, proveWithin, prove, writeAll, plus, oneRequest, readsBoundary, untrustedRules } from '../plugin/lib/prove.mjs';
import { oneOffPolicy } from '../plugin/lib/grant.mjs';
import { HOME_HOST, HOME_PORT } from '../plugin/lib/cards.mjs';

let prover = 'openshell-prover';
try { execFileSync(prover, ['--version'], { stdio: 'ignore' }); } catch { prover = null; }
const skip = !prover && 'openshell-prover is not installed';
const text = (f) => readFileSync(new URL(`../policy/${f}`, import.meta.url), 'utf8');
const ours = { task: text('family.yaml'), read: text('read-only.yaml'), stop: text('stop.yaml') };
const edit = (yamlText, fn) => { const d = YAML.parse(yamlText); fn(d); return YAML.stringify(d); };

test('the untrusted sources are what read-only may read and the task policy may not', () => {
  assert.deepEqual(untrustedRules(YAML.parse(ours.task), YAML.parse(ours.read)).map((u) => `${u.method} ${u.host}:${u.port}${u.path}`), ['GET host.openshell.internal:8710/inbox/others', 'GET host.openshell.internal:8712/notices']);
});

test('the prover proves all of Latch\'s promises on our own policies', { skip }, async () => {
  const proofs = await proveSetup(prover, ours);
  assert.equal(proofs.length, 5);
  assert.ok(proofs.some((p) => /explicit deny keeps GET .*\/inbox\/others out/.test(p.name)), 'the deny is proved on its own');
  for (const p of proofs) assert.ok(p.ok, `${p.name}: ${p.result} ${p.detail}`);
});

test('each promise fails when it is broken, with a counterexample', { skip }, async () => {
  // Read-only that can message Robin.
  const writes = await proveSetup(prover, { ...ours, read: edit(ours.read, (d) => d.network_policies.family_home.endpoints[0].rules.push({ allow: { method: 'POST', path: '/messages/robin' } })) });
  assert.match(writes.find((p) => /only reads/.test(p.name)).detail, /POST .*\/messages\/robin/);
  // A stop policy with a rule.
  const stop = await proveSetup(prover, { ...ours, stop: edit(ours.stop, (d) => { d.network_policies = { x: { endpoints: [{ host: 'host.openshell.internal', port: 8710, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'DELETE', path: '/calendar/events/*' } }] }], binaries: [{ path: '/usr/bin/curl' }] } }; }) });
  assert.ok(!stop.find((p) => /stop policy/.test(p.name)).ok);
  // A task policy that can read strangers' mail through a broad rule.
  const broad = await proveSetup(prover, { ...ours, task: edit(ours.task, (d) => { delete d.network_policies.family_home.endpoints[0].deny_rules; d.network_policies.family_home.endpoints[0].rules[0] = { allow: { method: 'GET', path: '/inbox/**' } }; }) });
  assert.ok(!broad.find((p) => /can't reach .*inbox\/others/.test(p.name)).ok, 'GET /inbox/** reaches /inbox/others');
  // The same careless edit with the deny rule left in place: still proved out.
  const kept = await proveSetup(prover, { ...ours, task: edit(ours.task, (d) => { d.network_policies.family_home.endpoints[0].rules[0] = { allow: { method: 'GET', path: '/inbox/**' } }; }) });
  assert.ok(kept.find((p) => /can't reach .*inbox\/others/.test(p.name)).ok, 'the deny rule holds against the wide allow');
  // A rule that isn't enforced can't be proved.
  const audit = await proveSetup(prover, { ...ours, read: edit(ours.read, (d) => { d.network_policies.school_page.endpoints[0].enforcement = 'audit'; }) });
  assert.ok(audit.some((p) => !p.ok));
});

test('Sam\'s one-off policy is proved to allow nothing but his one request', { skip }, async () => {
  const R = YAML.parse(ours.read);
  for (const q of [{ method: 'DELETE', path: '/calendar/events/dentist' }, { method: 'PATCH', path: '/calendar/events/dentist', kind: 'move', to: '2026-12-23T14:00' }]) {
    const f = writeAll({ oneoff: oneOffPolicy({ ...q, host: HOME_HOST, port: HOME_PORT }), boundary: oneRequest(R, { host: HOME_HOST, port: HOME_PORT, method: q.method, path: q.path }), other: oneRequest(R, { host: HOME_HOST, port: HOME_PORT, method: q.method, path: '/calendar/events/choir' }) });
    assert.equal((await prove(prover, f.boundary, f.oneoff)).result, 'within_boundary', q.method);
    assert.equal((await prove(prover, f.other, f.oneoff)).result, 'exceeds_boundary', `${q.method}: not within a yes for another event`);
  }
});

test('the live policy as OpenShell reports it is proved within its file', { skip }, async () => {
  const live = YAML.parse(ours.read); for (const [k, v] of Object.entries(live.network_policies)) v.name = k;
  live.network_policies._provider_family_home = { name: '_provider_family_home', binaries: [{ path: '/usr/bin/curl' }], endpoints: [{ host: 'host.openshell.internal', port: 8710, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/calendar' } }] }] };
  const { livePolicy } = await import('../plugin/lib/prove.mjs');
  const f = writeAll({ live: livePolicy({ policy: live }), file: ours.read });
  assert.equal((await prove(prover, f.file, f.live)).result, 'within_boundary');
  live.network_policies.family_home.endpoints[0].rules.push({ allow: { method: 'POST', path: '/messages/robin' } });
  const g = writeAll({ live: livePolicy({ policy: live }), file: ours.read });
  assert.equal((await prove(prover, g.file, g.live)).result, 'exceeds_boundary');
});

test('F1: a one-off rule that also reads strangers\' mail is not proved', { skip }, async () => {
  const R = YAML.parse(ours.read);
  const q = { method: 'DELETE', path: '/calendar/events/dentist', host: HOME_HOST, port: HOME_PORT };
  const bad = YAML.parse(oneOffPolicy(q)); bad.network_policies.family_home.endpoints[0].rules.push({ allow: { method: 'GET', path: '/inbox/others' } });
  const f = writeAll({ bad, boundary: oneRequest(R, q) });
  assert.equal((await prove(prover, f.boundary, f.bad)).result, 'exceeds_boundary');
});

test('F2: policies that name no programs are not proved', { skip }, async () => {
  const strip = (t) => edit(t, (d) => { for (const p of Object.values(d.network_policies)) delete p.binaries; });
  const task = edit(strip(ours.task), (d) => d.network_policies.family_home.endpoints[0].rules.push({ allow: { method: 'GET', path: '/inbox/*' } }));
  const proofs = await proveSetup(prover, { task, read: strip(ours.read), stop: ours.stop });
  assert.ok(proofs.some((p) => !p.ok && p.result === 'no programs'));
});

test('F3: a wildcard untrusted rule must be kept apart from the task policy', { skip }, async () => {
  const read = edit(ours.read, (d) => { d.network_policies.school_page.endpoints[0].rules = [{ allow: { method: 'GET', path: '/notices/**' } }]; });
  const near = edit(ours.task, (d) => { d.network_policies.school_page = { endpoints: [{ host: 'host.openshell.internal', port: 8712, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/notices/today' } }] }], binaries: [{ path: '/usr/bin/curl' }] }; });
  const bad = await proveSetup(prover, { task: near, read, stop: ours.stop });
  assert.ok(bad.some((p) => !p.ok && p.result === 'overlap'), 'GET /notices/today is reachable, so not proved');
  const good = await proveSetup(prover, { task: ours.task, read, stop: ours.stop });
  assert.ok(good.every((p) => p.ok), good.filter((p) => !p.ok).map((p) => p.name).join('; '));
});

test('a task endpoint with no port is near every port of a wildcard source', { skip }, async () => {
  const read = edit(ours.read, (d) => { d.network_policies.school_page.endpoints[0].rules = [{ allow: { method: 'GET', path: '/notices/**' } }]; });
  const near = edit(ours.task, (d) => { d.network_policies.school_page = { endpoints: [{ host: 'host.openshell.internal', protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'GET', path: '/notices/today' } }] }], binaries: [{ path: '/usr/bin/curl' }] }; });
  const bad = await proveSetup(prover, { task: near, read, stop: ours.stop });
  assert.ok(bad.some((p) => !p.ok && p.result === 'overlap'), 'an endpoint with no port could reach port 8712');
});

// Other people's policies use wildcard hosts, IP limits and query rules. The prover says a request
// "exceeds" when any version of it is refused, so each of these once looked like "can't reach".
const ep = (host, rules, more = {}) => ({ host, port: 443, protocol: 'rest', enforcement: 'enforce', rules, ...more }), get = (path, more = {}) => ({ allow: { method: 'GET', path, ...more } });
const one = (...endpoints) => YAML.stringify({ version: 1, network_policies: { a: { endpoints, binaries: [{ path: '/usr/bin/curl' }] } } });
test("a limit the question doesn't mention is never mistaken for \"can't reach\"", { skip }, async () => {
  const read = one(ep('mail.example.com', [get('/others')])), apart = async (...e) => (await proveSetup(prover, { task: one(...e), read })).filter((p) => /the task policy/.test(p.name)).every((p) => p.ok);
  assert.equal(await apart(ep('*.example.com', [get('/**')])), false, 'a wildcard host that covers it');
  assert.equal(await apart(ep('mail.example.com', [get('/**')], { allowed_ips: ['10.1.0.0/16'] })), false, 'some IP addresses only');
  assert.equal(await apart(ep('mail.example.com', [get('/**', { query: { a: 'b' } })])), false, 'some queries only');
  assert.equal(await apart(ep('mail.example.com', [get('/**')], { deny_rules: [{ method: 'GET', path: '/others', query: { a: 'b' } }] })), false, 'denied for some queries only');
  assert.equal(await apart(ep('mail.example.com', [get('/family')]), ep('*.example.org', [get('/**')])), true, 'really apart, next to an unrelated wildcard');
});
test('a policy with wildcard and exact hosts is proved in two halves, and only where that is sound', { skip }, async () => {
  const doc = (...e) => YAML.parse(one(...e)), all = [get('/**')], B = doc(ep('*.wiki.example', all), ep('api.example.com', [get('/a')]));
  assert.equal((await proveWithin(prover, B, B)).ok, true);
  assert.equal((await proveWithin(prover, B, doc(ep('*.wiki.example', all), ep('api.example.com', [get('/b')])))).result, 'exceeds_boundary', 'the exact half says no');
  assert.equal((await proveWithin(prover, B, doc(ep('*.wiki.example', [{ allow: { method: 'POST', path: '/x' } }])))).result, 'exceeds_boundary', 'the wildcard half says no');
  assert.equal((await proveWithin(prover, B, doc(ep('*.other.example', all)))).ok, false, 'a host it never named');
  const meet = doc(ep('*.wiki.example', all), ep('en.wiki.example', [get('/a')])); assert.equal((await proveWithin(prover, meet, meet)).result, 'unsupported', 'one covers the other: no answer');
  assert.equal((await proveWithin(prover, readsBoundary(meet), meet, { ideal: true })).ok, true); assert.equal((await proveWithin(prover, readsBoundary(meet), doc(ep('en.wiki.example', [{ allow: { method: 'POST', path: '/a' } }])), { ideal: true })).ok, false);
});
test('wildcard hosts meet unless they end differently', () => {
  for (const [a, b, want] of [['*.run.app', '*.sentry.io', false], ['*.googleapis.com', '*-ai.googleapis.com', true], ['*.a.example', '*.example', true], ['*.example', 'x.example', true], ['*.example', 'example', false]]) assert.equal(hostsMeet(a, b), want, `${a} ${b}`);
});
