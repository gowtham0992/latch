// The helper's page: one request, two buttons, then what OpenShell did. Mum never sees this.
import { describe, outcomeText, at } from './grant.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const STATUS = {
  waiting: null,
  approving: 'Loading the one-off policy…',
  running: 'A new assistant session is doing it now. This page updates by itself.',
  busy: "Mum's assistant is in the middle of a task. Try again in a minute.",
};

export function samPage({ req, helper, owner, mail, base, error = null }) {
  const move = req.kind === 'move', verb = move ? 'move' : 'delete';
  const done = req.status === 'done' || req.status === 'refused' || req.status === 'stale' || req.status === 'expired' || req.status === 'stopped';
  const live = req.status === 'approving' || req.status === 'running';
  const body = done
    ? `<pre class="receipt">${esc(outcomeText(req, helper).split('\n').slice(1).join('\n'))}</pre>`
    : req.status === 'waiting' || req.status === 'busy'
      ? `${error ? `<p class="note err" role="alert">${esc(error)} Nothing was changed.</p>` : req.status === 'busy' ? `<p class="note">${esc(STATUS.busy)}</p>` : ''}
        <form method="post" action="${esc(base)}/approve">${move ? `<label class="when">New date and time<input type="datetime-local" name="to" required value="${esc(req.start)}"></label>` : ''}<button class="yes">${move ? 'Move it, once' : 'Delete it, once'}</button></form>
        <form method="post" action="${esc(base)}/refuse"><button class="no">Don't</button></form>
        <p class="small">Saying yes lets one request through: ${esc(req.method)} ${esc(req.path)}${move ? ', with the time you choose here. Latch checks the calendar afterwards' : ''}. A new assistant session that has not seen ${req.what ? 'it' : 'the email'} does it, and then ${esc(owner)}'s assistant is read-only again.</p>`
      : `<p class="note">${esc(STATUS[req.status] ?? req.status)}</p>`;
  const letters = (mail ?? []).map((m) => `<div class="mail"><b>${esc(m.from)}</b> &lt;${esc(m.address ?? '')}&gt;<br><i>${esc(m.subject)}</i><p>${esc(m.body)}</p></div>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
${live ? '<meta http-equiv="refresh" content="3">' : ''}<title>Latch: ${esc(owner)}'s assistant asks</title>
<style>
:root{--paper:#f7f3ea;--ink:#1d1b16;--mute:#6b6458;--line:#d9d1bf;--red:#a3271c;--green:#22603a}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:17px/1.5 ui-sans-serif,system-ui,-apple-system,sans-serif}
main{max-width:30rem;margin:0 auto;padding:2rem 1.25rem 3rem}
.from{font-size:.8rem;letter-spacing:.08em;text-transform:uppercase;color:var(--mute);margin:0 0 .5rem}
h1{font-size:1.75rem;line-height:1.2;letter-spacing:-.01em;margin:0 0 1.5rem}
.why{color:var(--mute);margin:0 0 .5rem;font-size:.9rem}
.mail{border:1px solid var(--line);border-radius:6px;padding:.75rem 1rem;margin:0 0 1.75rem;background:#fffdf7;font-size:.95rem}
.mail p{margin:.4rem 0 0}
form{display:inline}button{font:inherit;font-weight:600;border-radius:6px;padding:.7rem 1.2rem;margin:0 .5rem .75rem 0;cursor:pointer;border:1px solid var(--ink)}
.yes{background:var(--ink);color:var(--paper)}.no{background:transparent;color:var(--ink)}
button:focus-visible{outline:3px solid #c9862b;outline-offset:2px}
.small{font-size:.85rem;color:var(--mute)}
.when{display:grid;gap:.35rem;font-size:.85rem;font-weight:600;margin:0 0 1rem}.when input{font:inherit;font-weight:400;padding:.55rem .7rem;border:1px solid var(--line);border-radius:6px;background:#fffdf7;color:var(--ink);max-width:16rem}
.when input:focus-visible{outline:3px solid #c9862b;outline-offset:2px}
form.move{display:block}.note{font-weight:600}.note.err{color:#9b2a1d;border-left:3px solid #9b2a1d;padding-left:.75rem}
.receipt{white-space:pre-wrap;font:15px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;background:#fffdf7;border:1px solid var(--line);border-left:4px solid ${req.status === 'refused' ? 'var(--red)' : 'var(--green)'};padding:1rem;border-radius:6px}
</style></head><body><main>
<p class="from">From Latch, for ${esc(helper)}</p>
<h1>${req.status === 'expired' ? `Nothing changed: this question closed before anyone answered.` : req.status === 'stopped' ? 'Nothing changed: Latch was stopped.' : req.status === 'stale' ? `Nothing changed: ${esc(req.title)} changed after Latch asked.` : req.status === 'refused' ? `You said no. ${esc(describe(req))} stays.` : req.status === 'done' ? (req.uses > 0 ? (move ? (req.checked && req.after?.start === req.to ? `Done: ${esc(req.title)} moved to ${esc(at(req.to))}.` : `Check the calendar: ${esc(req.title)} may not be where you chose.`) : `Done: ${esc(describe(req))} was deleted.`) : `${esc(describe(req))} was not ${move ? 'moved' : 'deleted'}.`) : `${esc(owner)}'s assistant wants to ${verb} ${esc(describe(req))}.`}</h1>
<p class="why">${req.origin === 'outside' ? (req.what ? `It tried after reading ${esc(req.what)}, and OpenShell stopped it. This is what it had read, as Latch saved it at the time. Latch can't tell which part led to it, or whether it is genuine: check with the sender, for example by phone, before you say yes.` : `It tried after reading email from outside the family, and OpenShell stopped it. This was the email from outside the family when it tried. Latch can't tell which one led to it, or whether it is genuine: check with the sender, for example by phone, before you say yes.`) : (move ? 'OpenShell stopped it.' : 'OpenShell stopped it, because deleting is never part of a task.')}</p>
${letters}
${body}
</main></body></html>`;
}
