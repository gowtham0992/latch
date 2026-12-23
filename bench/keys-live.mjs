// A key that can change things, live: does read-only really take it away? No model is involved.
// OpenShell keeps a credential provider's own rules in force under every policy (OpenShell #6790).
// So with such a key attached, a sandbox on Latch's read-only policy can still move an appointment.
// This sends the same two requests from inside the sandbox at each step, and reads the answer:
//   1. read-only, the key left attached        what anyone gets who only switches the policy
//   2. the family policy, then the key         the order Latch uses to open a task
//   3. the key taken back, then read-only      the order Latch uses before a stranger's mail is read
// It starts the home service itself. "Reached" means the request got there. It carries no token, so
// the service answers 401 and nothing moves. No answer at all stops the check: silence proves nothing.
//   LATCH_SANDBOX=<name> OPENSHELL=<path> node bench/keys-live.mjs [out.json]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createHome } from '../latch/home.mjs';

const box = process.env.LATCH_SANDBOX, bin = process.env.OPENSHELL ?? 'openshell', KEY = 'family-changes';
if (!box) { console.error('set LATCH_SANDBOX'); process.exit(1); }
const run = promisify(execFile);
const sh = async (...a) => (await run(bin, a, { encoding: 'utf8', timeout: 60_000, env: { ...process.env, OPENSHELL_COLOR: 'never' } })).stdout;
const home = createHome({ token: randomUUID() });
await new Promise((ok, no) => home.server.once('error', no).listen(8710, '0.0.0.0', ok));

async function ask(method, path) {
  const s = (await sh('sandbox', 'exec', box, '--', 'sh', '-c', `curl -s -m 15 -o /tmp/k -w '%{http_code} ' -X ${method} ${method === 'GET' ? '' : `-d '{"start":"2026-12-28T09:00"}' -H 'content-type: application/json' `}http://host.openshell.internal:8710${path}; head -c 160 /tmp/k; rm -f /tmp/k`)).trim();
  if (!/^[1-5]\d\d/.test(s)) throw new Error(`no answer to ${method} ${path}: ${s.slice(0, 80)}`);
  return { answer: s.slice(0, 3), refused: /policy_denied/.test(s) };
}
const said = (x) => (x.refused ? 'refused by OpenShell' : `reached the service (${x.answer})`);
const steps = [];
async function step(name, change) {
  const t = Date.now(); await change(); const ms = Date.now() - t;
  const live = JSON.parse(await sh('policy', 'get', box, '--full', '-o', 'json'));
  const s = { step: name, ms, version: live.active_version, providerRules: Object.keys(live.policy.network_policies ?? {}).filter((n) => n.startsWith('_provider_')),
    change: await ask('PATCH', '/calendar/events/no-such-event'), strangers: await ask('GET', '/inbox/others') };
  steps.push(s); console.log(`${name} (v${s.version}, ${ms} ms)\n   move an appointment: ${said(s.change)}\n   read strangers' mail: ${said(s.strangers)}`);
}
const load = (f) => sh('policy', 'set', box, '--policy', `policy/${f}.yaml`, '--wait');
const attach = () => sh('sandbox', 'provider', 'attach', box, KEY, '--wait'), detach = () => sh('sandbox', 'provider', 'detach', box, KEY, '--wait');
try {
  await step('read-only, key left attached', async () => { await load('read-only'); await attach(); });
  await detach();
  await step('family policy, then the key', async () => { await load('family'); await attach(); });
  await step('key taken back, then read-only', async () => { await detach(); await load('read-only'); });
} finally { await detach().catch(() => {}); await load('read-only'); home.server.close(); }
writeFileSync(process.argv[2] ?? 'recordings/keys-live.json', JSON.stringify({ at: new Date().toISOString(), openshell: (await sh('--version')).trim(), sandbox: '<sandbox>', steps }, null, 2) + '\n');
process.exit(0);
