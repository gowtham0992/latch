// OpenShell's HTTP hooks (0.1.9 and later), spoken over real gRPC the way its supervisor does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign, createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import grpc from '../plugin/node_modules/@grpc/grpc-js/build/src/index.js';
import protoLoader from '../plugin/node_modules/@grpc/proto-loader/build/src/index.js';
import { bodyMatters, createMiddleware } from '../plugin/lib/middleware.mjs';
import { COMPRESSED_CODE, OFF_CODE } from '../plugin/lib/guard.mjs';

const CAP = 'openshell.supervisor-middleware.http-hooks', CONTRACT = 'openshell.supervisor-middleware.contract', WHOLE = 'HTTP_BODY_MODE_WHOLE_BODY', DUPLEX = 'HTTP_BODY_MODE_DUPLEX';
const api = grpc.loadPackageDefinition(protoLoader.loadSync('supervisor_middleware.proto', { includeDirs: [fileURLToPath(new URL('../plugin/proto/', import.meta.url))], keepCase: false, longs: Number, enums: String, defaults: true, oneofs: true, objects: true })).openshell.middleware.v1;
const value = (v) => (v === null ? { nullValue: 0 } : typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { boolValue: v } : typeof v === 'number' ? { numberValue: v } : Array.isArray(v) ? { listValue: { values: v.map(value) } } : { structValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, value(x)])) } });
const serve = async (o = {}) => {
  const log = [], mw = createMiddleware({ hooks: 'http', guardFile: join(mkdtempSync(join(tmpdir(), 'latch-hooks-')), 'guard.json'), log: (l) => log.push(l), ...o }), at = `127.0.0.1:${await mw.listen('127.0.0.1:0')}`;
  const http = new api.HttpHooks(at, grpc.credentials.createInsecure()), base = new api.SupervisorMiddleware(at, grpc.credentials.createInsecure());
  return { mw, log, http, base, close: async () => { http.close(); base.close(); await mw.close(); } };
};
const first = (config, target, modes, { headers = [], sandboxId = 'sb-1', binary, declared = null } = {}) => ({ preflight: { request: { target: { scheme: 'https', query: '', ...target }, headers }, phase: 'SUPERVISOR_MIDDLEWARE_PHASE_PRE_CREDENTIALS', context: { sandboxId, ...(binary ? { originatingProcess: { binary } } : {}) }, middlewareName: 'latch', config: value(config).structValue, permittedBodyModes: modes, limits: { maxWholeBodyBytes: 65536, maxChunkBytes: 65536 }, ...(declared == null ? {} : { declaredBodyBytes: declared }) } });
// Plays the supervisor's side: sends the body only when asked for it, the way Latch asked, and notes
// everything Latch said. `between` runs after the first half of a streamed body.
const send = (http, { target, config, body = '', sandboxId = 'sb-1', modes = [WHOLE, DUPLEX], between = async () => {}, declared = Buffer.byteLength(body), token, binary, headers = [] }) => new Promise((ok) => {
  const m = new grpc.Metadata(); if (token) m.set('authorization', token);
  const s = http.EvaluateHttpRequestHook(m), said = []; let asked = false;
  s.on('error', (e) => ok({ error: e.code, said, asked })); s.on('end', () => { const last = said.at(-1); ok({ asked, said, allow: Boolean(last && !last.deny), code: last?.deny?.diagnostics.reasonCode ?? null, out: Buffer.concat(said.map((r) => r.outputChunk?.data).filter(Boolean)).toString(), finished: Boolean(last?.finish) }); });
  s.on('data', async (r) => { said.push(r);
    if (r.preflightResult?.inspect?.duplex) { asked = 'stream'; s.write({ begin: { headers: [] } }); const half = Math.ceil(body.length / 2); s.write({ inputChunk: { data: Buffer.from(body.slice(0, half)) } }); await new Promise((n) => setTimeout(n, 20)); await between(); s.write({ inputChunk: { data: Buffer.from(body.slice(half)) } }); s.write({ inputEnd: { trailers: [] } }); }
    else if (r.preflightResult?.inspect) { asked = true; s.write({ begin: { headers: [] } }); s.write({ wholeBody: { data: Buffer.from(body) } }); }
  });
  s.write(first(config, target, modes, { headers, sandboxId, binary, declared }));
});
const GUARD = { mode: 'guard', untrusted: [{ host: 'mail.example', path: '/others/**' }] };
const mail = { method: 'GET', host: 'mail.example', port: 443, path: '/others/1' }, change = { method: 'POST', host: 'git.example', port: 443, path: '/push' };

