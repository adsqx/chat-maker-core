# Streaming

## Stream one answer

```ts
import { bindChatStream } from '@adsq/chat-maker-core/stream';

const output = document.createElement('div');
document.body.append(output);
const stream = bindChatStream(output, { mode: 'main', batchMs: 16 });
await stream.start({ url: '/api/chat', protocol: 'ndjson', contentField: 'content' });
// Call stream.cancel() to interrupt a request, or stream.dispose() at teardown.
```

A response may contain one JSON object per line, such as `{"id":"a","role":"assistant","content":"Hello"}`. Use a consistent ID and role. Repeated text deltas append. For cumulative responses set `contentMode: 'snapshot'`; a non-prefix correction reprojects only the affected field. Use `additionalFields` to opt into extra text fields with fixed names. Only use developer-controlled paths, URLs and request headers. Do not send sensitive data to unauthorized users, even if the UI would hide it.

For `mode: 'worker'`, copy the exported `@adsq/chat-maker-core/stream.worker.mjs` to a trusted same-origin asset and pass its URL as `workerUrl`. Permit it under the host's CSP. Fetch, UTF-8 decoding, framing and default Markdown processing run in the Worker. Only the chosen engine is loaded; the main variant uses a dynamic import, so the bundler must emit its chunk. To serve the prebuilt files without a bundler, keep `stream/index.mjs` and `stream/stream.main.mjs` together. Starting a new turn cancels the previous one. There is no silent retry.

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

In `stream.14`, SSE and NDJSON scan only newly decoded text, including when a network response splits one long line across many chunks. A final unterminated line is still dispatched at EOF. To compare framer builds, run `npm run build` and `node scripts/bench-frames.mjs /path/to/baseline/dist/frames.js`.

## Field updates

Use the same **fieldModes** map at `new ChatEngine({fieldModes})`, on a framework ChatMaker, or in the **request** passed to `start`. The library never derives update rules from provider code.

```ts
import type {FieldModes} from '@adsq/chat-maker-core';

const fieldModes = {
  'tool.matches': 'snapshot',
  'parts[0].reasoning': 'delta',
  'meta.status': 'snapshot',
} satisfies FieldModes;

chat.bind<string>({
  host: document.createElement('aside'),
  path: 'meta.status',
  when: (status, {role}) => role === 'assistant' && status !== 'idle',
  select: status => status.toUpperCase(),
});
await chat.start({ url: '/api/chat', fieldModes });
```

- Missing means unchanged. Explicit `null` clears the branch, even in delta mode. A selector with `||` can then resolve the next available branch. If no branch remains, the old projection is cleared. Zero and false are values.
- The default is still delta for text, including repeated tokens. Identifier metadata, `status`, and `results` are replacements by default. Override with a concrete path, e.g. `{ status: 'delta' }`. Use the real path in the data, not a fallback expression. A rule for a whole object or array in snapshot mode replaces the entire subtree, so omitted entries there disappear. Use leaf rules to retain sibling fields.
- Delta lists of plain objects merge by numeric index or position. Other delta lists append. Declare a replacing list, such as `tool.matches`, as a snapshot even when only one nested label is visible. Arrays are bounded to 16,384 entries; at most 256 path overrides are accepted.
- An explicit binding or auxiliary field `contentMode` takes precedence for that projection. Template streams retain alternate in-memory views for late bindings until the turn ends; ordinary streams retain only selected top-level branches. No replay log is sent to the host.
- `when` is a synchronous trusted host predicate on the selected raw value **before** `select` and `render`. False hides the article and omits it from completion history. Null clears it without calling the callbacks. With `when` alone the same safe Markdown writer remains active. A custom selector without a renderer writes plain text. A custom renderer owns its nodes. Neither callback functions nor executable template syntax are transferred to the Worker.
- A predicate is presentation logic, not access control. The selected value reaches the host even when hidden. Selecting an object explicitly selects its subtree; prefer narrow paths. For conditions involving multiple fields, compose bindings or use a framework-owned template.

## Indexed history

`ChatEngine.feedChanges(frameOrBatch, onChange)` supplies the stable row index and immutable-by-convention value for each accepted change. Use `feed()` when a complete array is required. The engine copies that array only on the next write after exposing it. Treat returned arrays and nested values as read-only. Array input is staged atomically before callbacks, including ID and role changes. Exceptions from application callbacks occur after commit.

`JSON.stringify(engine.getMessages())` and `engine.setMessages(JSON.parse(saved))` round-trip plain message records. Keep stable IDs and use the same `idField`, `roleField`, `splitOnRoleChange` and field modes when restoring. Register trusted templates, conditions and tool handlers in application code. The library stores no credentials or callbacks in message data and executes no tool requests automatically.

## Limits and safety

- Batch options at initialization may be overridden per request. `batchMs`: 0–50 ms, default 16; 0 flushes each frame with output. `maxBatchCost`: 1–1,048,576, default 65,536. `maxMessages`: 1–65,536, default 1,024 message IDs in one stream, regardless of how many fields of a message are bound. The soft budget counts UTF-16 units of selected input text (32 for a custom non-text selection) at frame boundaries, not transport bytes, generated markup or model tokens. Direct HTTP streams materialize queued field changes once per flush; the first available update and completion are immediate.
- Optional `highlightMs` marks only the latest appended batch with CSS `::highlight(adsq-chat-new)`. Provide a stylesheet rule. Off by default, disabled for reduced motion or missing browser support.
- Path selection is iterative. A selector may be up to 65,536 UTF-16 code units; work is also bounded by bytes, frame size, ID count and array width. Host records passed to feed are copied with a 16,384-entry and 2,000,000-character budget.
- Root exports include `ChatEngine` for predecoded data and `FieldRenderer`. The lower-level `/runtime` exports are for integration authors. The Markdown parser tracks CommonMark 0.31.2 with the chat extensions described in [rendering](rendering.md). It emits intermediate markup, **not sanitized HTML**. Use the tokenizer and allowlisted DOM writer, never an HTML injection sink.
- The test suite uses local fixtures and mocked fetch. It does not certify third-party provider behavior or browser-specific rendering.
