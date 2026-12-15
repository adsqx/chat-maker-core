/** CSS Custom Highlight leaves real text and markup intact. Track one range per
 * changed article for only the latest visible packet, never the whole stream. */
const name='adsq-chat-new';
export function createHighlight(doc:Document,duration:number){
  const view=doc.defaultView;
  if(!duration||!view||!view.CSS?.highlights||!view.Highlight||!view.StaticRange||
     view.matchMedia('(prefers-reduced-motion: reduce)').matches)return;
  const registry=view.CSS.highlights;
  const spans=new Map<HTMLElement,{first:Text;last:Text;offset:number}>();
  let current:Highlight|undefined;
  const ranges:StaticRange[]=[];
  let timer:ReturnType<typeof setTimeout>|undefined;
  const clear=()=>{
    clearTimeout(timer);timer=undefined;
    if(current){
      for(const range of ranges)current.delete(range);
      if(!current.size&&registry.get(name)===current)registry.delete(name);
    }
    ranges.length=0;current=undefined;
  };
  return {
    add(root:HTMLElement,text:Text,offset=0){
      const span=spans.get(root);
      if(span&&root.contains(span.first))span.last=text;
      else spans.set(root,{first:text,last:text,offset});
    },
    flush(){
      if(!spans.size)return;
      clear();
      current=registry.get(name)??new view.Highlight();
      if(!registry.has(name))registry.set(name,current);
      for(const [root,{first,last,offset}] of spans){
        if(!root.contains(first)||!root.contains(last)||offset>first.length)continue;
        const range=new view.StaticRange({startContainer:first,startOffset:offset,endContainer:last,endOffset:last.length});
        ranges.push(range);current.add(range);
      }
      spans.clear();
      timer=setTimeout(clear,duration);
    },
    dispose(){spans.clear();clear();}
  };
}
