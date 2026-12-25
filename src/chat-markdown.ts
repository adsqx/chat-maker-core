import {Node as Block} from './commonmark.js';
import {textSource, setSource} from './commonmark-adapter.js';

/** Chat extension: pair unescaped ~~ in sibling text nodes only. Inline code,
 * URLs, link destinations, attributes and raw HTML are never string-rewritten. */
export function strikethrough(doc:Block) {
  const groups=new Map<Block,Block[]>();
  const walk=doc.walker();
  for(let event=walk.next();event;event=walk.next()){
    const n=event.node;
    if(n.type!=='text'||!n.parent||!n.literal?.includes('~~'))continue;
    const siblings=groups.get(n.parent)??[];
    siblings.push(n);
    groups.set(n.parent,siblings);
  }
  for(const nodes of groups.values()){
    let pending:Block|undefined;
    for(const node of nodes){
      const str=node.literal!;
      let pos=0;
      const add=(value:string)=>{
        const sibling=new Block('text');
        sibling.literal=value;
        node.insertBefore(sibling);
        return sibling;
      };
      for(const token of str.matchAll(/(?<!~)~~(?!~)/g)){
        const index=token.index;
        const opening=!pending;
        const adjacent=opening?str[index+2]:str[index-1];
        if(adjacent&&/\s/.test(adjacent))continue;
        if(index>pos)add(str.slice(pos,index));
        if(!pending)pending=add('~~');
        else{
          const start=new Block('html_inline'),end=new Block('html_inline');
          start.literal='<del>';end.literal='</del>';
          pending.insertBefore(start);pending.unlink();pending=undefined;
          node.insertBefore(end);
        }
        pos=index+2;
      }
      if(pos){
        if(pos<str.length)add(str.slice(pos));
        node.unlink();
      }
    }
  }
}

/** GFM task markers. Read from the block source, so a later re-render sees them again.
 * Returns the items to mark once inlines are parsed. */
export function taskMarkers(doc:Block){
  const found:[Block,boolean][]=[];
  const walk=doc.walker();
  for(let event=walk.next();event;event=walk.next()){
    const paragraph=event.node.firstChild;
    if(!event.entering||event.node.type!=='item'||paragraph?.type!=='paragraph')continue;
    const source=textSource(paragraph), marker=source&&/^\[([ xX])\][ \t\n]+(?=\S)/.exec(source);
    if(!marker)continue;
    setSource(paragraph,source!.slice(marker[0].length));
    found.push([paragraph,marker[1]!==' ']);
  }
  return ()=>{
    for(const [paragraph,checked] of found){
      const box=new Block('html_inline');
      box.literal='<input '+(checked?'checked="" ':'')+'disabled="" type="checkbox"> ';
      paragraph.prependChild(box);
    }
  };
}

/** GFM extended autolinks for bare `https://`, `http://` and `www.` addresses. */
export function autolinks(doc:Block){
  const parents=new Set<Block>();
  const walk=doc.walker();
  for(let event=walk.next();event;event=walk.next()){
    const n=event.node;
    if(n.type==='text'&&n.parent&&/www|http/i.test(n.literal??''))parents.add(n.parent);
  }
  for(const parent of parents){
    let inside=false;
    for(let n:Block|null=parent;n;n=n.parent)if(n.type==='link'||n.type==='image')inside=true;
    if(inside)continue;
    let anchor=false;
    for(let node=parent.firstChild;node;){
      if(node.type==='html_inline')anchor=/^<a[\s>]/i.test(node.literal!)||anchor&&!/^<\/a/i.test(node.literal!);
      if(node.type!=='text'){node=node.next;continue;}
      // Underscores and brackets split one address into several text nodes.
      while(node.next?.type==='text'){node.literal+=node.next.literal!;node.next.unlink();}
      const next:Block|null=node.next;
      if(!anchor)link(node);
      node=next;
    }
  }
}
function link(node:Block){
  const source=node.literal!;
  let done=0;
  const text=(value:string)=>{
    const part=new Block('text');
    part.literal=value;
    return part;
  };
  for(const match of source.matchAll(/(?<![^\s*_~(])(?:https?:\/\/|www\.)[^\s<]+/gi)){
    let url=match[0];
    let open=url.split('(').length-url.split(')').length;
    for(;;){
      const last=url.at(-1)!;
      if(last===')'&&open<0){open++;url=url.slice(0,-1);}
      else if('?!.,:*_~\'"'.includes(last))url=url.slice(0,-1);
      else if(last===';')url=url.replace(/(&[a-z0-9]+)?;$/i,'');
      else break;
    }
    if(!/^(?:https?:\/\/[^/?#]|www\.[^/?#.]+\.)/i.test(url))continue;
    if(match.index>done)node.insertBefore(text(source.slice(done,match.index)));
    const anchor=new Block('link');
    anchor.destination=(url[0]==='w'||url[0]==='W'?'https://':'')+url;
    anchor.title='';
    anchor.appendChild(text(url));
    node.insertBefore(anchor);
    done=match.index+url.length;
  }
  if(!done)return;
  if(done<source.length)node.insertBefore(text(source.slice(done)));
  node.unlink();
}
