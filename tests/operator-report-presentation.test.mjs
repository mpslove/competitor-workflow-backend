import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { buildOperatorReportPresentation } from "../automation/operator-report-presentation.mjs";
import { anchorScreeningAnalysisInput, buildCodexMonitoringAnalysisRequest, codexMonitoringAnalysisState, operatorPresentationForAnalysis, validateCodexMonitoringAnalysis } from "../automation/codex-monitoring-analysis.mjs";
import { validateShopActivityReport } from "../automation/shop-activity-report-validation.mjs";

const hash=value=>createHash("sha256").update(String(value)).digest("hex");
const table=(columns,rows=[])=>[columns,columns.map(()=>"---"),...rows].map(row=>`| ${row.join(" | ")} |`).join("\n");
function monitor(){
  const id="s1",snapshot={shopId:id,sourceShopId:id,shopUrl:"https://www.fastmoss.com/zh/shop-marketing/detail/7495982951568345454",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",sourceVersion:`${"a".repeat(64)}|fastmoss-selected-object-snapshot-v1`,evidence:{snapshotHash:"a".repeat(64)},capturedAt:"2026-09-09T04:00:00.000Z",snapshotPeriod:"current_total",market:"US",sales:100,gmvValue:500,gmvCurrency:"USD"};
  return {id:"presentation-test",market:"US",product:{name:"Bracelet",plannedPrice:25,currency:"USD"},monitoredProductIds:["p1"],monitoredShopIds:[id],candidateProducts:[{id:"p1",title:"Known bracelet",market:"US",shopId:id}],candidateShops:[{id,shopId:"",name:"Known shop",market:"US"}],productSnapshots:{p1:[{...snapshot,productId:"p1",totalSales:42,priceValue:12,comparisonCurrency:"USD"}]},shopSnapshots:{[id]:[snapshot]}};
}
const brief=()=>[
  "## 1｜市场热度\n\n状态：数据不足\n\n判断：快照不能证明近期升温，不建议据此扩大投入。",
  `## 2｜谁在变化\n\n${table(["类型","对象ID","名称","短标题","事实","判断","建议","证据"],[["商品","p1","Known bracelet","核查报价","报价记录12","不能确认主动调价","核实同一SKU","competitor.p1.current.priceValue"]])}`,
  "## 3｜我的价格位置\n\n判断：缺少同规格样本，暂不判断高低。",
  `## 4｜跨国异动\n\n${table(["国家","短标题","销量变化","视频关联变化","达人关联变化","判断","证据"],[["US","本地待观察","未采集","未采集","未采集","缺少可比周期","archive.targetMarket"]])}`,
  `## 5｜今日行动\n\n${table(["优先级","动作","具体做法","类型","对象ID或国家","依据","完成标准","证据"],[["P1","核对SKU报价","打开该商品详情，核对件数与规格","product","p1","报价缺少规格条件","形成同规格记录","competitor.p1.current.priceValue"]])}`,
].join("\n\n");
function envelope(current,module="competitor_monitoring",raw=brief()){
  const request=buildCodexMonitoringAnalysisRequest(current,module),analysis={schemaVersion:"codex-monitoring-analysis.v1",status:"completed",author:"chatgpt-web",module,monitorId:current.id,generatedAt:"2026-09-09T04:50:00.000Z",projectionVersion:1,raw_report:raw};
  for(const key of ["promptId","promptVersion","promptHash","inputFingerprint"])analysis[key]=request[key];
  return {request,analysis};
}
function withOldPrompt(current,version="1.6"){
  const {request,analysis}=envelope(current),old=readFileSync(new URL(`../automation/prompts/competitor-monitoring.v${version}.md`,import.meta.url),"utf8").trimEnd();
  const input=structuredClone(request.input);input.promptVersion=version;input.promptHash=hash(old);
  analysis.promptVersion=version;analysis.promptHash=input.promptHash;analysis.inputFingerprint=hash(JSON.stringify(input));
  current.codexModuleAnalyses={competitor_monitoring:analysis};anchorScreeningAnalysisInput(current,analysis,input);
  return {analysis,input};
}

test("new fixed tables project unique typed cards, source objects, concrete action and completion",()=>{
  const current=monitor(),{request,analysis}=envelope(current),before=JSON.stringify({current,request,analysis});
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true,promptCurrent:true});
  assert.equal(p.source.rawReportHash,hash(analysis.raw_report));assert.equal(p.source.generatedAt,analysis.generatedAt);
  assert.match(p.summary.conclusion,/不能证明.*不建议/);
  const product=p.sections[1].cards[0],action=p.sections[4].cards[0];
  assert.equal(product.type,"product");assert.equal(product.title,"核查报价");assert.equal(product.conclusion,"不能确认主动调价");
  assert.equal(product.metrics.find(m=>m.label==="累计销量").value,"42");
  assert.equal(action.type,"action");assert.equal(action.action,"打开该商品详情，核对件数与规格");assert.equal(action.completion,"形成同规格记录");
  assert.deepEqual(action.sources.map(source=>[source.kind,source.id]),[["competitor","p1"]]);
  assert.equal(p.sections.flatMap(section=>section.cards).filter(card=>card.type==="action").length,1);
  assert.equal(JSON.stringify({current,request,analysis}),before);
});

