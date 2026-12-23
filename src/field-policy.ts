import {compilePath} from './data-path.js';
import {ownValue} from './data-boundary.js';
import type {ContentMode} from './render-field.js';

/** Exact own-data paths; numeric indexes may use either dot or bracket notation. */
export type FieldModes = Readonly<Record<string,ContentMode>>;
type Rule = {mode?:ContentMode; children?:Map<string,Rule>};
type Dict = Record<string,unknown>;
const metadata = new Set(['id','role','type','index','message_id','agent','response_id','event_id','turnId','toolCallId','status']);
const record = (v:unknown):v is Dict => !!v && typeof v === 'object' && !Array.isArray(v);

/** A compiled, immutable-by-ownership host policy. No provider-supplied expressions. */
export function fieldPolicy(fallback:ContentMode='delta', fields?:FieldModes, force=false,
  identity?:{idField?:string|null;roleField?:string}) {
  if(fallback!=='delta' && fallback!=='snapshot')throw TypeError('Invalid content mode');
  const root:Rule={};
  function ruleFor(keys:readonly string[]){
    let node=root;
    for(const key of keys){
      const children:Map<string,Rule>=node.children??=new Map();
      if(!children.has(key))children.set(key,{});
      node=children.get(key)!;
    }
    return node;
  }
  if(fields!==undefined){
    if(!record(fields)||Object.keys(fields).length>256)throw TypeError('Expected up to 256 field modes');
    for(const path of Object.keys(fields)){
      const mode=ownValue(fields,path);
      const keys=compilePath(path)[0];
      if(!keys||path.includes('||')||(mode!=='delta'&&mode!=='snapshot'))
        throw TypeError('Expected a field path and delta or snapshot');
      const node=ruleFor(keys);
      if(node.mode&&node.mode!==mode)throw TypeError('Conflicting field modes');
      node.mode=mode;
    }
  }

  // A repeated provider header identifies the same row. Concatenating a custom
  // scalar ID would move that row after a JSON history round trip.
  if(identity)for(const path of [identity.idField,identity.roleField]){
    for(const keys of compilePath(path)){
      const node=ruleFor(keys);
      node.mode??='snapshot';
    }
  }

  function modeFor(key:string,rule?:Rule):ContentMode {
    if(force)return metadata.has(key)&&key!=='status'?'snapshot':fallback;
    return rule?.mode ?? (metadata.has(key)||key==='results' ? 'snapshot' : fallback);
  }

  function applyScalar(previous:unknown,value:unknown,mode:ContentMode){
    if(value===undefined)return previous;
    return mode==='delta'&&typeof value==='string'&&typeof previous==='string'?previous+value:value;
  }

  /** Copy only touched ancestors. No recursion on provider-controlled depth.
   * Input records already passed plainData or cleanTemplateFrame. Missing keys
   * are unchanged. Explicit null replaces the whole branch, including arrays. */
  function merge(before:unknown,input:unknown):unknown {
    type Job={live?:boolean;previous?:unknown;value:unknown;parent:Dict;key:string;rule?:Rule};
    const box:Dict=Object.create(null);
    const stack:Job[]=[{previous:before,value:input,parent:box,key:'',rule:root}];
    while(stack.length){
      const job=stack.pop()!;
      const {value,parent,key,rule}=job;
      const previous=job.live?ownValue(parent,key):job.previous;
      const mode=modeFor(key,rule);
      if(value===null||typeof value!=='object'){
        parent[key]=applyScalar(previous,value,mode);
        continue;
      }
      if(record(value)&&record(previous)){
        if(rule?.mode==='snapshot'){parent[key]=value;continue;}
        const out:Dict=Object.assign(Object.create(null),previous);
        parent[key]=out;
        for(const name of Object.keys(value)){
          const incoming=value[name],child=rule?.children?.get(name);
          const prior=Object.hasOwn(previous,name)?previous[name]:undefined;
          if(incoming===null||typeof incoming!=='object'){
            out[name]=applyScalar(prior,incoming,modeFor(name,child));
          }else stack.push({previous:prior,value:incoming,parent:out,key:name,rule:child});
        }
        continue;
      }
      if(Array.isArray(value)&&Array.isArray(previous)&&mode==='delta'){
        // Token arrays append; object deltas preserve the legacy index/position contract.
        if(!value.every(record)||!previous.every(record)){
          if(previous.length+value.length>16384)throw RangeError('Too many streamed array entries');
          parent[key]=previous.concat(value);
          continue;
        }
        const out:unknown[]=previous.slice();
        parent[key]=out;
        const indexed=value.some(item=>typeof item.index==='number');
        const start=stack.length;
        for(let i=0;i<value.length;i++){
          const item=value[i];
          const index=indexed?item.index:i;
          if(indexed&&index===undefined){
            if(out.length>=16384)throw RangeError('Too many streamed array entries');
            out.push(item);continue;
          }
          if(typeof index!=='number'||!Number.isInteger(index)||index<0||index>=16384)
            throw RangeError('Bad stream array index');
          const name=String(index);
          if(index>=out.length)out.length=index+1;
          stack.push({live:true,value:item,parent:out as unknown as Dict,key:name,rule:rule?.children?.get(name)});
        }
        // LIFO jobs must visit repeated indices in provider order.
        for(let lo=start,hi=stack.length-1;lo<hi;lo++,hi--)[stack[lo],stack[hi]]=[stack[hi],stack[lo]];
        continue;
      }
      parent[key]=value;
    }
    return box[''];
  }

  function appendable(keys:readonly string[]) {
    let node:Rule|undefined=root;
    for(const key of keys)node=node?.children?.get(key);
    return modeFor(keys[keys.length-1],node)==='delta';
  }

  /** The projection owns these top-level records: they never escape to the
   * application, unlike ChatEngine snapshots. Keep the token hot path in-place. */
  function applyField(target:Dict,key:string,value:unknown){
    const rule=root.children?.get(key);
    const previous=Object.hasOwn(target,key)?target[key]:undefined;
    if(value===null||typeof value!=='object'){
      target[key]=applyScalar(previous,value,modeFor(key,rule));
    }else{
      target[key]=(merge({[key]:previous},{[key]:value}) as Dict)[key];
    }
  }

  return {merge,appendable,applyField};
}
