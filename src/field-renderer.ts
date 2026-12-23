import {FieldCodec, fieldText} from './render-field.js';
import {SafeDomOps} from './safe-markup.js';
import {pickPath} from './path-utils.js';
import {plainData} from './data-boundary.js';

const containers = new Set(['article','aside','blockquote','dd','div','dt','figcaption','footer','header','li','main','p','section','span','td','th']);
export function messageFieldTag(value: string | undefined): string {
  return typeof value === 'string' && containers.has(value.toLowerCase()) ? value.toLowerCase() : 'div';
}

/** Incremental content writer; no host or codec interprets an untrusted HTML string as DOM. */
export class FieldRenderer {
  private readonly codec=new FieldCodec();
  private readonly dom: SafeDomOps;
  private path?:string;

  constructor(host: HTMLElement) {
    if (host.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !containers.has(host.localName)) {
      throw new TypeError('MessageField requires a safe HTML container');
    }
    this.dom = new SafeDomOps(host);
  }
  reset(): void { this.path=undefined;this.dom.applyPatch(this.codec.reset()); }

  /** A dynamic selector change is an explicit switch, including to a missing field. */
  project(message:unknown,path:string,complete=false):void {
    this.projectValue(pickPath(message,path),path,complete);
  }
  projectValue(content:unknown,path:string,complete=false):void {
    if(this.path!==undefined&&this.path!==path)this.reset();
    this.path=path;
    // project() receives a whole row. A missing value on a replacement
    // must clear the prior selection even when the row key is unchanged.
    this.update(content??'',complete);
  }
  update(content:unknown,complete=false):void {
    if(content==null){if(complete)this.dom.applyPatch(this.codec.finish());return;}
    this.dom.applyPatch(this.codec.write(fieldText(typeof content==='object'?plainData(content):content,true),'snapshot',complete));
  }
}
