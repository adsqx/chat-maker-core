import assert from 'node:assert/strict';
import test from 'node:test';
import {MarkdownStreamParser} from '@adsq/chat-maker-core/runtime';

const chat = {interactive: true, tables: true, strikethrough: true, taskLists: true, autolinks: true};
/** Final HTML, rebuilt from block patches as the DOM writer sees them. */
function render(pieces) {
  const parser = MarkdownStreamParser.forStreaming(chat), blocks = [];
  let output = '';
  for (const piece of [...pieces, null]) {
    const change = piece === null ? parser.flush() : parser.addChunk(piece);
    output += change.output;
    for (const patch of change.patches) blocks[patch.index] = patch.html ?? '';
  }
  assert.equal(blocks.join(''), output);
  return output;
}
const cases = {
  'table after text, without outer pipes': ['Totals:\na | b\n:-|--:\n1 | 2\n',
    '<p>Totals:</p>\n<table><thead><tr><th style="text-align: left">a</th><th style="text-align: right">b</th></tr></thead>' +
    '<tbody><tr><td style="text-align: left">1</td><td style="text-align: right">2</td></tr></tbody></table>\n'],
  'table in a list item': ['- item\n\n  | a |\n  |---|\n  | 1 |\n',
    '<ul>\n<li>\n<p>item</p>\n<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>1</td></tr></tbody></table>\n</li>\n</ul>\n'],
  'task list': ['- [ ] a\n- [x] **b**\n',
    '<ul>\n<li><input disabled="" type="checkbox"> a</li>\n<li><input checked="" disabled="" type="checkbox"> <strong>b</strong></li>\n</ul>\n'],
  'bare addresses': ['See www.example.com/a_(b). Also https://x.test/?q=1&y=2, `http://no.test` and <b>.\n',
    '<p>See <a href="https://www.example.com/a_(b)">www.example.com/a_(b)</a>. Also ' +
    '<a href="https://x.test/?q=1&amp;y=2">https://x.test/?q=1&amp;y=2</a>, <code>http://no.test</code> and <b>.</p>\n'],
  'no link inside a link or a word': ['[https://a.test](https://b.test) awww.x.test https:// www.\n',
    '<p><a href="https://b.test">https://a.test</a> awww.x.test https:// www.</p>\n'],
  'a later reference re-renders a table and a task': ['- [x] see [r]\n\n| [r] |\n|---|\n| https://c.test |\n\n[r]: https://d.test\n',
    '<ul>\n<li><input checked="" disabled="" type="checkbox"> see <a href="https://d.test">r</a></li>\n</ul>\n' +
    '<table><thead><tr><th><a href="https://d.test">r</a></th></tr></thead><tbody><tr><td><a href="https://c.test">https://c.test</a></td></tr></tbody></table>\n'],
};

test('chat GFM extensions give the same result for every split of the input', () => {
  for (const [name, [markdown, html]] of Object.entries(cases)) {
    assert.equal(render([markdown]), html, name);
    assert.equal(render([...markdown]), html, name + ' by character');
    for (let i = 1; i < markdown.length; i++)
      assert.equal(render([markdown.slice(0, i), markdown.slice(i)]), html, name + ' split at ' + i);
  }
});

test('the extensions are opt-in for the low-level parser', () => {
  const parser = MarkdownStreamParser.forStreaming({});
  assert.equal(parser.addChunk('- [ ] www.example.com\n').output + parser.flush().output,
    '<ul>\n<li>[ ] www.example.com</li>\n</ul>\n');
});
