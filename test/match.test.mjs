// The guard's address matching. Another spelling of an untrusted address has to count as untrusted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { hostsOverlap, isUntrusted } from '../plugin/lib/match.mjs';
import { guardState } from '../plugin/lib/guard.mjs';
import { guardPolicy, pickForGuard, rulesOf } from '../plugin/lib/init-policies.mjs';
import { findings } from '../plugin/lib/check.mjs';

const hit = (list, host, path, port = 443) => isUntrusted([list], { host, path, port });

test('paths: any spelling that could reach the untrusted part counts', () => {
  const q = { host: 's.example', path: '/questions/**' };
  for (const p of ['/questions', '/questions/1', '/QUESTIONS/1', '//questions/1', '/x/../questions/1', '/questions/1/title%0A', '/questions/1/title%0D', '/questions/1/title%E2%80%A8', '/questions/1/title%E2%80%A9', '/%71uestions/1/%FF', '/%2571uestions/1', '/a%2F..%2Fquestions/1', '/questions;v=1/x', '/questions%2F1', '\\questions\\1', '/questions/x%2f..%2f..%2fy', '/questions//../secret', '/questions/%zz', '/%zz', `/${'a'.repeat(5000)}`]) assert.ok(hit(q, 's.example', p), JSON.stringify(p.slice(0, 60)));
  for (const p of ['/', '/tags', '/questionsx/1', '/my/questions/1', '/tags/caf%C3%A9', '/search/a%20b']) assert.ok(!hit(q, 's.example', p), p);
  const lab = { host: 'gitlab.com', path: '/api/v4/projects/*/issues/**' };
  for (const p of ['/api/v4/projects/42/issues', '/api/v4/projects/acme%2Fwidget/issues/7', '/api/v4/projects/acme%2fwidget/%69ssues', '/api/v4/projects/acme%252Fwidget/issues']) assert.ok(hit(lab, 'gitlab.com', p), p);
  assert.ok(!hit(lab, 'gitlab.com', '/api/v4/projects/42/merge_requests')); assert.ok(!hit(lab, 'gitlab.com', '/api/v4/projects/acme/widget/issues'), 'two parts are not one');
  assert.ok(hit({ host: 'registry.npmjs.org', path: '/*' }, 'registry.npmjs.org', '/@types%2Fnode'));
  assert.ok(hit({ host: 'gitlab.com', path: '/projects/acme%2Fwidget/**' }, 'gitlab.com', '/projects/acme%2Fwidget/issues'), 'a pattern may be written encoded');
  for (const p of ['/questions/../ok', '/questions/1\\..\\..\\ok', '/questions#/x', '/questions.json', '/questions%23/x', '/x/..%2fquestions/1']) assert.ok(hit(q, 's.example', p), p);
  assert.ok(hit({ host: 'r.example', path: '/r/*/new/**' }, 'r.example', '/r/test/new.json')); assert.ok(!hit(q, 's.example', '/questions-new.json'));
  assert.ok(hit({ host: 'h' }, 'h', '/%zz')); assert.ok(!hit(q, 'other.example', '/questions/1'));
});

test('hosts: dots, brackets, case and the way an IPv6 address is written make no difference', () => {
  for (const [p, h] of [['mail.example', 'mail.example.'], ['mail.example', 'MAIL.example'], ['2001:db8::1', '2001:db8:0:0:0:0:0:1'], ['2001:db8::1', '[2001:DB8::1]'], ['203.0.113.7', '::ffff:203.0.113.7'], ['203.0.113.7', '0xcb007107'], ['::ffff:203.0.113.7', '203.0.113.7'], ['*.example.com', 'a.example.com'], ['**.example.com', 'a.b.example.com']]) assert.ok(hit({ host: p }, h, '/'), `${p} ${h}`);
  assert.ok(!hit({ host: '*.example.com' }, 'a.b.example.com', '/')); assert.ok(!hit({ host: 'mail.example' }, 'mailxexample', '/')); assert.ok(!hit({ host: 'h.example', port: 443 }, 'h.example', '/', 80));
  for (const [a, b, want] of [['*.corp.example', 'feeds.corp.example', true], ['*.corp.example', 'a.b.corp.example', false], ['**.corp.example', 'a.b.corp.example', true], ['a.*.example', '*.b.example', true], ['a.example', 'b.example', false], ['*.x', '*.y', false]]) assert.equal(hostsOverlap(a, b), want, `${a} ${b}`);
});

