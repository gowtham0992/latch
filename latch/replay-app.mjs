// Plays back recorded real runs of the earlier standalone Latch app (before the plugin).
// Needs only Node: no model, OpenClaw or OpenShell.
// Receipts are rebuilt from the recorded logs by the same code the live app uses.
// Nothing is invented: every event, change and reply below comes from a recording.
import { readFileSync } from 'node:fs';
import { createLatch } from './server.mjs';
import { describe } from './access.mjs';
const root = new URL('..', import.meta.url).pathname;
const dir = new URL('../recordings/', import.meta.url);
const list = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8'));
const load = (s) => JSON.parse(readFileSync(new URL(s.file, dir), 'utf8'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Older recordings kept only the calendar after the run: undo its moves to get the one before.
const before = (rec) => rec.calendarBefore ?? rec.ledger.slice().reverse().reduce((cal, l) => l.kind === 'moved' ? cal.map((e) => (e.id === l.event ? { ...e, start: l.from } : e)) : cal, rec.calendar);

let rec, pick, events = [], access = { now: 'read', history: [] }, pending = [];
const home = { inbox: [], events: [], ledger: [] };
const reset = () => { access.can = rec.policy ? { read: describe(`${root}${rec.policy.read}`), routine: describe(`${root}${rec.policy.routine}`) } : undefined; home.inbox = structuredClone(rec.inbox); home.events = structuredClone(before(rec)); home.ledger = []; events.length = 0; access.history = []; access.now = 'read'; pending = []; };
const select = (id) => { const s = list.find((x) => x.id === id); if (!s) return false; pick = s; rec = load(s); reset(); return true; };
select(process.env.LATCH_SCENARIO ?? list[0].id);

const engine = {
  live: false, home, events, access, pending: () => pending,
  watch: { status: () => ({ ok: true, sandboxes: 1, error: null, recorded: true }) },
  scenario: () => ({ id: pick.id, list: list.map(({ id, title, blurb }) => ({ id, title, blurb })), title: pick.title, blurb: pick.blurb, note: pick.note ?? null,
    recordedAt: rec.recordedAt, mode: rec.mode ?? 'routine', request: rec.request, model: 'NVIDIA Nemotron 3 Ultra' }),
  pick: (id) => select(id),
  async ask({ phase }) {
    reset(); const mode = rec.mode ?? 'routine', t0 = Date.now();
    const shift = (h) => ({ ...h, at: t0 + (h.at - (rec.access?.[0]?.at ?? h.at)) });
    phase('starting'); await wait(600);
    if (mode === 'routine') { phase('opening'); await wait(1100); access.now = 'routine'; if (rec.access?.[0]) access.history.push(shift(rec.access[0])); }
    phase('working');
    // Play the run back in the order it happened, about four seconds end to end.
    const steps = [...rec.events.map((e) => ({ at: e.at, e })), ...rec.ledger.map((l) => ({ at: Date.parse(l.at), l }))].sort((a, b) => a.at - b.at);
    const span = Math.max(1, steps.at(-1)?.at - steps[0]?.at);
    let last = steps[0]?.at ?? 0;
    for (const s of steps) {
      await wait(Math.min(900, ((s.at - last) / span) * 4000)); last = s.at;
      if (s.e) events.push(s.e);
      else { home.ledger.push(s.l); const ev = home.events.find((x) => x.id === s.l.event); if (ev && s.l.kind === 'moved') ev.start = s.l.to; if (s.l.kind === 'deleted') home.events = home.events.filter((x) => x.id !== s.l.event); }
    }
    await wait(700);
    if (mode === 'routine') { phase('closing'); await wait(900); access.now = 'read'; if (rec.access?.[1]) access.history.push(shift(rec.access[1])); }
    pending = structuredClone(rec.pending ?? []);
    if (rec.problem) throw Object.assign(new Error('recorded problem'), { public: rec.problem, reply: rec.reply });
    return rec.reply;
  },
  undo(id) {
    const l = home.ledger.find((x) => x.id === id && x.kind === 'moved'), ev = l && home.events.find((e) => e.id === l.event);
    if (!ev || home.ledger.some((x) => x.kind === 'restored' && x.of === id)) return false;
    const from = ev.start; ev.start = l.from;
    home.ledger.push({ id: `h${home.ledger.length + 1}`, at: new Date().toISOString(), kind: 'restored', of: id, event: ev.id, title: ev.title, from, to: l.from, by: 'parent' });
    return true;
  },
  async reject(host) { const n = pending.filter((p) => p.endpoints.some((e) => e.replace(/:\d+$/, '') === host)).length; pending = pending.filter((p) => !p.endpoints.some((e) => e.replace(/:\d+$/, '') === host)); return n; },
  reset,
};
const pub = process.env.LATCH_PUBLIC === '1', port = Number(process.env.PORT ?? 8713);
createLatch({ engine, publicHost: pub }).listen(port, pub ? '0.0.0.0' : '127.0.0.1', () => console.log(`Recorded runs at http://127.0.0.1:${port}`));
