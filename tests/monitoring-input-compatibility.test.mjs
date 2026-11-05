import {bundle} from './helpers/report-bundle.mjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  anchorScreeningAnalysisInput,
  buildCodexMonitoringAnalysisRequest,
  codexMonitoringAnalysisState,
  validateCodexMonitoringAnalysis,
} from "../automation/codex-monitoring-analysis.mjs";
import { applyCodexMonitoringAnalysisToMonitor } from "../automation/codex-monitoring-analysis-persistence.mjs";
import { compareIdentityNavigationEnrichment, recoverComparisonInputArchive } from "../automation/monitoring-input-compatibility.mjs";

const sha=value=>createHash("sha256").update(value).digest("hex");
const shopSourceId="7495982951568345454",productSourceId="1732060069595418990";
const shopUrl=`https://www.fastmoss.com/zh/shop-marketing/detail/${shopSourceId}`;
const enrichedUrl=`https://tk.zhenghedata.com/shop/search/detail?id=${shopSourceId}`;
function monitor(){
  const common={market:"US",snapshotPeriod:"current_total",comparisonCurrency:"USD",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot"};
  const snapshot=(letter,time,values)=>({...common,capturedAt:time,batchId:`batch-${letter}`,sourceVersion:`${letter.repeat(64)}|fastmoss-selected-object-snapshot-v1`,evidence:{snapshotHash:letter.repeat(64)},...values});
  return {id:"identity-navigation-test",market:"US",product:{name:"Bracelet",plannedPrice:25,currency:"USD"},monitoredProductIds:["p1"],monitoredShopIds:["gifolove"],
    candidateProducts:[{id:"p1",title:"Bracelet",market:"US",shopId:"gifolove"}],
    candidateShops:[{id:"gifolove",shopId:"",sourceShopId:"",name:"gifolove",market:"US"}],
    productSnapshots:{p1:[snapshot("a","2026-09-08T04:00:00.000Z",{productId:"p1",productUrl:`https://www.fastmoss.com/zh/e-commerce/detail/${productSourceId}`,totalSales:151,priceValue:21.24,priceCurrency:"USD"}),snapshot("b","2026-09-09T04:00:00.000Z",{productId:"p1",productUrl:`https://www.fastmoss.com/zh/e-commerce/detail/${productSourceId}`,totalSales:152,priceValue:27.5,priceCurrency:"USD"})]},
    shopSnapshots:{gifolove:[snapshot("c","2026-09-08T04:00:00.000Z",{shopId:"gifolove",sourceShopId:"gifolove",shopUrl,sales:20800,gmvValue:198700,productCount:187}),snapshot("d","2026-09-09T04:00:00.000Z",{shopId:"gifolove",sourceShopId:"gifolove",shopUrl,sales:20800,gmvValue:198700,productCount:187})]},
  };
}
function shopReport(){
  return ["## 1｜店铺动作摘要\n\n状态：数据不足\n\n判断：暂无可确认动作。",
    "## 2｜哪家店在行动\n\n| 店铺ID | 店铺 | 市场 | 短标题 | 动作类型 | 事实 | 判断 | 建议 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "## 3｜商品与店铺联动\n\n| 店铺ID | 商品ID | 短标题 | 商品变化 | 店铺变化 | 判断 | 证据 |\n| --- | --- | --- | --- | --- | --- | --- |",
    "## 4｜运营行动\n\n| 优先级 | 店铺ID | 动作 | 具体做法 | 依据 | 完成标准 | 类型 | 对象ID | 证据 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    "## 5｜详细解释\n\n暂无补充"].join("\n\n");
}
function fixture(module="competitor_monitoring"){
  const current=monitor(),request=buildCodexMonitoringAnalysisRequest(current,module);
  const analysis={schemaVersion:"codex-monitoring-analysis.v1",author:"chatgpt-web",status:"completed",module,monitorId:current.id,
    ...Object.fromEntries(["promptId","promptVersion","promptHash","inputFingerprint"].map(key=>[key,request[key]])),
    generatedAt:"2026-09-09T04:43:55.861Z",projectionVersion:1,raw_report:bundle(module==="competitor_shop_monitoring"?shopReport():"## 每日市场简报\n\n本轮价格观察不证明店铺主动调价。")};
  current.codexModuleAnalyses={[module]:analysis};
  anchorScreeningAnalysisInput(current,analysis,request.input);
  return {current,request,analysis,module};
}
function enrich(current){Object.assign(current.candidateShops[0],{shopId:"gifolove",sourceShopId:"gifolove",shopUrl:enrichedUrl});}

for(const module of ["competitor_monitoring","competitor_shop_monitoring"]){
  test(`${module}: only proved empty navigation identity fills remain valid, without re-stamping`,()=>{
    const {current,request,analysis}=fixture(module),saved=structuredClone(analysis);
    assert.equal(codexMonitoringAnalysisState(current,module).inputCompatibility,undefined);
    enrich(current);
    const state=codexMonitoringAnalysisState(current,module),validation=validateCodexMonitoringAnalysis(current,module,analysis);
    assert.equal(state.status,"completed",state.errors.join(";"));
    assert.equal(state.inputFingerprint,request.inputFingerprint);
    assert.notEqual(state.expectedInputFingerprint,state.inputFingerprint);
    assert.equal(state.inputCompatibility.currentInputFingerprint,state.expectedInputFingerprint);
    assert.equal(state.inputCompatibility.reportHash,sha(analysis.raw_report));
    assert.deepEqual(state.inputCompatibility.changedObjects,[{kind:"shop",id:"gifolove"}]);
    assert.equal(state.inputCompatibility.changedPaths.length,3);
    assert.deepEqual(validation.analysis,saved);
    assert.deepEqual(current.codexModuleAnalyses[module],saved);
    assert.deepEqual(current.codexModuleAnalysisInputs[module].input,request.input);
  });
}

test("normal persistence now anchors comparison input, without touching snapshots or analysis hashes",()=>{
  const {current,analysis,module}=fixture();delete current.codexModuleAnalysisInputs;
  const next=applyCodexMonitoringAnalysisToMonitor(current,module,analysis);
  assert.ok(next.codexModuleAnalysisInputs[module].input);
  assert.deepEqual(next.codexModuleAnalyses[module],analysis);
  assert.deepEqual(next.productSnapshots,current.productSnapshots);
  enrich(next);
  assert.equal(codexMonitoringAnalysisState(next,module).status,"completed");
});

const unsafeMutations={
  "price":m=>{m.productSnapshots.p1[1].priceValue=28;},
  "sales":m=>{m.shopSnapshots.gifolove[1].sales=20801;},
  "GMV":m=>{m.shopSnapshots.gifolove[1].gmvValue=198701;},
  "capture time, even with identical metrics":m=>{m.shopSnapshots.gifolove[1].capturedAt="2026-09-09T05:35:00.000Z";},
  "batch":m=>{m.shopSnapshots.gifolove[1].batchId="new-batch";},
  "prior snapshot pair":m=>{m.productSnapshots.p1.shift();},
  "new snapshot, even with identical metrics":m=>{const row=structuredClone(m.shopSnapshots.gifolove[1]);row.capturedAt="2026-09-09T05:35:00.000Z";row.sourceVersion=`${"e".repeat(64)}|fastmoss-selected-object-snapshot-v1`;row.evidence.snapshotHash="e".repeat(64);m.shopSnapshots.gifolove.push(row);},
  "period":m=>{m.shopSnapshots.gifolove[1].snapshotPeriod="recent7";},
  "date range":m=>{m.shopSnapshots.gifolove[1].snapshotDateRange={start:"2026-09-01",end:"2026-09-07"};},
  "currency":m=>{m.shopSnapshots.gifolove[1].comparisonCurrency="MYR";},
  "selected product scope":m=>{m.monitoredProductIds=[];},
  "selected shop scope":m=>{m.monitoredShopIds=[];m.candidateShops=[];},
  "product-shop relation":m=>{m.candidateProducts[0].shopId="other-shop";},
  "planned price":m=>{m.product.plannedPrice=26;},
  "market":m=>{m.market="MY";},
  "identity name":m=>{m.candidateShops[0].name="other-shop";},
  "non-empty identity replacement":m=>{m.candidateShops[0].id="other-shop";},
  "unproven source ID":m=>{m.candidateShops[0].sourceShopId="other-shop";},
  "other official shop URL":m=>{m.candidateShops[0].shopUrl=enrichedUrl.replace(shopSourceId,"7495982951568345455");},
  "untrusted host":m=>{m.candidateShops[0].shopUrl=enrichedUrl.replace("tk.zhenghedata.com","evil.example");},
  "unsafe URL scheme":m=>{m.candidateShops[0].shopUrl="javascript:alert(1)";},
  "query redirect":m=>{m.candidateShops[0].shopUrl=enrichedUrl+"&redirect=https://evil.example";},
  "URL credentials":m=>{m.candidateShops[0].shopUrl=enrichedUrl.replace("https://","https://user:secret@");},
  "prompt":m=>{m.codexModuleAnalyses.competitor_monitoring.promptHash="f".repeat(64);},
  "author":m=>{m.codexModuleAnalyses.competitor_monitoring.author="legacy";},
  "invalid generation time":m=>{m.codexModuleAnalyses.competitor_monitoring.generatedAt="invalid";},
  "modified original input":m=>{m.codexModuleAnalysisInputs.competitor_monitoring.input.archive.targetMarket="MY";},
  "modified original report":m=>{m.codexModuleAnalyses.competitor_monitoring.raw_report+=" modified";},
  "no original input":m=>{delete m.codexModuleAnalysisInputs;},
  "wrong report receipt":m=>{m.codexModuleAnalysisInputs.competitor_monitoring.reportHash="0".repeat(64);},
};
for(const [label,mutate] of Object.entries(unsafeMutations))test(`identity compatibility rejects ${label}`,()=>{
  const {current,module}=fixture();enrich(current);mutate(current);
  const state=codexMonitoringAnalysisState(current,module);
  assert.equal(state.status,"invalidated",label);
  assert.equal(state.inputCompatibility,undefined,label);
});

test("product detail URL enrichment requires the original same-object official URL, not a matching title",()=>{
  const {current,request,module}=fixture();current.candidateProducts[0].productUrl=`https://tk.zhenghedata.com/product/search/detail?id=${productSourceId}`;
  assert.equal(codexMonitoringAnalysisState(current,module).status,"completed");
  const original=structuredClone(request.input),next=buildCodexMonitoringAnalysisRequest(current,module).input;
  original.competitorProducts[0].current.productUrl="";original.competitorProducts[0].previous.productUrl="";
  const comparison=structuredClone(next);comparison.competitorProducts[0].current.productUrl="";comparison.competitorProducts[0].previous.productUrl="";
  assert.equal(compareIdentityNavigationEnrichment(original,comparison),null);
});

test("an existing URL cannot be replaced, even by an equivalent provider URL",()=>{
  const {current,module}=fixture();current.candidateShops[0].shopUrl=shopUrl;
  const request=buildCodexMonitoringAnalysisRequest(current,module),analysis={...current.codexModuleAnalyses[module],inputFingerprint:request.inputFingerprint};
  current.codexModuleAnalyses[module]=analysis;anchorScreeningAnalysisInput(current,analysis,request.input);
  enrich(current);
  assert.equal(codexMonitoringAnalysisState(current,module).status,"invalidated");
});

test("legacy recovery requires matching original job input, actual prompt, exact report, identity and completion",async()=>{
  const {request,analysis}=fixture(),directory=await mkdtemp(path.join(os.tmpdir(),"monitoring-input-receipt-"));
  const protocolVersion="module-markdown-batched-files-v6",kind="monitoring";
  const taskId=`webgpt_${sha(JSON.stringify({protocol:protocolVersion,monitorId:analysis.monitorId,module:analysis.module,kind,inputFingerprint:analysis.inputFingerprint,promptHash:analysis.promptHash})).slice(0,32)}`;
  const job=path.join(directory,taskId);await mkdir(job);
  const envelope={taskId,protocolVersion,kind,request,masterPrompt:request.prompt,createdAt:"2026-09-09T04:38:00.000Z"};
  const result={taskId,provider:"chatgpt-web",response:analysis.raw_report,completedAt:"2026-09-09T04:43:55.854Z"};
  const save=async(q=envelope,r=result)=>{await writeFile(path.join(job,"request.json"),JSON.stringify(q));await writeFile(path.join(job,"result.json"),JSON.stringify(r));};
  await save();const recovered=recoverComparisonInputArchive(analysis,directory);
  assert.deepEqual(recovered.input,request.input);assert.equal(recovered.jobId,taskId);
  for(const patch of [
    {response:"different result"},{response:analysis.raw_report+"\n"},{taskId:"other-job"},{provider:"other-provider"},{completedAt:""},{completedAt:"2026-09-09T05:00:00.000Z"},
  ]){await save(envelope,{...result,...patch});assert.equal(recoverComparisonInputArchive(analysis,directory),null);}
  for(const patch of [
    {masterPrompt:"different prompt"},{taskId:"other-job"},{protocolVersion:"unknown"},{createdAt:"2026-09-10T00:00:00.000Z"},
    {request:{...request,monitorId:"other-monitor"}},{request:{...request,module:"competitor_shop_monitoring"}},{request:{...request,prompt:"different prompt"}},
  ]){await save({...envelope,...patch});assert.equal(recoverComparisonInputArchive(analysis,directory),null);}
  assert.equal(recoverComparisonInputArchive(analysis,path.join(directory,"missing")),null);
});
