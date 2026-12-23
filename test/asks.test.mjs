// GitHub answers questions to POSTs: a GraphQL query (what `gh issue view` sends) and the fetch half
// of git. The guard has to count them as reads, and nothing else as one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askKind, isQuery, onlyAsks, pushes } from '../plugin/lib/asks.mjs';
import { OFF_CODE, PAUSE_CODE } from '../plugin/lib/guard.mjs';
import { bodyMatters, checkConfig, decide } from '../plugin/lib/middleware.mjs';
import { guardPolicy } from '../plugin/lib/init-policies.mjs';
import { isTrusted } from '../plugin/lib/match.mjs';

const t = (method, host, path, x = {}) => ({ method, host, port: 443, path, query: '', scheme: 'https', ...x }), gql = (query, x = {}) => Buffer.from(JSON.stringify({ query, ...x }));
const api = (x) => t('POST', 'api.github.com', '/graphql', x), fetchIt = t('POST', 'github.com', '/a/b.git/git-upload-pack'), refs = (service, x = {}) => t('GET', 'github.com', '/a/b.git/info/refs', { query: `service=${service}`, ...x }), push = t('POST', 'github.com', '/a/b.git/git-receive-pack');
const both = { mode: 'guard', untrusted: [{ host: 'github.com', port: 443 }, { host: 'api.github.com', port: 443 }] }, OFF = { at: 'x', host: 'api.github.com', path: '/graphql' };
const say = (target, body = null, off = null, config = both, more = {}) => decide(config, target, body, new Set(), 0, { off, ...more });

test('a GraphQL body is a query only if nothing in it could change anything', () => {
  for (const q of ['query A { a }', '{ a }', '\n,{ a }', '# mutation\n{ a }', '{ a(x: "mutation") }', '{ a(x: "\\"} mutation") }', '{ a(x: """mutation \\""" x""") }', 'fragment F on X { a } query { ...F }', '{ mutationType }']) assert.equal(isQuery(gql(q)), true, q);
  for (const q of ['mutation { a }', 'MUTATION { a }', 'query A { a } mutation B { b }', '{ a } MUTATION B { b }', '{ a } #"\nmutation B { b }', '"""x""" mutation { a }', 'subscription { a }', '{ a(x: "', 'extend type X { a }', '', '   ']) assert.equal(isQuery(gql(q)), false, q);
  assert.equal(isQuery(gql('query A { a } mutation B { b }', { operationName: 'A' })), false, 'whichever one is named');
  for (const b of ['', 'null', '[]', '[{"query":"{a}"}]', '{"query":1}', '{"query":"{a}"', 'query={a}', '{"query":"{a}","query":"mutation{b}"}', '{"query":"{a}","qu\\u0065ry":"mutation{b}"}', '{"query":"{a}","Query":"mutation{b}"}']) assert.equal(isQuery(Buffer.from(b)), false, b);
  assert.equal(isQuery(Buffer.from([0x7b, 0xff, 0x7d])), false); assert.equal(isQuery(null), false); assert.equal(isQuery(gql('{ a }', { variables: { query: 'x', in: { query: 'y' } } })), true, 'a variable may have the same name');
});

test('only GitHub\'s own addresses are known to answer questions to a POST', () => {
  assert.deepEqual([askKind(api()), askKind(fetchIt), askKind(t('POST', 'GitHub.com.', '/a/b/git-upload-pack'))], ['graphql', 'git', 'git']);
  for (const x of [t('POST', 'evil.example', '/graphql'), t('POST', 'evil.example', '/a/b/git-upload-pack'), t('POST', 'github.com', '/graphql'), t('POST', 'github.com', '/a/b/x/git-upload-pack'), t('POST', 'github.com', '/a/b/git-upload-pack/..'), t('PUT', 'api.github.com', '/graphql'), api({ override: true }), api({ scheme: 'wss' }), api({ query: 'x=1' }), push]) assert.equal(askKind(x), null, `${x.method} ${x.host}${x.path}`);
  assert.equal(onlyAsks(api(), gql('mutation { a }')), false); assert.equal(onlyAsks(fetchIt, null), true);
  assert.deepEqual([refs('git-receive-pack'), push].map(pushes), [true, true]);
  for (const x of [refs('git-upload-pack'), refs('git-receive-pack', { override: true }), refs('git-receive-pack', { host: 'evil.example' }), t('GET', 'github.com', '/a/b/info/refs', { query: 'service=git-receive-pack&x=1' }), t('GET', 'github.com', '/a/b/issues', { query: 'service=git-receive-pack' })]) assert.equal(pushes(x), false, x.path + x.query);
});

test('every way to read a stranger\'s issue turns changes off, and pushing first does not', () => {
  for (const [x, body] of [[t('GET', 'api.github.com', '/repos/a/b/issues')], [t('GET', 'api.github.com', '/search/issues', { query: 'q=x' })], [api(), gql('{ a }')], [t('GET', 'github.com', '/a/b/issues/1')], [refs('git-upload-pack')], [fetchIt], [t('GET', 'api.github.com', '/gists/1')], [api(), gql('mutation { a }')], [t('PATCH', 'api.github.com', '/repos/a/b/issues/1')]]) assert.deepEqual([say(x, body).allow, say(x, body).mark], [true, true], `${x.method} ${x.host}${x.path}`);
  for (const x of [refs('git-receive-pack'), push]) assert.deepEqual([say(x).allow, Boolean(say(x).mark)], [true, false], x.path);
  assert.equal(say(api(), gql('{ a }'), null, { ...both, pause: true }).code, PAUSE_CODE); assert.equal(say(push, null, null, { ...both, pause: true }).allow, true);
});

