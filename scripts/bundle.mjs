import { build } from 'esbuild';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

for (const [module, filename] of [['client', 'index'], ['engine', 'stream.main'], ['worker', 'stream.worker']]) {
  const ui = module === 'client';
  const result = await build({
    entryPoints: ['src/' + module + '.ts'],
    outfile: 'stream/' + filename + '.mjs',
    bundle: true,
    minify: true,
    format: 'esm',
    target: 'es2022',
    platform: 'browser',
    external: ui ? ['./stream.main.mjs'] : [],
    metafile: true,
    charset: 'utf8',
    // Vendored by scripts/vendor.mjs, which runs first.
    plugins: [{name: 'commonmark', setup(b) {
      b.onResolve({filter: /^\.\/commonmark\.js$/}, () => ({path: resolve('dist/commonmark.js')}));
    }}]
  });
  const inputs = Object.keys(result.metafile.inputs);
  // Exclude the streaming engine from initial rendering; both execution modes use the same source.
  for (const name of ['engine', 'parser', 'html-stream-parser']) {
    assert.equal(inputs.includes('src/' + name + '.ts'), !ui);
  }
  assert.equal(inputs.includes('src/safe-markup.ts'), ui);
  assert.equal(inputs.includes('dist/commonmark.js'), !ui);
  assert.deepEqual(inputs.filter(name => name.includes('node_modules/')), []);
}
