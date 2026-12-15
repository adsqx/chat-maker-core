import { metadataKey, ownValue } from './data-boundary.js';
import { pickPathFast } from './path-utils.js';

import { fieldPolicy } from './field-policy.js';
import type { ContentMode } from './render-field.js';
import { plainData } from './data-boundary.js';

/** Compatibility helper; the engine compiles this policy once per instance. */
export function mergeStreamed(target:unknown,source:unknown,mode?:ContentMode):unknown {
  return fieldPolicy(mode).merge(plainData(target),plainData(source));
}

export function getIncomingId(value: unknown, idPath?: string | null): string|undefined {
  if (!value) return undefined;
  return (
    metadataKey(pickPathFast(value, idPath)) ??
    metadataKey(ownValue(value, 'message_id')) ??
    metadataKey(ownValue(value, 'id')) ??
    metadataKey(ownValue(value, 'response_id')) ??
    metadataKey(ownValue(value, 'event_id'))
  );
}

export function getIncomingRole(value: unknown, rolePath?: string | null): string|undefined {
  if (!value) return undefined;
  return (
    metadataKey(pickPathFast(value, rolePath)) ??
    metadataKey(ownValue(value, 'role')) ??
    metadataKey(ownValue(value, 'type')) ??
    metadataKey(pickPathFast(value, 'choices[0].delta.role')) ??
    metadataKey(pickPathFast(value, 'choices[0].message.role')) ??
    metadataKey(pickPathFast(value, 'delta.role'))
  );
}

export function hasMeaningfulContent(value: unknown, contentPath?: string | null): boolean {
  if (!value) return false;

  const paths = contentPath
    ? contentPath.split('||').map(p => p.trim()).filter(Boolean)
    : [
        'content',
        'text',
        'delta.content',
        'delta.text',
        'choices[0].delta.content',
        'choices[0].delta.text',
        'choices[0].message.content',
        'choices[0].message.text',
        'response.output_text.delta',
      ];

  for (const p of paths) {
    const v = pickPathFast(value, p);
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.some(x => x !== null && x !== undefined && x !== '')) return true;
    } else if (typeof v === 'object' ? Object.keys(v).length > 0 : v !== '') {
      return true;
    }
  }

  return false;
}

// Optional OO-style wrapper for consumers who prefer a single helper surface.
export class StreamMessageHelpers {
  merge = mergeStreamed;
  getId = getIncomingId;
  getRole = getIncomingRole;
  hasContent = hasMeaningfulContent;
}
