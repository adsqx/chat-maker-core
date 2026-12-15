import {fieldPolicy, type FieldModes} from './field-policy.js';
export type {FieldModes} from './field-policy.js';
import {createIdentityResolver} from './identity.js';
import {hasContent} from './data-path.js';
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
}


/** Same identity policy for local feed, Worker feed and streamed fields. */
export function rowKey(id:string,role:string|undefined,split:boolean){
  return split?JSON.stringify([id,role??'']):id;
}
function identity(options: ChatEngineOptions) {
  return createIdentityResolver({idField:options.idField??undefined,roleField:options.roleField});
}
export type ChatRow=Record<string,unknown>&{id:string;role:string};
export type RowChange={row:ChatRow;created:boolean;complete:boolean};

/** Compatibility feed reducer. It owns plain records, never parsing or touching DOM. */
export class ChatEngine {
  private messages: Record<string,unknown>[]=[];
  private index=new Map<string,number>();
  private readonly policy:ReturnType<typeof fieldPolicy>;
  private identify:ReturnType<typeof identity>;
  private readonly options:ChatEngineOptions;
  constructor(options: ChatEngineOptions={}) {
    this.policy=fieldPolicy(options.contentMode,options.fieldModes);
    this.options={idField:options.idField,roleField:options.roleField,contentField:options.contentField,
      splitOnRoleChange:options.splitOnRoleChange,contentMode:options.contentMode};
    this.identify=identity(this.options);
  }
  getMessages():Record<string,unknown>[]{return this.messages;}
  reset(){this.messages=[];this.index.clear();this.identify=identity(this.options);}
  find(id:string,role?:string){
    const idx=this.index.get(rowKey(id,role,!!this.options.splitOnRoleChange));
    if(idx!==undefined)return this.messages[idx];
    if(!role)return this.messages.find(msg=>msg.id===id);
  }
  setMessages(input:unknown[]):void {
    const rows=ownArrayEntries(input).map(messageRecord).filter(row=>!!row);
    this.reset();
    for(const row of rows){
      const id=metadataKey(row.id);
      if(id===undefined)delete row.id;else row.id=id;
      const role=metadataKey(row.role);
      if(role===undefined)delete row.role;else row.role=role;
      if(id){
        this.index.set(rowKey(id,role,!!this.options.splitOnRoleChange),this.messages.length);
        this.identify({id,role},true);
      }
      this.messages.push(row);
    }
  }
  /** Mark the last unchanged row at network EOF without replaying its text. */
  finish(row:ChatRow):ChatRow|undefined {
    const index=this.index.get(rowKey(row.id,row.role,!!this.options.splitOnRoleChange));
    if(index===undefined||this.messages[index]!==row||row.complete)return;
    const final={...row,complete:true};
    this.messages=this.messages.slice();
    this.messages[index]=final;
    return final;
  }
  feed(input:unknown,changed?:(change:RowChange)=>void):Record<string,unknown>[]{
    // Validate the batch first; invalid host data cannot partially advance the UI.
    const frames=(Array.isArray(input)?ownArrayEntries(input):[input]).map(messageRecord);
    const next=this.messages.slice();
    for(const data of frames){
      if(!data)continue;
      if(!Object.keys(data).length)continue;
      if(data.type==='thinking'&&!hasContent(data,this.options.contentField)&&!getIncomingId(data,this.options.idField))continue;
      const {id,role}=this.identify(data,true);
      const key=rowKey(id,role,!!this.options.splitOnRoleChange);
      const index=this.index.get(key);
      const previous=index===undefined?undefined:next[index];
      const row=this.policy.merge(previous??{},data) as ChatRow;
      row.id=id;row.role=role;
      const complete=!!(data.complete||data.done||data.type==='done');
      if(complete||previous?.complete)row.complete=complete;
      if(index===undefined){this.index.set(key,next.length);next.push(row);}else next[index]=row;
      changed?.({row,created:index===undefined,complete});
    }
    this.messages=next;
    return next;
  }
}
