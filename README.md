# Chat Maker Core

The shared TypeScript library behind the Angular, React and Solid adapters. There is no framework dependency, network endpoint, or bundled API key. The streaming engine consumes UTF-8 SSE or NDJSON and writes incremental, allowlisted DOM operations. The same source runs on the main thread or in a module Worker.

## Choose a matching release

The source examples target the Git preview `0.0.0-stream.14`. Use the same Core revision as the development pin in the [Angular](https://github.com/adsqx/angular-chat-maker), [SolidJS](https://github.com/adsqx/solid-chat-maker) or [React](https://github.com/adsqx/react-chat-maker) adapter. The earlier published `stream.13` pair lacks the indexed callbacks described here.

## Build or install from Git

Use Node 22 or newer and npm. In a checkout:

```sh
npm ci
npm test
npm pack
```

Install the generated tarball with `npm install ./adsq-chat-maker-core-0.0.0-stream.14.tgz`. To install directly from Git, replace `CORE_SHA` with a reviewed commit:

```sh
npm install 'git+https://github.com/adsqx/chat-maker-core.git#CORE_SHA'
```

Git installs build via `prepare`; allow lifecycle scripts only for revisions you trust.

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

In `stream.14`, SSE and NDJSON scan only newly decoded text, including when a network response splits one long line across many chunks. A final unterminated line is still dispatched at EOF. To compare framer builds, run `npm run build` and `node scripts/bench-frames.mjs /path/to/baseline/dist/frames.js`.

## Field updates in stream.13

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

## Limits and safety

- Batch options at initialization may be overridden per request. `batchMs`: 0–50 ms, default 16; 0 flushes each frame with output. `maxBatchCost`: 1–1,048,576, default 65,536. `maxMessages`: 1–65,536, default 1,024 message IDs in one stream, regardless of how many fields of a message are bound. The soft budget counts UTF-16 units of selected input text (32 for a custom non-text selection) at frame boundaries, not transport bytes, generated markup or model tokens. Direct HTTP streams materialize queued field changes once per flush; the first available update and completion are immediate.
- Optional `highlightMs` marks only the latest appended batch with CSS `::highlight(adsq-chat-new)`. Provide a stylesheet rule. Off by default, disabled for reduced motion or missing browser support.
- Path selection is iterative. A selector may be up to 65,536 UTF-16 code units; work is also bounded by bytes, frame size, ID count and array width. Host records passed to feed are copied with a 16,384-entry and 2,000,000-character budget.
- Root exports include `ChatEngine` for predecoded data and `FieldRenderer`. The lower-level `/runtime` exports are for integration authors. The Markdown parser tracks CommonMark 0.31.2 with two chat extensions described below. It emits intermediate markup, **not sanitized HTML**. Use the tokenizer and allowlisted DOM writer, never an HTML injection sink.
- The test suite uses local fixtures and mocked fetch. It does not certify third-party provider behavior or browser-specific rendering.

## Rendering contract

The same FieldCodec handles deltas and full-field snapshots for the framework MessageField APIs, template bindings, direct streams and the Angular Worker transports. It owns a Markdown parser, incremental HTML tokenizer and completion state per selected field. SafeDomOps applies the resulting operations; it never assigns the answer to an HTML injection sink. Ordinary appends extend existing text nodes. Highlight ranges use the inserted offset. Switching paths resets the selected field only. Non-prefix snapshots reparse the selected field and reconcile matching DOM nodes without resetting surrounding rows. A custom render callback is host code rather than a second library renderer.

An explicit path may be bare (`key.key2.key3`) or delimited (`{{key.key2.key3}}`). Numeric indexes and a fallback such as `{{items[0].label || title}}` work in both forms. These are selectors, **not** interpolation of an arbitrary string or executable JavaScript. Keep the selector in a variable if your framework would interpret the braces.

Use `contentMode: 'delta'` for fragments (including identical adjacent fragments), or `'snapshot'` for replacements. Use stable IDs and set `splitOnRoleChange` for different roles sharing a message ID. A missing ID may continue the previous message. The root reducer retains host records for custom templates. Stream template bindings project explicitly selected fields instead; a custom object selector selects the entire subtree. These contracts differ in what is retained and transported, not in how default Markdown is rendered.

HTTP inputs share the same reader and frame decoder. Host calls to feed supply already-decoded records and do not initiate network requests. Separate browser/module Worker environments compile the shared code for their own runtime; they do not share mutable parser instances. The first-party adapters use the shared default path and MessageField renderer if no custom row template is supplied. The fallback projects common response text fields (see `DEFAULT_MESSAGE_PATH`), not arbitrary objects. Use an explicit `contentField` to replace it. Native interpolation and JSX text are intentionally plain, not an alternative Markdown engine.

## Markdown since stream.12

- All default body renderers use one incremental parser. The block reader uses pinned commonmark.js 0.31.2 cursor methods; upgrade it only together with the compatibility and split tests. Complete lines advance a persistent cursor. Open blocks are provisional: a Setext underline can change a paragraph, and later definitions revise previously unresolved links. Only the dependent blocks are revisited for a late definition.
- The parser can fast-extend plain text and unindented open fenced code. For large ambiguous open blocks after 1,024 UTF-16 units, provisional text stays visible while speculative formatting can wait for geometric size checkpoints or block closure. A huge unclosed block can still require a large reconciliation. Active blocks and unresolved reference dependencies consume memory; this is not constant-memory parsing.
- Leading-pipe tables with a three-or-more-dash separator per column and paired double-tilde strikethrough remain enabled in chat. These are targeted extensions, not the entire GFM specification. Task markers are plain text. CommonMark paragraphs, soft breaks, fenced code whitespace and balanced emphasis can differ from earlier streaming dialect output.
- The low-level parser exposes unsanitized intermediate HTML. `output` is an irreversible serialized prefix, not live plaintext. It can be delayed by unresolved references. For low-level inspection, enable `interactive` for revisable, indexed `patches`; a null block removes an obsolete tail. `snapshot()` reports cumulative output and pending line, not the old mutable grammar internals. Prefer `FieldCodec` and `SafeDomOps.applyPatch` to consuming ops by hand: block revisions and suffix extensions are new wire operations. Update all deployed Worker assets together with the package.
- Serialization and display policy differ. Raw tags are tokenized, not inserted as HTML; unsupported tags and attributes are dropped, text can remain. No image, script, SVG, event-handler or arbitrary style injection. Only absolute HTTPS links without credentials are enabled. The writer patches a dedicated block wrapper per top-level block. Raw specification results are not a claim that restricted browser DOM reproduces all HTML.
- To verify exact serialization and live patch reconstruction, download the official [0.31.2 JSON corpus](https://spec.commonmark.org/0.31.2/spec.json) and run `node scripts/check-commonmark.mjs /path/to/spec.json` after building. The script checks the corpus SHA-256, all 652 examples, individual UTF-16 units and every two-part split, with and without chat extensions. No runtime normalization or downloaded executable code is used.


## Verification

Run `npm ci` and `npm run test:ci` with Node 22+. CI downloads only the versioned specification JSON and verifies its SHA-256 before parsing. For offline verification use `npm test` followed by `npm run verify:commonmark -- /path/to/spec.json`. The runtime adapter checks the incremental cursor contract at construction; a mismatched CommonMark build fails with a diagnostic. Update parser pins and verified fixtures together.

## Indexed history

`ChatEngine.feedChanges(frameOrBatch, onChange)` supplies the stable row index and immutable-by-convention value for each accepted change. Use `feed()` when a complete array is required. The engine copies that array only on the next write after exposing it. Treat returned arrays and nested values as read-only. Array input is staged atomically before callbacks, including ID and role changes. Exceptions from application callbacks occur after commit.

`JSON.stringify(engine.getMessages())` and `engine.setMessages(JSON.parse(saved))` round-trip plain message records. Keep stable IDs and use the same `idField`, `roleField`, `splitOnRoleChange` and field modes when restoring. Register trusted templates, conditions and tool handlers in application code. The library stores no credentials or callbacks in message data and executes no tool requests automatically.

## Browser diagnostics

Build with `npm ci`, then run `CHROMIUM_PATH=/path/to/chromium npm run bench:browser`. The harness serves the local distribution over loopback and checks stable identity across 81 links, three interleaved message IDs, exact token counts and real module Worker delivery. The optional Marked comparison and Playwright are development dependencies. The runtime uses CommonMark 0.31.2 with a checked cursor adapter. Its incremental block revisions pass through a separate HTML operation decoder and a restricted DOM writer.

In a Chromium 158 headless sample on Linux x64, 96 foreground incremental Markdown updates took a median 0.5 ms. Rebuilding the document after each token took 3.2 ms with CommonMark and 4.4 ms with Marked. This compares different update strategies on a shared subset, not parser conformance. The browser test is separate from the specification suite. Creating 300 trusted links with appendChild, insertBefore at the end, a fragment and insertAdjacentHTML took 0.4, 0.5, 0.3 and 1.9 ms respectively. The production writer never inserts provider HTML directly.

For 600 locally served frames the median warm completion was 9.9 ms main and 12.9 ms Worker on desktop, with 13.1 and 4.1 ms of foreground CDP task time. At 390 × 844 with a fourfold CPU slowdown it was 61.3 and 33.0 ms respectively. These are five warm requests per mode. CPU throttling does not reproduce physical mobile hardware and may affect workers differently. CDP task time includes browser work around each request and is measured separately from completion. Keep the Worker opt-in and measure first response and interaction latency on the target device.
