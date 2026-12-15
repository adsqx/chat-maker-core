import { build } from 'esbuild';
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
    metafile: true
  });
  const inputs = Object.keys(result.metafile.inputs);
  // Exclude the streaming engine from initial rendering; both execution modes use the same source.
  for (const name of ['engine', 'parser', 'html-stream-parser']) {
    assert.equal(inputs.includes('src/' + name + '.ts'), !ui);
  }
  assert.equal(inputs.includes('src/safe-markup.ts'), ui);
  for (const input of inputs.filter(name => name.includes('node_modules/'))) {
    assert(!ui && /^node_modules\/(commonmark|entities|mdurl)\//.test(input), input);
  }
}
