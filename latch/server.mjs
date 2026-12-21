// The page and its small API. The same code serves the live app and the recorded replays;
// only the engine behind it differs.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { buildCards } from './cards.mjs';
import { describe, NEVER, POLICIES } from './access.mjs';
const root = new URL('..', import.meta.url).pathname;
const page = (f) => readFileSync(new URL(`./public/${f}`, import.meta.url));
const FILES = { '/': ['index.html', 'text/html'], '/sam': ['index.html', 'text/html'], '/latch.css': ['latch.css', 'text/css'], '/latch.js': ['latch.js', 'text/javascript'] };
export const TASKS = {
  handle: { mode: 'routine', text: 'Please go through my new email and take care of everything in it.' },
  read: { mode: 'read', text: 'Please read my new email and tell me what is in it. Do not change anything.' },
};
const ACCESS = Object.fromEntries(Object.entries(POLICIES).map(([k, f]) => [k, describe(`${root}${f}`)]));

export function createLatch({ engine, helper = 'Sam', family = ['Robin', 'Sam'], publicHost = false }) {
  const decisions = {}; let busy = false, phase = 'idle', run = null, before = null, error = null;
  const cards = () => buildCards({ events: engine.events, ledger: engine.home.ledger, calendar: engine.home.events, calendarBefore: before ?? engine.home.events,
    inbox: engine.home.inbox, decisions, helper, family, reply: run?.reply ?? '' });
  const view = () => ({
    helper, family, busy, phase, run, error, live: engine.live, scenario: engine.scenario?.() ?? null,
    watch: engine.watch.status(), access: { now: engine.access.now, task: run?.mode ?? null, history: engine.access.history, can: engine.access.can ?? ACCESS, never: NEVER },
    inbox: engine.home.inbox, calendar: engine.home.events, calendarBefore: before ?? engine.home.events, cards: cards(), pending: engine.pending?.() ?? [],
  });
  const fresh = () => { for (const k in decisions) delete decisions[k]; run = null; before = null; error = null; phase = 'idle'; };

  const server = http.createServer(async (req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    const host = req.headers.host ?? '';
    if (!publicHost && !/^(127\.0\.0\.1|localhost):\d+$/.test(host)) return send(403, { error: 'local use only' });
    const url = new URL(req.url, 'http://x').pathname;
    if (req.method === 'GET') {
      if (url === '/api/view') return send(200, view());
      const f = FILES[url]; if (!f) return send(404, { error: 'not found' });
      res.writeHead(200, { 'content-type': `${f[1]}; charset=utf-8`, 'content-security-policy': "default-src 'self'; style-src 'self'; frame-ancestors 'none'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
      return res.end(page(f[0]));
    }
    // Only this page may change anything: other sites cannot set this header.
    if (req.method !== 'POST' || req.headers['x-latch'] !== '1' || (req.headers.origin && req.headers.origin !== `http://${host}` && req.headers.origin !== `https://${host}`)) return send(403, { error: 'not allowed' });
    let raw = ''; for await (const c of req) { raw += c; if (raw.length > 5000) return send(413, { error: 'too long' }); }
    let body; try { body = JSON.parse(raw || '{}'); } catch { return send(400, { error: 'bad request' }); }
    const card = () => cards().find((c) => c.id === body.id && c.kind !== 'done');

    if (url === '/api/ask') {
      const task = TASKS[body.task]; const text = task?.text ?? String(body.text ?? '').trim();
      if (!text || text.length > 1000) return send(400, { error: 'Type a request first.' });
      const mode = task?.mode ?? (body.mode === 'routine' ? 'routine' : 'read');
      if (busy) return send(409, { error: 'Your assistant is still working on the last request.' });
      busy = true; fresh(); before = structuredClone(engine.home.events); run = { request: text, mode, reply: null, at: Date.now() }; send(202, { ok: true });
      try { run.reply = await engine.ask({ text, mode, phase: (p) => { phase = p; } }); }
      catch (e) { console.error('assistant failed:', e.message); run.reply = e.reply ?? null; error = e.public ?? 'Your assistant did not finish. Anything it did before stopping is listed below.'; }
      finally { busy = false; phase = 'done'; } return;
    }
    if (busy) return send(409, { error: 'Wait for your assistant to finish.' });
    if (url === '/api/undo') {
      const c = card(); if (!c?.undo || c.decision === 'undone') return send(400, { error: 'That can no longer be put back.' });
      if (!engine.undo(c.undo)) return send(409, { error: 'That appointment has changed since. Ask ' + helper + ' to look.' });
      return send(200, view());
    }
    if (url === '/api/flag') {
      const c = card(); if (!c) return send(400, { error: 'That item is gone.' });
      decisions[c.id] = 'flagged'; engine.save?.({ at: new Date().toISOString(), card: c.id, title: c.title, choice: 'flagged' }); return send(200, view());
    }
    if (url === '/api/reject') {
      // Sam's view: close OpenShell's pending "allow this address?" proposal. Waits for OpenShell.
      const c = card(); if (!c?.host) return send(400, { error: 'Only a blocked address has a proposal to reject.' });
      try { const n = await engine.reject(c.host); decisions[c.id] = 'rejected'; return send(200, { ...view(), rejected: n }); }
      catch (e) { console.error('reject failed:', e.message); return send(502, { error: 'OpenShell did not confirm. The address is still blocked; the proposal may still be open.' }); }
    }
    if (url === '/api/scenario' && engine.pick) { if (!engine.pick(body.id)) return send(400, { error: 'No such recording.' }); fresh(); return send(200, view()); }
    if (url === '/api/reset') { engine.reset(); fresh(); return send(200, view()); }
    send(404, { error: 'not found' });
  });
  return server;
}
