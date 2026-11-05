import {bundle} from './helpers/report-bundle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseChatGptWebNarrativeSnapshotAnalysis} from '../automation/chatgpt-web-business-analysis.mjs';
import {buildCodexMonitoringAnalysisRequest,validateCodexMonitoringAnalysis} from '../automation/codex-monitoring-analysis.mjs';

test('priority shop platform IDs and pending IDs map to unique monitored names',()=>{
  const request={input:{competitorShops:[{shopId:'Shop A',identity:{name:'Shop A'}},{shopId:'Shop B',identity:{name:'Shop B'}}]}};
  const result=parseChatGptWebNarrativeSnapshotAnalysis(`重点店铺与详情研究问题
Shop A｜PH｜7496131729061283929｜P1
为什么重点：研究规格。
Shop B｜US｜店铺ID待确认｜P1
为什么重点：研究内容。
暂不深挖
Shop C｜US｜123｜P1`,request);
  assert.deepEqual(result.priority_shops.map(row=>row.shop_id),['Shop A','Shop B']);
});

test('eight-chapter report stays intact and only chapter seven supplies known priority shops',()=>{
  const request={input:{archive:{market:'MY',product:{name:'Brush'}},competitorShops:[{shopId:'123',identity:{name:'Shop A'}}]}};
  const report=`# 商品分析
## 一、当前判断与经营阶段
建议准备测试。
## 二、有效竞品与目标市场验证
仅代表样本。
## 三、价格位置与结构差异
保留区间价。
## 四、竞品商品的主要发现
## 五、商品—店铺—内容联合发现
## 六、海外参照及适用限制
## 七、重点店铺与详情研究问题
### Shop A｜MY｜123｜P1
已有发现：稳定规模。
为什么重点：结构相关。
验证问题：同款是否主力？
必要详情：商品列表；视频
关联商品：Brush 456
决策影响：若同款有重复表现则准备本地验证。
### Unknown｜MY｜999｜P0
为什么重点：未选对象。
### 暂不深挖
### Shop A｜MY｜123｜P2
## 八、机会、风险与下一步行动
### Shop A｜MY｜123｜P0
不要把行动中的提及变成重复采集对象。`;
  const parsed=parseChatGptWebNarrativeSnapshotAnalysis(report,request);
  assert.equal(parsed.raw_report,report);
  assert.equal(parsed.priority_shops.length,1);
  assert.equal(parsed.priority_shops[0].priority,'P1');
  assert.equal(parsed.priority_shops[0].validation_question,'同款是否主力？');
  assert.deepEqual(parsed.priority_shops[0].detail_focus,['商品列表','视频']);
  const compact=report.replace('七、重点店铺与详情研究问题','三、重点店铺与详情研究问题').replace('八、机会、风险与下一步行动','四、风险与缺口');
  const seven=report.replace('## 七、重点店铺与详情研究问题','## 3｜最值得看的竞品\n### 重点店铺与详情研究问题').replace('## 八、机会、风险与下一步行动','## 4｜价格判断');
  const eight=seven.replace('### 重点店铺与详情研究问题','## 4｜重点店铺与详情研究问题').replace('## 4｜价格判断','## 5｜价格判断');
  for(const value of [compact,compact.replace(/^#{1,6} /gm,''),seven,seven.replace(/^#{1,6} /gm,''),eight,eight.replace(/^#{1,6} /gm,'')]){
    const result=parseChatGptWebNarrativeSnapshotAnalysis(value,request);
    assert.equal(result.raw_report,value);
    assert.equal(result.priority_shops.length,1);
    assert.equal(result.priority_shops[0].priority,'P1');
  }
  const monitor={id:'roundtrip',market:'MY',product:{name:'Brush'}};
  const envelope=buildCodexMonitoringAnalysisRequest(monitor,'snapshot_screening');
  const validated=validateCodexMonitoringAnalysis(monitor,'snapshot_screening',{...parsed,...envelope,raw_report:bundle(report),schemaVersion:'codex-monitoring-analysis.v1',status:'completed',author:'chatgpt-web',generatedAt:new Date().toISOString(),projectionVersion:1});
  assert.equal(validated.status,'completed',validated.errors.join(';'));
  assert.equal(validated.analysis.raw_report,bundle(report));
});

test('detail prompt uses eight card chapters and a final evidence appendix',()=>{
  const request=buildCodexMonitoringAnalysisRequest({id:'test',product:{name:'Brush'}},'priority_detail_synthesis');
  assert.equal(request.promptVersion,'3.0');
  assert.equal((request.prompt.split('## 工作台简报字段契约')[1].match(/^## [1-8]｜.+$/gm)||[]).length,8);
  for(const term of ['综合摘要','国家市场对比','竞品店变化','达人与素材变化','异常与机会发现','navigationSources','不能替代完整明细','9｜证据附录'])assert.ok(request.prompt.includes(term),term);
});

test('active prompt integrates professional lenses without JSON or fixed shop quota',()=>{
  const request=buildCodexMonitoringAnalysisRequest({id:'test',product:{name:'Brush'}},'snapshot_screening');
  assert.equal(request.promptVersion,'3.7');
  for(const term of ['市场状态＋当前决策','重点店铺与详情研究问题','7｜今日行动','3｜重点竞品和店铺','成交价格带','滚动窗口','一项事实只出现一次'])assert.ok(request.prompt.includes(term),term);
  const headings=request.prompt.split('## 工作台简报字段契约')[1].match(/^## [1-8]｜.+$/gm);
  assert.equal(headings.length,8);
  assert.match(request.prompt,/完整报告不受该契约字数和行数约束/);
  assert.ok(request.prompt.includes('结论/判断≤60字'));
  assert.match(request.prompt,/原文保留/);
});
