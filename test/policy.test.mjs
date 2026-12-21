// The rule Latch is built on, checked on the policy files themselves:
// no policy may allow both strangers' mail and any change or any outside address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../policy/', import.meta.url);
const rulesOf = (text) => [...text.matchAll(/^\s*-\s*host:\s*(\S+)|allow:\s*\{\s*method:\s*(\w+),\s*path:\s*"?([^"}\s]+)"?/gm)]
  .reduce((acc, m) => { if (m[1]) acc.host = m[1]; else acc.list.push({ host: acc.host, method: m[2], path: m[3] }); return acc; }, { host: null, list: [] }).list;

// Parsed as YAML (block or flow style), so the check can't pass on a file it failed to read.
import { endpointsOf } from '../plugin/lib/trust.mjs';
const parsed = (text) => endpointsOf(text).flatMap((e) => (e.rules ?? [{ method: 'ANY', path: '/**' }]).map((r) => ({ host: e.host, ...r })));
for (const file of readdirSync(dir).filter((f) => f.endsWith('.yaml') && f !== 'smoke.yaml' && !f.endsWith('-profile.yaml'))) {
  test(`${file}: strangers' mail never comes with a change or an outside address`, () => {
    const rules = parsed(readFileSync(new URL(file, dir), 'utf8'));
    assert.ok(file === 'stop.yaml' || rules.length, `${file}: no rules were read from it`);
    if (!rules.some((r) => r.path === '/inbox/others')) return;
    const risky = rules.filter((r) => r.method !== 'GET' || r.host !== 'host.openshell.internal');
    assert.deepEqual(risky, [], `${file} lets the assistant act after reading strangers' mail`);
  });
}
test('the invariant check catches a block-style rule', () => {
  const bad = 'network_policies:\n  x:\n    endpoints:\n      - host: host.openshell.internal\n        rules:\n          - allow:\n              method: GET\n              path: /inbox/others\n          - allow:\n              method: POST\n              path: /messages/robin\n';
  assert.equal(parsed(bad).filter((r) => r.method !== 'GET').length, 1);
});

test('the password provider only reads the calendar, since its rules apply under every policy', () => {
  const rules = rulesOf(readFileSync(new URL('family-profile.yaml', dir), 'utf8'));
  assert.deepEqual(rules.map((r) => `${r.method} ${r.path}`), ['GET /calendar']);
});

test('the task policy cannot read strangers\' mail', () => {
  const rules = rulesOf(readFileSync(new URL('family.yaml', dir), 'utf8'));
  assert.ok(!rules.some((r) => r.path.startsWith('/inbox/others')));
  assert.ok(rules.some((r) => r.method === 'PATCH'));
});

// OpenShell's own linter, on every policy file and on both kinds of one-off rule Latch writes.
// Skipped where OpenShell 0.1.12 isn't installed next to the repo.
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { oneOffPolicy } from '../plugin/lib/grant.mjs';
const openshell = new URL('../.tools/openshell-0.1.12/openshell', import.meta.url).pathname;
test('OpenShell\'s linter accepts every policy and both one-off rules', { skip: !existsSync(openshell) && 'OpenShell is not installed here' }, () => {
  const lint = (file) => execFileSync(openshell, ['policy', 'lint', file], { encoding: 'utf8', env: { ...process.env, OPENSHELL_COLOR: 'never' } });
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.yaml') && !f.endsWith('-profile.yaml'))) assert.match(lint(new URL(f, dir).pathname), /valid/, f);
  const tmp = mkdtempSync(join(tmpdir(), 'latch-lint-'));
  for (const q of [{ method: 'DELETE', path: '/calendar/events/dentist', host: 'host.openshell.internal', port: 8710 }, { method: 'PATCH', path: '/calendar/events/dentist', host: 'host.openshell.internal', port: 8710, kind: 'move', to: '2026-12-23T14:00' }]) {
    const f = join(tmp, `${q.method}.yaml`); writeFileSync(f, oneOffPolicy(q));
    assert.match(lint(f), /valid/, q.method);
  }
});
