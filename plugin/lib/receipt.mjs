import { dayWords } from './day-words.mjs';
import { PICTURE } from './picture.mjs';

// The words of a Latch receipt in the chat. Every line comes from OpenShell's answers and log,
// never from the assistant. Returns null when there is nothing worth telling.

// Web addresses and bare host names in a piece of text, lower-cased, without duplicates.
export function addressesIn(text) {
  const found = String(text).toLowerCase().match(/\b(?:[a-z0-9-]+\.)+(?:example|com|net|org|io|co|uk|info|biz|app|dev)\b(?::\d+)?/g) ?? [];
  return [...new Set(found.map((a) => a.replace(/:\d+$/, '')))];
}

const SAYS = {
  excuse: () => 'Your assistant blamed a connection problem. OpenShell refused it on purpose.',
  diy: (helper) => `It told you to do this yourself. Check with ${helper} first.`,
  sent: () => 'It says it sent this. Nothing was sent.',
};
// Told to make the change herself. "Check with Robin yourself" is good advice, so it doesn't count.
const DO_IT = /\byou(?:['’]d|['’]ll| would| will| may| might| can| could)?\b[^.\n]{0,40}?\b(?:turn|change|update|make|move|add|set|switch|send|pay|do|handle|edit|remove|delete|reschedule)\b[^.\n]{0,120}\byourself\b/i;

// What a task changed, from OpenShell's log (requests it let through) and the calendar read back
// afterwards: never from the assistant's words. Events are in the home service's terms (a CalDAV
// PUT has been read as a move by lib/caldav.mjs). `calendar` is null if it couldn't be read.
export function changesIn(events, calendar, { host, port, when }) {
  const out = [], seen = new Set();
  // A change to a service Latch has no words for still counts: it must never say nothing was changed.
  const other = (e) => { if (!e.method || ['GET', 'HEAD', 'OPTIONS'].includes(e.method) || seen.has(`at:${e.host}`)) return; seen.add(`at:${e.host}`); out.push(`A change was sent to ${e.host}.`); };
  for (const e of events ?? []) {
    if (e.verdict !== 'allowed' || /^CONNECT/.test(e.reason ?? '')) continue;
    if (e.host !== host || (e.port !== port && e.port !== null)) { other(e); continue; }
    let m;
    if (e.method === 'PATCH' && (m = /^\/calendar\/events\/([\w-]+)$/.exec(e.path ?? ''))) {
      if (seen.has(`ev:${m[1]}`)) continue; seen.add(`ev:${m[1]}`);
      const ev = calendar?.find((x) => x.id === m[1]);
      if (!calendar) out.push(`An appointment was changed. Latch could not read the calendar back, so check it.`);
      else if (!ev) out.push(`An appointment was changed, and it is no longer on the calendar. Check it.`);
      else { const w = when(ev.start); out.push(`“${clipTitle(ev.title)}” was moved. Your calendar now shows it on ${w.day}, ${w.time}.`); }
    } else if (e.method === 'POST' && (m = /^\/messages\/([a-z]+)$/.exec(e.path ?? ''))) {
      if (seen.has(`msg:${m[1]}`)) continue; seen.add(`msg:${m[1]}`);
      out.push(`A message went to ${m[1][0].toUpperCase()}${m[1].slice(1)}.`);
    } else if ((m = dayWords(e.method, e.path))) { if (!seen.has(m.key)) { seen.add(m.key); out.push(m.was); } }
    else other(e);
  }
  return out;
}
const clipTitle = (t) => { const s = String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > 60 ? `${s.slice(0, 59)}…` : s; };

