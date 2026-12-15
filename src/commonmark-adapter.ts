import {Parser, Node as Block} from 'commonmark';

// Only this boundary relies on commonmark.js 0.31.2's internal cursor and
// block fields. The public parse() function cannot accept a line at a time.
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

/** Fail clearly if a bundler overrides the pinned parser with an incompatible build. */
export function checkCursor(value:unknown):asserts value is Cursor {
  const p=value as Partial<Cursor>|null;
  const doc=p?.doc as RawBlock|undefined;
  if(!p||!doc||doc.type!=='document'||doc._open!==true||!('_string_content' in doc)||
    !('_isFenced' in doc)||!('_fenceOffset' in doc)||!('_fenceChar' in doc)||
    typeof p.incorporateLine!=='function'||typeof p.finalize!=='function'||
    typeof p.processInlines!=='function'||typeof p.blocks?.document?.finalize!=='function'||p.lineNumber!==0){
    throw Error('Unsupported CommonMark cursor. Install commonmark@0.31.2 and rebuild the Worker.');
  }
}

export function textSource(node:Block){return (node as RawBlock)._string_content;}
export function setSource(node:Block,text:string){(node as RawBlock)._string_content=text;}
export function isOpen(node:Block){return (node as RawBlock)._open;}
export function fenceChar(node:Block|null){
  const block=node as RawBlock|null;
  return block?._isFenced&&block._fenceOffset===0?block._fenceChar:undefined;
}

export class BlockReader {
  private readonly cursor:Cursor;
  constructor(refs:Record<string,unknown>){
    const reader:unknown=new Parser();
    checkCursor(reader);
    reader.tip=reader.oldtip=reader.lastMatchedContainer=reader.doc;
    reader.refmap=refs;
    this.cursor=reader;
  }
  get doc(){return this.cursor.doc;}
  get tip(){return this.cursor.tip;}
  get lineNumber(){return this.cursor.lineNumber;}
  incorporateLine(text:string){this.cursor.incorporateLine(text);}
  processInlines(document:Block){this.cursor.processInlines(document);}
  definitions(document:Block){this.cursor.blocks.document.finalize(this.cursor,document);}
  close(includeDocument=true){
    const p=this.cursor;
    while(p.tip&&(includeDocument||p.tip!==p.doc))p.finalize(p.tip,p.lineNumber);
  }
}
