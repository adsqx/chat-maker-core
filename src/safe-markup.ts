import type {HtmlOp} from "./html-ops.types.js";
const tags=new Set("a b blockquote br caption code dd del div dl dt em h1 h2 h3 h4 h5 h6 hr i li ol p pre s small span strong sub sup table tbody td th thead tr u ul".split(" "));
const named:Record<string,string>={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:"\u00a0"};
function decodeEntities(value:string){
  return value.replace(/&(#x[a-f0-9]+|#\d+|[a-z]+);/gi,(m,entity)=>{
    if(entity[0]!=="#"){const key=entity.toLowerCase();return Object.hasOwn(named,key)?named[key]:m;}
    const hex=entity[1].toLowerCase()==="x";
    const cp=parseInt(entity.slice(hex?2:1),hex?16:10);
    return cp>0&&cp<=0x10ffff&&!(cp>=0xd800&&cp<=0xdfff)?String.fromCodePoint(cp):"\ufffd";
  });
}
export function allowedHref(value:string){
  const decoded=decodeEntities(value).trim();
  if(!decoded||/[\u0000-\u0020\u007f\\]/.test(decoded)||decoded.startsWith("//"))return null;
  try {
    const target=new URL(decoded,"https://relative.invalid");
    if(target.protocol!=="https:"||!/^https:\/\//i.test(decoded)||target.username||target.password)return null;
    return decoded;
  } catch {return null;}
}
/** DOM writer for provider-rendered ops. No HTML injection or arbitrary executable elements/attributes. */
export class SafeDomOps{
  private readonly stack:{tag:string;node:HTMLElement}[]=[];
  private textTail="";
  constructor(private readonly root:HTMLElement,private readonly onText?:(root:HTMLElement,text:Text,startOffset?:number)=>void,private readonly joinText=true){}
  private appendText(value:string){
    const previous=this.node().lastChild;
    if(this.joinText&&!this.onText&&previous?.nodeType===3&&(previous as Text).length+value.length<=4096){
      (previous as Text).appendData(value);return;
    }
    const text=this.root.ownerDocument.createTextNode(value);
    this.node().append(text);this.onText?.(this.root,text);
  }
  reset(){this.stack.length=0;this.textTail="";this.root.replaceChildren();}
  finish(){if(this.textTail){this.appendText(this.textTail);this.textTail="";}}
  private node(){return this.stack.at(-1)?.node??this.root;}
  private text(text:string){
    const joined=this.textTail+text;
    const pending=/&(?:#x[a-f0-9]{0,8}|#\d{0,8}|[a-z]{0,10})?$/i.exec(joined);
    this.textTail=pending?.[0]??"";
    const visible=decodeEntities(pending?joined.slice(0,pending.index):joined);
    if(visible)this.appendText(visible);
  }
  applyPatch(patch:{reset?:boolean;ops?:readonly HtmlOp[];complete?:boolean}){
    if(patch.reset)this.reset();
    if(patch.ops?.length)this.applyOps(patch.ops);
    if(patch.complete)this.finish();
  }
  private announce(node:Node){
    if(!this.onText)return;
    if(node.nodeType===3){this.onText(this.root,node as Text);return;}
    const walk=this.root.ownerDocument.createTreeWalker(node,4);
    for(let text=walk.nextNode();text;text=walk.nextNode())this.onText(this.root,text as Text);
  }
  /** The draft contains only sanitized DOM created by the same atom writer.
   * Keep matching elements and text nodes alive, including the open paragraph. */
  private sync(real:HTMLElement,draft:HTMLElement){
    // Controls added by the host (copy buttons, previews) are not part of the answer.
    const own=(node:ChildNode|null)=>{
      while(node&&node.nodeType===1&&(node as Element).hasAttribute('data-chat-ui'))node=node.nextSibling;
      return node;
    };
    let before=own(real.firstChild);
    for(let child=draft.firstChild;child;){
      const next:ChildNode|null=child.nextSibling;
      const after:ChildNode|null=own(before?.nextSibling??null);
      if(!before||before.nodeName!==child.nodeName){
        if(before)before.replaceWith(child);else real.append(child);
        this.announce(child);
      }else if(child.nodeType===3){
        const text=before as Text;
        const value=(child as Text).data;
        const original=text.data;
        if(original!==value){
          let at=0;
          while(at<original.length&&at<value.length&&original[at]===value[at])at++;
          if(at===text.length)text.appendData(value.slice(at));
          else text.replaceData(at,text.length-at,value.slice(at));
          if(value.length>at)this.onText?.(this.root,text,at);
        }
      }else{
        const live=before as HTMLElement,source=child as HTMLElement;
        for(const name of live.getAttributeNames())if(!source.hasAttribute(name))live.removeAttribute(name);
        for(const name of source.getAttributeNames()){
          const value=source.getAttribute(name)!;
          if(live.getAttribute(name)!==value)live.setAttribute(name,value);
        }
        this.sync(live,source);
      }
      before=after;
      child=next;
    }
    while(before){const next=own(before.nextSibling);before.remove();before=next;}
  }
  private revise(op:Extract<HtmlOp,{type:'block'|'append'|'tail'}>){
    const block=this.root.children.item(op.index) as HTMLElement|null;
    if(op.type==='tail'){
      if(!block)return;
      const container=block.lastChild?.nodeName==='P'?block.lastChild:block;
      const last=container.lastChild;
      if(last?.nodeType===3){
        const text=last as Text, at=text.length;
        text.appendData(op.content);this.onText?.(this.root,text,at);
      }else{
        const text=this.root.ownerDocument.createTextNode(op.content);
        container.appendChild(text);this.onText?.(this.root,text);
      }
      return;
    }
    if(op.type==='append'){
      let node:Node|null=block;
      while(node?.lastChild){
        node=node.lastChild;
        while(node.nodeType===1&&(node as Element).hasAttribute('data-chat-ui')&&node.previousSibling)node=node.previousSibling;
        // List and quote containers have serializer LF nodes after their children.
        if(node.nodeType===3&&node.nodeValue==='\n'&&node.previousSibling)node=node.previousSibling;
      }
      if(node?.nodeType===3){
        const text=node as Text;
        const at=op.beforeLF?Math.max(0,text.length-1):text.length;
        if(op.beforeLF)text.insertData(at,op.content);else text.appendData(op.content);
        this.onText?.(this.root,text,at);
      }else if(node) {
        const text=this.root.ownerDocument.createTextNode(op.content);
        node.appendChild(text);this.onText?.(this.root,text);
      }
      return;
    }
    if(!op.ops){block?.remove();return;}
    const draft=this.root.ownerDocument.createElement('div');
    draft.setAttribute('data-chat-block','');
    const writer=new SafeDomOps(draft);
    writer.applyOps(op.ops);writer.finish();
    if(block)this.sync(block,draft);
    else{this.root.append(draft);this.announce(draft);}
  }
  applyOps(ops:readonly HtmlOp[]){
    for(const op of ops){
      if(op.type==="block"||op.type==="append"||op.type==="tail"){this.revise(op);continue;}
      if(op.type==="text"){this.text(op.content);continue;}
      const tag=op.tagName.toLowerCase();
      // Task list markers: the only input, always inert.
      if(tag==='input'&&op.type==='open'&&op.attrs?.type==='checkbox'&&!op.ns){
        this.finish();
        const box=this.root.ownerDocument.createElement('input');
        box.type='checkbox';box.disabled=true;
        if('checked' in op.attrs)box.setAttribute('checked','');
        this.node().append(box);
        continue;
      }
      if(!tags.has(tag))continue;
      this.finish();
      if(op.type==="close"){
        if(this.stack.at(-1)?.tag===tag)this.stack.pop();
        continue;
      }
      if(op.ns||this.stack.length>=96)continue;
      const element=this.root.ownerDocument.createElement(tag);
      const attrs=op.attrs??{};
      if(tag==="a"&&typeof attrs.href==="string"){
        const href=allowedHref(attrs.href);if(href)element.setAttribute("href",href);
      }
      if(typeof attrs.title==="string")element.title=decodeEntities(attrs.title).slice(0,512);
      for(const field of ["colspan","rowspan","start"]){
        if(field==="start"?tag==="ol"&&/^\d{1,9}$/.test(attrs.start??""):(tag==="td"||tag==="th")&&/^\d{1,3}$/.test(attrs[field]??""))element.setAttribute(field,attrs[field]);
      }
      if(tag==="code")for(const klass of op.classes??[])if(/^language-[a-z0-9_+-]{1,24}$/i.test(klass))element.classList.add(klass);
      const align=op.style?.["text-align"];
      if((tag==="td"||tag==="th")&&align&&["left","center","right"].includes(align))element.style.textAlign=align;
      this.node().append(element);
      if(tag!=="br"&&tag!=="hr")this.stack.push({tag,node:element});
    }
  }
}
