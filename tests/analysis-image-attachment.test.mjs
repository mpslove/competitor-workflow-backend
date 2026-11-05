import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import path from 'node:path';import os from 'node:os';
import {analysisImageAttachment} from '../automation/analysis-image-attachment.mjs';
test('远程商品图与直接上传图均成为真实附件，错误响应不能静默跳过',async()=>{
 const dir=await mkdtemp(path.join(os.tmpdir(),'analysis-image-'));
 try{
  const file=await analysisImageAttachment('https://example.com/a.jpg',dir,{fetchImage:async()=>new Response('image-bytes',{headers:{'content-type':'image/jpeg'}})});
  assert.equal(await readFile(file,'utf8'),'image-bytes');
  assert.ok(await analysisImageAttachment('data:image/png;base64,aW1hZ2U=',dir));
  for(const response of [new Response('error',{status:404}),new Response('<html>',{headers:{'content-type':'text/html'}}),new Response('',{headers:{'content-type':'image/png'}})])await assert.rejects(analysisImageAttachment('https://example.com/a',dir,{fetchImage:async()=>response}),/未发送分析/);
  assert.equal(await analysisImageAttachment('',dir),'');
 }finally{await rm(dir,{recursive:true,force:true});}
});
