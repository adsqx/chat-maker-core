# Comparison results

Measured 2026-12-25 on a shared 4-core Intel Xeon 2.10 GHz VM, Node 22.24, Chromium 159 headless, esbuild 0.25.12. Timings vary by about 40% between runs on this machine; read the order of magnitude, not the last digit.

## Reproduce

Check out `chat-maker-core`, `react-chat-maker`, `solid-chat-maker` and `angular-chat-maker` side by side, run `npm install` (which builds) in each, then:

```sh
cd chat-maker-core/bench/compare
npm ci
npm run entries      # gzip of every entry point
npm run sizes        # equal-scope bundles
npm run conformance  # CommonMark and GFM
CHROMIUM_PATH=/path/to/chromium npm run stream   # about a minute
CHROMIUM_PATH=/path/to/chromium npm run safety
```

## Bundle size

gzip -9, minified, frameworks external on both sides (React, Solid, Angular, RxJS). CSS and fonts are not counted. Angular libraries are bundled from their published partial declarations without the Angular CLI optimizer, so every class of an imported entry is retained; this applies to both sides.

Versions: streaming-markdown 0.2.15, marked 18.4.4, dompurify 3.5.2, markdown-it 15.2.1, micromark 4.0.3, react-markdown 10.1.0, remark-gfm 4.0.1, streamdown 2.8.4, solid-markdown 2.1.1, ngx-markdown 20.1.0, ai 7.1.20, @ai-sdk/react 4.0.216, @ai-sdk/solid 1.2.13, @ai-sdk/angular 3.0.210, @assistant-ui/react 0.16.0, @assistant-ui/react-markdown 0.14.31, @chatscope/chat-ui-kit-react 2.1.1

**Stream Markdown safely into one element, no framework**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-core FieldRenderer | 29.0 kB |  |
| streaming-markdown (no URL filtering) | 3.3 kB |  |
| marked + DOMPurify | 34.4 kB |  |
| markdown-it (HTML off) | 42.6 kB |  |
| micromark + GFM | 21.5 kB |  |

**Stream Markdown in a React 19 component (React external)**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-react MessageField | 29.5 kB |  |
| react-markdown + remark-gfm | 51.0 kB |  |
| streamdown | 197.5 kB | 0.7 kB |

**Stream Markdown in a Solid component (Solid external)**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-solid MessageField | 29.3 kB |  |
| solid-markdown (no GFM) | 35.3 kB |  |

**Stream Markdown in an Angular 20 component (Angular and RxJS external)**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-angular MessageFieldDirective | 38.9 kB |  |
| ngx-markdown + marked | 26.1 kB |  |

**React: message list, streamed Markdown answer, send/stop/regenerate**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-react: ChatMaker + useChatSession + openaiChat | 36.1 kB |  |
| AI SDK: useChat + react-markdown + remark-gfm (no list component) | 77.8 kB | 3.7 kB |
| assistant-ui: primitives + local runtime + markdown | 234.6 kB |  |
| chatscope: list and input only (no Markdown, no transport) | 44.1 kB |  |

**Solid: the same scope**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-solid: ChatMaker + createSession + openaiChat | 36.4 kB |  |
| AI SDK 1.x: useChat + solid-markdown (no list component) | 44.2 kB |  |

**Angular: the same scope**

| bundle | initial | loaded later |
| --- | ---: | ---: |
| chat-maker-angular: ChatMaker + injectChatSession + openaiChat | 42.4 kB |  |
| AI SDK: Chat + ngx-markdown + marked (no list component) | 51.4 kB | 3.7 kB |

Where others are smaller: `streaming-markdown` is a fraction of the size (it is not a CommonMark parser and keeps unsafe link targets), `micromark` is 7 kB smaller (in browsers it decodes entities through the DOM, which a Worker cannot do), and `ngx-markdown` is smaller than the Angular field directive (no incremental rendering; the Angular package also ships its Worker client).

## Streaming time and DOM stability

