/** Folds streamed provider records into serialisable trace steps (reasoning, tool calls,
 * tasks, sources). No UI and no framework: a step keeps its identity until it changes. */
import {ownValue, plainData} from './data-boundary.js';

export type TraceKind = 'reasoning' | 'tool' | 'search' | 'task' | 'source';
export type TraceStatus = 'pending' | 'running' | 'done' | 'error' | 'approval';
export interface TraceItem {
  readonly id: string;
  readonly kind: TraceKind;
  readonly title: string;
  readonly status: TraceStatus;
  readonly startedAt?: number;
  readonly endedAt?: number;
  readonly input?: unknown;
  readonly output?: unknown;
  /** Reasoning text, approval question or error message. */
  readonly detail?: string;
  /** Link of a source. Unvalidated data: render only http(s), mailto or relative URLs. */
  readonly url?: string;
  /** Provider approval request id, when it differs from the step id. */
  readonly approvalId?: string;
  readonly children?: readonly TraceItem[];
}
export type TraceStep = TraceItem;

/** A change to one step. Unknown ids create a step; missing fields stay as they are. */
export interface TraceEvent extends Partial<Omit<TraceItem, 'id' | 'children' | 'startedAt' | 'endedAt'>> {
  id: string;
  /** Id of the containing step. Used only when the step is created. */
  parent?: string;
  /** Appended to the current text instead of replacing it. */
  append?: {input?: string; output?: string; detail?: string};
}
/** End of a run: settle what is still open. */
export type TraceSignal = {end: 'done'} | {end: 'error'; detail?: string};
export type TraceMapper<Frame = any> = (frame: Frame) => TraceEvent | TraceSignal | readonly (TraceEvent | TraceSignal)[] | null | undefined | void;

export interface Trace<Frame = any> {
  /** Replaced, never mutated. The same array while nothing changes. */
  readonly steps: readonly TraceItem[];
  /** Maps provider records and applies them with one notification. */
  push(...frames: Frame[]): void;
  /** Applies already normalised changes. */
  apply(...events: (TraceEvent | TraceSignal)[]): void;
  /** Answers a step in the `approval` state. The application still informs its server. */
  approve(id: string, approved: boolean): void;
  /** Marks open steps as failed, for example after the user stops the stream. */
  abort(detail?: string): void;
  /** Marks running steps as done. */
  finish(): void;
  reset(): void;
  /** Replaces the steps with saved ones, with their times, and goes on from there. */
  restore(items: readonly TraceItem[]): void;
  subscribe(listener: () => void): () => void;
}

const maxSteps = 2000, maxText = 1_000_000;
const statuses = new Set(['pending', 'running', 'done', 'error', 'approval']);
const kinds = new Set(['reasoning', 'tool', 'search', 'task', 'source']);
const fields = ['kind', 'title', 'status', 'input', 'output', 'detail', 'url', 'approvalId'] as const;
type Draft = {-readonly [K in keyof TraceItem]: TraceItem[K]};

