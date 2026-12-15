/** Bound and project host/provider values to ordinary, own JSON-like data. */
const unsafeKeys = new Set(["__proto__", "prototype", "constructor"]);
const maxEntries = 16_384;
const maxDepth = 48;
const maxChars = 2_000_000;
type Scalar = string | number | boolean | null;
export type Plain = Scalar | Plain[] | DataRecord;
export interface DataRecord { [key: string]: Plain; }
export function ownValue(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || unsafeKeys.has(key)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
const invalid = Symbol("invalid data");
function project(value: unknown, budget: {entries: number; chars: number}, depth = 0): Plain | typeof invalid {
  if (depth > maxDepth || --budget.entries < 0) throw new RangeError("Chat frame exceeds the data limits");
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
  if (typeof value === "string") {
    if ((budget.chars -= value.length) < 0) throw new RangeError("Chat frame exceeds the data limits");
    return value;
  }
  if (typeof value !== "object" || value === null) return invalid;
  if (Array.isArray(value)) {
    if (value.length > maxEntries) throw new RangeError("Chat frame exceeds the data limits");
    const out: Plain[] = [];
    for (let i=0; i<value.length; i++) {
      const part = project(ownValue(value, String(i)), budget, depth + 1);
      out.push(part === invalid ? null : part);
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  // Cross-realm JSON records have their own Object.prototype: its parent is null.
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return invalid;
  const out: DataRecord = Object.create(null);
  for (const key of Object.keys(value)) {
    if (unsafeKeys.has(key)) continue;
    if ((budget.chars -= key.length) < 0) throw new RangeError("Chat frame exceeds the data limits");
    const input = ownValue(value,key);
    if (key === "index" && typeof input === "number" && (!Number.isInteger(input) || input < 0 || input >= maxEntries)) continue;
    const part = project(input, budget, depth + 1);
    if (part !== invalid) out[key] = part;
  }
  return out;
}
export function plainData(value: unknown): Plain | undefined {
  // Host code is trusted. Proxy traps are not a serialization interface.
  const result = project(value, {entries:maxEntries, chars:maxChars});
  return result === invalid ? undefined : result;
}
export function messageRecord(value: unknown): DataRecord | undefined {
  const data = plainData(value);
  return data !== null && typeof data === "object" && !Array.isArray(data) ? data : undefined;
}
export function ownArrayEntries(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  if (value.length > maxEntries) throw new RangeError("Chat batch exceeds the data limits");
  return Array.from({length: value.length}, (_, index) => ownValue(value, String(index)));
}
/** Identity fields are scalar keys, never serialized records, accessors or inherited values. */
export function metadataKey(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return typeof value === "string" && value.length > 0 && value.length <= 512 ? value : undefined;
}
