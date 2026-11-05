import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const serverSource=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
const productAnalysisSource=await readFile(new URL("../automation/codex-product-analysis.mjs",import.meta.url),"utf8");

function block(source,startMarker,endMarker){
  const start=source.indexOf(startMarker),end=source.indexOf(endMarker,start+startMarker.length);
  assert.notEqual(start,-1,`缺少源码起点：${startMarker}`);
  assert.notEqual(end,-1,`缺少源码终点：${endMarker}`);
  return source.slice(start,end);
}

test("网页 GPT 自动队列按数据阶段选择商品总览、重点店筛选或详情综合分析",()=>{
  assert.match(serverSource,/\/api\/codex-analysis-requests/);
  const requestIndex=block(serverSource,"function codexAnalysisRequestIndex()","function currentBusinessAnalysisRequest");
  assert.match(requestIndex,/!verifiedZhengheDiscoveryReady\(monitor\)/);
  assert.doesNotMatch(requestIndex,/kind:"product_overview"|buildCodexProductAnalysisRequest/);
  assert.match(requestIndex,/CODEX_MONITORING_STAGE_MODULES\.snapshot_screening/);
  assert.match(requestIndex,/module='priority_detail_synthesis'/);
  assert.match(serverSource,/businessAnalysisModuleAfterCollection/);
});

test("第一阶段仅回填自身报告，不派生跨模块旧结论",()=>{
  const persist=block(serverSource,"async function persistWebGptBusinessAnalysis(indexed,analysis)","async function drainWebGptBusinessAnalyses");
  assert.doesNotMatch(persist,/analysis\.product_overview|analysis\.competitor_monitoring|analysis\.competitor_shop_monitoring/);
  assert.match(persist,/analysis.raw_report/);
  assert.match(persist,/module:indexed\.module/);
});

test("网页 GPT 退避期间保留具体失败对象和原因，成功回填后才清除",()=>{
  const drain=block(serverSource,"async function drainWebGptBusinessAnalyses","function startWebGptBusinessAnalysisWorker");
  assert.match(drain,/lastFailedMonitorId=indexed\.monitorId/);
  assert.match(drain,/lastFailedModule=indexed\.module/);
  assert.match(drain,/failedStillPending/);
  assert.doesNotMatch(drain,/processed:0,failed:0,lastError:""/);
});

test("Codex 回填不得自动启动郑和重点详情，详情必须人工确认",()=>{
  const route=block(serverSource,"if(request.method===\"POST\"&&codexAnalysisMatch?.[2])","const productMonitorMatch");
  assert.match(route,/manualPriorityDetailReady/);
  assert.match(route,/detailStartPolicy:"human_confirmation_required"/);
  assert.match(route,/detailTask:null/);
  assert.doesNotMatch(route,/queueProductMonitorCollection|startProductMonitorScriptWorker/);
});

test("旧商品总览契约仍兼容，FastMoss 新流程由两阶段统一提示词接管",()=>{
  assert.match(productAnalysisSource,/selectedFastMossSnapshots/);
  assert.match(productAnalysisSource,/priorityDetailResearch/);
  assert.match(productAnalysisSource,/analysisPhase: priorityDetailResearch \? "priority_detail_review" : "snapshot_screening"/);
  assert.match(productAnalysisSource,/fastmoss_selected_object_snapshot/);
});
