import assert from 'node:assert/strict';
import test from 'node:test';
import {ChatEngine} from '@adsq/chat-maker-core';
import {createChatSession} from '@adsq/chat-maker-core/session';
import {aiSdk, anthropic, openaiChat, openaiResponses, openaiPaths, anthropicPaths} from '@adsq/chat-maker-core/presets';
import {createTrace, anthropicTrace, aiSdkTrace} from '@adsq/chat-maker-core/trace';
import {pickData} from '../dist/data-path.js';

/** The handle every adapter exposes, over the real engine. */
function chat() {
  const engine = new ChatEngine();
  return {
    feed: chunk => { engine.feed(chunk); },
    getMessages: () => engine.getMessages(),
    setMessages: rows => engine.setMessages(rows),
    reset: () => engine.reset(),
  };
}
/** A transport the test drives by hand. */
function wire() {
  const calls = [];
  return {calls, transport: (request, signal, receive) => new Promise((resolve, reject) => {
    calls.push({request, signal, receive, resolve, reject});
    signal.addEventListener('abort', () => reject(signal.reason), {once: true});
  })};
}
const tick = () => new Promise(resolve => setImmediate(resolve));
let sequence = 0;
function session(more = {}) {
  const handle = chat(), link = wire();
  sequence = 0;
  const value = createChatSession({chat: () => handle, batchMs: 0, createId: () => 'id' + ++sequence,
    request: (history, {resume, message}) => ({url: '/chat', history, resume, message}), transport: link.transport, ...more});
  return {handle, link, value};
}
const view = handle => handle.getMessages().map(({role, content, status}) => [role, content, status]);
async function answer(link, text) {
  await tick();
  const call = link.calls.at(-1);
  call.receive({content: text});
  call.resolve();
}

test('send streams into the chat, then stop, error and resume keep the partial answer', async () => {
  const {handle, link, value} = session();
  const states = [];
  value.subscribe(() => states.push(value.status));
  const first = value.send('hi');
  await answer(link, 'Hello');
  await first;
  assert.deepEqual(view(handle), [['user', 'hi', undefined], ['assistant', 'Hello', 'done']]);
  assert.equal(handle.getMessages()[1].complete, true);
  assert.deepEqual(states, ['submitted', 'streaming', 'ready']);
  assert.equal(link.calls[0].request.history.length, 1);

  const second = value.send('more');
  await tick();
  link.calls.at(-1).receive({content: 'Part'});
  value.stop();
  await second;
  assert.equal(link.calls.at(-1).signal.aborted, true);
  assert.deepEqual(view(handle).at(-1), ['assistant', 'Part', 'aborted']);
  link.calls.at(-1).receive({content: 'late'});
  assert.equal(handle.getMessages().at(-1).content, 'Part');

  const resumed = value.resume();
  await tick();
  assert.equal(link.calls.at(-1).request.resume, true);
  assert.equal(handle.getMessages().at(-1).complete, false);
  link.calls.at(-1).receive({content: 'ial'});
  link.calls.at(-1).reject(Error('lost'));
  await resumed;
  assert.equal(value.status, 'error');
  assert.equal(value.error, 'lost');
  assert.deepEqual(view(handle).at(-1), ['assistant', 'Partial', 'error']);
  const again = value.resume();
  await answer(link, '!');
  await again;
  assert.equal(handle.getMessages().at(-1).content, 'Partial!');
  assert.equal(handle.getMessages().at(-1).error, null);
  await assert.rejects(value.resume(), /Nothing to resume/);
});

test('regenerate and edit keep earlier versions as branches that survive a snapshot', async () => {
  const {handle, link, value} = session();
  let run = value.send('a'); await answer(link, 'A1'); await run;
  run = value.send('b'); await answer(link, 'B1'); await run;
  run = value.regenerate(); await answer(link, 'B2'); await run;
  const last = () => handle.getMessages().at(-1);
  assert.deepEqual(value.branches(last().id), {index: 1, count: 2});
  assert.equal(handle.getMessages().length, 4);
  value.select(last().id, 0);
  assert.equal(last().content, 'B1');
  value.select(last().id, 1);

  const firstUser = handle.getMessages()[0].id;
  run = value.edit(firstUser, 'a2'); await answer(link, 'A2'); await run;
  assert.deepEqual(view(handle).map(row => row[1]), ['a2', 'A2']);
  assert.deepEqual(value.branches(handle.getMessages()[0].id), {index: 1, count: 2});

  const saved = JSON.parse(JSON.stringify(value.snapshot()));
  const other = session();
  other.value.restore(saved);
  other.value.select(other.handle.getMessages()[0].id, 0);
  assert.deepEqual(view(other.handle).map(row => row[1]), ['a', 'A1', 'b', 'B2']);
  assert.deepEqual(other.value.branches(other.handle.getMessages().at(-1).id), {index: 1, count: 2});
});

