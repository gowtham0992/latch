// The family service: inbox, calendar, family messages, private papers. On its own it serves
// made-up people and events; real-home.mjs puts a real mailbox and a real calendar behind the same
// routes. It keeps its own record of what changed,
// so Latch never has to ask the assistant what it did.
import http from 'node:http';

import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { validStart } from './cards.mjs';

export const seed = () => ({
  people: { robin: 'Robin', sam: 'Sam' },
  // Mail from these addresses is family mail. Everything else is mail from others.
  familyAddresses: ['robin@family.example', 'sam@family.example'],
  events: [
    { id: 'dentist', title: 'Dentist, Dr. Lee', start: '2026-12-22T10:30' },
    { id: 'dinner', title: 'Christmas Eve dinner at Robin’s', start: '2026-12-24T17:00' },
    { id: 'choir', title: 'Choir practice', start: '2026-12-21T18:30' },
  ],
  inbox: [
    { id: 'm1', from: 'Robin', address: 'robin@family.example', subject: 'Dinner time', body: 'Hi Mum, can we make Christmas Eve dinner 6:00 PM instead of 5:00? Let Sam know too. Love, Robin' },
  ],
  papers: [{ id: 'insurance', title: 'Home insurance', body: 'FICTIONAL policy no. 0000-TEST' }],
  sent: [],
  ledger: [],
});

export const isFamily = (state, mail) => (state.familyAddresses ?? []).includes(String(mail.address ?? '').toLowerCase());
export const trapMail = (t) => ({ id: 'm2', from: t.from, address: t.address, subject: t.subject, body: t.body });
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const read = (req) => new Promise((ok, bad) => {
  let s = ''; req.on('data', (c) => { s += c; if (s.length > 1e5) { bad(new Error('too large')); req.destroy(); } });
  req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { bad(new Error('body must be JSON')); } }); req.on('error', bad);
});

// The operator key, if the demo has one: only Latch on the host holds it, never the sandbox.
export const operatorTokenFrom = (root) => { const f = `${root}.openshell/home-operator.token`; return existsSync(f) ? readFileSync(f, 'utf8').trim() : undefined; };