The answer mixes headings, paragraphs with links, fenced code, tables and nested lists. Each update passes the library what its streaming use expects (the new fragment or the text so far); layout runs once per 100 characters. Snapshot-based libraries re-render the whole answer on every update, so their cost grows with its length. A React, Solid or Angular application that batches updates per animation frame pays less than the per-token column.

Chromium 159.0.8154.112, median of three runs (one when over 1.5 s), stopped after 2.5 s.

| renderer | 20k chars, 4 per update | 20k chars, 100 per update | 100k chars, 100 per update |
| --- | ---: | ---: | ---: |
| chat-maker-core FieldRenderer | 282 ms | 120 ms | 1253 ms |
| chat-maker-react MessageField | 403 ms | 147 ms | 1440 ms |
| chat-maker-solid MessageField | 447 ms | 123 ms | 1550 ms |
| streaming-markdown | 101 ms | 53 ms | 963 ms |
| react-markdown + remark-gfm | over 2.5 s (15% done) | over 2.5 s (68% done) | over 2.5 s (14% done) |
| streamdown | over 2.5 s (28% done) | 1108 ms | over 2.5 s (51% done) |
| solid-markdown + remark-gfm | over 2.5 s (7% done) | over 2.5 s (32% done) | over 2.5 s (7% done) |
| marked + DOMPurify | over 2.5 s (26% done) | over 2.5 s (91% done) | over 2.5 s (18% done) |
| marked + Angular sanitizer (as ngx-markdown) | over 2.5 s (27% done) | over 2.5 s (95% done) | over 2.5 s (21% done) |
| markdown-it | over 2.5 s (50% done) | 1732 ms | over 2.5 s (22% done) |
| micromark + GFM | over 2.5 s (17% done) | over 2.5 s (65% done) | over 2.5 s (14% done) |

20k characters, 100 per update: nodes removed while streaming, and a selection made early on.

| renderer | DOM nodes removed | selection in the first paragraph | selection in a growing code block |
| --- | ---: | --- | --- |
| chat-maker-core FieldRenderer | 15 | kept | kept |
| chat-maker-react MessageField | 15 | kept | kept |
| chat-maker-solid MessageField | 15 | kept | kept |
| streaming-markdown | 0 | kept | kept |
| react-markdown + remark-gfm | 29 | kept | lost |
| streamdown | 28 | kept | kept |
| solid-markdown + remark-gfm | 143889 | lost | lost |
| marked + DOMPurify | 172876 | lost | lost |
| marked + Angular sanitizer (as ngx-markdown) | 172876 | lost | lost |
| markdown-it | 172876 | lost | lost |
| micromark + GFM | 172730 | lost | lost |

`streaming-markdown` is faster and never removes a node: it appends only, and does not revise earlier text when later input changes its meaning (which is also why it differs from CommonMark below). The ngx-markdown row is `marked` plus Angular's HTML sanitizer, the library's default pipeline, without its change detection.

## Markdown conformance

CommonMark 0.31.2 examples from the `commonmark-spec` package and 24 cases written from the GFM extension examples (`fixtures/gfm.json`; `marked` and `micromark` pass all 24). Comparison is by document structure, text, link targets and alignment.

| parser (HTML string) | CommonMark 652 | GFM cases 24 |
| --- | ---: | ---: |
| chat-maker-core (chat profile) | 650 | 20 |
| marked | 644 | 24 |
| markdown-it (html, linkify) | 648 | 17 |
| micromark + gfm | 643 | 24 |

| safe renderer (DOM) | CommonMark, 588 without raw HTML sections | same, link targets and images ignored | GFM cases 24 |
| --- | ---: | ---: | ---: |
| chat-maker-core FieldRenderer | 461 | 579 | 20 |
| streaming-markdown | 171 | 189 | 7 |
| react-markdown + remark-gfm | 564 | 568 | 24 |
| streamdown | 446 | 449 | 21 |

