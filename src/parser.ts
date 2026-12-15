import {strikethrough} from './chat-markdown.js';
import {Parser as Reader, Node as Block, HtmlRenderer} from 'commonmark';

export interface MarkdownOptions {
  /** Expose revisable, individual block previews immediately, in addition to committed HTML. */
  interactive?:boolean;
  /** Pipe-table extension for chat messages, independent of execution location. */
  tables?:boolean;
  strikethrough?:boolean;
}
export interface MarkdownBlock {index:number;html:string|null;append?:string;tail?:string;beforeLF?:boolean}
export interface MarkdownDelta {output:string;pending:string|null;patches:MarkdownBlock[]}
export type MarkdownOutputStream={addChunk(chunk:string):MarkdownDelta;flush():MarkdownDelta};
export type AddChunkResult=MarkdownDelta & {state:ReturnType<MarkdownStreamParser['snapshot']>};

// Version-pinned incremental interface of commonmark.js. Only this module knows
// about the block reader's mutable cursor. No copied grammar or framework code.
interface Cursor {
  doc:Block;
  tip:Block|null;
  oldtip:Block;
  lastMatchedContainer:Block;
  lineNumber:number;
  refmap:Record<string,unknown>;
  incorporateLine(line:string):void;
  finalize(node:Block,lineNumber:number):void;
  processInlines(node:Block):void;
  blocks:{document:{finalize(cursor:Cursor,node:Block):void}};
}
type RawBlock=Block&{_open:boolean;_isFenced?:boolean;_fenceOffset?:number;_fenceChar?:string;_string_content:string|null};
function escapeText(text:string){
  return text.replace(/\0/g,'\ufffd').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function cursor(refs:Record<string,unknown>):Cursor {
  const p=new Reader() as unknown as Cursor;
  p.tip=p.oldtip=p.lastMatchedContainer=p.doc;
  p.refmap=refs;
  return p;
}
function close(p:Cursor){
  while(p.tip)p.finalize(p.tip,p.lineNumber);
}
type PendingBlock={index:number;doc:Block;raw:Map<RawBlock,string>;labels:Set<string>};

/** Each completed source line enters the persistent parser exactly once.
 * Only the open tail needs speculative parsing. Finalized blocks with unresolved
 * reference links are indexed by label and revised when that label is defined. */
class IncrementalMarkdown implements MarkdownOutputStream {
  private readonly reader:Cursor;
  private readonly renderer=new HtmlRenderer();
  private readonly references:Record<string,unknown>=Object.create(null);
  private readonly waiting=new Map<string,Set<PendingBlock>>();
  private readonly dirty=new Set<PendingBlock>();
  private reading?:PendingBlock;
  private readonly held=new Map<number,string>();
  private readonly unresolved=new Set<number>();
  private nextOutput=0;
  private sealed=0;
  private readonly visible=new Map<number,string>();
  private tailCount=0;
  private pendingLine='';
  private ignoreLF=false;
  private readonly openLines=new Map<number,string>();
  private readonly changes=new Map<number,string|null>();
  private ended=false;
  private fence?:{node:RawBlock;prefix:string;extraLF:boolean};
  private continuation?:{index:number;prefix:string;suffix:string;spaces:string};
  private budget=1024;
  private openLength=0;
  private projected=0;
  private extension?:{index:number;append?:string;tail?:string;beforeLF?:boolean};
  constructor(private readonly options:MarkdownOptions){
    this.reader=cursor(new Proxy(this.references,{
      get:(map,label)=>{
        const value=Reflect.get(map,label);
        if(this.reading&&value===undefined&&typeof label==='string')this.reading.labels.add(label);
        return value;
      },
      set:(map,label,value)=>{
        if(typeof label==='string'&&!Object.hasOwn(map,label)){
          for(const record of this.waiting.get(label)??[])this.dirty.add(record);
        }
        return Reflect.set(map,label,value);
      }
    }));
  }
  private record(index:number,html:string|null){
    if(!this.options.interactive)return;
    if(html===null)this.visible.delete(index);
    else{
      if(this.visible.get(index)===html)return;
      this.visible.set(index,html);
    }
    this.changes.set(index,html);
  }
  private render(document:Block,p:Cursor){
    // Tables are a narrow host extension, never applied inside code/HTML blocks.
    const paragraph=document.firstChild as RawBlock|null;
    if(this.options.tables&&paragraph?.type==='paragraph'&&!paragraph.next){
      const source=paragraph._string_content;
      if(source?.startsWith('|')){
        const table=this.table(source,p);
        if(table!==undefined)return table;
      }
    }
    p.processInlines(document);
    if(this.options.strikethrough)strikethrough(document);
    return this.renderer.render(document);
  }
  private table(raw:string,p:Cursor){
    const lines=raw.trimEnd().split('\n');
    if(lines.length<2||lines.some(line=>!line.trim().startsWith('|')))return;
    const rows=lines.map(line=>line.trim().slice(1).replace(/(?<!\\)\|$/,'').split(/(?<!\\)\|/).map(x=>x.trim().replace(/\\\|/g,'|')));
    const [heads,markers,...data]=rows;
    if(!heads.length||heads.length!==markers.length||!markers.every(x=>/^:?-{3,}:?$/.test(x)))return;
    const row=(cells:string[],tag:string)=>'<tr>'+heads.map((_,i)=>{
      const cell=new Block('paragraph') as RawBlock;
      cell._string_content=cells[i]??'';
      const wrapper=new Block('document');wrapper.appendChild(cell);
      p.processInlines(wrapper);
      if(this.options.strikethrough)strikethrough(wrapper);
      const html=this.renderer.render(wrapper).replace(/^<p>|<\/p>\n$/g,'');
      const marker=markers[i];
      const align=marker.startsWith(':')?(marker.endsWith(':')?'center':'left'):marker.endsWith(':')?'right':'';
      return '<'+tag+(align?' style="text-align: '+align+'"':'')+'>'+html+'</'+tag+'>';
    }).join('')+'</tr>';
    return '<table><thead>'+row(heads,'th')+'</thead><tbody>'+data.map(x=>row(x,'td')).join('')+'</tbody></table>\n';
  }
  private resolve(record:PendingBlock){
    for(const label of record.labels){
      const set=this.waiting.get(label);
      set?.delete(record);
      if(!set?.size)this.waiting.delete(label);
    }
    record.labels.clear();
    for(const [block,text] of record.raw){
      while(block.firstChild)block.firstChild.unlink();
      block._string_content=text;
    }
    this.reading=record;
    const html=this.render(record.doc,this.reader);
    this.reading=undefined;
    this.record(record.index,html);
    this.held.set(record.index,html);
    if(!record.labels.size){this.unresolved.delete(record.index);return;}
    this.unresolved.add(record.index);
    for(const label of record.labels){
      let set=this.waiting.get(label);
      if(!set)this.waiting.set(label,set=new Set());
      set.add(record);
    }
  }
  private seal(){
    const p=this.reader;
    while(p.doc.firstChild&&!(p.doc.firstChild as RawBlock)._open){
      const block=p.doc.firstChild;
      block.unlink();
      const doc=new Block('document');doc.appendChild(block);
      // Resolve definitions in the committed block before consuming its inline text.
      p.blocks.document.finalize(p,doc);
      if(!doc.firstChild)continue;
      const raw=new Map<RawBlock,string>();
      const walker=doc.walker();
      for(let e=walker.next();e;e=walker.next()){
        const n=e.node as RawBlock;
        if(e.entering&&(n.type==='paragraph'||n.type==='heading')&&typeof n._string_content==='string')raw.set(n,n._string_content);
      }
      this.resolve({index:this.sealed++,doc,raw,labels:new Set()});
    }
    for(const record of this.dirty)this.resolve(record);
    this.dirty.clear();
  }
  private line(line:string){
    const p=this.reader;
    p.incorporateLine(line);
    if(this.options.interactive){
      this.openLines.set(p.lineNumber,line);this.openLength+=line.length+1;
    }
    this.seal();
    if(this.options.interactive){
      const start=p.doc.firstChild?.sourcepos[0][0]??p.lineNumber+1;
      for(const number of this.openLines.keys()){
        if(number>=start)break;
        this.openLength-=this.openLines.get(number)!.length+1;
        this.openLines.delete(number);
      }
    }
  }
  // Fast continuation of a natural text run. No grammar can close within
  // this alphabet. Whitespace at the right edge remains provisional.
  private extend(chunk:string){
    const c=this.continuation;
    if(!c||!chunk||/[^\p{L}\p{M}\p{N} ,.!?+:-]/u.test(chunk))return false;
    const raw=c.spaces+chunk;
    const append=raw.trimEnd();
    c.spaces=raw.slice(append.length);
    if(append){
      c.prefix+=append;
      this.extension={index:c.index,append};
      const html=c.prefix+c.suffix;
      this.visible.set(c.index,html);
      this.changes.set(c.index,html);
    }
    return true;
  }
  /** Unindented fenced code has no inline grammar. While the fence stays
   * open, project escaped suffixes without replaying the source lines. */
  private extendFence(chunk:string){
    const c=this.fence;
    if(!c||!chunk||this.reader.tip!==c.node||chunk.includes('\r')||
       this.pendingLine.slice(0,4).includes(c.node._fenceChar!))return false;
    const index=this.sealed;
    const beforeLF=c.extraLF;
    c.extraLF=!!this.pendingLine;
    c.prefix+=escapeText(chunk);
    const html=c.prefix+(c.extraLF?'\n':'')+'</code></pre>\n';
    const append=beforeLF&&!c.extraLF?chunk.slice(0,-1):chunk;
    if(append){
      this.extension={index,append:append.replace(/\0/g,'\ufffd')+(!beforeLF&&c.extraLF?'\n':''),beforeLF};
      this.visible.set(index,html);this.changes.set(index,html);
    }
    return true;
  }
  private preview(chunk:string){
    if(!this.ended&&this.extendFence(chunk))return;
    const wasFence=!!this.fence;
    this.fence=undefined;
    if(!this.ended&&this.extend(chunk))return;
    this.continuation=undefined;
    const length=this.openLength+this.pendingLine.length;
    const unchanged=this.projected===this.sealed;
    if(!unchanged)this.budget=1024;
    // Large, still-ambiguous tails get geometrically spaced grammar previews.
    // Continue displaying all new text immediately, inert, until a checkpoint
    // or a seal reclassifies it. Never replay a previous committed block.
    if(!this.ended&&!wasFence&&this.reader.tip?.type!=='code_block'&&unchanged&&this.budget>1024&&length<this.budget&&
       this.tailCount===this.sealed+1&&chunk&&!this.changes.has(this.sealed)){
      const index=this.sealed;
      const tail=chunk.replace(/\0/g,'\ufffd');
      const previous=this.visible.get(index)!;
      const html=previous.startsWith('<p>')&&previous.endsWith('</p>\n')
        ?previous.slice(0,-5)+escapeText(tail)+'</p>\n':previous+escapeText(tail);
      this.extension={index,tail};
      this.visible.set(index,html);this.changes.set(index,html);
      return;
    }
    this.projected=this.sealed;
    this.budget=length>=1024?Math.ceil(length*1.5):1024;
    let index=this.sealed;
    if(!this.ended&&(this.pendingLine||this.openLines.size)){
      const p=cursor(Object.create(this.references));
      for(const line of this.openLines.values())p.incorporateLine(line);
      if(this.pendingLine)p.incorporateLine(this.pendingLine);
      close(p);
      while(p.doc.firstChild){
        const node=p.doc.firstChild;node.unlink();
        const doc=new Block('document');doc.appendChild(node);
        this.record(index++,this.render(doc,p));
      }
    }
    for(let i=this.tailCount-1;i>=index;i--)this.record(i,null);
    this.tailCount=index;
    const tip=this.reader.tip as RawBlock|null;
    if(tip&&tip===this.reader.doc.firstChild&&tip._isFenced&&tip._fenceOffset===0&&
       !this.pendingLine.slice(0,4).includes(tip._fenceChar!)&&!this.ignoreLF){
      const extraLF=!!this.pendingLine;
      const suffix=(extraLF?'\n':'')+'</code></pre>\n';
      const html=this.visible.get(this.sealed);
      if(html?.endsWith(suffix))this.fence={node:tip,prefix:html.slice(0,-suffix.length),extraLF};
    }
    if(!this.ended&&index>this.sealed&&this.pendingLine&&!/(?:^|\s|>)\d{1,9}$|</.test(this.pendingLine)){
      const html=this.visible.get(index-1)??'';
      const ending=/(?:<\/(?:p|li|ul|ol|blockquote|h[1-6])>\n?)+$/.exec(html);
      if(ending&&ending.index>0&&/[\p{L}\p{N}]/u.test(html.charAt(ending.index-1))){
        const end=this.pendingLine.trimEnd();
        if(end&&end.at(-1)===html.charAt(ending.index-1)){
          this.continuation={index:index-1,prefix:html.slice(0,ending.index),suffix:ending[0],spaces:this.pendingLine.slice(end.length)};
        }
      }
    }
  }
  private take(chunk=''):MarkdownDelta{
    if(this.options.interactive)this.preview(chunk);
    let output='';
    while(this.nextOutput<this.sealed&&(this.ended||!this.unresolved.has(this.nextOutput))){
      output+=this.held.get(this.nextOutput)??'';
      this.held.delete(this.nextOutput);
      this.visible.delete(this.nextOutput++);
    }
    const patches=Array.from(this.changes,([index,html])=>this.extension?.index===index?{...this.extension,html}:{index,html});
    this.extension=undefined;
    this.changes.clear();
    return {output,pending:this.pendingLine||null,patches};
  }
  addChunk(chunk:string):MarkdownDelta{
    if(this.ended)throw Error('Markdown stream is complete');
    let start=0;
    for(let i=0;i<chunk.length;i++){
      const c=chunk.charCodeAt(i);
      if(this.ignoreLF){
        this.ignoreLF=false;
        if(c===10){start=i+1;continue;}
      }
      if(c!==13&&c!==10)continue;
      this.line(this.pendingLine+chunk.slice(start,i));
      this.pendingLine='';
      this.ignoreLF=c===13;
      start=i+1;
    }
    this.pendingLine+=chunk.slice(start);
    return this.take(chunk);
  }
  flush():MarkdownDelta{
    if(!this.ended){
      if(this.pendingLine)this.line(this.pendingLine);
      this.pendingLine='';
      // Close non-document blocks here so each is finalized exactly once.
      while(this.reader.tip&&this.reader.tip!==this.reader.doc)this.reader.finalize(this.reader.tip,this.reader.lineNumber);
      this.seal();
      close(this.reader);
      this.ended=true;
      this.openLines.clear();
      this.waiting.clear();
    }
    return this.take();
  }
}

/** output is an irrevocable HTML prefix; patches are revisable block previews.
 * Never assign intermediate HTML to an HTML injection sink. */
export class MarkdownStreamParser {
  private readonly stream:IncrementalMarkdown;
  private cumulative='';
  private pending:string|null=null;
  constructor(options:MarkdownOptions={}){this.stream=new IncrementalMarkdown(options);}
  static forStreaming(options:MarkdownOptions={}):MarkdownOutputStream{return new IncrementalMarkdown(options);}
  snapshot(){return {cumulative:this.cumulative,pending:this.pending};}
  private apply(change:MarkdownDelta):AddChunkResult{
    this.cumulative+=change.output;this.pending=change.pending;
    return {...change,state:this.snapshot()};
  }
  addChunk(chunk:string){return this.apply(this.stream.addChunk(chunk));}
  flush(){return this.apply(this.stream.flush());}
}
export {MarkdownStreamParser as Parser};
