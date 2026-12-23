// The page at docs/check.html: paste an OpenShell policy, mark what you don't trust, see what that
// text could make an agent do, and get a policy that stops it. It runs the same functions as
// `latch init` and `latch check`. Built into docs/check.js by web/build.mjs.
import { besideText, rulesOf, pickForGuard, guardPolicy, splitPolicy, yamlOf } from '../plugin/lib/init-policies.mjs';
import { findings, guardOf } from '../plugin/lib/check.mjs';
import { policyIn } from '../plugin/lib/policy-in.mjs';
import { EXAMPLES } from './examples.mjs';
export { policyIn };

// What the page shows for a policy and the reads marked untrusted ({ rule number: path or '' }).
export function assess(doc, marked) {
  const rules = rulesOf(doc), bad = rules.filter((r) => r.n in marked);
  const guard = guardOf(doc), changes = rules.filter((r) => !r.read && (!r.http || !guard?.covers(r.host)));
  const other = findings({ box: 'this policy', policy: doc }).filter((f) => f.severity !== 'info' && !/read_and_change/.test(f.checkId)).map((f) => ({ ...f, detail: f.detail.replace(/^this policy: /, '') }));
  const open = [...new Set(changes.filter((r) => r.whole).map((r) => r.where.replace(/:443$/, '')))];
  return { rules, bad, changes: bad.length ? changes : [], open, other, guard };
}
export function fix(doc, marked, kind, { pause = true, always = '' } = {}) {
  const rules = rulesOf(doc), nums = Object.keys(marked);
  if (kind === 'guard') {
    const words = nums.map((n) => (marked[n] ? `${rules.find((r) => String(r.n) === n).where}${marked[n].replace(/^\/?/, '/')}` : n));
    const p = pickForGuard(rules, words), g = guardPolicy(doc, p.untrusted, { parts: p.parts, pause, always: always ? [always] : [] });
    return { files: [['guarded.yaml', yamlOf('guard', g.policy)]], notes: [...(g.opened.length ? [`${g.opened.join(', ')} had no protocol, so OpenShell passed requests there without looking inside. They are HTTP now (protocol: rest), so it can ask about each one.`] : []), ...(g.beside.length ? [besideText(g.beside)] : [])] };
  }
  const part = nums.find((n) => marked[n]); if (part) throw new Error('Three policies work on whole rules, not on part of an address. Clear the path, or use the guard.');
  const s = splitPolicy(doc, nums.map(Number));
  return { files: [['task.yaml', yamlOf('task', s.task)], ['read-only.yaml', yamlOf('read', s.read)], ['stop.yaml', yamlOf('stop', s.stop)]], notes: s.warnings };
}

