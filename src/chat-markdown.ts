import {Node as Block} from './commonmark.js';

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
