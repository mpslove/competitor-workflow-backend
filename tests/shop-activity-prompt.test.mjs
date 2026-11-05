import {bundle} from './helpers/report-bundle.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {
  buildCodexMonitoringAnalysisRequest,
  codexMonitoringAnalysisState,
  getCodexMonitoringPrompt,
  validateCodexMonitoringAnalysis,
} from '../automation/codex-monitoring-analysis.mjs';
import {buildChatGptWebBusinessAnalysisInput,parseCurrentModuleReport} from '../automation/chatgpt-web-business-analysis.mjs';
import {validateShopActivityReport} from '../automation/shop-activity-report-validation.mjs';

const module='competitor_shop_monitoring';
const headings=['店铺动作摘要','哪家店在行动','商品与店铺联动','运营行动','详细解释'];
const sha=value=>createHash('sha256').update(value).digest('hex');
function snapshot(hash,date,metrics={}){
  return {shopId:'s1',market:'US',snapshotPeriod:'current_total',gmvCurrency:'USD',capturedAt:date,sourceType:'fastmoss_selected_object_snapshot',collectionMode:'fastmoss_lightweight_snapshot',sourceVersion:`${hash.repeat(64)}|fastmoss-selected-object-snapshot-v1`,evidence:{snapshotHash:hash.repeat(64)},...metrics};
}
function monitor(rows=[]){
  return {id:'shop-brief-test',market:'US',product:{name:'Example bracelet'},monitoredShopIds:['s1'],monitoredProductIds:['p1'],candidateShops:[{shopId:'s1',name:'Example store',market:'US'}],candidateProducts:[{id:'p1',shopId:'s1',name:'Linked bracelet',market:'US'}],shopSnapshots:{s1:rows}};
}
function envelope(current,raw_report){
  const request=buildCodexMonitoringAnalysisRequest(current,module);
  return {schemaVersion:'codex-monitoring-analysis.v1',status:'completed',author:'chatgpt-web',module,monitorId:current.id,promptId:request.promptId,promptVersion:request.promptVersion,promptHash:request.promptHash,inputFingerprint:request.inputFingerprint,generatedAt:'2026-09-09T03:00:00.000Z',projectionVersion:1,raw_report};
}
function report({movers=[],links=[],actions=[]}={}){
  const table=(columns,rows)=>[columns,columns.map(()=>'---'),...rows].map(row=>`| ${row.join(' | ')} |`).join('\n');
  return [
    '## 1｜店铺动作摘要\n\n状态：数据不足\n\n判断：暂无法确认本轮店铺动作。',
    `## 2｜哪家店在行动\n\n${table(['店铺ID','店铺','市场','动作类型','事实','判断','建议','证据'],movers)}`,
    `## 3｜商品与店铺联动\n\n${table(['店铺ID','商品ID','商品变化','店铺变化','判断','证据'],links)}`,
    `## 4｜运营行动\n\n${table(['优先级','店铺ID','动作','依据','完成标准','类型','对象ID','证据'],actions)}`,
    '## 5｜详细解释\n\n暂无补充',
  ].join('\n\n');
}
function currentReport(){
  return report()
    .replace('| 店铺ID | 店铺 | 市场 | 动作类型 | 事实 | 判断 | 建议 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- |','| 店铺ID | 店铺 | 市场 | 短标题 | 动作类型 | 事实 | 判断 | 建议 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
    .replace('| 店铺ID | 商品ID | 商品变化 | 店铺变化 | 判断 | 证据 |\n| --- | --- | --- | --- | --- | --- |','| 店铺ID | 商品ID | 短标题 | 商品变化 | 店铺变化 | 判断 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- |')
    .replace('| 优先级 | 店铺ID | 动作 | 依据 | 完成标准 | 类型 | 对象ID | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- |','| 优先级 | 店铺ID | 动作 | 具体做法 | 依据 | 完成标准 | 类型 | 对象ID | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
}
function evidenceInput(){
  const current=monitor([
    snapshot('a','2026-09-08T01:00:00.000Z',{sales:100,relatedVideos:10}),
    snapshot('b','2026-09-09T01:00:00.000Z',{sales:130,relatedVideos:15}),
  ]);
  current.monitoredShopIds.push('s2');current.candidateShops.push({shopId:'s2',name:'Other store',market:'US'});
  current.shopSnapshots.s2=[{...snapshot('c','2026-09-09T01:00:00.000Z',{sales:99}),shopId:'s2'}];
  current.monitoredProductIds.push('p2');current.candidateProducts.push({id:'p2',name:'Other product',shopId:'s2'});
  current.productSnapshots=Object.fromEntries(['p1','p2'].map((id,index)=>[id,[{...snapshot(index?'f':'d','2026-09-08T01:00:00.000Z',{totalSales:10}),productId:id,shopId:index?'s2':'s1'},{...snapshot(index?'1':'e','2026-09-09T01:00:00.000Z',{totalSales:20}),productId:id,shopId:index?'s2':'s1'}]]));
  return buildCodexMonitoringAnalysisRequest(current,module).input;
}

test('shop brief v1.5 locks five sections and component table columns',()=>{
  const {prompt,promptVersion,outputContract}=getCodexMonitoringPrompt(module);
  assert.equal(promptVersion,'1.6');
  assert.deepEqual([...prompt.matchAll(/^## [1-5]｜(.+)$/gm)].map(match=>match[1]),headings);
  for(const header of [
    '| 店铺ID | 店铺 | 市场 | 短标题 | 动作类型 | 事实 | 判断 | 建议 | 证据 |',
    '| 店铺ID | 商品ID | 短标题 | 商品变化 | 店铺变化 | 判断 | 证据 |',
    '| 优先级 | 店铺ID | 动作 | 具体做法 | 依据 | 完成标准 | 类型 | 对象ID | 证据 |',
  ])assert.ok(prompt.includes(header),header);
  assert.match(prompt,/状态：发现动作线索 \/ 未发现明显动作 \/ 数据不足/);
  assert.match(outputContract.instruction,/完整业务分析及同源工作台简报/);
  assert.doesNotMatch(outputContract.instruction,/不要求.*固定字段|行动数量上限/);
  assert.ok(prompt.includes('<business_spec>'));
});

test('shop brief separates observable activity clues from outcomes and causal claims',()=>{
  const {prompt}=getCodexMonitoringPrompt(module);
  for(const rule of ['销量/GMV是经营结果','商品数净变不是确认上新/下架','视频关联净变不是新发布/投广告','达人关联净变不是主动邀约','直播关联净变不是新开播','店铺均价变化也不是单品调价','同期变化不等于因果','全店销量与已选商品样本分开','不同币种GMV不汇总、不直接排名','前值0只写从0到当前值','不能判平稳','缺失不是0','不是7D/30D销量','报价字段待核实'])assert.ok(prompt.includes(rule),rule);
  assert.match(prompt,/当前基线重点店铺/);
});

test('operator actions have real destinations and do not turn no-change states into chores',()=>{
  const {prompt}=getCodexMonitoringPrompt(module);
  for(const rule of ['没有紧急业务证据不设P0','无异动至多一项真实对象的条件观察','没有动作不编补价格、新品测试、全量详情、例行采集或重新分析任务','同一证据不拆成重复任务','不足不凑数','shop/monitor的对象ID必须为该店shopId','product/content必须为真实归属该店的已选productId','不自动打开网站','变化引用前后值ref','具体做法写去哪个对象核对哪些信息'])assert.ok(prompt.includes(rule),rule);
  assert.ok((prompt.match(/^- /gm)||[]).length>=5);
  for(const scenario of ['首次基线','所有可比字段不变','销量涨、关联量不变'])assert.ok(prompt.includes(scenario),scenario);
});

test('shop task delivery names shop-activity contract instead of product-comparison instructions',()=>{
  const request=buildCodexMonitoringAnalysisRequest(monitor(),module);
  const delivery=buildChatGptWebBusinessAnalysisInput(request);
  for(const heading of headings)assert.ok(delivery.includes(heading));
  assert.match(delivery,/销量和GMV是经营结果/);
  assert.doesNotMatch(delivery,/按竞品对比提示词输出/);
  assert.deepEqual(request.sourceFiles,[]);
  assert.equal(request.input.competitorProducts[0].identity.shopId,'s1');
  assert.equal(request.input.competitorShops[0].shopId,'s1');
});

test('baseline and comparable unchanged shop fixtures preserve uncertainty and missing fields',()=>{
  const first=snapshot('a','2026-09-09T01:00:00.000Z',{sales:200,relatedVideos:10});
  const base=buildCodexMonitoringAnalysisRequest(monitor([first]),module).input.competitorShops[0];
  assert.equal(base.isBaseline,true);assert.equal(base.previous,null);assert.deepEqual(base.changes,[]);
  const next=snapshot('b','2026-09-09T01:08:00.000Z',{sales:200,relatedVideos:10});
  const input=buildCodexMonitoringAnalysisRequest(monitor([first,next]),module).input;
  const row=input.competitorShops[0];
  assert.equal(row.isBaseline,false);
  assert.ok(row.changes.every(change=>change.delta===0));
  assert.ok(!row.changes.some(change=>change.field==='relatedCreators'));
  assert.equal(row.current.snapshotPeriod,'current_total');
  for(const change of row.changes)for(const ref of change.evidenceRefs)assert.ok(input.evidenceIndex[ref],ref);
});

test('outcome-only growth and zero denominator do not create action facts in shop input',()=>{
  const previous=snapshot('a','2026-09-08T01:00:00.000Z',{sales:0,relatedVideos:10,relatedCreators:3,productCount:5});
  const current=snapshot('b','2026-09-09T01:00:00.000Z',{sales:30,relatedVideos:10,relatedCreators:3,productCount:5});
  const row=buildCodexMonitoringAnalysisRequest(monitor([previous,current]),module).input.competitorShops[0];
  assert.deepEqual(row.changes.filter(change=>change.delta!==0).map(change=>change.field),['sales']);
  assert.equal(row.changes.find(change=>change.field==='sales').rate,null);
  assert.equal(row.confirmedActions,undefined);
  assert.equal(row.current.newVideos,undefined);
});

test('new shop Markdown backfills intact while an older prompt report is invalidated without deletion',async()=>{
  const current=monitor();
  const raw_report=bundle(currentReport());
  const parsed=parseCurrentModuleReport(raw_report,buildCodexMonitoringAnalysisRequest(current,module));
  assert.equal(parsed.raw_report,raw_report);
  assert.equal(validateCodexMonitoringAnalysis(current,module,envelope(current,raw_report)).status,'completed');
  const old=await readFile(new URL('../automation/prompts/competitor-shop-monitoring.v1.3.md',import.meta.url),'utf8');
  assert.equal(sha(old.trimEnd()),'49b72e9b77bae8de7c4af8d4db7f6c42d0217f5a3bdc643d30a325c4c57eb649');
  current.codexModuleAnalyses={[module]:{...envelope(current,raw_report),promptVersion:'1.3',promptHash:sha(old.trimEnd())}};
  const state=codexMonitoringAnalysisState(current,module);
  assert.equal(state.status,'invalidated');assert.equal(state.promptVersion,'1.6');
  assert.ok(state.errors.includes('提示词 ID、版本或哈希已失效'));
  assert.equal(current.codexModuleAnalyses[module].raw_report,raw_report);
  assert.ok(!state.errors.some(error=>/固定章节|固定表头/.test(error)));
});

test('shop v1.4 accepts empty tables and valid object-bound evidence in all three tables',()=>{
  const input=evidenceInput();
  assert.deepEqual(validateShopActivityReport(report(),input),[]);
  const raw=report({
    movers:[['s1','Example store','US','内容','关联视频10→15','内容关联扩展线索','查看相关商品内容','`shop.s1.previous.relatedVideos`; `shop.s1.current.relatedVideos`']],
    links:[['s1','p1','累计销量10→20','累计销量100→130','同期增加，不能归因','shop.s1.previous.sales; shop.s1.current.sales; competitor.p1.previous.totalSales; competitor.p1.current.totalSales']],
    actions:[['P1','s1','核查相关商品内容','关联视频增加','确定变化涉及哪些内容','content','p1','shop.s1.previous.relatedVideos; shop.s1.current.relatedVideos']],
  });
  assert.deepEqual(validateShopActivityReport(raw,input),[]);
  assert.deepEqual(validateShopActivityReport(raw.replaceAll('## ','### ').replaceAll('| s1 |','| `s1` |'),input),[]);
});

test('shop v1.4 rejects missing headings, wrong table columns, malformed rows and missing evidence',()=>{
  const input=evidenceInput();
  assert.match(validateShopActivityReport(report().replace('## 3｜商品与店铺联动','## 3｜旧联动'),input).join(),/五个固定章节/);
  assert.match(validateShopActivityReport(report().replace('| 店铺ID | 店铺 |','| 编号 | 店铺 |'),input).join(),/固定表头/);
  assert.match(validateShopActivityReport(report({movers:[['s1','Example store','US','内容','变化','判断','建议']]}),input).join(),/列数不符/);
  assert.match(validateShopActivityReport(report({movers:[['s1','Example store','US','内容','变化','判断','建议','']]}),input).join(),/缺少证据ref/);
  assert.match(validateShopActivityReport(report().replace('状态：数据不足','状态：大幅增长'),input).join(),/有效状态/);
});

test('shop v1.4 rejects fabricated IDs and cross-shop evidence instead of trusting raw Markdown',()=>{
  const input=evidenceInput(),mover=(shopId,refs)=>[shopId,'Example store','US','经营变化','变化','判断','建议',refs];
  assert.match(validateShopActivityReport(report({movers:[mover('invented','shop.s1.current.sales')]}),input).join(),/店铺ID不在/);
  assert.match(validateShopActivityReport(report({movers:[mover('s1','shop.s1.current.fakeMetric')]}),input).join(),/不存在的证据ref/);
  assert.match(validateShopActivityReport(report({movers:[mover('s1','shop.s2.current.sales')]}),input).join(),/证据不属于/);
  assert.match(validateShopActivityReport(report({movers:[mover('s1','competitor.p2.current.totalSales')]}),input).join(),/证据不属于/);
  assert.match(validateShopActivityReport(report({movers:[mover('s1','shop.s1.current.sales; shop.s2.current.sales')]}),input).join(),/证据不属于/);
});

test('shop linkage requires an existing ownership mapping and evidence from both objects',()=>{
  const input=evidenceInput(),link=(id,refs)=>['s1',id,'商品变化','店铺变化','判断',refs];
  assert.match(validateShopActivityReport(report({links:[link('p2','shop.s1.current.sales; competitor.p2.current.totalSales')]}),input).join(),/商品ID未归属/);
  assert.match(validateShopActivityReport(report({links:[link('p1','shop.s1.current.sales')]}),input).join(),/缺少对应对象的证据/);
  assert.match(validateShopActivityReport(report({links:[link('p1','shop.s1.current.sales; competitor.p2.current.totalSales')]}),input).join(),/证据不属于/);
});

test('shop action destinations cannot borrow another selected shop or product identity',()=>{
  const input=evidenceInput(),action=(type,id,refs='shop.s1.current.sales')=>['P1','s1','核查对应变化','真实变化','完成核查',type,id,refs];
  for(const type of ['shop','monitor']){
    assert.deepEqual(validateShopActivityReport(report({actions:[action(type,'s1')]}),input),[]);
    assert.match(validateShopActivityReport(report({actions:[action(type,'s2')]}),input).join(),/跳转对象不是对应店铺/);
  }
  for(const type of ['product','content']){
    assert.match(validateShopActivityReport(report({actions:[action(type,'p2')]}),input).join(),/跳转商品未归属/);
    assert.match(validateShopActivityReport(report({actions:[action(type,'p1','competitor.p2.current.totalSales')]}),input).join(),/证据不属于/);
  }
  assert.match(validateShopActivityReport(report({actions:[action('url','https://example.test')]}),input).join(),/跳转类型无效/);
});

test('verified exact shop-name association works when source snapshots have no numeric shopId',()=>{
  const input=evidenceInput(),product=input.competitorProducts.find(row=>row.productId==='p1');
  delete product.identity.shopId;delete product.current.shopId;
  product.current.shop='Example store';
  input.evidenceIndex['competitor.p1.current.shop']={ref:'competitor.p1.current.shop',value:'Example store'};
  const raw=report({actions:[['持续观察','s1','关注后续内容关联变化','当前可比字段一致','出现关联变化后再核查','monitor','s1','competitor.p1.current.shop;shop.s1.current.relatedVideos']]});
  assert.deepEqual(validateShopActivityReport(raw,input),[]);
  const wrong=structuredClone(input);wrong.competitorProducts[0].current.shop='Example stor';wrong.evidenceIndex['competitor.p1.current.shop'].value='Example stor';
  assert.match(validateShopActivityReport(raw,wrong).join(),/证据不属于/);
  const unverified=structuredClone(input);delete unverified.evidenceIndex['competitor.p1.current.shop'];
  assert.match(validateShopActivityReport(raw,unverified).join(),/不存在的证据ref/);
  const ambiguous=structuredClone(input);ambiguous.competitorShops.find(row=>row.shopId==='s2').identity.name='Example store';
  assert.match(validateShopActivityReport(raw,ambiguous).join(),/证据不属于/);
  const conflict=structuredClone(input);conflict.competitorProducts[0].identity.shopId='s2';
  assert.match(validateShopActivityReport(raw,conflict).join(),/证据不属于/);
});

test('extra Markdown tables cannot bypass shop row validation after a blank line',()=>{
  const raw=report().replace('## 3｜商品与店铺联动','| bogus | row |\n\n## 3｜商品与店铺联动');
  assert.match(validateShopActivityReport(raw,evidenceInput()).join(),/额外未校验表格/);
});

test('explicit shop ownership also requires known matching product and shop markets',()=>{
  const input=evidenceInput(),raw=report({actions:[['P1','s1','核查关联商品','真实变化','完成核查','product','p1','competitor.p1.current.totalSales']]});
  assert.deepEqual(validateShopActivityReport(raw,input),[]);
  const crossMarket=structuredClone(input);crossMarket.competitorProducts[0].current.market='PH';
  assert.match(validateShopActivityReport(raw,crossMarket).join(),/跳转商品未归属/);
  const missingProductMarket=structuredClone(input);delete missingProductMarket.competitorProducts[0].current.market;delete missingProductMarket.competitorProducts[0].identity.market;
  assert.match(validateShopActivityReport(raw,missingProductMarket).join(),/跳转商品未归属/);
  const missingShopMarket=structuredClone(input);delete missingShopMarket.competitorShops[0].current.market;delete missingShopMarket.competitorShops[0].identity.market;
  assert.match(validateShopActivityReport(raw,missingShopMarket).join(),/跳转商品未归属/);
  const identityFallback=structuredClone(input);delete identityFallback.competitorProducts[0].current.market;delete identityFallback.competitorShops[0].current.market;
  assert.deepEqual(validateShopActivityReport(raw,identityFallback),[]);
});

test('verified shop-name fallback resolves uniquely within the same known market only',()=>{
  const input=evidenceInput(),product=input.competitorProducts[0];
  delete product.identity.shopId;delete product.current.shopId;product.current.shop='Example store';
  input.evidenceIndex['competitor.p1.current.shop']={ref:'competitor.p1.current.shop',value:'Example store'};
  input.competitorShops[1].identity.name='Example store';input.competitorShops[1].current.market='PH';
  const raw=report({actions:[['持续观察','s1','关注店铺后续变化','当前已有对应商品','出现变化后核查','monitor','s1','competitor.p1.current.shop']]});
  assert.deepEqual(validateShopActivityReport(raw,input),[]);
  const unknown=structuredClone(input);delete unknown.competitorProducts[0].current.market;delete unknown.competitorProducts[0].identity.market;
  assert.match(validateShopActivityReport(raw,unknown).join(),/证据不属于/);
  const wrong=structuredClone(input);wrong.competitorShops[0].current.market='PH';
  assert.match(validateShopActivityReport(raw,wrong).join(),/证据不属于/);
  const unknownShop=structuredClone(input);delete unknownShop.competitorShops[0].current.market;delete unknownShop.competitorShops[0].identity.market;
  assert.match(validateShopActivityReport(raw,unknownShop).join(),/证据不属于/);
});

test('native shop report persistence gate invokes v1.5 validation without applying it to old v1.3',()=>{
  const current=monitor(),wrong='## 旧店铺报告\n本报告没有新版表头。';
  const invalid=validateCodexMonitoringAnalysis(current,module,envelope(current,wrong));
  assert.equal(invalid.status,'invalidated');assert.match(invalid.errors.join(),/五个固定章节/);
  const old=validateCodexMonitoringAnalysis(current,module,{...envelope(current,wrong),promptVersion:'1.3',promptHash:'49b72e9b77bae8de7c4af8d4db7f6c42d0217f5a3bdc643d30a325c4c57eb649'});
  assert.equal(old.status,'invalidated');assert.ok(!old.errors.some(error=>/固定章节|固定表头/.test(error)));
});
