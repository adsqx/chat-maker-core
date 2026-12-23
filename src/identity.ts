import {getId,getRole,pickData} from './data-path.js';
import {defaultMaxMessages} from './options.js';
import type {StreamRequest} from './types.js';

/** A role header can be a separate frame. Never apply a different ID's role. */
export function createIdentityResolver(req:Pick<StreamRequest,"idField"|"roleField"|"maxMessages">){
  let lastId='message';
  const roles=new Map<string,string>();
  const explicitRole=req.roleField??'role||choices[0].delta.role||choices[0].message.role||delta.role';
  function remember(id:string,role:string){
    if(!roles.has(id)&&roles.size>=(req.maxMessages??defaultMaxMessages))throw Error('Too many message IDs');
    roles.set(id,role);
    lastId=id;
  }
  function resolve(data:Record<string,unknown>,hasText:boolean,commit=true){
    const id=String(getId(data,req.idField??'message.message_id')??lastId);
    // Control headers with only an event type or usage must not switch the active message.
    const header=pickData(data,explicitRole);
    const declared=typeof header==='string'&&header.length>0&&header.length<=128?header:undefined;
    const role=declared??roles.get(id)??(hasText?getRole(data,req.roleField):undefined)??'assistant';
    if(commit&&(hasText||declared))remember(id,role);
    return {id,role};
  }
  /** Journal only IDs touched by the current batch, independent of history size. */
  function atomic(run:(accept:typeof remember)=>void){
    const original=lastId;
    const saved=new Map<string,string|undefined>();
    try {
      run((id,role)=>{
        if(!saved.has(id))saved.set(id,roles.get(id));
        remember(id,role);
      });
    } catch(error){
      lastId=original;
      for(const [id,role] of saved)if(role===undefined)roles.delete(id);else roles.set(id,role);
      throw error;
    }
  }
  return Object.assign(resolve,{remember,atomic});
}
