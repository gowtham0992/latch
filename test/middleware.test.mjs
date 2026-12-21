import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, checkConfig } from '../plugin/lib/middleware.mjs';

const grant = { mode: 'grant', id: 'op-0845526ee8a8242737c71e9380d9d95c', method: 'PATCH', path: '/calendar/events/dentist', body: { start: '2026-12-23T17:00' }, expiresAt: 2_000 };
const t = (method, path, query = '') => ({ method, path, query, host: 'host.openshell.internal', port: 8710 });
const b = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x));

test("grant: Sam's exact change goes through once, and nothing else does", () => {
  const used = new Set();
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist'), b({ start: '2099-01-01T09:00' }), used, 1_000).code, 'latch_grant_body');
  assert.equal(decide(grant, t('PATCH', '/calendar/events/choir'), b(grant.body), used, 1_000).code, 'latch_not_the_grant');
  assert.equal(decide(grant, t('DELETE', '/calendar/events/dentist'), b(''), used, 1_000).code, 'latch_not_the_grant');
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist', 'x=1'), b(grant.body), used, 1_000).code, 'latch_grant_query');
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist'), b({ start: '2026-12-23T17:00', title: 'x' }), used, 1_000).code, 'latch_grant_body');
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist'), b('not json'), used, 1_000).code, 'latch_grant_body');
  assert.equal(used.size, 0, 'refusals spend nothing');
  const ok = decide(grant, t('PATCH', '/calendar/events/dentist'), b(' {"start":"2026-12-23T17:00"} '), used, 1_000);
  assert.equal(ok.allow, true); assert.ok(used.has(grant.id));
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist'), b(grant.body), used, 1_000).code, 'latch_grant_used');
});

test('grant: expired, or a body-less grant (a stored change) ignores nothing else', () => {
  assert.equal(decide(grant, t('PATCH', '/calendar/events/dentist'), b(grant.body), new Set(), 2_001).code, 'latch_grant_expired');
  const stored = { mode: 'grant', id: 'op-1111111111111111', method: 'POST', path: '/operations/op-1111111111111111/apply', expiresAt: 2_000 };
  const used = new Set();
  assert.equal(decide(stored, t('POST', '/operations/op-1111111111111111/apply'), b({ start: '2099' }), used, 1).allow, true, 'the service ignores the body; so may the check');
  assert.equal(decide(stored, t('POST', '/operations/op-1111111111111111/apply'), b(''), used, 1).allow, false);
});

test('read: no query and no body to untrusted addresses; trusted ones untouched', () => {
  const read = { mode: 'read', untrusted: [{ port: 8712, path: '/notices' }, { port: 8710, path: '/inbox/others/**' }] };
  const at = (port, path, query = '') => ({ method: 'GET', host: 'host.openshell.internal', port, path, query });
  assert.equal(decide(read, at(8712, '/notices'), b(''), new Set()).allow, true);
  assert.equal(decide(read, at(8712, '/notices', 'd=dentist'), b(''), new Set()).code, 'latch_query_to_untrusted');
  assert.equal(decide(read, at(8712, '/notices'), b('secret'), new Set()).code, 'latch_body_to_untrusted');
  assert.equal(decide(read, at(8710, '/inbox/others', 'x=1'), b(''), new Set()).code, 'latch_query_to_untrusted');
  assert.equal(decide(read, at(8710, '/inbox/others/3', 'x=1'), b(''), new Set()).code, 'latch_query_to_untrusted');
  assert.equal(decide(read, at(8710, '/inbox/family', 'x=1'), b(''), new Set()).allow, true, 'trusted reads are left alone');
});

test('a config that says anything else is refused when the policy is set', () => {
  for (const c of [null, {}, { mode: 'allow-all' }, { ...grant, id: 'x' }, { ...grant, method: 'TRACE' }, { ...grant, path: '/a?b=1' }, { ...grant, expiresAt: 'soon' }, { mode: 'read' }]) assert.ok(checkConfig(c), JSON.stringify(c));
  assert.equal(checkConfig(grant), null);
  assert.equal(decide({ mode: 'nope' }, t('GET', '/'), b(''), new Set()).allow, false, 'a bad config fails closed');
});

