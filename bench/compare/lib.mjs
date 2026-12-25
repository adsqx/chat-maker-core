/** Shared bundling rules: esbuild, minified, one copy of each framework, this checkout of
 * Core and the adapters (sibling directories, built). */
import {build} from 'esbuild';
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export const here = dirname(fileURLToPath(import.meta.url));
export const root = resolve(here, '../../..');
export const core = join(root, 'chat-maker-core');
export const framework = /^(react|react-dom|solid-js|@angular|rxjs)(\/|$)/;
export const gzip = bytes => gzipSync(bytes, {level: 9}).length;
const manifest = dir => JSON.parse(readFileSync(join(dir, 'package.json')));
export const version = name => manifest(join(here, 'node_modules', name)).version;
const target = value => typeof value === 'string' ? value : value.import ?? value.default;

const local = {name: 'local', setup(b) {
  b.onResolve({filter: /^@adsq\/chat-maker-/}, args => {
    const [, name, sub = ''] = /^@adsq\/chat-maker-([a-z]+)\/?(.*)$/.exec(args.path);
    const dir = join(root, name === 'core' ? 'chat-maker-core' : name + '-chat-maker');
    return {path: join(dir, target(manifest(dir).exports[sub ? './' + sub : '.']))};
  });
  // Adapters have their own framework copies for tests; a bundle must hold only one.
  b.onResolve({filter: framework}, args => args.pluginData === 'once' ? undefined :
    b.resolve(args.path, {resolveDir: here, kind: args.kind, pluginData: 'once'}));
}};

export function bundle(contents, {external = false, format = 'esm', splitting = false} = {}) {
  return build({
    stdin: {contents, resolveDir: here, loader: 'js'}, bundle: true, minify: true, format, splitting,
    platform: 'browser', target: 'es2022', conditions: ['browser'], write: false, metafile: true, outdir: join(here, 'out'),
    legalComments: 'none', logLevel: 'error', loader: {'.css': 'empty', '.woff': 'empty', '.woff2': 'empty', '.ttf': 'empty'},
    define: {'process.env.NODE_ENV': '"production"'},
    plugins: external ? [{name: 'framework', setup(b) {
      b.onResolve({filter: framework}, () => ({external: true}));
    }}, local] : [local],
  });
}

/** gzip -9 of what loads at once, and of chunks loaded later through import(). */
export async function size(contents) {
  const result = await bundle(contents, {external: true, splitting: true});
  const outputs = result.metafile.outputs;
  const entry = Object.keys(outputs).find(name => outputs[name].entryPoint === '<stdin>');
  const initial = new Set(), queue = [entry];
  while (queue.length) {
    const name = queue.pop();
    if (initial.has(name)) continue;
    initial.add(name);
    for (const item of outputs[name].imports) if (!item.external && item.kind === 'import-statement') queue.push(item.path);
  }
  let now = 0, lazy = 0;
  for (const file of result.outputFiles) {
    if (!file.path.endsWith('.js')) continue;
    const name = Object.keys(outputs).find(key => file.path.endsWith(key.replace(/^.*\/out\//, '/out/')));
    if (initial.has(name)) now += gzip(file.contents); else lazy += gzip(file.contents);
  }
  return {initial: now, lazy};
}