test("old raw report remains current for display after prompt-only upgrade, but cannot be newly accepted",()=>{
  const current=monitor(),{analysis}=withOldPrompt(current),before=JSON.stringify(current);
  const state=codexMonitoringAnalysisState(current,"competitor_monitoring"),p=state.operatorPresentation;
  assert.equal(state.status,"invalidated");assert.equal(validateCodexMonitoringAnalysis(current,"competitor_monitoring",analysis).status,"invalidated");
  assert.equal(p.displayEligible,true);assert.equal(p.current,true);assert.equal(p.promptCurrent,false);assert.equal(p.validation.status,"same_data_previous_prompt");
  assert.equal(p.source.promptVersion,"1.6");assert.equal(p.source.inputFingerprint,analysis.inputFingerprint);
  assert.equal(JSON.stringify(current),before);
});

test("historical metric cards use only archived original values, not current values",()=>{
  const current=monitor(),{analysis}=withOldPrompt(current);
  current.productSnapshots.p1[0].totalSales=999;
  const p=operatorPresentationForAnalysis(current,"competitor_monitoring",analysis);
  assert.equal(p.displayEligible,true);assert.equal(p.current,false);assert.equal(p.validation.status,"historical");
  assert.equal(p.sections[1].cards[0].metrics.find(m=>m.label==="累计销量").value,"42");
  assert.equal(analysis.raw_report,brief());
});

test("original identity enrichment remains display current through a known prompt upgrade",()=>{
  const current=monitor(),{analysis}=withOldPrompt(current);
  Object.assign(current.candidateShops[0],{shopId:"s1",shopUrl:"https://tk.zhenghedata.com/shop/search/detail?id=7495982951568345454"});
  assert.equal(operatorPresentationForAnalysis(current,"competitor_monitoring",analysis).current,true);
  current.shopSnapshots.s1[0].capturedAt="2026-09-09T05:00:00.000Z";
  assert.equal(operatorPresentationForAnalysis(current,"competitor_monitoring",analysis).current,false);
});

for(const [label,mutate] of Object.entries({
  "unknown prompt":(m,a)=>{a.promptVersion="99";},
  "forged prompt hash":(m,a)=>{a.promptHash="0".repeat(64);},
  "forged author":(m,a)=>{a.author="not-chatgpt-web";},
  "modified input receipt":m=>{m.codexModuleAnalysisInputs.competitor_monitoring.input.archive.targetMarket="MY";},
  "modified original report":(m,a)=>{a.raw_report+="changed";},
  "wrong monitor":(m,a)=>{a.monitorId="other-monitor";},
}))test(`historical display rejects ${label}`,()=>{
  const current=monitor(),{analysis}=withOldPrompt(current);mutate(current,analysis);
  assert.equal(operatorPresentationForAnalysis(current,"competitor_monitoring",analysis).displayEligible,false);
});

test("missing original receipt only permits exact strict input reconstruction, not changed evidence",()=>{
  const current=monitor(),{analysis}=withOldPrompt(current);delete current.codexModuleAnalysisInputs;
  assert.equal(operatorPresentationForAnalysis(current,"competitor_monitoring",analysis).current,true);
  current.productSnapshots.p1[0].totalSales=999;
  assert.equal(operatorPresentationForAnalysis(current,"competitor_monitoring",analysis).displayEligible,false);
});

test("unknown IDs, arbitrary URLs, ambiguous names and absent refs never become object links",()=>{
  const current=monitor(),{request,analysis}=envelope(current);
  analysis.raw_report="## 1｜发现\n\n"+table(["短标题","类型","对象ID","来源"],[["Fake","product","p999","[查看](javascript:alert(1)); competitor.p999.current.priceValue"],["Unrelated","product","p1suffix","https://evil.example/p1"]]);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.ok(p.sections.flatMap(s=>s.cards).every(card=>!card.sources.length));
});

