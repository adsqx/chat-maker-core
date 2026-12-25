import {MarkdownStreamParser,type MarkdownBlock} from './parser.js';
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
  private md?:ReturnType<typeof MarkdownStreamParser.forStreaming>;
  private previous='';
  private complete=false;
  private count=0;
  constructor(private readonly snapshots=true) {}

  reset():FieldPatch {
    this.md=undefined;
    this.previous='';
    this.complete=false;
    this.count=0;
    return {reset:true,ops:[]};
  }
  private revisions(blocks:MarkdownBlock[],oldCount=0):HtmlOp[]{
    const ops:HtmlOp[]=[];
    for(const {index,html,append,tail,beforeLF} of blocks){
      if(html===null){
        this.count=Math.min(this.count,index);
        ops.push({type:'block',index,ops:null});continue;
      }
      this.count=Math.max(this.count,index+1);
      if(tail){ops.push({type:'tail',index,content:tail});continue;}
      if(append){ops.push({type:'append',index,content:append,beforeLF});continue;}
      const htmlReader=new HtmlStreamParser();
      // The serializer's terminal LF is not chat content. Internal line breaks are retained.
      const atoms=htmlReader.parseChunk(html.replace(/\n$/,'')).concat(htmlReader.finish());
      ops.push({type:'block',index,ops:atoms});
    }
    for(let i=oldCount-1;i>=this.count;i--)ops.push({type:'block',index:i,ops:null});
    return ops;
  }
  write(value:string,mode:ContentMode='snapshot',complete=false):FieldPatch {
    if(this.complete&&complete&&mode==='snapshot'&&this.previous===value)return {ops:[]};
    let oldCount=0;
    if(this.complete||(mode==='snapshot'&&!value.startsWith(this.previous))){
      oldCount=this.count;
      this.reset();
    }
    const delta=mode==='snapshot'?value.slice(this.previous.length):value;
    if(this.snapshots||mode==='snapshot')this.previous=mode==='snapshot'?value:this.previous+delta;
    if(delta)this.md??=MarkdownStreamParser.forStreaming({interactive:true,tables:true,strikethrough:true,taskLists:true,autolinks:true});
    const blocks=delta?this.md!.addChunk(delta).patches:[];
    const ops=this.revisions(blocks,oldCount);
    if(!complete)return {ops};
    return {ops:ops.concat(this.finish().ops),complete:true};
  }
  finish():FieldPatch {
    if(this.complete)return {ops:[]};
    this.complete=true;
    const md=this.md;
    this.md=undefined;
    return {ops:md?this.revisions(md.flush().patches):[],complete:true};
  }
}
