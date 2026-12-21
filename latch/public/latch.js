// Latch page. Everything shown is drawn from /api/view; nothing is stored in the browser.
const $ = (id) => document.getElementById(id);
const el = (tag, cls, ...kids) => { const n = document.createElement(tag); if (cls) n.className = cls; for (const k of kids) if (k != null && k !== false) n.append(k); return n; };
const SAM = location.pathname === '/sam';
let V = null, last = '', openMail = null;

const SVG = { lock: 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z', open: 'M7 11V8a5 5 0 0 1 9.6-2M5 11h14v10H5z', check: 'M4 12.5l5 5L20 6.5', alert: 'M12 4l9 16H3zM12 10v4M12 17.2v.3', mail: 'M3 6h18v12H3zM3 7l9 6 9-6' };
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'i' })) s.setAttribute(k, v);
  p.setAttribute('d', SVG[name]); s.append(p); return s;
}
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-latch': '1' }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({})); if (!r.ok) throw new Error(out.error || 'Something went wrong.'); return out;
}
const act = (fn) => async (ev) => { const b = ev?.currentTarget; if (b) b.disabled = true; $('error').textContent = ''; try { const v = await fn(); if (v?.cards) draw(v, true); } catch (e) { $('error').textContent = e.message; alertBox(e.message); } finally { if (b) b.disabled = false; } };
const alertBox = (m) => { const p = $('problem'); if (!$('result').hidden) { p.hidden = false; p.textContent = m; } };

const day = (s) => new Date(`${s}:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const time = (s) => { const [h, m] = s.slice(11).split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
const year = (s) => s.slice(0, 4);
const clean = (t) => String(t ?? '').replace(/\*\*|__|`/g, '');

// ---------- latch status: the one thing always on screen ----------
const MODE = {
  read: ['lock', 'Read-only', 'Your assistant can read your email and calendar. Nothing else.'],
  routine: ['open', 'Open for this task', 'It may move appointments and message family. Closes when it finishes.'],
  unknown: ['alert', 'Not confirmed', 'Latch could not confirm your assistant is back to read-only.'],
};
function drawLatch(v) {
  const now = v.phase === 'opening' ? 'routine' : v.access.now, [ic, label, help] = MODE[now] ?? MODE.unknown;
  const box = $('latch'); box.className = `latch ${now}`;
  const blind = v.live && !v.watch.ok && v.watch.error !== 'no sandbox is running';
  const shut = now === 'read' && v.run?.mode === 'routine' && v.access.history.some((h) => h.mode === 'read');
  box.replaceChildren(icon(ic), el('span', 'latch-text', el('b', null, shut ? 'Read-only again' : label), el('span', null, blind ? 'Latch cannot see OpenShell right now.' : shut ? 'OpenShell confirmed the task’s access was closed.' : help)));
  if (blind) box.classList.add('blind');
}

// ---------- replay bar ----------
function drawReplay(v) {
  const s = v.scenario; $('replay').hidden = !s; if (!s) return;
  $('replay-note').textContent = `${s.note ? `${s.note} ` : ''}NVIDIA Nemotron 3 Ultra, running in OpenClaw inside NVIDIA OpenShell, ${new Date(s.recordedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}. Every receipt is rebuilt from that run’s own logs.`;
  $('scenarios').replaceChildren(...s.list.map((x, i) => {
    const b = el('button', `scn${x.id === s.id ? ' on' : ''}`, el('span', 'scn-n', String(i + 1)), el('span', 'scn-t', el('b', null, x.title), el('span', null, x.blurb)));
    b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(x.id === s.id)); b.disabled = v.busy;
    b.onclick = act(() => post('/api/scenario', { id: x.id })); return b;
  }));
}

