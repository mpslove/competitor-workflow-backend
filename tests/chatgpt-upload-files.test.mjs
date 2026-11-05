import test from 'node:test';
import assert from 'node:assert/strict';
import {uploadComposerFiles} from '../automation/chatgpt-upload-files.mjs';
for(const state of [{ready:true,attachmentCount:1},{busy:true,attachmentCount:0},{failed:true,attachmentCount:0}])test(`upload does not duplicate ready/busy/rejected state ${JSON.stringify(state)}`,async()=>{
  const calls=[];
  await uploadComposerFiles({setInputFiles:async f=>calls.push(f)},['rules.txt'],async()=>state,async()=>{});
  assert.deepEqual(calls,[[],['rules.txt']]);
});
test('silent upload is reset and retried only once',async()=>{
  const calls=[];
  await uploadComposerFiles({setInputFiles:async f=>calls.push(f)},['rules.txt'],async()=>({attachmentCount:0,reason:'attachment_count_mismatch'}),async()=>{});
  assert.deepEqual(calls,[[],['rules.txt'],[],['rules.txt']]);
});
