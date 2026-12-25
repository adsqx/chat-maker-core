// CommonMark 0.31.2 examples and GFM extension cases, per library. Build Core first.
// node conformance.mjs [--failures]
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {JSDOM} from 'jsdom';

const require = createRequire(import.meta.url);
const {window} = new JSDOM('<!doctype html><body></body>');
for (const name of ['window', 'document', 'Node', 'HTMLElement', 'Element', 'MutationObserver']) globalThis[name] = window[name];
const core = '../../dist/';
const {MarkdownStreamParser} = await import(core + 'parser.js');
const {FieldRenderer} = await import(core + 'field-renderer.js');
const {marked} = await import('marked');
const {default: MarkdownIt} = await import('markdown-it');
const {micromark} = await import('micromark');
const {gfm, gfmHtml} = await import('micromark-extension-gfm');
const smd = await import('streaming-markdown');
const React = await import('react');
const {renderToStaticMarkup} = await import('react-dom/server');
const {default: ReactMarkdown} = await import('react-markdown');
const {default: remarkGfm} = await import('remark-gfm');
const {Streamdown} = await import('streamdown');

function spec() {
  const text = readFileSync(require.resolve('commonmark-spec/spec.txt'), 'utf8');
  const examples = [];
  let section = '', state = 0, md = '', html = '';
  for (const line of text.split(/(?<=\n)/)) {
    const trimmed = line.trim();
    if (trimmed === '`'.repeat(32) + ' example') state = 1;
    else if (state === 2 && trimmed === '`'.repeat(32)) {
      examples.push([section, md.replace(/→/g, '\t'), html.replace(/→/g, '\t')]);
      state = 0; md = html = '';
    } else if (trimmed === '.' && state === 1) state = 2;
    else if (state === 1) md += line;
    else if (state === 2) html += line;
    else if (/^#+ /.test(line)) section = line.replace(/^#+ /, '').trim();
  }
  if (examples.length !== 652) throw Error('Expected 652 examples, got ' + examples.length);
  return examples;
}

const block = new Set('P H1 H2 H3 H4 H5 H6 UL OL LI BLOCKQUOTE PRE TABLE THEAD TBODY TR TH TD HR DIV BODY'.split(' '));
const semantic = new Set([...block, ...'CODE EM STRONG DEL A IMG BR INPUT'.split(' ')].filter(name => !['DIV', 'BODY', 'THEAD', 'TBODY'].includes(name)));
/** Structure and text only: what a reader sees, independent of serialisation. */
function canonical(html, {links = true} = {}) {
  const template = window.document.createElement('template');
  template.innerHTML = html;
  const walk = (node, pre) => {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) {
        let text = child.data;
        // Indentation between block elements is serialisation, not content.
        if (!text.trim() && /^(TABLE|THEAD|TBODY|TR|UL|OL|BLOCKQUOTE|DIV|#document-fragment)$/.test(node.nodeName)) continue;
        if (!pre) text = text.replace(/[ \t\r\n]+/g, ' ');
        out += text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        continue;
      }
      if (child.nodeType !== 1) continue;
      const name = child.nodeName;
      const inner = walk(child, pre || name === 'PRE');
      if (!semantic.has(name)) { out += inner; continue; }
      if (!links && name === 'IMG') continue;
      let attrs = '';
      if (name === 'A' && links) attrs = ' href=' + (child.getAttribute('href') ?? '');
      if (name === 'IMG') attrs = ' src=' + child.getAttribute('src') + ' alt=' + child.getAttribute('alt');
      if (name === 'OL' && child.hasAttribute('start')) attrs = ' start=' + child.getAttribute('start');
      if (name === 'TH' || name === 'TD') {
        const align = child.getAttribute('align') || child.style.textAlign;
        if (align) attrs = ' align=' + align;
      }
      if (name === 'INPUT') attrs = child.hasAttribute('checked') ? ' checked' : '';
      out += '<' + name + attrs + '>' + inner + '</' + name + '>';
    }
    return out;
  };
  return walk(template.content, false)
    // A final newline in a code block, and space next to block edges, are not visible.
    .replace(/\n<\/CODE><\/PRE>/g, '</CODE></PRE>')
    .replace(new RegExp(' ?(</?(?:' + [...block].join('|') + '|BR)(?: [^>]*)?>) ?', 'g'), '$1')
    .trim();
}

const parsers = {
  'chat-maker-core (chat profile)': md => {
    const parser = MarkdownStreamParser.forStreaming({tables: true, strikethrough: true, taskLists: true, autolinks: true});
    return parser.addChunk(md).output + parser.flush().output;
  },
  marked: md => marked.parse(md, {async: false}),
  'markdown-it (html, linkify)': (() => { const it = new MarkdownIt({html: true, linkify: true}); return md => it.render(md); })(),
  'micromark + gfm': md => micromark(md, {allowDangerousHtml: true, allowDangerousProtocol: true, extensions: [gfm()], htmlExtensions: [gfmHtml()]}),
};
const host = () => window.document.createElement('div');
const screens = {
  'chat-maker-core FieldRenderer': md => {
    const element = host(), renderer = new FieldRenderer(element);
    renderer.update(md, true);
    return element.innerHTML;
  },
  'streaming-markdown': md => {
    const element = host(), parser = smd.parser(smd.default_renderer(element));
    smd.parser_write(parser, md);
    smd.parser_end(parser);
    return element.innerHTML;
  },
  'react-markdown + remark-gfm': md => renderToStaticMarkup(React.createElement(ReactMarkdown, {remarkPlugins: [remarkGfm]}, md)),
  streamdown: md => renderToStaticMarkup(React.createElement(Streamdown, {mode: 'static', linkSafety: {enabled: false}}, md)),
};

const examples = spec();
const extensions = JSON.parse(readFileSync(new URL('fixtures/gfm.json', import.meta.url)));
const failures = {};
function score(name, render, cases, options) {
  let pass = 0;
  for (const [section, md, html] of cases) {
    let ok = false;
    try { ok = canonical(render(md), options) === canonical(html, options); } catch {}
    if (ok) pass++; else (failures[name] ??= []).push([section, md]);
  }
  return pass;
}
const raw = new Set(['HTML blocks', 'Raw HTML']);
const visible = examples.filter(([section]) => !raw.has(section));
let table = `| parser (HTML string) | CommonMark ${examples.length} | GFM cases ${extensions.length} |\n| --- | ---: | ---: |\n`;
for (const [name, render] of Object.entries(parsers))
  table += `| ${name} | ${score(name, render, examples)} | ${score(name, render, extensions)} |\n`;
table += `\n| safe renderer (DOM) | CommonMark, ${visible.length} without raw HTML sections | same, link targets and images ignored | GFM cases ${extensions.length} |\n| --- | ---: | ---: | ---: |\n`;
for (const [name, render] of Object.entries(screens))
  table += `| ${name} | ${score(name, render, visible)} | ${score(name + ' (no targets)', render, visible, {links: false})} | ${score(name, render, extensions)} |\n`;
console.log(table);
if (process.argv.includes('--failures')) writeFileSync(new URL('failures.json', import.meta.url), JSON.stringify(failures, null, 1));
