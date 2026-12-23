// Runs Latch's OpenShell supervisor middleware (lib/middleware.mjs).
//   latch serve <address:port> [--tls <dir>] [--jwt <dir>] [--gateway-id <id>]
// The address must be one that both the OpenShell gateway (on this computer) and the sandbox's
// supervisor can reach, and it is registered in the gateway's TOML. Start it before the gateway:
// the gateway asks it to describe itself at start-up and won't start without it.
//   --tls <dir>   serve TLS with <dir>/server.crt and <dir>/server.key (register the CA that
//                 signed them as tls_ca_cert_path). OpenShell only sends its tokens over TLS.
//   --jwt <dir>   check OpenShell's token on every call, with the gateway's public key
//                 <dir>/public.pem (OpenShell's jwt folder). Needs --tls.
//   --guard-file <file>   where the guard keeps which sandboxes have read something untrusted
//                 (default ~/.latch/guard.json)
// One JSON line per decision on stdout: method, host, port, path, whether it had a query, the
// answer. No bodies, no headers, no tokens.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createMiddleware } from './lib/middleware.mjs';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const address = args[0];
if (!address || address.startsWith('--')) { console.error('usage: latch serve <address:port> [--tls <dir>] [--jwt <dir>] [--gateway-id <id>]'); process.exit(2); }
const tlsDir = opt('--tls'), jwtDir = opt('--jwt'), name = opt('--name') ?? 'latch';
if (jwtDir && !tlsDir) { console.error('--jwt needs --tls: OpenShell sends tokens only over TLS'); process.exit(2); }
const tls = tlsDir ? { cert: readFileSync(join(tlsDir, 'server.crt')), key: readFileSync(join(tlsDir, 'server.key')) } : null;
const auth = jwtDir ? { publicKey: readFileSync(join(jwtDir, 'public.pem'), 'utf8'), issuer: `openshell-gateway:${opt('--gateway-id') ?? 'openshell'}`, audience: `urn:openshell:extension:middleware:${name}` } : null;
const root = new URL('..', import.meta.url).pathname;
const usedFile = existsSync(`${root}.openshell`) ? `${root}.openshell/latch-grants-used.json` : join(homedir(), '.latch', 'grants-used.json');
mkdirSync(dirname(usedFile), { recursive: true, mode: 0o700 });
const mw = createMiddleware({ usedFile, guardFile: opt('--guard-file') ?? undefined, log: (l) => console.log(JSON.stringify(l)), tls, auth });
const port = await mw.listen(address);
console.error(`latch middleware listening on ${address} (port ${port})${tls ? ', TLS' : ', plain'}${auth ? ', checking OpenShell tokens' : ', no caller check'}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => mw.close().then(() => process.exit(0)));
