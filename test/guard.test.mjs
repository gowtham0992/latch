// The guard: OpenShell middleware that turns changes off once a sandbox has read an address the
// owner doesn't trust. No plugin, no policy switch, so it also covers an agent inside the sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grpc from '../plugin/node_modules/@grpc/grpc-js/build/src/index.js';
import protoLoader from '../plugin/node_modules/@grpc/proto-loader/build/src/index.js';
import { checkConfig, createMiddleware, decide } from '../plugin/lib/middleware.mjs';
import { guardState, isUntrusted } from '../plugin/lib/guard.mjs';
import { guardPolicy, pick, pickForGuard, rulesOf } from '../plugin/lib/init-policies.mjs';

const config = { mode: 'guard', untrusted: [{ host: 'mail.example', port: 443, path: '/inbox/others' }, { host: '*.forum.example' }] };
const t = (method, host, path, query = '') => ({ method, host, port: 443, path, query });
const say = (target, off = null, body = null, c = config) => decide(c, target, body, new Set(), 0, { off });
const OFF = { at: 'x', host: 'mail.example', path: '/inbox/others' };

test('before any untrusted read, everything the policy allows goes through', () => {
  for (const x of [t('GET', 'mail.example', '/inbox/family'), t('POST', 'mail.example', '/send'), t('DELETE', 'calendar.example', '/1')]) assert.deepEqual([say(x).allow, Boolean(say(x).mark)], [true, false]);
});
test('an untrusted read is let through and marked; after it, no change goes anywhere', () => {
  assert.deepEqual([say(t('GET', 'mail.example', '/inbox/others')).allow, say(t('GET', 'mail.example', '/inbox/others')).mark], [true, true]);
  assert.equal(say(t('POST', 'a.forum.example', '/search')).mark, true, 'the answer to a POST can carry a stranger\'s words too');
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT', 'PROPFIND', '']) assert.equal(say(t(m, 'calendar.example', '/1'), OFF).code, 'latch_changes_off', m);
  assert.equal(say(t('GET', 'calendar.example', '/1', 'a=1'), OFF).allow, true, 'trusted reads still work');
  assert.equal(say(t('GET', 'mail.example', '/inbox/others'), OFF).allow, true, 'and so does reading it again');
});
test('after the read, nothing can be carried back in a query or a body, unless queries are allowed', () => {
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'q=secret'), OFF).code, 'latch_query_to_untrusted');
  assert.equal(say(t('GET', 'a.forum.example', '/s'), OFF, Buffer.from('x')).code, 'latch_body_to_untrusted');
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'page=2'), OFF, null, { ...config, queries: true }).allow, true);
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'q=1')).allow, true, 'the first read may have one: nothing untrusted has been read yet');
});
test('other spellings of an untrusted address are still untrusted', () => {
  for (const p of ['/inbox/others/', '//inbox/others', '/inbox/./others', '/inbox/x/../others', '/inbox/%6fthers', '/inbox/%256fthers', '/INBOX/Others']) assert.ok(isUntrusted(config.untrusted, t('GET', 'MAIL.example', p)), p);
  for (const [h, p] of [['mail.example', '/inbox/family'], ['forum.example', '/'], ['mail.example.evil', '/inbox/others']]) assert.ok(!isUntrusted(config.untrusted, t('GET', h, p)), h + p);
  const issues = [{ host: 'h', path: '/repos/*/*/issues/**' }];
  for (const p of ['/repos/a/b/issues', '/repos/a/b/issues/7/comments', '/repos/a/b/x/../issues/7']) assert.ok(isUntrusted(issues, t('GET', 'h', p)), p);
  for (const p of ['/repos/a/issues', '/repos/a/b/c/issues', '/repos/a/b/issues2', '/repos/a/b']) assert.ok(!isUntrusted(issues, t('GET', 'h', p)), p);
  assert.ok(isUntrusted([{ host: 'h', path: '/a/**' }], t('GET', 'h', '/a/b/c'))); assert.ok(!isUntrusted([{ host: 'h', path: '/a/**' }], t('GET', 'h', '/ab')));
});
test('a config that says anything else is refused when the policy is set', () => {
  assert.equal(checkConfig(config), null);
  for (const c of [{ mode: 'guard' }, { mode: 'guard', untrusted: [] }, { mode: 'guard', untrusted: [{ path: '/x' }] }, { mode: 'guard', untrusted: [{ host: 'h', path: '/a?' }] }, { mode: 'guard', untrusted: [{ host: 'h', path: 'a' }] }, { ...config, off: true }, { ...config, queries: 'yes' }]) assert.ok(checkConfig(c), JSON.stringify(c));
});
test('the state is on the host only, private, survives a restart, and a damaged file is not a clean start', () => {
  const f = join(mkdtempSync(join(tmpdir(), 'latch-guard-')), 'sub', 'guard.json'), s = guardState(f);
  assert.equal(s.get('a'), null); s.mark('a', { host: 'h', path: '/p' }, 0); s.mark('a', { host: 'later', path: '/' }, 9);
  assert.equal(guardState(f).get('a').host, 'h', 'the first read is what is kept'); assert.equal(guardState(f).get('b'), null);
  assert.equal(statSync(f).mode & 0o777, 0o600); assert.equal(statSync(dirname(f)).mode & 0o777, 0o700);
  s.refuse('a', t('POST', 'x.example', '/y')); assert.deepEqual([s.get('a').refused, s.get('a').last], [1, 'POST x.example/y']);
  assert.equal(s.clear('a').host, 'h'); assert.equal(s.get('a'), null);
  writeFileSync(f, '{oops'); assert.throws(() => s.get('a'));
});

