import type {StreamHistoryPort,StreamController,CompletedMessage} from './types.js';
/**
 * Embed a live stream inside a projected ChatMaker template. After a successful EOF,
 * move the existing allowlisted articles into the history slots (never parse a second time).
 * Port callbacks may be async; stale callbacks never move fresh DOM into old rows.
 */
export function connectChatHistory(stream:StreamController,live:()=>HTMLElement,port:StreamHistoryPort):StreamController{
  let run=0,ended=false;
  function check(id:number){if(ended||id!==run)throw new DOMException('Cancelled','AbortError');}
  return {
    async start(request,onComplete){
      if(ended)throw Error('Disposed bridge');
      const id=++run;
      stream.cancel();
      const snapshot={...request};
      await port.begin();check(id);
      let rows:CompletedMessage[]=[];
      await stream.start(snapshot,items=>{rows=items;});check(id);
      const nodes=Array.from(live().children);
      if(nodes.length!==rows.length)throw Error('Unexpected stream projection');
      const slots=await port.commit(rows);check(id);
      if(slots.length!==rows.length||new Set(slots).size!==rows.length)throw Error('Expected one history slot per message');
      const reserved=new Set<Element>([...slots,...nodes]);
      for(const slot of slots){
        if(slot.localName!=='div'||slot.namespaceURI!=='http://www.w3.org/1999/xhtml')throw Error('Expected an HTML div for each message');
        for(let parent=slot.parentElement;parent;parent=parent.parentElement){
          if(reserved.has(parent))throw Error('Nested history slot');
        }
      }
      slots.forEach((slot,index)=>slot.replaceChildren(nodes[index]));
      onComplete?.(rows);
    },
    cancel(){run++;stream.cancel();},
    dispose(){ended=true;run++;stream.dispose();}
  };
}
