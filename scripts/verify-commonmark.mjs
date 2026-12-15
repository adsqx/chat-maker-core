/** CI check only. No corpus download at build, install or runtime. */
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const check=fileURLToPath(new URL('./check-commonmark.mjs',import.meta.url));
const verify=path=>execFileSync(process.execPath,[check,path],{stdio:'inherit'});
if(process.argv[2])verify(process.argv[2]);
else{
  const path=mkdtempSync(join(tmpdir(),'chat-maker-spec-'));
  try{
    const target=join(path,'spec.json');
    const response=await fetch('https://spec.commonmark.org/0.31.2/spec.json',{
      redirect:'error',signal:AbortSignal.timeout(30000)
    });
    if(!response.ok)throw Error('CommonMark fixture download returned HTTP '+response.status);
    writeFileSync(target,new Uint8Array(await response.arrayBuffer()));
    verify(target); // check-commonmark verifies the pinned SHA before JSON decoding
  }finally{rmSync(path,{recursive:true,force:true});}
}
