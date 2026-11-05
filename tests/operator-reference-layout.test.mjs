import test from 'node:test';
import assert from 'node:assert/strict';
import {buildOperatorReportPresentation} from '../automation/operator-report-presentation.mjs';

const table=(columns,rows)=>[columns,columns.map(()=>'---'),...rows].map(row=>`| ${row.join(' | ')} |`).join('\n');
function input(){
  const row=(id,code,title,totalSales)=>({productId:id,identity:{market:code,title},current:{market:code,sourceType:'fastmoss_selected_object_snapshot',sourceVersion:'original-v1',batchId:'b1',capturedAt:'2026-09-07T08:14:14.823Z',evidence:{snapshotPeriod:'current_total'},totalSales}});
  return {monitorId:'m1',archive:{targetMarket:'PH'},monitoredObjects:{productIds:['us1','us2','uk1']},competitorProducts:[row('us1','US','Known Synthetic Clip-In 4PCS 24 Inch Long Wavy',100),row('us2','US','Another Synthetic 4PCS Curly Clip-in',200),row('uk1','UK','Known 6 Piece 50cm Curly Synthetic Clip in',34)]};
}
const legacyMarket='5｜跨国领先市场\n\n领先市场：美国作为主要研究市场；英国作为6PCS/50cm结构补充。\n\n为什么值得看：美国已选商品有销售，但并非所有规格都已验证。\n\nfastmoss-selected-snapshots(202…\n\n当前限制：4PCS不能直接替代6PCS的验证。\n\n运营最应该学：查看佩戴前后变化，再核实PH适配。';
function build(raw,inputValue=input(),module='snapshot_screening'){
  return buildOperatorReportPresentation({analysis:{module,promptVersion:'3.4',raw_report:raw,generatedAt:'2026-09-08T04:00:00.000Z',inputFingerprint:'original-input'},input:inputValue,displayEligible:true,current:false,promptCurrent:false});
}

test('legacy country layout lists only stated countries with original selected cumulative samples and traits',()=>{
  const original=input(),before=JSON.stringify(original),p=build(legacyMarket,original),view=p.sections[0].referenceLayout;
  assert.equal(view.kind,'market');assert.deepEqual(view.countries.map(c=>c.code),['US','UK']);
  assert.deepEqual(view.countries.map(c=>c.referenceLevel),[null,null]);
  assert.equal(view.countries[0].metrics[0].label,'已选样本累计销量');assert.equal(view.countries[0].metrics[0].value,'300');
  assert.equal(view.countries[0].metrics[0].sampleCount,2);assert.equal(view.countries[0].metrics[0].scope,'selected_sample_current_total');
  assert.match(view.countries[1].specification,/6 Piece.*50cm/);assert.equal(view.countries[1].specificationLabel,'关联样本规格');
  assert.deepEqual(view.countries[1].productRefs.map(r=>r.id),['uk1']);
  assert.match(view.limitations[0],/不能直接替代/);assert.equal(view.whyWorth.length,1);
  assert.ok(!JSON.stringify(view).includes('fastmoss-selected-snapshots'));assert.equal(p.current,false);assert.equal(p.source.inputFingerprint,'original-input');
  assert.equal(JSON.stringify(original),before);
});

for(const [name,mutate] of Object.entries({
  'different snapshot time':i=>{i.competitorProducts[1].current.capturedAt='2026-09-08T08:14:14.823Z';},
  'different source':i=>{i.competitorProducts[1].current.sourceVersion='other';},
  'different source scope':i=>{i.competitorProducts[1].current.sourceScope='other_scope';},
  'different date ranges':i=>{i.competitorProducts[1].current.dateRanges=['2026-09-01','2026-09-07'];},
  'not cumulative':i=>{i.competitorProducts[1].current.snapshotPeriod='7d';},
  'failed snapshot':i=>{i.competitorProducts[1].current.status='failed';},
  'missing total':i=>{i.competitorProducts[1].current.totalSales=null;},
  'proxy':i=>{i.competitorProducts[1].current.sourceScope='product_proxy';},
}))test(`country aggregates are omitted for ${name}, not partially summed or relabeled 7D`,()=>{
  const original=input();mutate(original);const view=build(legacyMarket,original).sections[0].referenceLayout;
  assert.equal(view.countries[0].metrics.length,0);assert.equal(view.countries[1].metrics[0].value,'34');
});

test('negative overseas paragraph is retained without inventing country/reference cards',()=>{
  const view=build('## 5｜跨国领先市场\n\n暂无可靠海外领先市场：印尼、英国虽然有57,073销量的泛珠串商品，但目标结构未验证。').sections[0].referenceLayout;
  assert.deepEqual(view.countries,[]);assert.match(view.summary,/57,073.*未验证/);
});

