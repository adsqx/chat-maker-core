/** One `{update(fullText, delta), finish(fullText)}` per library, used in the browser by
 * stream.mjs and safety.mjs. Each follows the library's documented streaming use. */
import {createElement as h} from 'react';
import {createRoot} from 'react-dom/client';
import {flushSync} from 'react-dom';
import {createComponent, createSignal} from 'solid-js';
import {render} from 'solid-js/web';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {Streamdown} from 'streamdown';
import {SolidMarkdown} from 'solid-markdown';
import {marked} from 'marked';
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import {micromark} from 'micromark';
import {gfm, gfmHtml} from 'micromark-extension-gfm';
import * as smd from 'streaming-markdown';
import {ɵ_sanitizeHtml as angularSanitize} from '@angular/core';
import {FieldRenderer} from '@adsq/chat-maker-core/runtime';
import {MessageField as ReactField} from '@adsq/chat-maker-react';
import {MessageField as SolidField} from '@adsq/chat-maker-solid';

const react = element => (host) => {
  const root = createRoot(host);
  const draw = (text, done) => flushSync(() => root.render(element(text, done)));
  return {update: text => draw(text, false), finish: text => draw(text, true)};
};
const solid = view => host => {
  const [state, set] = createSignal({content: '', complete: false});
  render(() => view(state), host);
  return {update: text => set({content: text, complete: false}), finish: text => set({content: text, complete: true})};
};
const html = convert => host => {
  const draw = text => { host.innerHTML = convert(text); };
  return {update: draw, finish: draw};
};
const markdownIt = new MarkdownIt({linkify: true});

export const renderers = {
  'chat-maker-core FieldRenderer': host => {
    const field = new FieldRenderer(host);
    return {update: text => field.update(text), finish: text => field.update(text, true)};
  },
  'chat-maker-react MessageField': react((content, complete) => h(ReactField, {message: {content}, path: 'content', complete})),
  'chat-maker-solid MessageField': solid(state => createComponent(SolidField, {
    get message() { return state(); }, path: 'content', get complete() { return state().complete; },
  })),
  'streaming-markdown': host => {
    const parser = smd.parser(smd.default_renderer(host));
    return {update: (_, delta) => smd.parser_write(parser, delta), finish: () => smd.parser_end(parser)};
  },
  'react-markdown + remark-gfm': react(text => h(ReactMarkdown, {remarkPlugins: [remarkGfm]}, text)),
  streamdown: react((text, done) => h(Streamdown, {isAnimating: !done, mode: 'streaming'}, text)),
  'solid-markdown + remark-gfm': solid(state => createComponent(SolidMarkdown, {
    remarkPlugins: [remarkGfm], get children() { return state().content; },
  })),
  'marked (innerHTML, unsanitized)': html(text => marked.parse(text, {async: false})),
  'marked + DOMPurify': html(text => DOMPurify.sanitize(marked.parse(text, {async: false}))),
  'marked + Angular sanitizer (as ngx-markdown)': host => {
    const draw = text => { host.innerHTML = String(angularSanitize(document, marked.parse(text, {async: false}))); };
    return {update: draw, finish: draw};
  },
  'markdown-it': html(text => markdownIt.render(text)),
  'micromark + GFM': html(text => micromark(text, {extensions: [gfm()], htmlExtensions: [gfmHtml()]})),
};
