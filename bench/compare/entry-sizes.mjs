// gzip -9 of every public entry point of Core and the three adapters, minified with esbuild.
// Frameworks are external. "with core" includes Chat Maker Core, "adapter" leaves it external.
// Run after `npm run build` in each repository: node bench/compare/entry-sizes.mjs [--json]
import {build, transform} from 'esbuild';
import {gzipSync} from 'node:zlib';
import {existsSync, readFileSync} from 'node:fs';
import {join, resolve, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const core = join(root, 'chat-maker-core');
const framework = /^(react|react-dom|solid-js|@angular|rxjs|tslib)(\/|$)/;
const gzip = bytes => gzipSync(bytes, {level: 9}).length;
const exportsOf = dir => JSON.parse(readFileSync(join(dir, 'package.json'))).exports;
const target = value => typeof value === 'string' ? value : value.import ?? value.default;

const coreResolver = {name: 'core', setup(b) {
  b.onResolve({filter: /^@adsq\/chat-maker-core(\/|$)/}, args => {
    const sub = '.' + args.path.slice('@adsq/chat-maker-core'.length);
    return {path: join(core, target(exportsOf(core)[sub]))};
  });
}};
const external = keepCore => ({name: 'external', setup(b) {
  b.onResolve({filter: /^[^./]/}, args => {
    if (framework.test(args.path) || keepCore && args.path.startsWith('@adsq/chat-maker-core')) return {external: true};
  });
}});

async function measure(file, keepCore) {
  // A worker file is loaded as it is, so minify it alone instead of re-exporting it.
  if (file.endsWith('worker.mjs')) {
    const {code} = await transform(readFileSync(file, 'utf8'), {minify: true, format: 'esm', legalComments: 'none'});
    return {initial: gzip(code), lazy: 0};
  }
  const result = await build({
    stdin: {contents: `export * from ${JSON.stringify(file)};`, resolveDir: dirname(file)},
    bundle: true, minify: true, format: 'esm', platform: 'browser', target: 'es2022', splitting: true,
    outdir: 'out', write: false, metafile: true, legalComments: 'none',
    plugins: [external(keepCore), coreResolver], absWorkingDir: core, logLevel: 'silent',
  });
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
    const name = Object.keys(outputs).find(key => file.path.endsWith(key));
    if (initial.has(name)) now += gzip(file.contents); else lazy += gzip(file.contents);
  }
  return {initial: now, lazy};
}

export async function entrySizes() {
  const rows = [];
  for (const name of ['chat-maker-core', 'react-chat-maker', 'solid-chat-maker', 'angular-chat-maker']) {
    const dir = join(root, name);
    for (const [sub, value] of Object.entries(exportsOf(dir))) {
      if (sub === './package.json') continue;
      const file = join(dir, target(value));
      if (!existsSync(file)) continue;
      const row = {package: name, entry: sub, ...await measure(file, false)};
      if (name !== 'chat-maker-core' && !sub.endsWith('worker.mjs')) row.adapter = (await measure(file, true)).initial;
      rows.push(row);
    }
  }
  return rows;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = await entrySizes();
  if (process.argv.includes('--json')) console.log(JSON.stringify(rows));
  else {
    console.log('| package | entry | initial | lazy chunks | adapter only |\n| --- | --- | ---: | ---: | ---: |');
    for (const r of rows) console.log(`| ${r.package} | \`${r.entry}\` | ${r.initial} | ${r.lazy || ''} | ${r.adapter ?? ''} |`);
  }
}
