import type {Change} from './templates.js';
import {consume,type Command} from './engine.js';
let active:{run:number;abort:AbortController;change?:(cmd:Change)=>void}|undefined;
self.onmessage=({data:{request,run,capture,slots,change}}:MessageEvent<Command>)=>{
  if(change){if(active?.run===run)active.change?.(change);return;}
  if(!request){if(active?.run===run)active.abort.abort();return;}
  active?.abort.abort();
  const abort=new AbortController();
  active={run,abort};
  void consume(run,request,abort.signal,packet=>self.postMessage(packet),capture,slots,cb=>{if(active?.run===run)active.change=cb;})
    .finally(()=>{if(active?.abort===abort)active=undefined;});
};
