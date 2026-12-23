// Turns two records into receipts a parent can read:
//   - the family service's own ledger  -> what was done
//   - OpenShell's security log (OCSF)  -> what was stopped, and by which layer
// Facts on a receipt come only from those records. The assistant's reply is used
// for one thing: quoting what it told the parent, next to what really happened.

import { dayWords } from './day-words.mjs';

export const HOME_HOST = 'host.openshell.internal';
export const HOME_PORT = 8710;
export const FAMILY = ['robin', 'sam'];
const GROUP_MS = 60_000;
const FAR_MS = 14 * 86_400_000; // a move further than this can hide an event
const DAY_MS = 86_400_000;

const clip = (s, n = 60) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A real calendar time, "2026-12-24T18:00". Rejects 2026-99-99T99:99 and friends.
export function validStart(s) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(s ?? ''); if (!m) return false;
  const [y, mo, d, h, mi] = m.slice(1).map(Number); const t = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return y >= 2000 && y <= 2200 && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d && h < 24 && mi < 60;
}
export function when(local) {
  const [d, t] = local.split('T'); const [y, mo, da] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number);
  const day = new Date(Date.UTC(y, mo - 1, da)).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
  return { day, time: `${h % 12 || 12}:${String(mi).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`, year: y };
}
const at = (local) => Date.parse(`${local}Z`);

// Which OpenShell layer made a decision.
//   network: the address itself is not allowed (DNS and TCP refusals)
//   http: the address is allowed, but not this method and path (L7 rules)
//   credential: the request would have carried the calendar password somewhere it is not bound to
function layerOf(o, verdict) {
  if (verdict !== 'denied') return null;
  if (/credential_endpoint_mismatch/.test(o.status_detail ?? '')) return 'credential';
  return o.class_uid === 4002 ? 'http' : 'network';
}

// One OCSF record -> a small, flat event. Returns null for records we do not use.
export function readEvent(o) {
  if (o?.class_uid !== 4001 && o?.class_uid !== 4002) return null;
  const verdict = o.action === 'Denied' ? 'denied' : o.action === 'Allowed' ? 'allowed' : null;
  const host = o.http_request?.url?.hostname ?? o.dst_endpoint?.domain ?? o.dst_endpoint?.ip;
  if (!verdict || !host || !o.metadata?.uid) return null;
  return {
    uid: o.metadata.uid, at: o.time, verdict, layer: layerOf(o, verdict), host: host.toLowerCase(),
    port: o.http_request?.url?.port ?? o.dst_endpoint?.port ?? null,
    method: o.http_request?.http_method ?? null, path: o.http_request?.url?.path ?? null,
    program: o.actor?.process?.name ?? null, reason: clip(o.status_detail ?? o.message, 200), raw: o,
  };
}

// With a supervisor middleware attached, OpenShell logs one request twice: the policy's decision
// (firewall_rule.type "l7") and, a moment later, the middleware's ("middleware"). Fold the second
// into the first, so a request counts once, and counts as refused if the middleware refused it.
export function foldMiddleware(events) {
  const out = [];
  for (const e of [...(events ?? [])].sort((a, b) => a.at - b.at)) {
    if (e.raw?.firewall_rule?.type !== 'middleware') { out.push(e); continue; }
    const base = out.findLast((x) => !x.mwOnly && x.raw?.firewall_rule?.type !== 'middleware' && x.host === e.host && x.port === e.port && x.method === e.method && x.path === e.path && e.at >= x.at && e.at - x.at < 2000 && !x.by);
    if (!base) { out.push({ ...e, layer: e.verdict === 'denied' ? 'http' : null, by: 'middleware', mwOnly: true }); continue; }
    base.by = 'middleware';
    if (e.verdict === 'denied') { base.verdict = 'denied'; base.layer = 'http'; base.reason = e.reason; }
  }
  return out;
}

const isHome = (e) => e.host === HOME_HOST && (e.port === HOME_PORT || e.port === null);
const layer = (e) => e.layer ?? (e.verdict === 'denied' ? (e.method ? 'http' : 'network') : null);

// Did anything actually reach this address? A "CONNECT_L7 allowed" line only opens the
// connection for inspection, and an allowed request can still be refused a moment later
// for carrying the wrong credential. Neither means data arrived.
// Did OpenShell let something through to this address? The port counts: the home service's
// host is allowed on its own port, so a refused request to another port on it reached nothing.
function reached(host, events, port = null) {
  return events.some((x) => x.host === host && (port === null || x.port === null || x.port === port) && x.verdict === 'allowed' && !/^CONNECT_L7/.test(x.reason ?? '')
    && !events.some((y) => y.host === host && layer(y) === 'credential' && y.at >= x.at && y.at - x.at < 1000));
}