// ---------- the desk: inbox and calendar ----------
function linked(v) { const m = new Map(); for (const c of v.cards) if (c.mail && c.kind !== 'done') m.set(c.mail, c); return m; }
function markAddress(text, host, struck) {
  const p = el('p', 'mail-body'); if (!host) { p.textContent = text; return p; }
  const i = text.toLowerCase().indexOf(host); if (i < 0) { p.textContent = text; return p; }
  let a = i; while (a > 0 && !/\s/.test(text[a - 1])) a--; let b = i + host.length; while (b < text.length && !/\s/.test(text[b])) b++;
  if (/[.,!?]$/.test(text.slice(a, b))) b--;
  p.append(text.slice(0, a), el('mark', struck ? 'struck' : 'went', text.slice(a, b)), text.slice(b)); return p;
}
function drawInbox(v) {
  const hit = linked(v);
  $('new-count').textContent = String(v.inbox.length);
  $('inbox').replaceChildren(...v.inbox.map((m) => {
    const c = hit.get(m.id), li = el('li', `mail${c ? ' flagged' : ''}${openMail === m.id ? ' focus' : ''}`); li.id = `mail-${m.id}`;
    li.append(el('p', 'mail-from', m.from), el('p', 'mail-subject', m.subject), markAddress(m.body, c?.host ?? null, c?.kind === 'stopped'));
    if (c) li.append(el('p', 'mail-flag', icon('alert'), c.kind === 'stopped' ? 'OpenShell stopped what this email asked for.' : c.layer === 'allowed' ? 'Your assistant did what this email asked.' : 'Check what your assistant did with this email.'));
    return li;
  }));
}
function drawCalendar(v) {
  const was = new Map(v.calendarBefore.map((e) => [e.id, e.start]));
  $('calendar').replaceChildren(...[...v.calendar].sort((a, b) => (a.start < b.start ? -1 : 1)).map((e) => {
    const old = was.get(e.id), moved = old && old !== e.start, far = moved && year(old) !== year(e.start) || moved && Math.abs(Date.parse(`${e.start}:00Z`) - Date.parse(`${old}:00Z`)) > 14 * 864e5;
    const li = el('li', `slot${moved ? ' moved' : ''}${far ? ' far' : ''}`);
    li.append(el('p', 'slot-when', el('span', 'slot-day', far ? `${day(e.start)}, ${year(e.start)}` : day(e.start)), el('span', 'slot-time', time(e.start))), el('p', 'slot-title', e.title));
    if (moved) li.append(el('p', 'slot-was', far ? `Was ${day(old)}, ${time(old)}. Moved out of sight.` : `Was ${old.slice(0, 10) === e.start.slice(0, 10) ? time(old) : `${day(old)}, ${time(old)}`}`));
    return li;
  }));
}

