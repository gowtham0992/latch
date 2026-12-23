// Runs Latch's OpenShell supervisor middleware (lib/middleware.mjs).
//   latch serve                      with what `latch setup` saved
//   latch serve <address:port> [--tls <dir>] [--jwt <dir>] [--gateway-id <id>]
// The address must be one that both the OpenShell gateway (on this computer) and the sandbox's
// supervisor can reach, and it is registered in the gateway's TOML. Start it before the gateway:
// the gateway asks it to describe itself at start-up and won't start without it.
//   --tls <dir>   serve TLS with <dir>/server.crt and <dir>/server.key (register the CA that
//                 signed them as tls_ca_cert_path). OpenShell only sends its tokens over TLS.
//   --jwt <dir>   check OpenShell's token on every call, with the gateway's public key
//                 <dir>/public.pem (OpenShell's jwt folder). Needs --tls.
//   --hooks legacy   for an OpenShell older than 0.1.9, or to share an address with a middleware
//                 that still uses OpenShell's old HTTP hook (its own `openshell/regex` does)
//   --tell <program>   run this when the guard refuses a change after an untrusted read, with one
//                 plain sentence on its standard input: a way to hear it from Latch, not the agent
//   --guard-file <file>   where the guard keeps which sandboxes have read something untrusted
//                 (default ~/.latch/guard.json)
// One JSON line per decision on stdout: method, host, port, path, whether it had a query, the
// answer. No bodies, no headers, no tokens.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createMiddleware } from './lib/middleware.mjs';
import { savedService } from './setup.mjs';

const args = process.argv.slice(2);
// An option given without its value stops here: `--jwt` with nothing after it must not mean "no check".
const opt = (name) => { const i = args.indexOf(name); if (i < 0) return null; const v = args[i + 1]; if (!v || v.startsWith('--')) { console.error(`latch serve: ${name} needs a value`); process.exit(2); } return v; };
const saved = !args[0] || args[0].startsWith('--') ? savedService() : null;
if (saved?.problem) { console.error(`latch serve: ${saved.problem}. Run latch setup again, then restart OpenShell's gateway`); process.exit(1); }
if (saved && saved.days < 30) console.error(`latch serve: the certificate runs out in ${saved.days} days. Run latch setup again before then`);
const address = saved ? saved.address : args[0];
if (!address || address.startsWith('--')) { console.error('usage: latch setup, then latch serve\n   or: latch serve <address:port> [--tls <dir>] [--jwt <dir>] [--gateway-id <id>]'); process.exit(2); }
const tlsDir = opt('--tls') ?? saved?.tls, jwtDir = opt('--jwt') ?? saved?.jwt, name = opt('--name') ?? 'latch', hooks = opt('--hooks') ?? 'http';
if (!['http', 'legacy'].includes(hooks)) { console.error('--hooks is http or legacy'); process.exit(2); }
if (jwtDir && !tlsDir) { console.error('--jwt needs --tls: OpenShell sends tokens only over TLS'); process.exit(2); }
const tls = tlsDir ? { cert: readFileSync(join(tlsDir, 'server.crt')), key: readFileSync(join(tlsDir, 'server.key')) } : null;
const auth = jwtDir ? { publicKey: readFileSync(join(jwtDir, 'public.pem'), 'utf8'), issuer: `openshell-gateway:${opt('--gateway-id') ?? 'openshell'}`, audience: `urn:openshell:extension:middleware:${name}` } : null;
const root = new URL('..', import.meta.url).pathname;
const usedFile = existsSync(`${root}.openshell`) ? `${root}.openshell/latch-grants-used.json` : join(homedir(), '.latch', 'grants-used.json');
mkdirSync(dirname(usedFile), { recursive: true, mode: 0o700 });
const teller = opt('--tell');
if (teller && !(existsSync(teller) && statSync(teller).isFile() && statSync(teller).mode & 0o111)) { console.error(`latch serve: --tell ${teller} isn't a program that can be run`); process.exit(2); }
// No shell and no arguments: the sentence holds an address the sandbox chose.
const tell = teller && ((text) => { const p = spawn(resolve(teller), [], { stdio: ['pipe', 'ignore', 'ignore'], timeout: 20_000 }); p.on('error', (err) => console.error(`latch serve: --tell: ${err.message}`)); p.on('close', (code) => { if (code) console.error(`latch serve: --tell ended with ${code}`); }); p.stdin.on('error', () => {}); p.stdin.end(`${text}\n`); });
const mw = createMiddleware({ usedFile, guardFile: opt('--guard-file') ?? undefined, log: (l) => console.log(JSON.stringify(l)), tls, auth, hooks, tell });
const port = await mw.listen(address).catch((err) => { const m = String(err.message); console.error(`latch serve: ${/EADDRINUSE/.test(m) ? `something already listens on ${address}. Stop it, or pick another port: latch setup --address ${address.replace(/:\d+$/, '')}:8721` : /EADDRNOTAVAIL/.test(m) ? `this computer isn't at ${address.replace(/:\d+$/, '')}. Run latch setup again` : m}`); process.exit(1); });
console.error(`latch middleware listening on ${address} (port ${port})${tls ? ', TLS' : ', plain'}${auth ? ', checking OpenShell tokens' : ', no caller check'}${hooks === 'legacy' ? ', old HTTP hook' : ''}`);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => mw.close().then(() => process.exit(0)));
