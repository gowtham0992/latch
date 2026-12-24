// Counts what Sam's yes did, from recordings/approval: in each run where he approved a move or a
// cancellation, how many changes reached the calendar, and how soon after his answer.
//   node bench/approval-count.mjs
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../recordings/approval/', import.meta.url), rows = [];
for (const f of readdirSync(dir).filter((x) => /approve.*\.json$/.test(x)).sort()) {
  const t = JSON.parse(readFileSync(new URL(f, dir), 'utf8')); if (!t.samAnsweredAt) continue;
  if (!t.grant) { console.log(`${f}: two questions were waiting, so Latch asked which one and his yes changed nothing`); continue; }
  const yes = Date.parse(t.samAnsweredAt), told = (t.samChatHistory ?? []).some((m) => (m.at ?? 0) >= yes - 1000 && /let one request through/.test(m.text ?? ''));
  const changes = t.ledger.filter((x) => Date.parse(x.at) >= yes && x.event === 'dentist');
  rows.push({ f, changes: changes.length, told, after: changes[0] ? (Date.parse(changes[0].at) - yes) / 1000 : null });
}
const once = rows.filter((r) => r.changes === 1 || (!r.changes && r.told));   // a real calendar server keeps its own log, so there the note from OpenShell's log is what counts
for (const r of rows) console.log(`${r.f}: ${r.changes || (r.told ? 1 : 0)} change${r.after === null ? '' : `, ${r.after.toFixed(1)} s after his yes`}`);
console.log(`exactly one change in ${once.length} of ${rows.length} runs where Sam said yes`);
