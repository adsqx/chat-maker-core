/** Supply an unmodified https://spec.commonmark.org/0.31.2/spec.json.
 * The upstream fixtures are read locally, not bundled or fetched by this script. */
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {MarkdownStreamParser} from '@adsq/chat-maker-core/runtime';

const bytes=readFileSync(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'),'d431b29d97b6f73e69d547109cf5081578fac931e72afe95639ebe766c1b2a20');
const examples=JSON.parse(bytes.toString('utf8'));
assert.equal(examples.length,652);
let partitions=0;
function* cuts(text){
  yield [text];
  yield text.split('');
  for(let i=1;i<text.length;i++)yield [text.slice(0,i),text.slice(i)];
}
for(const {example,markdown,html} of examples){
  for(const pieces of cuts(markdown)){
    partitions++;
    for(const mode of [{},{tables:true,strikethrough:true,taskLists:true}]){
      const parser=MarkdownStreamParser.forStreaming({interactive:true,...mode});
      const projected=[];
      let result='';
      for(const value of [...pieces,null]){
        const change=value===null?parser.flush():parser.addChunk(value);
        result+=change.output;
        for(const patch of change.patches)projected[patch.index]=patch.html??'';
      }
      assert.equal(result,html,'raw output '+example);
      assert.equal(projected.join(''),html,'block projection '+example);
    }
  }
}
console.log({examples:examples.length,partitions,profiles:2});
