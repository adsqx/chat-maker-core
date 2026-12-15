import {projections,cleanTemplateFrame} from './projection.js';
import type {Change,WireField} from './templates.js';
import {MarkdownStreamParser} from './parser.js';
import {HtmlStreamParser} from './html-stream-parser.js';
import {ProtocolFrames} from './frames.js';
import {pickData} from './data-path.js';
import {createIdentityResolver} from './identity.js';
import {defaultBatchCost,defaultBatchMs} from './options.js';
import type {StreamRequest,CompletedMessage} from './types.js';
import type {HtmlOp} from './html-ops.types.js';

type Patch={key:number;slot?:number;selected?:unknown;field?:string;id?:string;role?:string;reset?:boolean;ops:HtmlOp[]};
export type Packet={run:number;patches:Patch[];done?:boolean;error?:string;messages?:CompletedMessage[]};
export type Command={run:number;slots?:WireField[];change?:Change;request?:StreamRequest;capture?:boolean};
type Field={key:number;slot?:number;field?:string;id:string;role:string;md:ReturnType<typeof MarkdownStreamParser.forStreaming>;html:HtmlStreamParser;snapshot:string;content:string};
const defaults=['content','text','delta.content','delta.text','choices[0].delta.content','choices[0].delta.text',
  'choices[0].message.content','choices[0].message.text','response.output_text.delta','message.content','delta'];
function valueOf(data:object,path?:string){
  if(path)return pickData(data,path);
  for(const name of defaults){
    const val=pickData(data,name);
    if(val!=null)return val;
  }
}
function contentOf(value:unknown){
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.map(v=>typeof v==='string'?v:typeof v?.text==='string'?v.text:'').join('');
  return '';
}

