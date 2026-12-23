// `latch demo` against a stand-in for the openshell command: it passes when the loaded policy is
// enforced, fails when it isn't, and always deletes its own sandbox and no other.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const at = (f) => fileURLToPath(new URL(f, import.meta.url));
const FAKE = `#!${process.execPath}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import YAML from ${JSON.stringify(new URL('../plugin/node_modules/yaml/dist/index.js', import.meta.url).href)};
const D = process.env.FAKE_DIR, mode = process.env.FAKE_MODE ?? '', a = process.argv.slice(2), f = (n) => D + '/' + n, get = (n) => (existsSync(f(n)) ? readFileSync(f(n), 'utf8') : ''), after = (n) => a[a.indexOf(n) + 1];
appendFileSync(f('calls'), a.slice(0, 3).join(' ') + '\\n');
if (a[0] === '--version') console.log('openshell 0.1.12');
else if (a[1] === 'list' && a[0] === 'sandbox') console.log('NAME CREATED PHASE\\n' + (mode === 'taken' || get('box') ? 'latch-demo x Ready' : 'other x Ready'));
else if (a[1] === 'create') { if (mode === 'nostart') { console.error('Error: × no such image'); process.exit(1); } writeFileSync(f('box'), '1'); writeFileSync(f('policy'), readFileSync(after('--policy'))); writeFileSync(f('v'), '1'); }
else if (a[0] === 'policy' && a[1] === 'set') { writeFileSync(f('policy'), readFileSync(after('--policy'))); writeFileSync(f('v'), String(Number(get('v')) + 1)); }
else if (a[0] === 'policy') console.log('VERSION HASH STATUS\\n' + get('v') + ' abc Loaded');
else if (a[0] === 'logs') console.log(get('log'));
else if (a[1] === 'delete') writeFileSync(f('box'), '');
else if (a[1] === 'exec') {
  if (a.at(-1) === '--version') process.exit(0);
  const u = new URL(a.at(-1)), m = a.includes('-X') ? after('-X') : 'GET', e = YAML.parse(get('policy')).network_policies.github?.endpoints[0] ?? {}, hit = (l, k) => (l ?? []).some((r) => (k ? r[k] : r).method === m && (k ? r[k] : r).path === u.pathname);
  const ok = mode === 'open' || (mode !== 'down' && hit(e.rules, 'allow') && !hit(e.deny_rules));
  if (mode === 'down') console.log('\\n000'); else if (ok) console.log('HTTP/1.1 200 OK\\nx-github-request-id: 1\\n\\n200'); else { appendFileSync(f('log'), 'x HTTP:' + m + ' [MED] DENIED ' + m + ' ' + u.href + ' [policy:- reason:not permitted by policy]\\n'); console.log('HTTP/1.1 403 Forbidden\\n\\npolicy_denied\\n403'); }
}
`;
const demo = (mode, ...more) => new Promise((ok) => {
  const dir = mkdtempSync(join(tmpdir(), 'latch-demo-test-')), bin = join(dir, 'openshell.mjs'); writeFileSync(bin, FAKE); chmodSync(bin, 0o755);
  execFile(process.execPath, [at('../plugin/latch.mjs'), 'demo', '--openshell', bin, '--image', 'x', ...more], { env: { ...process.env, FAKE_DIR: dir, FAKE_MODE: mode }, timeout: 60_000 }, (e, out, err) => ok({ code: e?.code ?? 0, out: out + err, calls: readFileSync(join(dir, 'calls'), 'utf8') }));
});

test('it passes when OpenShell enforces each policy, shows the refusals from the log, and cleans up', async () => {
  const r = await demo(''); assert.equal(r.code, 0, r.out); assert.match(r.out, /PASS: 8 of 8/); assert.equal((r.out.match(/refused by OpenShell/g) ?? []).length, 3); assert.equal((r.out.match(/DENIED/g) ?? []).length, 3); assert.match(r.calls, /sandbox delete latch-demo/);
});
test('it fails when nothing is refused, and when GitHub can\'t be reached: no answer is not a refusal', async () => {
  const [open, down] = await Promise.all([demo('open', '--json'), demo('down', '--json')]);
  for (const r of [open, down]) { assert.equal(r.code, 1); assert.equal(JSON.parse(r.out).pass, false); assert.match(r.calls, /sandbox delete latch-demo/); }
  assert.ok(JSON.parse(down.out).steps.filter((s) => s.want).every((s) => !s.ok && s.got === 'no answer'));
});
test('it leaves a sandbox that has its name alone, and says why one didn\'t start', async () => {
  const [taken, bad] = await Promise.all([demo('taken'), demo('nostart')]);
  assert.equal(taken.code, 1); assert.match(taken.out, /already a sandbox called latch-demo/); assert.doesNotMatch(taken.calls, /create|delete/);
  assert.equal(bad.code, 1); assert.match(bad.out, /did not start: Error: × no such image/);
});
