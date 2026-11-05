import test from 'node:test';
import assert from 'node:assert/strict';
import {parseUnifiedPriorityShops,parseChatGptWebNarrativeSnapshotAnalysis} from '../automation/chatgpt-web-business-analysis.mjs';
const request={input:{archive:{product:{name:'Product'},targetMarket:'US'},competitorShops:[{shopId:'s1',identity:{name:'One',market:'US'}},{shopId:'s2',identity:{name:'Two',market:'US'}}],competitorProducts:[{productId:'p1',identity:{shopId:'s1',market:'US'}},{productId:'p2',identity:{shopId:'s2',market:'US'}}]}};
const headers='| 店铺ID | 店铺 | 市场 | 优先级 | 短标题 | 已有发现 | 为什么重点 | 验证问题 | 必要详情 | 关联商品ID | 来源 |';
const report=rows=>`## 3｜重点竞品和店铺\n### 重点店铺与详情研究问题\n${headers}\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n${rows}\n## 4｜价格判断\n状态：数据不足\n`;
const row=(id='s1',name='One',products='p1')=>`| ${id} | ${name} | US | P1 | 商品差异待核对 | 两个样本表现不同 | 验证规格差异 | 是否同规格 | 商品;SKU | ${products} | 本轮原表 |`;
test('new fixed priority-shop table feeds the existing manual detail target projection',()=>{
 const source=report(row()),rows=parseUnifiedPriorityShops(source,request);
 assert.equal(rows.length,1);assert.equal(rows[0].shop_id,'s1');assert.equal(rows[0].short_title,'商品差异待核对');
 assert.deepEqual(rows[0].detail_focus,['商品','SKU']);assert.deepEqual(rows[0].related_product_ids,['p1']);
 assert.equal(parseChatGptWebNarrativeSnapshotAnalysis(source,request).priority_shops[0].shop_id,'s1');
});
test('card targets are selected IDs with matching names; duplicate/unknown/mismatched rows are excluded',()=>{
 const rows=parseUnifiedPriorityShops(report([row(),row(),row('s3','Three'),row('s2','One')].join('\n')),request);
 assert.equal(rows.length,1);assert.equal(rows[0].shop_id,'s1');
 assert.deepEqual(parseUnifiedPriorityShops(report(''),request),[]);
});
test('card related IDs cannot borrow another shop or fabricate product identity',()=>{
 const rows=parseUnifiedPriorityShops(report(row('s1','One','p1;p2;fake')),request);
 assert.deepEqual(rows[0].related_product_ids,['p1']);
});
test('card headers require a complete Markdown separator before accepting detail targets',()=>{
 const malformed=report(row()).replace('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |','| --- |');
 assert.deepEqual(parseUnifiedPriorityShops(malformed,request),[]);
});
test('saved narrative shop selection remains readable after switching to card tables',()=>{
 const old='## 3｜重点竞品和店铺\n### 重点店铺与详情研究问题\n#### One｜US｜s1｜P1\n已有发现：真实样本\n为什么重点：验证商品差异\n验证问题：规格如何\n必要详情：商品、视频\n关联商品：Product p1\n## 4｜价格判断\n';
 assert.equal(parseUnifiedPriorityShops(old,request)[0].shop_id,'s1');
});
