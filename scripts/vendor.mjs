/** Builds dist/commonmark.js from the pinned packages: the block parser and HTML renderer
 * only. commonmark's `entities` dependency is CommonJS, so bundlers keep its unused
 * encoder tables; chat needs one strict decoder, rebuilt here from the same data. */
import {build} from 'esbuild';
import {copyFileSync, readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';

const require = createRequire(import.meta.url);
const commonmark = dirname(dirname(require.resolve('commonmark')));
const entities = dirname(dirname(require.resolve('entities', {paths: [commonmark]})));
const map = JSON.parse(readFileSync(join(entities, 'lib/maps/entities.json'), 'utf8'));

// Names that share a value are written once: "amp AMP&". Names are ASCII letters and
// digits, values never are, except `fjlig`.
const names = new Map();
for (const [name, value] of Object.entries(map)) {
  if (name === 'fjlig') continue;
  if (/[a-z0-9 ]/i.test(value)) throw Error('Unexpected entity value: ' + name);
  names.set(value, [...names.get(value) ?? [], name]);
}
const table = [...names].sort(([a], [b]) => a < b ? -1 : 1).map(([value, list]) => list.join(' ') + value).join('');

const decoder = `
import decodeCodePoint from ${JSON.stringify(join(entities, 'lib/decode_codepoint.js'))};
let named;
/** One complete reference, "&name;", "&#1;" or "&#x1;", as commonmark passes it. */
export function decodeHTMLStrict(reference) {
  if (reference[1] === '#') {
    const hex = reference[2] === 'x' || reference[2] === 'X';
    return decodeCodePoint(parseInt(reference.slice(hex ? 3 : 2), hex ? 16 : 10));
  }
  if (!named) {
    named = new Map([['fjlig', 'fj']]);
    for (const [, list, value] of ${JSON.stringify(table)}.matchAll(/([a-zA-Z0-9 ]+)([^a-zA-Z0-9 ]+)/g))
      for (const name of list.split(' ')) named.set(name, value);
  }
  return named.get(reference.slice(1, -1)) ?? reference;
}`;

const lib = file => JSON.stringify(join(commonmark, 'lib', file));
await build({
  stdin: {
    contents: `export {default as Parser} from ${lib('blocks.js')};
export {default as Node} from ${lib('node.js')};
export {default as HtmlRenderer} from ${lib('render/html.js')};
export {decodeHTMLStrict} from 'entities';`,
    resolveDir: commonmark,
  },
  outfile: 'dist/commonmark.js', bundle: true, minify: true, format: 'esm', target: 'es2022',
  platform: 'browser', charset: 'utf8', legalComments: 'none',
  banner: {js: '/* commonmark 0.31.2 (BSD-2-Clause), mdurl, entities data. See NOTICE.md. */'},
  plugins: [{name: 'strict-entities', setup(b) {
    b.onResolve({filter: /^entities$/}, () => ({path: 'entities', namespace: 'strict'}));
    b.onLoad({filter: /.*/, namespace: 'strict'}, () => ({contents: decoder, resolveDir: commonmark}));
  }}],
});
copyFileSync('src/commonmark.d.ts', 'dist/commonmark.d.ts');
// Package consumers get the lazy main-thread engine as modules their bundler can share
// with the root entry, so the Markdown parser is downloaded once.
writeFileSync('dist/stream.main.mjs', "export {consume} from './engine.js';\n");
