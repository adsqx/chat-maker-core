import {fieldPolicy, type FieldModes} from './field-policy.js';
export type {FieldModes} from './field-policy.js';
import {createIdentityResolver} from './identity.js';
import {settings} from './options.js';
import {hasContent,getId,getRole} from './data-path.js';
/** Framework-independent reducer used by host-side projections. */
import { FieldRenderer, messageFieldTag } from './field-renderer.js';
import { messageRecord, metadataKey, ownArrayEntries } from './data-boundary.js';
import { pickPath } from './path-utils.js';
import {
  mergeStreamed, getIncomingId, getIncomingRole, hasMeaningfulContent,
} from './streaming-helpers.js';

export { mergeStreamed, FieldRenderer, messageFieldTag, metadataKey, pickPath, getIncomingId, getIncomingRole, hasMeaningfulContent };
export interface ChatEngineOptions {
  idField?: string | null;     // default 'message.message_id'
  roleField?: string;          // default 'role'
  contentField?: string | null;
  splitOnRoleChange?: boolean;
  contentMode?:'delta'|'snapshot';
  fieldModes?:FieldModes;
  maxMessages?:number;
}


/** Same identity policy for local feed, Worker feed and streamed fields. */
export function rowKey(id:string,role:string|undefined,split:boolean){
  return split?JSON.stringify([id,role??'']):id;
}
function identity(options: ChatEngineOptions) {
  return createIdentityResolver({idField:options.idField??undefined,roleField:options.roleField,maxMessages:options.maxMessages});
}
export type ChatMessage = Record<string,unknown>;
export type ChatRow=ChatMessage&{id:string;role:string};
export interface ChatMakerHandle<T extends object=ChatMessage> {
  feed(chunk:unknown):void;
  reset():void;
  getMessages():T[];
  setMessages(messages:readonly T[]):void;
}
export type RowChange={index:number;row:ChatRow;created:boolean;complete:boolean};

/** Compatibility feed reducer. It owns plain records, never parsing or touching DOM. */
export class ChatEngine {
  private messages: Record<string,unknown>[]=[];
  private exposed=false;
  private index=new Map<string,number>();
  private readonly policy:ReturnType<typeof fieldPolicy>;
  private identify:ReturnType<typeof identity>;
  private readonly options:ChatEngineOptions;
  constructor(options: ChatEngineOptions={}) {
    this.policy=fieldPolicy(options.contentMode,options.fieldModes,false,options);
    this.options={idField:options.idField,roleField:options.roleField,contentField:options.contentField,
      splitOnRoleChange:options.splitOnRoleChange,contentMode:options.contentMode,
      maxMessages:settings({maxMessages:options.maxMessages}).maxMessages};
    this.identify=identity(this.options);
  }
  getMessages():ChatMessage[]{this.exposed=true;return this.messages;}
  private writable(){
    if(this.exposed){this.messages=this.messages.slice();this.exposed=false;}
    return this.messages;
  }
  reset(){this.exposed=false;this.messages=[];this.index.clear();this.identify=identity(this.options);}
  find(id:string,role?:string){
    const idx=this.index.get(rowKey(id,role,!!this.options.splitOnRoleChange));
    if(idx!==undefined)return this.messages[idx];
    if(!role)return this.messages.find(msg=>msg.id===id);
  }
  setMessages(input:readonly unknown[]):void {
    const rows=ownArrayEntries(input).map(messageRecord).filter(row=>!!row);
    const identify=identity(this.options);
    const index=new Map<string,number>();
    for(const [position,row] of rows.entries()){
      const id=metadataKey(getId(row,this.options.idField??'message.message_id'))??metadataKey(row.id);
      if(id===undefined)delete row.id;else row.id=id;
      const role=metadataKey(getRole(row,this.options.roleField))??metadataKey(row.role)??
        (id&&this.options.splitOnRoleChange?'assistant':undefined);
      if(role===undefined)delete row.role;else row.role=role;
      if(id){
        index.set(rowKey(id,role,!!this.options.splitOnRoleChange),position);
        identify.remember(id,role??'assistant');
      }
    }
    this.index=index;
    this.identify=identify;
    this.messages=rows;
    this.exposed=false;
  }
  /** Mark the last unchanged row at network EOF without replaying its text. */
  finish(row:ChatRow):ChatRow|undefined {
    const index=this.index.get(rowKey(row.id,row.role,!!this.options.splitOnRoleChange));
    if(index===undefined||this.messages[index]!==row||row.complete)return;
    const final={...row,complete:true};
    this.writable()[index]=final;
    return final;
  }
  feed(input:unknown,changed?:(change:RowChange)=>void):Record<string,unknown>[]{
    this.feedChanges(input,changed);
    return this.getMessages();
  }
  /** Receive only changed rows. A retained array is forked on the first write after exposure. */
  feedChanges(input:unknown,changed?:(change:RowChange)=>void):void{
    if(!Array.isArray(input)){
      const change=this.reduce(input,this.identify.remember);
      if(change)changed?.(change);
      return;
    }
    const pending=new Map<string,RowChange>();
    const events:RowChange[]=[];
    // Stage rows and identity together, so rejected frames never partly advance a view.
    this.identify.atomic(remember=>{
      let length=this.messages.length;
      for(const raw of ownArrayEntries(input)){
        const change=this.reduce(raw,remember,pending,length);
        if(!change)continue;
        if(change.created)length++;
        if(changed)events.push(change);
      }
    });
    if(!pending.size)return;
    const next=this.writable();
    for(const [key,{index,row}] of pending){
      this.index.set(key,index);
      next[index]=row;
    }
    for(const change of events)changed!(change);
  }
  private reduce(input:unknown,remember:(id:string,role:string)=>void,
    pending?:Map<string,RowChange>,length=this.messages.length):RowChange|undefined {
    const data=messageRecord(input);
    if(!data||!Object.keys(data).length)return;
    if(data.type==='thinking'&&!hasContent(data,this.options.contentField)&&!getIncomingId(data,this.options.idField))return;
    const {id,role}=this.identify(data,true,false);
    const key=rowKey(id,role,!!this.options.splitOnRoleChange);
    const prior=pending?.get(key);
    const index=prior?.index??this.index.get(key);
    const previous=prior?.row??(index===undefined?undefined:this.messages[index]);
    const row=this.policy.merge(previous??{},data) as ChatRow;
    row.id=id;row.role=role;
    const complete=!!(data.complete||data.done||data.type==='done');
    if(complete||previous?.complete)row.complete=complete;
    remember(id,role);
    const change={index:index??length,row,created:index===undefined,complete};
    if(pending)pending.set(key,change);
    else {
      if(change.created)this.index.set(key,change.index);
      this.writable()[change.index]=row;
    }
    return change;
  }
}
