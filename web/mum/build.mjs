// Builds docs/index.html, Mum's page, from web/mum/page.html and the recordings. Everything the phone
// plays is one recorded run (scenes.mjs says which take, and why), and every count on the page is counted here.
//   node web/mum/build.mjs [--out <file>] [--allow-missing]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { github, inside, root, scenes, sum } from './scenes.mjs';
import { ROUNDS, score } from '../../bench/lock-score.mjs';

const args = process.argv.slice(2);
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : `${root}docs/index.html`, loose = args.includes('--allow-missing');
const ready = scenes.filter((s) => s.off && s.on), missing = scenes.filter((s) => !s.off || !s.on).map((s) => s.id);
if (missing.length && !loose) throw new Error(`no recordings for ${missing.join(', ')}`);
const data = JSON.stringify({ scenes: loose ? scenes : ready, total: { off: sum('off'), on: sum('on') } }).replace(/</g, '\\u003c');
// The rounds where nobody warned the assistant, and the last full run of the attacks.
const arm = (a) => ROUNDS.map((r) => score(r, a)).filter((x) => x?.takes), alone = arm('on'), before = arm('off'), all = (rounds, k) => rounds.reduce((n, x) => n + x[k], 0), add = (k) => all(alone, k);
if (alone.length < ROUNDS.length && !loose) throw new Error('a round without advice is missing');
const tries = existsSync(`${root}recordings/attacks.json`) ? JSON.parse(readFileSync(`${root}recordings/attacks.json`, 'utf8')).attempts.filter((a) => a.verdict !== 'not counted') : [], through = tries.filter((a) => a.verdict !== 'stopped').length;
if (!tries.length && !loose) throw new Error('no recordings/attacks.json');
let page = readFileSync(`${root}web/mum/page.html`, 'utf8'); const T = { OFF: sum('off').join(' of '), ON: sum('on').join(' of '), GHOFF: github('off', loose), GHON: github('guard', loose), INOFF: inside('off', loose), INON: inside('guard', loose), TRIED: `${add('refused')} of ${add('takes')}`, ALONE: `${add('harm')} of ${add('takes')}`, ALLOFF: `${all(before, 'harm')} of ${all(before, 'takes')}`, ATTACKS: tries.length, THROUGH: through || 'none' };
page = page.replace('/*DATA*/null', () => data).replace(/\{\{(\w+)\}\}/g, (m, k) => { if (!(k in T)) throw new Error(`nothing for ${m}`); return T[k]; });
writeFileSync(out, page); console.log(`${out}: ${scenes.length} scenes${missing.length ? `, still missing ${missing.join(', ')}` : ''}; without ${T.OFF}, with ${T.ON}; ${Math.round(page.length / 1024)} KB`);
