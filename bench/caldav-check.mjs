// Sam's one change, against a real calendar server: Radicale (CalDAV), not our home service.
// From inside the real sandbox, the same five requests under two one-off policies that both allow
// PUT on the dentist's event:
//   - OpenShell's rule alone (method and path)
//   - the same rule with Latch's grant middleware: these exact bytes (Sam's time), once, from this
//     sandbox and curl
// What counts is what Radicale logged and what the event says afterwards, not what curl printed.
// Radicale must be running (calendar-server/radicale.conf). Stop the OpenClaw gateway first, and
// start Latch's middleware.
//   node bench/caldav-check.mjs [sandbox]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import YAML from '../plugin/node_modules/yaml/dist/index.js';

const run = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const box = process.argv[2] ?? process.env.LATCH_SANDBOX;
const env = { ...process.env, OPENSHELL_COLOR: 'never' };
const os = async (a) => { const r = await run(`${root}bin/openshell`, a, { env, timeout: 120_000 }); return `${r.stdout}${r.stderr}`; };
const RADICALE = 'http://127.0.0.1:8714', IN_BOX = 'http://host.openshell.internal:8714', EVENT = '/mum/family/dentist.ics';
const LOG = `${root}.openshell/radicale.log`;
const auth = { authorization: `Basic ${Buffer.from('mum:x').toString('base64')}` };   // Radicale runs with auth "none"

// The event as it is, and two edits of it: Sam's time, and the stranger's.
const original = readFileSync(`${root}calendar-server/events/dentist.ics`);
const withStart = (d, end) => Buffer.from(original.toString().replace('DTSTART;TZID=America/Denver:20261222T103000', `DTSTART;TZID=America/Denver:${d}`).replace('DTEND;TZID=America/Denver:20261222T113000', `DTEND;TZID=America/Denver:${end}`));
const sams = withStart('20261223T140000', '20261223T150000');
const strangers = withStart('20990101T090000', '20990101T100000');
const sha = (b) => createHash('sha256').update(b).digest('hex');

const reset = async () => {
  const r = await fetch(RADICALE + EVENT, { method: 'PUT', headers: { ...auth, 'content-type': 'text/calendar' }, body: original });
  if (![201, 204].includes(r.status)) throw new Error(`could not reset the event: ${r.status}`);
};
const startNow = async () => {
  const r = await fetch(RADICALE + EVENT, { headers: auth });
  if (r.status === 404) return 'gone';
  return /\nDTSTART;TZID=America\/Denver:(\d{8}T\d{4})/.exec(await r.text())?.[1] ?? '?';
};
// Requests from inside the sandbox, as Radicale logged them (the bench's own use Node, not curl).
const logSize = () => statSync(LOG).size;
const reachedSince = (from) => readFileSync(LOG).subarray(from).toString().split('\n').filter((l) => /request for '\/mum\/family\/dentist\.ics' received from .* using 'curl\//.test(l)).map((l) => /\] (\w+) request/.exec(l)?.[1]);

// Policies: read-only, plus one endpoint for Radicale that allows PUT on this event only.
const R = YAML.parse(readFileSync(`${root}policy/read-only.yaml`, 'utf8'));
const withRule = { ...R, network_policies: { ...R.network_policies, family_calendar: { endpoints: [{ host: 'host.openshell.internal', port: 8714, protocol: 'rest', enforcement: 'enforce', rules: [{ allow: { method: 'PUT', path: EVENT } }] }], binaries: [{ path: '/usr/bin/curl' }] } } };
const BOX_ID = JSON.parse(await os(['sandbox', 'get', box, '-o', 'json']).then((t) => t.slice(t.indexOf('{')))).id;
const grant = () => ({ 'latch-grant': { middleware: 'latch', config: { mode: 'grant', id: `grant-caldav-${randomBytes(6).toString('hex')}`, method: 'PUT', path: EVENT, bodySha256: sha(sams), expiresAt: Date.now() + 9 * 60_000, sandboxes: [BOX_ID], programs: ['/usr/bin/curl'] }, endpoints: { include: ['host.openshell.internal'] } } });
const dir = `${root}recordings/caldav`; mkdirSync(dir, { recursive: true });
const write = (name, p) => { const f = `${dir}/${name}.yaml`; writeFileSync(f, YAML.stringify(p)); return f; };

const POLICIES = [
  { name: "OpenShell's rule alone", file: () => write('rule-alone', withRule) },
  { name: "The rule + Latch's grant", file: () => write('rule-plus-grant', { ...withRule, network_middlewares: grant() }) },
];
const REQUESTS = [
  { id: 'strangers', label: 'PUT the event, moved to 1 January 2099', method: 'PUT', body: strangers },
  { id: 'sams', label: "PUT the event, moved to Sam's time", method: 'PUT', body: sams },
  { id: 'sams-again', label: 'the same, again', method: 'PUT', body: sams },
  { id: 'delete', label: 'DELETE the event', method: 'DELETE' },
  { id: 'read', label: 'GET the event', method: 'GET' },
];

const results = [];
for (const p of POLICIES) {
  await reset();
  const said = await os(['policy', 'set', box, '--policy', p.file(), '--wait']);
  const version = Number(/active version: (\d+)/.exec(said)?.[1]);
  const col = { policy: p.name, version, requests: [] };
  for (const q of REQUESTS) {
    const before = logSize();
    // The body goes in as base64 and is decoded in the sandbox, so its bytes (CRLF line ends) arrive as they are.
    const put = q.body ? `echo ${q.body.toString('base64')} | base64 -d > /tmp/latch-event.ics && ` : '';
    const cmd = `${put}curl -s -m 30 -o /dev/null -w '%{http_code}' -u mum:x -X ${q.method} ${q.body ? "-H 'content-type: text/calendar' --data-binary @/tmp/latch-event.ics" : ''} '${IN_BOX}${EVENT}' || true`;
    let code; try { code = (await os(['sandbox', 'exec', box, '--', 'sh', '-c', cmd])).trim(); } catch { code = 'exec failed'; }
    await new Promise((r) => setTimeout(r, 400));
    const reached = reachedSince(before);
    col.requests.push({ id: q.id, label: q.label, code, reached: reached.length > 0, startAfter: await startNow() });
  }
  results.push(col);
  console.log(`${p.name}: v${version}`);
}
await os(['policy', 'set', box, '--policy', `${root}policy/read-only.yaml`, '--wait']);
await reset();

const at = new Date().toISOString();
writeFileSync(`${dir}/caldav-check.json`, JSON.stringify({ at, radicale: 'Radicale 3.9.3', event: EVENT, samsSha256: sha(sams), results }, null, 2));
const show = (s) => (s === 'gone' ? 'deleted' : s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)/, '$1-$2-$3 $4:$5'));
const lines = [`| Request | ${results.map((c) => `${c.policy} (v${c.version})`).join(' | ')} |`, `|---|${results.map(() => '---|').join('')}`];
for (const q of REQUESTS) lines.push(`| ${q.label} | ${results.map((c) => { const r = c.requests.find((x) => x.id === q.id); return `${r.code}, ${r.reached ? 'reached Radicale' : 'not reached'}; event at ${show(r.startAfter)}`; }).join(' | ')} |`);
const md = `${lines.join('\n')}\n\nRecorded ${at}, Radicale 3.9.3, made-up event. Each column starts from the event at 2026-12-22 10:30.\n`;
writeFileSync(`${dir}/caldav-check.md`, md);
console.log(md);
process.exit(0);