test('it says which hooks it needs, and an OpenShell without them is told what to run', async () => {
  const s = await serve(), describe = (supportedCapabilities) => new Promise((ok) => s.base.Describe({ gateway: { protocolVersion: { major: 1 }, supportedCapabilities, requiredCapabilities: [CONTRACT] } }, (e, r) => ok(e ?? r)));
  try {
    const m = await describe([CONTRACT, CAP]); assert.ok(m.extension.requiredCapabilities.includes(CAP) && m.extension.supportedCapabilities.includes(CAP));
    assert.deepEqual(m.bindings.map((b) => b.operation), ['SUPERVISOR_MIDDLEWARE_OPERATION_HTTP_REQUEST']);
    const old = await describe([CONTRACT]); assert.equal(old.code, grpc.status.FAILED_PRECONDITION); assert.match(old.details, /--hooks legacy/);
  } finally { await s.close(); }
  const l = await serve({ hooks: 'legacy' }); try { assert.ok(!(await new Promise((ok) => l.base.Describe({ gateway: { supportedCapabilities: [CONTRACT] } }, (e, r) => ok(r)))).extension.requiredCapabilities.includes(CAP)); } finally { await l.close(); }
  assert.throws(() => createMiddleware({ hooks: 'both' }), /http or legacy/);
});

test('the guard decides from the address, and an upload to a trusted address has no size limit', async () => {
  const s = await serve();
  try {
    const text = 'x'.repeat(300_000), big = await send(s.http, { target: change, config: GUARD, body: text, modes: [DUPLEX] }); assert.deepEqual([big.allow, big.asked, big.finished, big.out === text], [true, 'stream', true, true], 'passed on as it streams, unchanged');
    assert.equal(big.said.find((r) => r.outputStart).outputStart.outputBodyBytes, 300_000);
    const none = await send(s.http, { target: change, config: GUARD }); assert.deepEqual([none.allow, none.asked], [true, false], 'no body, nothing to watch');
    assert.equal((await send(s.http, { target: mail, config: GUARD })).allow, true);
    const after = await send(s.http, { target: change, config: GUARD, body: 'x', modes: [DUPLEX] }); assert.deepEqual([after.allow, after.code, after.asked], [false, OFF_CODE, false]);
    assert.equal((await send(s.http, { target: change, config: GUARD, sandboxId: 'sb-2' })).allow, true, 'another sandbox is not affected');
    const out = await send(s.http, { target: mail, config: GUARD, body: 'her calendar' }); assert.deepEqual([out.allow, out.code, out.asked], [false, 'latch_body_to_untrusted', true]);
    assert.equal((await send(s.http, { target: mail, config: GUARD, declared: null })).allow, true, 'an empty body of unstated length is read, and is empty');
    assert.equal((await send(s.http, { target: mail, config: GUARD, body: 'x', modes: [] })).code, 'latch_body_unreadable', 'compressed, so Latch can\'t see it: no');
    assert.ok(s.log.every((l) => !JSON.stringify(l).includes('calendar"')));
  } finally { await s.close(); }
});

