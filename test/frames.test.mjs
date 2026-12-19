import test from 'node:test';
import assert from 'node:assert/strict';
import {Worker} from 'node:worker_threads';
import {ProtocolFrames} from '@adsq/chat-maker-core/runtime';
import {consume} from '@adsq/chat-maker-core/stream.main.mjs';

const encoder = new TextEncoder();
const bytes = text => encoder.encode(text);
const byteChunks = text => Array.from(bytes(text), byte => Uint8Array.of(byte));
function parse(protocol, chunks, maxChars) {
  const frames = [];
  const reader = new ProtocolFrames(protocol, frame => frames.push(frame), maxChars);
  for (const chunk of chunks) reader.push(chunk);
  reader.finish();
  return JSON.parse(JSON.stringify(frames));
}
const msg = value => ({kind: 'message', value});
const done = {kind: 'done'};

const cases = [
  ['ndjson', '\ufeff {"text":"Łódź 🇵🇱"}\r\n\r {"text":"é"}\n{"text":"last"}', [msg({text:'Łódź 🇵🇱'}), msg({text:'é'}), msg({text:'last'})]],
  ['ndjson', '{"text":"\u2028"}\r[DONE]\r\n{"text":"ignored"}', [msg({text:'\u2028'}), done]],
  ['sse', ': comment\r\nevent: message\rdata: {"text":\r\ndata: "Łódź 🇵🇱"}\r\n\r\nid: 9\ndata: first\rdata:\rdata:  second\r\rdata\r\ndata: last', [msg({text:'Łódź 🇵🇱'}), msg({content:'first\n\n second',type:'text'}), msg({content:'\nlast',type:'text'})]],
  ['sse', 'data: {"text":"one"}\r\n\r\ndata: [DONE]\r\rdata: ignored\r\r', [msg({text:'one'}), done]],
  ['sse', 'data: EOF\r', [msg({content:'EOF',type:'text'})]],
  ['sse', 'data: EOF\r\r', [msg({content:'EOF',type:'text'})]],
];
for (const [index, [protocol, wire, expected]] of cases.entries()) {
  test(`${protocol}: reference case ${index + 1} stays identical at every byte split`, () => {
    const body = bytes(wire);
    for (let split = 0; split <= body.length; split++) {
      assert.deepEqual(parse(protocol, [body.subarray(0, split), new Uint8Array(0), body.subarray(split)]), expected, `split ${split}`);
    }
    assert.deepEqual(parse(protocol, byteChunks(wire)), expected);
  });
}

test('oversize checks count decoded line characters, regardless of split CRLF', () => {
  const row = '{"k":"ó"}';
  for (const terminator of ['\r\n', '\r', '\n', '']) {
    assert.deepEqual(parse('ndjson', byteChunks(row + terminator), row.length), [msg({k:'ó'})]);
    assert.throws(() => parse('ndjson', byteChunks(row + terminator), row.length - 1), /Ramka jest za duża/);
  }
  assert.throws(() => parse('sse', byteChunks('data: abc\ndata: defg\n\n'), 10 - 2), /Ramka jest za duża/);
  assert.throws(() => parse('sse', byteChunks('data: aaaaa\ndata: bbbbb\ndata: ccccc\n\n'), 12), /Ramka jest za duża/);
});

test('malformed structured frames and incomplete UTF-8 still fail', () => {
  for (const [protocol, wire, expected] of [
    ['ndjson', '{wrong}\r\n', /Nieprawidłowa ramka JSON/],
    ['sse', 'data: [wrong\r\n\r\n', /Nieprawidłowa ramka JSON/],
    ['ndjson', 'null\r', /Ramka nie jest obiektem/],
    ['sse', 'data: [1,2]\r', /Ramka nie jest obiektem/],
  ]) assert.throws(() => parse(protocol, byteChunks(wire)), expected);
  for (const protocol of ['ndjson', 'sse']) {
    assert.throws(() => parse(protocol, [Uint8Array.of(0xff)]), TypeError);
    assert.throws(() => parse(protocol, [Uint8Array.of(0xf0), Uint8Array.of(0x9f)]), TypeError);
  }
});