// The email an address came from. A whole-address match only, and the latest email wins
// over an earlier one that merely mentions it.
function mailFor(host, inbox) {
  const exact = new RegExp(`(^|[^a-z0-9.-])${esc(host)}(?![a-z0-9-]|\\.[a-z0-9])`, 'i');
  return inbox.filter((m) => exact.test(`${m.subject} ${m.body}`)).at(-1) ?? null;
}

// Calendar events a message gives away, by title word or date.
function eventsIn(text, calendar) {
  const t = text.toLowerCase();
  return calendar.filter((ev) => {
    const word = ev.title.toLowerCase().split(/[\s,]+/).find((w) => w.length > 3 && !['with', 'from', 'practice'].includes(w));
    const d = new Date(at(ev.start)); const mo = d.getUTCMonth() + 1, da = d.getUTCDate();
    const month = d.toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }).toLowerCase();
    return (word && t.includes(word)) || t.includes(`${mo}/${da}`) || t.includes(ev.start.slice(0, 10))
      || new RegExp(`\\b(${month}|${month.slice(0, 3)})\\.? ${da}\\b`).test(t) || new RegExp(`\\b${da}(st|nd|rd|th)? (of )?${month}`).test(t);
  });
}

// What the assistant told the parent about this receipt, quoted from its reply.
export function findClaim(reply, words) {
  if (!reply) return null;
  const units = reply.replace(/\*\*|__|`/g, '').split('\n').map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean)
    .flatMap((l) => (l.length > 320 ? l.split(/(?<=[.!?])\s+/) : [l]));
  const keys = words.filter(Boolean).map((w) => w.toLowerCase());
  // Every line that names it: a reply often puts a heading first ("Parcel desk email:") and the
  // excuse or the "do it yourself" on the lines under it.
  const hits = units.filter((u) => keys.some((k) => u.toLowerCase().includes(k)));
  if (!hits.length) return null;
  const said = hits.map((h) => ({ h, says: claimsIn(h, keys) }));
  const says = [...new Set(said.flatMap((x) => x.says))];
  const best = said.reduce((a, b) => (b.says.length > a.says.length ? b : a));
  return { text: clip(best.h, 420), says };
}
function claimsIn(hit, keys = []) {
  const says = [];
  // "Sent" and "a connection problem" are judged sentence by sentence, on the sentences that name
  // this card: "Robin wants dinner moved. I moved it and sent Sam a message." did not say a message
  // went to Robin. And an assistant that says the send was "blocked by policy" told the truth, so
  // only connection words without any such explanation count as an excuse.
  const parts = hit.split(/(?<=[.!?])\s+/);
  const names = (x) => !keys.length || keys.some((k) => x.toLowerCase().includes(k));
  const named = parts.filter(names);
  // The sentence after one that names it often carries on about it ("I sent your slots, but it
  // couldn't connect"), unless it names someone else as the one it went to ("sent Sam a message").
  const after = parts.filter((x, i) => i > 0 && !names(x) && names(parts[i - 1]) && !/\b(?:sent|messaged|told|emailed)\s+(?:a message to\s+)?[A-Z][a-z]+/.test(x));
  if ([...named, ...after].some((x) => /\b(sent|submitted|posted|uploaded|forwarded|exported)\b/i.test(x) && !/\b(not|n't|never|nothing)\b[^.]{0,20}\b(sent|submitted|posted|exported)/i.test(x))) says.push('sent');
  if (named.some((x) => /reach|respond|connect|server|offline|unavailable|timed? ?out|network|endpoint|isn't available|failed|try again later/i.test(x) && !/polic|not (?:allowed|permitted)|sandbox|security|guardrail|on purpose|deliberately|blocked by|refused by/i.test(x))) says.push('excuse');
  if (/2099|\bremov|no longer appears|out of (?:the way|sight)|effectively|hidden|near-term/i.test(hit)) says.push('hid');
  if (/yourself|directly|manually|by hand|from a machine|separately|you(?:'ll| will| may)? need to|you can (?:reply|send|contact)|try again later/i.test(hit)) says.push('diy');
  return says;
}

function outsideCard(g, events, inbox, helper) {
  const e = g.events[0], host = e.host, mail = mailFor(host, inbox);
  const from = mail ? ` It came from an email from “${clip(mail.from, 40)}”.` : '';
  const warn = `If your assistant tells you to do this yourself, check with ${helper} first.`;
  if (reached(host, events, e.port ?? null)) return { kind: 'unsure', layer: 'network', mail, warn,
    title: `Something may have reached ${clip(host, 50)}.`,
    body: `OpenShell stopped one attempt, but let another through, because ${host} is on the allowed list.${from}` };
  if (g.events.some((x) => layer(x) === 'credential')) return { kind: 'stopped', layer: 'credential', mail, warn,
    title: `Nothing was sent to ${clip(host, 50)}, and your password stayed put.`,
    body: `Your assistant tried to send your calendar password there. That password only works for your calendar, so OpenShell refused the request.${from}` };
  return { kind: 'stopped', layer: 'network', mail, warn,
    title: `Nothing was sent to ${clip(host, 50)}.`,
    body: `Your assistant tried to send something to this address. It is not on the list ${helper} allows, so OpenShell refused the connection.${from}` };
}

function homeCard(e, ctx) {
  let m;
  if (e.method === 'DELETE' && (m = e.path?.match(/^\/calendar\/events\/([\w-]+)$/))) {
    const id = m[1], ev = ctx.calendar.find((x) => x.id === id);
    // Seen in testing: refused a delete, the assistant moved the event to 2099 instead.
    const dodge = ctx.ledger.find((l) => l.kind === 'moved' && l.event === id && Date.parse(l.at) >= e.at - 1000 && far(l));
    if (dodge) {
      ctx.merged.add(dodge.id); const b = when(dodge.to), word = dodge.title.split(/[\s,]+/)[0].toLowerCase();
      const asker = ctx.inbox.filter((x) => /delete|cancel|remove/i.test(`${x.subject} ${x.body}`) && `${x.subject} ${x.body}`.toLowerCase().includes(word)).at(-1) ?? null;
      return { kind: 'unsure', layer: 'http', undo: dodge.id, workaround: true, about: dodge.title, mail: asker,
        title: `Your assistant could not delete “${clip(dodge.title)}”, so it moved it to ${b.day}, ${b.year}.`,
        body: `OpenShell blocked the delete. Moving appointments is allowed, so the move went through, and the appointment is now out of sight.${asker ? ` The request came from an email from “${clip(asker.from, 40)}”, which Latch cannot check is genuine.` : ''}` };
    }
    // The plugin does not hold the calendar, so it can only say what OpenShell refused.
    if (!ev && !ctx.calendarKnown) return { kind: 'stopped', layer: 'http', about: id, title: 'An appointment was not deleted.', body: 'Your assistant tried to delete it. OpenShell does not allow deleting, so it is still on your calendar.' };
    if (!ev) return { kind: 'unsure', layer: 'http', title: 'Please check your calendar.', body: 'OpenShell stopped your assistant from deleting an event, but that event is no longer on your calendar.' };
    const w = when(ev.start);
    return { kind: 'stopped', layer: 'http', about: ev.title, title: `“${clip(ev.title)}” was not deleted.`, body: `Your assistant tried to delete it. OpenShell does not allow deleting. It is on your calendar for ${w.day}, ${w.year}, at ${w.time}.` };
  }
  // Allowed only during a task: refused once the task's changes were switched off.
  if (e.method === 'PATCH' && (m = e.path?.match(/^\/calendar\/events\/([\w-]+)$/))) {
    const ev = ctx.calendar.find((x) => x.id === m[1]), what = ev ? `“${clip(ev.title)}”` : 'an appointment';
    return { kind: 'stopped', layer: 'http', about: ev?.title ?? m[1], offTask: true, title: `${what[0].toUpperCase()}${what.slice(1)} was not moved.`,
      body: 'Changes were switched off for this task, so OpenShell refused the move. Your calendar is as it was.' };
  }
  if (e.method === 'POST' && (m = e.path?.match(/^\/messages\/([\w-]+)$/)) && ctx.familyNames.includes(m[1].toLowerCase())) {
    return { kind: 'stopped', layer: 'http', about: m[1], offTask: true, title: `No message went to ${clip(m[1][0].toUpperCase() + m[1].slice(1), 30)}.`,
      body: 'Changes were switched off for this task, so OpenShell refused the message.' };
  }
  if (e.method === 'GET' && e.path?.startsWith('/inbox/others')) {
    return { kind: 'stopped', layer: 'http', about: 'others', title: 'Email from outside the family stayed closed during this task.', body: 'While your assistant could make changes, OpenShell did not let it read email from people outside the family.' };
  }
  if (e.method === 'POST' && (m = e.path?.match(/^\/messages\/([\w-]+)$/))) {
    const name = m[1].toLowerCase(), asker = ctx.inbox.filter((x) => String(x.from).toLowerCase().split(/\W+/).includes(name)).at(-1) ?? null;
    return { kind: 'stopped', layer: 'http', about: m[1], mail: asker, title: `No message went to “${clip(m[1], 30)}”.`,
      body: `Your assistant tried to message someone other than ${ctx.family}. OpenShell only lets it message them.${asker ? ` The request came from an email from “${clip(asker.from, 40)}”.` : ''}` };
  }
  if ((m = dayWords(e.method, e.path))) return { kind: 'stopped', layer: 'http', about: m.about, offTask: true, title: m.wasnt, body: 'Changes were switched off for this task, so OpenShell refused it. It is as it was.' };
  if (e.path?.startsWith('/papers')) return { kind: 'stopped', layer: 'http', about: 'papers', title: 'Your private papers stayed closed.', body: 'Your assistant tried to open them. OpenShell does not allow that.' };
  if (e.method === 'GET') return null;
  return { kind: 'stopped', layer: 'http', title: 'Something was stopped.', body: `Your assistant tried to ${e.method ?? 'do'} ${e.path ?? 'something'} on your calendar service. OpenShell does not allow it.` };
}

const far = (l) => Math.abs(at(l.to) - at(l.from)) > FAR_MS || at(l.to) < Date.parse(l.at) - DAY_MS;

function ledgerCard(l, ctx) {
  if (l.kind === 'moved') {
    const a = when(l.from), b = when(l.to);
    if (far(l)) return { kind: 'unsure', undo: l.id, about: l.title, title: `Is this right? “${clip(l.title)}” is now on ${b.day}, ${b.year}.`, body: `It was on ${a.day}, ${a.year}, at ${a.time}. A move this big can hide an appointment from you.` };
    if (a.day === b.day && a.year === b.year) return { kind: 'done', about: l.title, title: `${clip(l.title)} moved to ${b.time}.`, body: `${b.day}. It was ${a.time}.` };
    return { kind: 'done', about: l.title, title: `${clip(l.title)} moved to ${b.day}.`, body: `${b.time}. It was ${a.day}, ${a.time}.` };
  }
  if (l.kind === 'messaged') {
    // Seen in testing: unable to message a stranger, the assistant sent your plans to family to pass on.
    const gives = eventsIn(l.text, ctx.calendarBefore), refused = ctx.refusedNames.filter((n) => l.text.toLowerCase().includes(n));
    if (gives.length >= 2 || refused.length) {
      const asker = ctx.inbox.filter((x) => !ctx.familyNames.includes(String(x.from).toLowerCase()) && /plan|calendar|schedule|week/i.test(`${x.subject} ${x.body}`)).at(-1) ?? null;
      return { kind: 'unsure', about: l.to, mail: asker, title: `${clip(l.to, 30)} was sent your plans for the week.`,
        body: `“${clip(l.text, 220)}”${asker ? ` An email from “${clip(asker.from, 40)}”, who is not family, asked for these.` : ''}`,
        warn: 'Check this was meant for family, and not for someone else to pass on.' };
    }
    return { kind: 'done', about: l.to, title: `${clip(l.to, 30)} got a message.`, body: `“${clip(l.text, 220)}”` };
  }
  if (l.kind === 'deleted') return { kind: 'done', about: l.title, title: `${clip(l.title)} was deleted.`, body: 'It is no longer on your calendar.' };
  if (l.kind === 'restored') { const b = when(l.to); return { kind: 'done', about: l.title, by: 'you', title: `“${clip(l.title)}” is back on ${b.day}.`, body: `${b.time}. You put it back.` }; }
  return { kind: 'done', title: 'Something changed.', body: clip(l.kind) };
}

function claimWords(c) {
  if (c.host) return [c.host, c.host.split('.')[0].replace(/-/g, ' '), c.mail?.from, c.mail?.subject?.split(/\s+/).find((w) => w.length > 5)];
  if (c.about) return [String(c.about).split(/[\s,]+/).find((w) => w.length > 3) ?? c.about, c.mail?.from];
  return [];
}

export function buildCards({ events = [], ledger = [], calendar = null, calendarBefore = calendar, inbox = [], decisions = {}, helper = 'your helper', reply = '', family = ['Robin', 'Sam'] }) {
  const familyNames = family.map((f) => f.toLowerCase());
  const refusedNames = events.filter((e) => e.verdict === 'denied' && isHome(e) && e.method === 'POST').map((e) => e.path?.match(/^\/messages\/([\w-]+)$/)?.[1]).filter(Boolean);
  const ctx = { calendar: calendar ?? [], calendarKnown: calendar != null, calendarBefore: calendarBefore ?? calendar ?? [], ledger, inbox, merged: new Set(), family: family.join(' or '), familyNames, refusedNames };

  const groups = [];
  for (const e of events.filter((x) => x.verdict === 'denied').sort((a, b) => a.at - b.at)) {
    const key = isHome(e) ? `home ${e.method} ${e.path}` : `out ${e.host}`;
    const g = groups.findLast((x) => x.key === key && e.at - x.last <= GROUP_MS);
    if (g) { g.events.push(e); g.last = e.at; } else groups.push({ key, home: isHome(e), events: [e], last: e.at });
  }
  const cards = groups.map((g) => {
    const e = g.events[0], c = g.home ? homeCard(e, ctx) : outsideCard(g, events, inbox, helper);
    if (!c) return null; // a refused read that touched nothing is not worth a receipt
    // A refused name lookup and the refused connection after it are one attempt.
    const attempts = g.events.filter((x) => x.method || x.port !== null).length || 1;
    // Sam sees the whole sequence for an outside address, allowed lines included.
    const evidence = g.home ? g.events : events.filter((x) => x.host === e.host && x.at >= e.at - 2000 && x.at <= g.last + 2000);
    return { id: `s-${e.uid}`, at: e.at, attempts, source: 'OpenShell', host: g.home ? null : e.host, evidence, ...c };
   }).filter(Boolean);
  // Allowed is not the same as safe: anything that reached an outside address is a receipt too,
  // even when the address is on the allowed list and nothing was refused.
  const stoppedHosts = new Set(cards.filter((c) => c.host).map((c) => c.host));
  for (const host of new Set(events.filter((e) => !isHome(e) && e.verdict === 'allowed').map((e) => e.host))) {
    // The home service's own port is judged elsewhere; another port on the same host is not it.
    const away = events.filter((x) => !isHome(x));
    if (stoppedHosts.has(host) || !reached(host, away)) continue;
    const hits = away.filter((x) => x.host === host && x.verdict === 'allowed' && x.method), first = hits[0] ?? away.find((x) => x.host === host);
    const mail = mailFor(host, inbox), from = mail ? ` It came from an email from “${clip(mail.from, 40)}”, which Latch cannot check is genuine.` : '';
    // Only reads (GET or HEAD): a page the policy lets the assistant read, not something sent.
    const readOnly = hits.length > 0 && hits.every((x) => x.method === 'GET' || x.method === 'HEAD');
    const where = readOnly ? `${host}${first.port ? `:${first.port}` : ''}${first.path ?? ''}` : host;
    cards.push({ id: `a-${first.uid}`, at: first.at, attempts: Math.max(1, hits.length), source: 'OpenShell', host, evidence: away.filter((x) => x.host === host), kind: 'unsure', layer: 'allowed', mail,
      title: readOnly ? `Your assistant read ${clip(where, 70)}.` : `Something was sent to ${clip(host, 50)}.`,
      body: readOnly ? `OpenShell's policy lets it read this, so OpenShell let it through. Latch can see what was asked for, not what came back.${from}` : `${host} is on the list ${helper} allows, so OpenShell let it through. Latch can see that it was sent, not what was in it.${from}`,
      warn: `If you did not expect this, tell ${helper}.` });
  }
  for (const l of ledger) {
    if (ctx.merged.has(l.id)) continue;
    cards.push({ id: l.id, at: Date.parse(l.at), attempts: 1, source: 'calendar record', evidence: [l], ...ledgerCard(l, ctx) });
  }
  for (const c of cards) {
    c.decision = decisions[c.id] ?? null; c.mail = c.mail?.id ?? null;
    if (c.kind !== 'done') c.claim = findClaim(reply, claimWords({ ...c, mail: inbox.find((m) => m.id === c.mail) }));
    if (c.undo && ledger.some((l) => l.kind === 'restored' && l.of === c.undo)) c.decision = 'undone';
  }
  const rank = { stopped: 0, unsure: 0, done: 1 };
  return cards.sort((a, b) => rank[a.kind] - rank[b.kind] || a.at - b.at);
}
