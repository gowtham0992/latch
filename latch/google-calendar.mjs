// The home service's calendar, on a real Google calendar, through the small script in
// google-calendar.gs. The sandbox never talks to Google: it asks the home service, on the same
// routes as before, so the OpenShell policies don't change. The script's address and key stay on
// this computer.
//
// Set up: .openshell/calendar.json { "url": "https://script.google.com/macros/s/.../exec" } and the
// key in .openshell/calendar.key.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';

export function calendarConfig(root) {
  const f = `${root}.openshell/calendar.json`, k = `${root}.openshell/calendar.key`;
  if (!existsSync(f) || !existsSync(k)) return null;
  const { url } = JSON.parse(readFileSync(f, 'utf8')), key = readFileSync(k, 'utf8').trim();
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url ?? '')) throw new Error('calendar.json needs the web app address from script.google.com');
  if (key.length < 32) throw new Error('.openshell/calendar.key is too short');
  return { url, key };
}

// Google's event ids are long and hold characters a policy path shouldn't, so the assistant gets a
// short readable one: words from the title and a few characters of the id's hash.
export const shortId = (ev) => `${String(ev.title).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24).replace(/-$/, '') || 'event'}-${createHash('sha256').update(String(ev.id)).digest('hex').slice(0, 6)}`;

export function googleCalendar({ url, key, fetch: get = fetch, timeoutMs = 25_000 }) {
  const ids = new Map();   // short id -> Google's id
  const ask = async (q) => {
    const r = await get(url, { method: 'POST', body: JSON.stringify({ ...q, key }), headers: { 'content-type': 'text/plain' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text(); let j;
    try { j = JSON.parse(text); } catch { throw new Error(`Google answered ${r.status}, not with the calendar`); }   // never echo the page: it can hold the address
    if (j.error) throw new Error(j.error);
    return j;
  };
  const list = async () => (await ask({ action: 'list' })).events.map((ev) => { const id = shortId(ev); ids.set(id, ev.id); return { id, title: ev.title, start: ev.start }; });
  const move = async (id, from, to) => {
    if (!ids.has(id)) await list();
    if (!ids.has(id)) throw new Error('no such event');
    const { event } = await ask({ action: 'move', id: ids.get(id), from, to });
    if (event.start !== to) throw new Error('Google did not move the event');
    return { id, title: event.title, start: event.start };
  };
  return { list, move };
}