test('new country table takes exact verified aliases and only same-country original product references',()=>{
  const raw='## 5｜跨国领先市场\n\n'+table(['国家','短标题','参考价值','核心数据','已核实规格','已核实风格','关联商品ID','结论','借鉴点','限制','来源'],[
    ['US','样本值得研究','待评估','样本总销量100；不代表全市场','4PCS','Wavy','us1,uk1,unknown','可研究但不可直接复制','先看对应商品','本地还未验证','competitor.us1.current.totalSales'],
  ]),view=build(raw).sections[0].referenceLayout,country=view.countries[0];
  assert.equal(country.referenceLevel,'待评估');assert.equal(country.specification,'4PCS');assert.equal(country.style,'Wavy');
  assert.equal(country.specificationLabel,'已核实规格');assert.deepEqual(country.productRefs.map(r=>r.id),['us1']);
  assert.equal(country.metrics[0].source,'raw_report');assert.match(country.metrics[0].value,/不代表全市场/);
  assert.deepEqual(view.learn,['美国：先看对应商品']);assert.deepEqual(view.limitations,['美国：本地还未验证']);
});

test('unbulleted legacy findings become six complete findings and do not infer severity from wording',()=>{
  const raw=['6｜当前机会＆风险','机会','','基础需求存在。 本地有4条销售记录，但不能证明目标同款。','','analysis-evidence(202…','','海外参考明确。 需要核验本地适配。','','内容选择较多。 关联量不能证明有效。','','风险','','本地未验证。 直接同款总销量0。','','身份存在冲突。 Black与金色图不同。','','来源存在差异。 数量34与35不能当新增。'].join('\n');
  const cards=build(raw).sections[0].cards;
  assert.deepEqual(cards.map(c=>c.type),['opportunity','opportunity','opportunity','risk','risk','risk']);
  assert.equal(cards[0].fullTitle,'基础需求存在。');assert.equal(cards[0].shortJudgment,'本地有4条销售记录，但不能证明目标同款。');
  assert.ok(cards.every(c=>c.level===null));assert.match(cards[5].shortJudgment,/34与35不能当新增/);
});

test('explicit finding level and complete evidence remain visible without truncation',()=>{
  const evidence='同一来源的报价不同，必须核对同一SKU；'.repeat(8)+'不能直接写成主动涨价。';
  const raw='## 6｜当前机会＆风险\n\n'+table(['类型','短标题','等级','结论','证据','核验点'],[['风险','报价待核查','中风险','当前不能确认店铺主动调价。',evidence,'查看SKU']]);
  const c=build(raw).sections[0].cards[0];assert.equal(c.level,'中风险');assert.equal(c.fullEvidence,evidence);assert.equal(c.shortJudgment,'当前不能确认店铺主动调价。');assert.ok(c.fullEvidence.length>80);
});

test('legacy TSV actions keep the full task and acceptance criteria, readiness never becomes completed',()=>{
  const raw=['7｜今日行动','当前处理','','阶段：测试准备。','','行动清单','优先级\t类型\t做什么\t为什么\t完成标准','P0\t人工补充信息\t确认正式SKU与原图颜色，并核实件数、长度和材质\t颜色冲突\t形成同一套SKU记录；不混用相似款','','进入下一阶段的条件','','正式SKU冲突解决，PH取得同规格价格验证，同时成本和履约条件齐备后，再决定是否进入测试。'].join('\n');
  const s=build(raw).sections[0],task=s.cards.find(c=>c.type==='action');
  assert.equal(task.taskTitle,'确认正式SKU与原图颜色');assert.equal(task.taskDescription,'确认正式SKU与原图颜色，并核实件数、长度和材质');assert.equal(task.category,'人工补充信息');
  assert.deepEqual(task.completionCriteria,['形成同一套SKU记录','不混用相似款']);
  assert.equal(s.referenceLayout.kind,'actions');assert.equal(s.referenceLayout.readiness.status,null);assert.ok(s.referenceLayout.readiness.conditions.every(c=>c.status===null));assert.match(s.referenceLayout.readiness.summary,/再决定/);
});

test('old synthesis concrete-action column is a task, preserving bold heading and full action boundaries',()=>{
  const raw='## 6｜运营下一步\n\n'+table(['优先级','具体行动','完成标准'],[['P0','**先锁定自己的真实SKU。** 确认Black还是当前原图金色，不推测实际供货。','图片与SKU一致。']]);
  const s=build(raw,input(),'priority_detail_synthesis'),task=s.sections[0].cards[0];
  assert.equal(task.type,'action');assert.equal(task.taskTitle,'先锁定自己的真实SKU。');assert.match(task.taskDescription,/不推测实际供货/);assert.equal(s.sections[0].referenceLayout.readiness,null);
});

test('new brief modules do not receive the overview-only reference layout',()=>{
  const p=build('## 5｜今日行动\n\n'+table(['优先级','动作'],[['P1','查看商品']]),input(),'competitor_monitoring');
  assert.equal(p.sections[0].referenceLayout,undefined);assert.equal(p.sections[0].cards[0].taskDescription,undefined);
});
