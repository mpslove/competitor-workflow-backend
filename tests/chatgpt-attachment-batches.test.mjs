import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { attachmentPlan, deliverAttachmentBatches } from '../automation/chatgpt-attachment-batches.mjs';

test('24 attachments split 10/10/4; interruption resumes without resending confirmed batch',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'attachment-batches-'));
  try{
    const files=await Promise.all(Array.from({length:24},async(_,i)=>{const f=path.join(dir,`${i}.txt`);await writeFile(f,`source ${i}`);return f;}));
    const plan=await attachmentPlan(files,'test-task');
    assert.deepEqual(plan.batches.map(b=>b.files.length),[10,10,4]);
    assert.deepEqual(plan.batches.flatMap(b=>b.files),files);
    assert.ok(plan.batches.every(b=>b.message.includes('请勿分析')));
    let receipts;const sent=[];
    await assert.rejects(deliverAttachmentBatches(plan,null,async(b,i)=>{sent.push(i);if(i===1)throw Error('upload not ready');},async r=>{receipts=r;}),/not ready/);
    assert.equal(receipts.completed,1);
    const resumed=[];
    assert.equal(await deliverAttachmentBatches(plan,receipts,async(b,i)=>resumed.push(i),async r=>{receipts=r;}),3);
    assert.deepEqual(resumed,[1,2]);
    await deliverAttachmentBatches(plan,receipts,async()=>assert.fail('must not resend'),async()=>{});
    await writeFile(files[0],'changed content');
    const changed=await attachmentPlan(files,'test-task');
    await assert.rejects(deliverAttachmentBatches(changed,receipts,async()=>assert.fail('must not send'),async()=>{}),/清单已变化/);
  }finally{await rm(dir,{recursive:true,force:true});}
});