test('the service, over gRPC as OpenShell calls it: marked before the answer, per sandbox, and no when unsure', async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'latch-guard-')), 'guard.json'), mw = createMiddleware({ guardFile: f }), port = await mw.listen('127.0.0.1:0');
  const def = protoLoader.loadSync('supervisor_middleware.proto', { includeDirs: [fileURLToPath(new URL('../plugin/proto/', import.meta.url))], keepCase: false, longs: Number, enums: String, defaults: true, oneofs: true, objects: true });
  const c = new (grpc.loadPackageDefinition(def).openshell.middleware.v1.SupervisorMiddleware)(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
  const value = (v) => (typeof v === 'string' ? { stringValue: v } : typeof v === 'number' ? { numberValue: v } : Array.isArray(v) ? { listValue: { values: v.map(value) } } : { structValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } });
  const ask = (sandboxId, target) => new Promise((ok, bad) => c.EvaluateHttpRequest({ context: { sandboxId }, target, config: value(config).structValue }, (e, r) => (e ? bad(e) : ok([r.decision.replace('DECISION_', ''), r.reasonCode]))));
  try {
    assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['ALLOW', '']);
    assert.deepEqual(await ask('one', t('GET', 'mail.example', '/inbox/others')), ['ALLOW', '']); assert.equal(JSON.parse(readFileSync(f, 'utf8')).one.path, '/inbox/others');
    assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['DENY', 'latch_changes_off']);
    assert.deepEqual(await ask('two', t('POST', 'calendar.example', '/1')), ['ALLOW', ''], 'another sandbox is not affected');
    assert.deepEqual(await ask('', t('GET', 'mail.example', '/inbox/others')), ['DENY', 'latch_unknown_sandbox']);
    mw.guard.clear('one'); assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['ALLOW', '']);
    writeFileSync(f, '{oops'); assert.deepEqual(await ask('two', t('GET', 'calendar.example', '/1')), ['DENY', 'latch_state_unreadable']);
  } finally { c.close(); await mw.close(); }
});