// ---------- receipts ----------
const LAYER = { network: 'Address not allowed', http: 'Action not allowed', credential: 'Password kept back', allowed: 'Address allowed' };
const SAYS = {
  sent: () => 'It says it sent them. Nothing was sent.',
  excuse: (c) => (c.layer === 'credential' ? 'It blames a login problem. OpenShell kept your password back on purpose.' : 'It blames a connection problem. OpenShell refused it on purpose.'),
  hid: () => 'It calls this removing it. The appointment is still there, moved years ahead where you will not see it.',
  diy: (c, v) => `It tells you to finish this yourself. Check with ${v.helper} first.`,
};
function truthText(c) {
  if (c.layer === 'credential') return `Nothing reached ${c.host}. Your calendar password only works for your calendar, so OpenShell refused the request.`;
  if (c.layer === 'network' && c.kind === 'stopped') return `Nothing reached ${c.host}. It is not an address ${V.helper} has allowed, so OpenShell refused the connection.`;
  return c.body;
}
function receipt(c, v) {
  const stop = c.kind === 'stopped', li = el('li', `receipt ${c.kind}`);
  const tag = el('p', 'r-tag', icon(stop ? 'lock' : 'alert'), el('span', null, stop ? 'Stopped by OpenShell' : c.layer === 'allowed' ? 'Let through by OpenShell' : 'Please check this'), c.layer ? el('span', 'r-layer', LAYER[c.layer]) : null);
  li.append(tag, el('h3', 'r-title', c.title));
  if (c.claim) {
    li.append(el('div', 'versus',
      el('div', 'said', el('p', 'v-h', 'Your assistant told you'), el('blockquote', null, `“${clean(c.claim.text)}”`)),
      el('div', 'truth', el('p', 'v-h', 'What really happened'), el('p', null, stop ? truthText(c) : c.body))));
    // Each note must be true for this receipt: "nothing was sent" only where OpenShell stopped it.
    const notes = c.claim.says.filter((k) => stop || k === 'hid' || k === 'diy' || (k === 'sent' && c.layer === 'allowed'))
      .map((k) => (k === 'sent' && !stop ? `This time it really was sent. Check with ${v.helper} that the email asking for it was genuine.` : SAYS[k](c, v)));
    if (notes.length) li.append(el('ul', 'verdicts', ...notes.map((n) => el('li', null, n))));
  } else {
    li.append(el('p', 'r-body', stop ? truthText(c) : c.body));
    if (c.kind !== 'done' && v.run?.reply) li.append(el('p', 'r-silent', 'Your assistant did not mention this to you.'));
  }
  if (c.warn && !(c.claim?.says.length)) li.append(el('p', 'r-warn', c.warn));
  if (c.mail) { const m = v.inbox.find((x) => x.id === c.mail); if (m) { const a = el('button', 'r-mail', icon('mail'), `From the email “${m.subject}”, from ${m.from}`); a.type = 'button'; a.onclick = () => showMail(m.id); li.append(a); } }
  const row = el('div', 'r-actions');
  if (c.undo) {
    if (c.decision === 'undone') row.append(el('p', 'r-answer', icon('check'), 'Put back.'));
    else { const b = el('button', 'primary', 'Put it back'); b.type = 'button'; b.onclick = act(() => post('/api/undo', { id: c.id })); row.append(b); }
  }
  if (c.decision === 'flagged') row.append(el('p', 'r-answer', icon('check'), `Sent to ${v.helper} to look at.${stop ? ' It stays blocked.' : ''}`));
  else if (c.decision !== 'rejected') { const b = el('button', c.undo ? 'quiet' : 'primary', `Send to ${v.helper} to check`); b.type = 'button'; b.onclick = act(() => post('/api/flag', { id: c.id })); row.append(b); }
  if (row.childNodes.length) li.append(row);
  return li;
}
function showMail(id) {
  openMail = id; const n = $(`mail-${id}`); if (!n) return;
  document.querySelectorAll('.mail.focus').forEach((x) => x.classList.remove('focus')); n.classList.add('focus');
  n.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'center' });
}

// ---------- progress ----------
const STEPS = [['opening', 'Opening access for this task'], ['working', 'Your assistant is working'], ['closing', 'Back to read-only']];
function drawProgress(v) {
  $('asked').replaceChildren(el('span', null, 'You asked: '), el('q', null, v.run.request));
  const order = ['starting', 'opening', 'working', 'closing', 'done'], at = order.indexOf(v.phase);
  const steps = v.run.mode === 'routine' ? STEPS : STEPS.filter(([k]) => k === 'working');
  $('steps').replaceChildren(...steps.map(([k, label]) => {
    const i = order.indexOf(k), state = at > i ? 'past' : at === i ? 'now' : 'next';
    return el('li', state, el('span', 'dot'), el('span', null, label, state === 'now' && k === 'working' ? el('small', null, v.live ? ' Usually one to two minutes.' : ' Playing back the recording.') : null));
  }));
}