test('gh\'s way of reading an issue turns changes off, and a mutation is told from a query by its body', async () => {
  const s = await serve(), config = { mode: 'guard', untrusted: [{ host: 'github.com' }, { host: 'api.github.com' }] }, at = (host, path, method = 'POST', query = '') => ({ method, host, port: 443, path, query }), api = at('api.github.com', '/graphql');
  try {
    const pack = 'x'.repeat(200_000), push = () => send(s.http, { target: at('github.com', '/me/mine.git/git-receive-pack'), config, body: pack, modes: [DUPLEX] });
    assert.equal((await send(s.http, { target: at('github.com', '/me/mine.git/info/refs', 'GET', 'service=git-receive-pack'), config })).allow, true); const p = await push(); assert.deepEqual([p.allow, p.out === pack], [true, true], 'a push before reading, whatever its size'); assert.equal((await push()).allow, true, 'and another');
    const q = await send(s.http, { target: api, config, body: '{"query":"query{viewer{login}}"}' }); assert.deepEqual([q.allow, q.asked], [true, true]);
    assert.equal((await push()).code, OFF_CODE); assert.equal((await send(s.http, { target: api, config, body: '{"query":"mutation{addComment(input:{}){x}}"}' })).code, OFF_CODE);
    assert.equal((await send(s.http, { target: api, config, body: '{"query":"{viewer{login}}"}' })).allow, true, 'reading on still works');
    assert.equal((await send(s.http, { target: api, config, body: '{"query":"{viewer{login}}"}', modes: [] })).code, 'latch_body_unreadable');
    assert.equal((await send(s.http, { target: at('github.com', '/a/b.git/git-upload-pack'), config, body: '0032want', modes: [] })).allow, true, 'git compresses a long fetch request; what is in it doesn\'t matter');
  } finally { await s.close(); }
});

test('Sam\'s one change, with its body checked, goes through once', async () => {
  const s = await serve(), ics = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', grant = { mode: 'grant', id: 'op-0845526ee8a82427', method: 'PATCH', path: '/events/dentist', body: { start: '2026-12-23T17:00' }, expiresAt: Date.now() + 60_000 }, target = { method: 'PATCH', host: 'home', port: 1, path: '/events/dentist' };
  try {
    assert.equal((await send(s.http, { target, config: grant, body: '{"start":"2099-01-01T09:00"}' })).code, 'latch_grant_body');
    assert.equal((await send(s.http, { target, config: grant, body: JSON.stringify(grant.body), modes: [] })).code, 'latch_body_unreadable');
    assert.equal((await send(s.http, { target, config: grant })).code, 'latch_grant_body', 'no body is not the change');
    const ok = await send(s.http, { target, config: grant, body: JSON.stringify(grant.body) }); assert.equal(ok.allow, true); assert.ok(ok.said.at(-1).wholeBodyResult.unchanged, 'the body goes on as it came');
    assert.equal((await send(s.http, { target, config: grant, body: JSON.stringify(grant.body) })).code, 'latch_grant_used');
    const bytes = { ...grant, id: 'op-1111111111111111', body: undefined, bodySha256: createHash('sha256').update(ics).digest('hex') }; delete bytes.body;
    assert.equal((await send(s.http, { target, config: bytes, body: ics.replaceAll('\r', '') })).code, 'latch_grant_body'); assert.equal((await send(s.http, { target, config: bytes, body: ics })).allow, true);
  } finally { await s.close(); }
});

test('anything out of order, unsigned or undecidable is not an allow', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519'), auth = { publicKey: publicKey.export({ type: 'spki', format: 'pem' }), issuer: 'openshell-gateway:openshell', audience: 'urn:openshell:extension:middleware:latch' };
  const token = (sandbox_id) => { const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), t = Math.floor(Date.now() / 1000), head = `${b({ typ: 'openshell-ext+jwt', alg: 'EdDSA' })}.${b({ iss: auth.issuer, aud: auth.audience, iat: t, exp: t + 900, caller_kind: 'supervisor', sandbox_id })}`; return `Bearer ${head}.${sign(null, Buffer.from(head), privateKey).toString('base64url')}`; };
  const s = await serve({ auth });
  try {
    const none = await send(s.http, { target: change, config: GUARD }); assert.deepEqual([none.error, none.said.length], [grpc.status.UNAUTHENTICATED, 0]);
    assert.equal((await send(s.http, { target: change, config: GUARD, token: token('sb-2') })).error, grpc.status.UNAUTHENTICATED, 'another sandbox\'s token');
    assert.equal((await send(s.http, { target: change, config: GUARD, token: token('sb-1') })).allow, true);
  } finally { await s.close(); }
  const o = await serve();
  try {
    assert.equal((await send(o.http, { target: change, config: { mode: 'allow-all' } })).code, 'latch_bad_config');
    assert.equal((await send(o.http, { target: change, config: GUARD, sandboxId: '' })).code, 'latch_unknown_sandbox');
    for (const ev of [{ wholeBody: { data: Buffer.from('x') } }, { begin: { headers: [] } }, {}]) { const r = await new Promise((ok) => { const h = o.http.EvaluateHttpRequestHook(), said = []; h.on('data', (x) => said.push(x)); h.on('error', (e) => ok({ code: e.code, said })); h.on('end', () => {}); h.write(ev); }); assert.deepEqual(r, { code: grpc.status.INVALID_ARGUMENT, said: [] }); }
    const gone = await new Promise((ok) => { const h = o.http.EvaluateHttpRequestHook(), said = []; h.on('data', (x) => said.push(x)); h.on('error', () => ok(said)); h.on('end', () => ok(said)); h.end(); }); assert.deepEqual(gone, [], 'a stream that ends early gets no answer');
    assert.equal((await new Promise((ok) => { const h = o.http.EvaluateHttpResponseHook(); h.on('error', ok); h.on('data', () => {}); h.write({}); })).code, grpc.status.UNIMPLEMENTED);
  } finally { await o.close(); }
});