test("legacy risk/opportunity prose has short unique titles and preserves every boundary in details",()=>{
  const current=monitor(),raw="## 6｜当前机会＆风险\n\n### 机会\n\n- **已有本地参考**：存在销售记录，但不能据此认定本商品已经验证。\n\n### 风险\n\n- **不得直接照搬品牌**："+"当前原图存在品牌元素，".repeat(15)+"没有品牌授权事实。",{request,analysis}=envelope(current,"snapshot_screening",raw);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  const cards=p.sections[0].cards;
  assert.ok(cards.some(card=>card.type==="risk"));
  const risk=cards.find(card=>card.type==="risk");assert.equal(risk.title,"不得直接照搬品牌");assert.ok(risk.details.endsWith("没有品牌授权事实。"));assert.ok(risk.previewTruncated);
  assert.ok(risk.conclusion.length<=60);assert.ok(risk.title.length<=24);
});

test("synthesis old chapter anchors exclude summary while raw chapter index stays available",()=>{
  const current=monitor(),raw="## 1｜综合摘要\n\n结论：等待核验。\n\n## 2｜市场表现\n\n销量未变。\n\n## 8｜运营建议\n\n"+table(["优先级","关联对象","具体动作","依据／来源","完成标准"],[["P1","Known shop","核查同规格","原数据未证明可比","形成同规格记录"]]),{request,analysis}=envelope(current,"priority_detail_synthesis",raw);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.deepEqual(p.sections.map(s=>s.originalIndex),[-1,0,6]);assert.deepEqual(p.sections.map(s=>s.sourceChapterIndex),[0,1,7]);
  const action=p.sections[2].cards[0];assert.equal(action.evidence,"原数据未证明可比");assert.equal(action.completion,"形成同规格记录");
});

test("current-total metrics never masquerade as 7D and long method notes are appendix details",()=>{
  const current=monitor(),{request,analysis}=envelope(current);analysis.raw_report+="\n\n## 6｜详细解释\n\n口径：本次都是累计快照，不能视为7D销量。";
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.ok(p.sections[1].cards[0].metrics.every(metric=>metric.label!=="7D销量"));
  assert.ok(p.sections[5].cards.every(card=>card.type==="detail"));
  assert.match(p.sections[5].cards[0].details,/不能视为7D销量/);
});

function shopReport(version){
  const modern=version==="1.5";
  return ["## 1｜店铺动作摘要\n\n状态：数据不足\n\n判断：不能确认店铺动作。",
    `## 2｜哪家店在行动\n\n${table(modern?["店铺ID","店铺","市场","短标题","动作类型","事实","判断","建议","证据"]:["店铺ID","店铺","市场","动作类型","事实","判断","建议","证据"])}`,
    `## 3｜商品与店铺联动\n\n${table(modern?["店铺ID","商品ID","短标题","商品变化","店铺变化","判断","证据"]:["店铺ID","商品ID","商品变化","店铺变化","判断","证据"])}`,
    `## 4｜运营行动\n\n${table(modern?["优先级","店铺ID","动作","具体做法","依据","完成标准","类型","对象ID","证据"]:["优先级","店铺ID","动作","依据","完成标准","类型","对象ID","证据"])}`,
    "## 5｜详细解释\n\n暂无补充"].join("\n\n");
}
test("shop 1.5 validates its new columns separately, without weakening 1.4 or evidence checks",()=>{
  const current=monitor(),{request}=envelope(current,"competitor_shop_monitoring",shopReport("1.5"));
  assert.deepEqual(validateShopActivityReport(shopReport("1.5"),request.input,"1.5"),[]);
  assert.deepEqual(validateShopActivityReport(shopReport("1.4"),request.input,"1.4"),[]);
  assert.ok(validateShopActivityReport(shopReport("1.4"),request.input,"1.5").length);
  assert.ok(validateShopActivityReport(shopReport("1.5"),request.input,"1.4").length);
  const wrong=shopReport("1.5").replace("## 5｜详细解释","| P1 | s1 | 查报价 | 核对SKU | 数据变化 | 核查完成 | product | other | competitor.p1.current.priceValue |\n\n## 5｜详细解释");
  assert.ok(validateShopActivityReport(wrong,request.input,"1.5").length);
});

