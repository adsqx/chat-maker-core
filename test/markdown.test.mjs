import test from 'node:test';
import assert from 'node:assert/strict';
import {MarkdownStreamParser, HtmlStreamParser} from '@adsq/chat-maker-core/runtime';

const q='\x60',f=q.repeat(3)
const cases=[
 ['long-em','*'+'m'.repeat(123)+'*','<p><em>'+'m'.repeat(123)+'</em></p>\n'],
 ['long-strong','**'+'a'.repeat(256)+'**','<p><strong>'+'a'.repeat(256)+'</strong></p>\n'],
 ['double-code',q+q+' **x** '+q+'a'+q+' '+q+q,"<p><code>**x** `a`</code></p>\n"],
 ['double-code-heading','## '+q+q+'a *x*'+q+q+'\n',"<h2><code>a *x*</code></h2>\n"],
 ['link-parens','[abc](https://example.test/a_(b))','<p><a href="https://example.test/a_(b)">abc</a></p>\n'],
 ['link-two-level','[abc](https://example.test/a_(b(c)))','<p><a href="https://example.test/a_(b(c))">abc</a></p>\n'],
 ['link-title','[abc](https://example.test/ "title (x)")','<p><a href="https://example.test/" title="title (x)">abc</a></p>\n'],
 ['quote-heading','> cytat\n# T\n',"<blockquote>\n<p>cytat</p>\n</blockquote>\n<h1>T</h1>\n"],
 ['inline-hr','abc---\n',"<p>abc---</p>\n"],
 ['plain-hr','---\n',"<hr />\n"],
 ['url-long','[strona](https://example.test/'+'a'.repeat(241)+')','<p><a href="https://example.test/'+'a'.repeat(241)+'">strona</a></p>\n'],
 ['plain','Zażółć gęślą jaźń. 👩🏽‍💻 🇵🇱 e\u0301','<p>Zażółć gęślą jaźń. 👩🏽‍💻 🇵🇱 e\u0301</p>\n'],
 ['multiline','a\r\nb\r\n',"<p>a\nb</p>\n"],
 ['strong','**bold** and *it*','<p><strong>bold</strong> and <em>it</em></p>\n'],
 ['tilde','~~usuń~~','<p><del>usuń</del></p>\n'],
 ['under','a_b_c','<p>a_b_c</p>\n'],
 ['under-close','_a_b','<p>_a_b</p>\n'],
 ['word-format','a __b__ c','<p>a <strong>b</strong> c</p>\n'],
 ['heading','## Wyciąg **ważny**\n',"<h2>Wyciąg <strong>ważny</strong></h2>\n"],
 ['inline-heading','A # B\n',"<p>A # B</p>\n"],
 ['plain-dash','piwo - sok','<p>piwo - sok</p>\n'],
 ['inline-code',q+'*x*'+q,'<p><code>*x*</code></p>\n'],
 ['code-tag',q+'<i> & B'+q,'<p><code>&lt;i&gt; &amp; B</code></p>\n'],
 ['fence',f+'ts\nconst x = "<p>"\n'+f+'\n',"<pre><code class=\"language-ts\">const x = &quot;&lt;p&gt;&quot;\n</code></pre>\n"],
 ['indented-fence','  '+f+'py\nx\n  '+f+'\npo',"<pre><code class=\"language-py\">x\n</code></pre>\n<p>po</p>\n"],
 ['eof-fence',f+'ts\nA & <B>',"<pre><code class=\"language-ts\">A &amp; &lt;B&gt;\n</code></pre>\n"],
 ['nested-list','- jeden\n  - dwa\n- trzy\n',"<ul>\n<li>jeden\n<ul>\n<li>dwa</li>\n</ul>\n</li>\n<li>trzy</li>\n</ul>\n"],
 ['nested-ordered','1. jeden\n   1. dwa\n2. trzy\n',"<ol>\n<li>jeden\n<ol>\n<li>dwa</li>\n</ol>\n</li>\n<li>trzy</li>\n</ol>\n"],
 ['list-dash','- dwa - trzy\n',"<ul>\n<li>dwa - trzy</li>\n</ul>\n"],
 ['list-number','1. Punkt 1. i 2.\n',"<ol>\n<li>Punkt 1. i 2.</li>\n</ol>\n"],
 ['table','| A | B |\n|---|---|\n| a | b |\n','<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>a</td><td>b</td></tr></tbody></table>'+'\n'],
 ['escaped-pipe','| A | B |\n|---|---|\n| a \\| b | c |\n','<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>a | b</td><td>c</td></tr></tbody></table>'+'\n'],
 ['not-table','| A | B |','<p>| A | B |</p>\n'],
 ['two-pipes','| A |\n| B |\n',"<p>| A |\n| B |</p>\n"],
 ['pipe-in-text','A | B | C','<p>A | B | C</p>\n'],
 ['quote','> **x**\n> **b**\n',"<blockquote>\n<p><strong>x</strong>\n<strong>b</strong></p>\n</blockquote>\n"],
 ['link','[link](https://example.test/x)','<p><a href="https://example.test/x">link</a></p>\n'],
 ['unmatched','[A','<p>[A</p>\n'],
 ['unmatched2','_otwarte','<p>_otwarte</p>\n'],
 ['empty','',""]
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

const chat={interactive:true,tables:true,strikethrough:true};
for (const [name,text,expected] of cases) {
  test('Markdown: ' + name, () => {
    for(const pieces of partitions(text)){
      assert.equal(parse(new MarkdownStreamParser(chat), pieces, true).html, expected);
      assert.equal(parse(MarkdownStreamParser.forStreaming(chat), pieces).html, expected);
    }
  });
}

test('Parser instances and snapshots are independent', () => {
const held=new MarkdownStreamParser()
const snapshot=held.addChunk('| A | B |\n').state
snapshot.cumulative='changed'
assert.equal(held.snapshot().cumulative,'')
const first=MarkdownStreamParser.forStreaming(chat), second=MarkdownStreamParser.forStreaming(chat)
assert.equal(first.addChunk('**po').output,'')
assert.equal(second.addChunk('hej').patches[0].html,'<p>hej</p>\n')
assert.equal(first.addChunk('le**').patches[0].html,'<p><strong>pole</strong></p>\n')
assert.equal(second.flush().output,'<p>hej</p>\n')
assert.equal(first.flush().output,'<p><strong>pole</strong></p>\n')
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

test('late label definitions only revise dependent blocks; the first definition wins',()=>{
  const stream=MarkdownStreamParser.forStreaming(chat);
  const first=stream.addChunk('A **first**\n\n[doc][id]\n\nunchanged\n\n');
  assert.deepEqual(first.patches.map(b=>b.index),[0,1,2]);
  const next=stream.addChunk('[id]: https://example.test/a\n\n[id]: https://example.test/b\n\n');
  assert.deepEqual(next.patches,[{index:1,html:'<p><a href="https://example.test/a">doc</a></p>\n'}]);
  assert.equal(stream.flush().output,'');
});
test('chat extensions preserve nested formatting without rewriting inline code',()=>{
  const stream=MarkdownStreamParser.forStreaming(chat);
  stream.addChunk('| ~~Net~~ | Values |\n|:---|---:|\n| ~~**A**~~ | '+q+'~~x~~'+q+' |');
  assert.equal(stream.flush().output,'<table><thead><tr><th style="text-align: left"><del>Net</del></th><th style="text-align: right">Values</th></tr></thead><tbody><tr><td style="text-align: left"><del><strong>A</strong></del></td><td style="text-align: right"><code>~~x~~</code></td></tr></tbody></table>\n');
});
test('open Setext and long ambiguous tails stay revisable through completion',()=>{
  const stream=MarkdownStreamParser.forStreaming(chat);
  stream.addChunk('Title\n');
  assert.equal(stream.addChunk('====\n\n').patches[0].html,'<h1>Title</h1>\n');
  const raw='hello *a* '.repeat(130);
  stream.addChunk(raw);
  assert.equal(stream.addChunk('**new**').patches[0].tail,'**new**');
  assert.match(stream.flush().patches[0].html,/<strong>new<\/strong><\/p>\n$/);
});
test('unindented fenced code extends by suffix and retains the terminal line feed',()=>{
  const stream=MarkdownStreamParser.forStreaming(chat);
  stream.addChunk(f+'ts\nfoo');
  const next=stream.addChunk('Bar\n<b>\n').patches[0];
  assert.equal(next.beforeLF,true);
  assert.equal(next.append,'Bar\n<b>');
  assert.equal(next.html,'<pre><code class="language-ts">fooBar\n&lt;b&gt;\n</code></pre>\n');
  assert.equal(stream.flush().output,next.html);
});
