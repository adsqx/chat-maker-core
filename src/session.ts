/** Optional conversation controller over any ChatMaker handle: send, stop, retry,
 * regenerate, edit with branches, resume and persistence. It owns requests and message
 * status; the adapter keeps owning rows and rendering. */
import type {ChatMakerHandle} from './chat-core.js';
import {DEFAULT_MESSAGE_PATH, pickData} from './data-path.js';
import {readFrames} from './transport.js';
import type {Trace, TraceItem} from './trace.js';
import type {StreamRequest} from './types.js';

export interface SessionMessage {
  id: string;
  role: string;
  content?: string;
  reasoning?: string;
  status?: 'streaming' | 'done' | 'error' | 'aborted';
  error?: string | null;
  complete?: boolean;
  steps?: readonly TraceItem[];
  [field: string]: unknown;
}
/** What one provider record adds to the answer. Other fields merge into the message
 * with the engine's rules: text appends, `status` and `results` replace. */
export interface SessionDelta {
  content?: string;
  reasoning?: string;
  /** Start a new Markdown block if the answer already has text. */
  paragraph?: boolean;
  done?: boolean;
  error?: string;
  [field: string]: unknown;
}
export type SessionStatus = 'ready' | 'submitted' | 'streaming' | 'error';
export interface SessionContext {
  signal: AbortSignal;
  /** The answer being written. */
  message: SessionMessage;
  /** True when continuing an interrupted answer. The server must support it. */
  resume: boolean;
}
export interface SessionOptions {
  /** The handle of a mounted ChatMaker, or a getter for it. */
  chat: ChatMakerHandle<any> | (() => ChatMakerHandle<any> | null | undefined);
  /** Build the request for the history that precedes the answer. */
  request(history: SessionMessage[], context: SessionContext): StreamRequest | Promise<StreamRequest>;
  /** Provider record to delta, for example from `/presets`. Default: the common text paths. */
  map?(frame: Record<string, unknown>): SessionDelta | null | undefined | void;
  /** One trace per answer; its steps are stored on the message. */
  trace?(): Trace;
  /** Coalesce deltas for this long (ms). Default 16. */
  batchMs?: number;
  /** Repeat a request that failed before any output, this many times. Default 0. */
  retries?: number;
  createId?(): string;
  onFinish?(message: SessionMessage): void;
  onError?(error: Error, message: SessionMessage): void;
  /** Replace HTTP, for example with a WebSocket. Call `receive` for every record. */
  transport?(request: StreamRequest, signal: AbortSignal, receive: (frame: Record<string, unknown>) => void): Promise<void>;
}
interface Branch { versions: SessionMessage[][]; current: number; }
export interface SessionSnapshot { messages: SessionMessage[]; branches: Record<string, Branch>; }
export interface ChatSession {
  readonly status: SessionStatus;
  readonly error: string | undefined;
  /** Stops a running answer first. */
  send(input: string | Partial<SessionMessage>): Promise<void>;
  stop(): void;
  /** Replace an answer (default: the last one). The old one stays as a branch. */
  regenerate(id?: string): Promise<void>;
  /** Continue the last answer: after an error or a stop, or after its approval or tool
   * step has been answered. */
  resume(): Promise<void>;
  /** Replace a user message and answer it again. The old turn stays as a branch. */
  edit(id: string, input: string | Partial<SessionMessage>): Promise<void>;
  /** Alternatives at the position of this message. */
  branches(id: string): {index: number; count: number};
  select(id: string, index: number): void;
  /** Answer an `approval` step. Telling the server is up to the application. */
  approve(messageId: string, stepId: string, approved: boolean): void;
  snapshot(): SessionSnapshot;
  restore(snapshot: SessionSnapshot): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

function defaultMap(frame: Record<string, unknown>): SessionDelta {
  const content = pickData(frame, DEFAULT_MESSAGE_PATH), reasoning = pickData(frame, 'reasoning');
  const error = frame.error;
  return {
    content: typeof content === 'string' ? content : undefined,
    reasoning: typeof reasoning === 'string' ? reasoning : undefined,
    done: !!(frame.done || frame.complete),
    error: error ? String(pickData(error, 'message') ?? (typeof error === 'string' ? error : 'Stream error')) : undefined,
  };
}

export function createChatSession(options: SessionOptions): ChatSession {
  // Options are read when used, so a framework binding can pass the latest callbacks.
  const listeners = new Set<() => void>();
  const branches = new Map<string, Branch>();
  const traces = new Map<string, Trace>();
  let status: SessionStatus = 'ready', error: string | undefined, sequence = 0, disposed = false;
  let active: {stop(): void} | undefined;

  const createId = () => options.createId?.() ?? 'm' + Date.now().toString(36) + '-' + (++sequence) + Math.random().toString(36).slice(2, 6);
  function chat() {
    const handle = typeof options.chat === 'function' ? options.chat() : options.chat;
    if (!handle) throw Error('The chat is not mounted');
    return handle;
  }
  const rows = () => chat().getMessages() as SessionMessage[];
  function set(next: SessionStatus, message?: string) {
    if (next === status && message === error) return;
    status = next; error = message;
    for (const listener of listeners) listener();
  }
  function position(id: string) {
    const list = rows(), index = list.findIndex(row => row.id === id);
    if (index < 0) throw Error('Unknown message: ' + id);
    return {list, index, parent: index ? list[index - 1].id : ''};
  }
  /** Keep the current tail as a version and cut the history before it. */
  function fork(index: number) {
    const list = rows(), parent = index ? list[index - 1].id : '';
    let branch = branches.get(parent);
    if (!branch) branches.set(parent, branch = {versions: [[]], current: 0});
    branch.versions[branch.current] = list.slice(index);
    branch.current = branch.versions.push([]) - 1;
    chat().setMessages(list.slice(0, index));
  }
  function userMessage(input: string | Partial<SessionMessage>): SessionMessage {
    const data = typeof input === 'string' ? {content: input} : input;
    return {role: 'user', ...data, id: data.id ?? createId(), complete: true};
  }

  /** The live trace of an answer; one brought back with `restore()` goes on from its saved steps. */
  function traceOf(row: SessionMessage) {
    let trace = traces.get(row.id);
    if (!trace && options.trace) {
      traces.set(row.id, trace = options.trace());
      if (row.steps?.length && !trace.steps.length) trace.restore(row.steps);
    }
    return trace;
  }

  async function answer(row: SessionMessage, resume: boolean) {
    const handle = chat(), abort = new AbortController(), {id, role} = row;
    const history = (handle.getMessages() as SessionMessage[]).filter(item => item.id !== id);
    const trace = traceOf(row);
    let queue: object[] = [], timer: ReturnType<typeof setTimeout> | undefined;
    let text = !!row.content, output = false, done = false, finished = false;
    let steps = trace?.steps;
    function flush() {
      clearTimeout(timer); timer = undefined;
      if (trace && trace.steps !== steps) {
        steps = trace.steps;
        // Null first, so the new list replaces the old one instead of merging with it.
        queue.push({id, role, steps: null}, {id, role, steps});
      }
      if (!queue.length) return;
      const batch = queue;
      queue = [];
      handle.feed(batch);
    }
    function receive(frame: Record<string, unknown>) {
      if (finished) return;
      trace?.push(frame);
      const delta = (options.map ?? defaultMap)(frame);
      let changed = !!trace && trace.steps !== steps;
      if (delta) {
        const {done: last, error: failure, paragraph, id: _, role: __, ...data} = delta;
        if (failure) throw Error(failure);
        if (last) done = true;
        if (paragraph && text) data.content = '\n\n' + (data.content ?? '');
        for (const key in data) if (data[key] === undefined || data[key] === '') delete data[key];
        if (data.content) text = true;
        if (Object.keys(data).length) { queue.push({...data, id, role}); changed = true; }
      }
      if (!changed) return;
      output = true;
      set('streaming');
      const wait = options.batchMs ?? 16;
      if (wait) timer ??= setTimeout(flush, wait); else flush();
    }
    function finish(state: 'done' | 'error' | 'aborted', failure?: string) {
      if (finished) return;
      finished = true;
      active = undefined;
      if (state === 'done') {
        const open = trace?.steps.filter(step => step.kind === 'reasoning' && step.status === 'running') ?? [];
        trace?.apply(...open.map(step => ({id: step.id, status: 'done' as const})));
      } else trace?.abort(failure);
      queue.push({id, role, status: state, error: failure ?? null, complete: true});
      flush();
      set(state === 'error' ? 'error' : 'ready', failure);
      // A view being unmounted has already cleared its ref: keep using this handle.
      const message = (handle.getMessages() as SessionMessage[]).find(item => item.id === id);
      if (!message) return;
      if (state === 'done') options.onFinish?.(message);
      if (state === 'error') options.onError?.(Error(failure), message);
    }
    active = {stop() { abort.abort(); finish('aborted'); }};
    handle.feed({id, role, status: 'streaming', error: null, complete: false});
    set('submitted');
    for (let attempt = 0; ; attempt++) {
      try {
        const request = await options.request(history, {signal: abort.signal, message: row, resume});
        if (finished) return;
        if (options.transport) await options.transport(request, abort.signal, receive);
        else await readFrames(request, abort.signal, receive, () => done);
        return finish(abort.signal.aborted ? 'aborted' : 'done');
      } catch (failure) {
        if (finished) return;
        if (abort.signal.aborted) return finish('aborted');
        if (!output && attempt < (options.retries ?? 0)) {
          await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
          if (finished) return;
          continue;
        }
        return finish('error', failure instanceof Error ? failure.message : 'Stream error');
      }
    }
  }
  function reply() {
    const row: SessionMessage = {id: createId(), role: 'assistant', content: ''};
    chat().feed(row);
    return answer(row, false);
  }
  function begin() {
    if (disposed) throw Error('Disposed session');
    active?.stop();
  }

  return {
    get status() { return status; },
    get error() { return error; },
    async send(input) {
      begin();
      chat().feed(userMessage(input));
      return reply();
    },
    stop() { active?.stop(); },
    async regenerate(id) {
      begin();
      const target = id ?? [...rows()].reverse().find(row => row.role === 'assistant')?.id;
      if (target === undefined) throw Error('Nothing to regenerate');
      fork(position(target).index);
      return reply();
    },
    async resume() {
      begin();
      const last = rows().at(-1);
      if (!last || last.role !== 'assistant' || last.status === 'done' && !last.steps?.length) throw Error('Nothing to resume');
      return answer(last, true);
    },
    async edit(id, input) {
      begin();
      const {list, index} = position(id);
      const next = userMessage(typeof input === 'string' ? {...list[index], content: input, id: undefined} : input);
      fork(index);
      chat().feed(next);
      return reply();
    },
    branches(id) {
      const branch = branches.get(position(id).parent);
      return branch ? {index: branch.current, count: branch.versions.length} : {index: 0, count: 1};
    },
    select(id, index) {
      begin();
      const at = position(id), branch = branches.get(at.parent);
      if (!branch || !branch.versions[index]) throw Error('Unknown branch');
      branch.versions[branch.current] = at.list.slice(at.index);
      branch.current = index;
      chat().setMessages(at.list.slice(0, at.index).concat(branch.versions[index]));
      set('ready');
    },
    approve(messageId, stepId, approved) {
      const row = rows().find(item => item.id === messageId);
      if (!row) return;
      const trace = traceOf(row);
      let steps = row.steps;
      if (trace) {
        trace.approve(stepId, approved);
        steps = trace.steps;
      } else {
        // No trace in this session: update the stored top-level step.
        steps = steps?.map(step => step.id !== stepId || step.status !== 'approval' ? step :
          approved ? {...step, status: 'running'} : {...step, status: 'error', detail: 'Denied'});
      }
      if (steps !== row.steps) chat().feed([{id: messageId, role: row.role, steps: null}, {id: messageId, role: row.role, steps}]);
    },
    snapshot() {
      return {messages: rows(), branches: Object.fromEntries(branches)};
    },
    restore(snapshot) {
      active?.stop();
      branches.clear();
      traces.clear();
      for (const [key, value] of Object.entries(snapshot.branches ?? {}))
        branches.set(key, {current: value.current, versions: value.versions.slice()});
      chat().setMessages(snapshot.messages.map(row => row.status === 'streaming' ? {...row, status: 'aborted', complete: true} : row));
      set('ready');
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    dispose() {
      active?.stop();
      disposed = true;
      listeners.clear();
    },
  };
}