test("legacy product/store table never borrows whole-store metrics for a product example",()=>{
  const current=monitor(),raw="## 4｜竞品变化\n\n"+table(["商品／店铺","必要表现","判断","证据来源"],[["Unselected charm｜Known shop","累计总销量3；不是全店销量100","不能转嫁全店表现","旧报告原文"]]),{request,analysis}=envelope(current,"priority_detail_synthesis",raw);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true}),card=p.sections[0].cards[0];
  assert.equal(card.type,"product");assert.ok(card.sources.some(source=>source.kind==="shop"));
  assert.ok(card.metrics.every(metric=>metric.scope!=="shop"));
  assert.ok(!card.metrics.some(metric=>metric.value==="100"||metric.value==="500"));
});

test("legacy H3 store body stays one object card with all examples and limitations",()=>{
  const current=monitor(),raw="## 5｜竞品店变化\n\n### Known shop\n\n全店规模不是目标商品贡献。\n\n- **商品一**：累计销量3。\n\n- **商品二**：累计销量5。\n\n不能直接复制品牌或包装。",{request,analysis}=envelope(current,"priority_detail_synthesis",raw);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.equal(p.sections[0].cards.length,1);
  const card=p.sections[0].cards[0];assert.equal(card.type,"shop");assert.equal(card.title,"Known shop");
  assert.match(card.details,/商品一[\s\S]*商品二[\s\S]*不能直接复制品牌/);
  assert.ok(card.metrics.every(metric=>metric.scope==="shop"));
});

test("legacy complete bold conclusion retains its negative qualifier instead of cutting after but",()=>{
  const current=monitor(),conclusion="US 的串珠手链有真实销售记录，但仍没有找到与目标图完全一致的粉色串珠与固定蝴蝶结吊饰成品手链独立商品，不据此判定目标款已验证。";
  const {request,analysis}=envelope(current,"priority_detail_synthesis",`## 1｜综合摘要\n\n第二阶段详情把第一阶段最关键的问题进一步拆开了：**${conclusion}**\n\n原文补充边界保持。`);
  analysis.promptVersion="2.7";
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.equal(p.summary.conclusion,conclusion);assert.ok(!p.summary.conclusion.endsWith("…"));assert.match(p.summary.details,/原文补充边界保持/);
});

test("new synthesis structured summary tables remain cards; only legacy duplicate summary tables become appendix",()=>{
  const current=monitor(),raw="## 1｜综合摘要\n\n综合结论：待验证。\n\n### 重要发现\n\n"+table(["短标题","必要证据","运营判断","类型","对象ID","来源与关联对象"],[["核查当前报价","报价12","尚无可比规格","product","p1","competitor.p1.current.priceValue"]]),{request,analysis}=envelope(current,"priority_detail_synthesis",raw);
  assert.equal(analysis.promptVersion,"3.0");
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:true});
  assert.ok(p.sections[0].cards.some(card=>card.title==="核查当前报价"&&card.type==="product"));
});

test("legacy plain numbered chapters and pasted TSV tables retain metrics and tasks across citation gaps",()=>{
  const current=monitor(),raw=[
    "商品：Known bracelet","1｜市场状态＋当前决策","市场状态","数据不足，不能判断增长。",
    "2｜市场关键数据","指标\t数值\t范围与时间口径","累计销量\t42\t已选样本累计",
    "","analysis-evidence(20260908-0143… +3","","视频关联\t33\t累计关联，不是新发布",
    "3｜重点竞品和店铺","重点竞品","Known bracelet | US | B","为什么看：累计总销量42，可作为参考。",
    "6｜当前机会＆风险","风险","- **同款待验证**：不能把相关款当目标款。",
    "7｜今日行动","优先级\t具体动作\t完成标准","P1\t核查同规格报价\t形成可比记录",
  ].join("\n"),{request,analysis}=envelope(current,"snapshot_screening",raw);
  const p=buildOperatorReportPresentation({analysis,input:request.input,displayEligible:true,current:false});
  assert.equal(p.sections.length,5);assert.deepEqual(p.sections.map(s=>s.originalIndex),[0,1,2,5,6]);
  assert.equal(p.sections[1].cards.filter(c=>c.type==="metric").length,2);
  assert.equal(p.sections[1].cards[1].metrics[0].value,"33");
  assert.equal(p.sections[4].cards[0].type,"action");assert.equal(p.sections[4].cards[0].completion,"形成可比记录");
});