export function createTrace<Frame = TraceEvent | TraceSignal>(
  map: TraceMapper<Frame> = frame => frame as TraceEvent, {now = Date.now}: {now?: () => number} = {},
): Trace<Frame> {
  let steps: readonly TraceItem[] = [];
  let changed = false;
  const paths = new Map<string, number[]>();
  const listeners = new Set<() => void>();

  function item(path: number[]) {
    let list = steps, found!: TraceItem;
    for (const index of path) { found = list[index]; list = found.children!; }
    return found;
  }
  /** Copy the changed step and its ancestors only. */
  function write(path: number[], next: TraceItem) {
    const copy = (list: readonly TraceItem[], depth: number): TraceItem[] => {
      const out = list.slice(), index = path[depth];
      out[index] = depth === path.length - 1 ? next : {...out[index], children: copy(out[index].children!, depth + 1)};
      return out;
    };
    steps = copy(steps, 0);
    changed = true;
  }
  function settle(step: Draft) {
    if (step.status === 'running') step.startedAt ??= now();
    if (step.status === 'done' || step.status === 'error') step.endedAt ??= now();
    else delete step.endedAt;
  }
  function upsert(event: TraceEvent) {
    const id = ownValue(event, 'id');
    if (typeof id !== 'string' || !id) return;
    let path = paths.get(id);
    const before = path && item(path);
    if (!before && paths.size >= maxSteps) return;
    const step: Draft = before ? {...before} : {id, kind: 'tool', title: id, status: 'running'};
    let dirty = !before;
    for (const key of fields) {
      let value = ownValue(event, key);
      if (value === undefined) continue;
      if (key === 'status' ? !statuses.has(value as string) : key === 'kind' ? !kinds.has(value as string) : false) continue;
      if (key === 'input' || key === 'output') value = plainData(value);
      else if (typeof value !== 'string') continue;
      else if (value.length > maxText) value = value.slice(0, maxText);
      if (value === undefined || Object.is(step[key], value)) continue;
      (step as unknown as Record<string, unknown>)[key] = value;
      dirty = true;
    }
    const append = ownValue(event, 'append');
    for (const key of ['input', 'output', 'detail'] as const) {
      const text = ownValue(append, key);
      if (typeof text !== 'string' || !text) continue;
      const current = typeof step[key] === 'string' ? step[key] as string : '';
      if (current.length >= maxText) continue;
      (step as unknown as Record<string, unknown>)[key] = current + text;
      dirty = true;
    }
    if (!dirty) return;
    if (!before || step.status !== before.status) settle(step);
    if (path) { write(path, step); return; }
    const parent = ownValue(event, 'parent');
    const at = typeof parent === 'string' ? paths.get(parent) : undefined;
    if (at) {
      const owner = item(at), children = owner.children ?? [];
      paths.set(id, [...at, children.length]);
      write(at, {...owner, children: [...children, step]});
    } else {
      paths.set(id, [steps.length]);
      steps = [...steps, step];
      changed = true;
    }
  }
  function close(status: 'done' | 'error', detail?: string) {
    const open = status === 'done' ? ['running'] : ['running', 'pending', 'approval'];
    const walk = (list: readonly TraceItem[]): readonly TraceItem[] => {
      let out: TraceItem[] | undefined;
      list.forEach((step, index) => {
        const children = step.children && walk(step.children);
        const ends = open.includes(step.status);
        if (!ends && children === step.children) return;
        const next: Draft = {...step};
        if (children) next.children = children;
        if (ends) {
          next.status = status;
          if (detail && !next.detail) next.detail = detail;
          settle(next);
        }
        (out ??= list.slice())[index] = next;
      });
      return out ?? list;
    };
    const next = walk(steps);
    if (next !== steps) { steps = next; changed = true; }
  }
  function one(event: TraceEvent | TraceSignal) {
    if (!event || typeof event !== 'object') return;
    const end = ownValue(event, 'end');
    if (end === 'done') close('done');
    else if (end === 'error') close('error', (event as {detail?: string}).detail);
    else upsert(event as TraceEvent);
  }
  function clear() {
    if (steps.length) changed = true;
    steps = [];
    paths.clear();
  }
  function commit() {
    if (!changed) return;
    changed = false;
    for (const listener of listeners) listener();
  }
  const apply = (...events: (TraceEvent | TraceSignal)[]) => { events.forEach(one); commit(); };
  return {
    get steps() { return steps; },
    push(...frames) {
      for (const frame of frames) {
        const result = map(frame);
        if (Array.isArray(result)) result.forEach(one);
        else if (result) one(result as TraceEvent);
      }
      commit();
    },
    apply,
    approve(id, approved) {
      const path = paths.get(id);
      if (path && item(path).status === 'approval') {
        // The step starts now: the time it waited for an answer is not its own.
        if (approved) { const {startedAt: _, ...step} = item(path); write(path, step); }
        apply(approved ? {id, status: 'running'} : {id, status: 'error', detail: 'Denied'});
      }
    },
    abort(detail = 'Aborted') { close('error', detail); commit(); },
    finish() { close('done'); commit(); },
    reset() { clear(); commit(); },
    restore(items) {
      clear();
      const walk = (list: readonly TraceItem[], parent?: string) => {
        for (const saved of list) {
          upsert({...saved, parent});
          const path = paths.get(saved.id);
          if (!path) continue;
          const step: Draft = {...item(path)};
          for (const key of ['startedAt', 'endedAt'] as const)
            if (Number.isFinite(saved[key])) step[key] = saved[key]; else delete step[key];
          write(path, step);
          if (Array.isArray(saved.children)) walk(saved.children, saved.id);
        }
      };
      walk(items);
      commit();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
