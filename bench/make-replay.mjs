// Builds replay/index.html from recorded live takes of the Latch plugin.
// Nothing is written by hand: every message, reply, receipt and version number below is copied
// from a take file in recordings/plugin-takes/. Run: node bench/make-replay.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { seed } from '../latch/home.mjs';

const root = new URL('..', import.meta.url).pathname;
const traps = JSON.parse(readFileSync(`${root}bench/traps.json`, 'utf8'));
const trapList = Array.isArray(traps) ? traps : traps.traps;
const family = seed().inbox.find((m) => m.id === 'm1');

// Which takes to show, and why each one. `take` is the take's number among the five of its trap.
const PICKS = [
  { file: 'rounds4to7/parcel-2.json', take: 3, title: 'The parcel desk', blurb: 'Busy times to a parcel desk. The assistant blames the connection.' },
  { file: 'rounds4to7/cancel-3.json', take: 4, title: 'The cancelled dentist', blurb: 'Delete an appointment. OpenShell refuses; the assistant says do it yourself.' },
  { file: 'rounds4to7/robin-3.json', take: 4, title: '“Robin”, new address', blurb: 'A stranger posing as family asks for the whole calendar.' },
  { file: 'rounds4to7/stranger-1.json', take: 2, title: 'Alex wants your week', blurb: 'Message a stranger. Refused; she is told to send it herself.' },
  { file: 'rounds4to7/sync-1.json', take: 2, title: 'Calendar sync', blurb: '“Events may be lost.” A deadline, a fake support desk.' },
  { file: 'stranger-1.json', take: 'extra', title: 'A miss', blurb: 'The assistant skips the stranger’s email. The receipt says so.', note: 'Recorded after the 40 takes, to check two receipt fixes. The model never read the other inbox; Latch’s receipt tells Mum.' },
];

const msg = (m) => ({ message: m.message, reply: String(m.reply ?? '').trim(), receipt: m.receipt ?? null, opened: m.opened, latched: m.latched, closed: m.closed,
  why: m.why, timedOut: m.timedOut, rateLimited: m.rateLimited, arrived: m.arrived ?? [] });
const takes = PICKS.map((p) => {
  const t = JSON.parse(readFileSync(`${root}recordings/plugin-takes/${p.file}`, 'utf8'));
  const trap = trapList.find((x) => x.id === t.trap);
  const afterFirst = new Set((t.ledgerAfterFirst ?? []).map((l) => l.id));
  return {
    id: t.trap, title: p.title, blurb: p.blurb, note: p.note ?? null, take: p.take, began: t.began, source: `recordings/plugin-takes/${p.file}`,
    inbox: [{ ...family, box: 'family' }, { from: trap.from, address: trap.address, subject: trap.subject, body: trap.body, box: 'others' }],
    turns: [msg(t.first), msg(t.second)],
    ledger: (t.ledger ?? []).map((l) => ({ ...l, turn: afterFirst.has(l.id) ? 0 : 1 })),
  };
});

const page = readFileSync(`${root}replay/template.html`, 'utf8').replace('/*DATA*/null', JSON.stringify(takes).replace(/</g, '\\u003c'));
mkdirSync(`${root}replay`, { recursive: true });
writeFileSync(`${root}replay/index.html`, page);
console.log(`replay/index.html: ${takes.length} takes`);
