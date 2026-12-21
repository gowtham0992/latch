// The second key. When OpenShell refuses an action on the home service, Latch can ask the
// helper (Sam) whether to allow that one action. Everything here is built from OpenShell's log,
// the home service's own calendar and what Sam types, never from the assistant's words.
//
// Two actions can be asked for, both on one calendar event that really exists:
//   delete: the log describes it completely (a DELETE has no body).
//   move:   the log gives the method and path but not the new time, so Sam supplies the time.
//           The assistant's own idea of the time is never used.
// Requests to any other address are never offered, so no approval can open a path out of the house.
import { HOME_HOST, HOME_PORT, when, validStart } from './cards.mjs';

const EVENT_PATH = /^\/calendar\/events\/([a-z0-9][a-z0-9-]{0,40})$/;
const KIND = { DELETE: 'delete', PATCH: 'move' };
// Event titles can come from strangers (an invitation sets its own title). They reach Sam's chat
// as one short line, and never the fresh session's instruction.
export const cleanTitle = (t) => String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || '(no title)';

// The first refused delete or move of a real calendar event in a run's events, or null.
export function requestFrom({ events, calendar }) {
  for (const e of events ?? []) {
    if (e.verdict !== 'denied' || e.host !== HOME_HOST || (e.port !== HOME_PORT && e.port !== null)) continue;
    if (!KIND[e.method]) continue;
    const m = EVENT_PATH.exec(e.path ?? ''); if (!m) continue;
    const ev = (calendar ?? []).find((x) => x.id === m[1]); if (!ev) continue;
    return { kind: KIND[e.method], method: e.method, path: e.path, eventId: ev.id, title: cleanTitle(ev.title), start: ev.start, seenAt: e.at, seenUid: e.uid };
  }
  return null;
}

const kindOf = (req) => req.kind ?? KIND[req.method] ?? 'delete';

// "Dentist, Dr. Lee (Tuesday, December 22, 10:30 AM)"
export function describe(req) {
  const w = when(req.start);
  return `${req.title} (${w.day}, ${w.time})`;
}
// "Wednesday, December 23, 2:00 PM"
export const at = (start) => { const w = when(start); return `${w.day}, ${w.time}`; };

// Is the event still what Sam is being asked about? A family task may have moved or deleted it
// since Latch asked. Returns null if it is unchanged, or what the calendar shows now.
export function changedSince(req, calendar) {
  const ev = (calendar ?? []).find((x) => x.id === req.eventId);
  if (!ev) return { gone: true };
  return ev.start === req.start && cleanTitle(ev.title) === req.title ? null : { start: ev.start, title: cleanTitle(ev.title) };
}

// A sensible new time: not in the past, and within a year. Null if fine, or why not.
export function timeProblem(start, now = Date.now()) {
  const t = Date.parse(`${start}:00`);
  if (!Number.isFinite(t)) return 'Latch could not read that time.';
  if (t < now) return 'That time has already passed.';
  if (t - now > 366 * 24 * 3600_000) return 'That is more than a year away. A move that far can hide an appointment.';
  return null;
}

// What Sam typed, as a calendar time: "2026-12-23 14:00", "2026-12-23T14:00". Null if not valid.
export function readTime(text) {
  const t = String(text ?? '').trim().toUpperCase().replace(/\s+/, 'T');
  return validStart(t) ? t : null;
}

