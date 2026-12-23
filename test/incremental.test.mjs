import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatEngine } from '@adsq/chat-maker-core';
import { projections } from '../dist/projection.js';

test('restore nested identity, keep earlier snapshots and finish only a live row', () => {
  const engine=new ChatEngine({idField:'meta.key',roleField:'meta.author',splitOnRoleChange:true});
  engine.setMessages([{meta:{key:42,author:'tool'},content:'before'}]);
  const first=engine.getMessages();
  const events=[];
  engine.feedChanges([{content:'1'},{meta:{key:42},content:'2'}],e=>events.push(e));
  assert.deepEqual(events.map(e=>[e.index,e.created,e.row.content]),[[0,false,'before1'],[0,false,'before12']]);
  assert.equal(first[0].content,'before');
  assert.equal(engine.finish(events[0].row),undefined);
  const second=engine.getMessages();
  assert.equal(engine.finish(events[1].row).complete,true);
  assert.equal(second[0].complete,undefined);
  assert.equal(engine.find('42','tool').complete,true);
});

test('reject entire batch including role headers and resume previous identity', () => {
  const engine=new ChatEngine({maxMessages:2});
  const snapshot=engine.feed({id:'a',role:'assistant',content:'a'});
  const events=[];
  assert.throws(()=>engine.feedChanges([{id:'a',role:'tool'},{id:'b'},{id:'c'}],e=>events.push(e)),/Too many/);
  assert.equal(engine.getMessages(),snapshot);
  assert.equal(events.length,0);
  assert.equal(engine.feed({content:'b'})[0].role,'assistant');
  assert.equal(engine.find('a').content,'ab');
  assert.equal(engine.feed({id:'c'}).length,2);
  assert.throws(()=>engine.feed({id:'d'}),/Too many/);
  assert.equal(engine.feed({content:'ok'})[1].id,'c');
});

test('indexed routes preserve registration order, fallbacks and unbinding',()=>{
  const calls=[];
  const slot=(key,path,messageId)=>({key,path,messageId,custom:true});
  const p=projections([slot(12,'b || a'),slot(4,'a','x'),slot(3,'a','other'),slot(7,'a || b')],
    (s,id,role,value)=>calls.push([s.key,value]),()=>{});
  p.accept('x','assistant',{a:'hi',b:'bye'});
  assert.deepEqual(calls.splice(0),[[12,'bye'],[4,'hi'],[7,'hi']]);
  p.change({remove:12});
  p.change({add:slot(2,'b','x')});
  p.accept('x','assistant',{b:null});
  assert.deepEqual(calls,[[2,'bye'],[2,null]]);
});

test('repeated custom headers survive a JSON history round trip',()=>{
  const options={idField:'meta.key',roleField:'meta.author',splitOnRoleChange:true};
  const source=new ChatEngine(options);
  const event={meta:{key:'turn',author:'tool'},content:'x'};
  source.feedChanges([event,event]);
  const restored=new ChatEngine(options);
  restored.setMessages(JSON.parse(JSON.stringify(source.getMessages())));
  assert.equal(restored.feed(event).length,1);
  assert.equal(restored.find('turn','tool').content,'xxx');
});

test('restore the most recent custom role for the same provider ID',()=>{
  const engine=new ChatEngine({roleField:'meta.role',splitOnRoleChange:true});
  engine.setMessages([
    {id:'m',meta:{role:'assistant'},content:'one'},
    {id:'m',meta:{role:'tool'},content:'two'}
  ]);
  assert.deepEqual(engine.feed({id:'m',content:'!'}).map(x=>x.content),['one','two!']);
  engine.setMessages([{id:'m',content:'default'}]);
  const rows=engine.feed({content:'!'});
  assert.equal(rows.length,1);
  assert.equal(rows[0].role,'assistant');
  assert.equal(rows[0].content,'default!');
});