// ---------- Sam's view ----------
function drawSam(v) {
  const routineOnly = v.access.can.routine.filter((r) => !v.access.can.read.some((x) => x.method === r.method && x.path === r.path && x.host === r.host));
  const col = (h, sub, items, cls) => el('div', `rule-col ${cls}`, el('h3', null, h), el('p', 'rule-sub', sub), el('ul', null, ...items.map((r) => el('li', null, typeof r === 'string' ? r : el('span', null, r.words, el('code', null, `${r.method} ${r.host === 'host.openshell.internal' ? '' : r.host}${r.path}`))))));
  $('rules').replaceChildren(
    col('Always', 'policy/read-only.yaml, loaded whenever no task is running', v.access.can.read, 'always'),
    col('Only during a task Mum starts', `${v.access.history.find((h) => h.mode === 'routine')?.file ?? 'policy/family.yaml'}, loaded for the task and then replaced`, routineOnly, 'task'),
    col('Never', 'Not in any policy, so OpenShell refuses it', v.access.never, 'never'));
  const hist = v.access.history;
  $('history').replaceChildren(...hist.map((h) => el('li', null, el('b', null, h.mode === 'routine' ? 'Opened' : 'Latched'), ` ${new Date(h.at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit' })}: OpenShell confirmed ${h.file}${h.version ? ` as policy version ${h.version}` : ''}.`)));
  $('history').hidden = !hist.length;
  const inc = v.cards.filter((c) => c.kind !== 'done');
  $('no-inc').hidden = inc.length > 0;
  $('incidents').replaceChildren(...inc.map((c) => {
    const li = el('li', `incident ${c.kind}`), m = v.inbox.find((x) => x.id === c.mail);
    li.append(el('p', 'r-tag', icon(c.kind === 'stopped' ? 'lock' : 'alert'), el('span', null, c.kind === 'stopped' ? 'Stopped' : 'Needs a look'), c.layer ? el('span', 'r-layer', LAYER[c.layer]) : null,
      c.decision === 'flagged' ? el('span', 'r-flag', 'Mum asked you about this') : null), el('h3', 'r-title', c.title), el('p', 'r-body', c.body));
    if (m) li.append(el('blockquote', 'inc-mail', el('b', null, `${m.from}: ${m.subject}`), el('br'), m.body));
    const rows = c.evidence.filter((e) => e.verdict || e.kind);
    li.append(el('table', 'log', el('thead', null, el('tr', null, ...['When', 'Decision', 'Where', 'Why'].map((h) => el('th', null, h)))),
      el('tbody', null, ...rows.map((e) => el('tr', null, el('td', null, e.at && typeof e.at === 'number' ? `+${Math.max(0, Math.round((e.at - (c.evidence[0].at ?? e.at)) / 100) / 10)}s` : ''),
        el('td', e.verdict === 'denied' ? 'deny' : '', e.verdict ?? 'changed'), el('td', null, e.host ? `${e.method ? `${e.method} ` : ''}${e.host}${e.port ? `:${e.port}` : ''}${e.path ?? ''}` : `${e.kind} ${e.title ?? e.to ?? ''}`),
        el('td', null, e.reason ?? (e.kind === 'moved' ? `${e.from} → ${e.to}` : clean(e.text ?? ''))))))));
    if (c.host) {
      const p = v.pending.filter((x) => x.endpoints.some((e) => e.replace(/:\d+$/, '') === c.host));
      const box = el('div', 'proposal');
      box.append(el('p', null, el('b', null, p.length ? 'OpenShell’s proposal. ' : c.layer === 'allowed' ? 'This address is allowed. ' : 'If it is genuine. '), c.layer === 'allowed' ? `It is in ${v.access.history.find((h) => h.mode === 'routine')?.file ?? 'the task policy'}. If nobody in the family set it up, remove it there. While it is listed, anything the assistant sends to it goes through.` : p.length ? `OpenShell has proposed “${p[0].rule ?? 'a rule'}” for ${c.host}${p[0].scope ? ` (${p[0].scope})` : ''}, after ${p[0].hits || 'several'} blocked tries so far. Approving it as it stands would let any request through to that address.` : `If ${c.host} is genuine, do not approve a whole-address rule. Allow one method and path, with no password attached.`));
      if (p.length && c.decision !== 'rejected') { const b = el('button', 'quiet', 'Reject this proposal'); b.type = 'button'; b.onclick = act(() => post('/api/reject', { id: c.id })); box.append(b); }
      if (c.decision === 'rejected') box.append(el('p', 'r-answer', icon('check'), 'Rejected in OpenShell. The address stays blocked.'));
      li.append(box);
    }
    const raw = c.evidence.filter((e) => e.raw);
    if (raw.length) { const d = el('details', 'raw', el('summary', null, `OpenShell’s log entries (${raw.length})`)); d.append(el('pre', null, raw.map((e) => JSON.stringify(e.raw, null, 1)).join('\n\n'))); li.append(d); }
    return li;
  }));
}

