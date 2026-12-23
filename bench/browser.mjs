// Run from the repository root. No network calls outside this loopback origin.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const { outputFiles } = await build({
  stdin: { contents: `
    export {FieldRenderer,MarkdownStreamParser} from './dist/runtime.js';
    export {Parser,HtmlRenderer} from 'commonmark';
    export {marked} from 'marked';
  `, resolveDir: process.cwd() },
  write: false, format: 'esm', bundle: true, minify: true,
});
const pages = new Map([['/', '<!doctype html><meta name="viewport" content="width=device-width"><main></main>'],
  ['/comparisons.js', outputFiles[0].contents]]);
for (const name of ['index', 'stream.main', 'stream.worker']) {
  pages.set('/' + name + '.mjs', await readFile('stream/' + name + '.mjs'));
}
for (const size of [30, 600]) {
  const events = Array.from({ length:size }, (_, i) => JSON.stringify({
    id: 'm' + (i % 3), role: 'assistant',
    content: i < 3 ? '[start](https://example.org/)\n\n' : i % 9 < 3 ? '**Łódź**\n\n' : 'token ',
  }));
  pages.set('/test/' + size, events.join('\n') + '\n');
}
const server = createServer(({url}, res) => {
  const body = pages.get(url);
  if (!body) return res.writeHead(404).end();
  res.writeHead(200, {'Content-Type': url==='/' ? 'text/html' : url.startsWith('/test/') ?
    'application/x-ndjson' : 'text/javascript', 'Cache-Control':'no-store'}).end(body);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
let browser;
try {
  browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH, args:['--no-sandbox','--disable-dev-shm-usage']});
  const report={browser:browser.version(), runs:[]};
  for (const phone of [false,true]) {
    const viewport=phone?{width:390,height:844}:{width:1280,height:800};
    const page=await browser.newPage({viewport,isMobile:phone,hasTouch:phone});
    const cdp=await page.context().newCDPSession(page);
    const slowdown=phone?4:1;
    await cdp.send('Emulation.setCPUThrottlingRate',{rate:slowdown});
    await cdp.send('Performance.enable');
    await page.goto('http://127.0.0.1:'+server.address().port);
    const metrics=async()=>Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m=>[m.name,m.value]));
    const micro=await page.evaluate(async()=>{
      const {Parser,HtmlRenderer,FieldRenderer,MarkdownStreamParser,marked}=await import('/comparisons.js');
      const host=document.querySelector('main');
      const renderer=new FieldRenderer(host);
      let text='[anchor](https://example.org/)\n\n';
      renderer.update(text);
      const anchor=host.querySelector('a');
      for(let i=0;i<80;i++) renderer.update(text+='[link](https://example.org/)\n\n');
      renderer.update(text,true);
      if(!anchor || anchor!==host.querySelector('a') || host.querySelectorAll('a').length!==81)throw Error('link identity');
      host.replaceChildren();
      const tokens=Array.from({length:96},(_,i)=>i%4?'token ':'**ok**\n\n');
      const parser=new Parser(),writer=new HtmlRenderer();
      const run={
        incremental(){
          const md=MarkdownStreamParser.forStreaming({interactive:true});
          for(const token of tokens)md.addChunk(token);
          md.flush();
        },
        commonmarkFull(){
          let body='';
          for(const token of tokens)writer.render(parser.parse(body+=token));
        },
        markedFull(){
          let body='';
          for(const token of tokens)marked.parse(body+=token,{async:false});
        },
      };
      // Only constant, trusted strings in this DOM microbenchmark. Never provider text.
      const fixed='<a href="https://example.org/">link</a>';
      for(const action of ['appendChild','insertBefore','fragment','insertAdjacentHTML']){
        run[action]=()=>{
          const fragment=document.createDocumentFragment();
          for(let i=0;i<300;i++){
            if(action==='insertAdjacentHTML'){host.insertAdjacentHTML('beforeend',fixed);continue;}
            const a=document.createElement('a');
            a.setAttribute('href','https://example.org/');a.textContent='link';
            if(action==='fragment')fragment.appendChild(a);
            else if(action==='insertBefore')host.insertBefore(a,null);
            else host.appendChild(a);
          }
          if(action==='fragment')host.appendChild(fragment);
          if(host.childElementCount!==300)throw Error('DOM mismatch');
          host.replaceChildren();
        };
      }
      const samples={};
      const jobs=Object.entries(run);
      for(let i=0;i<9;i++){
        jobs.push(jobs.shift());
        for(const [name,fn] of jobs){
          const start=performance.now();
          fn();
          if(i>=2)(samples[name]??=[]).push(performance.now()-start);
        }
      }
      return Object.fromEntries(Object.entries(samples).map(([k,v])=>[k,v.sort((a,b)=>a-b)[3]]));
    });
    const streams=[];
    for(const mode of ['main','worker']){
      await page.evaluate(async mode=>{
        const {bindChatStream}=await import('/index.mjs');
        const host=document.querySelector('main');
        host.replaceChildren();
        window.stream=bindChatStream(host,{mode,workerUrl:'/stream.worker.mjs'});
      },mode);
      for(const size of [30,30,30,30,600,600,600,600,600]){
        const before=await metrics();
        const timing=await page.evaluate(async size=>{
          const host=document.querySelector('main');
          const start=performance.now();
          let first;
          const observer=new MutationObserver(()=>{if(host.textContent)first??=performance.now()-start;});
          observer.observe(host,{childList:true,subtree:true,characterData:true});
          await window.stream.start({url:'/test/'+size,protocol:'ndjson'});
          const ms=performance.now()-start;
          observer.disconnect();
          if(host.children.length!==3||host.querySelectorAll('a').length!==3||
             host.textContent.split('token').length-1!==Math.floor(size/9)*6+Math.max(0,size%9-3))throw Error('stream mismatch '+size+' '+host.textContent.length);
          return {first,ms};
        },size);
        const after=await metrics();
        streams.push({mode,size,...timing,mainTaskMs:1000*(after.TaskDuration-before.TaskDuration)});
      }
      await page.evaluate(()=>window.stream.dispose());
    }
    report.runs.push({viewport,slowdown,micro,streams});
    await page.close();
  }
  console.log(JSON.stringify(report,null,2));
} finally {
  await browser?.close();
  server.close();
}
