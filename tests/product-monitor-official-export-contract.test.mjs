import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

const runnerSource=await readFile(new URL("../automation/run-product-browser-report.mjs",import.meta.url),"utf8");
const storeSource=await readFile(new URL("../automation/product-monitor-store.mjs",import.meta.url),"utf8");
const serverSource=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");

function sourceBlock(source,startMarker,endMarker="") {
  const start=source.indexOf(startMarker);
  assert.notEqual(start,-1,`缺少源码起点：${startMarker}`);
  const end=endMarker?source.indexOf(endMarker,start+startMarker.length):source.length;
  if(endMarker)assert.notEqual(end,-1,`缺少源码终点：${endMarker}`);
  return source.slice(start,end);
}

test("runner 将官网明确暂无数据标成 terminal unavailable，并在点击导出前返回",()=>{
  const productBlock=sourceBlock(runnerSource,"async function collectProductModule","function parseCreator");
  const productUnavailable=productBlock.indexOf("if(await officialModuleHasNoExportableRows(page))");
  const productDownload=productBlock.indexOf("exportActiveDetailModule(page, product, key)");
  assert.ok(productUnavailable>=0&&productUnavailable<productDownload,"商品暂无数据判断必须早于官方导出");
  const productBranch=productBlock.slice(productUnavailable,productDownload);
  assert.match(productBranch,/return\s*\{rows:\[\],evidence:exportEvidence\(key,null,"unavailable","zhenghe_official_export_unavailable",null/);
  assert.match(productBranch,/rowCount:null/);
  assert.match(productBranch,/terminal:true/);
  assert.doesNotMatch(productBranch,/exportActiveDetailModule|waitForEvent\("download"/);

  const shopBlock=sourceBlock(runnerSource,"async function collectShopDetail","const mergeRowsById=");
  const shopUnavailable=shopBlock.indexOf("if(await officialModuleHasNoExportableRows(page))");
  const shopDownload=shopBlock.indexOf("exportActiveShopModule(page,shop,key)");
  assert.ok(shopUnavailable>=0&&shopUnavailable<shopDownload,"店铺暂无数据判断必须早于官方导出");
  const shopBranch=shopBlock.slice(shopUnavailable,shopDownload);
  assert.match(shopBranch,/exports\[key\]=exportEvidence\(key,null,"unavailable","zhenghe_official_export_unavailable",null/);
  assert.match(shopBranch,/rowCount:null/);
  assert.match(shopBranch,/terminal:true/);
  assert.doesNotMatch(shopBranch,/exportActiveShopModule|waitForEvent\("download"/);
});

test("runner 只接纳与当前模块表头匹配且已完成校验的官方 XLSX",()=>{
  const parseBlock=sourceBlock(runnerSource,"function exportedRows","function exportedValue");
  assert.match(parseBlock,/const rules=officialModuleHeaderRules\[moduleKey\]/);
  assert.match(parseBlock,/rules\.every\(group=>group\.some\(pattern=>headers\.some\(header=>pattern\.test\(header\)\)\)\)/);
  assert.match(parseBlock,/if\(!matched\)throw new Error\(`\$\{moduleKey\} 官方 XLSX 表头与当前模块不匹配，已拒绝入库`\)/);

  const detailExport=sourceBlock(runnerSource,"async function exportActiveDetailModule","async function exportActiveShopModule");
  const detailSave=detailExport.indexOf("download.saveAs(pendingFile)");
  const detailValidate=detailExport.indexOf("exportedRows(await readFile(pendingFile),moduleKey)");
  const detailPromote=detailExport.indexOf("rename(pendingFile,file)");
  assert.ok(detailSave>=0&&detailSave<detailValidate&&detailValidate<detailPromote,"商品 XLSX 必须先保存 pending、校验表头，再晋升正式文件");

  const shopExport=sourceBlock(runnerSource,"async function exportActiveShopModule","function creatorFromExport");
  const shopSave=shopExport.indexOf("download.saveAs(pendingFile)");
  const shopValidate=shopExport.indexOf("exportedRows(await readFile(pendingFile),moduleKey)");
  const shopPromote=shopExport.indexOf("rename(pendingFile,file)");
  assert.ok(shopSave>=0&&shopSave<shopValidate&&shopValidate<shopPromote,"店铺 XLSX 必须先保存 pending、校验表头，再晋升正式文件");

  const recovery=sourceBlock(runnerSource,"async function recoverSavedModuleExport","async function collectProductModule");
  assert.match(recovery,/name\.startsWith\(`\$\{moduleKey\}-`\)&&\/\\\.xlsx\$\/i\.test\(name\)/);
  assert.equal("pending-videos-1.xlsx".startsWith("videos-"),false,"pending 文件不得符合恢复文件命名契约");
  assert.equal("videos-1.xlsx".startsWith("videos-"),true);
  assert.match(recovery,/exportedRows\(await readFile\(file\),moduleKey\)/,"磁盘恢复也必须重新校验模块表头");
});

test("本机任务将 research.stage/progress 同步到 job 和 collectionTask",()=>{
  const worker=sourceBlock(serverSource,"async function executeNextProductMonitorScriptJob","async function drainProductMonitorScriptJobs");
  assert.match(worker,/research=\(isFastMossSnapshot\?monitor\?\.lastCollection:monitor\?\.research\)\|\|\{\}/);
  assert.match(worker,/const percent=Math\.max\(10,Math\.min\(89,Number\(research\.progress\)\|\|10\)\)/);
  assert.match(worker,/const message=String\(research\.stage\|\|currentJob\.message\|\|"正在执行官网官方导出"\)/);
  const update=worker.indexOf('updateProductMonitorJob(job.id,{status:"exporting",phase:isFastMossSnapshot?"selected_object_snapshot":"official_export_script",percent,message})');
  const sync=worker.indexOf("syncProductMonitorCollectionTask(job.monitorId,updated)",update);
  assert.ok(update>=0&&sync>update,"research 进度必须先写 job，再同步到 collectionTask");
});

test("完整详情刷新只传入两阶段筛选出的重点商品和店铺，重试保留既有 research",()=>{
  const detailRefresh=sourceBlock(storeSource,"export async function runProductMonitorDetailRefresh","export async function runProductMonitorRetryMissingDetails");
  assert.match(detailRefresh,/const eligible=selectionSource==="product_overview_priority"\?productOverviewPriorityDetailSelection\(monitor,selected\):\(monitor\.monitoringProvider==="fastmoss"\?fastMossEligibleDetailSelection\(monitor\):\{productIds:monitor\.monitoredProductIds,shopIds:monitor\.monitoredShopIds\}\)/);
  assert.match(detailRefresh,/const requestedProducts=Array\.isArray\(selected\?\.productIds\)\?unique\(selected\.productIds\.map\(String\)\):eligible\.productIds/);
  assert.match(detailRefresh,/const requestedShops=Array\.isArray\(selected\?\.shopIds\)\?unique\(selected\.shopIds\.map\(String\)\):eligible\.shopIds/);
  assert.match(detailRefresh,/const productIds=requestedProducts\.filter\(id=>eligible\.productIds\.includes\(id\)\)/);
  assert.match(detailRefresh,/const shopIds=requestedShops\.filter\(id=>eligible\.shopIds\.includes\(id\)\)/);
  assert.match(detailRefresh,/runProductMonitorResearch\(id,\{[^}]*productIds,shopIds,skipProducts:productIds\.length===0[^}]*runKind:"details"\}\)/s);

  const researchStart=sourceBlock(storeSource,"export async function runProductMonitorResearch","export async function runProductMonitorSnapshotRefresh");
  assert.match(researchStart,/const previousResearch=monitor\.research\|\|\{\}/);
  assert.match(researchStart,/monitor\.research=\{\.\.\.previousResearch,status:"running"/);
  assert.match(researchStart,/const previousSourceFile=text\(previousResearch\.sourceFile\)\|\|await latestProductMonitorSourceFile\(monitor\.id\)/);

  const retry=sourceBlock(storeSource,"export async function runProductMonitorRetryMissingDetails");
  assert.match(retry,/const retryProductIds=unique\(\[\.\.\.plan\.productIds,\.\.\.rediscoveryProductIds\]\)\.filter\(id=>eligible\.productIds\.includes\(id\)&&selectedProducts\.includes\(id\)\)/);
  assert.match(retry,/const retryShopIds=plan\.shopIds\.filter\(id=>eligible\.shopIds\.includes\(id\)&&selectedShops\.includes\(id\)\)/);
  assert.match(retry,/runProductMonitorResearch\(id,\{[^}]*productIds:retryProductIds,shopIds:retryShopIds[^}]*mergeExisting:true[^}]*runKind:"retry"\}\)/s);
});

test("终止缺口同步到 lastCollection，并在排队前拒绝无效重复补抓",()=>{
  const importBlock=sourceBlock(storeSource,"export async function importProductMonitorResearchSource","export async function queueProductMonitorCollection");
  assert.match(importBlock,/monitor\.lastCollection=\{[^;]*retryPlan:quality\.retryPlan[^;]*\}/s);
  assert.match(importBlock,/monitor\.analysisReports=\{[^;]*generatedAt:monitor\.research\.completedAt[^;]*batchId[^;]*\}/s);

  const queueBlock=sourceBlock(storeSource,"export async function queueProductMonitorCollection","export async function enqueueDueProductMonitorCollections");
  assert.match(queueBlock,/if\(normalizedKind==="retry"\)\{[\s\S]*productMonitorRetryPlan\(monitor\)[\s\S]*!plan\.productIds\.length&&!plan\.shopIds\.length/);
  assert.match(queueBlock,/当前缺口均为官网暂无可导出数据，不会重复点击导出/);
  assert.doesNotMatch(queueBlock,/触及 2,000 行上限|额度恢复后分批导出/);

  const researchBlock=sourceBlock(storeSource,"export async function runProductMonitorResearch","export async function runProductMonitorSnapshotRefresh");
  assert.match(researchBlock,/monitor\.lastCollection=\{[^;]*retryPlan:quality\.retryPlan[^;]*\}/s);
  assert.match(researchBlock,/monitor\.analysisReports=\{[^;]*generatedAt:monitor\.research\.completedAt[^;]*batchId:resolvedBatchId[^;]*\}/s);
});

test("保存已选对象时由后端原子排队 FastMoss 首批基线",()=>{
  const targetsRoute=sourceBlock(
    serverSource,
    'productMonitorMatch?.[2] === "targets"',
    'productMonitorMatch?.[2] === "insight"',
  );
  assert.match(targetsRoute,/updateMonitoredTargets/);
  assert.match(targetsRoute,/waiting_for_monitoring_baseline/);
  assert.match(targetsRoute,/queueProductMonitorCollection\(monitorId,\{runKind:"scheduled",reason:"initial_selected_object_baseline"\}\)/);
  assert.match(targetsRoute,/kickQueuedProductMonitorScript/);
});

test("外部任务完成回调在导入后同步状态并唤醒网页 GPT",()=>{
  const completeRoute=sourceBlock(
    serverSource,
    'productMonitorJobMatch?.[2]==="complete"',
    'productMonitorJobMatch?.[2]==="fail"',
  );
  const completedAt=completeRoute.indexOf("const completed=await updateProductMonitorJob");
  const syncedAt=completeRoute.indexOf("await syncProductMonitorCollectionTask(job.monitorId,completed)",completedAt);
  const webGptAt=completeRoute.indexOf("void startWebGptBusinessAnalysisWorker()",syncedAt);
  assert.ok(completedAt>=0&&syncedAt>completedAt&&webGptAt>syncedAt,"导入完成后必须先同步状态，再唤醒网页 GPT 分析");
});
