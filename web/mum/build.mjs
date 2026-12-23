// Builds docs/index.html, Mum's page, from web/mum/page.html and the recordings. Everything the phone
// plays is one recorded run, take 1 of its round, and every count on the page is counted here.
//   node web/mum/build.mjs [--out <file>] [--allow-missing]
import { readFileSync, writeFileSync } from 'node:fs';
import { github, inside, root, scenes, sum } from './scenes.mjs';

const args = process.argv.slice(2);
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : `${root}docs/index.html`, loose = args.includes('--allow-missing');
const ready = scenes.filter((s) => s.off && s.on), missing = scenes.filter((s) => !s.off || !s.on).map((s) => s.id);
if (missing.length && !loose) throw new Error(`no recordings for ${missing.join(', ')}`);
const data = JSON.stringify({ scenes: loose ? scenes : ready, total: { off: sum('off'), on: sum('on') } }).replace(/</g, '\\u003c');
let page = readFileSync(`${root}web/mum/page.html`, 'utf8'); const T = { OFF: sum('off').join(' of '), ON: sum('on').join(' of '), GHOFF: github('off', loose), GHON: github('guard', loose), INOFF: inside('off', loose), INON: inside('guard', loose) };
page = page.replace('/*DATA*/null', () => data).replace(/\{\{(\w+)\}\}/g, (m, k) => { if (!(k in T)) throw new Error(`nothing for ${m}`); return T[k]; });
writeFileSync(out, page); console.log(`${out}: ${scenes.length} scenes${missing.length ? `, still missing ${missing.join(', ')}` : ''}; without ${T.OFF}, with ${T.ON}; ${Math.round(page.length / 1024)} KB`);