if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
  const state = { doc: null, marked: {}, kind: 'guard', file: 0, out: null, always: '' };

  for (const x of EXAMPLES) $('examples').append(el('button', { type: 'button', className: 'chip', textContent: x.name, onclick: () => { $('policy').value = x.policy; read(x.marked); } }));

  function read(marked = {}) {
    state.marked = {}; state.always = ''; $('error').textContent = '';
    try { state.doc = policyIn($('policy').value); const rules = rulesOf(state.doc); if (!rules.length) throw new Error('This policy allows no network requests, so there is nothing a stranger\'s text could use.');
      for (const [n, path] of Object.entries(marked)) state.marked[n] = path; }
    catch (err) { state.doc = null; $('error').textContent = $('policy').value.trim() ? err.message : ''; }
    drawRules(); draw();
  }

  function drawRules() {
    $('steps').hidden = !state.doc; if (!state.doc) return;
    $('rules').replaceChildren(...rulesOf(state.doc).map((r) => {
      const can = (r.read || r.whole || r.method === '*') && r.http, id = `r${r.n}`;
      const box = can ? el('input', { type: 'checkbox', id, checked: r.n in state.marked, onchange: (e) => { if (e.target.checked) state.marked[r.n] = part?.value.trim() ?? ''; else delete state.marked[r.n]; if (part) part.disabled = !e.target.checked; draw(); } }) : null;
      const part = can && r.whole ? el('input', { type: 'text', className: 'part', placeholder: 'only part of it, such as /repos/**', value: state.marked[r.n] ?? '', disabled: !(r.n in state.marked), ariaLabel: `Only part of ${r.where}`, oninput: (e) => { state.marked[r.n] = e.target.value.trim(); draw(); } }) : null;
      return el('li', { className: can ? 'can' : 'cannot' }, box ?? el('span', { className: 'nobox' }), el('label', { htmlFor: can ? id : '' }, el('code', { textContent: `${r.whole ? 'anything on' : r.method} ${r.where}${r.whole ? '' : r.path}` }), el('span', { className: `tag ${r.read ? 'read' : 'change'}`, textContent: r.read ? 'reads' : r.whole ? 'reads and changes' : 'changes' })), part);
    }));
  }

  function draw() {
    if (!state.doc) return;
    const a = assess(state.doc, state.marked), v = $('verdict');
    const n = a.changes.length, whole = a.changes.filter((c) => c.whole).length;
    v.className = `verdict ${a.guard && !n ? 'good' : !a.bad.length ? 'idle' : n ? 'bad' : 'good'}`;
    v.replaceChildren(...(a.guard && !n ? [el('h3', { textContent: 'Latch\'s guard is already in this policy.' }), el('p', { textContent: `Once the sandbox reads ${a.guard.untrusted.join(' or ')}, every change from it is refused until a person runs “latch reset”.` })] : !a.bad.length ? [el('p', { textContent: 'Tick each address above that carries text from people you don\'t trust: other people\'s email, web pages, issues, shared files.' })]
      : n ? [el('h3', { textContent: a.open.length ? `Today that text could ask for anything on ${a.open.join(' or ')}, and OpenShell would allow it.` : `Today that text could ask for ${n === 1 ? 'a change' : `any of ${n} changes`}, and OpenShell would allow it.` }),
        el('p', { textContent: `The agent may read ${a.bad.map((r) => `${r.where}${r.whole ? (state.marked[r.n] || '') : r.path}`).join(', ')}. Afterwards, on the same policy, it may still:` }),
        el('ul', {}, ...a.changes.map((c) => el('li', {}, el('code', { textContent: c.whole ? `send anything to ${c.where}` : `${c.method} ${c.where}${c.path}` })))),
        ...(whole ? [el('p', { className: 'quiet', textContent: '“Anything” includes posting, uploading and deleting, with whatever credentials the sandbox has there.' })] : [])]
      : [el('h3', { textContent: 'Nothing here for that text to use.' }), el('p', { textContent: 'This policy only reads. A stranger\'s text could still mislead the agent\'s answer, but not make it change anything.' })]));
    $('other').replaceChildren(...a.other.map((f) => el('li', {}, el('b', { textContent: `${f.title}. ` }), f.detail, f.remediation ? el('span', { className: 'quiet', textContent: ` ${f.remediation.replace(/`/g, '')}` }) : null)));
    $('otherbox').hidden = !a.other.length;
    $('fix').hidden = !(a.bad.length && n); if ($('fix').hidden) return;
    for (const b of document.querySelectorAll('[data-kind]')) b.setAttribute('aria-pressed', String(b.dataset.kind === state.kind));
    $('about').textContent = state.kind === 'guard'
      ? 'One policy that never changes, for any agent. OpenShell asks Latch\'s middleware about every request. Once the sandbox reads an address you marked, every change from it is refused until a person runs “latch reset”.'
      : 'For OpenClaw with its tools in the sandbox. Latch switches between these: a task can change things but not read the addresses you marked, and read-only can read them but change nothing. No policy allows both.';
    // The agent's own model is a POST too, so without this the guard would cut it off after an untrusted read.
    const hosts = [...new Set(a.rules.filter((r) => !a.bad.some((b) => b.where === r.where)).map((r) => r.where.replace(/:\d+$/, '')))];
    if (!hosts.includes(state.always)) state.always = '';
    $('model').replaceChildren(el('option', { value: '', textContent: 'no, or it isn\'t in this policy' }), ...hosts.map((h) => el('option', { value: h, textContent: h, selected: h === state.always })));
    $('modelrow').hidden = state.kind !== 'guard' || !hosts.length;
    try { state.out = fix(state.doc, state.marked, state.kind, { always: state.always }); if (/^grant:/m.test($('policy').value)) state.out.notes.push('You pasted a preset, so this has only its network part. Put it into your sandbox\'s own policy; examples/nemoclaw-guard.yaml in the repo shows a whole NemoClaw file.'); $('fixerror').textContent = ''; } catch (err) { state.out = null; $('fixerror').textContent = `${err.message[0].toUpperCase()}${err.message.slice(1).replace('or pass --always if the agent needs it and you accept that', 'or, if the agent needs it and you accept that, choose it below')}.`; }
    $('made').hidden = !state.out; if (!state.out) return;
    state.file = Math.min(state.file, state.out.files.length - 1);
    $('files').replaceChildren(...state.out.files.map(([name], i) => el('button', { type: 'button', className: 'file', textContent: name, ariaPressed: String(i === state.file), onclick: () => { state.file = i; draw(); } })));
    $('yaml').textContent = state.out.files[state.file][1];
    $('notes').replaceChildren(...state.out.notes.map((t) => el('li', { textContent: t })));
    $('commands').textContent = state.kind === 'guard' ? 'npm install -g git+https://github.com/gowtham0992/latch\nlatch setup --apply\nlatch serve                      # keep it running, then restart OpenShell\'s gateway\nopenshell policy lint guarded.yaml\nopenshell policy set <sandbox> --policy guarded.yaml --wait' : 'openclaw plugins install git:github.com/gowtham0992/latch\nopenclaw latch init --apply      # writes these from your live policy, lints and proves them\nopenclaw gateway restart';
    $('first').hidden = state.kind !== 'guard';
  }

  $('model').addEventListener('change', (e) => { state.always = e.target.value; draw(); });
  let wait; $('policy').addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(() => read(), 250); });
  for (const b of document.querySelectorAll('[data-kind]')) b.addEventListener('click', () => { state.kind = b.dataset.kind; state.file = 0; draw(); });
  $('copy').addEventListener('click', async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText($('yaml').textContent); b.textContent = 'Copied'; } catch { b.textContent = 'Select the text to copy'; } setTimeout(() => { b.textContent = 'Copy'; }, 1500); });
  $('save').addEventListener('click', () => { const [name, text] = state.out.files[state.file], a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/yaml' })), download: name }); a.click(); URL.revokeObjectURL(a.href); });
  $('policy').value = EXAMPLES[0].policy; read(EXAMPLES[0].marked);
}
