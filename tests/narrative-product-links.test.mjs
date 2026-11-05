import test from 'node:test';import assert from 'node:assert/strict';
import {narrativeRelatedProductIds} from '../automation/chatgpt-web-business-analysis.mjs';
test('商品名称括号内 ID 解析为当前监控对象 ID，不把整句或未知 ID 存为关联',()=>{
 const request={input:{competitorProducts:[{productId:'1731398791199036162'},{productId:'1732273452327867138'}]}};
 assert.deepEqual(narrativeRelatedProductIds('Little Words 手链（1731398791199036162）；手链（1732273452327867138）。未知（999）。',request),['1731398791199036162','1732273452327867138']);
 assert.deepEqual(narrativeRelatedProductIds('相似名称没有 ID',request),[]);
});
