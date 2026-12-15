import {MarkdownStreamParser} from './parser.js';
import {HtmlStreamParser} from './html-stream-parser.js';
import type {HtmlOp} from './html-ops.types.js';
import {plainData} from './data-boundary.js';

export type FieldPatch = {ops:HtmlOp[];reset?:boolean;complete?:boolean};
export type ContentMode='delta'|'snapshot';

/** Only the host-selected field, never an entire provider record. */
export function fieldText(input:unknown, explicit=false):string {
  if(typeof input==='string')return input;
  if(input==null)return '';
  if(Array.isArray(input))return input.map(v=>typeof v==='string'?v:typeof v?.text==='string'?v.text:'').join('');
  if(!explicit)return '';
  const safe=plainData(input);
  return safe===undefined?'':JSON.stringify(safe,null,2);
}

/** One mutable decoder per visible field. Runs identically in a Worker and in-process.
 * Pure delta streams need no second copy of the accumulated answer. */
export class FieldCodec {
  private md=MarkdownStreamParser.forStreaming();
  private html=new HtmlStreamParser();
  private previous='';
  private complete=false;
  constructor(private readonly snapshots=true) {}

  reset():FieldPatch {
    this.md=MarkdownStreamParser.forStreaming();
    this.html=new HtmlStreamParser();
    this.previous='';
    this.complete=false;
    return {reset:true,ops:[]};
  }
  write(value:string,mode:ContentMode='snapshot',complete=false):FieldPatch {
    const out:FieldPatch={ops:[]};
    if(this.complete&&complete&&mode==='snapshot'&&this.previous===value)return out;
    if(this.complete||(mode==='snapshot'&&!value.startsWith(this.previous))){
      this.reset();out.reset=true;
    }
    const delta=mode==='snapshot'?value.slice(this.previous.length):value;
    if(this.snapshots||mode==='snapshot')this.previous=mode==='snapshot'?value:this.previous+delta;
    if(delta){
      const markup=this.md.addChunk(delta).output;
      if(markup)out.ops=this.html.parseChunk(markup);
    }
    if(complete){
      const end=this.finish();
      out.ops=out.ops.concat(end.ops);
      out.complete=true;
    }
    return out;
  }
  finish():FieldPatch {
    if(this.complete)return {ops:[]};
    this.complete=true;
    const markup=this.md.flush().output;
    return {ops:(markup?this.html.parseChunk(markup):[]).concat(this.html.finish()),complete:true};
  }
}
