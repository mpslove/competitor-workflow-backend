import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {buildChatGptWebBusinessAnalysisInput} from '../automation/chatgpt-web-business-analysis.mjs';
test('detail message lists actual shop workbooks and counts',()=>{
  const message=buildChatGptWebBusinessAnalysisInput({module:'priority_detail_synthesis',input:{priorityDetailResearch:{officialDetails:[{objectId:'Shop A',moduleStatuses:{videos:{status:'completed',rowCount:893,file:'/tmp/videos.xlsx'}}}]}}});
  assert.match(message,/Shop A：videos 893 行（附件 videos.xlsx）/);
});
test('retry keeps its task conversation and uploads official detail modules',()=>{
  const runner=readFileSync(new URL('../automation/chatgpt-web-worker-task-runner.mjs',import.meta.url),'utf8');
  assert.match(runner,/previous.conversationUrl\|\|payload.resumeConversationUrl/);
  assert.match(runner,/Object.values\(detail.moduleStatuses/);
  assert.match(runner,/sourceWorkbooks.push\(module.file\)/);
  const paste=readFileSync(new URL('../automation/chatgpt-web-paste-message.mjs',import.meta.url),'utf8');
  assert.ok(!paste.includes('page.reload('));
});
