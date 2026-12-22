import type {FieldModes} from './field-policy.js';
export type {FieldModes} from './field-policy.js';
export type StreamMode = 'main' | 'worker';
export interface StreamBatchOptions {
  /** Timer in milliseconds (0..50). 0 flushes on every frame with output. Default 16. */
  batchMs?: number;
  /** Soft cap checked after each frame. UTF-16 text units + 32 per markup op, not bytes.
   * Positive integer, maximum 1,048,576, default 65,536. */
  maxBatchCost?: number;
  /** Messages (distinct IDs) one stream may hold, however many fields of each are bound.
   * 1..65,536, default 1,024; the stream fails beyond it. */
  maxMessages?: number;
}
export interface StreamField {
  /** Stable developer-defined key, e.g. 'thinking' or 'source'. */
  name:string;
  /** Own-data path to text supplied to the client by the provider. */
  path:string;
  /** Defaults to name, independent of the primary answer role. */
  role?:string;
  contentMode?:'delta'|'snapshot';
}
export interface StreamOptions extends StreamBatchOptions {
  /** No auxiliary fields by default. */
  additionalFields?: readonly StreamField[];
  mode: StreamMode;
  /** Latest batch emphasis via ::highlight(adsq-chat-new); 0 (off) to 5000 ms. */
  highlightMs?: number;
  /** Trusted same-origin URL of the core's exported stream.worker.mjs asset. */
  workerUrl?: string | URL;
}
export type ChatStreamOptions = StreamOptions;
export interface StreamRequest extends StreamBatchOptions {
  /** Per-path override, e.g. { status: "snapshot", "message.text": "delta" }. */
  fieldModes?:FieldModes;
  /** Optional NDJSON turn contract, checked before any field projection. */
  templateProtocol?:{turnId:string;requireDone?:boolean;requireRole?:string};
  /** Override the instance projection for this run; [] explicitly disables it. */
  additionalFields?: readonly StreamField[];
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Pre-serialized body, for example JSON. */
  body?: string;
  protocol?: 'ndjson' | 'sse';
  /** Dot/bracket path, e.g. choices[0].delta.content. */
  contentField?: string;
  idField?: string;
  roleField?: string;
  splitOnRoleChange?: boolean;
  /** Default: delta (including repeated equal tokens). */
  contentMode?: 'delta' | 'snapshot';
}
export interface StreamController {
  start(request:StreamRequest,onComplete?:(messages:CompletedMessage[])=>void):Promise<void>;
  cancel():void;
  dispose():void;
}
export interface CompletedMessage {
  /** Present only on auxiliary records. Use (id, field, role) as a composite key. */
  field?:string;
  id:string;
  role:string;
  content:string;
  complete:true;
}
export interface StreamHistoryPort {
  /** Mount a fresh, empty live projection. The old history stays owned by the host. */
  begin():void|Promise<void>;
  /** Commit normalized records and return one dedicated empty slot per row, in order. */
  commit(messages:CompletedMessage[]):HTMLElement[]|Promise<HTMLElement[]>;
}

export type FieldMeta = Readonly<{id:string;role:string}>;
export interface TemplateField<Raw=unknown,Selected=Raw>{
  /** One dedicated, empty, host-owned HTML block. */
  host:HTMLElement;
  name?:string;
  /** A host-selected own-data path. No code expressions or provider-selected paths. */
  path:string;
  messageId?:string;
  role?:string;
  contentMode?:'delta'|'snapshot';
  /** Test the selected raw value before select/render. Runs only on the host. */
  when?:(input:Raw,meta:FieldMeta)=>boolean;
  /** Trusted app callback on main. Only the selected value crosses from Worker. */
  select?:(input:Raw)=>Selected;
  /** Host owns its custom content, one article per matching message and role. */
  render?:(article:HTMLElement,value:Selected,meta:FieldMeta)=>void;
}
export interface TemplateController {
  start(request:StreamRequest,onComplete?:(messages:CompletedMessage[])=>void):Promise<void>;
  cancel():void;
  dispose():void;
  bind<Raw=unknown,Selected=Raw>(spec:TemplateField<Raw,Selected>):()=>void;
}
