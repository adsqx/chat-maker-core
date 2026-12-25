# Trace

`@adsq/chat-maker-core/trace` folds streamed records into plain, serialisable steps: reasoning, tool calls with input, output, error and approval, tasks and sources. No UI and no framework.

```ts
type TraceItem = {
  id: string; kind: 'reasoning' | 'tool' | 'search' | 'task' | 'source'; title: string;
  status: 'pending' | 'running' | 'done' | 'error' | 'approval';
  startedAt?: number; endedAt?: number; input?: unknown; output?: unknown;
  detail?: string; url?: string; approvalId?: string; children?: readonly TraceItem[];
};
```

`steps` is replaced, never mutated. A step keeps its identity until it (or a child) changes.

```ts
import {createTrace, anthropicTrace, readTrace} from '@adsq/chat-maker-core/trace';

const trace = createTrace(anthropicTrace());
trace.subscribe(() => draw(trace.steps));
await readTrace(trace, {url: '/api/chat'}, abort.signal); // or trace.push(record) per record
```

Mappers: `anthropicTrace()`, `openaiResponsesTrace()`, `aiSdkTrace()`. Create one per trace. For another format pass your own `frame => event | event[]`, where an event is `{id, kind?, title?, status?, input?, output?, detail?, url?, parent?, append?}`, or `{end: 'done' | 'error'}`.

`approve(id, approved)`, `abort(detail?)`, `finish()`, `reset()`, `restore(steps)` for saved steps with their times. A tool stays `running` until its result arrives, also when the response that requested it has ended. `url` is unvalidated provider data: render only http(s), mailto or relative links.

## With a chat session and Solid Kit

The session stores each answer's steps on the message. [Solid Kit](https://github.com/adsqx/solid-kit) draws them in Solid, React and Angular; neither package depends on the other.

```tsx
// React. In Solid import from '@adsq/solid-kit' and '@adsq/chat-maker-solid/...'.
import {Trace} from '@adsq/solid-kit/react';
import {useChatSession} from '@adsq/chat-maker-react/session';
import {createTrace, aiSdkTrace} from '@adsq/chat-maker-react/trace';
import {aiSdk} from '@adsq/chat-maker-core/presets';

const {session} = useChatSession({chat: () => chat.current, map: aiSdk, trace: () => createTrace(aiSdkTrace()), request});

<ChatMaker ref={chat} template={message => <>
  {message.steps?.length ? <Trace steps={message.steps}
    onApprove={(step, ok) => { session.approve(message.id, step, ok); session.resume(); }} /> : null}
  <MessageField message={message} path="content" />
</>} />
```

`resume()` sends the history and the answer (with its steps) to your `request`, which tells the server the decision. In Angular use `<kit-trace [steps]="message.steps" (approve)="decide(message.id, $event)" />`.

The message holds copies of the steps, so key your own rows by `step.id` (the Kit does).

## Bindings

`useTrace(map)` (React), `createTraceSignal(map)` (Solid) and `injectTrace(map)` (Angular), each from the adapter's `./trace`, for a trace outside a chat message.
