import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {createTrace, anthropicTrace, openaiResponsesTrace, aiSdkTrace, readTrace} from '@adsq/chat-maker-core/trace';

const frames = name => readFileSync(new URL('./fixtures/trace/' + name + '.ndjson', import.meta.url), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line));
let clock = 0;
const trace = mapper => createTrace(mapper, {now: () => ++clock});
const byId = (steps, id) => steps.find(step => step.id === id);
const brief = steps => steps.map(step => [step.id, step.kind, step.status]);

test('Anthropic content blocks with interleaved tool calls and a later tool result', () => {
  const t = trace(anthropicTrace()), all = frames('anthropic');
  t.push(...all.slice(0, -1));
  assert.deepEqual(brief(t.steps), [['msg_1:thinking-0', 'reasoning', 'done'],
    ['toolu_a', 'tool', 'running'], ['srv_b', 'search', 'done']]);
  assert.equal(t.steps[0].detail, 'Check the weather.');
  assert(t.steps[0].endedAt > t.steps[0].startedAt);
  assert.equal(t.steps[1].input.city, 'Tokyo');
  assert.deepEqual(brief(t.steps[2].children), [['srv_b:https://example.com/tokyo', 'source', 'done']]);
  const search = t.steps[2];
  t.push(all.at(-1));
  assert.equal(t.steps[1].status, 'done');
  assert.equal(t.steps[1].output, '21 C');
  assert.equal(t.steps[2], search, 'an unchanged step keeps its identity');
  assert.deepEqual(JSON.parse(JSON.stringify(t.steps)).map(step => step.id), t.steps.map(step => step.id));
});

test('OpenAI Responses events, including approval and a forwarded function output', () => {
  const t = trace(openaiResponsesTrace());
  t.push(...frames('openai-responses'));
  assert.deepEqual(brief(t.steps), [['rs_1', 'reasoning', 'done'], ['call_1', 'tool', 'done'], ['ws_1', 'search', 'done'],
    ['mcpr_1', 'tool', 'approval'], ['source:https://example.com/c', 'source', 'done']]);
  assert.equal(t.steps[0].detail, 'Look it up.');
  assert.deepEqual({...t.steps[1].input}, {city: 'Tokyo'});
  assert.equal(t.steps[1].output.c, 21);
  assert.equal(t.steps[2].children.length, 1);
  assert.equal(t.steps[3].approvalId, 'mcpr_1');
  t.approve('mcpr_1', false);
  assert.deepEqual([t.steps[3].status, t.steps[3].detail], ['error', 'Denied']);
  t.approve('mcpr_1', true);
  assert.equal(t.steps[3].status, 'error');
});

test('AI SDK UI message stream and an aborted run', () => {
  const t = trace(aiSdkTrace());
  let notified = 0;
  t.subscribe(() => notified++);
  t.push(...frames('ai-sdk'));
  assert.equal(notified, 1);
  assert.deepEqual(brief(t.steps), [['m1:1:0', 'reasoning', 'done'], ['t1', 'search', 'done'], ['t2', 'tool', 'approval'],
    ['m1:s1', 'source', 'done'], ['m1:2:0', 'reasoning', 'running']]);
  assert.equal(t.steps[2].approvalId, 'ap1');
  const done = t.steps[1];
  t.abort();
  assert.deepEqual(t.steps.map(step => step.status), ['done', 'done', 'error', 'done', 'error']);
  assert.equal(t.steps[1], done);
  assert.equal(t.steps[4].detail, 'Again.', 'reasoning text survives an abort');
  assert.equal(t.steps[2].detail, 'Aborted');
  t.abort();
  assert.equal(notified, 2);
});

test('custom events, nesting, limits and hostile input', () => {
  const t = trace();
  t.apply({id: 'plan', kind: 'task', title: 'Plan', status: 'pending'});
  t.apply({id: 'a', parent: 'plan', title: 'A'}, {id: 'b', parent: 'a', append: {output: 'x'}});
  const [plan] = t.steps;
  t.apply({id: 'b', append: {output: 'y'}});
  assert.notEqual(t.steps[0], plan);
  assert.equal(t.steps[0].children[0].children[0].output, 'xy');
  t.apply({id: '', title: 'no id'}, {id: 'c', kind: 'script', status: 'weird', title: 7, input: {['__proto__']: 1, ok: () => 1}});
  assert.deepEqual([t.steps[1].kind, t.steps[1].status, t.steps[1].title], ['tool', 'running', 'c']);
  t.finish();
  assert.equal(t.steps[0].status, 'pending');
  assert.equal(t.steps[0].children[0].status, 'done');
  t.reset();
  assert.equal(t.steps.length, 0);
});

test('readTrace settles reasoning at EOF and marks open steps when the request is aborted', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const lines = frames('anthropic').slice(0, 8).map(frame => JSON.stringify(frame) + '\n').join('');
  globalThis.fetch = async (_, {signal}) => new Response(new ReadableStream({start(controller) {
    controller.enqueue(new TextEncoder().encode(lines));
    signal.addEventListener('abort', () => controller.error(signal.reason), {once: true});
  }}));
  const stopped = trace(anthropicTrace()), abort = new AbortController();
  const running = readTrace(stopped, {url: 'https://example.com/a'}, abort.signal);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(byId(stopped.steps, 'toolu_a').status, 'running');
  abort.abort();
  await running;
  assert.equal(byId(stopped.steps, 'toolu_a').status, 'error');
  globalThis.fetch = async () => new Response('{"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}\n');
  const ended = trace(anthropicTrace());
  await readTrace(ended, {url: 'https://example.com/a'});
  assert.equal(ended.steps[0].status, 'done');
});

test('a tool waiting for the application stays running when the response ends', () => {
  const openai = createTrace(openaiResponsesTrace());
  openai.push({type: 'response.output_item.added', item: {type: 'function_call', id: 'f', call_id: 'c', name: 'read'}},
    {type: 'response.completed'});
  const ai = createTrace(aiSdkTrace());
  ai.push({type: 'tool-input-available', toolCallId: 't', toolName: 'ask', input: {}}, {type: 'finish'});
  assert.deepEqual([openai.steps[0].status, ai.steps[0].status], ['running', 'running']);
});