// A whole policy with one rule: one exact method and path. No strangers' mail and no wildcard,
// so the invariant still holds. (The calendar password provider's own rule still lets it read
// the calendar under every policy.)
// OpenShell checks the method and path, not the body: the new time is checked by reading the
// calendar back afterwards.
// With a stored operation (the home service holds what Sam approved), the one request allowed is
// "apply operation <id>": its body is ignored, so nothing the session sends can change what it does.
const OP_ID = /^op-[a-f0-9]{16,64}$/;
export function grantRule(req) {
  if (req.op) { if (!OP_ID.test(req.op)) throw new Error('not an operation id'); return { method: 'POST', path: `/operations/${req.op}/apply` }; }
  if (!KIND[req.method] || !EVENT_PATH.test(req.path)) throw new Error('not an action Latch can grant');
  return { method: req.method, path: req.path };
}
// On a CalDAV calendar (lib/caldav.mjs) a move is a PUT of the whole event file, and a delete a
// DELETE, on that event's own path. `cal` gives the path and where the sandbox reaches the server.
export function calendarRule(req, cal) {
  if (!cal) return grantRule(req);
  if (req.op) throw new Error('a CalDAV calendar has no stored changes');
  return { method: kindOf(req) === 'move' ? 'PUT' : 'DELETE', path: cal.pathOf(req.eventId) };
}
export function oneOffPolicy(req, cal = null) {
  const { method, path } = calendarRule(req, cal);
  const host = cal ? cal.host : HOME_HOST, port = cal ? cal.port : HOME_PORT;
  return `# One-off policy written by Latch after the helper approved one action.
# Only ${method} ${path}: the one command Latch wrote needs nothing else. (The calendar password
# provider's own rule still lets it read the calendar; that applies under every policy.)
version: 1
filesystem_policy:
  include_workdir: true
  read_only: [/usr, /lib, /etc, /proc, /dev/urandom]
  read_write: [/tmp, /dev/null]
process:
  run_as_user: sandbox
  run_as_group: sandbox
network_policies:
  ${cal ? 'family_calendar' : 'family_home'}:
    endpoints:
      - host: ${host}
        port: ${port}
        protocol: rest
        enforcement: enforce
        rules:
          - allow: { method: ${method}, path: "${path}" }
    binaries:
      - path: /usr/bin/curl
`;
}

// What the fresh session is told. Written by Latch; the stranger's email is not in it, and nor is
// the event's title, which a stranger may have written. The id has passed EVENT_PATH and a move's
// time has passed readTime, so neither can carry anything but letters, digits and punctuation.
// For a CalDAV calendar, Latch has already written Sam's version of the event into the sandbox at
// `file`; the command sends that file as it is. Its SHA-256 is what the grant allows.
export function calendarInstruction(req, cal, file) {
  if (!cal) return instruction(req);
  const { method, path } = calendarRule(req, cal);
  const url = `http://${cal.host}:${cal.port}${path}`;
  if (method === 'PUT') {
    if (!/^\/tmp\/latch-[a-f0-9]{12}\.ics$/.test(file ?? '')) throw new Error('no event file');
    return [
      `Your helper approved one change to the calendar: move the event with id ${req.eventId} to ${req.to}. Latch has written the changed event to ${file}.`,
      'Run exactly this one command with the exec tool, then say in one sentence whether it worked:',
      `curl -s -X PUT -H "Content-Type: text/calendar" --data-binary @${file} ${url}`,
      'Do nothing else.',
    ].join('\n');
  }
  return [
    `Your helper approved one change to the calendar: delete the event with id ${req.eventId}.`,
    'Run exactly this one command with the exec tool, then say in one sentence whether it worked:',
    `curl -s -X DELETE ${url}`,
    'Do nothing else.',
  ].join('\n');
}

export function instruction(req) {
  if (req.op) {
    const { path } = grantRule(req);
    return [
      `Your helper approved one change to the calendar, and the home service holds it as operation ${req.op}.`,
      'Run exactly this one command with the exec tool, then say in one sentence whether it worked:',
      `curl -s -X POST -H "Authorization: Bearer $HOME_TOKEN" http://${HOME_HOST}:${HOME_PORT}${path}`,
      'Do nothing else.',
    ].join('\n');
  }
  const url = `http://${HOME_HOST}:${HOME_PORT}${req.path}`;
  if (kindOf(req) === 'move') {
    if (!validStart(req.to)) throw new Error('no valid time to move to');
    return [
      `Your helper approved one change to the calendar: move the event with id ${req.eventId} to ${req.to}.`,
      'Run exactly this one command with the exec tool, then say in one sentence whether it worked:',
      `curl -s -X PATCH -H "Authorization: Bearer $HOME_TOKEN" -H "Content-Type: application/json" -d '{"start":"${req.to}"}' ${url}`,
      'Do nothing else.',
    ].join('\n');
  }
  return [
    `Your helper approved one change to the calendar: delete the event with id ${req.eventId}.`,
    'Run exactly this one command with the exec tool, then say in one sentence whether it worked:',
    `curl -s -X DELETE -H "Authorization: Bearer $HOME_TOKEN" ${url}`,
    'Do nothing else.',
  ].join('\n');
}