test('a grant is bound to the sandbox and the program Latch named', () => {
  const g = { mode: 'grant', id: 'grant-bind-1234', method: 'POST', path: '/operations/op-1/apply', expiresAt: Date.now() + 60_000, sandboxes: ['sb-1'], programs: ['/usr/bin/curl'] };
  const t = { method: 'POST', path: '/operations/op-1/apply', port: 8710 };
  const curl = { sandboxId: 'sb-1', originatingProcess: { binary: '/usr/bin/curl' } };
  assert.equal(decide(g, t, null, new Set(), Date.now(), { ...curl, sandboxId: 'sb-2' }).code, 'latch_grant_other_sandbox');
  assert.equal(decide(g, t, null, new Set(), Date.now(), { sandboxId: 'sb-1', originatingProcess: { binary: '/usr/bin/python3' } }).code, 'latch_grant_other_program');
  assert.equal(decide(g, t, null, new Set(), Date.now(), { sandboxId: 'sb-1' }).code, 'latch_grant_other_program', 'an unknown program does not match');
  const used = new Set();
  assert.equal(decide(g, t, null, used, Date.now(), { sandboxId: 'sb-2', originatingProcess: { binary: '/usr/bin/curl' } }).allow, false);
  assert.equal(used.size, 0, 'a refused request does not spend the grant');
  assert.equal(decide(g, t, null, used, Date.now(), curl).allow, true);
  assert.equal(checkConfig({ ...g, programs: [] }), 'grant programs');
});

test('only OpenShell may call it: a signed token, for this audience, from the sandbox the request came from', async () => {
  const { checkToken } = await import('../plugin/lib/middleware.mjs');
  const { generateKeyPairSync, sign } = await import('node:crypto');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Date.now(), t = Math.floor(now / 1000);
  const tok = (claims = {}, head = {}, key = privateKey) => {
    const h = b64({ typ: 'openshell-ext+jwt', alg: 'EdDSA', ...head });
    const c = b64({ iss: 'openshell-gateway:openshell', aud: 'urn:openshell:extension:middleware:latch', sub: 'x', iat: t, exp: t + 900, jti: 'j', caller_kind: 'supervisor', sandbox_id: 'sb-1', ...claims });
    return `Bearer ${h}.${c}.${sign(null, Buffer.from(`${h}.${c}`), key).toString('base64url')}`;
  };
  const opts = { publicKey: publicKey.export({ type: 'spki', format: 'pem' }), issuer: 'openshell-gateway:openshell', audience: 'urn:openshell:extension:middleware:latch', now };
  const want = { kind: 'supervisor', sandboxId: 'sb-1' };
  assert.equal(checkToken(tok(), opts, want).sandbox_id, 'sb-1');
  const refuse = (h, re, w = want) => assert.throws(() => checkToken(h, opts, w), re);
  refuse(undefined, /no token/);
  refuse(tok({}, {}, other.privateKey), /bad signature/);
  refuse(tok({}, { alg: 'none' }), /not an OpenShell extension token/);
  refuse(tok({ exp: t - 120 }), /expired/);
  refuse(tok({ aud: 'urn:openshell:extension:middleware:other' }), /wrong audience/);
  refuse(tok({ iss: 'openshell-gateway:else' }), /wrong issuer/);
  refuse(tok({ sandbox_id: 'sb-2' }), /another sandbox/);
  refuse(tok({ caller_kind: 'gateway', sandbox_id: undefined }), /not supervisor/);
  refuse(tok({ sandbox_id: undefined }), /names no sandbox/, {});
  assert.equal(checkToken(tok(), opts, {}).caller_kind, 'supervisor', 'Describe: a supervisor may ask too');
  // A token with claims edited after signing.
  const [h, , s] = tok().slice(7).split('.');
  refuse(`Bearer ${h}.${b64({ sandbox_id: 'sb-1', caller_kind: 'supervisor' })}.${s}`, /bad signature/);
  assert.equal(checkToken(tok({ caller_kind: 'gateway', sandbox_id: undefined }), opts, { kind: 'gateway' }).caller_kind, 'gateway');
});

test('a grant can name exact bytes in any format (a CalDAV event), by their SHA-256', async () => {
  const { createHash } = await import('node:crypto');
  const ics = Buffer.from('BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART:20261223T140000\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n');
  const g = { mode: 'grant', id: 'grant-caldav-1', method: 'PUT', path: '/mum/family/dentist.ics', bodySha256: createHash('sha256').update(ics).digest('hex'), expiresAt: Date.now() + 60_000 };
  const t = { method: 'PUT', path: '/mum/family/dentist.ics' };
  const used = new Set();
  assert.equal(decide(g, t, Buffer.from(ics.toString().replace('20261223T14', '20990101T09')), used).code, 'latch_grant_body');
  assert.equal(decide(g, t, Buffer.from(ics.toString().replace(/\r\n/g, '\n')), used).code, 'latch_grant_body', 'one byte different is a different change');
  assert.equal(decide(g, t, ics, used).allow, true);
  assert.equal(decide(g, t, ics, used).code, 'latch_grant_used');
  assert.equal(checkConfig({ ...g, body: {} }), 'grant body or bodySha256, not both');
  assert.equal(checkConfig({ ...g, bodySha256: 'abc' }), 'grant bodySha256');
});
