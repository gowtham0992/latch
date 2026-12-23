// The guard: OpenShell middleware that turns changes off once a sandbox has read an address the
// owner doesn't trust. No plugin, no policy switch, so it also covers an agent inside the sandbox.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import grpc from '../plugin/node_modules/@grpc/grpc-js/build/src/index.js';
import protoLoader from '../plugin/node_modules/@grpc/proto-loader/build/src/index.js';
import { checkConfig, createMiddleware, decide } from '../plugin/lib/middleware.mjs';
import { PAUSE_CODE, OFF_CODE, guardState, isUntrusted } from '../plugin/lib/guard.mjs';
import { findings } from '../plugin/lib/check.mjs';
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
  for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'CONNECT', 'PROPFIND', '']) assert.equal(say(t(m, 'calendar.example', '/1'), OFF).code, OFF_CODE, m);
  assert.equal(say(t('GET', 'calendar.example', '/1', 'a=1'), OFF).allow, true, 'trusted reads still work');
  assert.equal(say(t('GET', 'mail.example', '/inbox/others'), OFF).allow, true, 'and so does reading it again');
});
test('after the read, nothing can be carried back in a query or a body, unless queries are allowed', () => {
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'q=secret'), OFF).code, 'latch_query_to_untrusted');
  assert.equal(say(t('GET', 'a.forum.example', '/s'), OFF, Buffer.from('x')).code, 'latch_body_to_untrusted');
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'page=2'), OFF, null, { ...config, queries: true }).allow, true);
  assert.equal(say(t('GET', 'a.forum.example', '/s', 'q=1')).allow, true, 'the first read may have one: nothing untrusted has been read yet');
});
test('with pause, the first untrusted read is refused once, in words OpenShell will show the agent', () => {
  const c = { ...config, pause: true }, read = t('GET', 'mail.example', '/inbox/others'), ask = (off, paused, x = read, k = c) => decide(k, x, null, new Set(), 0, { off, paused });
  assert.deepEqual([ask(null, false).allow, ask(null, false).code, ask(null, false).pause], [false, PAUSE_CODE, true]);
  for (const c of [PAUSE_CODE, OFF_CODE]) assert.match(c, /^[a-z][a-z0-9_]{0,63}$/, 'OpenShell drops a reason code that isn\'t this shape');
  assert.deepEqual([ask(null, true).allow, ask(null, true).mark], [true, true], 'asked again: read, and changes go off');
  assert.equal(ask(null, false, t('POST', 'calendar.example', '/1')).allow, true, 'changes are still on in between');
  assert.equal(ask(OFF, false).allow, true, 'already read-only: nothing left to pause for'); assert.equal(ask(null, false, read, config).allow, true, 'only if asked for');
  assert.equal(checkConfig(c), null); assert.match(checkConfig({ ...config, pause: 'yes' }), /true or false/);
  const f = join(mkdtempSync(join(tmpdir(), 'latch-guard-')), 'guard.json'), s = guardState(f);
  s.pause('a', 1000); assert.equal(s.get('a'), null, 'a pause alone leaves changes on'); assert.deepEqual([s.paused('a', 2000), s.paused('b', 2000), s.paused('a', 1000 + 11 * 60_000)], [true, false, false]);
  s.refuse('a', read); assert.equal(s.get('a'), null); s.mark('a', { host: 'h', path: '/p' }, 3000); assert.equal(s.get('a').host, 'h'); assert.equal(s.clear('a').path, '/p'); assert.equal(s.paused('a', 3000), false, 'a reset clears both');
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

for (const hooks of ['http', 'legacy']) test(`the service, over gRPC as OpenShell calls it (${hooks} hooks): marked before the answer, per sandbox, and no when unsure`, async () => {
  const f = join(mkdtempSync(join(tmpdir(), 'latch-guard-')), 'guard.json'), mw = createMiddleware({ guardFile: f, hooks }), port = await mw.listen('127.0.0.1:0');
  const def = protoLoader.loadSync('supervisor_middleware.proto', { includeDirs: [fileURLToPath(new URL('../plugin/proto/', import.meta.url))], keepCase: false, longs: Number, enums: String, defaults: true, oneofs: true, objects: true });
  const { SupervisorMiddleware, HttpHooks } = grpc.loadPackageDefinition(def).openshell.middleware.v1, c = new (hooks === 'http' ? HttpHooks : SupervisorMiddleware)(`127.0.0.1:${port}`, grpc.credentials.createInsecure());
  const value = (v) => (typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : typeof v === 'number' ? { numberValue: v } : Array.isArray(v) ? { listValue: { values: v.map(value) } } : { structValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } });
  const ask = (sandboxId, target) => new Promise((ok, bad) => hooks === 'http' ? (() => { const s = c.EvaluateHttpRequestHook(); s.on('error', bad); s.on('data', (r) => ok(r.deny ? ['DENY', r.deny.diagnostics.reasonCode] : [r.preflightResult?.continueWithoutBody ? 'ALLOW' : 'asked for the body', ''])); s.write({ preflight: { request: { target }, context: { sandboxId }, config: value(config).structValue, permittedBodyModes: ['HTTP_BODY_MODE_WHOLE_BODY', 'HTTP_BODY_MODE_DUPLEX'], limits: { maxWholeBodyBytes: 65536 }, declaredBodyBytes: 0 } }); s.end(); })() : c.EvaluateHttpRequest({ context: { sandboxId }, target, config: value(config).structValue }, (e, r) => (e ? bad(e) : ok([r.decision.replace('DECISION_', ''), r.reasonCode]))));
  try {
    assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['ALLOW', '']);
    assert.deepEqual(await ask('one', t('GET', 'mail.example', '/inbox/others')), ['ALLOW', '']); assert.equal(JSON.parse(readFileSync(f, 'utf8')).one.path, '/inbox/others');
    assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['DENY', OFF_CODE]);
    assert.deepEqual(await ask('two', t('POST', 'calendar.example', '/1')), ['ALLOW', ''], 'another sandbox is not affected');
    assert.deepEqual(await ask('', t('GET', 'mail.example', '/inbox/others')), ['DENY', 'latch_unknown_sandbox']);
    mw.guard.clear('one'); assert.deepEqual(await ask('one', t('POST', 'calendar.example', '/1')), ['ALLOW', '']);
    config.pause = true; try { assert.deepEqual([await ask('three', t('GET', 'mail.example', '/inbox/others')), await ask('three', t('POST', 'calendar.example', '/1')), await ask('three', t('GET', 'mail.example', '/inbox/others')), await ask('three', t('POST', 'calendar.example', '/1'))], [['DENY', PAUSE_CODE], ['ALLOW', ''], ['ALLOW', ''], ['DENY', OFF_CODE]]); } finally { delete config.pause; }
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
  assert.deepEqual(Object.values(g.policy.network_policies).map((p) => p.name), ['hub', 'model'], 'NemoClaw needs a name on each');
});
test('init --guard can be told of part of a host the policy allows whole', () => {
  const d = doc(), p = pickForGuard(rulesOf(d), ['api.github.com/repos/**', 'api.github.com:443/search/*', 'docs.example']), g = guardPolicy(d, p.untrusted, { parts: p.parts }).policy.network_middlewares['latch-guard'].config;
  assert.deepEqual(g.untrusted, [{ host: 'docs.example', port: 443 }, { host: 'api.github.com', path: '/repos/**' }, { host: 'api.github.com', port: 443, path: '/search/*' }]); assert.equal(checkConfig(g), null);
  assert.throws(() => pickForGuard(rulesOf(d), ['other.example/x']), /doesn't name other\.example/); assert.throws(() => pickForGuard(rulesOf(d), ['api.github.com/a?b']), /use \* for one part/);
  assert.throws(() => guardPolicy(d, [], { parts: [{ host: 'model.example', path: '/x' }], always: ['model.example'] }), /both untrusted and always/);
});
test('init --guard and the check say when the rest of a host is left unmarked', () => {
  const d = doc(), made = (words, x = d) => { const p = pickForGuard(rulesOf(x), words); return guardPolicy(x, p.untrusted, { parts: p.parts }); }, ids = (g) => findings({ box: 'b', policy: g.policy }).map((f) => f.checkId);
  assert.deepEqual(made(['api.github.com/repos/**']).beside, ['api.github.com']); assert.ok(ids(made(['api.github.com/repos/**'])).includes('latch.guard_in_part'));
  assert.deepEqual(made(['api.github.com']).beside, []); assert.ok(!ids(made(['api.github.com'])).includes('latch.guard_in_part'));
  d.network_policies.hub.endpoints.push({ host: 'github.com', port: 443 }, { host: 'raw.githubusercontent.com', port: 443 });
  assert.deepEqual(made(['api.github.com']).beside, ['github.com', 'raw.githubusercontent.com'], 'the same issue is on the website too'); assert.deepEqual(made(['api.github.com', 'github.com', 'raw.githubusercontent.com']).beside, []);
  const mail = { version: 1, network_policies: { m: { endpoints: [{ host: 'mail.example', port: 443, protocol: 'rest', rules: ['/inbox/family', '/inbox/others'].map((path) => ({ allow: { method: 'GET', path } })) }] } } };
  assert.deepEqual(made(['2'], mail).beside, [], 'a policy that already tells the two apart needs no note');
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
test('the NemoClaw example is what Latch writes, and its settings are ones Latch accepts', () => {
  const p = YAML.parse(readFileSync(new URL('../examples/nemoclaw-guard.yaml', import.meta.url), 'utf8')).spec.sandboxes.assistant.network.policy.explicit, m = p.network_middlewares['latch-guard'];
  assert.equal(checkConfig(m.config), null);
  const { network_middlewares: _, ...before } = p, again = guardPolicy(before, [], { parts: m.config.untrusted }).policy;
  assert.deepEqual(again, p);
});
test('a reset also clears a pause nobody read past, so the next chat gets a pause of its own', () => {
  const s = guardState(join(mkdtempSync(join(tmpdir(), 'latch-pause-')), 'guard.json')), now = Date.now();
  s.pause('a', now); assert.equal(s.paused('a', now + 1000), true);
  assert.equal(s.clear('a'), null, 'nothing was off, so nothing to report'); assert.equal(s.paused('a', now + 2000), false);
  s.pause('a', now + 3000); assert.equal(s.paused('a', now + 4000), true, 'a new pause counts');
  s.mark('a', { host: 'h', path: '/x' }, now + 5000); assert.equal(s.get('a').path, '/x', 'the old reset does not clear a new mark');
  assert.equal(s.clear('a').path, '/x'); assert.equal(s.get('a'), null); assert.equal(s.paused('a', now + 6000), false);
});