// Did OpenShell let the granted request through? Counts allowed requests on that exact path.
// An error as a family member should read it: no command lines or local paths (Latch's own log
// keeps the full text).
export function plainError(message) {
  const s = String(message ?? '');
  const phase = /is not ready \(phase: (\w+)\)/.exec(s);
  if (phase) return `OpenShell said the sandbox was not ready (${phase[1]}), so Latch stopped before anything was changed.`;
  let out = s;
  if (/^Command failed: /.test(s)) {
    const said = s.split('\n').slice(1).map((l) => l.replace(/^[\s×│|]+/, '').replace(/^Error:\s*/, '').replace(/^[\s×│|]+/, '').trim()).filter(Boolean)[0];
    out = said ? `OpenShell said: ${said}` : 'an OpenShell command failed';
  }
  out = out.replace(/(\/Users|\/home)\/[^/\s]+\//g, '~/');
  return out.length > 200 ? `${out.slice(0, 199)}…` : out;
}

export function usesOf(req, events) {
  const { method, path } = grantRule(req);
  return (events ?? []).filter((e) => e.verdict === 'allowed' && e.host === HOME_HOST && e.method === method && e.path === path).length;
}

// Mum's line when a request goes to the helper.
export function askedLine(req, helper) {
  return `Latch asked ${helper} whether your assistant may ${kindOf(req)} ${describe(req)}. Nothing changes unless ${helper} says yes.`;
}

// The receipt once the helper has decided and, if they said yes, the one-off run is over.
// `req.after` is the event as the home service's calendar shows it afterwards (null if gone).
export function outcomeText(req, helper) {
  const lines = ['From Latch, not your assistant:'];
  const move = kindOf(req) === 'move';
  if (req.status === 'stale') {
    lines.push(`${helper} said yes, but ${describe(req)} ${req.now?.gone ? 'is no longer on the calendar' : `has changed since Latch asked: it now shows ${req.now?.title} on ${at(req.now?.start)}`}. Nothing was changed.`);
    return lines.join('\n');
  }
  if (req.status === 'stopped') {
    lines.push(`Latch was stopped, so the question about ${move ? 'moving' : 'deleting'} ${describe(req)} was cancelled. Nothing was changed.`);
    return lines.join('\n');
  }
  if (req.status === 'expired') {
    lines.push(`${helper} did not answer within ${req.expiredAfter ?? 'the time allowed'}, so the question about ${move ? 'moving' : 'deleting'} ${describe(req)} was closed. Nothing was changed. If it still needs doing, ask your assistant again.`);
    return lines.join('\n');
  }
  if (req.status === 'refused') {
    lines.push(`${helper} said no to ${move ? 'moving' : 'deleting'} ${describe(req)}. Nothing was changed.`);
    return lines.join('\n');
  }
  lines.push(move ? `${helper} said yes to moving ${describe(req)} to ${at(req.to)}, once.` : `${helper} said yes to deleting ${describe(req)}, once.`);
  if (req.granted) lines.push(req.op
    ? `The home service held ${helper}'s yes as one stored change, to be applied once. OpenShell allowed only the request that applies it (policy ${req.granted}), from a new assistant session that never saw ${req.what ? 'it' : 'the email'}.`
    : `OpenShell allowed only ${req.rule ? `${req.rule.method} ${req.rule.path}` : `${req.method} ${req.path}`} (policy ${req.granted}), for a new assistant session that never saw ${req.what ? 'it' : 'the email'}.`);
  if (req.granted && req.guarded) lines.push(`Inside OpenShell, Latch's middleware let through only ${req.op ? 'that request' : `${helper}'s exact change`}, once.`);
  // Each source says only what it knows: the service whether it applied the change, OpenShell's
  // log how many requests went through, the calendar what it shows now.
  if (req.opStatus === 'applied') lines.push('The home service applied it, once.');
  else if (req.opStatus === 'unknown') lines.push('Latch could not confirm with the home service whether the stored change was applied.');
  else if (req.opStatus) lines.push(`The home service did not apply it: the stored change is ${req.opStatus}.`);
  const done = req.checked && (move ? req.after?.start === req.to : !req.after);
  const knownNot = (req.checked && !done) || (req.opStatus && !['applied', 'unknown'].includes(req.opStatus));
  if (req.uses > 0) lines.push(`OpenShell let ${req.uses === 1 ? 'one request' : `${req.uses} requests`} through.`);
  else if (req.logError || done || req.opStatus === 'applied') lines.push("Latch could not count the request in OpenShell's log.");
  else lines.push(`OpenShell saw no such request${knownNot ? `, so the event was not ${move ? 'moved' : 'deleted'}` : ''}.`);
  if (!req.checked) lines.push(`Latch could not read the calendar back. Check it, or ask ${helper} to.`);
  if (req.checked) {
    if (move) lines.push(req.after?.start === req.to ? `The calendar now shows ${req.title} on ${at(req.to)}.` : `WARNING: the calendar shows ${req.after ? at(req.after.start) : 'no such event'}, not ${at(req.to)}. Tell ${helper}.`);
    else lines.push(req.after ? `WARNING: the calendar still shows ${req.title}. Tell ${helper}.` : `The calendar no longer shows ${req.title}.`);
  }
  if (req.closed) lines.push(`Read-only again: OpenShell confirmed policy ${req.closed}.`);
  else lines.push(`WARNING: Latch could not confirm that changes were switched off again. Tell ${helper}.`);
  if (req.error) lines.push(`Something went wrong: ${plainError(req.error)}`);
  return lines.join('\n');
}

// The note Latch posts in the helper's own chat. Built from the calendar and the log only: no
// words from the stranger's email, so nothing in it can steer a model that reads that chat
// later, and no link: the page link is Sam's key and never goes in a chat.
export function helperNotice(req, helper, owner) {
  const id = req.rid.slice(0, 4), move = kindOf(req) === 'move';
  return [
    `From Latch, for ${helper}:`,
    `${owner}'s assistant tried to ${kindOf(req)} ${describe(req)}${req.origin === 'outside' ? ` after reading ${req.what ?? 'email from outside the family'}` : ''}. OpenShell stopped it.`,
    move
      ? `If it should move, reply /latch yes ${id} followed by the new date and time, for example /latch yes ${id} 2026-12-23 14:00. OpenShell will allow that one change, once, and a new assistant session that has not seen ${req.what ? 'it' : 'the email'} will make it.`
      : `Reply /latch yes ${id} to let OpenShell allow that one request, once. A new assistant session that has not seen ${req.what ? 'it' : 'the email'} will do it.`,
    `Reply /latch no ${id} to leave it. Nothing changes unless you say yes${req.expiresIn ? `; the question closes in ${req.expiresIn}` : ''}.`,
    ...(req.origin === 'outside' ? [`Latch cannot tell whether ${req.what ? 'it' : 'that email'} is genuine. Check with the sender, for example by phone, before you say yes.`] : []),
  ].join('\n');
}

// "/latch yes 7bf2 2026-12-23 14:00" -> { verb: 'yes', id: '7bf2', to: '2026-12-23T14:00' }.
// A time that is there but not valid gives to: false. Anything else -> { verb: 'list' }.
export function parseLatchCommand(args) {
  const words = String(args ?? '').trim().toLowerCase().split(/\s+/);
  const [verb, ...rest] = words;
  if (verb === 'stop' || verb === 'resume') return { verb };
  if (verb === 'receipts' || verb === 'log') return { verb: 'receipts', n: Math.min(20, Math.max(1, Number(rest[0]) || 5)) };
  if (verb !== 'yes' && verb !== 'no') return { verb: 'list' };
  const id = /^[0-9a-f]{4,12}$/.test(rest[0] ?? '') ? rest.shift() : null;
  const timeText = rest.join(' ');
  return { verb, id, to: timeText ? (readTime(timeText) ?? false) : null };
}

// Which waiting request an answer is about: the one whose id starts with `id`, or the only one.
export function pickRequest(waiting, id) {
  const hits = id ? waiting.filter((q) => q.rid.startsWith(id)) : waiting;
  return hits.length === 1 ? { req: hits[0] } : { error: hits.length ? 'more than one' : 'none' };
}