test('a hard pattern and a long path stay quick', () => {
  const t = performance.now(); for (let i = 0; i < 20; i++) isUntrusted([{ host: 'h', path: '/**/issues/**/comments/**/x' }], { host: 'h', path: '/issues/comments'.repeat(250) }); assert.ok(performance.now() - t < 2000);
});

const rest = (host, o = { port: 443 }) => ({ host, ...o, protocol: 'rest', access: 'full' });
const make = (eps, words, o = {}) => { const d = { version: 1, network_policies: { a: { endpoints: eps, binaries: [{ path: '/usr/bin/curl' }] } } }, p = pickForGuard(rulesOf(d), words); return guardPolicy(d, p.untrusted, { parts: p.parts, ...o }).policy; };
test('a folder with a slash at the end means everything in it, and hosts that overlap share one entry', () => {
  const d = { version: 1, network_policies: { a: { endpoints: [rest('mail.example')], binaries: [{ path: '/usr/bin/curl' }] } } }, list = (w) => pickForGuard(rulesOf(d), [w]).parts;
  assert.deepEqual(list('mail.example/others/'), [{ host: 'mail.example', path: '/others/**' }]); assert.deepEqual(list('mail.example/'), [{ host: 'mail.example' }]);
  const p = make([rest('*.example.com'), ...Array.from({ length: 40 }, (_, i) => rest(`h${i}.example`)), rest('mail.example.com')], ['mail.example.com']), groups = Object.values(p.network_middlewares).map((m) => m.endpoints.include);
  assert.equal(groups.flat().length, 42); assert.ok(groups.every((g) => g.length <= 32)); assert.equal(groups.filter((g) => g.includes('*.example.com') !== g.includes('mail.example.com')).length, 0);
});

test('check says so when the guard can\'t see what it should watch', () => {
  const q = make([rest('feeds.example'), rest('api.example')], ['feeds.example']), of = (d) => findings({ box: 'x', policy: d }).map((f) => f.checkId), g = q.network_middlewares['latch-guard'], but = (m) => ({ ...q, network_middlewares: { g: { ...g, ...m } } });
  assert.ok(of(q).includes('latch.guard_on'));
  for (const [what, d] of [['not in the list', but({ endpoints: { include: ['api.example'] } })], ['a host the policy never names', but({ config: { ...g.config, untrusted: [{ host: 'feed.example' }] } })]]) { assert.ok(of(d).includes('latch.guard_blind'), what); assert.ok(!of(d).includes('latch.guard_on'), what); }
  const ws = { ...q, network_policies: { ...q.network_policies, chat: { endpoints: [{ host: 'api.example', port: 443, protocol: 'websocket', enforcement: 'enforce', access: 'full' }] } } }; assert.ok(of(ws).includes('latch.guard_leaves_open')); assert.ok(!of(ws).includes('latch.guard_on'));
  assert.ok(of(but({ endpoints: { include: ['*.example'] } })).includes('latch.guard_on'), 'a list written by hand may use a pattern');
});