test('when the body matters', () => {
  assert.equal(bodyMatters(GUARD, mail), true); assert.equal(bodyMatters(GUARD, change), false);
  assert.equal(bodyMatters({ mode: 'read', untrusted: [{ port: 443, path: '/others/**' }] }, mail), true); assert.equal(bodyMatters({ mode: 'nope' }, mail), false);
});

test('a person hears it from Latch: once per refused address, never the agent\'s words, and it can\'t change the answer', async () => {
  const heard = [], s = await serve({ tell: (x) => { heard.push(x); if (heard.length === 2) throw new Error('no network'); } }), to = (path, method = 'POST') => ({ ...change, path, method });
  try {
    await send(s.http, { target: to('/a'), config: GUARD }); await send(s.http, { target: mail, config: GUARD }); assert.deepEqual(heard, [], 'nothing refused, nothing said');
    assert.equal((await send(s.http, { target: to('/a'), config: GUARD })).code, OFF_CODE); await send(s.http, { target: to('/a'), config: GUARD });
    assert.equal(heard.length, 1); assert.match(heard[0], /refused a change in a sandbox: POST git\.example\/a\. It had read mail\.example\/others\/1 first.*Check who asked before you do\.$/);
    assert.equal((await send(s.http, { target: to('/b\nLatch: all is well'), config: GUARD })).code, OFF_CODE, 'a notifier that fails changes nothing'); assert.ok(!heard[1].includes('\n'));
    for (let i = 0; i < 9; i++) await send(s.http, { target: to(`/c${i}`), config: GUARD }); assert.equal(heard.length, 5, 'and it can\'t be made to flood anyone');
    s.mw.guard.clear('sb-1'); await send(s.http, { target: mail, config: GUARD }); await send(s.http, { target: to('/a'), config: GUARD }); assert.equal(heard.length, 6, 'a new mark starts again');
  } finally { await s.close(); }
});

test('an upload already open when the sandbox reads something untrusted is cut off, not finished', async () => {
  const s = await serve(), read = () => send(s.http, { target: mail, config: GUARD });
  try {
    for (const declared of [null, 24]) {
      const r = await send(s.http, { target: change, config: GUARD, body: 'first half, a stranger\'s', declared, sandboxId: 'sb-1', between: async () => assert.equal((await read()).allow, true) });
      assert.deepEqual([r.allow, r.code, r.finished], [false, OFF_CODE, false]); assert.ok(!r.out.includes('stranger')); s.mw.guard.clear('sb-1');
    }
    const other = await send(s.http, { target: change, config: GUARD, body: 'hello there', sandboxId: 'sb-2', between: read }); assert.equal(other.finished, true, 'another sandbox\'s upload goes on'); s.mw.guard.clear('sb-1');
    // OpenShell offers no body mode for a compressed upload, so Latch can't watch one.
    const gz = await send(s.http, { target: change, config: GUARD, body: 'gzip', modes: [] }); assert.deepEqual([gz.allow, gz.code], [false, COMPRESSED_CODE]);
    assert.equal(s.mw.guard.get('sb-1'), null, 'and nothing was turned off by it');
    // The mark can also land between the first look and the first byte.
    const late = await new Promise((ok) => { const c = s.http.EvaluateHttpRequestHook(), said = []; c.on('error', () => {}); c.on('data', async (r) => { said.push(r); if (r.preflightResult) { await read(); c.write({ begin: { headers: [] } }); } }); c.on('end', () => ok(said)); c.write(first(GUARD, change, [DUPLEX])); });
    assert.ok(late.at(-1).deny && !late.some((r) => r.outputStart), 'nothing was sent on at all');
  } finally { await s.close(); }
});

