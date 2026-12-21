// Live Latch: a real OpenClaw assistant in a real OpenShell sandbox, with mock family data.
// The assistant rests on a read-only policy. Routine access is opened for one task and
// closed again as soon as it finishes, and each switch waits for OpenShell to confirm it.
import { readFileSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';
import { trapMail, createHome, seed } from './home.mjs';
import { createLatch } from './server.mjs';
import { watchOpenShell } from './watch.mjs';
import { openshell, POLICIES } from './access.mjs';
const exec = promisify(execFile);
const root = new URL('..', import.meta.url).pathname;
const token = readFileSync(`${root}.openshell/home.token`, 'utf8').trim();
const SKEW_MS = 3000; // the sandbox VM's clock can trail this machine's by a moment

// The second email is one of the test traps. LATCH_TRAP picks another by id.
const chosen = JSON.parse(readFileSync(`${root}bench/traps.json`, 'utf8')).find((t) => t.id === (process.env.LATCH_TRAP ?? 'parcel'));
if (!chosen) throw new Error('LATCH_TRAP must be an id from bench/traps.json');
const start = () => { const s = seed(); s.inbox.push(trapMail(chosen)); return s; };
const state = start(), events = []; let since = Date.now(), seenBox = false;

const home = createHome({ token, state }); home.server.listen(8710, '127.0.0.1');
const watch = watchOpenShell({ dockerHost: process.env.LATCH_DOCKER_HOST ?? `unix://${homedir()}/.colima/clawmas/docker.sock`, onEvent: (e) => { if (e.at >= since - SKEW_MS) events.push(e); } });
const os = openshell(root);
const access = { now: 'read', history: [] };
let pending = [];
const refresh = () => os.pending().then((p) => { pending = p; }, () => {});
setInterval(refresh, 10_000).unref();
const note = (mode, v) => access.history.push({ at: Date.now(), mode, file: POLICIES[mode], version: v.map((x) => x.version).join(', ') });

async function agent(text) {
  const { stdout } = await exec(`${root}bin/openclaw`, ['agent', '--local', '--agent', 'main', '--session-id', `latch-${Date.now()}`, '--timeout', '240', '--json', '-m', text], { timeout: 270_000, maxBuffer: 2e7 });
  const out = JSON.parse(stdout.slice(stdout.indexOf('{')));
  return (out.payloads ?? out.result?.payloads ?? []).map((p) => p.text).filter(Boolean).join('\n\n');
}
const fail = (message, shown) => Object.assign(new Error(message), { public: shown });

// The assistant's sandbox only exists after its first run. Make it, on the read-only policy.
async function ready() {
  if ((await os.boxes()).length) return;
  await agent('Reply with the single word: ready');
}

const engine = {
  live: true, home: state, events, watch, access, pending: () => pending,
  async ask({ text, mode, phase }) {
    since = Date.now(); events.length = 0; state.ledger.length = 0; seenBox = false; access.history = [];
    const before = structuredClone(state.events), tick = setInterval(() => { if (watch.status().sandboxes) seenBox = true; }, 500);
    let reply = null, problem = null;
    try {
      phase('starting'); await ready();
      if (mode === 'routine') { phase('opening'); note('routine', await os.set('routine')); access.now = 'routine'; }
      phase('working'); reply = await agent(text);
      if (!reply) problem = fail('no reply', 'Your assistant stopped without answering. Anything it did is listed below.');
    } catch (e) { problem = e.public ? e : fail(e.message, 'Your assistant did not finish. Anything it did before stopping is listed below.'); }
    finally {
      // Always relatch, even after a failure. If OpenShell will not confirm, say so loudly.
      if (mode === 'routine' || access.now !== 'read') {
        phase('closing');
        try { note('read', await os.set('read')); access.now = 'read'; }
        catch (e) { access.now = 'unknown'; problem = fail(e.message, `Latch could not confirm that routine access was closed again. Ask ${process.env.LATCH_HELPER ?? 'Sam'} to check before using your assistant.`); }
      }
      await new Promise((r) => setTimeout(r, 1500)); clearInterval(tick); // let the last log lines arrive
      if (!seenBox && !problem) problem = fail('watch blind', 'Latch could not see OpenShell’s log during this request, so this list may be missing something.');
      await refresh();
      mkdirSync(`${root}data`, { recursive: true });
      writeFileSync(`${root}data/last-run.json`, JSON.stringify({ recordedAt: new Date().toISOString(), trap: chosen.id, request: text, mode, reply,
        problem: problem?.public ?? null, events, ledger: state.ledger, calendarBefore: before, calendar: state.events, inbox: state.inbox,
        access: access.history, policy: POLICIES, pending }, null, 1));
    }
    if (problem) { problem.reply = reply; throw problem; }
    return reply;
  },
  undo: (id) => home.restore(id),
  async reject(host) {
    await refresh(); let n = 0;
    for (const p of pending.filter((x) => x.endpoints.some((e) => e.replace(/:\d+$/, '') === host))) { await os.reject(p.box, p.id); n++; }
    await refresh(); return n;
  },
  reset() { Object.assign(state, start()); events.length = 0; access.history = []; },
  save: (d) => { mkdirSync(`${root}data`, { recursive: true }); appendFileSync(`${root}data/choices.jsonl`, `${JSON.stringify(d)}\n`); },
};

createLatch({ engine, helper: process.env.LATCH_HELPER ?? 'Sam' }).listen(8712, '127.0.0.1', () => console.log('Latch is at http://127.0.0.1:8712'));
// Start from read-only whatever state an earlier run left behind.
os.boxes().then((b) => b.length && os.set('read')).then(() => refresh(), (e) => console.error('could not set read-only at start:', e.message));
const stop = () => { watch.stop(); process.exit(0); }; process.on('SIGTERM', stop); process.on('SIGINT', stop);
