// `latch setup`: the certificate, the gateway drop-in, and the mistakes it should catch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, createServer } from 'node:tls';
import { certificate, dropIn, findJwt, savedService, setup } from '../plugin/setup.mjs';

const home = () => { const h = mkdtempSync(join(tmpdir(), 'latch-setup-')), jwt = join(h, '.local/state/openshell/tls/jwt'); mkdirSync(jwt, { recursive: true }); writeFileSync(join(jwt, 'public.pem'), 'k'); mkdirSync(join(h, '.config/openshell'), { recursive: true }); return h; };
const at = (h, more = {}) => setup({ home: h, env: {}, dir: join(h, '.latch/service'), addresses: ['10.0.0.5'], ...more });
const base = (h) => join(h, '.config/openshell/gateway.toml');

for (const openssl of ['openssl', '/usr/bin/openssl'].filter((p) => p === 'openssl' || existsSync(p))) test(`the certificate works for this address and no other, and the signing key is gone (${openssl})`, async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'latch-crt-')), 's'), cert = certificate(dir, '127.0.0.1', { openssl }), ca = new X509Certificate(readFileSync(join(dir, 'ca.crt')));
  assert.ok(ca.ca && cert.verify(ca.publicKey) && !cert.ca); assert.equal(cert.checkIP('127.0.0.1'), '127.0.0.1'); assert.equal(cert.checkIP('10.0.0.5'), undefined);
  assert.deepEqual(readdirSync(dir).sort(), ['ca.crt', 'server.crt', 'server.key']); assert.equal(statSync(join(dir, 'server.key')).mode & 0o77, 0);
  const server = createServer({ key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, 'server.crt')) }, (s) => s.end()); await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const reach = (trusted) => new Promise((r) => { const s = connect({ host: '127.0.0.1', port: server.address().port, ca: trusted }, () => { r(s.authorized); s.destroy(); }); s.on('error', () => r(false)); });
  assert.equal(await reach(readFileSync(join(dir, 'ca.crt'))), true); assert.equal(await reach(undefined), false); server.close();
});

test('without --apply only ~/.latch changes; with it the drop-in lands beside the gateway\'s config', () => {
  const h = home(); writeFileSync(base(h), '[openshell]\nversion = 2\n');
  const s = at(h); assert.equal(s.address, '10.0.0.5:8720'); assert.ok(!existsSync(join(h, '.config/openshell/gateway.d'))); assert.ok(existsSync(s.ours));
  const a = at(h, { apply: true }), text = readFileSync(join(h, '.config/openshell/gateway.d/50-latch.toml'), 'utf8');
  assert.equal(a.applied, true); assert.match(text, /^\[openshell\]\nversion = 2$/m); assert.match(text, /grpc_endpoint = "https:\/\/10\.0\.0\.5:8720"/); assert.ok(text.includes(`tls_ca_cert_path = ${JSON.stringify(join(h, '.latch/service/ca.crt'))}`));
  assert.equal(readFileSync(base(h), 'utf8'), '[openshell]\nversion = 2\n', 'the gateway\'s own file is untouched');
});

test('it won\'t replace a middleware that is already registered', () => {
  for (const other of ['[openshell.supervisor]\nmiddleware = [{ name = "other" }]', 'openshell.supervisor.middleware = [ { name = "other" } ]', '[openshell]\nsupervisor.middleware=[{name="other"}]']) { const h = home(); writeFileSync(base(h), `${other}\n`); assert.throws(() => at(h, { apply: true }), /already registers a middleware/, other); }
  { const h = home(); writeFileSync(base(h), '[openshell]\nversion = 2\n[openshell.supervisor]\nmiddleware = []\n'); assert.equal(at(h, { apply: true }).applied, true); }
  const h = home(); writeFileSync(base(h), '[openshell]\nversion = 2\n[[openshell.supervisor.middleware]]\nname = "other"\n');
  assert.throws(() => at(h, { apply: true }), /already registers a middleware/); assert.ok(!existsSync(join(h, '.config/openshell/gateway.d')));
  const s = at(h); assert.equal(s.byHand, base(h)); assert.match(s.notes.join(' '), /by|Add Latch's entry/);
});

test('it stops when sandboxes couldn\'t reach the address, or OpenShell\'s key is missing', () => {
  const h = home();
  for (const address of ['localhost', '127.0.0.1:8720']) assert.throws(() => at(h, { address }), /localhost/);
  for (const address of ['0.0.0.0', '0.0.0.0:8720', '0']) assert.throws(() => at(h, { address }), /every address/);
  assert.throws(() => at(h, { address: '10.0.0.5"\nx' }), /isn't an IPv4 address or a host name/);
  assert.throws(() => at(h, { addresses: [] }), /no network address/);
  assert.throws(() => at(h, { jwt: join(h, 'nowhere') }), /no public\.pem/);
  assert.throws(() => setup({ home: mkdtempSync(join(tmpdir(), 'latch-none-')), env: {}, dir: join(h, 'x'), addresses: ['10.0.0.5'] }), /--jwt/);
  assert.equal(findJwt({ OPENSHELL_LOCAL_TLS_DIR: join(h, '.local/state/openshell/tls') }, '/nowhere'), join(h, '.local/state/openshell/tls/jwt'));
});

test('latch serve gets its settings back, and is told when the address or certificate no longer fits', () => {
  const h = home(), dir = at(h, { address: '10.0.0.5:9000' }).dir;
  const ok = savedService(dir, { addresses: ['10.0.0.5'] }); assert.equal(ok.address, '10.0.0.5:9000'); assert.equal(ok.problem, null); assert.ok(ok.days > 800);
  assert.match(savedService(dir, { addresses: ['10.0.0.6'] }).problem, /no longer at 10\.0\.0\.5/);
  assert.match(savedService(dir, { addresses: ['10.0.0.5'], now: Date.now() + 900 * 864e5 }).problem, /expired/);
  assert.equal(savedService(join(h, 'none')), null);
});

test('a drop-in with a name of your own', () => assert.match(dropIn({ address: 'a:1', ca: '/c', name: 'x' }), /name = "x"/));

test('latch serve stops on an option without its value, so --jwt can\'t quietly mean no check', async () => {
  const { spawnSync } = await import('node:child_process'), { fileURLToPath } = await import('node:url'), serve = fileURLToPath(new URL('../plugin/serve.mjs', import.meta.url));
  for (const tail of [['--jwt'], ['--tls', '--jwt', 'x'], ['--tell'], ['--guard-file', '--hooks', 'http'], ['--hooks', 'both']]) { const r = spawnSync(process.execPath, [serve, '127.0.0.1:0', ...tail], { encoding: 'utf8', timeout: 8000 }); assert.equal(r.status, 2, `${tail}: ${r.stderr}`); assert.match(r.stderr, /needs a value|http or legacy/); }
});
