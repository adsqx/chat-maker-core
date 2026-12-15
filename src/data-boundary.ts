/** Bound and project host/provider values to ordinary, own JSON-like data. */
const unsafeKeys = new Set(["__proto__", "prototype", "constructor"]);
const maxEntries = 16_384;
const maxChars = 2_000_000;
type Scalar = string | number | boolean | null;
export type Plain = Scalar | Plain[] | DataRecord;
export interface DataRecord { [key: string]: Plain; }
export function ownValue(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object" || unsafeKeys.has(key)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
/** Bound work by payload size and entry count, not the nesting level. */
export function plainData(value:unknown):Plain|undefined {
  const todo:{source:object;out:DataRecord|Plain[]}[]=[];
  let chars=maxChars,entries=maxEntries;
  function take(input:unknown):Plain|undefined{
    if(--entries<0)throw new RangeError("Chat frame exceeds the data limits");
    if(input===null||typeof input==='boolean'||typeof input==='number'&&Number.isFinite(input))return input;
    if(typeof input==='string'){
      if((chars-=input.length)<0)throw new RangeError("Chat frame exceeds the data limits");
      return input;
    }
    if(!input||typeof input!=='object')return;
    if(Array.isArray(input)){
      if(input.length>maxEntries)throw new RangeError('Chat frame exceeds the data limits');
      const out:Plain[]=[];todo.push({source:input,out});return out;
    }
    const proto=Object.getPrototypeOf(input);
    if(proto!==null&&Object.getPrototypeOf(proto)!==null)return;
    const out:DataRecord=Object.create(null);todo.push({source:input,out});return out;
  }
  const result=take(value);
  while(todo.length){
    const {source,out}=todo.pop()!;
    if(Array.isArray(out)){
      for(let i=0;i<(source as unknown[]).length;i++)out.push(take(ownValue(source,String(i)))??null);
      continue;
    }
    for(const key of Object.keys(source)){
      if(unsafeKeys.has(key))continue;
      if((chars-=key.length)<0)throw new RangeError('Chat frame exceeds the data limits');
      const input=ownValue(source,key);
      if(key==='index'&&typeof input==='number'&&(!Number.isInteger(input)||input<0||input>=maxEntries))continue;
      const item=take(input);
      if(item!==undefined)out[key]=item;
    }
  }
  return result;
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
