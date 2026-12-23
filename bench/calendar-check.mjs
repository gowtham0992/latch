// Checks the Google calendar connection: lists what the assistant would see, and says how long
// Google took. Changes nothing.   node bench/calendar-check.mjs
import { calendarConfig, googleCalendar } from '../latch/google-calendar.mjs';

const cfg = calendarConfig(new URL('..', import.meta.url).pathname);
if (!cfg) { console.error('No calendar is set up. See SETUP.md, "A real Google calendar".'); process.exit(1); }
const began = Date.now();
try {
  const events = await googleCalendar(cfg).list();
  console.log(`Google answered in ${((Date.now() - began) / 1000).toFixed(1)} s with ${events.length} event${events.length === 1 ? '' : 's'}:`);
  for (const e of events) console.log(`  ${e.start.replace('T', ' ')}  ${e.title}  (${e.id})`);
} catch (e) { console.error(`Not working yet: ${e.message}`); process.exit(1); }
