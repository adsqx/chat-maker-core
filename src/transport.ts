import type {StreamRequest} from './types.js';
import {ProtocolFrames} from './frames.js';
import {cleanTemplateFrame} from './projection.js';

/** Shared byte boundary for both stream adapters and host-specific Worker wrappers. */
export async function readFrames(req:StreamRequest,signal:AbortSignal,
  reduce:(value:Record<string,unknown>)=>void,ended:()=>boolean=()=>false){
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined,bytes=0,count=0;
  try{
    const method=req.method??(req.body===undefined?'GET':'POST');
    if(method!=='GET'&&method!=='POST')throw Error('Unsupported method');
    const headers=new Headers(req.headers);
    if(!headers.has('Accept'))headers.set('Accept','text/event-stream, application/x-ndjson');
    if(req.body!==undefined&&!headers.has('Content-Type'))headers.set('Content-Type','application/json');
    const response=await fetch(req.url,{headers,method,body:req.body,signal,redirect:'error',cache:'no-store'});
    if(!response.ok){void response.body?.cancel().catch(()=>{});throw Error('HTTP '+response.status);}
    if(!response.body)throw Error('Missing stream body');
    const protocol=req.protocol??(response.headers.get('content-type')?.toLowerCase().includes('text/event-stream')?'sse':'ndjson');
    const frames=new ProtocolFrames(protocol,frame=>{if(frame.kind==='message'&&!ended()){if(++count>200_000)throw Error('Too many frames');reduce(frame.value);}},2_000_000,cleanTemplateFrame);
    reader=response.body.getReader();
    while(!signal.aborted&&!frames.ended&&!ended()){
      const {value,done}=await reader.read();
      if(signal.aborted)return;
      if(done){frames.finish();break;}
      bytes+=value.byteLength;
      if(bytes>16_000_000)throw Error('Stream size limit exceeded');
      frames.push(value);
    }
    if(signal.aborted)return;
  }finally{
    void reader?.cancel().catch(()=>{});reader?.releaseLock();
  }
}