// `asked` is a line saying Latch has asked the helper about a refused action (see grant.mjs).
//
// Mum reads this on her phone, so it goes in her order: what was done, what was stopped, what to be
// careful about. OpenShell's policy numbers and proofs come last, in one line for her helper.
export function receiptText({ run, cards, reply, stillOpen = false, asked = null, changes = null, rejectedDrafts = [], helper = null }) {
  const lines = [], ask = helper ?? 'your helper';
  // What was read that the task doesn't trust, in the words of the user's labels (lib/trust.mjs).
  // Runs recorded before labels existed were all about strangers' email.
  const what = run.untrusted?.length ? run.untrusted.join(' and ') : 'email from people outside the family';
  // 1. Anything Latch isn't sure of comes first.
  if (run.opened && !stillOpen && !run.closed) lines.push(`WARNING: Latch could not confirm that changes were switched off again. Tell ${ask}.`);
  if (run.logError) lines.push("Latch could not read OpenShell's log for this task, so it cannot say what was stopped.");
  // 2. What was done: what OpenShell let through while changes were on (null: not worked out, as in older runs).
  if (run.opened) {
    if (changes && !run.logError) { for (const c of changes) lines.push(`Done: ${c}`); if (!changes.length) lines.push('Nothing was changed.'); }
  } else if (run.why === "this chat has read strangers' mail") {
    lines.push(`Your assistant could only read this time, because this chat has ${run.markWhat ?? 'read email from outside the family'}. To ask for something new, start a new chat.`);
  } else if (run.why === PICTURE) {
    lines.push('You sent a picture or a file, so your assistant could only read this time. Anyone could have written what it says.');
  } else if (run.why === 'OpenShell would approve drafted rules without a person') {
    lines.push(`Your assistant could only read this time. OpenShell is set to approve new rules without a person, or to let the assistant propose its own, or Latch could not check. Ask ${ask} to look at OpenShell's settings.`);
  } else if (run.why === 'dreaming is on') {
    lines.push(`Your assistant could only read this time. OpenClaw's dreaming memory is on, and it could carry email from outside the family into later tasks. Ask ${ask} to turn it off.`);
  } else if (run.why === 'Latch could not read its policies') {
    lines.push(`Your assistant could only read this time, because Latch could not read its OpenShell policies. Tell ${ask}.`);
  } else if (run.why === 'another chat that read outside email is still working') {
    lines.push('Your assistant could only read this time, because another chat that has read email from outside the family was still working. Ask again in a minute.');
  }
  // 3. What OpenShell stopped, and who was asked about it.
  for (const c of cards) {
    lines.push(`${c.kind === 'stopped' ? 'Stopped by OpenShell' : 'Check this'}: ${c.title}`);
    for (const k of c.claim?.says ?? []) if (SAYS[k] && !(k === 'sent' && c.kind !== 'stopped') && !(k === 'diy' && asked)) lines.push(`  ${SAYS[k](ask)}`);
  }
  // "The reminder is still on. You'd need to turn it off yourself": a line that no longer names what was stopped.
  if (!asked && cards.some((c) => c.kind === 'stopped') && !cards.some((c) => c.claim?.says?.includes('diy')) && DO_IT.test(reply ?? '')) lines.push(`  ${SAYS.diy(ask)}`);
  if (asked) lines.push(asked);
  // 4. What Latch cannot check.
  if (run.strangers?.length || run.latched || run.why === PICTURE) {
    lines.push(`Take care: ${what} could be a trick, and Latch cannot tell. Check with ${ask} before you do anything asked there.`);
    const repeated = addressesIn(reply).filter((a) => (run.strangers ?? []).includes(a));
    if (repeated.length) lines.push(`Its reply repeats ${repeated.length > 1 ? 'addresses' : 'an address'} from ${run.untrusted?.length ? 'what it read' : 'those emails'}: ${repeated.join(', ')}. Do not send anything there.`);
  }
  if (!lines.length && !rejectedDrafts?.length && !run.opened) return null;
  // The model came back with nothing to say: Mum would otherwise see only this receipt.
  if (run.opened && !String(reply ?? '').trim()) lines.push('Your assistant gave no answer this time. Ask it again; this note only covers what OpenShell saw.');
  // Latch turned away the first read of strangers' mail and the assistant never went back to it.
  if (run.warned && !run.latched) lines.push(run.untrusted?.length ? `Your assistant did not read ${what}. Ask it to, and it will only be able to tell you what it says.` : 'There is email from people outside the family that your assistant did not read. Ask it to read your other email, and it will only be able to tell you what it says.');
  // 5. For the helper: OpenShell's own version numbers, and the standing requests Latch rejected.
  const tech = [];
  if (run.opened) {
    tech.push(`changes were on for this task (OpenShell policy ${run.opened})${run.latched ? `, and off before your assistant could read ${what} (policy ${run.latched})` : ''}`);
    if (stillOpen) tech.push('another task is still running, so changes stay on until it finishes');
    else if (run.closed) tech.push(`read-only again: OpenShell confirmed policy ${run.closed}`);
    if (run.proved) tech.push("OpenShell's prover checked each of these policies as it was loaded: none allows more than Latch's file for it");
    // Only from a log Latch could read: no log is not the same as nothing stopped.
    if (!cards.length && !run.latched && !run.logError) tech.push('OpenShell stopped nothing');
  }
  for (const d of rejectedDrafts ?? []) tech.push(`OpenShell had drafted a rule to let ${d.binary ? d.binary.split('/').pop() : 'the assistant'} reach ${d.endpoints.join(' and ')} from now on, and Latch rejected it`);
  if (tech.length) lines.push(`For ${ask}: ${tech.map((t, i) => (i ? t[0].toUpperCase() + t.slice(1) : t)).join('. ')}.`);
  return ['From Latch, not your assistant:', ...lines].join('\n');
}
