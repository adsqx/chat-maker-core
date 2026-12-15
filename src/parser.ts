type LegendVariant = { mark_start: string | null; mark_stop: string | null };
type LegendEntry = {
  type: string;
  variants: LegendVariant[];
  scope: 'inline' | 'block-line' | 'block-multiline' | 'block-or-inline';
  start_html?: string;
  stop_html?: string;
  container_start_html?: string;
  container_stop_html?: string;
  notes?: string;
};

type FlatLegend = {
  type: string;
  scope: LegendEntry['scope'];
  mark_start: string | null;
  mark_stop: string | null;
  start_html?: string;
  stop_html?: string;
  container_start_html?: string;
  container_stop_html?: string;
  notes?: string;
};

type TableState = {
  open: boolean; headerPending: string[] | null; emittedHead: boolean; inBody: boolean;
  headerSource: string; aligns?: ('left' | 'center' | 'right' | null)[];
};
export type MarkdownDelta = { output: string; pending: string | null };
export type MarkdownOutputStream = { addChunk(chunk: string): MarkdownDelta; flush(): MarkdownDelta };
export type AddChunkResult = MarkdownDelta & { state: ReturnType<MarkdownStreamParser['snapshot']> };

export class MarkdownStreamParser {
  private legend: FlatLegend[];
  private tags: Map<string, { start: string; stop: string; containerStart?: string; containerStop?: string }>;
  private pending = '';
  private lastCharWasNewline = true;
  private stack: { type: string; stop: string }[] = [];
  private lineBlock: { type: string } | null = null;
  private output = '';
  private listStack: { kind: 'ul' | 'ol'; indent: number; liOpen: boolean }[] = [];
  private inBlockquote: boolean = false;
  private currentTable: TableState | null = null;
  private inlineTokens: { token: string; type: string }[];
  private previousSource = '';
  private standardLexing: boolean;
  private special = /[!\[<\n*~_\x60-]/g;
  private inlineStarts: Set<string>;
  private htmlListStack: { type: 'ul' | 'ol'; liOpen: boolean }[] = [];
  private htmlLiStack: { text: string; hadChildList: boolean }[] = [];
  private htmlHoldLi: { depth: number; text: string; hadChild: boolean } | null = null;
  // Track fenced code blocks (```) to bypass markdown parsing inside them
  private inCodeFence: boolean = false;
  // Track nesting of raw HTML blocks to avoid inline markdown inside them
  private htmlStack: string[] = [];
  private inlineHtmlTags = new Set(['u', 'em', 'strong', 'b', 'i', 'span', 'code']);

  constructor(legend?: FlatLegend[]) {
    this.standardLexing = legend === undefined;
    this.legend = legend ?? MarkdownStreamParser.expandLegend(MarkdownStreamParser.MARKDOWN_LEGEND);

    this.tags = new Map();
    for (const m of this.legend) {
      if (!this.tags.has(m.type)) {
        this.tags.set(m.type, {
          start: m.start_html || '',
          stop: m.stop_html || '',
          containerStart: m.container_start_html,
          containerStop: m.container_stop_html
        });
      }
    }

    const inlineAllowed = new Set(['emphasis', 'strong', 'strong_emphasis', 'delete', 'inline_code']);
    const tokenSet = new Map<string, string>();
    for (const m of this.legend) {
      if (m.scope === 'inline' && inlineAllowed.has(m.type) && m.mark_start && m.mark_stop && m.mark_start === m.mark_stop) {
        if (!tokenSet.has(m.mark_start)) tokenSet.set(m.mark_start, m.type);
      }
    }
    this.inlineTokens = Array.from(tokenSet.entries())
      .map(([token, type]) => ({ token, type }))
      .sort((a, b) => b.token.length - a.token.length);

    this.inlineStarts = new Set(this.inlineTokens.map(x => x.token[0]));
    for (const token of this.inlineStarts) if (!'*~_\x60'.includes(token)) this.standardLexing = false;
  }

  static MARKDOWN_LEGEND: LegendEntry[] = [
    { type: 'emphasis', variants: [{ mark_start: '*', mark_stop: '*' }, { mark_start: '_', mark_stop: '_' }], scope: 'inline', start_html: '<em>', stop_html: '</em>' },
    { type: 'strong', variants: [{ mark_start: '**', mark_stop: '**' }, { mark_start: '__', mark_stop: '__' }], scope: 'inline', start_html: '<strong>', stop_html: '</strong>' },
    { type: 'strong_emphasis', variants: [{ mark_start: '***', mark_stop: '***' }, { mark_start: '___', mark_stop: '___' }], scope: 'inline', start_html: '<strong><em>', stop_html: '</em></strong>' },
    { type: 'delete', variants: [{ mark_start: '~~', mark_stop: '~~' }], scope: 'inline', start_html: '<del>', stop_html: '</del>' },
    { type: 'inline_code', variants: [{ mark_start: '`', mark_stop: '`' }], scope: 'inline', start_html: '<code>', stop_html: '</code>' },
    {
      type: 'heading_atx', variants: [
        { mark_start: '###### ', mark_stop: '\n' }, { mark_start: '##### ', mark_stop: '\n' }, { mark_start: '#### ', mark_stop: '\n' },
        { mark_start: '### ', mark_stop: '\n' }, { mark_start: '## ', mark_stop: '\n' }, { mark_start: '# ', mark_stop: '\n' }
      ], scope: 'block-line'
    },
    { type: 'h1', variants: [], scope: 'block-line', start_html: '<h1>', stop_html: '</h1>' },
    { type: 'h2', variants: [], scope: 'block-line', start_html: '<h2>', stop_html: '</h2>' },
    { type: 'h3', variants: [], scope: 'block-line', start_html: '<h3>', stop_html: '</h3>' },
    { type: 'h4', variants: [], scope: 'block-line', start_html: '<h4>', stop_html: '</h4>' },
    { type: 'h5', variants: [], scope: 'block-line', start_html: '<h5>', stop_html: '</h5>' },
    { type: 'h6', variants: [], scope: 'block-line', start_html: '<h6>', stop_html: '</h6>' },
    { type: 'blockquote', variants: [{ mark_start: '> ', mark_stop: '\n' }], scope: 'block-line', start_html: '<blockquote>', stop_html: '</blockquote>' },
    { type: 'list_unordered', variants: [{ mark_start: '- ', mark_stop: '\n' }, { mark_start: '* ', mark_stop: '\n' }, { mark_start: '+ ', mark_stop: '\n' }], scope: 'block-line', start_html: '<li>', stop_html: '</li>', container_start_html: '<ul>', container_stop_html: '</ul>' },
    { type: 'list_ordered', variants: [{ mark_start: '1. ', mark_stop: '\n' }, { mark_start: '1) ', mark_stop: '\n' }], scope: 'block-line', start_html: '<li>', stop_html: '</li>', container_start_html: '<ol>', container_stop_html: '</ol>' },
    { type: 'list_item_ul', variants: [], scope: 'block-line', start_html: '<li>', stop_html: '</li>' },
    { type: 'list_item_ol', variants: [], scope: 'block-line', start_html: '<li>', stop_html: '</li>' },
    { type: 'table', variants: [], scope: 'block-multiline', start_html: '<table>', stop_html: '</table>' },
    { type: 'thead', variants: [], scope: 'block-multiline', start_html: '<thead>', stop_html: '</thead>' },
    { type: 'tbody', variants: [], scope: 'block-multiline', start_html: '<tbody>', stop_html: '</tbody>' },
    { type: 'tr', variants: [], scope: 'block-multiline', start_html: '<tr>', stop_html: '</tr>' },
    { type: 'td', variants: [], scope: 'block-multiline', start_html: '<td>', stop_html: '</td>' },
    { type: 'th', variants: [], scope: 'block-multiline', start_html: '<th>', stop_html: '</th>' },
    { type: 'hr', variants: [], scope: 'block-line', start_html: '<hr>', stop_html: '' },
    { type: 'br', variants: [], scope: 'inline', start_html: '<br>', stop_html: '' },
  ];

  static expandLegend(legend: LegendEntry[]): FlatLegend[] {
    const flat: FlatLegend[] = [];
    for (const entry of legend) {
      for (const v of entry.variants || []) {
        flat.push({
          type: entry.type,
          scope: entry.scope,
          mark_start: v.mark_start ?? null,
          mark_stop: v.mark_stop ?? null,
          start_html: entry.start_html,
          stop_html: entry.stop_html,
          container_start_html: entry.container_start_html,
          container_stop_html: entry.container_stop_html,
          notes: entry.notes,
        });
      }
      if (!entry.variants || entry.variants.length === 0) {
        flat.push({
            type: entry.type,
            scope: entry.scope,
            mark_start: null,
            mark_stop: null,
            start_html: entry.start_html,
            stop_html: entry.stop_html,
            container_start_html: entry.container_start_html,
            container_stop_html: entry.container_stop_html,
            notes: entry.notes,
        });
      }
    }
    flat.sort((a, b) => ((b.mark_start?.length || 0) - (a.mark_start?.length || 0)));
    return flat;
  }

  private getTag(type: string): { start: string; stop: string; containerStart?: string; containerStop?: string } {
    return this.tags.get(type) || { start: '', stop: '' };
  }

  static tagFor(type: string): [string | null, string | null] {
    return [null, null];
  }

  snapshot() {
    return {
      stack: this.stack.map(item => ({...item})),
      lineBlock: this.lineBlock ? { ...this.lineBlock } : null,
      cumulative: this.output,
      listStack: this.listStack.map(x => ({ ...x })),
      inBlockquote: this.inBlockquote,
      currentTable: this.currentTable ? {
        ...this.currentTable,
        headerPending: this.currentTable.headerPending?.slice() ?? null,
        aligns: this.currentTable.aligns?.slice(),
      } : null,
    };
  }

  // The supported inline dialect is bounded, whether the text arrived in
  // a single provider event or in many tiny fragments. No newline padding leaks.
  private static readonly inlineLimit = 4096;

  private linkEnd(text: string, from: number): number {
    let depth = 1;
    let quoted = false;
    for (let j = from; j < text.length && j - from <= MarkdownStreamParser.inlineLimit; j++) {
      const current = text[j];
      if (current === '\n') break;
      if (current === '\\') { j++; continue; }
      if (current === '"') { quoted = !quoted; continue; }
      if (quoted) continue;
      if (current === '(') depth++;
      if (current === ')' && --depth === 0) return j;
    }
    return -1;
  }

  private parseLink(text: string, start: number): {html: string; next: number} | 'pending' | null {
    const image = text[start] === '!';
    const label = start + (image ? 2 : 1);
    const stop = text.indexOf(']', label);
    const fragment = () => text.length-start <= MarkdownStreamParser.inlineLimit && text.indexOf('\n', start)<0 ? 'pending' as const : null;
    if (stop < 0 || stop+1 === text.length) return fragment();
    if (text[stop+1] !== '(' || stop-start > MarkdownStreamParser.inlineLimit) return null;
    const end = this.linkEnd(text, stop+2);
    if (end < 0) return fragment();
    if (end-start > MarkdownStreamParser.inlineLimit) return null;
    const destination = text.slice(stop+2,end).trim().match(/^(\S+?)(?:\s+"([^"]*)")?$/);
    if (!destination) return null;
    const title = destination[2] ? ' title="' + this.attribute(destination[2]) + '"' : '';
    const raw = text.slice(label, stop);
    const url = this.attribute(destination[1]);
    const html = image
      ? '<img src="' + url + '" alt="' + this.attribute(raw) + '"' + title + ' />'
      : '<a href="' + url + '"' + title + '>' + this.renderInlineSafe(raw) + '</a>';
    return {html, next:end+1};
  }

  private attribute(text: string): string {
    return text.replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  private isWordChar(ch: string): boolean {
    return /[A-Za-z0-9\p{L}]/u.test(ch);
  }

  private isUnderscoreToken(tok: string): boolean {
    return tok[0] === '_' && tok[tok.length - 1] === '_' && tok.indexOf('*') === -1;
  }

  private validUnderscoreBoundary(text: string, idx: number, tokLen: number, before = ''): boolean {
    const prev = idx > 0 ? text[idx - 1] : before;
    const next = (idx + tokLen) < text.length ? text[idx + tokLen] : '';
    const prevIsWord = prev ? this.isWordChar(prev) : false;
    const nextIsWord = next ? this.isWordChar(next) : false;
    return !(prevIsWord && nextIsWord);
  }

  private findClosingToken(text: string, tok: string, from: number): number {
    if (!this.isUnderscoreToken(tok)) return text.indexOf(tok, from);
    let idx = text.indexOf(tok, from);
    while (idx !== -1) {
      if (this.validUnderscoreBoundary(text, idx, tok.length)) return idx;
      idx = text.indexOf(tok, idx + tok.length);
    }
    return -1;
  }

  private escapeHtml(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  private isFenceStart(text: string, idx: number): boolean {
    const lineStart = text.lastIndexOf('\n', idx - 1) + 1;
    if (lineStart === 0 && !this.lastCharWasNewline) return false;
    const indent = text.slice(lineStart, idx);
    return indent.length <= 3 && /^[ ]*$/.test(indent);
  }

  private findFenceClose(text: string, from: number): number {
    let idx = text.indexOf('```', from);
    while (idx !== -1) {
      if (this.isFenceStart(text, idx)) return idx;
      idx = text.indexOf('```', idx + 1);
    }
    return -1;
  }

  /**
   * Worker entry: don't retain an unused full output nor manufacture
   * diagnostic snapshots per delta. Mutable parser state is instance-local.
   */
  static forStreaming(): MarkdownOutputStream {
    const parser = new MarkdownStreamParser();
    return {addChunk: chunk => parser.write(chunk), flush: () => parser.finish()};
  }

  addChunk(chunk: string): AddChunkResult {
    const result = this.write(chunk);
    this.output += result.output;
    return {output: result.output, pending: result.pending, state: this.snapshot()};
  }

  flush(): AddChunkResult {
    const result = this.finish();
    this.output += result.output;
    return {output: result.output, pending: result.pending, state: this.snapshot()};
  }

  private write(chunk: string): MarkdownDelta {
    const old = this.pending;
    const piece = chunk ?? '';
    const delta = this.consume(piece);
    const used = old.length + piece.length - this.pending.length;
    if (used > 0) this.previousSource = used <= old.length ? old[used-1] : piece[used-old.length-1];
    return delta;
  }

  private closeTable(): string {
    const row = this.currentTable;
    this.currentTable = null;
    if (!row) return '';
    if (row.headerPending) return row.headerSource;
    return (row.inBody ? this.getTag('tbody').stop : '') + this.getTag('table').stop;
  }

  private consume(chunk: string): MarkdownDelta {
    let data = (this.pending ? this.pending : '') + (chunk ?? '');
    this.pending = '';
    let i = 0;
    let out = '';

    const starts = this.inlineTokens;
    const atLineStart = (idx: number) => idx === 0 ? this.lastCharWasNewline : data[idx - 1] === '\n';
    const renderInlineBalanced = (text: string) => this.renderInlineSafe(text);
    const closeInlineHtml = () => {
      while (this.htmlStack.length && this.inlineHtmlTags.has(this.htmlStack[this.htmlStack.length - 1])) {
        out += `</${this.htmlStack.pop()!}>`;
      }
    };

    while (i < data.length) {
      if (this.inCodeFence) {
        const closeIdx = this.findFenceClose(data, i);
        if (closeIdx === -1) {
          // Keep the entire possible closing prefix including up to three
          // indentation spaces when the network split lands before the fence.
          const tail = Math.max(i, data.lastIndexOf('\n') + 1);
          if (tail < data.length && data.length - tail <= 5 && atLineStart(tail)
              && /^ {0,3}\x60{0,2}$/.test(data.slice(tail))) {
            out += this.escapeHtml(data.slice(i, tail));
            this.pending = data.slice(tail);
            this.lastCharWasNewline = true;
            return { output: out, pending: this.pending };
          }
          out += this.escapeHtml(data.slice(i));
          i = data.length;
          break;
        }
        const lineIndex = Math.max(i, data.lastIndexOf('\n', closeIdx-1)+1);
        out += this.escapeHtml(data.slice(i, lineIndex));
        // Consume only the ``` itself. Do NOT eat trailing spaces/newline here:
        // whether they are present depends on chunk boundaries, so eating them
        // would make the output chunk-dependent. Let them flow as normal text.
        out += '</code></pre>';
        i = closeIdx + 3;
        this.inCodeFence = false;
        continue;
      }

      const ch = data[i];

      // Suppress raw newlines inside blockquote (line breaks handled via blockquote logic)
      if (this.inBlockquote && ch === '\n') {
        i += 1;
        this.lastCharWasNewline = true;
        continue;
      }

      // Treat mid-line fenced markers as literal text
      if (!this.inCodeFence && !atLineStart(i) && data.startsWith('```', i)) {
        out += '```';
        i += 3;
        continue;
      }

      if (ch === '!' || ch === '[' || ch === '<') {
        if (ch === '!' && !data.startsWith('![', i) && i === data.length - 1) {
          // Lone trailing '!' may begin an image ![..](..) split across chunks.
          this.pending = data.slice(i);

          if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
          return { output: out, pending: this.pending };
        }
        if (ch === '[' || data.startsWith('![', i)) {
          const link = this.parseLink(data, i);
          if (link === 'pending') {
            this.pending = data.slice(i);
            break;
          }
          if (link) {
            out += link.html;
            i = link.next;
            continue;
          }
        }
        if (data.startsWith('<', i)) {
          const m = data.slice(i).match(/^<((?:https?:|mailto:)[^>]+)>/);
          if (m) { out += `<a href="${m[1]}">${m[1]}</a>`; i += m[0].length; continue; }
        }
      }

      if (ch === '<') {
        const gt = data.indexOf('>', i);
        if (gt === -1) {
          this.pending = data.slice(i);

          if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending };
        }
        const tag = data.slice(i, gt + 1);
        const tname = this.parseTagName(tag);
        const isClosing = /^<\//.test(tag);
        // Track raw HTML nesting to avoid inline markdown inside HTML blocks.
        if (!isClosing && !/\/>\s*$/.test(tag)) {
          this.htmlStack.push(tname);
        } else if (isClosing) {
          while (this.htmlStack.length && this.inlineHtmlTags.has(this.htmlStack[this.htmlStack.length - 1]) && this.htmlStack[this.htmlStack.length - 1] !== tname) {
            out += `</${this.htmlStack.pop()!}>`;
          }
          if (this.htmlStack.length && this.htmlStack[this.htmlStack.length - 1] === tname) {
            this.htmlStack.pop();
          }
        }
        let emitTag = true;

        if (this.htmlHoldLi) {
          if (!isClosing && (tname === 'ul' || tname === 'ol')) {
            out += this.getTag(tname === 'ul' ? 'list_item_ul' : 'list_item_ol').start + this.htmlHoldLi.text;
            this.htmlHoldLi = null;
            if (this.htmlLiStack.length) this.htmlLiStack[this.htmlLiStack.length - 1].hadChildList = true;
          } else if (!isClosing && tname !== 'li') {
            this.htmlHoldLi.text += tag;
            i = gt + 1;
            continue;
          }
        }

        if (!isClosing) {
          if (tname === 'ul' || tname === 'ol') {
            this.htmlListStack.push({ type: tname, liOpen: false });
            if (this.htmlLiStack.length) {
              this.htmlLiStack[this.htmlLiStack.length - 1].hadChildList = true;
            }
          } else if (tname === 'li' && this.htmlListStack.length) {
            this.htmlListStack[this.htmlListStack.length - 1].liOpen = true;
            if (this.htmlListStack.length >= 2) {
              this.htmlHoldLi = { depth: this.htmlListStack.length, text: '', hadChild: false };
              emitTag = false;
            } else {
              this.htmlLiStack.push({ text: '', hadChildList: false });
            }
          }
        } else {
          let postClosers = '';
          if ((tname === 'ul' || tname === 'ol') && this.htmlListStack.length) {
            this.htmlListStack.pop();
          } else if (tname === 'li' && this.htmlListStack.length) {
            if (this.htmlHoldLi) {
              const plain = this.htmlHoldLi.text.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
              const shouldBubble = (plain && this.looksLikeCategory(plain) && !this.htmlHoldLi.hadChild && this.htmlListStack.length >= 2);
              const liTags = this.getTag(this.htmlListStack[this.htmlListStack.length - 1].type === 'ul' ? 'list_item_ul' : 'list_item_ol');

              if (shouldBubble) {
                while (this.htmlListStack.length > 1) {
                  const topCtx = this.htmlListStack.pop()!;
                  postClosers += (topCtx.type === 'ul' ? this.getTag('list_unordered').containerStop : this.getTag('list_ordered').containerStop) || (topCtx.type === 'ul' ? '</ul>' : '</ol>');
                }
                if (this.htmlListStack.length && this.htmlListStack[this.htmlListStack.length - 1].liOpen) {
                  postClosers += liTags.stop;
                  this.htmlListStack[this.htmlListStack.length - 1].liOpen = false;
                }
                out += postClosers;
                out += liTags.start + this.htmlHoldLi.text + liTags.stop;
                this.htmlHoldLi = null;
                i = gt + 1;
                continue;
              } else {
                out += liTags.start + this.htmlHoldLi.text + liTags.stop;
                this.htmlHoldLi = null;
                i = gt + 1;
                out += postClosers;
                continue;
              }
            } else {
              this.htmlListStack[this.htmlListStack.length - 1].liOpen = false;
              const liCtx = this.htmlLiStack.pop();
              if (liCtx && this.htmlListStack.length >= 2) {
                const liText = liCtx.text.replace(/\s+/g, ' ').trim();
                if (liText && this.looksLikeCategory(liText) && !liCtx.hadChildList) {
                  while (this.htmlListStack.length > 1) {
                    const topCtx = this.htmlListStack.pop()!;
                    postClosers += (topCtx.type === 'ul' ? this.getTag('list_unordered').containerStop : this.getTag('list_ordered').containerStop) || (topCtx.type === 'ul' ? '</ul>' : '</ol>');
                  }
                  if (this.htmlListStack.length && this.htmlListStack[this.htmlListStack.length - 1].liOpen) {
                    const liTags = this.getTag(this.htmlListStack[this.htmlListStack.length - 1].type === 'ul' ? 'list_item_ul' : 'list_item_ol');
                    postClosers += liTags.stop;
                    this.htmlListStack[this.htmlListStack.length - 1].liOpen = false;
                  }
                }
              }
            }
          }
          if (emitTag) out += tag;
          out += postClosers;
          i = gt + 1;
          continue;
        }
        if (emitTag) out += tag;
        i = gt + 1;
        continue;
      }

      if (atLineStart(i)) {
        const lineEnd = data.indexOf('\n', i);
        const lineHasNewline = lineEnd !== -1;



        const line = data.slice(i, lineHasNewline ? lineEnd : data.length);
        let sIdx = i, lead = 0;
        while (lead < 3 && sIdx < data.length && data[sIdx] === ' ') { sIdx++; lead++; }

        if (!lineHasNewline && line.length <= 3 && !line.trim()) {
          this.pending = data.slice(i);
          break;
        }
        if (this.currentTable && data[sIdx] !== '|') out += this.closeTable();
        if (this.inBlockquote && data[sIdx] !== '>') {
          out += this.getTag('blockquote').stop + '\n';
          this.inBlockquote = false;
        }

        // Fenced code block start (```lang). Backtick runs at line start are
        // ambiguous while streaming, so hold partial runs until we can tell a
        // fence (>=3 backticks) from inline code (<3 backticks + content).
        const relFenceIdx = sIdx - i;
        const afterIndent = line.slice(relFenceIdx);
        if (afterIndent[0] === '`') {
          let bt = 0; while (bt < afterIndent.length && afterIndent[bt] === '`') bt++;
          const runReachesEnd = (relFenceIdx + bt) >= line.length && !lineHasNewline;
          if (bt < 3 && runReachesEnd) {
            this.pending = data.slice(i);

            if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
            return { output: out, pending: this.pending };
          }
          if (bt >= 3) {
            if (!lineHasNewline) {
              this.pending = data.slice(i);

              if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
              return { output: out, pending: this.pending };
            }
            const langRaw = afterIndent.slice(bt).trim();
            const lang = langRaw.replace(/[^A-Za-z0-9_-]/g, '');
            const cls = lang ? ` class="language-${lang}"` : '';
            out += `<pre><code${cls}>`;
            this.inCodeFence = true;
            i = lineEnd + 1;
            continue;
          }
        }

        if (sIdx < data.length && data[sIdx] === '>' && sIdx + 1 >= data.length) {
          this.pending = data.slice(i);

          if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
          return { output: out, pending: this.pending };
        }

        const relIndent = Math.max(0, sIdx - i);
        const lineAfterIndent = line.slice(relIndent);
        const isQuoteMarker = lineAfterIndent.startsWith('>');
        const quoteMarkerLen = isQuoteMarker && lineAfterIndent.startsWith('> ') ? 2 : (isQuoteMarker ? 1 : 0);
        const startsWithQuote = isQuoteMarker;

        const firstPipePos = data[sIdx] === '|' ? relIndent : -1;
        const candidateSeg = firstPipePos >= 0 ? line.slice(firstPipePos) : '';
        const pipeCount = candidateSeg ? (candidateSeg.match(/\|/g) || []).length : 0;
        const isPotentialTableRow = !startsWithQuote && !!candidateSeg && (
          pipeCount >= 2 ||
          candidateSeg.endsWith('|') ||
          (!lineHasNewline && candidateSeg.startsWith('|'))
        );

        {
          let t = sIdx; let hCount = 0;
          while (t < data.length && data[t] === '#' && hCount < 6) { t++; hCount++; }
          if (hCount > 0) {
            if (!lineHasNewline) { this.pending = data.slice(i);  if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending }; }
            const afterHash = data[t];
            if (afterHash !== '#') {
              const contentStart = (afterHash === ' ') ? (t + 1) : t;
              let inner = data.slice(contentStart, lineEnd);
              let emitHrFromHeading = false;
              {
                const hrPos = inner.lastIndexOf('---');
                if (hrPos >= 0) {
                  let k2 = hrPos + 3; let onlyDashes = true;
                  while (k2 < inner.length) { if (inner[k2] !== '-') { onlyDashes = false; break; } k2++; }
                  if (onlyDashes) { emitHrFromHeading = true; inner = inner.slice(0, hrPos); }
                }
              }
              const olMatch = inner.match(/^(.*?)(\d+)\.\s+(.*)$/);
              let trailingList: string | null = null;
              if (olMatch) {
                inner = olMatch[1];
                trailingList = `${olMatch[2]}. ${olMatch[3]}`;
              }
              const hTags = this.getTag('h' + hCount);
              out += hTags.start + renderInlineBalanced(inner) + hTags.stop;
              if (emitHrFromHeading) { out += this.getTag('hr').start; }
              if (trailingList) {
                const rest = data.slice(lineEnd + 1);
                data = trailingList + '\n' + rest;
                i = 0;
                continue;
              }
              i = lineEnd + 1;
              continue;
            }
          }
        }

        // Blockquote handling: consume the line after "> " and insert <br> between lines
        if (startsWithQuote) {
          // If we only have the quote marker without content and no newline, wait for more
          if (!lineHasNewline && lineAfterIndent.length <= quoteMarkerLen) {
            this.pending = data.slice(i);

            if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
            return { output: out, pending: this.pending };
          }
          const bqTags = this.getTag('blockquote');
          if (!this.inBlockquote) {
            out += bqTags.start;
            this.inBlockquote = true;
          } else {
            out += this.getTag('br').start + '\n';
          }
          // Steer text through the incremental inline path across chunk boundaries.
          i = sIdx + quoteMarkerLen;
          continue;
        }



        let j = i; let indent = 0;
        while (j < data.length && (data[j] === ' ' || data[j] === '\t')) {
          if (data[j] === ' ') indent += 1; else indent += (4 - (indent % 4)) || 4; j++;
        }

        let listKind: 'ul' | 'ol' | null = null; let markerLen = 0;
        if (!isPotentialTableRow) {
          if (data[j] === '-' || data[j] === '*' || data[j] === '+') {
            if (j + 1 >= data.length) { this.pending = data.slice(i);  if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending }; }
            if (data[j + 1] === ' ') { listKind = 'ul'; markerLen = 2; }
          } else {
            let k = j; let hasDigits = false;
            while (k < data.length && /\d/.test(data[k])) { hasDigits = true; k++; }
            if (hasDigits) {
              if (k >= data.length) { this.pending = data.slice(i);  if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending }; }
              if (data[k] === '.' || data[k] === ')') {
                if (k + 1 >= data.length) { this.pending = data.slice(i);  if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending }; }
                if (data[k + 1] === ' ') { listKind = 'ol'; markerLen = (k - j) + 2; }
              }
            }
          }
        }

        if (listKind) {
          const curTop = this.listStack[this.listStack.length - 1];
          let willNest = false;
          if (
            curTop &&
            (this.lineBlock && (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol')) &&
            indent <= curTop.indent &&
            curTop.kind === 'ol' && listKind === 'ul'
          ) {
            indent = curTop.indent + 1;
            willNest = true;
          } else if (curTop && indent > curTop.indent) {
            willNest = true;
          }

          if (this.lineBlock && this.lineBlock.type.match(/^h[1-6]$/)) {
            const hTags = this.getTag(this.lineBlock.type);
            out += hTags.stop;
            this.lineBlock = null;
            if (this.listStack.length) this.listStack[this.listStack.length - 1].liOpen = false;
          }
          if (this.lineBlock && (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol') && !willNest) {
            closeInlineHtml();
            const liTags = this.getTag(this.lineBlock.type);
            out += liTags.stop;
            this.lineBlock = null;
            if (this.listStack.length) this.listStack[this.listStack.length - 1].liOpen = false;
          }
          let closedNestedList = false;
          while (this.listStack.length) {
            const cur = this.listStack[this.listStack.length - 1];
            if (indent > cur.indent) { break; }
            if (indent < cur.indent || cur.kind !== listKind) {
              // Close open <li> before closing list
              if (this.lineBlock && (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol')) {
                out += this.getTag(this.lineBlock.type).stop;
                this.lineBlock = null;
                if (this.listStack.length) this.listStack[this.listStack.length - 1].liOpen = false;
              }
              const closed = this.listStack.pop()!;
              const type = closed.kind === 'ul' ? 'list_unordered' : 'list_ordered';
              if (closed.liOpen) { out += this.getTag(closed.kind === 'ul' ? 'list_item_ul' : 'list_item_ol').stop; }
              out += this.getTag(type).containerStop || (closed.kind === 'ul' ? '</ul>' : '</ol>');
              closedNestedList = true;
              continue;
            }
            break;
          }
          const top = this.listStack[this.listStack.length - 1];
          if (!top || indent > top.indent || top.kind !== listKind) {
            const type = listKind === 'ul' ? 'list_unordered' : 'list_ordered';
            out += this.getTag(type).containerStart || (listKind === 'ul' ? '<ul>' : '<ol>');
            this.listStack.push({ kind: listKind, indent, liOpen: false });
          } else {
            // Same level, same kind - close previous <li> before new one
            // Either from lineBlock or because we just closed a nested list
            if (this.lineBlock && (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol')) {
              out += this.getTag(this.lineBlock.type).stop;
              this.lineBlock = null;
              this.listStack[this.listStack.length - 1].liOpen = false;
            } else if (closedNestedList) {
              // Parent <li> was never closed - add </li> now
              out += this.getTag(top.kind === 'ul' ? 'list_item_ul' : 'list_item_ol').stop;
              this.listStack[this.listStack.length - 1].liOpen = false;
            }
          }
          this.lineBlock = { type: listKind === 'ul' ? 'list_item_ul' : 'list_item_ol' };
          out += this.getTag(this.lineBlock.type).start;
          this.listStack[this.listStack.length - 1].liOpen = true;
          i = j + markerLen;
          continue;
        } else if (this.listStack.length) {
          const trimmed = line.trim();
          const isBlank = trimmed === '';
          if (isBlank && !lineHasNewline) {
             this.pending = data.slice(i);

             if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending };
          }
          let t2 = sIdx, hc2 = 0; while (t2 < data.length && data[t2] === '#' && hc2 < 6) { t2++; hc2++; }
          const headingHere = hc2 > 0 && (t2 < data.length) && data[t2] !== '#';
          if (isBlank || startsWithQuote || isPotentialTableRow || headingHere) {
            if (this.lineBlock && (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol')) {
              closeInlineHtml();
              const liTags = this.getTag(this.lineBlock.type);
              out += liTags.stop;
              this.lineBlock = null;
              if (this.listStack.length) this.listStack[this.listStack.length - 1].liOpen = false;
            }
            while (this.listStack.length) {
                const closed = this.listStack.pop()!;
                const type = closed.kind === 'ul' ? 'list_unordered' : 'list_ordered';
                if (closed.liOpen) { out += this.getTag(closed.kind === 'ul' ? 'list_item_ul' : 'list_item_ol').stop; }
                out += this.getTag(type).containerStop || (closed.kind === 'ul' ? '</ul>' : '</ol>');
            }
          }
        }
        if (!this.lineBlock && data[sIdx] === '-' && !startsWithQuote) {
          let k = i; while (k < data.length && data[k] === '-') k++;
          if (k === data.length && !lineHasNewline) {
            // Dash run reaches end of buffer: could grow into an HR (---) or a
            // list marker. Wait for more input instead of leaking dashes.
            this.pending = data.slice(i);

            if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
            return { output: out, pending: this.pending };
          }
          const after = data[k] || '';
          if ((k - i) >= 3 && after === '\n') { out += this.getTag('hr').start; i = k; continue; }
        }

        if (isPotentialTableRow) {
          const end = lineHasNewline ? lineEnd : -1;
          if (end === -1) { this.pending = data.slice(i); break; }
          const startPipeIdx = i + firstPipePos;
          const seg = data.slice(startPipeIdx, end);
          const parseCell = (cell: string) => {
            cell = cell.replace(/^\s+|\s+$/g, '');
            return this.renderInlineSafe(cell);
          };
          const parts: string[] = [];
          let cellStart = 0;
          for (let k=0;k<seg.length;k++) {
            if (seg[k] === '\\') {k++;continue;}
            if (seg[k] === '|') {
              parts.push(seg.slice(cellStart,k).replace(/\\\|/g,'|'));
              cellStart=k+1;
            }
          }
          parts.push(seg.slice(cellStart).replace(/\\\|/g,'|'));
          const cells: string[] = [];
          for (let c = 1; c < parts.length; c++) { let cell = parts[c]; if (c === parts.length - 1 && cell === '') break; cells.push(parseCell(cell)); }
          const rawCells = parts.slice(1, parts.at(-1) === '' ? -1 : undefined).map(s => s.trim());
          const isSep = rawCells.length > 0 && rawCells.every(v => /^:?-{3,}:?$/.test(v));
          const aligns = isSep ? rawCells.map(v => { const left = v.startsWith(':'); const right = v.endsWith(':'); return left && right ? 'center' : right ? 'right' : left ? 'left' : null; }) : null;
          if (!this.currentTable) {
            if (isSep) { out += seg; i = end + 1; continue; }
            this.currentTable = { open: true, headerPending: cells, emittedHead: false, inBody: false, headerSource: data.slice(i, end+1) };
            i = end + 1; continue;
          }
          if (this.currentTable.headerPending && isSep) {
            this.currentTable.aligns = aligns ?? [];
            const thTags = this.getTag('th');
            const ths = this.currentTable.headerPending.map((h, idx) => { const al = this.currentTable?.aligns?.[idx] ?? null; const style = al ? ` style="text-align: ${al}"` : ''; return `${thTags.start.replace('>', style + '>')}${h}${thTags.stop}`; }).join('');
            out += this.getTag('table').start + this.getTag('thead').start + this.getTag('tr').start + ths + this.getTag('tr').stop + this.getTag('thead').stop + this.getTag('tbody').start;
            this.currentTable.emittedHead = true; this.currentTable.inBody = true; this.currentTable.headerPending = null; i = end + 1; continue;
          }
          if (this.currentTable.headerPending && !isSep) {
            out += this.currentTable.headerSource;
            this.currentTable.headerPending = cells;
            this.currentTable.headerSource = data.slice(i, end + 1);
            i = end + 1; continue;
          }
          if (this.currentTable.emittedHead && !this.currentTable.inBody) { out += this.getTag('tbody').start; this.currentTable.inBody = true; }
          const tdTags = this.getTag('td');
          const tds = cells.map((td, idx) => { const al = this.currentTable?.aligns?.[idx] ?? null; const style = al ? ` style="text-align: ${al}"` : ''; return `${tdTags.start.replace('>', style + '>')}${td}${tdTags.stop}`; }).join('');
          out += this.getTag('tr').start + tds + this.getTag('tr').stop;
          i = end + 1;
          continue;
        }
      }

      if (ch === '\n') {
        closeInlineHtml();
      }

      if (this.lineBlock && ch === '\n') {
        if (this.lineBlock.type === 'list_item_ul' || this.lineBlock.type === 'list_item_ol') {
          out += '\n';
          i++;
          continue;
        } else {
          const tags = this.getTag(this.lineBlock.type);
          out += tags.stop;
          this.lineBlock = null;
          if (this.listStack.length && this.listStack[this.listStack.length - 1].liOpen) {
            this.listStack[this.listStack.length - 1].liOpen = false;
          }
          out += '\n';
          i++;
          continue;
        }
      }

      if (data.startsWith('\x60\x60', i)) {
        const end = data.indexOf('\x60\x60', i+2);
        if (end < 0 && data.length-i <= MarkdownStreamParser.inlineLimit) {
          this.pending = data.slice(i);
          break;
        }
        if (end >= 0 && end-i <= MarkdownStreamParser.inlineLimit) {
          const code = this.getTag('inline_code');
          out += code.start + this.escapeHtml(data.slice(i+2,end)) + code.stop;
          i = end+2;continue;
        }
      }
      let inlMatched = false;
      if (this.inlineStarts.has(ch)) for (const { token: tok } of starts) {
        if (data.startsWith(tok, i)) {
          if (this.isUnderscoreToken(tok) && !this.validUnderscoreBoundary(data, i, tok.length, this.previousSource)) {
            continue;
          }
          const end = this.findClosingToken(data, tok, i + tok.length);
          if (end === -1 || end - i > MarkdownStreamParser.inlineLimit) {
            if ((data.length - i) > MarkdownStreamParser.inlineLimit) {
              out += tok;
              i += tok.length;
              inlMatched = true;
              break;
            }
            this.pending = data.slice(i);  if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: out, pending: this.pending };
          }
          if (this.isUnderscoreToken(tok) && end + tok.length === data.length) {
            this.pending = data.slice(i);
            if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n';
            return {output: out, pending: this.pending};
          }
          const seg = data.slice(i, end + tok.length);
          out += renderInlineBalanced(seg);
          i = end + tok.length;
          inlMatched = true; break;
        }
      }
      if (inlMatched) continue;

      if (this.htmlHoldLi) {
        this.htmlHoldLi.text += ch;

        i += 1;
        continue;
      }
      if (this.standardLexing && !this.htmlLiStack.length && data.length-i > 3 && ch !== '\n') {
        // The current character passed the normal grammar. Copy its plain
        // suffix in a single slice, but never skip a newline or another marker.
        this.special.lastIndex = i + 1;
        const stop = this.special.exec(data)?.index ?? data.length;
        out += data.slice(i,stop);
        i = stop;
        continue;
      }
      out += ch; i += 1;

      if (this.htmlLiStack.length) {
        this.htmlLiStack[this.htmlLiStack.length - 1].text += ch;
      }
    }

    // Hold trailing partial inline markers to allow cross-chunk pairing
    if (!this.pending && !this.inCodeFence && data.length > 0) {
      const tail2 = data.slice(-2);
      if ((tail2 === '**' || tail2 === '__' || tail2 === '~~' || tail2 === '``') && out.endsWith(tail2)) {
        this.pending = tail2;
        out = out.slice(0, -2);
      } else {
        const tail1 = data[data.length - 1];
        if (tail1 && ('*_~`'.includes(tail1)) && out.endsWith(tail1)) {
          this.pending = tail1;
          out = out.slice(0, -1);
        }
      }
    }

    const processed = out;
    if (i > 0) this.lastCharWasNewline = data[i - 1] === '\n'; return { output: processed, pending: this.pending || null };
  }

  private finish(): MarkdownDelta {
    let out = '';
    if (this.pending) {
      const syntheticNewline = !this.pending.endsWith('\n');
      if (syntheticNewline) this.pending += '\n';
      const res = this.write('');
      out += res.output + (res.pending ?? '');
      if (syntheticNewline && out.endsWith('\n')) out = out.slice(0, -1);
      if (syntheticNewline && this.currentTable?.headerPending) {
        this.currentTable.headerSource = this.currentTable.headerSource.replace(/\n$/, '');
      }
      this.pending = '';
    }

    // Close open line block (li, heading, etc.)
    if (this.lineBlock) {
      const tags = this.getTag(this.lineBlock.type);
      out += tags.stop;
      this.lineBlock = null;
      if (this.listStack.length) this.listStack[this.listStack.length - 1].liOpen = false;
    }

    // Close all open lists
    while (this.listStack.length) {
      const closed = this.listStack.pop()!;
      const type = closed.kind === 'ul' ? 'list_unordered' : 'list_ordered';
      if (closed.liOpen) {
        out += this.getTag(closed.kind === 'ul' ? 'list_item_ul' : 'list_item_ol').stop;
      }
      out += this.getTag(type).containerStop || (closed.kind === 'ul' ? '</ul>' : '</ol>');
    }

    // Close blockquote
    if (this.inBlockquote) {
      out += this.getTag('blockquote').stop + '\n';
      this.inBlockquote = false;
    }
    out += this.closeTable();

    // Close code fence if still open
    if (this.inCodeFence) {
      out += '</code></pre>';
      this.inCodeFence = false;
    }

    return { output: out, pending: null };
  }

  private parseTagName(tag: string): string {
    let s = tag.slice(1, tag.endsWith('>') ? -1 : tag.length);
    if (s.startsWith('/')) s = s.slice(1);
    s = s.trim();
    const sp = s.indexOf(' ');
    const name = (sp === -1 ? s : s.slice(0, sp)).toLowerCase();
    return name;
  }

  private looksLikeCategory(text: string): boolean {
    if (!text) return false;
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return false;
    if (/^[A-ZĄĆĘŁŃÓŚŹŻ][\p{L}0-9-]{1,30}$/u.test(t)) return true;
    return false;
  }

  private renderInlineSafe(text: string): string {
    let j = 0; let o = ''; const local: { type: string; stop: string }[] = []; let inTag = false;
    while (j < text.length) {
      if (text.startsWith('\x60\x60', j) && !inTag && text[j+2] !== '\x60') {
        const close = text.indexOf('\x60\x60',j+2);
        if (close >= 0) {
          const code = this.getTag('inline_code');
          o += code.start + this.escapeHtml(text.slice(j + 2,close)) + code.stop;
          j = close + 2;continue;
        }
      }
      // Code spans are opaque: never interpret Markdown, HTML, or links inside them.
      if (text[j] === '\x60' && !inTag && text[j + 1] !== '\x60') {
        const close = text.indexOf('\x60', j+1);
        if (close >= 0) {
          const code = this.getTag('inline_code');
          o += code.start + this.escapeHtml(text.slice(j + 1, close)) + code.stop;
          j = close + 1;
          continue;
        }
      }
      if (text[j] === '[' || text.startsWith('![', j)) {
        const link = this.parseLink(text,j);
        if (link && link !== 'pending') {
          o += link.html;
          j = link.next;
          continue;
        }
      }
      if (text.startsWith('<', j)) {
        const m = text.slice(j).match(/^<((?:https?:|mailto:)[^>]+)>/);
        if (m) {
          o += `<a href="${m[1]}">${m[1]}</a>`;
          j += m[0].length;
          continue;
        }
      }
      const ch2 = text[j];
      if (!inTag && ch2 === '<') { inTag = true; o += '<'; j++; continue; }
      if (inTag) { const gt = text.indexOf('>', j); if (gt === -1) { o += text.slice(j); break; } o += text.slice(j, gt + 1); j = gt + 1; inTag = false; continue; }
      if (text.startsWith('```', j)) { o += '```'; j += 3; continue; }
      let matched = false;
      if (this.inlineStarts.has(ch2)) for (const { token: tok, type } of this.inlineTokens) {
        if (text.startsWith(tok, j)) {
          if (this.isUnderscoreToken(tok) && !this.validUnderscoreBoundary(text, j, tok.length)) {
            continue;
          }
          const top = local[local.length - 1];
          if (top && top.stop === tok) { local.pop(); const tags = this.getTag(top.type); o += tags.stop; }
          else { const tags = this.getTag(type); local.push({ type, stop: tok }); o += tags.start; }
          j += tok.length; matched = true; break;
        }
      }
      if (matched) continue; o += ch2; j++;
    }
    while (local.length) { const top = local.pop()!; const tags = this.getTag(top.type); o += tags.stop; }
    return o;
  }
}

export { MarkdownStreamParser as Parser };
