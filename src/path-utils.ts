import { ownValue } from './data-boundary.js';
// Pure path utilities for both main thread and workers.

/**
 * Utility function to extract a value from an object using a dot-notation path.
 * Supports:
 * - Simple paths: "content", "role"
 * - Nested paths: "message.content", "delta.text"
 * - Array indices: "choices[0].delta.content", "tool_calls[0].function.name"
 * - Fallback paths with ||: "content || text || delta.content"
 */
export function pickPath(obj: any, path?: string | null): any {
  if (!path || obj == null) return undefined;

  if (path.includes('||')) {
    const paths = path.split('||').map(p => p.trim());
    for (const p of paths) {
      const val = pickPath(obj, p);
      if (val !== undefined && val !== null && val !== '') return val;
    }
    return undefined;
  }

  const trimmed = path.startsWith('message.') ? path.slice(8) : path;
  const normalized = trimmed.replace(/\[(\d+)\]/g, '.$1');
  const parts = normalized.split('.');

  return parts.reduce((acc, key) => {
    if (acc == null) return undefined;
    return ownValue(acc, key);
  }, obj);
}

const pathCache = new Map<string, string[]>();

function getParsedPath(path: string): string[] {
  let parsed = pathCache.get(path);
  if (!parsed) {
    const trimmed = path.startsWith('message.') ? path.slice(8) : path;
    const normalized = trimmed.replace(/\[(\d+)\]/g, '.$1');
    parsed = normalized.split('.');
    if (pathCache.size < 512) pathCache.set(path, parsed);
  }
  return parsed;
}

/** Optimized pickPath using cached parsed paths */
export function pickPathFast(obj: any, path?: string | null): any {
  if (!path || obj == null) return undefined;

  if (path.includes('||')) {
    const paths = path.split('||').map(p => p.trim());
    for (const p of paths) {
      const val = pickPathFast(obj, p);
      if (val !== undefined && val !== null && val !== '') return val;
    }
    return undefined;
  }

  const parts = getParsedPath(path);
  let result = obj;
  for (let i = 0; i < parts.length; i++) {
    if (result == null) return undefined;
    result = ownValue(result, parts[i]);
  }
  return result;
}
