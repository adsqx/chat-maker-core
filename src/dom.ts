/** Optional browser behaviour for rendered chats. Each function is independent. */

export interface StickToBottom {
  /** False while the reader has scrolled away from the end. */
  readonly atBottom: boolean;
  scrollToBottom(): void;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}
/** Follow new content only while the reader is at the end of the scroll container. */
export function stickToBottom(scroller: HTMLElement, {threshold = 24}: {threshold?: number} = {}): StickToBottom {
  // A node still in a template belongs to a document without a window.
  const view = scroller.ownerDocument.defaultView ?? window;
  const listeners = new Set<() => void>();
  let stuck = true, top = scroller.scrollTop;
  const distance = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  function set(value: boolean) {
    if (value === stuck) return;
    stuck = value;
    for (const listener of listeners) listener();
  }
  function follow() {
    // The reader may have moved up before the scroll event arrived.
    if (scroller.scrollTop < top - 1 && distance() > threshold) set(false);
    if (stuck) scroller.scrollTop = scroller.scrollHeight;
    top = scroller.scrollTop;
  }
  const scrolled = () => {
    if (distance() <= threshold) set(true);
    else if (scroller.scrollTop < top - 1) set(false);
    top = scroller.scrollTop;
  };
  const wheel = (event: WheelEvent) => { if (event.deltaY < 0 && scroller.scrollHeight > scroller.clientHeight) set(false); };
  scroller.addEventListener('scroll', scrolled, {passive: true});
  scroller.addEventListener('wheel', wheel, {passive: true});
  const content = new view.MutationObserver(follow);
  content.observe(scroller, {childList: true, subtree: true, characterData: true});
  const size = view.ResizeObserver && new view.ResizeObserver(follow);
  size?.observe(scroller);
  follow();
  return {
    get atBottom() { return stuck; },
    scrollToBottom() { set(true); follow(); },
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() {
      scroller.removeEventListener('scroll', scrolled);
      scroller.removeEventListener('wheel', wheel);
      content.disconnect();
      size?.disconnect();
      listeners.clear();
    },
  };
}

/** `[start, end, type]` offsets into the code text; type names a `::highlight(chat-type)` rule. */
export type CodeToken = readonly [number, number, string];
export interface CodeBlockOptions {
  /** Button texts, or false for no copy button. */
  copy?: false | {label?: string; copied?: string};
  /** Any highlighter that can report token ranges. Colours use the CSS Custom Highlight
   * API, so text nodes are not replaced while the answer streams. */
  highlight?(code: string, language: string): readonly CodeToken[];
  /** Called when a block changes, e.g. for ```math or ```mermaid. Elements it adds to
   * the `pre` must carry `data-chat-ui`. */
  decorate?(pre: HTMLElement, code: string, language: string): void;
}
export function codeBlocks(root: HTMLElement, options: CodeBlockOptions = {}) {
  const doc = root.ownerDocument, view = (doc.defaultView ?? window) as Window & typeof globalThis;
  const {copy = {}, highlight, decorate} = options;
  const registry = highlight && view.CSS?.highlights && view.Highlight ? view.CSS.highlights : undefined;
  const state = new Map<HTMLElement, {text: string; ranges: [Highlight, Range][]}>();
  let frame: ReturnType<typeof setTimeout> | undefined;
  function clear(ranges: [Highlight, Range][]) {
    for (const [group, range] of ranges) group.delete(range);
    ranges.length = 0;
  }
  function paint(code: HTMLElement, text: string, language: string, ranges: [Highlight, Range][]) {
    const nodes: [Text, number][] = [];
    const walker = doc.createTreeWalker(code, 4);
    let length = 0;
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      nodes.push([node, length]);
      length += node.length;
    }
    const at = (offset: number) => {
      let low = 0, high = nodes.length - 1;
      while (low < high) {
        const middle = (low + high + 1) >> 1;
        if (nodes[middle][1] <= offset) low = middle; else high = middle - 1;
      }
      return [nodes[low][0], offset - nodes[low][1]] as const;
    };
    for (const [start, end, type] of highlight!(text, language)) {
      if (!nodes.length || start < 0 || end > length || end <= start) continue;
      const name = 'chat-' + type;
      let group = registry!.get(name);
      if (!group) registry!.set(name, group = new view.Highlight());
      const range = doc.createRange();
      range.setStart(...at(start));
      range.setEnd(...at(end));
      group.add(range);
      ranges.push([group, range]);
    }
  }
  function button(pre: HTMLElement, code: HTMLElement) {
    const element = doc.createElement('button');
    element.type = 'button';
    element.setAttribute('data-chat-ui', 'copy');
    const label = (copy as {label?: string}).label ?? 'Copy';
    element.textContent = label;
    element.addEventListener('click', () => {
      void view.navigator.clipboard?.writeText(code.textContent ?? '').then(() => {
        element.textContent = (copy as {copied?: string}).copied ?? 'Copied';
        setTimeout(() => { element.textContent = label; }, 2000);
      }, () => {});
    });
    pre.prepend(element);
  }
  function scan() {
    frame = undefined;
    for (const [code, entry] of state) if (!root.contains(code)) { clear(entry.ranges); state.delete(code); }
    for (const code of root.querySelectorAll<HTMLElement>('pre > code')) {
      const pre = code.parentElement!;
      if (copy !== false && !pre.querySelector(':scope > [data-chat-ui="copy"]')) button(pre, code);
      if (!registry && !decorate) continue;
      const text = code.textContent ?? '';
      let entry = state.get(code);
      if (entry?.text === text) continue;
      if (!entry) state.set(code, entry = {text, ranges: []});
      entry.text = text;
      const language = /language-(\S+)/.exec(code.className)?.[1] ?? '';
      if (registry) { clear(entry.ranges); paint(code, text, language, entry.ranges); }
      decorate?.(pre, text, language);
    }
  }
  // At most one pass per 80 ms, however fast tokens arrive.
  const observer = new view.MutationObserver(() => { frame ??= setTimeout(scan, 80); });
  observer.observe(root, {childList: true, subtree: true, characterData: true});
  scan();
  return {
    refresh: scan,
    dispose() {
      observer.disconnect();
      clearTimeout(frame);
      for (const entry of state.values()) clear(entry.ranges);
      state.clear();
      for (const element of root.querySelectorAll('[data-chat-ui="copy"]')) element.remove();
    },
  };
}

/** A polite live region for short status texts, e.g. "Answer received". Announcing every
 * streamed token would flood a screen reader, so the application decides what to say. */
export function createAnnouncer(doc: Document = document) {
  const region = doc.createElement('div');
  region.setAttribute('aria-live', 'polite');
  region.setAttribute('role', 'status');
  region.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap';
  doc.body.append(region);
  return {
    announce(text: string) { region.textContent = ''; setTimeout(() => { region.textContent = text; }, 50); },
    dispose() { region.remove(); },
  };
}
