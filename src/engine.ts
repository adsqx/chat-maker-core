import {projections} from './projection.js';
import type {Change,WireField} from './templates.js';
import {FieldCodec, fieldText} from './render-field.js';
import {readFrames} from './transport.js';
import {DEFAULT_MESSAGE_PATH,hasContent} from './data-path.js';
import {createIdentityResolver} from './identity.js';
import {defaultBatchCost,defaultBatchMs,defaultMaxMessages} from './options.js';
import type {StreamRequest,CompletedMessage} from './types.js';
import type {HtmlOp} from './html-ops.types.js';

type Patch={key:number;slot?:number;selected?:unknown;field?:string;id?:string;role?:string;reset?:boolean;ops:HtmlOp[]};
export type Packet={run:number;patches:Patch[];done?:boolean;error?:string;messages?:CompletedMessage[];messageKeys?:number[]};
export type Command={run:number;slots?:WireField[];change?:Change;request?:StreamRequest;capture?:boolean};
type Field={key:number;slot?:number;field?:string;id:string;role:string;codec:FieldCodec;content:string};
/** The same byte-to-patch path executes in either realm. No message snapshots cross realms. */
export async function consume(run:number,req:StreamRequest,signal:AbortSignal,send:(p:Packet)=>void,capture=false,slots?:WireField[],ready?:(change:(cmd:Change)=>void)=>void){
  const fields=new Map<string,Field>();
  const pending=new Map<number,Patch>();
  const updates=new Map<Field,{value:string;mode:'snapshot'|'delta'}>();
  let timer:ReturnType<typeof setTimeout>|undefined, first=true, cost=0;
  const identity=createIdentityResolver(req);
  const batchMs=req.batchMs??defaultBatchMs, maxBatchCost=req.maxBatchCost??defaultBatchCost;
  const maxFields=(req.maxMessages??defaultMaxMessages)*(1+(req.additionalFields?.length??0));
  function flush(done=false){
    clearTimeout(timer);timer=undefined;cost=0;
    if(signal.aborted||(!pending.size&&!done))return;
    // Materialize the visible projection once per field per UI tick, not once per wire token.
    for(const [f,{value,mode}] of updates){
      const rendered=f.codec.write(value,mode,done);
      if(rendered.reset)patch(f).reset=true;
      if(rendered.ops.length)append(patch(f),rendered.ops);
    }
    updates.clear();
    if(done)for(const f of fields.values()){
      const {ops}=f.codec.finish();
      if(ops.length)append(patch(f),ops);
    }
    const patches=[...pending.values()];
    pending.clear();
    send({run,patches,done,
      messageKeys:done&&capture&&hasConditions?[...fields.values()].map(f=>f.key):undefined,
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

    }
  }
  let ended=false,hasRequired=false;
  const contract=slots?req.templateProtocol:undefined;
  const paths=slots??[
    {key:0,path:req.contentField||DEFAULT_MESSAGE_PATH,custom:false},
    ...(req.additionalFields??[]).map(({path,name,contentMode},i)=>({key:i+1,path,name,contentMode,custom:false})),
  ];
  let hasConditions=false;
  const projection=projections(paths,(slot,id,role,value,isDelta)=>{
    if(slot.conditional)hasConditions=true;
    const targetRole=slots?role:req.additionalFields?.[slot.key-1]?.role??slot.name??role;
    const text=slot.custom&&typeof value==='object'?'':fieldText(value,slot.path!==DEFAULT_MESSAGE_PATH);
    update(id,targetRole,text,isDelta?'delta':'snapshot',slot.name,slots?slot:undefined,value);
  },key=>{
    for(const [lookup,f] of fields)if(f.slot===key){fields.delete(lookup);pending.delete(f.key);updates.delete(f);}
  },req,!!slots);
  let nextKey=0;
  if(slots)ready?.(change=>{
    if(signal.aborted||ended)return;
    try{projection.change(change);flush();}
    catch(error){stop();send({run,patches:[],error:error instanceof Error?error.message:'Projection failed'});}
  });
  function maybeFlush(){
    if(!pending.size)return;
    if(first||cost>=maxBatchCost||batchMs===0){first=false;flush();}
    else timer??=setTimeout(()=>{
      try{flush();}catch(e){ended=true;stop();send({run,patches:[],error:e instanceof Error?e.message:'Rendering failed'});}
    },batchMs);
  }
  function reduce(data:Record<string,unknown>){
    if(ended)return;
    if(contract&&data.turnId!==contract.turnId)return;
    if(contract&&data.type==='done'){ended=true;return;}
    if(data.error||data.type==='error')throw Error('Provider stream error');
    if(contract?.requireRole&&data.type===contract.requireRole&&typeof data.delta==='string'&&data.delta.trim())hasRequired=true;
    const {id,role}=identity(data,!!slots||hasContent(data,req.contentField)||
      !!req.additionalFields?.some(field=>hasContent(data,field.path)));
    projection.accept(id,role,data);
    maybeFlush();
  }
  function update(id:string,role:string,value:string,mode?:'snapshot'|'delta',field?:string,slot?:WireField,selected?:unknown){
    const lookup=slot?JSON.stringify([slot.key,id,role]):req.additionalFields?.length?JSON.stringify([id,field,req.splitOnRoleChange?role:null])
      :req.splitOnRoleChange?JSON.stringify([id,role]):id;
    let f=fields.get(lookup);
    if(!f){
      // Bound fields are limited by their messages (projection rows): three slots must not cut a chat to a third.
      if(!slots&&fields.size>=maxFields)throw Error('Too many messages');
      f={key:nextKey++,id,role,field,slot:slot?.key,codec:new FieldCodec(),content:''};
      fields.set(lookup,f);
      const p=patch(f);p.id=id;p.role=role;if(field!==undefined)p.field=field;
    }else if(role!==f.role){f.role=role;patch(f).role=role;}
    if(slot?.custom||slot?.conditional)patch(f).selected=selected;
    if(slot?.custom){
      if(capture)f.content=value;
      cost+=typeof selected==='string'?selected.length:32;
      return;
    }
    const previous=updates.get(f);
    if(!previous||mode==='snapshot')updates.set(f,{value,mode:mode??'delta'});
    else previous.value+=value;
    cost+=value.length;
    patch(f);
    if(capture){
      f.content=mode==='snapshot'?value:f.content+value;
      if(f.content.length>1_999_000)throw Error('History field exceeds controller limits');
    }
  }
  const stop=()=>{clearTimeout(timer);timer=undefined;pending.clear();updates.clear();};
  signal.addEventListener('abort',stop,{once:true});
  try{
    await readFrames(req,signal,reduce,()=>ended);
    if(signal.aborted)return;
    if(contract?.requireDone&&!ended)throw Error('Missing turn completion');
    if(contract?.requireRole&&!hasRequired)throw Error('Missing required message');
    flush(true);
  }catch(e){
    if(!signal.aborted)send({run,patches:[],error:e instanceof Error?e.message:'Stream error'});
  }finally{
    ended=true;signal.removeEventListener('abort',stop);stop();
  }
}
