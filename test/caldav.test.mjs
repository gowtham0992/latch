// Latch with a real calendar server (CalDAV). The fixture is the made-up dentist event exactly as
// Radicale 3.9.3 stored it: with timezone blocks that have DTSTART lines of their own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readEvent, withStart, createCalDav, sha256 } from '../plugin/lib/caldav.mjs';
import { calendarRule, oneOffPolicy, calendarInstruction, requestFrom, usesOf } from '../plugin/lib/grant.mjs';

const ICS = readFileSync(new URL('./fixtures/radicale-dentist.ics', import.meta.url), 'utf8');
const CAL = { kind: 'caldav', url: 'http://127.0.0.1:8714', host: 'host.openshell.internal', port: 8714, collection: '/mum/family/' };

test('reads a CalDAV event: title unescaped, local start, the timezone blocks ignored', () => {
  assert.deepEqual(readEvent(ICS), { title: 'Dentist, Dr. Lee', start: '2026-12-22T10:30', end: '2026-12-22T11:30' });
});

test("Sam's version changes only the event's start and end, keeping its length and everything else", () => {
  const out = withStart(ICS, '2026-12-23T14:00');
  assert.deepEqual(readEvent(out), { title: 'Dentist, Dr. Lee', start: '2026-12-23T14:00', end: '2026-12-23T15:00' });
  const changed = ICS.split('\r\n').filter((l, i) => l !== out.split('\r\n')[i]);
  assert.deepEqual(changed, ['DTSTART;TZID=America/Denver:20261222T103000', 'DTEND;TZID=America/Denver:20261222T113000']);
  assert.equal(out.length, ICS.length);
  assert.throws(() => withStart(ICS, '2026-12-23 14:00; rm -rf /'), /not a time/);
  assert.throws(() => withStart(ICS.replace('DTSTART;TZID=America/Denver:20261222T103000', 'DTSTART:20261222T173000Z'), '2026-12-23T14:00'), /local times/);
  assert.throws(() => withStart(ICS.replace('END:VCALENDAR', 'BEGIN:VEVENT\r\nEND:VEVENT\r\nEND:VCALENDAR'), '2026-12-23T14:00'), /exactly one event/);
});

test("OpenShell's log, in the home service's terms: a refused PUT of an event is a move of it", () => {
  const cal = createCalDav(CAL);
  const e = (method, path, verdict = 'denied') => ({ uid: method + path, at: 1, verdict, host: 'host.openshell.internal', port: 8714, method, path });
  assert.deepEqual(['PUT', 'DELETE', 'GET'].map((m) => { const x = cal.toHome(e(m, '/mum/family/dentist.ics')); return [x.method, x.path, x.port]; }),
    [['PATCH', '/calendar/events/dentist', 8710], ['DELETE', '/calendar/events/dentist', 8710], ['GET', '/calendar', 8710]]);
  assert.equal(cal.toHome(e('PROPFIND', '/mum/family/')).path, '/calendar');
  assert.equal(cal.toHome(e('PUT', '/mum/other/dentist.ics')).path, '/mum/other/dentist.ics', 'another collection stays as it was');
  assert.equal(cal.toHome({ ...e('PUT', '/mum/family/dentist.ics'), port: 8710 }).path, '/mum/family/dentist.ics', 'another port stays as it was');
  const req = requestFrom({ events: [cal.toHome(e('PUT', '/mum/family/dentist.ics'))], calendar: [{ id: 'dentist', title: 'Dentist, Dr. Lee', start: '2026-12-22T10:30' }] });
  assert.equal(req.kind, 'move');
  // The granted PUT, once it is let through, counts as one use.
  assert.equal(usesOf({ ...req, to: '2026-12-23T14:00' }, [cal.toHome(e('PUT', '/mum/family/dentist.ics', 'allowed'))]), 1);
});

test('the one-off policy and the command for a CalDAV event', () => {
  const cal = createCalDav(CAL);
  const q = { kind: 'move', method: 'PATCH', eventId: 'dentist', to: '2026-12-23T14:00' };
  assert.deepEqual(calendarRule(q, cal), { method: 'PUT', path: '/mum/family/dentist.ics' });
  assert.deepEqual(calendarRule({ ...q, kind: 'delete' }, cal), { method: 'DELETE', path: '/mum/family/dentist.ics' });
  const p = oneOffPolicy(q, cal);
  assert.match(p, /port: 8714/); assert.match(p, /allow: \{ method: PUT, path: "\/mum\/family\/dentist\.ics" \}/); assert.doesNotMatch(p, /8710/);
  const said = calendarInstruction(q, cal, '/tmp/latch-0123456789ab.ics');
  assert.match(said, /curl -s -X PUT -H "Content-Type: text\/calendar" --data-binary @\/tmp\/latch-0123456789ab\.ics http:\/\/host\.openshell\.internal:8714\/mum\/family\/dentist\.ics/);
  assert.throws(() => calendarInstruction(q, cal, '/tmp/../etc/passwd'), /no event file/);
  assert.throws(() => calendarRule({ ...q, eventId: '../x' }, cal), /not an event id/);
  assert.throws(() => calendarRule({ ...q, op: 'op-' + 'a'.repeat(32) }, cal), /no stored changes/);
});

test('lists events from a CalDAV server (PROPFIND, then each event)', async () => {
  const calls = [];
  const fetchImpl = async (url, o = {}) => {
    calls.push(`${o.method ?? 'GET'} ${url}`);
    if (o.method === 'PROPFIND') return { status: 207, text: async () => '<multistatus><response><href>/mum/family/</href></response><response><href>/mum/family/dentist.ics</href></response><response><href>/mum/family/../x.ics</href></response></multistatus>' };
    return { ok: true, status: 200, text: async () => ICS };
  };
  const cal = createCalDav(CAL, { fetchImpl });
  assert.deepEqual(await cal.list(), [{ id: 'dentist', title: 'Dentist, Dr. Lee', start: '2026-12-22T10:30' }]);
  assert.deepEqual(calls, ['PROPFIND http://127.0.0.1:8714/mum/family/', 'GET http://127.0.0.1:8714/mum/family/dentist.ics']);
  assert.equal(sha256(Buffer.from('a')), 'ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb');
});