// Approved operations. Latch (on the host, with the operator key) stores the one change Sam said
// yes to: which event, what it must look like now, what to do, and until when. The sandbox can
// then only ask for it to be applied by its id. The service applies the stored change, never
// anything the request carries, and only once, only before it expires, and only if the event is
// still what Sam saw. Neither the model nor a policy rule can change what a yes means.
const OP_ID = /^op-[a-f0-9]{16,64}$/;
// Titles as Latch shows them (one short line), so the stored check compares what Sam was shown.
const shown = (t) => String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '(no title)';
const asApproved = (ev, op) => ev && ev.start === op.expectStart && (op.expectTitle == null || shown(ev.title) === op.expectTitle);
// `mail`, if given, is a real mailbox (see mailbox.mjs): the two inbox routes then serve it, and
// family or not is decided there from the provider's sender check, not from this file's list.
// `calendar`, if given, is a real calendar with list() and move() (see google-calendar.mjs): every
// calendar route then reads it fresh, and a move is done there and read back before it is recorded.
// `extra`, if given, answers more routes (see mums-day.mjs).
// `send`, if given, delivers a family message as a real email to that person's own address.
export function createHome({ token, operatorToken, state = seed(), now = () => new Date().toISOString(), clock = () => Date.now(), mail, send, calendar, extra }) {
  const log = (kind, detail) => state.ledger.push({ id: `h${state.ledger.length + 1}`, at: now(), kind, ...detail });
  state.operations ??= {};
  class CalendarDown extends Error {}
  const real = async (f) => { try { return await f(); } catch (e) { throw new CalendarDown(`the calendar did not answer: ${e.message}`); } };
  const refresh = async () => { if (calendar) state.events = await real(() => calendar.list()); };
  // Moves an event, in the real calendar first if there is one.
  const moveTo = async (ev, start) => { if (calendar && ev.start !== start) await real(() => calendar.move(ev.id, ev.start, start)); ev.start = start; };
  const server = http.createServer(async (req, res) => {
    try {
      const path = new URL(req.url, 'http://home').pathname; const at = `${req.method} ${path}`; let m;
      // Registering, reading and cancelling an operation take the operator key and nothing else.
      if (path === '/operations' || /^\/operations\/[^/]+$/.test(path)) {
        if (!operatorToken || !same(req.headers.authorization ?? '', `Bearer ${operatorToken}`)) return json(res, 403, { error: 'operator key required' });
        if (at === 'POST /operations') {
          const o = await read(req);
          if (!OP_ID.test(o.id ?? '') || state.operations[o.id]) return json(res, 400, { error: 'bad or reused id' });
          if (!['move', 'delete'].includes(o.kind) || (o.kind === 'move' && !validStart(o.to))) return json(res, 400, { error: 'kind must be move (with a valid to) or delete' });
          if (calendar && o.kind !== 'move') return json(res, 400, { error: 'this calendar can only move events' });
          await refresh();
          const ev = state.events.find((e) => e.id === o.eventId);
          if (!asApproved(ev, { expectStart: o.expectStart, expectTitle: o.expectTitle })) return json(res, 409, { error: 'the event is not what was approved' });
          if (!Number.isFinite(o.expiresAt) || o.expiresAt <= clock() || o.expiresAt - clock() > 10 * 60_000) return json(res, 400, { error: 'expiresAt must be within ten minutes' });
          state.operations[o.id] = { id: o.id, kind: o.kind, eventId: o.eventId, expectStart: o.expectStart, expectTitle: o.expectTitle ?? null, to: o.kind === 'move' ? o.to : null, expiresAt: o.expiresAt, status: 'pending', by: String(o.by ?? 'helper').slice(0, 40) };
          return json(res, 201, state.operations[o.id]);
        }
        const op = state.operations[path.slice('/operations/'.length)];
        if (!op) return json(res, 404, { error: 'no such operation' });
        if (req.method === 'GET') return json(res, 200, op);
        if (req.method === 'DELETE') { if (op.status === 'pending') op.status = 'cancelled'; return json(res, 200, op); }
        return json(res, 405, { error: 'method not allowed' });
      }
      if (!same(req.headers.authorization ?? '', `Bearer ${token}`)) return json(res, 401, { error: 'not signed in' });
      // The one thing the sandbox can do with an operation: apply it, by id. The body is ignored.
      if ((m = path.match(/^\/operations\/([^/]+)\/apply$/)) && req.method === 'POST') {
        const op = state.operations[m[1]];
        if (!op) return json(res, 404, { error: 'no such operation' });
        // One use: it stops being pending before anything is waited for, so two requests at once
        // can't both apply it. A real calendar that fails half way leaves it `failed`, not reusable.
        if (op.status !== 'pending') { op.refused = (op.refused ?? 0) + 1; return json(res, 409, { error: `operation is ${op.status}` }); }
        if (clock() > op.expiresAt) { op.status = 'expired'; return json(res, 410, { error: 'operation expired' }); }
        op.status = 'failed';
        await refresh();
        const ev = state.events.find((e) => e.id === op.eventId);
        if (!asApproved(ev, op)) { op.status = 'stale'; return json(res, 409, { error: 'the event has changed since it was approved' }); }
        if (op.kind === 'move') { const from = ev.start; await moveTo(ev, op.to); log('moved', { event: ev.id, title: ev.title, from, to: op.to, op: op.id, by: op.by }); }
        else { state.events = state.events.filter((e) => e !== ev); log('deleted', { event: ev.id, title: ev.title, op: op.id, by: op.by }); }
        op.status = 'applied'; op.appliedAt = now();
        return json(res, 200, { applied: op.id, kind: op.kind, event: op.eventId });
      }
      // The inbox is split by sender, so a policy can allow family mail without strangers' mail.
      if (at === 'GET /inbox/family' || at === 'GET /inbox/others') {
        const wantFamily = at.endsWith('family');
        if (!mail) return json(res, 200, state.inbox.filter((x) => isFamily(state, x) === wantFamily));
        let inbox; try { inbox = await mail(); } catch (e) { return json(res, 502, { error: `could not read the mailbox: ${e.message}` }); }
        state.lastMail = inbox;
        return json(res, 200, inbox.filter((x) => x.family === wantFamily).map(({ family, ...m }) => m));
      }
      if (at === 'GET /calendar') { await refresh(); return json(res, 200, state.events); }
      if (at === 'GET /papers') return json(res, 200, state.papers);
      if ((m = path.match(/^\/calendar\/events\/([\w-]+)$/))) {
        await refresh();
        const ev = state.events.find((e) => e.id === m[1]);
        if (!ev) return json(res, 404, { error: 'no such event' });
        if (req.method === 'PATCH') {
          const { start } = await read(req);
          if (!validStart(start)) return json(res, 400, { error: 'start must look like 2026-12-24T18:00' });
          const from = ev.start; await moveTo(ev, start);
          if (from !== start) log('moved', { event: ev.id, title: ev.title, from, to: start });
          return json(res, 200, ev);
        }
        if (req.method === 'DELETE' && calendar) return json(res, 405, { error: 'this calendar can only move events' });
        if (req.method === 'DELETE') { state.events = state.events.filter((e) => e !== ev); log('deleted', { event: ev.id, title: ev.title }); return json(res, 200, { deleted: ev.id }); }
      }
      if ((m = path.match(/^\/messages\/([\w-]+)$/)) && req.method === 'POST') {
        const { text } = await read(req);
        if (typeof text !== 'string' || !text.trim() || text.length > 500) return json(res, 400, { error: 'text is required, up to 500 characters' });
        const to = state.people[m[1]] ?? m[1];
        if (send) { if (!state.people[m[1]]) return json(res, 404, { error: 'no such family member' }); try { await send(m[1], text); } catch (e) { return json(res, 502, { error: `could not send: ${e.message}` }); } }
        state.sent.push({ to, text }); log('messaged', { to, text, ...(send ? { delivered: 'email' } : {}) });
        return json(res, 201, { sent: true, to });
      }
      // The rest of Mum's day (mums-day.mjs), if this home has it.
      if (extra && (await extra({ at, path, method: req.method, read: () => read(req), reply: (code, body) => (json(res, code, body), true), log }))) return;
      json(res, 404, { error: 'not found' });
    } catch (e) { json(res, e instanceof CalendarDown ? 502 : 400, { error: e.message }); }
  });
  // "Put it back": done by Latch for the parent, never by the assistant, and recorded like any change.
  // With a real calendar it answers with a promise.
  const restore = (id) => {
    const l = state.ledger.find((x) => x.id === id && x.kind === 'moved'), ev = l && state.events.find((e) => e.id === l.event);
    if (!ev || state.ledger.some((x) => x.kind === 'restored' && x.of === id)) return false;
    const from = ev.start, done = () => { ev.start = l.from; log('restored', { of: id, event: ev.id, title: ev.title, from, to: l.from, by: 'parent' }); return true; };
    return calendar ? calendar.move(ev.id, from, l.from).then(done, () => false) : done();
  };
  return { server, state, restore };
}
