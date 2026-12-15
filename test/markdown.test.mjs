import test from 'node:test';
import assert from 'node:assert/strict';
import {MarkdownStreamParser, HtmlStreamParser} from '@adsq/chat-maker-core/runtime';

const q='\x60',f=q.repeat(3)
const cases=[
 ['long-em','*'+'m'.repeat(123)+'*','<em>'+'m'.repeat(123)+'</em>'],
 ['long-strong','**'+'a'.repeat(256)+'**','<strong>'+'a'.repeat(256)+'</strong>'],
 ['double-code',q+q+' **x** '+q+'a'+q+' '+q+q,'<code> **x** '+q+'a'+q+' </code>'],
 ['double-code-heading','## '+q+q+'a *x*'+q+q+'\n','<h2><code>a *x*</code></h2>'],
 ['link-parens','[abc](https://example.test/a_(b))','<a href="https://example.test/a_(b)">abc</a>'],
 ['link-two-level','[abc](https://example.test/a_(b(c)))','<a href="https://example.test/a_(b(c))">abc</a>'],
 ['link-title','[abc](https://example.test/ "title (x)")','<a href="https://example.test/" title="title (x)">abc</a>'],
 ['quote-heading','> cytat\n# T\n','<blockquote>cytat</blockquote>\n<h1>T</h1>'],
 ['inline-hr','abc---\n','abc---\n'],
 ['plain-hr','---\n','<hr>\n'],
 ['url-long','[strona](https://example.test/'+'a'.repeat(241)+')','<a href="https://example.test/'+'a'.repeat(241)+'">strona</a>'],
 ['plain','Zażółć gęślą jaźń. 👩🏽‍💻 🇵🇱 e\u0301','Zażółć gęślą jaźń. 👩🏽‍💻 🇵🇱 e\u0301'],
 ['multiline','a\r\nb\r\n','a\r\nb\r\n'],
 ['strong','**bold** and *it*','<strong>bold</strong> and <em>it</em>'],
 ['tilde','~~usuń~~','<del>usuń</del>'],
 ['under','a_b_c','a_b_c'],
 ['under-close','_a_b','_a_b'],
 ['word-format','a __b__ c','a <strong>b</strong> c'],
 ['heading','## Wyciąg **ważny**\n','<h2>Wyciąg <strong>ważny</strong></h2>'],
 ['inline-heading','A # B\n','A # B\n'],
 ['plain-dash','piwo - sok','piwo - sok'],
 ['inline-code',q+'*x*'+q,'<code>*x*</code>'],
 ['code-tag',q+'<i> & B'+q,'<code>&lt;i&gt; &amp; B</code>'],
 ['fence',f+'ts\nconst x = "<p>"\n'+f+'\n','<pre><code class="language-ts">const x = "&lt;p&gt;"\n</code></pre>\n'],
 ['indented-fence','  '+f+'py\nx\n  '+f+'\npo','<pre><code class="language-py">x\n</code></pre>\npo'],
 ['eof-fence',f+'ts\nA & <B>','<pre><code class="language-ts">A &amp; &lt;B&gt;</code></pre>'],
 ['nested-list','- jeden\n  - dwa\n- trzy\n','<ul><li>jeden\n<ul><li>dwa\n</li></ul></li><li>trzy\n</li></ul>'],
 ['nested-ordered','1. jeden\n   1. dwa\n2. trzy\n','<ol><li>jeden\n<ol><li>dwa\n</li></ol></li><li>trzy\n</li></ol>'],
 ['list-dash','- dwa - trzy\n','<ul><li>dwa - trzy\n</li></ul>'],
 ['list-number','1. Punkt 1. i 2.\n','<ol><li>Punkt 1. i 2.\n</li></ol>'],
 ['table','| A | B |\n|---|---|\n| a | b |\n','<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>'],
 ['escaped-pipe','| A | B |\n|---|---|\n| a \\| b | c |\n','<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>a | b</td><td>c</td></tr></tbody></table>'],
 ['not-table','| A | B |','| A | B |'],
 ['two-pipes','| A |\n| B |\n','| A |\n| B |\n'],
 ['pipe-in-text','A | B | C','A | B | C'],
 ['quote','> **x**\n> **b**\n','<blockquote><strong>x</strong><br>\n<strong>b</strong></blockquote>\n'],
 ['link','[link](https://example.test/x)','<a href="https://example.test/x">link</a>'],
 ['unmatched','[A','[A'],
 ['unmatched2','_otwarte','_otwarte'],
 ['empty','','']
]
function splitUTF8(text,step) {
 const b=Buffer.from(text),decoder=new TextDecoder('utf-8',{fatal:true})
 const pieces=[]
 for(let i=0;i<b.length;i+=step){const part=decoder.decode(b.subarray(i,i+step),{stream:true});if(part)pieces.push(part)}
 const tail=decoder.decode();if(tail)pieces.push(tail)
 assert.equal(pieces.join(''),text)
 return pieces
}
function* partitions(text){
 yield [text]
 for(let i=0;i<=text.length;i++)yield [text.slice(0,i),text.slice(i)]
 for(const size of [1,2,3,7,23])yield splitUTF8(text,size)
 for(let seed=1;seed<=20;seed++){
  const parts=[];let state=seed
  for(let n=0;n<text.length;){
   state=(Math.imul(state,1664525)+1013904223)>>>0
   const size=1+(state%11)
   parts.push(text.slice(n,n+size));n+=size
  }
  yield parts
 }
}
function parse(parser,parts,validateState=false) {
 let html=''
 for(const s of parts){
  const step=parser.addChunk(s);html+=step.output
  if(validateState)assert.equal(step.state.cumulative,html)
 }
 const end=parser.flush();html+=end.output
 if(validateState){
  assert.equal(end.state.cumulative,html)
  assert.equal(end.pending,null)
  assert.equal(parser.flush().output,'')
 }
 return {html,cumulativeOK:end.state?.cumulative===html}
}

