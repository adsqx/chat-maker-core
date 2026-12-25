/** Real-browser checks for ./dom: scroll following, copy buttons, highlighting and
 * selection while an answer streams. CHROMIUM_PATH=/path/to/chromium npm run test:browser */
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';

const root = new URL('../../dist/', import.meta.url);
const page_ = `<!doctype html><meta name="viewport" content="width=device-width"><style>
body{font:15px/1.5 system-ui;margin:0;padding:8px}
#scroller{height:70vh;overflow:auto;border:1px solid #ccc;padding:8px}
pre{background:#f6f8fa;padding:8px;overflow:auto;position:relative}
pre>[data-chat-ui]{position:absolute;right:6px;top:6px;user-select:none}
::highlight(chat-keyword){color:#cf222e}
table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:2px 8px}
</style><div id="scroller"><div id="answer"></div></div>`;
const server = createServer(async (request, response) => {
  if (request.url === '/') return response.writeHead(200, {'content-type': 'text/html'}).end(page_);
  try {
    const body = await readFile(new URL('.' + request.url, root));
    response.writeHead(200, {'content-type': 'text/javascript'}).end(body);
  } catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
try {
  for (const device of [{viewport: {width: 1000, height: 700}}, {viewport: {width: 390, height: 780}, hasTouch: true, isMobile: true}]) {
    const context = await browser.newContext({...device, permissions: ['clipboard-read', 'clipboard-write']});
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + server.address().port + '/');
    await page.evaluate(async () => {
      const [{FieldRenderer}, dom] = await Promise.all([import('/field-renderer.js'), import('/dom.js')]);
      const scroller = document.querySelector('#scroller'), host = document.querySelector('#answer');
      const renderer = new FieldRenderer(host);
      window.text = '';
      window.write = chunk => { window.text += chunk; renderer.update(window.text); };
      window.finish = () => renderer.update(window.text, true);
      window.stick = dom.stickToBottom(scroller);
      window.blocks = dom.codeBlocks(host, {
        highlight: code => [...code.matchAll(/\b(const|return)\b/g)].map(m => [m.index, m.index + m[0].length, 'keyword']),
        decorate(pre, code, language) {
          if (language !== 'math') return;
          let view = pre.querySelector(':scope > output');
          if (!view) { view = document.createElement('output'); view.setAttribute('data-chat-ui', 'math'); pre.append(view); }
          view.textContent = 'preview: ' + code.trim();
        },
      });
    });
    const settle = () => page.waitForTimeout(150);
    const distance = () => page.$eval('#scroller', el => el.scrollHeight - el.scrollTop - el.clientHeight);
    await page.evaluate(() => { write('A first paragraph to select.\n\n```js\nconst a = 1;\n'); });
    await settle();
    await page.evaluate(() => {
      const node = document.querySelector('p').firstChild, range = document.createRange();
      range.setStart(node, 2); range.setEnd(node, 7);
      getSelection().addRange(range);
      window.button = document.querySelector('pre > button');
    });
    for (let i = 0; i < 40; i++) await page.evaluate(n => write('const v' + n + ' = ' + n + ';\n'), i);
    await page.evaluate(() => write('```\n\n```math\nx^2\n'));
    for (let i = 0; i < 30; i++) await page.evaluate(n => write('y_' + n + '\n'), i);
    await settle();
    assert(await distance() < 24, 'follows the end while streaming');
    assert.equal(await page.evaluate(() => getSelection().toString()), 'first');
    assert.equal(await page.evaluate(() => document.querySelector('pre > button') === window.button), true);
    assert.equal(await page.evaluate(() => CSS.highlights.get('chat-keyword').size), 41);
    assert.match(await page.textContent('output'), /preview: x\^2/);
    assert(!(await page.textContent('code')).includes('Copy'));
    assert.equal(await page.evaluate(async () => {
      // Solid runs a ref while the element is still in its template, which has no window.
      const template = document.createElement('template'), dom = await import('/dom.js');
      template.innerHTML = '<div><pre><code class="language-js">const a = 1</code></pre></div>';
      const box = template.content.firstChild, blocks = dom.codeBlocks(box), stick = dom.stickToBottom(box);
      document.body.append(box);
      await new Promise(done => setTimeout(done, 100));
      const found = box.querySelectorAll('pre > button').length;
      blocks.dispose(); stick.dispose(); box.remove();
      return found;
    }), 1, 'code blocks start on an element that is not on the page yet');
    assert(!(await page.locator('pre').nth(1).locator('code').textContent()).includes('preview'));

    await page.$eval('#scroller', el => { el.scrollTop = 0; });
    await settle();
    assert.equal(await page.evaluate(() => stick.atBottom), false);
    await page.evaluate(() => write('more\nmore\nmore\n'));
    await settle();
    assert.equal(await page.$eval('#scroller', el => el.scrollTop), 0, 'does not pull the reader back');
    await page.evaluate(() => stick.scrollToBottom());
    assert(await distance() < 2);
    await page.evaluate(() => { write('```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n- [x] done\n- [ ] open https://example.com.\n'); finish(); });
    await settle();
    assert.deepEqual(await page.$$eval('input', boxes => boxes.map(box => [box.type, box.disabled, box.checked])),
      [['checkbox', true, true], ['checkbox', true, false]]);
    assert.equal(await page.getAttribute('li a', 'href'), 'https://example.com');
    assert.equal(await page.locator('table td').count(), 2);
    await page.click('pre > button >> nth=0');
    assert.match(await page.evaluate(() => navigator.clipboard.readText()), /^const a = 1;\nconst v0/);
    assert.equal(await page.textContent('pre > button >> nth=0'), 'Copied');
    if (process.env.SCREENSHOT) await page.screenshot({path: `${process.env.SCREENSHOT}-${device.viewport.width}.png`});
    await page.evaluate(() => { blocks.dispose(); stick.dispose(); });
    assert.equal(await page.locator('[data-chat-ui="copy"]').count(), 0);
    assert.equal(await page.evaluate(() => CSS.highlights.get('chat-keyword').size), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log('dom browser checks passed at 1000 px and 390 px');
} finally {
  await browser.close();
  server.close();
}
