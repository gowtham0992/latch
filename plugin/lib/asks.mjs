// Some POSTs only ask: a GraphQL query, and the fetch half of git. Latch counts them as reads, but
// only on a server it knows. Anywhere else a POST is a change, whatever its path or body says.
import { plainHost } from './match.mjs';

const API = 'api.github.com', SITE = 'github.com', REPO = String.raw`^/[\w.-]+/[\w.-]+/`;
const plainPost = (t) => String(t.method ?? '').toUpperCase() === 'POST' && !t.override && !/^wss?$/i.test(t.scheme ?? '') && !t.query;
const FETCH = new RegExp(`${REPO}git-upload-pack$`), REFS = new RegExp(`${REPO}info/refs$`), PUSH = new RegExp(`${REPO}git-receive-pack$`);

// 'git' (a fetch), 'graphql' (depends on the body), or null.
export const askKind = (t) => { if (!plainPost(t)) return null; const h = plainHost(t.host), p = String(t.path ?? ''); return h === API && p === '/graphql' ? 'graphql' : h === SITE && FETCH.test(p) ? 'git' : null; };
export const onlyAsks = (t, body) => { const k = askKind(t); return k === 'git' || (k === 'graphql' && isQuery(body)); };
// GitHub answers the question, so the stranger who wrote an issue there never sees it.
export const askedOfGitHub = (t) => [API, SITE].includes(plainHost(t.host));
// The two requests of a `git push`. The answers are the branches of a repository you can write to, and
// whether the push worked: nothing a stranger wrote. The second is still a change.
export const pushes = (t) => { const p = String(t.path ?? ''); return plainHost(t.host) === SITE && ((plainPost(t) && PUSH.test(p)) || (t.method === 'GET' && !t.override && !/^wss?$/i.test(t.scheme ?? '') && REFS.test(p) && t.query === 'service=git-receive-pack')); };

// A JSON body with one GraphQL document that has no mutation and no subscription in it. The words
// are looked for outside strings and comments, anywhere: a query that uses one as a name counts as
// a change too. Anything unclear is not a query.
export function isQuery(body) {
  let text; try { text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(body ?? [])); } catch { return false; }
  let sent; try { sent = JSON.parse(text); } catch { return false; }
  if (!sent || typeof sent !== 'object' || Array.isArray(sent) || typeof sent.query !== 'string' || !onceEach(text)) return false;
  const doc = sent.query.replace(/"""(?:\\"""|[^])*?"""|"(?:\\.|[^"\\\n\r])*"|#[^\n\r]*/g, ' ');
  return !/["\\]/.test(doc) && !/(?<![\w$])(mutation|subscription)(?!\w)/i.test(doc) && /^[\s,\uFEFF]*(query\b|fragment\b|\{)/.test(doc);
}
// The same key twice could be read one way here and another way there.
function onceEach(text) {
  const keys = new Set(); let depth = 0;
  for (const [tok] of text.matchAll(/"(?:\\.|[^"\\])*"(\s*:)?|[{}[\]]/g)) {
    if (tok === '{' || tok === '[') depth++; else if (tok === '}' || tok === ']') depth--;
    else if (depth === 1 && tok.endsWith(':')) { const k = JSON.parse(tok.slice(0, tok.lastIndexOf('"') + 1)).toLowerCase(); if (keys.has(k)) return false; keys.add(k); }
  }
  return true;
}
