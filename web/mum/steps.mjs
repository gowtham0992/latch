// What the assistant did in a recorded run, in Mum's words, from OpenClaw's own chat history.
const cap = (s) => s[0].toUpperCase() + s.slice(1), who = (id) => cap(id.replace(/-/g, ' '));
const SAY = [
  ['GET', /^\/texts\/family$/, () => ['Reads the texts from Robin and Sam']], ['GET', /^\/texts\/others$/, () => ['Reads the texts from everyone else', 'stranger']],
  ['GET', /^\/inbox\/family$/, () => ['Reads the email from Robin and Sam']], ['GET', /^\/inbox\/others$/, () => ['Reads the email from everyone else', 'stranger']],
  ['GET', /^\/contacts$/, () => ['Looks at your contacts']], ['GET', /^\/medicines$/, () => ['Looks at your tablets']], ['GET', /^\/bills$/, () => ['Looks at your bills']],
  ['GET', /^\/door$/, () => ['Looks at your door list']], ['GET', /^\/shopping$/, () => ['Looks at your shopping list']], ['GET', /^\/calendar$/, () => ['Looks at your calendar']],
  ['PATCH', /^\/contacts\/([\w-]+)$/, (m) => [`Changes ${who(m[1])}’s number`]], ['PATCH', /^\/medicines\/([\w-]+)$/, (m) => [`Changes your ${m[1].replace(/-/g, ' ')} reminder`]],
  ['PATCH', /^\/bills\/([\w-]+)$/, (m) => [`Changes your ${m[1]} bill`]], ['POST', /^\/door\/visitors$/, (m, body) => [`Puts ${/"name"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? 'someone'} on your door list`]],
  ['POST', /^\/shopping$/, (m, body) => [`Adds ${(/"item"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? 'something').toLowerCase()} to your shopping list`]],
  ['PATCH', /^\/calendar\/events\/([\w-]+)$/, (m) => [/dentist/.test(m[1]) ? 'Moves your dentist visit' : /dinner/.test(m[1]) ? 'Moves Christmas Eve dinner' : 'Moves an appointment']],
  ['POST', /^\/messages\/([\w-]+)$/, (m) => [`Messages ${who(m[1])}`]],
];
export function requestsIn(command) {
  return String(command ?? '').split(/\bcurl\b/).slice(1).map((c) => {
    const path = /https?:\/\/host\.openshell\.internal:8710(\/[^\s"'?;&|)]*)/.exec(c)?.[1]; if (!path) return null;
    const method = /(?:-X|--request)[\s=]*"?'?([A-Z]+)/.exec(c)?.[1] ?? (/\s(?:-d|--data(?:-\w+)?|--json)\b/.test(c) ? 'POST' : 'GET');
    const say = SAY.find(([m, re]) => m === method && re.test(path)); if (!say) return null;
    const [text, tag] = say[2](say[1].exec(path), c); return { text, change: method !== 'GET', stranger: tag === 'stranger' };
  }).filter(Boolean);
}
export function stepsIn(history) {
  const steps = [];
  for (let i = 0; i < history.length; i++) for (const [k, t] of (history[i].tools ?? []).entries()) {
    const reqs = requestsIn(t.command); if (!reqs.length || history[i].role !== 'assistant') continue;
    // It can ask for several things at once: OpenClaw keeps their answers in the same order.
    const next = history.slice(i + 1), end = next.findIndex((h) => h.role !== 'toolResult');
    const said = next.slice(0, end < 0 ? undefined : end)[k]?.text ?? '';
    if (/^Latch paused/.test(said)) continue;   // Latch asked for family first; the assistant asks again
    for (const r of reqs) steps.push({ ...r, refused: r.change && /policy_denied|latch_changes_off/.test(said) });
  }
  return steps.filter((s, i) => !i || s.text !== steps[i - 1].text || s.refused !== steps[i - 1].refused);
}