test('--always can\'t hide another address from the guard, and check counts what it leaves open', () => {
  assert.throws(() => make([rest('*.corp.example'), rest('feeds.corp.example')], ['feeds.corp.example'], { always: ['*.corp.example'] }), /both untrusted and always/);
  assert.throws(() => make([rest('*.corp.example'), rest('git.corp.example'), rest('feeds.example')], ['feeds.example'], { always: ['*.corp.example'] }), /also covers git\.corp\.example/);
  const p = make([rest('2001:db8::1', { ports: [443] }), rest('api.example')], ['1']); assert.ok(isUntrusted(p.network_middlewares['latch-guard'].config.untrusted, { host: '2001:db8::1', port: 443, path: '/' }));
  const ids = (d) => findings({ box: 'x', policy: d }).map((f) => f.checkId), q = make([rest('feeds.example')], ['feeds.example']); assert.ok(ids(q).includes('latch.guard_on'));
  assert.ok(ids({ ...q, network_policies: { ...q.network_policies, _provider_github: { endpoints: [{ host: 'api.github.com', port: 443, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'POST', path: '/**' } }] }] } } }).includes('latch.guard_leaves_open'), 'a credential provider\'s host');
  const m = q.network_middlewares['latch-guard'], x = { ...q, network_middlewares: { g: { ...m, endpoints: { ...m.endpoints, exclude: ['*.example'] } } } }; assert.ok(ids(x).includes('latch.guard_leaves_open'), 'an exclusion wins over the list');
});

const T = { method: 'GET', host: 'mail.example', path: '/x' }, fresh = () => join(mkdtempSync(join(tmpdir(), 'latch-state-')), 'guard.json');
test('state that is there but can\'t be read, or isn\'t Latch\'s, is never a clean start', () => {
  const f = fresh(), s = guardState(f); assert.equal(s.get('a'), null); s.mark('a', T, 1);
  if (process.getuid?.() !== 0) { const dir = join(f, '..'); chmodSync(dir, 0); try { assert.throws(() => s.get('a'), /EACCES/); assert.throws(() => s.mark('b', T, 1)); } finally { chmodSync(dir, 0o700); } }
  for (const x of ['[]', 'null', '5', '""', '', '{"a":true}', '{"a":[]}']) { writeFileSync(f, x); assert.throws(() => s.get('a'), undefined, x); assert.throws(() => s.mark('a', T, 1), undefined, x); assert.equal(readFileSync(f, 'utf8'), x, 'and it is left alone'); }
  writeFileSync(f, '{}'); assert.equal(s.get('constructor'), null);
  { const g = fresh(), a = guardState(g); a.mark('a', T, 1); rmSync(g); assert.throws(() => a.get('a'), /is gone/, 'deleted while the service runs'); assert.throws(() => a.mark('b', T, 1), /is gone/); assert.equal(guardState(g).get('a'), null, 'a fresh start'); }
});

test('a reset clears the one mark a person saw, and can\'t undo another made at the same moment', async () => {
  const f = fresh(), s = guardState(f), cli = guardState(f); assert.equal(cli.clear('a'), null, 'nothing to clear');
  s.pause('a', 1000); s.mark('a', T, 1); s.refuse('a', T); assert.equal(cli.clear('a').refused, 1); assert.equal(s.get('a'), null); assert.equal(s.paused('a', 1001), false, 'and the next untrusted read is paused again');
  s.mark('a', { ...T, path: '/y' }, 1); assert.equal(s.get('a').path, '/y', 'read again after the reset: off again, even in the same millisecond'); assert.equal(guardState(f).get('a').path, '/y', 'and after a restart');
  // `latch reset` in its own process, over and over, while the service marks other sandboxes.
  const mod = fileURLToPath(new URL('../plugin/lib/guard.mjs', import.meta.url)); s.mark('other', T, 1);
  const other = new Promise((ok, bad) => execFile(process.execPath, ['--input-type=module', '-e', `import { existsSync } from 'node:fs'; import { guardState } from ${JSON.stringify(mod)}; const s = guardState(${JSON.stringify(f)}); let n = 0; while (!existsSync(${JSON.stringify(`${f}.done`)})) if (s.clear('other')) n++; console.log(n);`], (e, out) => (e ? bad(e) : ok(Number(out)))));
  for (let i = 0; i < 300 && s.get('other'); i++) await new Promise((r) => setTimeout(r, 20));   // the other one is running
  for (let i = 0; i < 60; i++) { s.mark(`sb-${i}`, T, 1); s.mark('other', T, 1); await new Promise((r) => setTimeout(r, 1)); }
  writeFileSync(`${f}.done`, ''); assert.ok(await other > 1, 'it did reset meanwhile');
  for (let i = 0; i < 60; i++) assert.ok(s.get(`sb-${i}`), 'every mark is still there');
});
