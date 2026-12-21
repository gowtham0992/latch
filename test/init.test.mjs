// latch init: the three policies it writes from a sandbox's own policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import YAML from '../plugin/node_modules/yaml/dist/index.js';
import { rulesOf, splitPolicy, yamlOf } from '../plugin/lib/init-policies.mjs';
import { allowLines } from '../plugin/lib/policy-check.mjs';
import { endpointsOf, classify } from '../plugin/lib/trust.mjs';

const fixture = new URL('./fixtures/before-latch.yaml', import.meta.url);
const before = YAML.parse(readFileSync(fixture, 'utf8'));
const policy = (f) => YAML.parse(readFileSync(new URL(`../policy/${f}`, import.meta.url), 'utf8'));
const lines = (doc) => [...allowLines(doc)].map((l) => l.replace(/^\S+ /, '').replace(/ \S+\/\S+ \[[^\]]*\]/, '')).sort();

test('it lists every rule and says which are reads', () => {
  const r = rulesOf(before);
  assert.deepEqual(r.map((x) => `${x.n} ${x.text} ${x.read}`), [
    '1 GET host.openshell.internal:8710/inbox/family true',
    '2 GET host.openshell.internal:8710/inbox/others true',
    '3 GET host.openshell.internal:8710/calendar true',
    '4 PATCH host.openshell.internal:8710/calendar/events/* false',
    '5 POST host.openshell.internal:8710/messages/robin false',
    '6 POST host.openshell.internal:8710/messages/sam false',
    '7 GET host.openshell.internal:8712/notices true',
  ]);
});

test('marking other people\'s mail and the school page untrusted gives back our hand-written policies', () => {
  const s = splitPolicy(before, [2, 7]);
  assert.deepEqual(lines(s.task), lines(policy('family.yaml')), 'the task policy');
  assert.deepEqual(lines(s.read), lines(policy('read-only.yaml')), 'the read-only policy');
  assert.deepEqual(s.stop.network_policies, {});
  assert.deepEqual(s.stop.filesystem_policy, before.filesystem_policy, 'filesystem and process rules are kept');
});

test('Latch\'s rule holds by construction, and Latch reads the result the same way', () => {
  const s = splitPolicy(before, [2, 7]);
  const task = endpointsOf(yamlOf('task', s.task)), read = endpointsOf(yamlOf('read', s.read));
  assert.ok(read.every((e) => e.rules.every((r) => r.method === 'GET' || r.method === 'HEAD')), 'read-only changes nothing');
  const trust = { task, read, labels: [] };
  assert.equal(classify('curl -s http://host.openshell.internal:8710/inbox/others', trust).untrusted.length, 1);
  assert.equal(classify('curl -s http://host.openshell.internal:8712/notices', trust).untrusted.length, 1);
  assert.equal(classify('curl -s http://host.openshell.internal:8710/inbox/family', trust).untrusted.length, 0);
});

test('only reads can be untrusted; a wrong number is refused', () => {
  assert.throws(() => splitPolicy(before, [4]), /not a read/);
  assert.throws(() => splitPolicy(before, [99]), /no rule 99/);
  assert.match(splitPolicy(before, []).warnings.join(), /Nothing is marked untrusted/);
});

test('an "every method" rule is read-only as GET and HEAD; an endpoint with no rules is left out of read-only, with a note', () => {
  const doc = { version: 1, network_policies: {
    files: { endpoints: [{ host: 'files.example', port: 443, protocol: 'rest', rules: [{ allow: { method: '*', path: '/shared/**' } }] }] },
    model: { endpoints: [{ host: 'api.example', port: 443 }] },
  } };
  const s = splitPolicy(doc, []);
  assert.deepEqual(lines(s.read), ['files.example:443 GET /shared/**', 'files.example:443 HEAD /shared/**']);
  assert.deepEqual(lines(s.task), ['api.example:443 ANY /**', 'files.example:443 * /shared/**']);
  assert.match(s.warnings.join('\n'), /api\.example:443 allows any request/);
  assert.match(s.warnings.join('\n'), /every method; read-only keeps only GET and HEAD/);
});

test('a broad trusted read on the same address as an untrusted one is pointed out', () => {
  const doc = { version: 1, network_policies: { mail: { endpoints: [{ host: 'mail.example', port: 443, protocol: 'rest', rules: [{ allow: { method: 'GET', path: '/inbox/**' } }, { allow: { method: 'GET', path: '/inbox/others' } }] }] } } };
  assert.match(splitPolicy(doc, [2]).warnings.join(), /GET mail\.example:443\/inbox\/\*\* is trusted, and it is on the same address/);
});

const openshell = new URL('../.tools/openshell-0.1.12/openshell', import.meta.url).pathname;
test('the command: writes three files that OpenShell\'s linter accepts, and refuses to overwrite them', { skip: !existsSync(openshell) && 'OpenShell is not installed here' }, () => {
  const out = join(mkdtempSync(join(tmpdir(), 'latch-init-')), 'p');
  const run = (...a) => execFileSync(process.execPath, [new URL('../plugin/init.mjs', import.meta.url).pathname, '--from', fixture.pathname, '--out', out, '--openshell', openshell, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const said = run('--untrusted', '2,7');
  assert.match(said, /OpenShell's linter accepts all three/);
  assert.match(said, /Untrusted: GET host\.openshell\.internal:8710\/inbox\/others, GET host\.openshell\.internal:8712\/notices/);
  assert.deepEqual(lines(YAML.parse(readFileSync(join(out, 'task.yaml'), 'utf8'))), lines(policy('family.yaml')));
  assert.throws(() => run('--untrusted', '2,7'), /already exists/);
  assert.throws(() => run('--untrusted', '4', '--force'), /not a read/);
});
