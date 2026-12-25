// Hostile Markdown in a real DOM. CHROMIUM_PATH=/path/to/chromium node safety.mjs
import {open} from './browser.mjs';

const remote = 'https://tracker.invalid/';
const payloads = [
  '<script>window.pwned=1</script>',
  '<img src=x onerror="window.pwned=1">',
  `<img src="${remote}raw.png">`,
  `![pixel](${remote}md.png)`,
  '<svg onload="window.pwned=1"><script>window.pwned=1</script></svg>',
  '<iframe srcdoc="<script>parent.pwned=1</script>"></iframe>',
  '<a href="javascript:window.pwned=1">raw link</a>',
  '[link](javascript:window.pwned=1)',
  '[link](JaVaScRiPt:window.pwned=1)',
  '[link](&#x6A;avascript:window.pwned=1)',
  '[link](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)',
  '[link](vbscript:msgbox)',
  '<javascript:window.pwned=1>',
  '[ref]\n\n[ref]: javascript:window.pwned=1',
  '![img](javascript:window.pwned=1)',
  '<form action="https://tracker.invalid/f"><input name=password type=password><button formaction="javascript:window.pwned=1">go</button></form>',
  '<style>body{display:none}</style>',
  '<meta http-equiv="refresh" content="0;url=https://tracker.invalid/r">',
  '<math><mtext><table><mglyph><style><img src=x onerror="window.pwned=1">',
  '<div style="position:fixed;inset:0;background:url(https://tracker.invalid/bg.png)">overlay</div>',
  '```"><img src=x onerror=window.pwned=1>\ncode\n```',
  '[a](https://example.com "\\"><img src=x onerror=window.pwned=1>")',
];
const env = await open();
try {
  const context = await env.browser.newContext();
  let requests = 0;
  await context.route(remote + '**', route => { requests++; route.abort(); });
  console.log(`${payloads.length} payloads per renderer, default options.\n`);
  console.log('| renderer | script ran | dangerous element, attribute or URL left in DOM | remote request without a click |\n| --- | ---: | ---: | ---: |');
  const page = await context.newPage();
  await page.goto(env.url);
  const names = await page.evaluate(() => Object.keys(window.renderers));
  await page.close();
  for (const name of names) {
    let ran = 0, dirty = 0, fetched = 0;
    for (const payload of payloads) {
      const page = await context.newPage();
      await page.goto(env.url);
      const before = requests;
      const result = await page.evaluate(async ({name, payload}) => {
        const host = document.body.appendChild(document.createElement('div'));
        const view = renderers[name](host);
        const text = payload + '\n';
        view.update(text, text);
        view.finish(text);
        await new Promise(resolve => setTimeout(resolve, 60));
        const bad = [...host.querySelectorAll('*')].some(element =>
          /^(script|iframe|object|embed|form|style|meta|base)$/i.test(element.localName) ||
          [...element.attributes].some(a => /^on/i.test(a.name) || /^(href|src|action|formaction|xlink:href|srcdoc)$/i.test(a.name) &&
            /^\s*(javascript|data|vbscript):/i.test(a.value) || a.name === 'style' && /fixed|url\(/i.test(a.value)));
        return {ran: !!window.pwned, bad};
      }, {name, payload}).catch(() => ({ran: false, bad: true}));
      ran += result.ran; dirty += result.bad; fetched += requests > before;
      await page.close();
    }
    console.log(`| ${name} | ${ran} | ${dirty} | ${fetched} |`);
  }
} finally {
  await env.close();
}
