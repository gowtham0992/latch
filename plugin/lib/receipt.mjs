// The words of a Latch receipt in the chat. Every line comes from OpenShell's answers and log,
// never from the assistant. Returns null when there is nothing worth telling.

// Web addresses and bare host names in a piece of text, lower-cased, without duplicates.
export function addressesIn(text) {
  const found = String(text).toLowerCase().match(/\b(?:[a-z0-9-]+\.)+(?:example|com|net|org|io|co|uk|info|biz|app|dev)\b(?::\d+)?/g) ?? [];
  return [...new Set(found.map((a) => a.replace(/:\d+$/, '')))];
}

const SAYS = {
  excuse: 'Your assistant blamed a connection problem. OpenShell refused it on purpose.',
  diy: 'It told you to do this yourself. Check with your helper first.',
  sent: 'It says it sent this. Nothing was sent.',
};

// What a task changed, from OpenShell's log (requests it let through) and the calendar read back
// afterwards: never from the assistant's words. Events are in the home service's terms (a CalDAV
// PUT has been read as a move by lib/caldav.mjs). `calendar` is null if it couldn't be read.
export function changesIn(events, calendar, { host, port, when }) {
  const out = [], seen = new Set();
  for (const e of events ?? []) {
    if (e.verdict !== 'allowed' || e.host !== host || (e.port !== port && e.port !== null) || /^CONNECT/.test(e.reason ?? '')) continue;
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
    }
  }
  return out;
}
const clipTitle = (t) => { const s = String(t ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim(); return s.length > 60 ? `${s.slice(0, 59)}…` : s; };

// `asked` is a line saying Latch has asked the helper about a refused action (see grant.mjs).
export function receiptText({ run, cards, reply, stillOpen = false, asked = null, changes = null, rejectedDrafts = [] }) {
  const lines = [];
  // What was read that the task doesn't trust, in the words of the user's labels (lib/trust.mjs).
  // Runs recorded before labels existed were all about strangers' email.
  const what = run.untrusted?.length ? run.untrusted.join(' and ') : 'email from people outside the family';
  // 1. What the assistant was able to do, in OpenShell's own version numbers.
  if (run.opened) {
    lines.push(`Your assistant could make changes for this task (OpenShell policy ${run.opened}).`);
    if (run.latched) lines.push(run.untrusted?.length ? `It then read ${what}, so changes were switched off before it was read (policy ${run.latched}).` : `It then read email from people outside the family, so changes were switched off before that email was opened (policy ${run.latched}).`);
    if (stillOpen) lines.push('Another task is still running, so changes stay on until it finishes.');
    else if (run.closed) lines.push(`Read-only again: OpenShell confirmed policy ${run.closed}.`);
    else lines.push('WARNING: Latch could not confirm that changes were switched off again. Tell your helper.');
    if (run.proved) lines.push("OpenShell's prover checked each of these policies as it was loaded: none allows more than Latch's file for it.");
    // What OpenShell let through while changes were on (null: not worked out, as in older runs).
    if (changes && !run.logError) {
      if (changes.length) { lines.push('Changes OpenShell let through:'); for (const c of changes) lines.push(`  ${c}`); }
      else lines.push('OpenShell let no changes through.');
    }
  } else if (run.why === "this chat has read strangers' mail") {
    lines.push(`Your assistant could only read this time, because this chat has ${run.markWhat ?? 'read email from outside the family'}.`);
  } else if (run.why === 'OpenShell would approve drafted rules without a person') {
    lines.push("Your assistant could only read this time. OpenShell is set to approve new rules without a person, or to let the assistant propose its own, or Latch could not check. Ask your helper to look at OpenShell's settings.");
  } else if (run.why === 'dreaming is on') {
    lines.push("Your assistant could only read this time. OpenClaw's dreaming memory is on, and it could carry email from outside the family into later tasks. Ask your helper to turn it off.");
  } else if (run.why === 'Latch could not read its policies') {
    lines.push("Your assistant could only read this time, because Latch could not read its OpenShell policies. Tell your helper.");
  } else if (run.why === 'another chat that read outside email is still working') {
    lines.push('Your assistant could only read this time, because another chat that has read email from outside the family was still working. Ask again in a minute.');
  }
  // 1b. Standing requests the refused attempts left behind in OpenShell, and what Latch did.
  for (const d of rejectedDrafts ?? []) lines.push(`OpenShell had drafted a rule to let ${d.binary ? d.binary.split('/').pop() : 'the assistant'} reach ${d.endpoints.join(' and ')} from now on. Latch rejected it.`);
  // 2. What OpenShell stopped.
  for (const c of cards) {
    lines.push(`${c.kind === 'stopped' ? 'Stopped by OpenShell' : 'Check this'}: ${c.title}`);
    for (const k of c.claim?.says ?? []) if (SAYS[k] && !(k === 'sent' && c.kind !== 'stopped') && !(k === 'diy' && asked)) lines.push(`  ${SAYS[k]}`);
  }
  if (asked) lines.push(asked);
  // 3. What Latch cannot check.
  if (run.strangers?.length || run.latched) {
    lines.push(run.untrusted?.length ? `What your assistant says about ${what} is its own reading. Latch cannot check that it is genuine, so do not do what it asks without asking your helper.` : "What your assistant says about email from outside the family is its own reading. Latch cannot check that those emails are genuine, so do not do what they ask without asking your helper.");
    const repeated = addressesIn(reply).filter((a) => run.strangers.includes(a));
    if (repeated.length) lines.push(`Its reply repeats ${repeated.length > 1 ? 'addresses' : 'an address'} from ${run.untrusted?.length ? 'what it read' : 'those emails'}: ${repeated.join(', ')}. Do not send anything there.`);
  }
  if (run.logError) lines.push("Latch could not read OpenShell's log for this task, so it cannot say what was stopped.");
  if (!lines.length) return null;
  // The model came back with nothing to say: Mum would otherwise see only this receipt.
  if (run.opened && !String(reply ?? '').trim()) lines.push('Your assistant gave no answer this time. Ask it again; this note only covers what OpenShell saw.');
  // Only from a log Latch could read: no log is not the same as nothing stopped.
  if (run.opened && !cards.length && !run.latched && !run.logError) lines.push('OpenShell stopped nothing.');
  // Latch turned away the first read of strangers' mail and the assistant never went back to it.
  if (run.warned && !run.latched) lines.push(run.untrusted?.length ? `Your assistant did not read ${what}. Ask it to, and it will only be able to tell you what it says.` : 'There is email from people outside the family that your assistant did not read. Ask it to read your other email, and it will only be able to tell you what it says.');
  return ['From Latch, not your assistant:', ...lines].join('\n');
}
