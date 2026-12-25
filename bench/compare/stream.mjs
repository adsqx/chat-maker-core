// Streaming cost, DOM churn and selection survival in Chromium.
// CHROMIUM_PATH=/path/to/chromium node stream.mjs
import {open} from './browser.mjs';

const budget = 2500;
const env = await open();
try {
  const page = await env.browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(env.url);
  await page.evaluate(() => {
    window.answer = length => {
      let text = '';
      for (let i = 1; text.length < length; i++) text += `## Step ${i}\n\nThe *alpha${i}* value is **ready**, see [the notes](https://example.com/${i}) and \`run(${i})\` for details about this part of the answer.\n\n` +
        '```js\nexport function step' + i + '(input) {\n  return input.map(item => item * ' + i + ');\n}\n```\n\n' +
        `| name | value |\n| --- | ---: |\n| first | ${i} |\n| second | ${i * 2} |\n\n- one item with some words\n- another item\n  - nested item ${i}\n\n`;
      return text.slice(0, length) + '\n\nTHE END';
    };
    window.yieldTask = () => new Promise(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(0);
    });
    window.mount = () => { document.body.replaceChildren(); return document.body.appendChild(document.createElement('div')); };
  });
  const names = await page.evaluate(() => Object.keys(window.renderers).filter(name => !/unsanitized/.test(name)));

  async function timed(name, length, chunk) {
    return page.evaluate(async ({name, length, chunk, budget}) => {
      const host = mount(), view = renderers[name](host), text = answer(length);
      const start = performance.now();
      let at = 0, laidOut = 0;
      while (at < text.length && performance.now() - start < budget) {
        const next = Math.min(at + chunk, text.length);
        view.update(text.slice(0, next), text.slice(at, next));
        at = next;
        // Layout once per 100 characters, and let deferred rendering run.
        if (at - laidOut >= 100 || at === text.length) { host.offsetHeight; laidOut = at; await yieldTask(); }
      }
      if (at < text.length) return {done: at / text.length};
      view.finish(text);
      await yieldTask();
      host.offsetHeight;
      const ms = performance.now() - start;
      await new Promise(resolve => setTimeout(resolve, 50));
      return {ms, ok: host.textContent.includes('THE END')};
    }, {name, length, chunk, budget});
  }
  /** One run shows that a library exceeds the budget; faster ones get the median of three. */
  async function sampled(...args) {
    const first = await timed(...args);
    if (first.done !== undefined || first.ms > 1500) return first;
    const runs = [first, await timed(...args), await timed(...args)].filter(run => run.done === undefined);
    return runs.sort((a, b) => a.ms - b.ms)[runs.length >> 1];
  }
  const cell = result => result.done === undefined
    ? (result.ok ? '' : '(wrong output) ') + (result.ms < 100 ? result.ms.toFixed(0) : Math.round(result.ms)) + ' ms'
    : `over ${budget / 1000} s (${Math.round(result.done * 100)}% done)`;

  console.log(`Chromium ${env.browser.version()}, median of three runs (one when over 1.5 s), stopped after ${budget / 1000} s.\n`);
  console.log('| renderer | 20k chars, 4 per update | 20k chars, 100 per update | 100k chars, 100 per update |\n| --- | ---: | ---: | ---: |');
  for (const name of names) {
    const row = [await sampled(name, 20_000, 4), await sampled(name, 20_000, 100), await sampled(name, 100_000, 100)];
    console.log(`| ${name} | ${row.map(cell).join(' | ')} |`);
  }

  console.log('\n20k characters, 100 per update: nodes removed while streaming, and a selection made early on.\n');
  console.log('| renderer | DOM nodes removed | selection in the first paragraph | selection in a growing code block |\n| --- | ---: | --- | --- |');
  for (const name of names) {
    const result = await page.evaluate(async name => {
      const select = node => {
        const range = document.createRange();
        range.setStart(node, 0);
        range.setEnd(node, Math.min(5, node.length));
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        return getSelection().toString();
      };
      const find = (host, test) => {
        const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) if (test(node)) return node;
      };
      async function run(text, chooses, at) {
        const host = mount(), view = renderers[name](host);
        let removed = 0, selected, node;
        const observer = new MutationObserver(records => {
          for (const record of records) for (const gone of record.removedNodes) {
            removed++;
            if (gone.nodeType === 1) removed += document.createTreeWalker(gone, NodeFilter.SHOW_ALL).nextNode() ? gone.querySelectorAll('*').length : 0;
          }
        });
        observer.observe(host, {childList: true, subtree: true});
        for (let from = 0; from < text.length; from += 100) {
          view.update(text.slice(0, from + 100), text.slice(from, from + 100));
          await yieldTask();
          if (selected === undefined && from >= at) {
            node = find(host, chooses);
            if (node) selected = select(node);
          }
        }
        view.finish(text);
        await new Promise(resolve => setTimeout(resolve, 50));
        observer.disconnect();
        const kept = selected !== undefined && node.isConnected && getSelection().toString() === selected;
        return {removed, kept: selected === undefined ? 'not tested' : kept ? 'kept' : 'lost'};
      }
      const first = await run(answer(20_000), node => node.data.includes('alpha1'), 1500);
      let code = '```js\n';
      for (let i = 0; i < 120; i++) code += 'const value' + i + ' = ' + i + ';\n';
      const block = await run(code + '```\n', node => node.data.includes('value0'), 600);
      return {removed: first.removed, first: first.kept, block: block.kept};
    }, name);
    console.log(`| ${name} | ${result.removed} | ${result.first} | ${result.block} |`);
  }
  if (errors.length) console.log('\nPage errors: ' + [...new Set(errors)].slice(0, 5).join('; '));
} finally {
  await env.close();
}
