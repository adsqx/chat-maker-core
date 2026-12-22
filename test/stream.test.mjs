import test from 'node:test';
import assert from 'node:assert/strict';
import {ChatEngine, pickPath} from '@adsq/chat-maker-core';
import {createTemplateStream} from '@adsq/chat-maker-core/stream';
import {consume} from '@adsq/chat-maker-core/stream.main.mjs';
import {ProtocolFrames, allowedHref} from '@adsq/chat-maker-core/runtime';

test('Root: feed appends selected text without evaluating accessors', () => {
  const engine=new ChatEngine({idField:'id'});
  engine.feed({id:'m',role:'assistant',content:'One'});
  const [record]=engine.feed({id:'m',role:'assistant',content:' two', get hidden(){throw Error('accessor executed');}});
  assert.equal(pickPath(record,'other || content'),'One two');
  assert.equal(pickPath(record,'hidden'),undefined);
  assert.equal(pickPath(record,'__proto__.toString'),undefined);
});

test('Template stream: initialization stays lazy; disposal is terminal', async () => {
  assert.throws(()=>createTemplateStream({mode:'main',batchMs:-1}),RangeError);
  const api=createTemplateStream({mode:'worker',batchMs:16,maxBatchCost:128});
  api.dispose();
  await assert.rejects(api.start({url:'/unused'}),/Disposed/);
});

test('SSE: CRLF, multi-line frames, UTF-8 byte splits and termination', () => {
  const rows=[];
  const frames=new ProtocolFrames('sse',event=>rows.push(event));
  const input='data: {"text":\r\ndata: "Łódź 🇵🇱"}\r\n\r\ndata: [DONE]\n\ndata: not delivered\n\n';
  for(const byte of new TextEncoder().encode(input))frames.push(Uint8Array.of(byte));
  frames.finish();
  assert.equal(rows[0].value.text,'Łódź 🇵🇱');
  assert.equal(rows.length,2);
  assert.equal(rows[1].kind,'done');
});

test('Only absolute HTTPS links without credentials reach the link sink', () => {
  assert.equal(allowedHref('https://example.test/a'),'https://example.test/a');
  for(const value of ['javascript:1','//example.test','data:text/plain,N','https://user@example.test/'])assert.equal(allowedHref(value),null);
});

test('Worker-compatible engine: late projection, no hidden fields, repeated deltas, required done', async t => {
  const frames=[
    {turnId:'other',type:'error'},
    {turnId:'t',type:'delta',delta:'Hi',unselected:'PRIVATE_SENTINEL'},
    {turnId:'t',type:'delta',delta:'Hi'},
    {turnId:'t',type:'done'},
    {turnId:'t',type:'delta',delta:'Ignored'}
  ];
  let count=frames.length;
  t.mock.method(globalThis,'fetch',async()=>new Response(frames.slice(0,count).map(x=>JSON.stringify(x)).join('\n')));
  const request={url:'https://example.test/',roleField:'type',idField:'turnId',templateProtocol:{turnId:'t',requireRole:'delta',requireDone:true}};
  const run=async()=>{
    const result=[];
    let change;
    await consume(1,request,new AbortController().signal,p=>{
      result.push(p);
      if(result.length===1)change({add:{key:2,path:'delta',name:'late',custom:false}});
    },true,[{key:1,path:'delta',name:'answer',custom:false}],fn=>{change=fn;});
    return result;
  };
  const packets=await run();
  assert(!JSON.stringify(packets).includes('PRIVATE_SENTINEL'));
  assert.deepEqual(packets.at(-1).messages.map(m=>[m.field,m.content]),[['answer','HiHi'],['late','HiHi']]);
  count=3;
  assert.match((await run()).at(-1).error,/Missing turn completion/);
});

test('The message limit counts messages, not their bound fields, and can be raised', async t => {
  let count=1024;
  t.mock.method(globalThis,'fetch',async()=>new Response(Array.from({length:count},(_,i)=>JSON.stringify({id:'m'+i,role:'assistant',content:'text '+i,row:{n:i},complete:true})).join('\n')));
  const slots=['row','complete','content'].map((path,i)=>({key:i+1,path,name:path,custom:path!=='content',contentMode:'snapshot'}));
  const run=async(extra={})=>{
    const seen=new Map();let error;
    await consume(1,{url:'https://example.test/',idField:'id',...extra},new AbortController().signal,p=>{
      error??=p.error;
      for(const patch of p.patches)if(patch.id!==undefined)seen.set(patch.slot,(seen.get(patch.slot)??0)+1);
    },false,slots);
    return {error,seen:[...seen.values()]};
  };
  assert.deepEqual(await run(),{error:undefined,seen:[1024,1024,1024]});
  count=1025;
  assert.match((await run()).error,/Too many message/);
  assert.deepEqual(await run({maxMessages:4096}),{error:undefined,seen:[1025,1025,1025]});
  assert.throws(()=>createTemplateStream({mode:'main',maxMessages:0}),RangeError);
});
