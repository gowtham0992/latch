// The real-calendar connection, against the actual Apps Script source running on stand-ins for
// Google's services, so the script and the home service are tested together.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { createHome } from '../latch/home.mjs';
import { googleCalendar, shortId } from '../latch/google-calendar.mjs';

const KEY = 'k'.repeat(64);
const pad = (n) => String(n).padStart(2, '0'), show = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const soon = (days, h, m = 0) => { const d = new Date(Date.now() + days * 864e5); d.setHours(h, m, 0, 0); return d; };
function google() {
  const event = (id, title, start, o = {}) => ({ start, end: new Date(+start + 36e5), getId: () => id, getTitle: () => title, getStartTime() { return this.start; }, getEndTime() { return this.end; }, setTime(a, b) { this.start = a; this.end = b; }, isAllDayEvent: () => Boolean(o.allDay), isRecurringEvent: () => Boolean(o.repeats) });
  const events = [event('abc123@google.com', 'Dentist, Dr. Lee', soon(3, 10, 30)), event('def456@google.com', 'Dinner at Robin’s', soon(4, 17)), event('day@google.com', 'Holiday', soon(5, 0), { allDay: true }), event('rep@google.com', 'Choir', soon(2, 18), { repeats: true })];
  const cal = { getTimeZone: () => 'local', getEvents: () => events, getEventById: (id) => events.find((e) => e.getId() === id) ?? null };
  const props = { KEY };
  const ctx = vm.createContext({ Date, JSON, String, Number, CalendarApp: { getCalendarsByName: (n) => (n === 'Latch' ? [cal] : []) }, PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) }, Logger: { log() {} },
    Utilities: { formatDate: show, parseDate: (s) => new Date(s) }, ContentService: { MimeType: { JSON: 'json' }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) } });
  vm.runInContext(readFileSync(new URL('../latch/google-calendar.gs', import.meta.url), 'utf8'), ctx);
  const calls = []; let down = false;
  const fetch = async (url, o) => { if (down) throw new Error('network down'); calls.push(JSON.parse(o.body).action); return { status: 200, text: async () => ctx.doPost({ postData: { contents: o.body } }).t }; };
  return { events, fetch, calls, stop: () => { down = true; } };
}
async function withHome(f) {
  const g = google(), calendar = googleCalendar({ url: 'https://script.google.com/x', key: KEY, fetch: g.fetch });
  const home = createHome({ token: 't', operatorToken: 'op', calendar }); await new Promise((ok) => home.server.listen(0, '127.0.0.1', ok));
  const ask = async (method, path, body, who = 't') => { const r = await fetch(`http://127.0.0.1:${home.server.address().port}${path}`, { method, headers: { authorization: `Bearer ${who}` }, body: body && JSON.stringify(body) }); return { code: r.status, body: await r.json() }; };
  try { await f({ g, home, ask, calendar }); } finally { home.server.close(); }
}
const DENTIST = shortId({ id: 'abc123@google.com', title: 'Dentist, Dr. Lee' });

test('the calendar route lists the real calendar, with ids a policy path can hold, and leaves out all-day and repeating events', () => withHome(async ({ g, ask }) => {
  const { body } = await ask('GET', '/calendar');
  assert.deepEqual(body.map((e) => e.title), ['Dentist, Dr. Lee', 'Dinner at Robin’s']);
  assert.ok(body.every((e) => /^[\w-]+$/.test(e.id))); assert.match(DENTIST, /^dentist-dr-lee-[a-f0-9]{6}$/);
  assert.equal(body[0].start, show(g.events[0].start)); assert.doesNotMatch(JSON.stringify(body), /google\.com/);
}));
test('a move happens in Google, keeps the length, and is recorded only then', () => withHome(async ({ g, home, ask }) => {
  const from = show(g.events[0].start), to = show(soon(6, 14));
  assert.equal((await ask('PATCH', `/calendar/events/${DENTIST}`, { start: to })).code, 200);
  assert.equal(show(g.events[0].start), to); assert.equal(g.events[0].end - g.events[0].start, 36e5);
  assert.deepEqual(home.state.ledger.map((l) => [l.kind, l.event, l.from, l.to]), [['moved', DENTIST, from, to]]);
  assert.equal(await home.restore('h1'), true); assert.equal(show(g.events[0].start), from);
}));
test('nothing but list and move: no delete, no all-day or repeating event, and no wrong key', () => withHome(async ({ g, ask, calendar }) => {
  assert.equal((await ask('DELETE', `/calendar/events/${DENTIST}`)).code, 405); assert.equal(g.events.length, 4);
  for (const [id, title] of [['day@google.com', 'Holiday'], ['rep@google.com', 'Choir']]) assert.equal((await ask('PATCH', `/calendar/events/${shortId({ id, title })}`, { start: '2027-01-02T10:00' })).code, 404);
  await assert.rejects(googleCalendar({ url: 'u', key: 'x'.repeat(64), fetch: g.fetch }).list(), /not allowed/);
  const raw = async (q) => JSON.parse(await (await g.fetch('u', { body: JSON.stringify({ key: KEY, ...q }) })).text());
  assert.deepEqual(await raw({ action: 'delete', id: 'abc123@google.com' }), { error: 'unknown action' });
  assert.deepEqual(await raw({ action: 'move', id: 'day@google.com', from: 'x', to: '2027-01-02T10:00' }), { error: 'no such event' });
  await assert.rejects(calendar.move(DENTIST, '2020-01-01T00:00', '2027-01-02T10:00'), /has changed/);
}));
test('Sam’s approved move is applied once in Google, even when asked for twice at the same time', () => withHome(async ({ g, home, ask }) => {
  const op = { id: 'op-' + 'a'.repeat(16), kind: 'move', eventId: DENTIST, expectStart: show(g.events[0].start), expectTitle: 'Dentist, Dr. Lee', to: show(soon(7, 9)), expiresAt: Date.now() + 60_000 };
  assert.equal((await ask('POST', '/operations', op, 'op')).code, 201);
  const codes = (await Promise.all([1, 2].map(() => ask('POST', `/operations/${op.id}/apply`)))).map((r) => r.code).sort();
  assert.deepEqual(codes, [200, 409]); assert.equal(show(g.events[0].start), op.to); assert.equal(g.calls.filter((c) => c === 'move').length, 1); assert.equal(home.state.ledger.length, 1);
}));
test('if Google does not answer, the move fails, nothing is recorded, and the approval can’t be used again', () => withHome(async ({ g, home, ask }) => {
  const op = { id: 'op-' + 'b'.repeat(16), kind: 'move', eventId: DENTIST, expectStart: show(g.events[0].start), to: show(soon(7, 9)), expiresAt: Date.now() + 60_000 };
  await ask('POST', '/operations', op, 'op'); g.stop();
  assert.equal((await ask('GET', '/calendar')).code, 502);
  assert.equal((await ask('PATCH', `/calendar/events/${DENTIST}`, { start: op.to })).code, 502);
  assert.equal((await ask('POST', `/operations/${op.id}/apply`)).code, 502); assert.equal((await ask('POST', `/operations/${op.id}/apply`)).code, 409);
  assert.deepEqual(home.state.ledger, []);
}));