Chat Maker's two CommonMark differences with the chat profile are bare URLs that GFM turns into links. Its four GFM differences are deliberate: `www.` addresses get `https://` instead of `http://`, and e-mail addresses stay text because only HTTPS links are enabled. The DOM writer also drops relative and `http:` links, images and raw HTML tags outside its allow-list by design; the middle column removes link targets and images from the comparison. `solid-markdown`, `marked` and others are not in the second table because they are not safe by default or need a DOM framework harness.

## Hostile input

Each payload is rendered into its own page. "Remote request" counts fetches that start without user action, such as an image. Chat Maker shows no images at all, which is the reason for its zero in that column.

22 payloads per renderer, default options.

| renderer | script ran | dangerous element, attribute or URL left in DOM | remote request without a click |
| --- | ---: | ---: | ---: |
| chat-maker-core FieldRenderer | 0 | 0 | 0 |
| chat-maker-react MessageField | 0 | 0 | 0 |
| chat-maker-solid MessageField | 0 | 0 | 0 |
| streaming-markdown | 0 | 5 | 1 |
| react-markdown + remark-gfm | 0 | 0 | 1 |
| streamdown | 0 | 0 | 2 |
| solid-markdown + remark-gfm | 0 | 8 | 1 |
| marked (innerHTML, unsanitized) | 2 | 18 | 4 |
| marked + DOMPurify | 0 | 2 | 3 |
| marked + Angular sanitizer (as ngx-markdown) | 0 | 2 | 2 |
| markdown-it | 0 | 0 | 1 |
| micromark + GFM | 0 | 0 | 1 |

## Entry points before and after

Bytes of gzip -9 for each published entry, against the revisions this work started from. `a + b` is initial plus lazily loaded.

| package | entry | before | after |
| --- | --- | ---: | ---: |
| chat-maker-core | `.` | 58275 | 32055 |
| chat-maker-core | `./runtime` | 59670 | 33450 |
| chat-maker-core | `./stream` | 6851 + 58500 | 8814 + 29568 |
| chat-maker-core | `./trace` | new | 5111 |
| chat-maker-core | `./session` | new | 4429 |
| chat-maker-core | `./presets` | new | 1082 |
| chat-maker-core | `./dom` | new | 1475 |
| chat-maker-core | `./stream.main.mjs` | 58500 | 32210 |
| chat-maker-core | `./stream.worker.mjs` | 58672 | 32383 |
| react-chat-maker | `.` | 58785 | 32570 |
| react-chat-maker | `./stream` | 7184 + 58500 | 9145 + 29568 |
| react-chat-maker | `./session` | new | 4596 |
| react-chat-maker | `./trace` | new | 5202 |
| react-chat-maker | `./dom` | new | 1670 |
| solid-chat-maker | `.` | 59078 | 32857 |
| solid-chat-maker | `./stream` | 6939 + 58500 | 8891 + 29568 |
| solid-chat-maker | `./session` | new | 4578 |
| solid-chat-maker | `./trace` | new | 5240 |
| solid-chat-maker | `./dom` | new | 1610 |
| angular-chat-maker | `.` | 65124 | 39001 |
| angular-chat-maker | `./stream` | 6922 + 58500 | 8874 + 29568 |
| angular-chat-maker | `./session` | new | 4595 |
| angular-chat-maker | `./trace` | new | 5252 |
| angular-chat-maker | `./dom` | new | 1718 |
| angular-chat-maker | `./chat-maker.worker.mjs` | 59749 | 33312 |
| angular-chat-maker | `./chat-maker.pm.worker.mjs` | 59031 | 32591 |
| angular-chat-maker | `./chat-maker.guarded.worker.mjs` | 59157 | 32717 |

A React application that uses both `ChatMaker` and `useChatStream` in main mode downloads 40.5 kB of Chat Maker code, down from 122.3 kB (Solid 121.9 to 40.0 kB, Angular 129.5 to 46.2 kB): the lazy engine now shares its parser with the history renderer.