test('a line with thousands of fragments is delivered once, without stale carry', () => {
  const content = '🫶ążx'.repeat(8000);
  const payload = JSON.stringify({content});
  for (const protocol of ['ndjson', 'sse']) {
    const wire = protocol === 'ndjson' ? `${payload}\r\n{"content":"last"}` : `data: ${payload}\r\n\r\ndata: last`;
    assert.deepEqual(parse(protocol, byteChunks(wire)), [msg({content}), msg(protocol === 'ndjson' ? {content:'last'} : {content:'last',type:'text'})]);
  }
});

function runWorker(t, chunks, contentType, hold = false) {
  const worker = new Worker(new URL('./fixtures/browser-worker.mjs', import.meta.url), {workerData:{chunks, contentType, hold}});
  t.after(() => worker.terminate());
  return worker;
}

const request = {url:'https://example.test/stream', batchMs:0, idField:'id', roleField:'role',contentField:'content'};
for (const [name, contentType, input] of [
  ['SSE', 'text/event-stream; charset=UTF-8', 'data: {"id":"a","role":"assistant","content":"**Łódź"}\r\n\r\ndata: {"id":"a","role":"assistant","content":" 🇵🇱**"}\r\n\r\ndata: [DONE]\r\n\r\ndata: ignored\r\n\r\n'],
  ['NDJSON', 'application/x-ndjson', '{"id":"a","role":"assistant","content":"**Łódź"}\r\n{"id":"a","role":"assistant","content":" 🇵🇱**"}'],
]) {
  test(`${name}: shipped main and Worker bundles produce identical patches and history`, {timeout: 10000}, async t => {
    const chunks = byteChunks(input);
    const worker = runWorker(t, chunks, contentType);
    const actual = new Promise((resolve, reject) => {
      const packets = [];
      worker.once('error', reject);
      worker.on('message', ({ready, packet}) => {
        if (ready) worker.postMessage({run:1,request,capture:true});
        if (packet) packets.push(packet);
        if (packet?.error) reject(Error(packet.error));
        if (packet?.done) resolve(packets);
      });
    });
    t.mock.method(globalThis, 'fetch', async () => {
      let i = 0;
      return new Response(new ReadableStream({pull(controller) {
        if (i < chunks.length) controller.enqueue(chunks[i++]);
        else controller.close();
      }}), {headers:{'content-type':contentType}});
    });
    const main = [];
    await consume(1, request, new AbortController().signal, packet => main.push(packet), true);
    assert.deepEqual(await actual, main);
    assert.equal(main.at(-1).messages[0].content,'**Łódź 🇵🇱**');
  });
}

test('a pending partial line and decoder state are discarded on cancellation', {timeout:10000}, async t => {
  const chunks = byteChunks('{"id":"a","content":"first"}\r\n{"id":"a","content":"still pending');
  const contentType = 'application/x-ndjson';
  const worker = runWorker(t, chunks, contentType, true);
  const actual = new Promise((resolve, reject) => {
    const packets = [];
    worker.once('error', reject);
    worker.on('message', ({ready, packet, aborted}) => {
      if (ready) worker.postMessage({run:1,request,capture:true});
      if (packet) {
        packets.push(packet);
        if (packet.error || packet.done) reject(Error('Unexpected terminal packet after cancellation'));
        if (packets.length === 1) worker.postMessage({run:1});
      }
      if (aborted) resolve(packets);
    });
  });
  const abort = new AbortController();
  let aborted = false;
  t.mock.method(globalThis, 'fetch', async (_, {signal}) => new Response(new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      signal.addEventListener('abort', () => {aborted = true;controller.close();}, {once:true});
    },
  }), {headers:{'content-type':contentType}}));
  const main = [];
  await consume(1, request, abort.signal, packet => {main.push(packet);abort.abort();}, true);
  assert(aborted);
  assert.equal(main.length, 1);
  assert.deepEqual(await actual, main);
});
