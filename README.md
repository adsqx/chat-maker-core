# Chat Maker Core

The shared TypeScript library behind the Angular, React and Solid adapters. There is no framework dependency, network endpoint, or bundled API key. The streaming engine consumes UTF-8 SSE or NDJSON and writes incremental, allowlisted DOM operations. The same source runs on the main thread or in a module Worker.

## Build and install

Use Node 22 or newer and npm. In a checkout:

```sh
npm ci
npm test
npm pack
```

Install the generated tarball with `npm install ./adsq-chat-maker-core-0.0.0-stream.10.tgz`. For a Git installation pin a reviewed revision, e.g. `npm install 'git+https://github.com/adsqx/chat-maker-core.git#COMMIT_SHA'` after replacing the placeholder. The Git package builds via `prepare`; lifecycle scripts must be allowed. Applications should install a single copy alongside their chosen adapter. This is not a claim of npm registry availability.

## Stream one answer

```ts
import { bindChatStream } from '@adsq/chat-maker-core/stream';

const output = document.createElement('div');
document.body.append(output);
const stream = bindChatStream(output, { mode: 'main', batchMs: 16 });
await stream.start({ url: '/api/chat', protocol: 'ndjson', contentField: 'content' });
// Call stream.cancel() to interrupt a request, or stream.dispose() at teardown.
```

A response may contain one JSON object per line, such as `{"id":"a","role":"assistant","content":"Hello"}`. Use a consistent ID and role. Repeated text deltas append. For cumulative responses set `contentMode: 'snapshot'`; a non-prefix correction resets only the affected field. Use `additionalFields` to opt into extra text fields with fixed names. Only use developer-controlled paths, URLs and request headers. Do not send sensitive data to unauthorized users, even if the UI would hide it.

For `mode: 'worker'`, copy the exported `@adsq/chat-maker-core/stream.worker.mjs` to a trusted same-origin asset and pass its URL as `workerUrl`. Permit it under the host's CSP. Fetch, UTF-8 decoding, framing and default Markdown processing run in the Worker. Only the chosen engine is loaded; the main variant uses a dynamic import, so the bundler must emit its chunk. If serving the prebuilt files directly, keep `stream.main.mjs` beside `stream/index.mjs`. Starting a new turn cancels the previous one. There is no silent retry.

## Template-owned fields

```ts
import { createTemplateStream } from '@adsq/chat-maker-core/stream';

const answer = document.createElement('div');
const badge = document.createElement('aside');
document.body.append(answer, badge);
const chat = createTemplateStream({ mode: 'main', maxBatchCost: 65536 });
const remove = chat.bind({ host: answer, name: 'answer', path: 'content || args' });
chat.bind({
  host: badge, path: 'meta.labels[0]', contentMode: 'snapshot',
  select: (v: unknown) => typeof v === 'string' ? v.toUpperCase() : '',
  render: (node, value) => { node.textContent = value; }
});
await chat.start({ url: '/api/chat' });
remove(); // unbind and clear this slot
chat.dispose();
```

Each binding owns one empty, non-overlapping HTML block. With no bindings, no provider field is displayed. Bind or unbind at runtime. Late bindings replay the current value only while the turn is active. Paths support own properties, numeric indices and `||` fallback without evaluating code. Filter by `role` or `messageId`. Custom callbacks stay in the application; selecting an object explicitly selects its subtree. The host must validate its shape and render it safely. The built-in renderer updates existing content incrementally, but custom renderers decide their own DOM behavior.

Pass a completion callback to `start` to receive normalized selected text records once; use `id`, `role` and `field` as a composite key. Move retained live articles to history before unbinding. The separate `connectChatHistory` API bridges the single-host mode into lifecycle-managed history slots. For turn-based NDJSON only, `templateProtocol` may verify `turnId`, require a final `type: "done"`, and require a matching event type with nonempty `delta`.

## Limits and safety

- Batch options at initialization may be overridden per request. `batchMs`: 0–50 ms, default 16; 0 flushes each frame with output. `maxBatchCost`: 1–1,048,576, default 65,536. A soft budget counts UTF-16 text units and 32 per markup operation at frame boundaries, not bytes or model tokens.
- Optional `highlightMs` marks only the latest appended batch with CSS `::highlight(adsq-chat-new)`. Provide a stylesheet rule. Off by default, disabled for reduced motion or missing browser support.
- Template selection uses iterative traversal. Limits on bytes, frame size, ID count and array width still apply. Legacy root and fixed-field APIs have separate defensive limits.
- Root exports include `ChatEngine` for predecoded data and `FieldRenderer`. The lower-level `/runtime` exports are for integration authors. The Markdown parser implements a streaming dialect, not full CommonMark. It emits intermediate markup, **not sanitized HTML**. Use the tokenizer and allowlisted DOM writer, never an HTML injection sink.
- The test suite uses local fixtures and mocked fetch. It does not certify third-party provider behavior or browser-specific rendering.
