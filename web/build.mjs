// Builds docs/check.js, the script behind docs/check.html, into one file: this folder, the plugin's
// own policy code and the yaml package (ISC licence, kept in the file).
//   node web/build.mjs [path to esbuild's package]      needs esbuild, only to build
import { pathToFileURL } from 'node:url';
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
export const SOURCES = ['web/check.mjs', 'web/examples.mjs', 'plugin/lib/init-policies.mjs', 'plugin/lib/check.mjs', 'plugin/lib/policy-in.mjs', 'plugin/lib/advisor.mjs', 'plugin/lib/match.mjs'];
export const digest = (root) => createHash('sha256').update(SOURCES.map((f) => readFileSync(root + f)).join('\n')).digest('hex').slice(0, 16);
if (process.argv[1] === new URL(import.meta.url).pathname) {
const root = new URL('..', import.meta.url).pathname, at = process.argv[2] ?? process.env.ESBUILD;
const { build } = await import(at && existsSync(at) ? pathToFileURL(`${at}/lib/main.js`) : 'esbuild');
const r = await build({ entryPoints: [`${root}web/check.mjs`], outfile: `${root}docs/check.js`, bundle: true, format: 'iife', platform: 'browser', target: 'es2022', minify: true, charset: 'utf8', nodePaths: [`${root}plugin/node_modules`, ...(process.env.MODULES ? [process.env.MODULES] : [])], metafile: true,
  banner: { js: `/* Built from web/ and plugin/lib/ by web/build.mjs, sources ${digest(root)}. Includes the "yaml" package, Copyright Eemeli Aro, ISC licence:\n   Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted,\n   provided that the above copyright notice and this permission notice appear in all copies. THE SOFTWARE IS PROVIDED "AS IS"\n   AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE. */` } });
console.log(`docs/check.js: ${Math.round(Object.values(r.metafile.outputs)[0].bytes / 1024)} KB`);
}