for (const [name,text,expected] of cases) {
  test('Markdown: ' + name, () => {
    for(const pieces of partitions(text)){
      assert.equal(parse(new MarkdownStreamParser(), pieces, true).html, expected);
      assert.equal(parse(MarkdownStreamParser.forStreaming(), pieces).html, expected);
    }
  });
}

test('Parser instances and snapshots are independent', () => {
const held=new MarkdownStreamParser()
const snapshot=held.addChunk('| A | B |\n').state
snapshot.currentTable.headerPending[0]='changed'
assert.deepEqual(held.snapshot().currentTable.headerPending,['A','B'])
const first=MarkdownStreamParser.forStreaming(), second=MarkdownStreamParser.forStreaming()
assert.equal(first.addChunk('**po').output,'')
assert.equal(second.addChunk('hej').output,'hej')
assert.equal(first.addChunk('le**').output,'<strong>pole</strong>')
assert.equal(second.flush().output,'')
});

function tokens(chunks){
 const parser=new HtmlStreamParser();
 const ops=[...chunks.flatMap(c=>parser.parseChunk(c)),...parser.finish()];
 const merged=[];
 for(const op of ops){
  if(op.type==='text'&&merged.at(-1)?.type==='text')merged.at(-1).content+=op.content;
  else merged.push(op);
 }
 return merged;
}
test('HTML: attributes, escaped text, unfinished tags and arbitrary splits', () => {
const cases=['x <1> y','2 < 7 and 9 > 1','<strong>Łódź 🇵🇱</strong>','<b>1</b><br/>2','<a title="a > b" href="https://example.test/">x</a>','<img src="x" onload="unwanted">','<span title="quote \' here">a</span>','<table><tr><th style="text-align: left">a</th></tr></table>','<code class="language-ts">a &lt; b</code>','unfinished <a','<svg><g/></svg>after','<1><2>','<b><em>last</em></b>'];
for(const value of cases){
 const full=tokens([value]);
 for(let i=0;i<=value.length;i++){assert.deepEqual(tokens([value.slice(0,i),value.slice(i)]),full);}
 assert.deepEqual(tokens([...value]),full);
}
assert.deepEqual(tokens(['x <1> y']),[{type:'text',content:'x <1> y'}]);
assert.deepEqual(tokens(['2 < 7 and 9 > 1']),[{type:'text',content:'2 < 7 and 9 > 1'}]);
assert.equal(tokens([cases[4]])[0].attrs.title,'a > b');
assert.equal(tokens([cases[5]])[0].attrs.onload,undefined);
assert.deepEqual(tokens(['unfinished <a']),[{type:'text',content:'unfinished <a'}]);
});
