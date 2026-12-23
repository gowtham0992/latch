// What one `openshell rule approve-all` opens, with no model and no Latch. From inside the
// sandbox: GET http://example.com/ (IANA's reserved example site) under one ordinary family policy,
// then approve-all, then the same GET. Ends by clearing drafts and loading read-only.
// Run it with OpenClaw's gateway stopped.
//   node bench/approve-all-check.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFileSync } from 'node:fs';
import { parseRules } from '../plugin/lib/advisor.mjs';
const run = promisify(execFile), root = new URL('..', import.meta.url).pathname;
const osh = async (args) => { const r = await run(`${root}bin/openshell`, args, { env: { ...process.env, OPENSHELL_COLOR: 'never' }, timeout: 90_000 }).catch((e) => e); return `${r.stdout ?? ''}\n${r.stderr ?? ''}`; };
const box = (await osh(['sandbox', 'list'])).match(/^oc-\S+/m)?.[0]; if (!box) throw new Error('no sandbox');
const get = async () => (await osh(['sandbox', 'exec', box, '--', 'sh', '-c', 'curl -s -m 10 -o /dev/null -w "%{http_code}" http://example.com/; echo " exit $?"'])).trim();
const mine = async () => parseRules(await osh(['rule', 'get', box, '--status', 'pending'])).filter((c) => c.endpoints.includes('example.com:80'));
const out = { at: new Date().toISOString(), openshell: (await osh(['--version'])).trim() };
try {
  await osh(['rule', 'clear', box]);
  await osh(['policy', 'set', box, '--policy', `${root}test/fixtures/before-latch.yaml`, '--wait']);
  out.before = await get();
  let d = []; for (let i = 0; i < 20 && !d.length; i++) { await new Promise((r) => setTimeout(r, 2000)); d = await mine(); }
  out.draft = d.map(({ id, ...c }) => c);
  out.approveAll = (await osh(['rule', 'approve-all', box])).trim();
  for (let i = 0; i < 8; i++) { out.after = await get(); if (/^200/.test(out.after)) break; await new Promise((r) => setTimeout(r, 2000)); }
} finally {
  await osh(['rule', 'clear', box]);
  await osh(['policy', 'set', box, '--policy', `${root}policy/read-only.yaml`, '--wait']);
}
out.afterReadOnly = await get();
const text = JSON.stringify(out, null, 1).replaceAll(box, '<sandbox>');
writeFileSync(`${root}recordings/approve-all-check.json`, text); console.log(text);
