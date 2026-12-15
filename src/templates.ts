import type {TemplateField} from './types.js';
export type WireField={key:number;name?:string;path:string;messageId?:string;role?:string;contentMode?:'delta'|'snapshot';custom:boolean};
export type Change={add:WireField}|{remove:number};
export function checkHost(host:HTMLElement){
  if(!['div','article','section','aside','main'].includes(host.localName)||host.namespaceURI!=='http://www.w3.org/1999/xhtml')
    throw new TypeError('An HTML block container is required');
}
function compileSpec<Raw,Selected>(key:number,{host,name,path,messageId,role,contentMode,select,render}:TemplateField<Raw,Selected>){
  checkHost(host);
  if(typeof path!=='string'||!path.trim())throw new TypeError('Select a nonempty field path');
  if(role!==undefined&&typeof role!=='string'||messageId!==undefined&&typeof messageId!=='string')
    throw new TypeError('Expected string role and messageId filters');
  if(contentMode!==undefined&&contentMode!=='delta'&&contentMode!=='snapshot')throw new TypeError('Invalid content mode');
  if(select!==undefined&&typeof select!=='function'||render!==undefined&&typeof render!=='function')
    throw new TypeError('Expected a trusted callback');
  const wire:WireField={key,name,path,messageId,role,contentMode,custom:!!(select||render)};
  const apply=(article:HTMLElement,value:unknown)=>{
    const selected=select?select(value as Raw):value as Selected;
    if(render){render(article,selected,{id:article.dataset.messageId??"",role:article.dataset.role??""});return;}
    if(selected!=null&&typeof selected==='object')throw new TypeError('Select text or provide a custom renderer');
    const text=selected==null?'':String(selected);
    const old=article.firstChild;
    if(old?.nodeType===3&&text.startsWith((old as Text).data)){
      const delta=text.slice((old as Text).length);
      if(delta)(old as Text).appendData(delta);
    }else article.textContent=text;
  };
  return {host,wire,apply};
}
export function templateSlots(){
  const slots=new Map<number,ReturnType<typeof compileSpec>>();
  let sequence=0;
  return {
    add<Raw,Selected>(field:TemplateField<Raw,Selected>){
      const entry=compileSpec(++sequence,field);
      for(const {host} of slots.values())if(host.contains(field.host)||field.host.contains(host))throw new Error('Overlapping field hosts');
      if(field.host.firstChild)throw new Error('Expected an empty field host');
      slots.set(sequence,entry);return entry.wire;
    },
    get:(key:number)=>slots.get(key),
    remove(key:number){const entry=slots.get(key);slots.delete(key);entry?.host.replaceChildren();},
    reset(){for(const {host} of slots.values())host.replaceChildren();},
    release(){slots.clear();},
    list:()=>Array.from(slots.values(),entry=>entry.wire)
  };
}
