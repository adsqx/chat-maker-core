import {strikethrough, taskMarkers, autolinks} from './chat-markdown.js';
import {BlockReader, textSource, setSource, isOpen, fenceChar} from './commonmark-adapter.js';
import {Node as Block, HtmlRenderer} from './commonmark.js';

export interface MarkdownOptions {
  /** Expose revisable, individual block previews immediately, in addition to committed HTML. */
  interactive?:boolean;
  /** Pipe-table extension for chat messages, independent of execution location. */
  tables?:boolean;
  strikethrough?:boolean;
  /** GFM `- [ ]` markers as disabled checkboxes. */
  taskLists?:boolean;
  /** GFM links for bare https://, http:// and www. addresses. */
  autolinks?:boolean;
}
export interface MarkdownBlock {index:number;html:string|null;append?:string;tail?:string;beforeLF?:boolean}
export interface MarkdownDelta {output:string;pending:string|null;patches:MarkdownBlock[]}
export type MarkdownOutputStream={addChunk(chunk:string):MarkdownDelta;flush():MarkdownDelta};
export type AddChunkResult=MarkdownDelta & {state:ReturnType<MarkdownStreamParser['snapshot']>};

function escapeText(text:string){
  return text.replace(/\0/g,'\ufffd').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
/** Unescaped pipes separate cells; the outer ones are optional. */
function cells(line:string){
  return line.trim().replace(/^\|/,'').replace(/(?<!\\)\|$/,'').split(/(?<!\\)\|/).map(x=>x.trim().replace(/\\\|/g,'|'));
}
type PendingBlock={index:number;doc:Block;raw:Map<Block,string>;labels:Set<string>};

/** Each completed source line enters the persistent parser exactly once.
 * Only the open tail needs speculative parsing. Finalized blocks with unresolved
 * reference links are indexed by label and revised when that label is defined. */
class IncrementalMarkdown implements MarkdownOutputStream {
  private readonly reader:BlockReader;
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
  private fence?:{node:Block;char:string;prefix:string;extraLF:boolean};
  private provisional?:{prefix:string;suffix:string};
  private continuation?:{index:number;prefix:string;suffix:string;spaces:string};
  private budget=1024;
  private openLength=0;
  private projected=0;
  private extension?:{index:number;append?:string;tail?:string;beforeLF?:boolean};
  constructor(private readonly options:MarkdownOptions){
    this.reader=new BlockReader(new Proxy(this.references,{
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
  private render(document:Block,p:BlockReader){
    // Tables are a narrow host extension, never applied inside code/HTML blocks.
    const restore=this.options.tables?this.tables(document,p):undefined;
    const mark=this.options.taskLists?taskMarkers(document):undefined;
    this.inlines(document,p);
    mark?.();
    const html=this.renderer.render(document);
    restore?.();
    return html;
  }
  private inlines(document:Block,p:BlockReader){
    p.processInlines(document);
    if(this.options.strikethrough)strikethrough(document);
    if(this.options.autolinks)autolinks(document);
  }
  /** Swap table lines of a paragraph for their markup. The returned function puts the
   * paragraphs back: a committed block is rendered again when a reference arrives. */
  private tables(document:Block,p:BlockReader){
    const found:[Block,string[],number,string[]][]=[];
    const walker=document.walker();
    for(let e=walker.next();e;e=walker.next()){
      const source=e.entering&&e.node.type==='paragraph'?textSource(e.node):null;
      if(!source?.includes('|'))continue;
      const lines=source.trimEnd().split('\n');
      for(let i=1;i<lines.length;i++){
        const marks=lines[i].includes('|')&&cells(lines[i]);
        if(marks&&marks.every(x=>/^:?-+:?$/.test(x))&&cells(lines[i-1]).length===marks.length){
          found.push([e.node,lines,i-1,marks]);
          break;
        }
      }
    }
    const added=found.map(([paragraph,lines,at,marks])=>{
      const table=new Block('html_block');
      table.literal=this.table(cells(lines[at]),marks,lines.slice(at+2).map(cells),p);
      paragraph.insertAfter(table);
      // Lines before the header stay a paragraph.
      if(at)setSource(paragraph,lines.slice(0,at).join('\n'));
      else paragraph.unlink();
      return [paragraph,table] as const;
    });
    return ()=>{
      for(const [paragraph,table] of added){table.insertBefore(paragraph);table.unlink();}
    };
  }
  private table(heads:string[],marks:string[],data:string[][],p:BlockReader){
    const row=(values:string[],tag:string)=>'<tr>'+heads.map((_,i)=>{
      const cell=new Block('paragraph');
      setSource(cell,values[i]??'');
      const wrapper=new Block('document');wrapper.appendChild(cell);
      this.inlines(wrapper,p);
      const html=this.renderer.render(wrapper).replace(/^<p>|<\/p>\n$/g,'');
      const marker=marks[i];
      const align=marker.startsWith(':')?(marker.endsWith(':')?'center':'left'):marker.endsWith(':')?'right':'';
      return '<'+tag+(align?' style="text-align: '+align+'"':'')+'>'+html+'</'+tag+'>';
    }).join('')+'</tr>';
    return '<table><thead>'+row(heads,'th')+'</thead><tbody>'+data.map(x=>row(x,'td')).join('')+'</tbody></table>';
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
      setSource(block,text);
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
    while(p.doc.firstChild&&!isOpen(p.doc.firstChild)){
      const block=p.doc.firstChild;
      block.unlink();
      const doc=new Block('document');doc.appendChild(block);
      // Resolve definitions in the committed block before consuming its inline text.
      p.definitions(doc);
      if(!doc.firstChild)continue;
      const raw=new Map<Block,string>();
      const walker=doc.walker();
      for(let e=walker.next();e;e=walker.next()){
        const n=e.node;
        const source=textSource(n);
        if(e.entering&&(n.type==='paragraph'||n.type==='heading')&&source!==null)raw.set(n,source);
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
       this.pendingLine.slice(0,4).includes(c.char))return false;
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
      // Split the wrapper once per checkpoint, not once per chunk: repeatedly
      // slicing the previous rope here would flatten an unclosed paragraph.
      if(!this.provisional){
        const previous=this.visible.get(index)!;
        this.provisional=previous.startsWith('<p>')&&previous.endsWith('</p>\n')
          ?{prefix:previous.slice(0,-5),suffix:'</p>\n'}:{prefix:previous,suffix:''};
      }
      this.provisional.prefix+=escapeText(tail);
      const html=this.provisional.prefix+this.provisional.suffix;
      this.extension={index,tail};
      this.visible.set(index,html);this.changes.set(index,html);
      return;
    }
    this.provisional=undefined;
    this.projected=this.sealed;
    this.budget=length>=1024?Math.ceil(length*1.5):1024;
    let index=this.sealed;
    if(!this.ended&&(this.pendingLine||this.openLines.size)){
      const p=new BlockReader(Object.create(this.references));
      for(const line of this.openLines.values())p.incorporateLine(line);
      if(this.pendingLine)p.incorporateLine(this.pendingLine);
      p.close();
      while(p.doc.firstChild){
        const node=p.doc.firstChild;node.unlink();
        const doc=new Block('document');doc.appendChild(node);
        this.record(index++,this.render(doc,p));
      }
    }
    for(let i=this.tailCount-1;i>=index;i--)this.record(i,null);
    this.tailCount=index;
    const tip=this.reader.tip;
    const char=fenceChar(tip);
    if(tip&&tip===this.reader.doc.firstChild&&char&&
       !this.pendingLine.slice(0,4).includes(char)&&!this.ignoreLF){
      const extraLF=!!this.pendingLine;
      const suffix=(extraLF?'\n':'')+'</code></pre>\n';
      const html=this.visible.get(this.sealed);
      if(html?.endsWith(suffix))this.fence={node:tip,char,prefix:html.slice(0,-suffix.length),extraLF};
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
      this.reader.close(false);
      this.seal();
      this.reader.close();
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
