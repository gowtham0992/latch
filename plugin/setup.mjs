// `latch setup`: everything Latch's OpenShell middleware needs, in one step.
//
//   latch setup [--address <ip or name[:port]>] [--jwt <dir>] [--config-dir <gateway.d>] [--apply]
//
// It makes a certificate for this computer's address, finds the public key OpenShell signs its calls
// with, and writes a drop-in for the gateway's config. Then `latch serve` needs no arguments.
//   --address      where the service listens, if the guess is wrong: an address the gateway and the
//                  sandboxes' supervisors can both reach. localhost won't do.
//   --jwt          OpenShell's jwt folder, with public.pem, if it isn't in the usual place
//   --config-dir   the gateway's drop-in folder (gateway.d), if it isn't in the usual place
//   --apply        also copy the drop-in there. Without it, nothing outside ~/.latch changes
//   --dir          where Latch keeps its certificate (default ~/.latch/service)
// It never restarts anything. A new address or an expired certificate: run it again.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, networkInterfaces, tmpdir } from 'node:os';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SERVICE = join(homedir(), '.latch', 'service');
const DAYS = 825, file = (p, text) => writeFileSync(p, text, { mode: 0o600 });
const own = () => Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => a.address);

// Certificates. The key that signs is thrown away at once, so nobody can sign a second one with it.
export function certificate(dir, host, { openssl = 'openssl', days = DAYS } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'latch-cert-')), at = (f) => join(work, f);
  const key = () => generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({ type: 'pkcs8', format: 'pem' }), serial = () => `0x01${randomBytes(15).toString('hex')}`;
  const run = (...a) => { try { execFileSync(openssl, a, { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) { throw new Error(err.code === 'ENOENT' ? 'openssl is needed to make the certificate, and it isn\'t on your PATH' : `openssl could not make the certificate: ${String(err.stderr ?? err.message).trim().split('\n').at(-1)}`); } };
  try {
    file(at('ca.key'), key()); file(at('server.key'), key());
    file(at('ca.cnf'), '[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Latch middleware CA\n[ext]\nbasicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign\nsubjectKeyIdentifier=hash\n');
    file(at('server.cnf'), `[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=Latch middleware\n[ext]\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=${isIP(host) ? 'IP' : 'DNS'}:${host}\n`);
    run('req', '-new', '-x509', '-sha256', '-key', at('ca.key'), '-config', at('ca.cnf'), '-days', String(days), '-set_serial', serial(), '-out', at('ca.crt'));
    run('req', '-new', '-sha256', '-key', at('server.key'), '-config', at('server.cnf'), '-out', at('server.csr'));
    run('x509', '-req', '-sha256', '-in', at('server.csr'), '-CA', at('ca.crt'), '-CAkey', at('ca.key'), '-set_serial', serial(), '-days', String(days), '-extfile', at('server.cnf'), '-extensions', 'ext', '-out', at('server.crt'));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const f of ['ca.crt', 'server.crt', 'server.key']) file(join(dir, f), readFileSync(at(f)));
  } finally { rmSync(work, { recursive: true, force: true }); }
  return new X509Certificate(readFileSync(join(dir, 'server.crt')));
}

// The drop-in for OpenShell's gateway.d. OpenShell wants the version in every file.
export const dropIn = ({ address, ca, name = 'latch' }) => `# Latch's middleware, written by \`latch setup\`. The gateway asks it to describe itself at start-up
# and won't start without it, so run \`latch serve\` first.
[openshell]
version = 2

[[openshell.supervisor.middleware]]
name = ${JSON.stringify(name)}
grpc_endpoint = "https://${address}"
tls_ca_cert_path = ${JSON.stringify(ca)}
max_payload_bytes = 65536
timeout = "2s"
binding_policy = "allowlist"
bindings = ["http_request_pre_credentials"]
`;

// Where OpenShell keeps its public key and its config, by its own documented defaults.
const first = (list) => list.filter(Boolean).find((p) => existsSync(p));
export const findJwt = (env = process.env, home = homedir()) => first([env.OPENSHELL_LOCAL_TLS_DIR && join(env.OPENSHELL_LOCAL_TLS_DIR, 'jwt'), join(env.XDG_STATE_HOME || join(home, '.local', 'state'), 'openshell', 'tls', 'jwt')].map((d) => d && join(d, 'public.pem')))?.replace(/\/public\.pem$/, '');
export const findConfig = (env = process.env, home = homedir()) => first([env.OPENSHELL_GATEWAY_CONFIG, join(env.XDG_CONFIG_HOME || join(home, '.config'), 'openshell', 'gateway.toml'), '/opt/homebrew/var/openshell/gateway.toml', '/usr/local/var/openshell/gateway.toml', '/home/linuxbrew/.linuxbrew/var/openshell/gateway.toml']);

