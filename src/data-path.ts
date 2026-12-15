import {isSafeKey} from "./frames.js";
const defaults=['content','text','delta.content','delta.text','choices[0].delta.content','choices[0].delta.text',
  'choices[0].message.content','choices[0].message.text','response.output_text.delta','message.content','delta'];
export const DEFAULT_MESSAGE_PATH=defaults.join(' || ');
const memo=new Map<string,readonly (readonly string[])[]>();
/** A selector, not a template language. Braces only delimit a data path. */
export function compilePath(path?:string|null):readonly (readonly string[])[]{
  if(typeof path!=="string"||!path||path.length>65_536)return [];
  const cached=memo.get(path);
  if(cached)return cached;
  const source=path.trim();
  const bare=source.startsWith("{{")&&source.endsWith("}}")?source.slice(2,-2).trim():source;
  const result:string[][]=[];
  for(const raw of bare.split("||")){
    const keys=raw.trim().replace(/\[(\d+)\]/g,'.$1').split('.');
    if(keys.some(key=>!key||!isSafeKey(key)||/[\[\]{}()|\s]/.test(key)))return [];
    result.push(keys);
    if(keys[0]==='message'&&keys.length>1)result.push(keys.slice(1));
  }
  if(path.length<=2048){
    if(memo.size>=512)memo.clear();
    for(const keys of result)Object.freeze(keys);
    memo.set(path,Object.freeze(result));
  }
  return result;
}
function ownWalk(object:unknown,keys:readonly string[]){
  if(!keys.length)return;
  let value=object;
  for(const key of keys){
    if(value===null||typeof value!=="object")return;
    const desc=Object.getOwnPropertyDescriptor(value,key);
    if(!desc||!("value" in desc))return;
    value=desc.value;
  }
  return value;
}
export function lookupData(obj:unknown,path?:string|null):{value:unknown;keys:readonly string[]}|undefined{
  const paths=compilePath(path);
  for(const keys of paths){
    const value=ownWalk(obj,keys);
    // A provider's delta object can contain tool arguments or private metadata.
    // Implicit body rendering only projects text, never serializes a record.
    if(path===DEFAULT_MESSAGE_PATH&&typeof value!=='string'&&!Array.isArray(value))continue;
    if(value!==undefined&&(paths.length===1||(value!==null&&value!=="")))return {value,keys};
  }
}
export const pickData=(obj:unknown,path?:string|null)=>lookupData(obj,path)?.value;
export function getId(obj:unknown,path?:string|null){
  for(const candidate of [path,"message_id","id","response_id","event_id"]){
    const v=pickData(obj,candidate);if(typeof v==="string"&&v.length&&v.length<=256||typeof v==="number"&&Number.isSafeInteger(v))return v;
  }
}
export function getRole(obj:unknown,path?:string|null){
  for(const candidate of [path,"role","type","choices[0].delta.role","choices[0].message.role","delta.role"]){
    const v=pickData(obj,candidate);if(typeof v==="string"&&v.length&&v.length<=128)return v;
  }
}
export function hasContent(obj:unknown,path?:string|null){
  const paths=path?[path]:defaults;
  return paths.some(p=>{
    const v=pickData(obj,p);
    return Array.isArray(v)?v.some(x=>x!==null&&x!==undefined&&x!==""):v!==null&&v!==undefined&&v!=="";
  });
}
/** Identical repeated deltas are normal text, not duplicate identifiers. */
export function preserveRepeatedText(out:any,previous:unknown,incoming:unknown,contentPath?:string|null){
  const paths=contentPath?contentPath.split("||").map(s=>s.trim()):defaults;
  for(const path of paths){
    const part=lookupData(incoming,path);
    if(typeof part?.value!=="string"||!part.value||part.value!==ownWalk(previous,part.keys))continue;
    const container=part.keys.length===1?out:ownWalk(out,part.keys.slice(0,-1));
    if(container&&typeof container==="object")(container as Record<string,unknown>)[part.keys.at(-1)!]=part.value+part.value;
  }
  return out;
}
