import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
test('发送与状态探测统一选择可见输入区，兼容新旧编辑器',async()=>{
 for(const file of ['chatgpt-web-paste-message.mjs','chatgpt-web-response-status.mjs']){
  const source=await readFile(new URL('../automation/'+file,import.meta.url),'utf8');
  const line=source.split('\n').find(line=>/^const (box|composer)=/.test(line));
  assert.match(line,/\[contenteditable="true"\]/);
  assert.match(line,/filter\(\{visible:true\}\)\.last\(\)/);
  assert.doesNotMatch(line,/data-virtualkeyboard/);
 }
});
