# DOM helpers

`@adsq/chat-maker-core/dom` is optional browser behaviour for rendered chats. The adapters wrap it in their `./dom` entry.

```ts
import {stickToBottom, codeBlocks, createAnnouncer} from '@adsq/chat-maker-core/dom';

const scroll = stickToBottom(scroller);   // follows new content while the reader is at the end
const code = codeBlocks(scroller, {highlight: (text, language) => tokens});
const announcer = createAnnouncer();
announcer.announce('Answer received');
```

- `stickToBottom(element, {threshold})`: `atBottom`, `scrollToBottom()`, `subscribe`, `dispose`. Scrolling up stops following; returning to the end starts it again.
- `codeBlocks(root, options)`: a copy button per code block (`copy: {label, copied}` or `false`), highlighting and a `decorate(pre, code, language)` hook. `highlight` returns `[start, end, type]` ranges from any highlighter; they are painted with the CSS Custom Highlight API, so text nodes and the reader's selection are left alone. Without browser support there are no colours. `decorate` can render math or diagrams; elements it adds need the `data-chat-ui` attribute.
- `createAnnouncer(document)`: a polite live region. Announce short states, not tokens.

The helpers ship no CSS. A minimal version:

```css
.chat-answer pre { position: relative; }
.chat-answer pre > button[data-chat-ui] { position: absolute; top: 4px; right: 4px; }
::highlight(chat-keyword) { color: #8250df; }
::highlight(chat-string) { color: #0a3069; }
```

The copy button is the first child of `pre`.