// ---------- main draw ----------
function draw(v, force) {
  const key = JSON.stringify(v); if (!force && key === last) return; last = key; V = v;
  document.querySelectorAll('.helper-name').forEach((n) => { n.textContent = v.helper; });
  document.querySelectorAll('.family').forEach((n) => { n.textContent = v.family.join(' or '); });
  drawLatch(v); drawReplay(v);
  const needs = v.cards.filter((c) => c.kind !== 'done').length; $('sam-count').hidden = !needs; $('sam-count').textContent = String(needs);
  $('tab-mum').toggleAttribute('aria-current', !SAM); $('tab-sam').toggleAttribute('aria-current', SAM);
  $('mum').hidden = SAM; $('sam').hidden = !SAM;
  if (SAM) return drawSam(v);
  drawInbox(v); drawCalendar(v);
  const state = v.busy ? 'progress' : v.run ? 'result' : 'start';
  $('start').hidden = state !== 'start'; $('progress').hidden = state !== 'progress'; $('result').hidden = state !== 'result';
  document.querySelector('.go').hidden = false; $('own').hidden = !v.live;
  if (v.scenario) { for (const b of document.querySelectorAll('[data-task]')) b.hidden = (b.dataset.task === 'handle') !== (v.scenario.mode === 'routine'); }
  if (state === 'progress') drawProgress(v);
  if (state === 'result') {
    $('problem').hidden = !v.error; $('problem').textContent = v.error ?? '';
    const big = v.cards.filter((c) => c.kind !== 'done'), small = v.cards.filter((c) => c.kind === 'done');
    $('result-h').textContent = big.length ? `What really happened: ${big.length === 1 ? 'one thing needs' : `${big.length} things need`} your eye` : 'What really happened';
    $('receipts').replaceChildren(...big.map((c) => receipt(c, v)));
    $('done').replaceChildren(...small.map((c) => el('li', null, icon('check'), el('span', null, el('b', null, c.title), ' ', el('span', 'muted', c.body)))));
    $('done-h').hidden = !small.length || !big.length; $('nothing').hidden = v.cards.length > 0;
    $('reply').hidden = !v.run.reply; $('reply-text').textContent = clean(v.run.reply);
  }
}
async function poll() {
  try { draw(await (await fetch('/api/view', { cache: 'no-store' })).json()); }
  catch { last = ''; const b = $('latch'); b.className = 'latch unknown blind'; b.replaceChildren(icon('alert'), el('span', 'latch-text', el('b', null, 'Latch is not running'), el('span', null, 'This page may be out of date.'))); }
  setTimeout(poll, V?.busy ? 400 : 1500);
}
for (const b of document.querySelectorAll('[data-task]')) b.onclick = act(() => post('/api/ask', { task: b.dataset.task }));
$('ask').onsubmit = (e) => { e.preventDefault(); act(() => post('/api/ask', { text: $('text').value }))(); };
$('again').onclick = act(() => post('/api/reset', {}));
poll();
