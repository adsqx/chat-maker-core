export type HtmlAtom =
  | { type: 'open'; tagName: string; ns?: string; attrs?: Record<string, string>; style?: Record<string, string>; classes?: string[] }
  | { type: 'close'; tagName: string }
  | { type: 'text'; content: string };

/** A revision is local to one top-level block. Null removes an obsolete tail. */
export type HtmlOp=HtmlAtom
  | {type:'block';index:number;ops:HtmlAtom[]|null}
  | {type:'tail';index:number;content:string}
  | {type:'append';index:number;content:string;beforeLF?:boolean};
