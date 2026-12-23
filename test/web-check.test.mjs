// The policy check page (docs/check.html): it reads the formats people have, says what a policy
// leaves open, and writes the same policies as `latch init`.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { registerHooks } from 'node:module';
registerHooks({ resolve: (s, c, next) => next(s === 'yaml' ? new URL('../plugin/node_modules/yaml/dist/index.js', import.meta.url).href : s, c) });
const { policyIn, assess, fix } = await import('../web/check.mjs');
const { EXAMPLES } = await import('../web/examples.mjs');
const { digest } = await import('../web/build.mjs');
const root = new URL('..', import.meta.url).pathname, family = readFileSync(`${root}test/fixtures/before-latch.yaml`, 'utf8');

test('it reads a policy file, OpenShell\'s own output, a NemoClaw preset and a whole NemoClaw config', () => {
  const want = Object.keys(YAML.parse(family).network_policies);
  assert.deepEqual(Object.keys(policyIn(family).network_policies), want);
  assert.deepEqual(Object.keys(policyIn(`Version:      810\nStatus:       Effective\n---\n${family}`).network_policies), want);
  assert.deepEqual(Object.keys(policyIn(JSON.stringify({ version: 810, policy: YAML.parse(family) })).network_policies), want);
  assert.deepEqual(Object.keys(policyIn(EXAMPLES[0].policy).network_policies), ['github']);
  assert.ok(Object.keys(policyIn(readFileSync(`${root}examples/nemoclaw-guard.yaml`, 'utf8')).network_policies).length);
  for (const [text, says] of [['', /no policy here/], ['a: [', /valid YAML/], ['name: x', /No `network_policies`/]]) assert.throws(() => policyIn(text), says);
});

test('it names every change a stranger\'s text could ask for, and none when nothing is marked', () => {
  const doc = policyIn(family);
  assert.deepEqual(assess(doc, {}).changes, []);
  assert.deepEqual(assess(doc, { 2: '' }).changes.map((c) => c.method + c.path), ['PATCH/calendar/events/*', 'POST/messages/robin', 'POST/messages/sam']);
  assert.deepEqual(assess(policyIn(EXAMPLES[0].policy), { 2: '/repos/**' }).open, ['github.com', 'api.github.com']);
});

test('the guard it writes watches exactly what was marked, and part of an address if asked', () => {
  const g = (text, marked) => YAML.parse(fix(policyIn(text), marked, 'guard').files[0][1]).network_middlewares['latch-guard'].config;
  assert.deepEqual(g(family, { 2: '' }), { mode: 'guard', untrusted: [{ host: 'host.openshell.internal', port: 8710, path: '/inbox/others' }], pause: true });
  for (const path of ['/repos/**', 'repos/**']) assert.deepEqual(g(EXAMPLES[0].policy, { 2: path }).untrusted, [{ host: 'api.github.com', port: 443, path: '/repos/**' }]);
  const notes = (marked) => fix(policyIn(EXAMPLES[0].policy), marked, 'guard').notes.join(' ');
  assert.match(notes({ 2: '/repos/**' }), /addresses on api\.github\.com and github\.com that you didn't mark/); assert.match(notes({ 2: '' }), /addresses on github\.com that you/); assert.doesNotMatch(notes(EXAMPLES[0].marked), /didn't mark/, 'the example marks both');
  assert.throws(() => fix(policyIn(EXAMPLES[0].policy), { 2: '/a[b' }, 'guard'), /use \*/);
  const kept = YAML.parse(fix(policyIn(EXAMPLES[0].policy), { 2: '' }, 'guard', { always: 'github.com' }).files[0][1]);
  assert.deepEqual(kept.network_middlewares['latch-guard'].endpoints.include, ['api.github.com'], 'the agent\'s own model is never asked about');
});

test('a policy that already has the guard is recognised, and one that fails open or misses a host is not', () => {
  const doc = policyIn(EXAMPLES[0].policy), g = YAML.parse(fix(doc, { 2: '/repos/**' }, 'guard').files[0][1]);
  const a = assess(g, { 2: '' }); assert.deepEqual(a.changes, []); assert.deepEqual(a.guard.untrusted, ['api.github.com:443/repos/**']); assert.deepEqual(a.other.map((f) => f.checkId), ['latch.guard_in_part']);
  const loose = structuredClone(g); loose.network_middlewares['latch-guard'].on_error = 'fail_open'; assert.equal(assess(loose, { 2: '' }).guard, null);
  const part = structuredClone(g); part.network_middlewares['latch-guard'].endpoints.include = ['api.github.com']; assert.deepEqual(assess(part, { 2: '' }).open, ['github.com']);
});

test('of the three policies, none allows both a marked read and a change', () => {
  for (const x of EXAMPLES) {
    const marked = Object.fromEntries(Object.keys(x.marked).map((n) => [n, ''])), doc = policyIn(x.policy), bad = assess(doc, marked).bad.map((r) => r.where + r.path);
    for (const [name, text] of fix(doc, marked, 'three').files) {
      const a = assess(YAML.parse(text), {}), reads = a.rules.filter((r) => r.read || r.whole).map((r) => r.where + r.path), changes = a.rules.filter((r) => !r.read);
      assert.ok(!(reads.some((r) => bad.includes(r)) && changes.length), `${x.name}: ${name}`);
    }
  }
  assert.throws(() => fix(policyIn(EXAMPLES[0].policy), { 2: '/repos/**' }, 'three'), /whole rules/);
});

test('the published page is built from this code, and may not send anything', () => {
  assert.match(readFileSync(`${root}docs/check.js`, 'utf8').slice(0, 200), new RegExp(`sources ${digest(root)}`), 'run node web/build.mjs');
  assert.match(readFileSync(`${root}docs/check.html`, 'utf8'), /default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; connect-src 'none'; form-action 'none'/);
});
