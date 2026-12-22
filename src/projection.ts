import type {WireField,Change} from './templates.js';
import {isSafeKey} from './frames.js';
import {compilePath,DEFAULT_MESSAGE_PATH} from './data-path.js';
import {fieldPolicy} from './field-policy.js';
import {defaultMaxMessages} from './options.js';
import type {StreamRequest} from './types.js';

type Data = Record<string,unknown>;
type Entry = {id:string;role:string;current:Data;delta?:Data;snapshot?:Data};
type Route = {slot:WireField;paths:ReturnType<typeof compilePath>};
type Emit = (slot:WireField,id:string,role:string,value:unknown,isDelta:boolean)=>void;
const object=(x:unknown):x is Data=>x!==null&&typeof x==='object';
function at(input:unknown,keys:readonly string[]){
  let value=input;
  for(const key of keys){
    if(!object(value)||!Object.hasOwn(value,key))return;
    value=value[key];
  }
  return value;
}

function read(entry:Entry,{slot,paths}:Route){
  const source=slot.contentMode?entry[slot.contentMode]:entry.current;
  for(const keys of paths){
    const value=at(source,keys);
    if(slot.path===DEFAULT_MESSAGE_PATH&&typeof value!=='string'&&!Array.isArray(value))continue;
    if(value!=null&&(value!==''||paths.length===1))return {keys,value};
  }
}

/** Same immutable reducer as ChatEngine. Template turns also keep explicit
 * delta/snapshot views for late slots, not a replay log of provider frames.
 * A fixed stream needs only the configured views. No full row crosses realms. */
export function projections(initial:WireField[],emit:Emit,drop:(key:number)=>void,
  options:Pick<StreamRequest,'contentMode'|'fieldModes'|'splitOnRoleChange'|'maxMessages'>={},dynamic=true){
  const policy=fieldPolicy(options.contentMode,options.fieldModes);
  const delta=dynamic||initial.some(s=>s.contentMode==='delta')?fieldPolicy('delta',undefined,true):undefined;
  const snapshot=dynamic||initial.some(s=>s.contentMode==='snapshot')?fieldPolicy('snapshot',undefined,true):undefined;
  // Unbound data is needed only for a later template registration. Fixed
  // projections never retain unrelated top-level fields between frames.
  const selected=new Set(initial.flatMap(slot=>compilePath(slot.path).map(keys=>keys[0])));
  const rows=new Map<string,Entry>();
  const fields=new Map<number,Route>();
  const outputs=new Map<number,Map<Entry,{keys:readonly string[];value:unknown}>>();
  function project(row:Entry,route:Route,touched?:Data){
    const {slot}=route;
    if((slot.messageId!==undefined&&slot.messageId!==row.id)||(slot.role!==undefined&&slot.role!==row.role))return;
    if(touched&&!route.paths.some(keys=>Object.hasOwn(touched,keys[0])))return;
    const result=read(row,route);
    const previous=outputs.get(slot.key)!;
    const last=previous.get(row);
    if(!result){
      // A touched parent, shortened array or explicit null removed the selection.
      if(previous.delete(row))emit(slot,row.id,row.role,null,false);
      return;
    }
    if(last&&last.value===result.value)return;
    previous.set(row,result);
    if(touched&&last?.keys===result.keys&&!slot.custom&&!slot.conditional&&
      (slot.contentMode==='delta'||(!slot.contentMode&&policy.appendable(result.keys)))&&
      typeof result.value==='string'&&typeof last.value==='string'){
      const fragment=at(touched,result.keys);
      if(typeof fragment==='string'&&last.value.length+fragment.length===result.value.length){
        emit(slot,row.id,row.role,fragment,true);return;
      }
    }
    emit(slot,row.id,row.role,result.value,false);
  }
  function change(action:Change){
    if('remove' in action){fields.delete(action.remove);outputs.delete(action.remove);drop(action.remove);return;}
    const slot=action.add,route={slot,paths:compilePath(slot.path)};
    fields.set(slot.key,route);outputs.set(slot.key,new Map());
    for(const row of rows.values())project(row,route);
  }
  for(const add of initial)change({add});
  return {change,accept(id:string,role:string,data:Data){
    const touched=Object.keys(data);
    if(!dynamic&&!touched.some(key=>selected.has(key)))return;
    const key=dynamic||options.splitOnRoleChange?JSON.stringify([id,role]):id;
    let row=rows.get(key);
    if(!row){
      if(rows.size>=(options.maxMessages??defaultMaxMessages))throw Error('Too many template messages');
      row={id,role,current:Object.create(null),delta:delta&&Object.create(null),snapshot:snapshot&&Object.create(null)};
      rows.set(key,row);
    }
    row.role=role;
    for(const field of touched){
      if(!dynamic&&!selected.has(field))continue;
      policy.applyField(row.current,field,data[field]);
      if(delta)delta.applyField(row.delta!,field,data[field]);
      if(snapshot)snapshot.applyField(row.snapshot!,field,data[field]);
    }
    for(const route of fields.values())project(row,route,data);
  }};
}

/** Only called immediately after JSON.parse. Iterative walk, no recursion depth
 * restriction; reject malformed/non-finite metadata and excessive width. */
export function cleanTemplateFrame(decoded:unknown){
  const stack:unknown[]=[decoded];
  while(stack.length){
    const value=stack.pop();
    if(!object(value))continue;
    if(Array.isArray(value)&&value.length>16384)throw Error('Frame array too large');
    for(const key of Object.keys(value)){
      if(!isSafeKey(key)){delete value[key];continue;}
      const item=value[key];
      if(object(item))stack.push(item);
      else if(typeof item==='number'&&(!Number.isFinite(item)||
        (key==='index'&&(!Number.isInteger(item)||item<0||item>=16384))))delete value[key];
    }
  }
  return decoded;
}
