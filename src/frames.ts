export type Framing="ndjson"|"sse";
export type Frame = {kind:"message";value:Record<string,unknown>}|{kind:"done"};

const excluded=new Set(["__proto__","prototype","constructor"]);
export const isSafeKey=(key:string)=>!excluded.has(key);

/** Build only ordinary data objects, bound nesting, never read inherited/accessor values. */
export function safePayload(value:unknown,level=0):unknown {
  if(level>48)throw new Error("Zbyt zagnieżdżona ramka.");
  if(value===null||typeof value==="string"||typeof value==="boolean"||typeof value==="number")return value;
  if(value===undefined)return undefined;
  if(Array.isArray(value)){
    if(value.length>16384)throw new Error("Zbyt duża tablica w ramce.");
    return value.map(v=>safePayload(v,level+1));
  }
  if(typeof value!=="object")throw new Error("Nieprawidłowa ramka danych.");
  const out:Record<string,unknown>={};
  for(const key of Object.keys(value)){
    if(!isSafeKey(key))continue;
    const desc=Object.getOwnPropertyDescriptor(value,key);
    if(!desc||!("value" in desc))continue;
    if(key==="index"&&typeof desc.value==="number"&&(!Number.isInteger(desc.value)||desc.value<0||desc.value>=16384))continue;
    out[key]=safePayload(desc.value,level+1);
  }
  return out;
}

export class ProtocolFrames {
  private text="";
  private sse:string[]=[];
  private sseChars=0;
  private readonly decoder=new TextDecoder("utf-8",{fatal:true});
  private final=false;
  constructor(readonly kind:Framing,private readonly emit:(frame:Frame)=>void,private readonly maxChars=2_000_000,private readonly normalize:(value:unknown)=>unknown=safePayload){}
  get ended(){return this.final;}
  push(bytes:Uint8Array){if(!this.final)this.consume(this.decoder.decode(bytes,{stream:true}),false);}
  finish(){if(!this.final)this.consume(this.decoder.decode(),true);}
  private consume(text:string,ending:boolean){
    const value=this.text+text;
    let pos=0;
    for(let i=0;i<value.length;i++){
      const c=value.charCodeAt(i);
      if(c!==10&&c!==13)continue;
      if(c===13&&i+1===value.length&&!ending)break;
      this.line(value.slice(pos,i));
      if(this.final){this.text="";return;}
      if(c===13&&value.charCodeAt(i+1)===10)i++;
      pos=i+1;
    }
    this.text=value.slice(pos);
    if(this.text.length>this.maxChars)throw new Error("Ramka jest za duża.");
    if(ending){
      if(this.text)this.line(this.text);
      this.text="";
      if(this.kind==="sse"&&!this.final)this.dispatch();
    }
  }
  private line(line:string){
    if(line.length>this.maxChars)throw new Error("Ramka jest za duża.");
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