test('provider presets and a trace fill content, reasoning and steps', async () => {
  const events = [
    {type: 'message_start', message: {id: 'm', role: 'assistant'}},
    {type: 'content_block_start', index: 0, content_block: {type: 'thinking'}},
    {type: 'content_block_delta', index: 0, delta: {type: 'thinking_delta', thinking: 'Hm'}},
    {type: 'content_block_stop', index: 0},
    {type: 'content_block_start', index: 1, content_block: {type: 'text', text: ''}},
    {type: 'content_block_delta', index: 1, delta: {type: 'text_delta', text: 'One'}},
    {type: 'content_block_start', index: 2, content_block: {type: 'tool_use', id: 't', name: 'run', input: {}}},
    {type: 'content_block_delta', index: 2, delta: {type: 'input_json_delta', partial_json: '{}'}},
    {type: 'content_block_start', index: 3, content_block: {type: 'text', text: ''}},
    {type: 'content_block_delta', index: 3, delta: {type: 'text_delta', text: 'Two'}},
  ];
  const {handle, link, value} = session({map: anthropic, trace: () => createTrace(anthropicTrace())});
  const run = value.send('go');
  await tick();
  for (const event of events) link.calls[0].receive(event);
  link.calls[0].resolve();
  await run;
  const row = handle.getMessages().at(-1);
  assert.equal(row.content, 'One\n\nTwo');
  assert.equal(row.reasoning, 'Hm');
  assert.deepEqual(row.steps.map(step => [step.kind, step.status]), [['reasoning', 'done'], ['tool', 'running']]);
  value.approve(row.id, 't', true);
  assert.equal(handle.getMessages().at(-1).steps.length, 2);

  assert.equal(openaiChat({choices: [{delta: {content: 'x'}}]}).content, 'x');
  assert.equal(openaiResponses({type: 'response.function_call_arguments.delta', delta: '{'}), undefined);
  assert.equal(aiSdk({type: 'reasoning-delta', delta: 'r'}).content, undefined);
  assert.equal(aiSdk({type: 'error', errorText: 'bad'}).error, 'bad');
  assert.equal(pickData({choices: [{delta: {content: 'x'}}]}, openaiPaths.contentField), 'x');
  assert.equal(pickData({delta: {text: 'y'}}, anthropicPaths.contentField), 'y');
});

test('retries only before output and reports provider errors over HTTP', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? new Response('', {status: 503})
    : new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"error":{"message":"quota"}}\n\n',
      {headers: {'content-type': 'text/event-stream'}});
  const handle = chat(), errors = [];
  const value = createChatSession({chat: handle, map: openaiChat, retries: 3, batchMs: 0,
    request: () => ({url: 'https://example.com/chat'}), onError: error => errors.push(error.message)});
  await value.send('q');
  assert.equal(calls, 2);
  assert.deepEqual(view(handle).at(-1), ['assistant', 'ok', 'error']);
  assert.deepEqual(errors, ['quota']);
});

test('stopping after the view has released its handle still marks the answer', async () => {
  const handle = chat(), link = wire();
  let mounted = handle;
  const value = createChatSession({chat: () => mounted, batchMs: 0, transport: link.transport, request: () => ({url: '/chat'})});
  const run = value.send('hi');
  await tick();
  mounted = null;
  value.stop();
  await run;
  assert.equal(handle.getMessages().at(-1).status, 'aborted');
});

test('an approved step is continued into the same answer', async () => {
  const {handle, link, value} = session({map: aiSdk, trace: () => createTrace(aiSdkTrace())});
  const first = value.send('delete it');
  await tick();
  link.calls[0].receive({type: 'tool-input-available', toolCallId: 't', toolName: 'delete_file', input: {}});
  link.calls[0].receive({type: 'tool-approval-request', toolCallId: 't', approvalId: 'a'});
  link.calls[0].receive({type: 'finish'});
  link.calls[0].resolve();
  await first;
  const id = handle.getMessages()[1].id;
  value.approve(id, 't', true);
  const next = value.resume();
  await tick();
  assert.equal(link.calls[1].request.resume, true);
  assert.equal(link.calls[1].request.message.steps[0].status, 'running');
  link.calls[1].receive({type: 'tool-output-available', toolCallId: 't', output: 'ok'});
  link.calls[1].receive({type: 'text-delta', delta: 'Deleted.'});
  link.calls[1].resolve();
  await next;
  const row = handle.getMessages()[1];
  assert.deepEqual([handle.getMessages().length, row.content, row.steps[0].status], [2, 'Deleted.', 'done']);
});

test('a restored answer goes on from its saved steps, also from an approval inside another step', async () => {
  const mapper = () => createTrace(undefined, {now: () => 1000});
  const saved = {messages: [{id: 'u', role: 'user', content: 'go', complete: true}, {id: 'a', role: 'assistant', content: '', status: 'done', complete: true,
    steps: [{id: 'plan', kind: 'task', title: 'Plan', status: 'running', startedAt: 10, children: [
      {id: 'read', kind: 'tool', title: 'Read', status: 'done', startedAt: 11, endedAt: 15, output: {rows: 3}},
      {id: 'send', kind: 'tool', title: 'Send', status: 'approval', startedAt: 16}]}]}]};
  const {handle, link, value} = session({trace: mapper, map: () => undefined});
  value.restore(structuredClone(saved));
  const steps = () => handle.getMessages().at(-1).steps;
  value.approve('a', 'send', true);
  assert.deepEqual(steps()[0].children.map(step => [step.id, step.status, step.startedAt, step.endedAt]), [['read', 'done', 11, 15], ['send', 'running', 1000, undefined]]);
  const run = value.resume();
  await tick();
  link.calls.at(-1).receive({id: 'send', status: 'done'});
  link.calls.at(-1).receive({id: 'after', title: 'After', status: 'done'});
  link.calls.at(-1).resolve();
  await run;
  assert.deepEqual(steps().map(step => step.id), ['plan', 'after']);
  assert.equal(steps()[0].startedAt, 10);
  assert.equal(steps()[0].children[0].output.rows, 3);
  assert.equal(steps()[0].children[1].status, 'done');
});