test('after that, asking still works and changing doesn\'t', () => {
  for (const [x, body] of [[api(), gql('{ a }')], [fetchIt], [refs('git-upload-pack')], [t('GET', 'api.github.com', '/search/issues', { query: 'q=x' })], [refs('git-receive-pack')]]) assert.equal(say(x, body, OFF).allow, true, `${x.method} ${x.host}${x.path}`);
  for (const [x, body] of [[api(), gql('mutation { a }')], [api()], [push], [t('POST', 'api.github.com', '/repos/a/b/issues/1/comments')], [t('POST', 'other.example', '/graphql'), gql('{ a }')]]) assert.equal(say(x, body, OFF).code, OFF_CODE, `${x.method} ${x.host}${x.path}`);
  const trusted = { mode: 'guard', untrusted: [{ host: 'mail.example' }] }; assert.equal(say(api(), gql('{ a }'), OFF, trusted).allow, true, 'GitHub itself may be the trusted one'); assert.equal(say(api(), gql('mutation { a }'), OFF, trusted).code, OFF_CODE);
});

test('Latch asks for the body only where it matters', () => {
  assert.deepEqual([bodyMatters(both, api()), bodyMatters(both, fetchIt), bodyMatters(both, push), bodyMatters(both, t('POST', 'pypi.org', '/x'))], [true, false, false, false]);
  assert.equal(bodyMatters({ mode: 'guard', untrusted: [{ host: 'mail.example' }] }, api()), true, 'a mutation after an untrusted read elsewhere');
});

test('your own files on an untrusted host can be trusted, but only those, however the address is written', () => {
  const mine = [{ host: 'api.github.com', port: 443, path: '/repos/me/mine/contents/**' }], c = { ...both, trusted: mine, pause: true }, file = (path, x = {}) => t(x.method ?? 'GET', 'api.github.com', path, x);
  for (const p of ['/repos/me/mine/contents/README.md', '/repos/me/mine/contents', '/repos/me/mine/contents/a/b', '/repos/me/mine/contents/%52EADME.md']) assert.deepEqual([say(file(p), null, null, c).allow, Boolean(say(file(p), null, null, c).mark)], [true, false], p);
  assert.deepEqual([say(file('/repos/me/mine/contents/README.md', { method: 'PUT' }), null, null, c).allow, say(file('/repos/me/mine/contents/README.md', { method: 'PUT' }), null, OFF, c).code], [true, OFF_CODE], 'changing your own file: before, not after');
  for (const x of [file('/repos/me/mine/contents/README.md', { query: 'ref=refs/pull/1/head' }), file('/repos/me/mine/contents/../issues'), file('/repos/me/mine/contents/..%2f..%2f..%2fthem%2ftheirs%2fissues'), file('/repos/me/mine/contents/..;/issues'), file('/repos/me/mine/contents\\..\\issues'), file('/repos/me/mine/contents/%zz'), file('/repos/me/mine/contentsx'), file('/repos/me/mine/issues'), file('/repos/me/mine/contents/a', { override: true }), file('/repos/me/mine/contents/a', { scheme: 'wss' }), t('GET', 'github.com', '/repos/me/mine/contents/a'), { ...file('/repos/me/mine/contents/a'), port: 8443 }]) assert.equal(isTrusted(mine, x), false, x.path + x.query);
  assert.equal(isTrusted(undefined, file('/x')), false); assert.equal(checkConfig(c), null);
  for (const trusted of ['x', [{ host: 'h' }], [{ host: 'h', path: 'x' }], [{ host: '*.h', path: '/x' }], [{ host: 'h', path: '/a?b' }], [null]]) assert.match(String(checkConfig({ ...both, trusted })), /trusted entry/);
});
test('init --guard --trusted takes a path on a marked host, and nothing else', () => {
  const d = { version: 1, network_policies: { g: { endpoints: [{ host: 'api.github.com', port: 443, access: 'full' }, { host: 'pypi.org', port: 443, access: 'full' }], binaries: [{ path: '/usr/bin/curl' }] } } }, made = (...trusted) => guardPolicy(d, [1], { trusted }).policy.network_middlewares['latch-guard'].config;
  assert.deepEqual(made('api.github.com/repos/me/mine/contents/').trusted, [{ host: 'api.github.com', path: '/repos/me/mine/contents/**' }]); assert.equal(checkConfig(made('api.github.com/repos/me/mine/contents/')), null); assert.equal(made().trusted, undefined);
  for (const [w, why] of [['api.github.com', /host and a path/], ['1', /host and a path/], ['api.github.com/', /host and a path/], ['pypi.org/simple/', /trusted already/], ['nope.example/x', /doesn't name/]]) assert.throws(() => made(w), why, w);
});
