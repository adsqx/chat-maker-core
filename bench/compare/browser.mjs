/** A Chromium page with every renderer loaded. */
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {bundle} from './lib.mjs';

export async function open() {
  const out = await bundle("import {renderers} from './renderers.js'; window.renderers = renderers;", {format: 'iife'});
  const script = out.outputFiles.find(file => file.path.endsWith('.js')).contents;
  const server = createServer((request, response) => {
    if (request.url === '/app.js') return response.writeHead(200, {'content-type': 'text/javascript; charset=utf-8'}).end(Buffer.from(script));
    response.writeHead(200, {'content-type': 'text/html; charset=utf-8'})
      .end('<!doctype html><style>body{font:15px/1.5 system-ui;width:720px}</style><body><script src="/app.js"></script>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({executablePath: process.env.CHROMIUM_PATH});
  const url = 'http://127.0.0.1:' + server.address().port + '/';
  return {browser, url, async close() { await browser.close(); server.close(); }};
}