const doc = () => ({ version: 1, network_policies: {
  hub: { endpoints: [{ host: 'api.github.com', port: 443, access: 'full' }, { host: 'docs.example', port: 443, protocol: 'rest', access: 'read-only', tls: 'terminate' }], binaries: [{ path: '/usr/bin/curl' }] },
  model: { endpoints: [{ host: 'model.example', port: 443 }], binaries: [{ path: '/usr/bin/node' }] },
} });
const guard = (d, words, o) => guardPolicy(d, pick(rulesOf(d), words).untrusted, o);
test('init --guard: one policy, every address looked into and asked about, except the agent\'s own model', () => {
  const g = guard(doc(), ['api.github.com'], { always: ['model.example'] }), e = (h) => Object.values(g.policy.network_policies).flatMap((p) => p.endpoints).find((x) => x.host === h);
  assert.deepEqual(e('api.github.com'), { host: 'api.github.com', port: 443, access: 'full', protocol: 'rest', enforcement: 'enforce' });
  assert.deepEqual(e('docs.example'), { host: 'docs.example', port: 443, protocol: 'rest', access: 'read-only', enforcement: 'enforce' });
  assert.deepEqual(e('model.example'), { host: 'model.example', port: 443 });
  assert.deepEqual(g.policy.network_middlewares['latch-guard'], { middleware: 'latch', order: 1, config: { mode: 'guard', untrusted: [{ host: 'api.github.com', port: 443 }] }, on_error: 'fail_closed', endpoints: { include: ['api.github.com', 'docs.example'], exclude: ['model.example'] } });
  assert.equal(checkConfig(g.policy.network_middlewares['latch-guard'].config), null); assert.deepEqual(g.opened, ['api.github.com:443']);
});
test('init --guard can be told of part of a host the policy allows whole', () => {
  const d = doc(), p = pickForGuard(rulesOf(d), ['api.github.com/repos/**', 'api.github.com:443/search/*', 'docs.example']), g = guardPolicy(d, p.untrusted, { parts: p.parts }).policy.network_middlewares['latch-guard'].config;
  assert.deepEqual(g.untrusted, [{ host: 'docs.example', port: 443 }, { host: 'api.github.com', path: '/repos/**' }, { host: 'api.github.com', port: 443, path: '/search/*' }]); assert.equal(checkConfig(g), null);
  assert.throws(() => pickForGuard(rulesOf(d), ['other.example/x']), /doesn't name other\.example/); assert.throws(() => pickForGuard(rulesOf(d), ['api.github.com/a?b']), /use \* for one part/);
  assert.throws(() => guardPolicy(d, [], { parts: [{ host: 'model.example', path: '/x' }], always: ['model.example'] }), /both untrusted and always/);
});
test('init --guard refuses what it can\'t cover: raw connections, no untrusted address, an unknown or untrusted model host', () => {
  const raw = doc(); raw.network_policies.db = { endpoints: [{ host: 'db.example', port: 6379, protocol: 'tcp' }] };
  assert.throws(() => guard(raw, ['api.github.com']), /db\.example:6379 \(it isn't plain HTTP\)/); assert.ok(guard(raw, ['api.github.com'], { always: ['db.example'] }));
  assert.throws(() => guard(doc(), []), /at least one/); assert.throws(() => guard(doc(), ['api.github.com'], { always: ['nope'] }), /doesn't name nope/); assert.throws(() => guard(doc(), ['api.github.com'], { always: ['api.github.com'] }), /both untrusted and always/);
});
test('init --guard keeps other middleware, and splits long lists the way OpenShell needs', () => {
  const d = doc(); d.network_middlewares = { mine: { middleware: 'openshell/regex', order: 7, endpoints: { include: ['docs.example'] } } }; for (let i = 0; i < 40; i++) d.network_policies.hub.endpoints.push({ host: `h${i}.example`, port: 443 });
  const m = guard(d, ['api.github.com']).policy.network_middlewares; assert.deepEqual(Object.keys(m), ['mine', 'latch-guard-1', 'latch-guard-2']); assert.deepEqual(Object.values(m).map((x) => x.order), [7, 8, 9]); assert.ok(Object.values(m).every((x) => x.endpoints.include.length <= 32));
});
