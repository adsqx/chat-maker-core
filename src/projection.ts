import type {WireField,Change} from './templates.js';
import {isSafeKey} from './frames.js';

/** Index by actual path components, not string evaluation. Unbound fields are
 * retained only within the bounded input turn, never sent to the UI. */
type Entry={id:string;role:string;value:Record<string,unknown>;texts:Map<string,string>};
type Route={slot:WireField;paths:string[][]};
const object=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object';
function paths(path:string){
  return path.split('||').flatMap(raw=>{
    const keys=raw.trim().replace(/\[(\d+)\]/g,'.$1').split('.');
    if(keys.some(key=>!key||!isSafeKey(key)||/[\[\]\s]/.test(key)))return [];
    return keys.length>1&&keys[0]==='message'?[keys,keys.slice(1)]:[keys];
  });
}
function store(entry:Entry,input:Record<string,unknown>){
  const stack=[{value:input,target:entry.value,path:''}];
  while(stack.length){
    const {value,target,path}=stack.pop()!;
    for(const key of Object.keys(value)){
      const v=value[key],k=path+'/'+key.replaceAll('~','~0').replaceAll('/','~1');
      if(object(v)){
        let next=target[key];
        if(!Object.hasOwn(target,key)||!object(next)||Array.isArray(v)!==Array.isArray(next)){
          next=Array.isArray(v)?[]:Object.create(null);target[key]=next;
        }
        stack.push({value:v,target:next as Record<string,unknown>,path:k});
      }else{
        if(typeof v==='string'){
          if(typeof target[key]==='string'&&Object.hasOwn(target,key))entry.texts.set(k,(entry.texts.get(k)??target[key] as string)+v);
          else entry.texts.delete(k);
        }else entry.texts.delete(k);
        target[key]=v;
      }
    }
  }
}
function read(entry:Entry,route:Route){
  for(const keys of route.paths){
    let current:unknown=entry.value,k='';
    for(const key of keys){
      if(!object(current)||!Object.hasOwn(current,key)){current=undefined;break;}
      k+='/'+key.replaceAll('~','~0').replaceAll('/','~1');
      current=current[key];
    }
    if(typeof current==='string'&&route.slot.contentMode!=='snapshot')current=entry.texts.get(k)??current;
    if(current!=null&&(current!==''||route.paths.length===1))return {key:k,value:current,keys};
  }
}
export function projections(initial:WireField[],emit:(slot:WireField,id:string,role:string,value:unknown,isDelta:boolean)=>void,drop:(key:number)=>void){
  const rows=new Map<string,Entry>();
  const fields=new Map<number,Route>();
  const outputs=new Map<number,Map<Entry,{key:string;value:unknown}>>();
  function project(row:Entry,route:Route,touched?:Record<string,unknown>){
    const {slot}=route;
    if((slot.messageId!==undefined&&slot.messageId!==row.id)||(slot.role!==undefined&&slot.role!==row.role))return;
    if(touched&&!route.paths.some(keys=>Object.hasOwn(touched,keys[0])))return;
    const result=read(row,route);
    if(!result)return;
    const previous=outputs.get(slot.key)!;
    const last=previous.get(row);
    if(!object(result.value)&&last&&last.value===result.value)return;
    previous.set(row,result);
    // Appends use the new fragment directly; never scan a cumulative prefix on each token.
    if(touched&&last?.key===result.key&&!slot.custom&&slot.contentMode!=='snapshot'&&
      typeof result.value==='string'&&typeof last.value==='string'){
      let fragment:unknown=touched;
      for(const key of result.keys){
        if(!object(fragment)||!Object.hasOwn(fragment,key)){fragment=undefined;break;}
        fragment=fragment[key];
      }
      if(typeof fragment==='string'&&last.value.length+fragment.length===result.value.length){
        emit(slot,row.id,row.role,fragment,true);return;
      }
    }
    emit(slot,row.id,row.role,result.value,false);
  }
  function change(action:Change){
    if('remove' in action){fields.delete(action.remove);outputs.delete(action.remove);drop(action.remove);return;}
    const slot=action.add,route={slot,paths:paths(slot.path)};
    fields.set(slot.key,route);outputs.set(slot.key,new Map());
    for(const row of rows.values())project(row,route);
  }
  for(const add of initial)change({add});
  return {change,accept(id:string,role:string,data:Record<string,unknown>){
    const key=JSON.stringify([id,role]);
    let row=rows.get(key);
    if(!row){
      if(rows.size>=1024)throw Error('Too many template messages');
      row={id,role,value:Object.create(null),texts:new Map()};rows.set(key,row);
    }
    store(row,data);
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
      else if(typeof item==='number'&&!Number.isFinite(item))delete value[key];
    }
  }
  return decoded;
}
