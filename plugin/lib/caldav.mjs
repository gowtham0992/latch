// A real calendar server instead of the home service's calendar: CalDAV (tested with Radicale).
// Config (Latch's `calendar` setting):
//   { kind: 'caldav', url: 'http://127.0.0.1:8714',        where Latch itself reads the calendar
//     host: 'host.openshell.internal', port: 8714,           where the sandbox reaches it
//     collection: '/mum/family/' }
// Each event is one file, <collection><id>.ics. Latch never lets the sandbox send anything it
// wrote: for Sam's change, Latch reads the event, writes Sam's version itself, and the one-off
// grant names those exact bytes by their SHA-256.
//
// The rest of Latch (Sam's question, receipts, the uses count) reads OpenShell's log in the home
// service's terms, so `toHome` translates a CalDAV request into them: PUT <id>.ics is a move of
// event <id>, DELETE is a delete, and a read of the collection is a read of the calendar. Only the
// log entry's form changes; its verdict, time and policy stay OpenShell's.
import { createHash } from 'node:crypto';
import { HOME_HOST, HOME_PORT, validStart } from './cards.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

// RFC 5545 text: unfold continuation lines, then unescape.
const unfold = (ics) => ics.replace(/\r?\n[ \t]/g, '');
const unescape = (v) => v.replace(/\\n/gi, ' ').replace(/\\([,;\\])/g, '$1');
// The VEVENT block, as [start, end) offsets in the original text. Timezones (VTIMEZONE) have their
// own DTSTART lines, which must not be touched.
function veventSpan(ics) {
  const a = ics.indexOf('BEGIN:VEVENT'), b = ics.indexOf('END:VEVENT', a);
  if (a < 0 || b < 0 || ics.indexOf('BEGIN:VEVENT', a + 1) >= 0) throw new Error('not exactly one event');
  return [a, b];
}
// "DTSTART;TZID=America/Denver:20261222T103000" -> { params: ';TZID=America/Denver', value }
const prop = (block, name) => {
  const m = new RegExp(`(?:^|\\r?\\n)${name}((?:;[^:\\r\\n]*)?):([^\\r\\n]*)`).exec(block);
  return m ? { params: m[1], value: m[2] } : null;
};
// Calendar times as Latch writes them ("2026-12-22T10:30"). Local (TZID or floating) times are
// taken as written; a UTC time (ending in Z) is shown in this computer's local time.
function toLocal(value) {
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)(Z?)$/.exec(value ?? '');
  if (!m) return null;
  if (!m[7]) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}`;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const fromLocal = (s) => `${s.slice(0, 4)}${s.slice(5, 7)}${s.slice(8, 10)}T${s.slice(11, 13)}${s.slice(14, 16)}00`;
const minutes = (s) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10), +s.slice(11, 13), +s.slice(14, 16)) / 60_000;

// One event file -> { title, start, end }.
export function readEvent(ics) {
  const text = unfold(String(ics));
  const [a, b] = veventSpan(text);
  const block = text.slice(a, b);
  const start = toLocal(prop(block, 'DTSTART')?.value), end = toLocal(prop(block, 'DTEND')?.value);
  return { title: unescape(prop(block, 'SUMMARY')?.value ?? ''), start, end };
}

// Sam's version: the same file with only the event's start and end moved (the length kept).
// Throws for a start time written in UTC, which Latch won't convert.
export function withStart(ics, to) {
  if (!validStart(to)) throw new Error('not a time Latch can write');
  const text = String(ics);
  const [a, b] = veventSpan(text);
  let block = text.slice(a, b);
  const s = prop(block, 'DTSTART'), e = prop(block, 'DTEND');
  if (!s || /Z$/.test(s.value) || (e && /Z$/.test(e.value))) throw new Error('Latch only moves events with local times');
  const from = toLocal(s.value);
  if (!from) throw new Error('the event has no time Latch can read');
  const swap = (name, p, value) => { block = block.replace(new RegExp(`((?:^|\\r?\\n)${name}${p.params.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:)[^\\r\\n]*`), `$1${value}`); };
  swap('DTSTART', s, fromLocal(to));
  if (e) {
    const len = minutes(toLocal(e.value)) - minutes(from);
    const endAt = new Date((minutes(to) + len) * 60_000).toISOString().slice(0, 16);
    swap('DTEND', e, fromLocal(endAt));
  }
  return text.slice(0, a) + block + text.slice(b);
}

export const sha256 = (bytes) => createHash('sha256').update(Buffer.from(bytes)).digest('hex');

export function createCalDav(c, { fetchImpl = fetch } = {}) {
  const collection = String(c.collection ?? '');
  if (!/^\/[\w/-]*\/$/.test(collection)) throw new Error('calendar collection must be a path ending in /');
  const port = Number(c.port), host = String(c.host ?? HOME_HOST).toLowerCase(), url = String(c.url ?? '').replace(/\/$/, '');
  if (!url || !Number.isInteger(port)) throw new Error('calendar needs url and port');
  const pathOf = (id) => { if (!ID.test(id)) throw new Error('not an event id'); return `${collection}${id}.ics`; };
  const get = async (path) => {
    const r = await fetchImpl(url + path, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`calendar server said ${r.status}`);
    return r.text();
  };
  return {
    host, port, collection, pathOf,
    // [{ id, title, start }], as the home service gives them.
    async list() {
      const r = await fetchImpl(url + collection, { method: 'PROPFIND', headers: { depth: '1' }, signal: AbortSignal.timeout(5000) });
      if (r.status !== 207) throw new Error(`calendar server said ${r.status}`);
      const ids = [...(await r.text()).matchAll(/<(?:\w+:)?href>([^<]+)<\/(?:\w+:)?href>/g)].map((m) => decodeURIComponent(m[1]))
        .filter((h) => h.startsWith(collection) && h.endsWith('.ics')).map((h) => h.slice(collection.length, -4)).filter((id) => ID.test(id));
      const out = [];
      for (const id of [...new Set(ids)]) { const ev = readEvent(await get(pathOf(id))); out.push({ id, title: ev.title, start: ev.start }); }
      return out;
    },
    // The event file as the server has it now.
    file: (id) => get(pathOf(id)),
    // OpenShell's log entry in the home service's terms, or as it was.
    toHome(e) {
      if (!e || e.host !== host || e.port !== port || !e.path?.startsWith(collection)) return e;
      const rest = e.path.slice(collection.length);
      const caldav = { method: e.method, path: e.path };
      if (rest === '' && ['GET', 'PROPFIND', 'REPORT'].includes(e.method)) return { ...e, host: HOME_HOST, port: HOME_PORT, method: 'GET', path: '/calendar', caldav };
      const m = /^([a-z0-9][a-z0-9-]{0,40})\.ics$/.exec(rest);
      if (!m) return e;
      const method = { PUT: 'PATCH', DELETE: 'DELETE', GET: 'GET' }[e.method];
      if (!method) return e;
      return { ...e, host: HOME_HOST, port: HOME_PORT, method, path: method === 'GET' ? '/calendar' : `/calendar/events/${m[1]}`, caldav };
    },
  };
}
