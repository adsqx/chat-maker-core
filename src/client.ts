import {templateSlots,checkHost,type Change} from './templates.js';
import type {TemplateController,TemplateField} from './types.js';
import {fieldPolicy} from './field-policy.js';
import {normalizeFields} from './fields.js';
import {createHighlight} from './highlight.js';
import {SafeDomOps} from './safe-markup.js';
import type {StreamOptions,StreamController,StreamRequest} from './types.js';
import type {Packet} from './engine.js';
export type * from './types.js';

import {init,settings} from './options.js';
/** Host must be an empty dedicated container. A new request replaces the last stream. */
export function bindChatStream(host:HTMLElement,options:StreamOptions):StreamController{
  return binding(()=>host,init(options));
}
function binding(getHost:()=>HTMLElement|null,options:ReturnType<typeof init>,slots?:ReturnType<typeof templateSlots>){
  let host:HTMLElement;
  let highlight:ReturnType<typeof createHighlight>;
  function clearHighlight(){highlight?.dispose();highlight=undefined;}
  function refreshHost(){
  const next=getHost();
  if(!next)throw Error('Missing stream host');
  host=next;
  checkHost(host);
  }
  const {mode,workerUrl}=options;
  if(mode!=='worker'&&mode!=='main')throw new Error('Invalid stream mode');
  let worker:Worker|undefined,sequence=0,disposed=false;
  let active:{run:number;abort?:AbortController;change?:(cmd:Change)=>void;onComplete?:Parameters<StreamController['start']>[1];resolve:()=>void;reject:(e:unknown)=>void}|undefined;
  const writers=new Map<number,{dom:SafeDomOps;node:HTMLElement;slot?:number;anchor?:Comment}>();
  function terminate(){worker?.terminate();worker=undefined;}
  function fail(error:unknown){
    if(!active)return;
    const job=active;active=undefined;
    clearHighlight();job.abort?.abort();job.reject(error);writers.clear();
  }
  function apply({run,patches,done,error,messages,messageKeys}:Packet){
    if(run!==active?.run)return;
    if(error){if(slots)worker?.postMessage({run});fail(new Error(error));return;}
    try{
      for(const p of patches){
        const slot=p.slot===undefined?undefined:slots?.get(p.slot);
        if(slots&&!slot)continue;
        const parent=slot?.host??host;
        let writer=writers.get(p.key);
        if(!writer){
          const node=parent.ownerDocument.createElement('article');
          node.dataset.messageId=p.id??'';
          if(p.field!==undefined)node.dataset.field=p.field;
          writer={dom:new SafeDomOps(node,highlight?.add),node,slot:p.slot};writers.set(p.key,writer);
          parent.append(node);
        }
        if(p.role!==undefined)writer.node.dataset.role=p.role;
        if(slot&&'selected' in p){
          const value=mode==='main'&&typeof p.selected==='object'?structuredClone(p.selected):p.selected;
          const meta={id:writer.node.dataset.messageId??'',role:writer.node.dataset.role??''};
          const visible=value!=null&&slot.visible(value,meta);
          if(run!==active?.run)return;
          if(!visible){
            // Preserve slot order. While detached, rich patches continue to reconcile;
            // a false predicate never leaves stale text in the host or its history.
            if(!writer.anchor){
              writer.anchor=parent.ownerDocument.createComment('');
              writer.node.replaceWith(writer.anchor);
            }
            if(slot.wire.custom)writer.node.replaceChildren();
          }else{
            if(writer.anchor){writer.anchor.replaceWith(writer.node);writer.anchor=undefined;}
            if(slot.wire.custom)slot.apply(writer.node,value,meta);
            if(run!==active?.run)return;
          }
        }
        if(slot?.wire.custom)continue;
        writer.dom.applyPatch(p);
      }
      if(done){
        for(const writer of writers.values())writer.dom.finish();
        if(messageKeys&&messages)messages=messages.filter((_,index)=>!writers.get(messageKeys[index])?.anchor);
        highlight?.flush();writers.clear();
        const job=active;active=undefined;try{job.onComplete?.(messages??[]);job.resolve();}catch(e){job.reject(e);}
      }
      else highlight?.flush();
    }catch(e){terminate();fail(e);}
  }
  function lazyWorker(){
    if(worker)return worker;
    if(!workerUrl)throw Error('Provide the URL of the trusted stream.worker.mjs asset');
    const url=new URL(workerUrl,host.ownerDocument.baseURI);
    if(url.origin!==location.origin)throw Error('Worker must be same-origin');
    const w=worker=new Worker(url,{type:'module',name:'adsq-chat-stream'});
    w.onmessage=e=>{if(worker===w)apply(e.data);};
    w.onerror=w.onmessageerror=()=>{if(worker===w){terminate();fail(new Error('Chat Worker failed'));}};
    return w;
  }
  function cancel(){
    clearHighlight();
    if(!active)return;
    const run=active.run;
    try{worker?.postMessage({run});}finally{fail(new DOMException('Cancelled','AbortError'));}
  }
  async function start(request:StreamRequest,onComplete?:Parameters<StreamController['start']>[1]){
    if(disposed)return Promise.reject(Error('Disposed stream'));
    if(request.fieldModes!==undefined)fieldPolicy(request.contentMode,request.fieldModes);
    const additionalFields=request.additionalFields===undefined?options.additionalFields:normalizeFields(request.additionalFields);
    const batching=settings({
      batchMs:request.batchMs===undefined?options.batchMs:request.batchMs,
      maxBatchCost:request.maxBatchCost===undefined?options.maxBatchCost:request.maxBatchCost,
      maxMessages:request.maxMessages===undefined?options.maxMessages:request.maxMessages,
    });
    if(request.templateProtocol&&(!slots||!request.templateProtocol.turnId))throw Error('Missing turn contract');
    cancel();writers.clear();refreshHost();
    if(slots)slots.reset();else host.replaceChildren();
    if(options.highlightMs)highlight=createHighlight(host.ownerDocument,options.highlightMs);
    const run=++sequence;
    return new Promise<void>((resolve,reject)=>{
      active={run,resolve,reject,onComplete};
      try{
        const url=new URL(request.url,host.ownerDocument.baseURI);
        if(!['http:','https:'].includes(url.protocol))throw Error('Invalid stream URL');
        const {method,headers,body,protocol,contentField,idField,roleField,splitOnRoleChange,contentMode,fieldModes,templateProtocol}=request;
        const req:StreamRequest={
          ...batching,additionalFields,url:url.href,method,headers,body,protocol,contentField,idField,
          roleField,splitOnRoleChange,contentMode,fieldModes:fieldModes&&{...fieldModes},templateProtocol,
        };
        if(mode==='worker')lazyWorker().postMessage({run,request:req,capture:!!onComplete,slots:slots?.list()});
        else{
          const abort=active.abort=new AbortController();
          import('./stream.main.mjs').then(({consume})=>{
            if(!abort.signal.aborted)return consume(run,req,abort.signal,apply,!!onComplete,slots?.list(),
              (change:(cmd:Change)=>void)=>{if(active?.run===run)active.change=change;});
          }).catch(e=>{if(run===active?.run)fail(e);});
        }
      }catch(e){fail(e);}
    });
  }
  function change(cmd:Change){
    if(!active)return;
    if(worker)worker.postMessage({run:active.run,change:cmd});
    else active.change?.(cmd);
  }
  function bind<Raw=unknown,Selected=Raw>(spec:TemplateField<Raw,Selected>){
    if(disposed||!slots)throw Error('Unavailable template controller');
    const wire=slots.add(spec);
    try{change({add:wire});}catch(error){slots.remove(wire.key);throw error;}
    return ()=>{
      if(!slots.get(wire.key))return;
      slots.remove(wire.key);
      for(const [key,writer] of writers)if(writer.slot===wire.key)writers.delete(key);
      change({remove:wire.key});
    };
  }
  return {start,bind,cancel,dispose(){disposed=true;cancel();terminate();writers.clear();slots?.release();}};
}

export function createTemplateStream(options:StreamOptions):TemplateController{
  let context:HTMLElement|undefined;
  return binding(()=>context??=document.createElement('div'),init(options),templateSlots());
}

/** Lazy host getter for framework-owned refs that do not exist during render. */
export function createStreamBinding(host:()=>HTMLElement|null,options:StreamOptions):StreamController{
  // The host and worker remain lazy; dispose must be terminal even before first start.
  return binding(host,init(options));
}

export {connectChatHistory} from './history.js';
