/** Mappers from common provider stream events to trace changes. Each factory keeps the
 * index bookkeeping of one conversation, so create one mapper per trace. */
import {ownValue} from './data-boundary.js';
import type {TraceEvent, TraceMapper, TraceSignal, TraceStatus} from './trace.js';

type Data = Record<string, any>;
type Out = (TraceEvent | TraceSignal)[];
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const record = (value: unknown): value is Data => !!value && typeof value === 'object';
/** Tool arguments arrive as JSON text; show them as data once complete. */
function json(value: unknown) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return value; }
}
const kindOf = (name: unknown) => typeof name === 'string' && /search/i.test(name) ? 'search' as const : 'tool' as const;
const message = (error: unknown) => {
  const value = typeof error === 'string' ? error : ownValue(error, 'message');
  return text(value) ? value : 'Stream error';
};
function sources(parent: string | undefined, list: unknown): TraceEvent[] {
  if (!Array.isArray(list)) return [];
  return list.filter(source => record(source) && text(source.url)).map(source => ({
    id: (parent ?? 'source') + ':' + source.url, parent, kind: 'source' as const,
    title: text(source.title) ? source.title : source.url, url: source.url, status: 'done' as const,
  }));
}

/** Anthropic Messages streaming events (`content_block_*`), plus `tool_result` blocks
 * of a following message when the server forwards them. */
export function anthropicTrace(): TraceMapper {
  let run = '', count = 0;
  const blocks = new Map<number, {id: string; type: string; input: string}>();
  function result(block: Data): Out {
    const id = block.tool_use_id;
    if (!text(id)) return [];
    const content = block.content;
    const failed = block.is_error === true || /error/.test(String(ownValue(content, 'type') ?? ''));
    const found = !failed && block.type === 'web_search_tool_result' ? sources(id, content) : [];
    return [{id, status: failed ? 'error' : 'done', output: found.length ? undefined : content,
      detail: failed ? String(ownValue(content, 'error_code') ?? 'Tool failed') : undefined}, ...found];
  }
  function start(index: number, block: Data): Out {
    const {type} = block;
    if (type === 'thinking') {
      const id = run + 'thinking-' + count++;
      blocks.set(index, {id, type, input: ''});
      return [{id, kind: 'reasoning', title: 'Thinking', status: 'running', detail: block.thinking || undefined}];
    }
    if (type === 'tool_use' || type === 'server_tool_use' || type === 'mcp_tool_use') {
      if (!text(block.id)) return [];
      blocks.set(index, {id: block.id, type, input: ''});
      const input = record(block.input) && Object.keys(block.input).length ? block.input : undefined;
      return [{id: block.id, kind: kindOf(block.name), title: String(block.name ?? 'tool'), status: 'running', input}];
    }
    return /tool_result$/.test(type) ? result(block) : [];
  }
  return frame => {
    if (!record(frame)) return;
    switch (frame.type) {
      case 'message_start':
        blocks.clear();
        run = text(frame.message?.id) ? frame.message.id + ':' : run;
        return;
      case 'content_block_start':
        return record(frame.content_block) ? start(frame.index, frame.content_block) : undefined;
      case 'content_block_delta': {
        const delta = frame.delta, block = blocks.get(frame.index);
        if (delta?.type === 'citations_delta') return sources(undefined, [delta.citation]);
        if (!block) return;
        if (delta?.type === 'thinking_delta') return {id: block.id, append: {detail: delta.thinking}};
        if (delta?.type === 'input_json_delta' && text(delta.partial_json)) {
          block.input += delta.partial_json;
          return {id: block.id, input: block.input};
        }
        return;
      }
      case 'content_block_stop': {
        const block = blocks.get(frame.index);
        if (!block) return;
        blocks.delete(frame.index);
        if (block.type === 'thinking') return {id: block.id, status: 'done'};
        // A tool stays running until its result arrives.
        return block.input ? {id: block.id, input: json(block.input)} : undefined;
      }
      case 'tool_result': return result(frame);
      case 'error': return {end: 'error', detail: message(frame.error)};
    }
    if (frame.role === 'user' && Array.isArray(frame.content))
      return frame.content.filter(record).filter((block: Data) => block.type === 'tool_result').flatMap(result);
  };
}

/** OpenAI Responses streaming events (`response.*`). Function calls are keyed by
 * `call_id`, so a forwarded `function_call_output` item completes them. */
