import { test } from 'node:test';
import assert from 'node:assert/strict';
import {ChatEngine, FieldCodec, pickPath} from '@adsq/chat-maker-core';
import {consume} from '@adsq/chat-maker-core/stream.main.mjs';
import {compilePath, fieldText} from '@adsq/chat-maker-core/runtime';

test('Braced and bare selectors use the same own-data grammar, including after a nested feed', () => {
  const path='tree[0].'.repeat(60)+'label';
  let nested={label:'ła'};
  for(let i=0;i<60;i++)nested={tree:[nested]};
  const engine=new ChatEngine({contentField:path});
  const chunk={id:'a',...nested};
  const [record]=engine.feed([chunk,chunk]);
  assert.equal(pickPath(record,'{{ '+path+' }}'),'łała');
  assert.equal(pickPath(record,'missing || '+path),'łała');
  assert.equal(pickPath(record,'{{missing || '+path+'}}'),'łała');
  assert.equal(pickPath(record,'{{tree[0].constructor}}'),undefined);
  assert.deepEqual(compilePath('{{caller()}}'),[]);
  let touched=false;
  assert.equal(pickPath({get label(){touched=true;}},'label'),undefined);
  assert.equal(touched,false);
});

test('Alternating ids, role headers, split roles and identical deltas survive restore',()=>{
  const e=new ChatEngine({splitOnRoleChange:true});
  const rows=e.feed([
    {id:'a',role:'assistant'},{id:'a',content:'ha'},
    {id:'b',role:'tool',content:'b'},{id:'a',content:'ha'},{id:'b',content:'b'},
    {id:'a',role:'tool',content:'x'}
  ]);
  assert.deepEqual(rows.map(({id,role,content})=>[id,role,content]),[
    ['a','assistant','haha'],['b','tool','bb'],['a','tool','x']
  ]);
  e.reset();e.setMessages(rows);
  const extended=e.feed({id:'b',content:'!'});
  assert.equal(extended[1].content,'bb!');
  assert.equal(rows[1].content,'bb');
  const current=e.find('b','tool');
  assert.equal(e.finish(current).complete,true);
  assert.equal(e.finish(current),undefined);
  assert.equal(e.find('b','tool').content,'bb!');
});

test('A replacement snapshot advances only its own field, including same-length corrections',()=>{
  const e=new ChatEngine({contentMode:'snapshot'});
  const codec=new FieldCodec(),sibling=new FieldCodec();
  const write=content=>codec.write(e.feed({id:'a',content})[0].content,'snapshot');
  assert.equal(write('Hello').ops[0].ops[1].content,'Hello');
  sibling.write('Keep');
  assert.equal(write('Hello+').ops[0].content,'+');
  const fixed=write('World+');
  assert.equal(fixed.reset,undefined);
  assert.equal(fixed.ops[0].ops[1].content,'World+');
  assert.equal(sibling.write('Keep!').ops[0].content,'!');
  assert.deepEqual(write('').ops,[{type:'block',index:0,ops:null}]);
  assert.equal(fieldText(['A',{text:'B'}]),'AB');
});

test('Field codec and byte-stream consumer agree on partial Markdown and unfinished HTML',async t=>{
  const chunks=['**Hel','lo**',' &amp; ','ha','ha',' <open'];
  const engine=new ChatEngine(),codec=new FieldCodec();
  const ops=[];
  for(const content of chunks){
    const row=engine.feed({id:'m',content})[0];
    ops.push(...codec.write(row.content).ops);
  }
  ops.push(...codec.finish().ops);
  assert.deepEqual(codec.finish().ops,[]);
  const body=chunks.map(content=>JSON.stringify({id:'m',content})).join('\n');
  t.mock.method(globalThis,'fetch',async()=>new Response(body));
  const packets=[];
  await consume(1,{url:'https://example.test',batchMs:0},new AbortController().signal,p=>packets.push(p),true);
  assert.equal(packets.at(-1).messages[0].content,chunks.join(''));
  const network=packets.flatMap(p=>p.patches.flatMap(p=>p.ops));
  // The transport can coalesce adjacent text, never change markup boundaries.
  const normalize=ops=>ops.reduce((out,op)=>{
    if(op.type==='text'&&out.at(-1)?.type==='text')out.at(-1).content+=op.content;
    else out.push({...op});
    return out;
  },[]);
  assert.deepEqual(normalize(network),normalize(ops));
});

test('A rejected payload cannot consume a valid prefix of the same host batch',()=>{
  const e=new ChatEngine();
  e.feed({id:'a',content:'original'});
  assert.throws(()=>e.feed([{id:'a',content:'will not commit'},{id:'b',content:'a'.repeat(2_000_001)}]),RangeError);
  assert.equal(e.getMessages()[0].content,'original');
});
