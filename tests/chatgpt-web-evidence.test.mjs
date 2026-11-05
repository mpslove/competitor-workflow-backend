import test from 'node:test';
import assert from 'node:assert/strict';
import {selectedSnapshots, analysisEvidence, sameDeliveredMessage} from '../automation/chatgpt-web-evidence.mjs';
import {buildCodexMonitoringAnalysisRequest} from '../automation/codex-monitoring-analysis.mjs';
import {buildChatGptWebBusinessAnalysisInput} from '../automation/chatgpt-web-business-analysis.mjs';

test('monitoring builder carries archive identity and workbook transport metadata',()=>{
  const request=buildCodexMonitoringAnalysisRequest({id:'pm_test',market:'MY',scanMarket:'GLOBAL',product:{name:'Brush'},sourceMeta:{verifiedOfficialProductExport:{sourceFile:'/tmp/export.xlsx'}}},'snapshot_screening');
  assert.equal(request.monitorId,'pm_test');
  assert.deepEqual(request.sourceFiles,['/tmp/export.xlsx']);
  assert.match(buildChatGptWebBusinessAnalysisInput(request),/目标市场：MY/);
});

test('actual monitoring schema delivers facts and adjacent snapshots without truncation',()=>{
  const input={archive:{targetMarket:'MY',scanMarket:'GLOBAL',product:{imageUrl:'secret'}},verifiedZhengheDiscoveryExport:{status:'verified',rowCount:447,productCount:447},competitorProducts:[{productId:'p1',previous:{sales:10},current:{sales:20}}],competitorShops:[{shopId:'s1',current:{sales:30}}],officialProductFacts:Array.from({length:447},(_,i)=>({productId:String(i)})),priorityDetailResearch:{reviews:['review']}};
  assert.equal(selectedSnapshots(input).products.p1.length,2);
  const message=buildChatGptWebBusinessAnalysisInput({input});
  assert.match(message,/447 行/);
  assert.match(message,/2 条商品快照，1 条店铺快照/);
  const evidence=analysisEvidence({input});
  assert.equal(evidence.officialProductFacts.length,447);
  assert.deepEqual(evidence.priorityDetailResearch,input.priorityDetailResearch);
  assert.equal(evidence.archive.product.imageUrl,undefined);
  assert.equal(input.archive.product.imageUrl,'secret');
});

test('same prefix with changed data is not delivery proof',()=>{
  const prefix='相同建档信息'.repeat(110);
  assert.equal(sameDeliveredMessage(prefix+'旧快照',prefix+'新快照'),false);
  assert.equal(sameDeliveredMessage('附件.xlsx '+prefix+'新快照',prefix+'新快照'),true);
  assert.equal(sameDeliveredMessage('',''),false);
  assert.equal(sameDeliveredMessage(prefix+'新快照\n展开',prefix+'新快照'),true);
  assert.equal(sameDeliveredMessage('请根据 input 分析\n展开','请根据 `input` 分析'),true);
});
