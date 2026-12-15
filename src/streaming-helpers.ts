import { metadataKey, ownValue } from './data-boundary.js';
import { pickPathFast } from './path-utils.js';

const isPlainObject = (v: any) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isPrimitive = (v: any) =>
  v === null || v === undefined || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/**
 * Deep merge optimized for streaming:
 * - strings concatenate
 * - arrays of primitives concatenate
 * - arrays of objects merge by `index` when present, otherwise by position
 * - objects merge recursively
 */
export function mergeStreamed(target: any, source: any): any {
  if (target === undefined || target === null) return source;
  if (source === undefined || source === null) return target;

  if (typeof target === 'string' && typeof source === 'string') {
    // Identical repeats (role/id/agent and other metadata resent on every delta)
    // must NOT accumulate — only genuinely new content deltas concatenate.
    // This is what makes custom field names (idField/roleField/contentField) safe.
    return target === source ? source : target + source;
  }

  if (Array.isArray(target) && Array.isArray(source)) {
    const allPrimitive = target.every(isPrimitive) && source.every(isPrimitive);
    if (allPrimitive) {
      return [...target, ...source];
    }

    const allObjects = target.every(isPlainObject) && source.every(isPlainObject);
    if (!allObjects) {
      return [...target, ...source];
    }

    const out: any[] = [...target];
    const sourceHasIndex = source.some((s: any) => isPlainObject(s) && typeof s.index === 'number');

    if (sourceHasIndex) {
      for (const s of source) {
        const idx = typeof s.index === 'number' ? s.index : null;
        if (idx != null) {
          const existing = out[idx];
          out[idx] = mergeStreamed(existing, s);
        } else {
          out.push(s);
        }
      }
      return out;
    }

    // Fallback: merge by position
    for (let i = 0; i < source.length; i++) {
      if (i < out.length) {
        out[i] = mergeStreamed(out[i], source[i]);
      } else {
        out.push(source[i]);
      }
    }
    return out;
  }

  if (isPlainObject(target) && isPlainObject(source)) {
    const out: any = Object.assign(Object.create(null), target);
    for (const key of Object.keys(source)) {
      out[key] = mergeStreamed(ownValue(target, key), ownValue(source, key));
    }
    return out;
  }

  return source;
}

export function getIncomingId(value: any, idPath?: string | null): any {
  if (!value) return undefined;
  return (
    metadataKey(pickPathFast(value, idPath)) ??
    metadataKey(ownValue(value, 'message_id')) ??
    metadataKey(ownValue(value, 'id')) ??
    metadataKey(ownValue(value, 'response_id')) ??
    metadataKey(ownValue(value, 'event_id'))
  );
}

export function getIncomingRole(value: any, rolePath?: string | null): any {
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

export function hasMeaningfulContent(value: any, contentPath?: string | null): boolean {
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
