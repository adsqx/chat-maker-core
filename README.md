# Chat Maker Core

Streams an AI answer (SSE or NDJSON) into the page as safe, incrementally updated Markdown. Framework-neutral; used by the [React](https://github.com/adsqx/react-chat-maker), [SolidJS](https://github.com/adsqx/solid-chat-maker) and [Angular](https://github.com/adsqx/angular-chat-maker) adapters. No runtime dependencies, endpoint or API key.

- New text extends existing DOM nodes, so a reader's selection survives while the answer streams.
- Only allow-listed elements and absolute HTTPS links are created. No `innerHTML`.
- Optional entries: [conversation session](docs/session.md) (stop, retry, edit, branches), [trace](docs/trace.md) of tools and reasoning, provider presets, [scroll and code helpers](docs/dom.md). Main thread or Web Worker.

## Install

Git preview `0.0.0-stream.14` (the npm release `stream.13` is older). Replace `CORE_SHA` with a reviewed commit; `prepare` builds on install.

```sh
npm install 'git+https://github.com/adsqx/chat-maker-core.git#CORE_SHA'
```

## Stream one answer

```ts
import {bindChatStream} from '@adsq/chat-maker-core/stream';

const stream = bindChatStream(document.querySelector('#answer'), {mode: 'main'});
await stream.start({url: '/api/chat', protocol: 'ndjson', contentField: 'content'});
// {"id":"a","role":"assistant","content":"Hel"}
// {"id":"a","role":"assistant","content":"lo"}
```

## Size

gzip -9, minified, frameworks external. [Method, all scenarios and every entry point](bench/compare/RESULTS.md).

| stream Markdown into one element | kB |
| --- | ---: |
| `streaming-markdown` 0.2.15 (not CommonMark, keeps unsafe links) | 3.3 |
| `micromark` 4 + GFM | 21.5 |
| **this package, `FieldRenderer`** | **29.0** |
| `marked` 18 + DOMPurify 3 | 34.4 |
| `markdown-it` 15 | 42.6 |
| `react-markdown` 10 + `remark-gfm` (React external) | 51.0 |
| `streamdown` 2 (React external) | 197.5 |

| entry point | kB |
| --- | ---: |
| `.` (history and rendering) | 32.1 |
| `./stream` | 8.8, then 29.6 when streaming starts |
| `./trace` / `./session` | 5.1 / 4.4 |
| `./presets` / `./dom` | 1.1 / 1.5 |

## Performance

Milliseconds to stream an answer with code, tables and lists into Chromium 159 on a shared Xeon 2.1 GHz VM; "over" means stopped after 2.5 s. Timings vary about 40% between runs.

| renderer | 20k chars, 4 per update | 20k, 100 per update | 100k, 100 per update | selection survives in code |
| --- | ---: | ---: | ---: | --- |
| `streaming-markdown` (append only) | 101 | 53 | 963 | yes |
| **this package** | 282 | 120 | 1253 | yes |
| `streamdown` | over | 1108 | over | yes |
| `markdown-it` + `innerHTML` | over | 1732 | over | no |
| `marked` + DOMPurify | over | over | over | no |
| `react-markdown` | over | over | over | no |

## Safety and conformance

22 hostile payloads: no script, unsafe URL or remote request from this package; `marked` + DOMPurify leaves 2 unsafe results and starts 3 requests (images), `streaming-markdown` 5 and 1. As an HTML parser with chat extensions it matches 650 of 652 CommonMark examples (the two differences are bare URLs turned into links). The safe DOM writer deliberately drops images, relative and `http:` links and most raw HTML, so it is not a full CommonMark or GFM renderer: [details](bench/compare/RESULTS.md).

## Documentation

- [Streaming](docs/streaming.md): template-owned fields, field update rules, Worker mode, limits, history.
- [Rendering](docs/rendering.md): rendering contract, dialect, verification.
- [Session and presets](docs/session.md), [trace](docs/trace.md), [DOM helpers](docs/dom.md).

## Development

Node 22 or newer.

```sh
npm ci
npm test
npm run verify:commonmark -- /path/to/spec.json   # https://spec.commonmark.org/0.31.2/spec.json
CHROMIUM_PATH=/path/to/chromium npm run test:browser
```

`npm run test:ci` downloads the specification file itself. Comparison benchmarks are in [bench/compare](bench/compare/RESULTS.md).
