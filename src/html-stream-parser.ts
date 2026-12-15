import type {HtmlAtom} from './html-ops.types.js';

const voids=new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
function attributes(tag:string){
  const attrs:Record<string,string>=Object.create(null),style:Record<string,string>=Object.create(null);
  const classes:string[]=[];
  // The actual DOM sink independently restricts tags, classes, URLs and style.
  const quoted=/\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for(const match of tag.matchAll(quoted)){
    const name=match[1].toLowerCase(),value=match[2]??match[3];
    if(name.startsWith('on')||['__proto__','prototype','constructor'].includes(name))continue;
    if((name==='href'||name==='src')&&/^\s*javascript:/i.test(value))continue;
    if(name==='class'){
      for(const token of value.split(/\s+/))if(token)classes.push(token);
    }else if(name==='style'){
      for(const item of value.split(';')){
        const sep=item.indexOf(':');
        if(sep>0)style[item.slice(0,sep).trim()]=item.slice(sep+1).trim();
      }
    }else attrs[name]=value;
  }
  return {attrs:Object.keys(attrs).length?attrs:undefined,style:Object.keys(style).length?style:undefined,classes:classes.length?classes:undefined};
}

/** Incremental structural tokenizer. Does not rescan a pending token per chunk,
 * mistake a quoted '>' for the end of a tag, or treat <1> as a DOM tag. */
export class HtmlStreamParser {
  private tag='';
  private quote='';
  private svgDepth=0;
  parseChunk(input:string):HtmlAtom[]{
    const ops:HtmlAtom[]=[];
    for(let i=0;i<input.length;){
      if(!this.tag){
        const open=input.indexOf('<',i);
        if(open<0){ops.push({type:'text',content:input.slice(i)});break;}
        if(open>i)ops.push({type:'text',content:input.slice(i,open)});
        this.tag='<';i=open+1;continue;
      }
      const c=input[i++];
      if(this.tag.length===1&&!/[a-zA-Z/!]/.test(c)){
        ops.push({type:'text',content:'<'});this.tag='';i--;continue;
      }
      if(!this.quote&&c==='<'){
        ops.push({type:'text',content:this.tag});this.tag='<';continue;
      }
      this.tag+=c;
      if(this.tag.length>65536){
        ops.push({type:'text',content:this.tag});this.tag=this.quote='';continue;
      }
      if(this.quote){if(c===this.quote)this.quote='';continue;}
      if(c==='"'||c==="'"){this.quote=c;continue;}
      if(c==='>'){this.emit(this.tag,ops);this.tag='';}
    }
    return ops;
  }
  private emit(tag:string,ops:HtmlAtom[]){
    if(tag.startsWith('<!'))return;
    const token=/^<(\/)?([a-z][a-z0-9-]*)(?=[\s/>])/i.exec(tag);
    if(!token){ops.push({type:'text',content:tag});return;}
    const tagName=token[2].toLowerCase();
    if(tagName==='script')return;
    if(token[1]){
      if(tagName==='svg'&&this.svgDepth)this.svgDepth--;
      ops.push({type:'close',tagName});return;
    }
    const closed=voids.has(tagName)||tag.endsWith('/>');
    const ns=this.svgDepth||tagName==='svg'?'svg':undefined;
    if(tagName==='svg'&&!closed)this.svgDepth++;
    ops.push({type:'open',tagName,ns,...attributes(tag)});
    if(closed)ops.push({type:'close',tagName});
  }
  finish():HtmlAtom[]{
    const content=this.tag;this.reset();
    return content?[{type:'text',content}]:[];
  }
  reset(){this.tag='';this.quote='';this.svgDepth=0;}
}
