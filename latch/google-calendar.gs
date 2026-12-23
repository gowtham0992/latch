// Latch's door to one Google calendar. Paste this into a new project at script.google.com, signed in
// as the calendar's owner, then see SETUP.md, "A real Google calendar".
//
// Asked from outside, it does two things, on the one calendar named below: list the coming events,
// and move one. It won't create, delete, invite, or show any other calendar, whatever it is asked.
// Google's permission screen covers all your calendars, because Apps Script has no smaller one for
// moving events; the limit is this code, so use a test account or read it first. The key is made by
// `setUp` and kept in this script's own properties; only Latch on your computer is given it.
var CALENDAR = 'Latch';
var DAYS = 45;

function setUp() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('KEY')) p.setProperty('KEY', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  if (!CalendarApp.getCalendarsByName(CALENDAR).length) CalendarApp.createCalendar(CALENDAR);
  Logger.log('Key, for .openshell/calendar.key: ' + p.getProperty('KEY'));
}

// Optional, run by hand: the two events our own test uses.
function exampleEvents() {
  var cal = CalendarApp.getCalendarsByName(CALENDAR)[0], at = function (s) { return Utilities.parseDate(s, cal.getTimeZone(), "yyyy-MM-dd'T'HH:mm"); };
  cal.createEvent('Dentist, Dr. Lee', at('2026-12-29T10:30'), at('2026-12-29T11:15'));
  cal.createEvent("Christmas Eve dinner at Robin's", at('2026-12-24T17:00'), at('2026-12-24T20:00'));
}

function doPost(e) {
  var out;
  try {
    var q = JSON.parse(e.postData.contents), key = PropertiesService.getScriptProperties().getProperty('KEY');
    if (!key || q.key !== key) out = { error: 'not allowed' };
    else out = run(q);
  } catch (err) { out = { error: String(err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function run(q) {
  var cals = CalendarApp.getCalendarsByName(CALENDAR);
  if (cals.length !== 1) return { error: 'expected one calendar called ' + CALENDAR };
  var cal = cals[0], tz = cal.getTimeZone(), now = new Date();
  var show = function (ev) { return { id: ev.getId(), title: ev.getTitle(), start: Utilities.formatDate(ev.getStartTime(), tz, "yyyy-MM-dd'T'HH:mm") }; };
  if (q.action === 'list') {
    var evs = cal.getEvents(new Date(now.getTime() - 864e5), new Date(now.getTime() + DAYS * 864e5));
    return { events: evs.filter(function (x) { return !x.isAllDayEvent() && !x.isRecurringEvent(); }).slice(0, 50).map(show) };
  }
  if (q.action === 'move') {
    var ev = cal.getEventById(String(q.id));
    if (!ev || ev.isAllDayEvent() || ev.isRecurringEvent()) return { error: 'no such event' };
    if (show(ev).start !== q.from) return { error: 'the event has changed' };
    var start = Utilities.parseDate(String(q.to), tz, "yyyy-MM-dd'T'HH:mm"), length = ev.getEndTime().getTime() - ev.getStartTime().getTime();
    ev.setTime(start, new Date(start.getTime() + length));
    return { event: show(cal.getEventById(String(q.id))) };
  }
  return { error: 'unknown action' };
}
