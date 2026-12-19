import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

// npm run build, then: node scripts/bench-frames.mjs [compiled baseline module]
const [baseline] = process.argv.slice(2);
const variants = [['candidate', (await import('../dist/frames.js')).ProtocolFrames]];
if (baseline) variants.unshift(['baseline', (await import(pathToFileURL(resolve(baseline)))).ProtocolFrames]);
const encoder = new TextEncoder();
const rounds = 7;
function measure(Frames, protocol, chunks, payload) {
  let received, count = 0;
  const frames = new Frames(protocol, frame => {
    if (frame.kind === 'message') { received = frame.value.content; count++; }
  });
  const start = performance.now();
  for (const chunk of chunks) frames.push(chunk);
  frames.finish();
  const ms = performance.now() - start;
  assert.equal(count, 1);
  assert.equal(received, payload);
  return ms;
}
console.log(`Node ${process.version}; ${rounds} samples after two warmups; median/p95 per frame (ms)`);
for (const protocol of ['ndjson', 'sse']) {
  for (const chunkSize of [1, 4096]) {
    for (const size of [10_000, 20_000, 40_000]) {
      const payload = 'x'.repeat(size);
      const data = (protocol === 'sse' ? 'data: ' : '') + JSON.stringify({content: payload});
      const wire = encoder.encode(data + (protocol === 'sse' ? '\r\n\r\n' : '\r\n'));
      const chunks = Array.from({length: Math.ceil(wire.length / chunkSize)}, (_, i) => wire.subarray(i * chunkSize, (i + 1) * chunkSize));
      const times = variants.map(() => []);
      for (let run = -2; run < rounds; run++) {
        // Alternate ordering so one implementation does not always run cold.
        for (let step = 0; step < variants.length; step++) {
          const i = (step + (run + 2)) % variants.length;
          const ms = measure(variants[i][1], protocol, chunks, payload);
          if (run >= 0) times[i].push(ms);
        }
      }
      for (let i = 0; i < variants.length; i++) {
        const sample = times[i].sort((a, b) => a - b);
        console.log([protocol, chunkSize, size, variants[i][0], sample[rounds >> 1].toFixed(3), sample[Math.ceil(rounds * 0.95) - 1].toFixed(3)].join('\t'));
      }
    }
  }
}
