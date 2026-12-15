import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatEngine, mergeStreamed } from '@adsq/chat-maker-core';
import { consume } from '@adsq/chat-maker-core/stream.main.mjs';
import { checkCursor } from '../dist/commonmark-adapter.js';

const frames = [
  {id:'m',role:'assistant',content:'ha',status:'searching',results:[{text:'A'},{text:'B'}]},
  {id:'m',content:'ha'},
  {id:'m',status:'found',results:[{text:'X'}]},
  {id:'m',status:null,results:null},
  {id:'m',status:'idle',results:[]},
];
async function run(t, values, fields, options = {}) {
  const response = values.map(v=>JSON.stringify(v)).join('\n');
  t.mock.method(globalThis,'fetch',async()=>new Response(response));
  const packets=[];
  await consume(1,{url:'https://example.test',batchMs:0,...options},
    new AbortController().signal,p=>packets.push(p),true,fields);
  assert.equal(packets.at(-1).error,undefined);
  assert.equal(packets.at(-1).done,true);
  return packets;
}

test('feed and mergeStreamed: absent preserves; null clears; deltas repeat; results replace',()=>{
  const engine=new ChatEngine();
  let standalone={};
  const rows=frames.map(frame=>{
    const row=engine.feed(frame)[0];
    standalone=mergeStreamed(standalone,frame);
    assert.deepEqual(row,standalone);
    return row;
  });
  assert.equal(rows[1].results,rows[0].results);
  assert.deepEqual(rows.map(row=>row.status),['searching','searching','found',null,'idle']);
  assert.deepEqual(rows.map(row=>row.results?.map(v=>v.text)),[['A','B'],['A','B'],['X'],undefined,[]]);
  assert.equal(rows.at(-1).content,'haha');
  assert.equal(rows[0].content,'ha');
  assert.equal(engine.feed({id:'m',content:null})[0].content,null);
  assert.equal(engine.feed({id:'m',content:'new'})[0].content,'new');
});

test('host field modes are exact own paths, not expressions or mutable settings',()=>{
  const fieldModes={'meta.status':'delta','meta.tool.list':'snapshot','choices[0].title':'snapshot'};
  const e=new ChatEngine({fieldModes});
  fieldModes['meta.status']='snapshot';
  const [row]=e.feed([
    {id:'m',meta:{status:'a',tool:{list:[1,2]}},choices:[{title:'past',content:'hi'}]},
    {id:'m',meta:{status:'b',tool:{list:[]}},choices:[{title:'next',content:'hi'}]},
  ]);
  assert.equal(row.meta.status,'ab');
  assert.deepEqual(row.meta.tool.list,[]);
  assert.equal(row.choices[0].title,'next');
  assert.equal(row.choices[0].content,'hihi');
  for(const fieldModes of [{bad:'other'},{'a || b':'snapshot'},{'x.constructor':'delta'},
    {'a[0]':'snapshot','a.0':'delta'},{get status(){throw Error('getter');}}]){
    assert.throws(()=>new ChatEngine({fieldModes}), TypeError);
  }
});

test('object snapshots replace the exact subtree, duplicate choice indexes append in order',()=>{
  const e=new ChatEngine({fieldModes:{card:'snapshot'}});
  const first=e.feed({id:'m',card:{old:1},choices:[{index:0,content:'x'}]})[0];
  const next=e.feed({id:'m',card:{now:2},choices:[{index:0,content:'a'},{index:0,content:'b'}]})[0];
  assert.equal(next.card.old,undefined);
  assert.equal(first.card.old,1);
  assert.equal(first.choices[0].content,'x');
  assert.equal(next.choices[0].content,'xab');
});

test('template: clear missing selections on null, empty list, shortened array and removed parent',async t=>{
  const packets=await run(t,frames,[
    {key:1,path:'status',custom:true},
    {key:2,path:'results[1].text',custom:true},
    {key:3,path:'results',custom:true,contentMode:'snapshot'},
    {key:4,path:'status',custom:true,contentMode:'delta'},
  ]);
  const changes=slot=>packets.flatMap(p=>p.patches).filter(p=>p.slot===slot).map(p=>p.selected);
  assert.deepEqual(changes(1),['searching','found',null,'idle']);
  assert.deepEqual(changes(2),['B',null]);
  assert.deepEqual(changes(3),[frames[0].results,frames[2].results,null,[]]);
  assert.deepEqual(changes(4),['searching','searchingfound',null,'idle']);
});

test('direct stream: shared field defaults and override, no hidden record transferred',async t=>{
  const values=frames.slice(0,3).map(row=>({...row,privateField:'UNSELECTED'}));
  const packets=await run(t,values,undefined,{additionalFields:[
    {name:'badge',path:'status'}, {name:'result',path:'results[1].text'},
    {name:'append',path:'status',contentMode:'delta'}
  ]});
  assert.equal(JSON.stringify(packets).includes('UNSELECTED'),false);
  assert.deepEqual(packets.at(-1).messages.map(m=>m.content),['haha','found','','searchingfound']);
});

test('template: null clears fallback, old branch does not leak after reappearance',async t=>{
  const packets=await run(t,[
    {group:{title:'A'},alt:'B'},{group:null},{alt:null},{group:{title:'C'}},
  ],[{key:1,path:'group.title || alt',custom:true}]);
  assert.deepEqual(packets.flatMap(p=>p.patches.map(change=>change.selected)),['A','B',null,'C']);
});

test('direct stream: explicit null clears the answer even before a new delta',async t=>{
  const packets=await run(t,[{content:'old'},{content:null},{content:'new'}]);
  assert.deepEqual(packets[1].patches[0].ops,[{type:'block',index:0,ops:null}]);
  assert.equal(packets.at(-1).messages[0].content,'new');
});

test('unexpected parser internals fail with a diagnostic instead of rendering partial text',()=>{
  for(const incompatible of [null,{}, {doc:{type:'document',_open:true}}]){
    assert.throws(()=>checkCursor(incompatible), /commonmark@0\.31\.2/);
  }
});

test('a long provisional tail reconciles across closing syntax and the next paragraph', async()=>{
  const {MarkdownStreamParser}=await import('@adsq/chat-maker-core/runtime');
  const parts=['`',...Array(90).fill('*'.repeat(257)),'`','\n\n','**done**'];
  const parser=MarkdownStreamParser.forStreaming({interactive:true});
  const visible=[];
  let text='';
  for(const chunk of [...parts,null]){
    const change=chunk===null?parser.flush():parser.addChunk(chunk);
    for(const block of change.patches)visible[block.index]=block.html??'';
    text+=change.output;
  }
  assert.equal(visible.join(''),text);
  assert.equal(text,'<p><code>'+'*'.repeat(90*257)+'</code></p>\n<p><strong>done</strong></p>\n');
});