/** The same byte-to-patch path executes in either realm. No message snapshots cross realms. */
export async function consume(run:number,req:StreamRequest,signal:AbortSignal,send:(p:Packet)=>void,capture=false,slots?:WireField[],ready?:(change:(cmd:Change)=>void)=>void){
  const fields=new Map<string,Field>();
  const pending=new Map<number,Patch>();
  let timer:ReturnType<typeof setTimeout>|undefined, first=true, cost=0, bytes=0, framesSeen=0;
  const identity=createIdentityResolver(req);
  const batchMs=req.batchMs??defaultBatchMs, maxBatchCost=req.maxBatchCost??defaultBatchCost;
  function flush(done=false){
    clearTimeout(timer);timer=undefined;cost=0;
    if(signal.aborted||(!pending.size&&!done))return;
    const patches=[...pending.values()];
    pending.clear();
    send({run,patches,done,
      messages:done&&capture?[...fields.values()].map(({id,role,content,field})=>({id,role,content,complete:true,...(field===undefined?{}:{field})})):undefined});
  }
  function patch(f:Field){
    let p=pending.get(f.key);
    if(!p)pending.set(f.key,p={key:f.key,slot:f.slot,ops:[]});
    return p;
  }
  function append(p:Patch,ops:HtmlOp[]){
    for(const op of ops){
      const last=p.ops.at(-1);
      if(op.type==='text'&&last?.type==='text')last.content+=op.content;
      else p.ops.push(op);
      cost+=op.type==='text'?op.content.length:32;
    }
  }
  let ended=false,hasRequired=false;
  const contract=slots?req.templateProtocol:undefined;
  const dynamic=slots&&projections(slots,(slot,id,role,value,isDelta)=>{
    const text=contentOf(value);
    if(slot.custom||text||value==='')update(id,role,text,isDelta?'delta':'snapshot',slot.name,slot,value);
  },key=>{
    for(const [lookup,f] of fields)if(f.slot===key){fields.delete(lookup);pending.delete(f.key);}
  });
  let nextKey=0;
  if(dynamic)ready?.(change=>{
    if(signal.aborted||ended)return;
    try{dynamic.change(change);flush();}
    catch(error){stop();send({run,patches:[],error:error instanceof Error?error.message:'Projection failed'});}
  });
  function maybeFlush(){
    if(!pending.size)return;
    if(first||cost>=maxBatchCost||batchMs===0){first=false;flush();}
    else timer??=setTimeout(flush,batchMs);
  }
  function reduce(data:Record<string,unknown>){
    if(ended)return;
    if(++framesSeen>200_000)throw Error('Too many frames');
    if(contract&&data.turnId!==contract.turnId)return;
    if(contract&&data.type==='done'){ended=true;return;}
    if(data.error||data.type==='error')throw Error('Provider stream error');
    if(dynamic){
      if(contract?.requireRole&&data.type===contract.requireRole&&typeof data.delta==='string'&&data.delta.trim())hasRequired=true;
      const {id,role}=identity(data,true);
      dynamic.accept(id,role,data);
      maybeFlush();return;
    }
    const raw=valueOf(data,req.contentField);
    const value=contentOf(raw);
    const hasText=raw!=null&&(!!value||req.contentMode==='snapshot');
    const {id,role}=identity(data,hasText);
    let extra=false;
    if(req.additionalFields?.length){
      for(const field of req.additionalFields){
        const rawField=pickData(data,field.path);
        if(rawField==null)continue;
        const text=contentOf(rawField);
        if(!text&&!(rawField===''&&field.contentMode==='snapshot'))continue;
        extra=true;
        update(id,field.role??field.name,text,field.contentMode,field.name);
      }
    }
    if(hasText)update(id,role,value,req.contentMode);
    if(!hasText&&!extra)return;
    maybeFlush();
  }
  function update(id:string,role:string,value:string,mode?:'snapshot'|'delta',field?:string,slot?:WireField,selected?:unknown){
    const lookup=slot?JSON.stringify([slot.key,id,role]):req.additionalFields?.length?JSON.stringify([id,field,req.splitOnRoleChange?role:null])
      :req.splitOnRoleChange?JSON.stringify([id,role]):id;
    let f=fields.get(lookup);
    if(!f){
      if(fields.size>=1024)throw Error('Too many messages');
      f={key:nextKey++,id,role,field,slot:slot?.key,md:MarkdownStreamParser.forStreaming(),html:new HtmlStreamParser(),snapshot:'',content:''};
      fields.set(lookup,f);
      const p=patch(f);p.id=id;p.role=role;if(field!==undefined)p.field=field;
    }else if(role!==f.role){f.role=role;patch(f).role=role;}
    if(slot?.custom){
      patch(f).selected=selected;
      if(capture)f.content=value;
      cost+=typeof selected==='string'?selected.length:32;
      return;
    }
    let delta=value;
    if(mode==='snapshot'){
      if(value.startsWith(f.snapshot))delta=value.slice(f.snapshot.length);
      else{
        f.md=MarkdownStreamParser.forStreaming();f.html=new HtmlStreamParser();
        const p=patch(f);p.reset=true;p.ops.length=0;
      }
      f.snapshot=value;
    }else if(slot)f.snapshot+=delta;
    if(capture){
      f.content=mode==='snapshot'?value:f.content+delta;
      if(f.content.length>1_999_000)throw Error('History field exceeds controller limits');
    }
    if(delta){
      const encoded=f.md.addChunk(delta).output;
      if(encoded)append(patch(f),f.html.parseChunk(encoded));
    }
  }
  let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  const stop=()=>{clearTimeout(timer);timer=undefined;pending.clear();};
  signal.addEventListener('abort',stop,{once:true});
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
    const frames=new ProtocolFrames(protocol,frame=>{if(frame.kind==='message')reduce(frame.value);},2_000_000,dynamic?cleanTemplateFrame:undefined);
    reader=response.body.getReader();
    while(!signal.aborted&&!frames.ended&&!ended){
      const {value,done}=await reader.read();
      if(signal.aborted)return;
      if(done){frames.finish();break;}
      bytes+=value.byteLength;
      if(bytes>16_000_000)throw Error('Stream size limit exceeded');
      frames.push(value);
    }
    if(signal.aborted)return;
    if(contract?.requireDone&&!ended)throw Error('Missing turn completion');
    if(contract?.requireRole&&!hasRequired)throw Error('Missing required message');
    for(const f of fields.values()){
      const html=f.md.flush().output;
      if(html)append(patch(f),f.html.parseChunk(html));
      const tail=f.html.finish();if(tail.length)append(patch(f),tail);
    }
    flush(true);
  }catch(e){
    if(!signal.aborted)send({run,patches:[],error:e instanceof Error?e.message:'Stream error'});
  }finally{
    ended=true;signal.removeEventListener('abort',stop);stop();
    void reader?.cancel().catch(()=>{});reader?.releaseLock();
  }
}
