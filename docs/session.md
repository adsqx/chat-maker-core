# Session and presets

`@adsq/chat-maker-core/session` controls a conversation shown by any `ChatMaker` (React, Solid, Angular) or by any object with `feed`, `getMessages`, `setMessages` and `reset`. The session owns requests and message status. The adapter keeps owning rows and rendering. The default entry does not include it.

```ts
import {createChatSession} from '@adsq/chat-maker-core/session';
import {openaiChat} from '@adsq/chat-maker-core/presets';

const session = createChatSession({
  chat: () => handle,               // the mounted ChatMaker
  map: openaiChat,
  request: history => ({url: '/api/chat', method: 'POST', body: JSON.stringify({messages: history})}),
});
await session.send('Hello');
```

| call | effect |
| --- | --- |
| `send(text or message)` | Appends the user message and streams an answer. Stops a running one first. |
| `stop()` | Aborts; the partial answer stays with status `aborted`. |
| `resume()` | Requests again with `resume: true` and appends to the last answer: after an error or a stop, or after an approval or tool step was answered. The server has to support it. |
| `regenerate(id?)` | Answers again. The old answer and everything after it become a branch. |
| `edit(id, input)` | Replaces a user message and answers it. The old turn becomes a branch. |
| `branches(id)`, `select(id, index)` | `{index, count}` at this position, and switching between them. |
| `approve(messageId, stepId, approved)` | Sets an approval step to running or denied. Telling the server is up to the application. |
| `snapshot()`, `restore(data)` | Messages and branches as plain JSON. A message saved while streaming is restored as `aborted`; `resume()` and `approve()` go on from its saved steps. |
| `status`, `error`, `subscribe` | `ready`, `submitted`, `streaming` or `error`. |

Options: `request(history, {signal, message, resume})` returns a URL, method, headers, body and protocol (`sse` or `ndjson`). `batchMs` (default 16) groups deltas. `retries` repeats a request that failed before any output, with exponential delay. `transport(request, signal, receive)` replaces HTTP, for example with a WebSocket. `trace` gives each answer its own [trace](trace.md), stored as `message.steps`. `createId`, `onFinish`, `onError`.

A message is `{id, role, content, reasoning?, status, error, complete, steps?}`. The session runs on the main thread; it is not meant for the Angular list's Worker mode. Reconnecting to a half-sent server stream (`Last-Event-ID`) is not handled: `resume` is a new request.

## Presets

A `map` turns one provider record into `{content?, reasoning?, paragraph?, done?, error?}`.

| preset | records |
| --- | --- |
| `openaiChat` | Chat Completions and compatible servers |
| `openaiResponses` | Responses streaming events |
| `anthropic` | Messages streaming events |
| `aiSdk` | AI SDK UI message stream |

Without `map`, common text paths (`content`, `text`, `choices[0].delta.content`, ...) are read. For single-answer streaming without a session, spread `openaiPaths` or `anthropicPaths` into the stream request. Keys belong on your server; these presets do not call a provider.
