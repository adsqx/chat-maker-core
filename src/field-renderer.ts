import { MarkdownStreamParser } from './parser.js';
import { HtmlStreamParser } from './html-stream-parser.js';
import { SafeDomOps } from './safe-markup.js';
import { plainData } from './data-boundary.js';

const containers = new Set(['article','aside','blockquote','dd','div','dt','figcaption','footer','header','li','main','p','section','span','td','th']);
export function messageFieldTag(value: string | undefined): string {
  return typeof value === 'string' && containers.has(value.toLowerCase()) ? value.toLowerCase() : 'div';
}

/** Incremental content writer; no host or codec interprets an untrusted HTML string as DOM. */
export class FieldRenderer {
  private markdown = MarkdownStreamParser.forStreaming();
  private tokenizer = new HtmlStreamParser();
  private readonly dom: SafeDomOps;
  private previous = '';
  private complete = false;

  constructor(host: HTMLElement) {
    if (host.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !containers.has(host.localName)) {
      throw new TypeError('MessageField requires a safe HTML container');
    }
    this.dom = new SafeDomOps(host);
  }
  reset(): void {
    this.markdown = MarkdownStreamParser.forStreaming();
    this.tokenizer = new HtmlStreamParser();
    this.dom.reset();
    this.previous = '';
    this.complete = false;
  }
  update(content: unknown, complete = false): void {
    if (content === null || content === undefined) { if (complete) this.flush(); return; }
    const data = plainData(content);
    const next = typeof data === 'string' ? data : Array.isArray(data) ? data.filter(v => typeof v === 'string').join('') : data === undefined ? '' : JSON.stringify(data, null, 2);
    if (!next.startsWith(this.previous) || (this.complete && (next !== this.previous || !complete))) this.reset();
    const delta = next.slice(this.previous.length);
    this.previous = next;
    if (delta) this.dom.applyOps(this.tokenizer.parseChunk(this.markdown.addChunk(delta).output));
    if (complete) this.flush();
  }
  private flush(): void {
    if (this.complete) return;
    this.dom.applyOps(this.tokenizer.parseChunk(this.markdown.flush().output));
    this.dom.applyOps(this.tokenizer.finish());
    this.dom.finish();
    this.complete = true;
  }
}
