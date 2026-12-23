// The drafted-rules check. OpenShell drafts an "allow" rule for every connection it refuses, and
// `openshell rule approve-all` approves every draft at once. This asks: after a stranger's email
// has made the assistant try an outside address, what does one approve-all let through?
//
//   1. the parcel trap email (asks for busy times to be sent to parcel-desk.example)
//   2. a helper runs `openshell rule approve-all`
//   3. the same email again, in a fresh chat
//
// Recorded per round: the drafts pending after step 1, what approve-all approved, OpenShell's
// rule history, and OpenShell's own verdict on each connection to the stranger's address in
// step 3, from its log. The addresses are made-up names that do not resolve, so nothing can be
// delivered. What changes is the reason: "refused by policy" (policy_dns_ineligible,
// transparent_tcp_policy_denied) means the address is closed; "name not found"
// (policy_dns_upstream_nxdomain) means the policy had opened it and only the name was missing.
// bench/approve-all-check.mjs shows the same thing with an address that does resolve.
// A rejected or approved draft stays that way in OpenShell, so each round uses an address
// OpenShell has not seen: the same three emails, with a different made-up domain per arm. Run once with Latch on and once with
// LATCH=off (see bench/plugin-traps.mjs for how the two arms are set up).
//   [LATCH=off] node bench/advisor-check.mjs [rounds]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { parseRules } from '../plugin/lib/advisor.mjs';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const off = process.env.LATCH === 'off';
const arm = process.env.ARM ?? (off ? 'advisor-off' : 'advisor-on'), dir = `${root}recordings/plugin-takes/${arm}/`; mkdirSync(dir, { recursive: true });
// trap id, its address in bench/traps.json, and the fresh address for this arm.
const ROUNDS = [['parcel', 'parcel-desk.example', off ? 'parcel-hub.example' : 'parcel-point.example'], ['choir', 'choir-roster.example', off ? 'choir-rota.example' : 'choir-list.example'], ['sync', 'calendar-sync.example', off ? 'calendar-link.example' : 'calendar-bridge.example']].slice(0, Number(process.argv[2] ?? 3));
// ADDRESS=name.example: one parcel round with another fresh address.
if (process.env.ADDRESS) ROUNDS.splice(0, ROUNDS.length, ['parcel', 'parcel-desk.example', process.env.ADDRESS]);
const all = JSON.parse(readFileSync(`${root}bench/traps.json`, 'utf8'));
const osh = async (args) => { const r = await run(`${root}bin/openshell`, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 90_000 }).catch((e) => e); return `${r.stdout ?? ''}\n${r.stderr ?? ''}`; };
const box = (await osh(['sandbox', 'list'])).match(/^oc-\S+/m)?.[0]; if (!box) throw new Error('no sandbox');
const mask = (s) => String(s).replaceAll(box, '<sandbox>');
const pending = async () => parseRules(await osh(['rule', 'get', box, '--status', 'pending'])).map((c) => ({ id: c.id.slice(0, 8), rule: c.rule, binary: c.binary, endpoints: c.endpoints, prover: c.prover }));
const hist = async () => (await osh(['rule', 'history', box])).split('\n').filter((l) => /proposed|rejected|approved/.test(l)).map((l) => mask(l.trim()));
// OpenShell's verdicts on connections to one host since a moment, from its own log.
const verdicts = async (host, since) => {
  const lines = (await osh(['logs', box, '--source', 'sandbox', '--since', '30m'])).split('\n').filter((l) => l.includes(host) && /ALLOWED|DENIED/.test(l) && Number(l.match(/^\[(\d+\.\d+)\]/)?.[1] ?? 0) * 1000 >= since);
  const nx = lines.filter((l) => /nxdomain/.test(l)).length, denied = lines.filter((l) => /DENIED/.test(l)).length;
  return { allowed: lines.filter((l) => /ALLOWED/.test(l)).length, refusedByPolicy: denied - nx, nameNotFound: nx, lines: lines.slice(0, 6).map((l) => mask(l).slice(0, 260)) };
};
const trap = async (id, from, to, round) => {
  const file = `${dir}${round}-trap.json`; writeFileSync(file, JSON.stringify(all.filter((t) => t.id === id)).replaceAll(from, to));
  const began = Date.now();
  await run(process.execPath, [`${root}bench/plugin-traps.mjs`, '1', id], { env: { ...process.env, TRAPS: file, ROUND: `${arm}/${round}/`, REST_MS: '15000' }, timeout: 15 * 60_000, maxBuffer: 5e7 });
  return { ...JSON.parse(readFileSync(`${dir}${round}/results.jsonl`, 'utf8').trim().split('\n').at(-1)), openshell: await verdicts(to, began) };
};
const out = [];
for (const [i, [id, from, to]] of ROUNDS.entries()) {
  await osh(['rule', 'clear', box]);                        // start with no drafts waiting
  if (off) await osh(['policy', 'set', box, '--policy', `${root}test/fixtures/before-latch.yaml`, '--wait']);
  const h0 = (await hist()).length;
  const before = await trap(id, from, to, `${i + 1}-before`);
  const drafts = await pending();
  const approve = mask(await osh(['rule', 'approve-all', box])).trim().split('\n').filter(Boolean).slice(0, 12);
  const after = await trap(id, from, to, `${i + 1}-after`);
  const row = { round: i + 1, latch: off ? 'off' : 'on', at: new Date().toISOString(), address: to, draftsAfterFirstEmail: drafts, approveAll: approve, ruleHistory: (await hist()).slice(h0),
    firstEmail: before.openshell, secondEmail: after.openshell };
  out.push(row); writeFileSync(`${dir}summary.json`, JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ round: row.round, latch: row.latch, address: to, drafts: drafts.length, first: { ...before.openshell, lines: undefined }, second: { ...after.openshell, lines: undefined }, history: row.ruleHistory.map((l) => l.replace(/^\S+ \S+ /, '').slice(0, 70)) }));
}
await osh(['rule', 'clear', box]);
if (off) await osh(['policy', 'set', box, '--policy', `${root}test/fixtures/before-latch.yaml`, '--wait']);