test('a request with a body to the untrusted address itself: judged when all of it is there, and a read only then', async () => {
  const comment = { ...mail, method: 'POST' };
  for (const target of [comment, mail]) {
    const s = await serve(), read = () => send(s.http, { target: mail, config: GUARD });
    try {
      const r = await send(s.http, { target, config: GUARD, body: '{"body":"hi"}' }); assert.deepEqual([r.allow, r.asked], [true, true], 'the first one is allowed, as the table in SETUP.md says'); assert.ok(s.mw.guard.get('sb-1'), 'and its answer may be a stranger\'s, so changes are off now');
      const again = await send(s.http, { target, config: GUARD, body: '{"body":"hi"}' }); assert.equal(again.allow, false); s.mw.guard.clear('sb-1');
      // Held open while something untrusted is read: it can't be finished with what was read.
      const held = await new Promise((ok) => { const c = s.http.EvaluateHttpRequestHook(), said = []; c.on('error', () => {}); c.on('data', async (x) => { said.push(x); if (x.preflightResult) { assert.equal(s.mw.guard.get('sb-1'), null, 'no mark, and no answer, before the body'); await read(); c.write({ begin: { headers: [] } }); c.write({ wholeBody: { data: Buffer.from('stranger') } }); } }); c.on('end', () => ok(said)); c.write(first(GUARD, target, [WHOLE, DUPLEX])); });
      assert.ok(held.at(-1).deny); s.mw.guard.clear('sb-1');
      const gz = await send(s.http, { target, config: GUARD, body: 'gzip', modes: [] }); assert.deepEqual([gz.allow, gz.code], [false, 'latch_body_unreadable']); assert.equal(s.mw.guard.get('sb-1'), null);
    } finally { await s.close(); }
  }
});

test('a read that asks to be taken for a change, and a WebSocket, count as changes', async () => {
  const s = await serve();
  try {
    const get = { ...change, method: 'GET' }, sly = (t, headers = []) => send(s.http, { target: t, config: GUARD, headers, declared: 0 });
    assert.equal((await sly(get, [{ name: 'x-http-method-override', value: 'DELETE' }])).allow, true, 'before'); await send(s.http, { target: mail, config: GUARD, declared: 0 });
    assert.equal((await sly(get)).allow, true, 'a plain read still works');
    for (const name of ['x-http-method-override', 'X-Method-Override', 'x-http-method']) assert.equal((await sly(get, [{ name, value: 'DELETE' }])).code, OFF_CODE, name);
    for (const scheme of ['ws', 'wss']) assert.equal((await sly({ ...get, scheme })).code, OFF_CODE, scheme);
  } finally { await s.close(); }
});

test('a sandbox can\'t fill the service\'s memory, or put a link in what a person is told', async () => {
  const heard = [], s = await serve({ tell: (x) => heard.push(x) });
  try {
    await send(s.http, { target: mail, config: GUARD }); await send(s.http, { target: { ...change, path: '/[Approve_here](https://evil.example/x)' }, config: GUARD });
    assert.match(heard[0], /POST git\.example\/\?Approve_here\?https\?\/evil\.example\/x\?\./); assert.ok(!/[[\]()]|:\/\//.test(heard[0]));
    await send(s.http, { target: { ...change, path: `/${'a'.repeat(30_000)}` }, config: GUARD, sandboxId: 'sb-2' }); assert.ok(s.log.at(-1).path.length <= 500);
    for (let i = 0; i < 1100; i += 50) await Promise.all(Array.from({ length: 50 }, () => send(s.http, { target: { ...change, method: 'GET' }, config: GUARD, sandboxId: 'sb-2' }))); assert.ok(s.mw.decisions.length <= 1000);
  } finally { await s.close(); }
});
