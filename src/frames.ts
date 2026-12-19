import {plainData} from './data-boundary.js';
export type Framing="ndjson"|"sse";
export type Frame = {kind:"message";value:Record<string,unknown>}|{kind:"done"};

const excluded=new Set(["__proto__","prototype","constructor"]);
export const isSafeKey=(key:string)=>!excluded.has(key);

/** Build only ordinary data objects, bound nesting, never read inherited/accessor values. */
export function safePayload(value:unknown):unknown {
  return plainData(value);
}

export class ProtocolFrames {
  private readonly fragments:string[]=[];
  private readonly blocks:string[]=[];
  private pendingChars=0;
  private pendingCR=false;
  private sse:string[]=[];
  private sseChars=0;
  private readonly decoder=new TextDecoder("utf-8",{fatal:true});
  private final=false;
  constructor(readonly kind:Framing,private readonly emit:(frame:Frame)=>void,private readonly maxChars=2_000_000,private readonly normalize:(value:unknown)=>unknown=safePayload){}
  get ended(){return this.final;}
  push(bytes:Uint8Array){if(!this.final)this.consume(this.decoder.decode(bytes,{stream:true}),false);}
  finish(){if(!this.final)this.consume(this.decoder.decode(),true);}
  private consume(text:string,ending:boolean){
    let pos=0;
    // A CR at the end of one decode may still be followed by LF. Wait for a
    // nonempty decode or EOF without letting that terminator into the line.
    if(this.pendingCR){
      if(!text.length&&!ending)return;
      this.pendingCR=false;
      this.completeLine("");
      if(this.final)return;
      if(text.charCodeAt(0)===10)pos=1;
    }
    for(let i=pos;i<text.length;i++){
      const c=text.charCodeAt(i);
      if(c!==10&&c!==13)continue;
      const fragment=text.slice(pos,i);
      if(c===13&&i+1===text.length&&!ending){
        this.appendFragment(fragment);
        this.pendingCR=true;
        return;
      }
      this.completeLine(fragment);
      if(this.final)return;
      if(c===13&&text.charCodeAt(i+1)===10)i++;
      pos=i+1;
    }
    const tail=text.slice(pos);
    if(!ending){this.appendFragment(tail);return;}
    if(tail||this.pendingChars)this.completeLine(tail);
    if(this.kind==="sse"&&!this.final)this.dispatch();
  }
  private appendFragment(fragment:string){
    if(!fragment)return;
    this.checkSize(this.pendingChars+fragment.length);
    this.pendingChars+=fragment.length;
    this.fragments.push(fragment);
    // Compact small chunks in fixed groups. No earlier block is scanned or
    // copied until the complete line is materialized.
    if(this.fragments.length===256){
      this.blocks.push(this.fragments.join(""));
      this.fragments.length=0;
    }
  }
  private completeLine(suffix:string){
    this.checkSize(this.pendingChars+suffix.length);
    let line=suffix;
    if(this.pendingChars){
      if(suffix)this.fragments.push(suffix);
      if(this.blocks.length){
        if(this.fragments.length)this.blocks.push(this.fragments.join(""));
        line=this.blocks.join("");
      }else line=this.fragments.join("");
      this.pendingChars=this.blocks.length=this.fragments.length=0;
    }
    this.line(line);
  }
  private checkSize(chars:number){
    if(chars>this.maxChars)throw new Error("Ramka jest za duża.");
  }
  private line(line:string){
    if(this.kind==="ndjson"){
      if(line.trim())this.payload(line);
    }else if(!line){
      this.dispatch();
    }else if(line==="data"||line.startsWith("data:")){
      const data=line==="data"?"":line.slice(line[5]===" "?6:5);
      this.sseChars+=data.length+1;
      if(this.sseChars>this.maxChars)throw new Error("Ramka jest za duża.");
      this.sse.push(data);
    }
  }
  private dispatch(){
    if(!this.sse.length)return;
    const value=this.sse.join("\n");
    this.sse=[];this.sseChars=0;
    if(value)this.payload(value);
  }
  private payload(raw:string){
    if(raw.trim()==="[DONE]"){
      this.final=true;this.emit({kind:"done"});return;
    }
    let decoded:unknown;
    try{decoded=JSON.parse(raw);}
    catch{
      // SSE providers may send text fragments as well as a JSON object.
      // JSON-shaped frames are validated rather than displayed as prose.
      if(this.kind==="sse"&&!/^[\s]*[\[{]/.test(raw))decoded={content:raw,type:"text"};
      else throw new Error("Nieprawidłowa ramka JSON.");
    }
    if(!decoded||typeof decoded!=="object"||Array.isArray(decoded))throw new Error("Ramka nie jest obiektem.");
    this.emit({kind:"message",value:this.normalize(decoded) as Record<string,unknown>});
  }
}