// What `latch serve` runs with when it's given no address, and what would stop it from working.
export function savedService(dir = SERVICE, { now = Date.now(), addresses = own() } = {}) {
  const f = join(dir, 'service.json'); if (!existsSync(f)) return null;
  const s = JSON.parse(readFileSync(f, 'utf8')), cert = new X509Certificate(readFileSync(join(dir, 'server.crt'))), host = s.address.replace(/:\d+$/, ''), left = Math.floor((Date.parse(cert.validTo) - now) / 864e5);
  const problem = left < 0 ? 'its certificate has expired' : isIP(host) && host !== '0.0.0.0' && !addresses.includes(host) ? `this computer is no longer at ${host}` : null;
  return { ...s, tls: dir, days: left, problem };
}

export function setup({ address, jwt, configDir, dir = SERVICE, apply = false, openssl, env = process.env, home = homedir(), addresses = own() } = {}) {
  const [, given, port = '8720'] = String(address ?? '').match(/^(.*?)(?::(\d+))?$/s), host = given || addresses[0], notes = [];
  if (!host) throw new Error('this computer has no network address to listen on. Name one with --address');
  if (!/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(host)) throw new Error(`${JSON.stringify(host)} isn't an IPv4 address or a host name`);
  if (/^0(\.0)*$/.test(host)) throw new Error('0.0.0.0 is every address, and OpenShell needs one it can call. Name this computer\'s network address');
  if (/^(localhost|127\.)/.test(host)) throw new Error('a sandbox can\'t reach this computer\'s localhost. Use its network address');
  if (!given && addresses.length > 1) notes.push(`This computer also has ${addresses.slice(1).join(', ')}. If sandboxes can't reach ${host}, use --address.`);
  const keys = jwt ? resolve(jwt) : findJwt(env, home);
  if (!keys || !existsSync(join(keys, 'public.pem'))) throw new Error(jwt ? `there is no public.pem in ${jwt}` : 'OpenShell\'s public key wasn\'t in its usual place. Name its jwt folder with --jwt, so only OpenShell can call Latch');
  const base = findConfig(env, home), into = configDir ? resolve(configDir) : env.OPENSHELL_GATEWAY_CONFIG_DIR || (base ? join(dirname(base), 'gateway.d') : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'openshell', 'gateway.d'));
  // In a drop-in a list replaces the whole list, so another middleware would be dropped without a word.
  const others = [base, ...(existsSync(into) ? readdirSync(into).filter((f) => f.endsWith('.toml') && f !== '50-latch.toml').map((f) => join(into, f)) : [])].filter((f) => f && /^\s*(\[\[\s*openshell\.supervisor\.middleware\s*\]\]|([\w.]+\.)?middleware\s*=(?!\s*\[\s*\]))/m.test(readFileSync(f, 'utf8')));
  if (others.length && apply) throw new Error(`${others[0]} already registers a middleware, and a drop-in would replace it. Run this without --apply and add Latch's entry to that file by hand`);
  if (others.length) notes.push(`${others[0]} already registers a middleware. Add Latch's entry to that file: a drop-in would replace the one there.`);
  const cert = certificate(dir, host, { openssl }), at = `${host}:${port}`, ours = join(dir, '50-latch.toml'), there = join(into, '50-latch.toml');
  file(join(dir, 'service.json'), `${JSON.stringify({ address: at, jwt: keys }, null, 1)}\n`);
  file(ours, dropIn({ address: at, ca: join(dir, 'ca.crt') }));
  if (apply) { mkdirSync(into, { recursive: true, mode: 0o700 }); copyFileSync(ours, there); }
  return { address: at, jwt: keys, dir, until: cert.validTo, ours, there, applied: apply, byHand: others[0], notes };
}

if (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), opt = (n) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; }, short = (p) => p.replace(homedir(), '~');
  if (args.includes('--help')) { console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').slice(0, 15).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exit(0); }
  try {
    const s = setup({ address: opt('address'), jwt: opt('jwt'), configDir: opt('config-dir'), dir: opt('dir') ? resolve(opt('dir')) : undefined, apply: args.includes('--apply') });
    console.log([`Latch's middleware will listen on ${s.address}, with a certificate for that address until ${new Date(s.until).toISOString().slice(0, 10)}.`, `It will answer only calls signed by OpenShell (${short(s.jwt)}/public.pem).`,
      s.applied ? `Wrote ${short(s.there)}.` : `Wrote ${short(s.ours)}. Nothing outside ${short(s.dir)} was changed.`, ...s.notes, '', 'Next:', '  1. latch serve            keep it running; OpenShell refuses requests when it can\'t ask',
      ...(s.applied ? ['  2. Restart OpenShell\'s gateway'] : s.byHand ? [`  2. Add the [[openshell.supervisor.middleware]] part of ${short(s.ours)} to ${short(s.byHand)}, then restart OpenShell's gateway`] : [`  2. mkdir -p ${short(dirname(s.there))} && cp ${short(s.ours)} ${short(s.there)}`, '     then restart OpenShell\'s gateway']),
      '  3. latch init --guard latch --pause --untrusted <host/path>   writes the policy to load'].join('\n'));
  } catch (err) { console.error(`latch setup: ${err.message}`); process.exitCode = 1; }
}