export function openaiResponsesTrace(): TraceMapper {
  /** item id -> step id and the partial argument text */
  const items = new Map<string, {id: string; input: string}>();
  function added(item: Data): Out {
    const itemId = item.id ?? item.call_id;
    if (!text(itemId)) return [];
    const id = text(item.call_id) ? item.call_id : itemId;
    const {type} = item;
    if (type === 'reasoning') {
      items.set(itemId, {id, input: ''});
      return [{id, kind: 'reasoning', title: 'Thinking', status: 'running'}];
    }
    if (type === 'mcp_approval_request')
      return [{id, kind: 'tool', title: String(item.name ?? 'tool'), status: 'approval', approvalId: itemId, input: json(item.arguments)}];
    if (!/_call$/.test(type)) return [];
    items.set(itemId, {id, input: ''});
    const name = String(item.name ?? type.replace(/_call$/, ''));
    return [{id, kind: kindOf(name), title: name, status: 'running'}];
  }
  function done(item: Data): Out {
    if (item.type === 'function_call_output' || item.type === 'custom_tool_call_output')
      return text(item.call_id) ? [{id: item.call_id, status: 'done', output: json(item.output)}] : [];
    const itemId = item.id ?? item.call_id;
    const entry = items.get(itemId);
    if (!entry) {
      // A server may send only the final item. An approval request has nothing to finish.
      const out = added(item);
      return items.has(itemId) ? done(item) : out;
    }
    const {id} = entry;
    if (item.type === 'reasoning') {
      const summary = Array.isArray(item.summary) ? item.summary.map((part: Data) => part?.text ?? '').join('\n\n') : '';
      return [{id, status: 'done', detail: summary || undefined}];
    }
    // The application executes these: they stay running until it returns the output.
    if (item.type === 'function_call' || item.type === 'custom_tool_call')
      return [{id, input: json(item.arguments ?? item.input)}];
    const failed = item.status === 'failed' || !!item.error;
    const input = item.action ?? (item.arguments !== undefined ? json(item.arguments) : item.queries ?? item.code);
    return [{id, status: failed ? 'error' : 'done', input, output: item.output ?? item.results ?? item.outputs ?? undefined,
      detail: failed && item.error ? message(item.error) : undefined}, ...sources(id, item.action?.sources)];
  }
  return frame => {
    if (!record(frame)) return;
    const type = String(frame.type ?? '');
    const entry = items.get(frame.item_id);
    switch (type) {
      case 'response.output_item.added': return record(frame.item) ? added(frame.item) : undefined;
      case 'response.output_item.done': return record(frame.item) ? done(frame.item) : undefined;
      case 'function_call_output': case 'custom_tool_call_output': return done(frame);
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta':
        return entry && {id: entry.id, append: {detail: frame.delta}};
      case 'response.function_call_arguments.delta':
      case 'response.mcp_call_arguments.delta':
      case 'response.custom_tool_call_input.delta':
      case 'response.code_interpreter_call_code.delta':
        if (!entry || !text(frame.delta)) return;
        entry.input += frame.delta;
        return {id: entry.id, input: entry.input};
      case 'response.output_text.annotation.added':
        return frame.annotation?.type === 'url_citation' ? sources(undefined, [frame.annotation]) : undefined;
      case 'response.completed': return {end: 'done'};
      case 'response.failed': return {end: 'error', detail: message(frame.response?.error)};
      case 'error': return {end: 'error', detail: message(frame.error ?? frame)};
    }
  };
}

/** Vercel AI SDK UI message stream (`data:` parts of `toUIMessageStreamResponse`). */
export function aiSdkTrace(): TraceMapper {
  let run = '', step = 0;
  /** Reasoning part ids repeat between steps of one message. */
  const reasoning = (id: unknown) => run + step + ':' + id;
  const tool = (frame: Data, status: TraceStatus, more: Partial<TraceEvent> = {}): TraceEvent | undefined =>
    text(frame.toolCallId) ? {id: frame.toolCallId, status, ...more,
      ...(text(frame.toolName) ? {title: frame.toolName, kind: kindOf(frame.toolName)} : {})} : undefined;
  const inputs = new Map<string, string>();
  return frame => {
    if (!record(frame)) return;
    switch (frame.type) {
      case 'start': run = text(frame.messageId) ? frame.messageId + ':' : run; return;
      case 'start-step': step++; return;
      case 'reasoning-start': return {id: reasoning(frame.id), kind: 'reasoning', title: 'Thinking', status: 'running'};
      case 'reasoning-delta': return {id: reasoning(frame.id), kind: 'reasoning', append: {detail: frame.delta}};
      case 'reasoning-end': return {id: reasoning(frame.id), status: 'done'};
      case 'tool-input-start': return tool(frame, 'running');
      case 'tool-input-delta': {
        if (!text(frame.toolCallId) || !text(frame.inputTextDelta)) return;
        const input = (inputs.get(frame.toolCallId) ?? '') + frame.inputTextDelta;
        inputs.set(frame.toolCallId, input);
        return {id: frame.toolCallId, input};
      }
      case 'tool-input-available': inputs.delete(frame.toolCallId); return tool(frame, 'running', {input: frame.input});
      case 'tool-input-error': return tool(frame, 'error', {input: frame.input, detail: message(frame.errorText)});
      case 'tool-approval-request': return tool(frame, 'approval', {approvalId: frame.approvalId});
      case 'tool-output-available': return tool(frame, frame.preliminary ? 'running' : 'done', {output: frame.output});
      case 'tool-output-error': return tool(frame, 'error', {detail: message(frame.errorText)});
      case 'tool-output-denied': return tool(frame, 'error', {detail: 'Denied'});
      case 'source-url':
      case 'source-document':
        return {id: run + String(frame.sourceId), kind: 'source', status: 'done',
          title: String(frame.title ?? frame.url ?? frame.filename ?? frame.sourceId), url: frame.url};
      case 'finish': return {end: 'done'};
      case 'abort': return {end: 'error', detail: 'Aborted'};
      case 'error': return {end: 'error', detail: message(frame.errorText)};
    }
  };
}
