import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,mkdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {writeJsonAtomic} from '../automation/store.mjs';

test('concurrent writes to the same JSON file complete in submission order',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'atomic-json-test-'));
  try{
    const file=path.join(dir,'source.json');
    const values=Array.from({length:100},(_,index)=>({index,body:'x'.repeat(10000)}));
    await Promise.all(values.map(value=>writeJsonAtomic(file,value)));
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')),values.at(-1));
    assert.deepEqual(await readdir(dir),['source.json']);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('failed rename cleans its temporary file and does not poison later writes',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'atomic-json-failure-'));
  try{
    const file=path.join(dir,'source.json');
    await mkdir(file);
    const failures=await Promise.allSettled([writeJsonAtomic(file,{a:1}),writeJsonAtomic(file,{a:2})]);
    assert.ok(failures.every(result=>result.status==='rejected'));
    assert.deepEqual(await readdir(dir),['source.json']);
    await rm(file,{recursive:true});
    const value={a:3};const pending=writeJsonAtomic(file,value);value.a=4;
    await pending;
    assert.deepEqual(JSON.parse(await readFile(file,'utf8')),{a:3});
  }finally{await rm(dir,{recursive:true,force:true});}
});
