/** Provider payload shapes as data: session mappers, and request paths for the
 * streaming bindings. Pick one; nothing else imports this module. */
import {ownValue} from './data-boundary.js';
import {pickData} from './data-path.js';
import type {SessionDelta} from './session.js';

type Frame = Record<string, unknown>;
const string = (value: unknown) => typeof value === 'string' ? value : undefined;
const failure = (value: unknown) => string(value) ?? string(ownValue(value, 'message')) ?? 'Stream error';

/** OpenAI Chat Completions and compatible servers. */
export function openaiChat(frame: Frame): SessionDelta {
  if (frame.error) return {error: failure(frame.error)};
  return {
    content: string(pickData(frame, 'choices[0].delta.content')),
    reasoning: string(pickData(frame, 'choices[0].delta.reasoning_content')),
  };
}

/** OpenAI Responses streaming events. The stream ends with the HTTP response, so a
 * server may forward several responses of one tool loop. */
export function openaiResponses(frame: Frame): SessionDelta | undefined {
  switch (frame.type) {
    case 'response.output_text.delta': return {content: string(frame.delta)};
    case 'response.content_part.added': return {paragraph: true};
    case 'response.reasoning_summary_text.delta':
    case 'response.reasoning_text.delta': return {reasoning: string(frame.delta)};
    case 'response.failed': return {error: failure(pickData(frame, 'response.error'))};
    case 'error': return {error: failure(frame.error ?? frame)};
  }
}

/** Anthropic Messages streaming events. */
export function anthropic(frame: Frame): SessionDelta | undefined {
  switch (frame.type) {
    case 'content_block_start': return pickData(frame, 'content_block.type') === 'text' ? {paragraph: true} : undefined;
    case 'content_block_delta':
      return {content: string(pickData(frame, 'delta.text')), reasoning: string(pickData(frame, 'delta.thinking'))};
    case 'error': return {error: failure(frame.error)};
  }
}

/** Vercel AI SDK UI message stream. */
export function aiSdk(frame: Frame): SessionDelta | undefined {
  switch (frame.type) {
    case 'text-start': return {paragraph: true};
    case 'text-delta': return {content: string(frame.delta)};
    case 'reasoning-delta': return {reasoning: string(frame.delta)};
    case 'finish': return {done: true};
    case 'error': return {error: failure(frame.errorText)};
  }
}

/** Spread into a stream request for single-field rendering: `{...openaiPaths, url}`. */
export const openaiPaths = {contentField: 'choices[0].delta.content', idField: 'id'} as const;
export const anthropicPaths = {contentField: 'delta.text', idField: 'message.id', roleField: 'message.role'} as const;
