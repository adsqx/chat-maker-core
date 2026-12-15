# Chat Maker Core

The shared TypeScript library behind the Angular, React and Solid adapters. There is no framework dependency, network endpoint, or bundled API key. The streaming engine consumes UTF-8 SSE or NDJSON and writes incremental, allowlisted DOM operations. The same source runs on the main thread or in a module Worker.

## Build and install

Use Node 22 or newer and npm. In a checkout:

```sh
npm ci
npm test
npm pack
```

Install the generated tarball with `npm install ./adsq-chat-maker-core-0.0.0-stream.11.tgz`. For a Git installation pin a reviewed revision, e.g. `npm install 'git+https://github.com/adsqx/chat-maker-core.git#COMMIT_SHA'` after replacing the placeholder. The Git package builds via `prepare`; lifecycle scripts must be allowed. Applications should install a single copy alongside their chosen adapter. This is not a claim of npm registry availability.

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
- Path selection is iterative. A selector may be up to 65,536 UTF-16 code units; work is also bounded by bytes, frame size, ID count and array width. Host records passed to feed are copied with a 16,384-entry and 2,000,000-character budget.
- Root exports include `ChatEngine` for predecoded data and `FieldRenderer`. The lower-level `/runtime` exports are for integration authors. The Markdown parser implements a streaming dialect, not full CommonMark. It emits intermediate markup, **not sanitized HTML**. Use the tokenizer and allowlisted DOM writer, never an HTML injection sink.
- The test suite uses local fixtures and mocked fetch. It does not certify third-party provider behavior or browser-specific rendering.

## Rendering contract

The same FieldCodec handles deltas and full-field snapshots for the framework MessageField APIs, template bindings, direct streams and the Angular Worker transports. It owns a Markdown parser, incremental HTML tokenizer and completion state per selected field. SafeDomOps applies the resulting operations; it never assigns the answer to an HTML injection sink. Ordinary appends extend a text node up to 4096 UTF-16 units. Highlighted batches use separate text nodes to keep their ranges precise. Switching the selected path or replacing an incompatible snapshot resets that field, not the whole conversation. A custom render callback is host code rather than a second library renderer.

An explicit path may be bare (`key.key2.key3`) or delimited (`{{key.key2.key3}}`). Numeric indexes and a fallback such as `{{items[0].label || title}}` work in both forms. These are selectors, **not** interpolation of an arbitrary string or executable JavaScript. Keep the selector in a variable if your framework would interpret the braces.

Use `contentMode: 'delta'` for fragments (including identical adjacent fragments), or `'snapshot'` for replacements. Use stable IDs and set `splitOnRoleChange` for different roles sharing a message ID. A missing ID may continue the previous message. The root reducer retains host records for custom templates. Stream template bindings project explicitly selected fields instead; a custom object selector selects the entire subtree. These contracts differ in what is retained and transported, not in how default Markdown is rendered.

HTTP inputs share the same reader and frame decoder. Host calls to feed supply already-decoded records and do not initiate network requests. Separate browser/module Worker environments compile the shared code for their own runtime; they do not share mutable parser instances. The included tests check this chat dialect, not full CommonMark conformance.
