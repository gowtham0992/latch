// Puts the made-up family calendar (calendar-server/events/*.ics) on the CalDAV server, replacing
// whatever the collection held. Used by the CalDAV takes and checks.
//   node bench/caldav-seed.mjs [server] [collection]
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export async function seedCalendar(server = 'http://127.0.0.1:8714', collection = '/mum/family/') {
  const dir = fileURLToPath(new URL('../calendar-server/events/', import.meta.url));
  const owner = collection.split('/').filter(Boolean)[0];
  await fetch(`${server}/${owner}/`, { method: 'MKCOL' });   // 201, or 405 if it exists
  await fetch(server + collection, { method: 'DELETE' });
  const made = await fetch(server + collection, { method: 'MKCALENDAR' });
  if (made.status !== 201) throw new Error(`could not make the calendar: ${made.status}`);
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.ics')).sort()) {
    const r = await fetch(server + collection + f, { method: 'PUT', headers: { 'content-type': 'text/calendar' }, body: readFileSync(dir + f) });
    if (r.status !== 201) throw new Error(`could not put ${f}: ${r.status}`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await seedCalendar(process.argv[2], process.argv[3]);
  console.log('calendar seeded');
}
