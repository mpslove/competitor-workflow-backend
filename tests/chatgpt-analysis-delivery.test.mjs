import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {preparationMessage,dataMessage} from '../automation/chatgpt-analysis-delivery.mjs';
import {sameDeliveredMessage} from '../automation/chatgpt-web-evidence.mjs';
test('rules wait for current task data and cannot satisfy data delivery proof',()=>{
  const first=preparationMessage('原始分析规则','task-a');
  const second=dataMessage('建档与附件说明','task-a');
  assert.ok(first.includes('不要开始分析'));
  assert.ok(first.includes('原始分析规则'));
  assert.ok(second.includes('本轮资料已齐，开始分析｜task-a'));
  assert.equal(sameDeliveredMessage(first,second),false);
  assert.notEqual(second,dataMessage('建档与附件说明','task-b'));
  assert.throws(()=>preparationMessage('','task-a'));
  assert.throws(()=>dataMessage('','task-a'));
});
test('only data-matched replies complete and uploads are checked before sending',async()=>{
  const runner=await readFile(new URL('../automation/chatgpt-web-worker-task-runner.mjs',import.meta.url),'utf8');
  assert.match(runner,/status.lastUserMessageMatches&&!status.generating/);
  assert.match(runner,/reply=await waitForCompletedResponse\(pageUrl,promptPath\)/);
  const paste=await readFile(new URL('../automation/chatgpt-web-paste-message.mjs',import.meta.url),'utf8');
  assert.ok(paste.indexOf('ATTACHMENT_UPLOAD_FAILED')<paste.indexOf('await sendButton.click'));
  assert.match(paste,/box.evaluate\(attachmentReadiness,files.length\)/);
});
