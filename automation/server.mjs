import http from "node:http";
import {readAnalysisProgress} from './analysis-progress.mjs';
import {trustedLocalAutomation,isSusie} from "../../ai-product-content-center-real 2/growth-access.mjs";
import { DurableAnalysisTargets, requiresHumanAction, requiresAnalysisReview } from "./durable-analysis-targets.mjs";
import { commitProductMonitorAnalysis, productMonitorRevision, resolvePriorityShopSources, recoverStoredPriorityDetails } from "./product-monitor-store.mjs";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { URL } from "node:url";
import { ensureDataDirs, createTask, listTasks, readTask, recoverInterruptedVideoTask, saveTask, updateTask, addEvent, taskPath, writeJsonAtomic } from "./store.mjs";
import { buildGrowthPackage, mergeCandidates, normalizeRows } from "./normalizer.mjs";
import { bridgeStatus, enqueueBrowserJob, readBrowserJob, submitBrowserResult } from "./codex-browser-bridge.mjs";
import { claimProductMonitorJob, listProductMonitorJobs, productMonitorJobReplayDisposition, productMonitorQueueStatus, readProductMonitorJob, reusableProductMonitorOfficialExport, updateProductMonitorJob } from "./codex-product-monitor-queue.mjs";
import { createGeminiJob, listGeminiJobs, readGeminiJob, updateGeminiJob } from "./gemini-job-store.mjs";
import { launchGeminiScript } from "./gemini-script-launcher.mjs";
import { launchZhengheScript } from "./zhenghe-script-launcher.mjs";
import { chatGptWebAnalysisJobsDir, chatGptWebBusinessAnalysisConfigured, dataDir, exportDir, geminiApiConfigured, geminiModel, growthWorkbenchApi, port, providers, publicProviders } from "./config.mjs";
import {
  addTestTask, getVideoIntelligence, ingestRankingSnapshot, ingestVideoIntelligence,
  initializeIntelligenceStore, intelligenceStatus, listAlerts, listCatalogProducts, listCollectionRuns,
  listDiffusionSignals, listOpportunities, listRankingDetails, listTestTasks, listVideoClusters, listVideoIntelligence,
  listProductAiAnalyses, productTimeline, readCollectionRun, readProductAiAnalysis, readReport,
  updateCollectionRun, updateTestTask, upsertCatalogProduct,
} from "./intelligence-store.mjs";
import { generateDailyIntelligenceReport } from "./intelligence-report.mjs";
import { generateProductAiAnalysis } from "./product-ai-analysis.mjs";
import { expandProductKeywords } from "./keyword-expansion.mjs";
import { matchWorkbenchProductsByImage } from "./image-product-match.mjs";
import { readOpportunityResearch, runOpportunityResearch } from "./opportunity-research.mjs";
import { exportOpportunityDetails } from "./opportunity-detail-export.mjs";
import { launchRankingCollection, rankingDates, schedulerConfig, updateSchedulerConfig } from "./ranking-scheduler.mjs";
import { createProductMonitorWithResult, deleteProductMonitor, enqueueDueProductMonitorCollections, generateProductMonitorInsight, importFastMossMonitoringSnapshot, importProductMonitorOfficialExport, importProductMonitorResearchSource, initializeProductMonitors, listProductMonitors, queueProductMonitorCollection, readProductMonitor, runProductMonitor, runProductMonitorDetailRefresh, runProductMonitorRetryMissingDetails, syncProductMonitorCollectionTask, updateMonitoredShops, updateMonitoredTargets, updateProductMonitor } from "./product-monitor-store.mjs";
import { buildCodexMonitoringAnalysisRequest, CODEX_MONITORING_STAGE_MODULES, validateCodexMonitoringAnalysis } from "./codex-monitoring-analysis.mjs";
import { persistCodexMonitoringAnalysis } from "./codex-monitoring-analysis-persistence.mjs";
import { buildCodexProductAnalysisRequest, CODEX_PRODUCT_ANALYSIS_SCHEMA, PRODUCT_ANALYSIS_AI_AUTHOR, validateCodexProductAnalysis } from "./codex-product-analysis.mjs";
import { currentCodexProductAnalysisEvidenceDraft, persistCodexProductAnalysis } from "./codex-product-analysis-persistence.mjs";
import { sanitizeGeminiProductOverviewAnalysis } from "./gemini-business-analysis.mjs";
import { chatGptWebBusinessAnalysisRetryDelay, generateChatGptWebBusinessAnalysis, sanitizeChatGptWebBusinessAnalysisError } from "./chatgpt-web-business-analysis.mjs";
import { PRODUCT_ANALYSIS_STANDARD } from "./product-analysis-standard.mjs";
import { openZhengheDetail } from "./zhenghe-browser-open.mjs";
import { runProvider } from "./browser-runner.mjs";

const bodyLimit = 30 * 1024 * 1024;
let productMonitorScriptWorker = Promise.resolve();
let webGptBusinessAnalysisWorker = Promise.resolve();
let webGptBusinessAnalysisRunning = false;
const settlingProductMonitorJobIds=new Set();
// Only analyses explicitly requested by a completed collection/import or by the
// manual run endpoint may enter the browser worker.  The old implementation
// scanned every historical archive on each recovery tick, so a legacy or
// validation-incomplete analysis was repeatedly re-enqueued forever.
const webGptBusinessAnalysisTargets=new DurableAnalysisTargets(path.join(dataDir,"web-gpt-analysis-targets.json"));
const shopIdentityTargets=new DurableAnalysisTargets(path.join(dataDir,"shop-identity-targets.json"));
async function drainShopIdentityTargets(){
  for(const id of [...shopIdentityTargets]){
    if(shopIdentityTargets.blocked[id]||(shopIdentityTargets.retries[id]||0)>Date.now())continue;
    try{
      const result=await resolvePriorityShopSources(id);
      if(result.failures.length){shopIdentityTargets.block(id,result.failures.join("；"));continue;}
      shopIdentityTargets.delete(id);shopIdentityTargets.retry(id,0);
    }catch(error){
      if(requiresHumanAction(error))shopIdentityTargets.block(id,String(error.message));
      else shopIdentityTargets.retry(id,Date.now()+60000);
    }
  }
}
const webGptBusinessAnalysisBackoff=new Map(Object.entries(webGptBusinessAnalysisTargets.retries));
const webGptBusinessAnalysisStatus={status:"idle",startedAt:"",completedAt:"",pending:0,deferred:0,nextRetryAt:"",processed:0,failed:0,lastError:"",lastFailedMonitorId:"",lastFailedModule:""};

const text=value=>String(value??"").trim();

function verifiedZhengheDiscoveryReady(monitor={}){
  const source=monitor.sourceMeta?.verifiedOfficialProductExport||{};
  return text(source.status)==="verified"&&text(source.provider).toLowerCase()==="zhenghe"&&/^[a-f\d]{64}$/i.test(text(source.fileHash));
}

const ACTIVE_ANALYSIS_MODULES=new Set(["snapshot_screening","competitor_monitoring","competitor_shop_monitoring","priority_detail_synthesis"]);
const webGptBusinessAnalysisTargetKey=(monitorId,module="snapshot_screening")=>`${text(monitorId)}:${text(module)||"snapshot_screening"}`;

function requestWebGptBusinessAnalysis(monitorId,module="snapshot_screening"){
  if(!ACTIVE_ANALYSIS_MODULES.has(module))throw Object.assign(new Error("旧分析入口已停用，请从对应模块启动分析"),{status:410});
  const key=webGptBusinessAnalysisTargetKey(monitorId,module);
  if(text(monitorId))webGptBusinessAnalysisTargets.add(key);
  return key;
}

function businessAnalysisModuleAfterCollection(job={},monitor={}){
  const collection=monitor.lastCollection||{};
  if(["details","retry"].includes(text(job.runKind))){
    return ["completed","partial"].includes(job.status)&&["completed","partial"].includes(collection.status)?CODEX_MONITORING_STAGE_MODULES.priority_detail_synthesis:null;
  }
  if(job.status!=="completed"||collection.status!=="completed"||collection.error||collection.missingProductIds?.length||collection.missingShopIds?.length)return null;
  if(text(job.runKind)==="scheduled"&&text(job.provider)==="fastmoss"&&collection.mode==="fastmoss-selected-object-snapshot"&&Number(collection.productSnapshotsAdded)>0&&monitor.monitoredProductIds?.length){
    const hasScreening=monitor.codexModuleAnalyses?.snapshot_screening?.status==="completed";
    return !hasScreening||text(job.reason)==="initial_selected_object_baseline"?CODEX_MONITORING_STAGE_MODULES.snapshot_screening:"competitor_monitoring";
  }
  // Discovery prepares candidates; it is not the analysis boundary.
  return null;
}

function currentAnalysisCompleted(monitor,module,request=buildCodexMonitoringAnalysisRequest(monitor,module)){
  const analysis=monitor.codexModuleAnalyses?.[module];
  return Boolean(analysis&&analysis.inputFingerprint===request.inputFingerprint&&validateCodexMonitoringAnalysis(monitor,module,analysis).status==='completed');
}
function codexAnalysisRequestIndex(){
  // Polling must not re-hash every workbook and analysis input. All completed
  // store writes advance this revision, including collections and backfills.
  const revision=productMonitorRevision();
  if(codexAnalysisRequestIndex.cache?.revision===revision)return codexAnalysisRequestIndex.cache.requests;
  const requests=[];
  for(const monitor of listProductMonitors()){
    if(monitor.product&&(monitor.product.name||monitor.product.productUrl||monitor.product.imageUrl)){
      const module='priority_detail_synthesis',request=buildCodexMonitoringAnalysisRequest(monitor,module),id=text(monitor.id),encodedId=encodeURIComponent(id);
      if(!currentAnalysisCompleted(monitor,module,request))requests.push({kind:'monitoring',module,monitorId:id,phase:request.input.analysisPhase,inputFingerprint:request.inputFingerprint,priority:2,requestUrl:`/api/product-monitors/${encodedId}/codex-analysis/${module}`,submitUrl:`/api/product-monitors/${encodedId}/codex-analysis/${module}`});
    }
    if(!verifiedZhengheDiscoveryReady(monitor))continue;
    const monitorId=text(monitor.id),encoded=encodeURIComponent(monitorId);
    const stageOne=monitor.fastmossTwoStage?.stageOne||{},stageTwo=monitor.fastmossTwoStage?.stageTwo||{};
    const snapshotEligible=text(monitor.monitoringProvider)==="fastmoss"&&Boolean(stageOne.hasHistory||stageOne.products?.some(item=>Number(item.officialBatchCount)>0)||stageOne.shops?.some(item=>Number(item.officialBatchCount)>0));
    if(snapshotEligible){
      if(monitor.monitoredShopIds?.length){
        const shopRequest=buildCodexMonitoringAnalysisRequest(monitor,"competitor_shop_monitoring");
        if(!currentAnalysisCompleted(monitor,"competitor_shop_monitoring",shopRequest))requests.push({kind:"monitoring",module:"competitor_shop_monitoring",monitorId,phase:shopRequest.input.analysisPhase,inputFingerprint:shopRequest.inputFingerprint,priority:2,requestUrl:`/api/product-monitors/${encoded}/codex-analysis/competitor_shop_monitoring`,submitUrl:`/api/product-monitors/${encoded}/codex-analysis/competitor_shop_monitoring`});
      }
      const comparison=buildCodexMonitoringAnalysisRequest(monitor,"competitor_monitoring");
      if(!currentAnalysisCompleted(monitor,"competitor_monitoring",comparison))requests.push({kind:"monitoring",module:"competitor_monitoring",monitorId,phase:comparison.input.analysisPhase,inputFingerprint:comparison.inputFingerprint,priority:1,requestUrl:`/api/product-monitors/${encoded}/codex-analysis/competitor_monitoring`,submitUrl:`/api/product-monitors/${encoded}/codex-analysis/competitor_monitoring`});
      const request=buildCodexMonitoringAnalysisRequest(monitor,CODEX_MONITORING_STAGE_MODULES.snapshot_screening),validation=validateCodexMonitoringAnalysis(monitor,CODEX_MONITORING_STAGE_MODULES.snapshot_screening,monitor.codexModuleAnalyses?.snapshot_screening);
      if(!currentAnalysisCompleted(monitor,CODEX_MONITORING_STAGE_MODULES.snapshot_screening,request))requests.push({kind:"monitoring",module:CODEX_MONITORING_STAGE_MODULES.snapshot_screening,monitorId,phase:request.input.analysisPhase,inputFingerprint:request.inputFingerprint,priority:1,requestUrl:`/api/product-monitors/${encoded}/codex-analysis/snapshot_screening`,submitUrl:`/api/product-monitors/${encoded}/codex-analysis/snapshot_screening`});
      continue;
    }
    // No legacy overview fallback when current module prerequisites are absent.
  }
  requests.sort((a,b)=>a.priority-b.priority||a.monitorId.localeCompare(b.monitorId)||a.module.localeCompare(b.module));
  codexAnalysisRequestIndex.cache={revision,requests};
  return requests;
}

function requestedCodexAnalysisRequestIndex(){
  return codexAnalysisRequestIndex().filter(item=>webGptBusinessAnalysisTargets.has(webGptBusinessAnalysisTargetKey(item.monitorId,item.module)));
}

function currentBusinessAnalysisRequest(indexed={}){
  const monitor=readProductMonitor(indexed.monitorId);
  if(!monitor)throw Object.assign(new Error(`商品档案不存在：${indexed.monitorId}`),{status:404});
  return indexed.kind==="product_overview"
    ? buildCodexProductAnalysisRequest(monitor,currentCodexProductAnalysisEvidenceDraft(monitor))
    : buildCodexMonitoringAnalysisRequest(monitor,indexed.module);
}

async function persistWebGptBusinessAnalysis(indexed,analysis){
  return commitProductMonitorAnalysis(indexed.monitorId,async()=>{
  if(indexed.kind==="product_overview")await persistCodexProductAnalysis({monitorId:indexed.monitorId,analysis,dataDirectory:dataDir,apply:true});
  else if(indexed.module===CODEX_MONITORING_STAGE_MODULES.snapshot_screening){
    // Native web reports are displayed directly; legacy derived modules must
    // not impose JSON evidence requirements on a completed narrative report.
    if(text(analysis.raw_report)){
      await persistCodexMonitoringAnalysis({monitorId:indexed.monitorId,module:indexed.module,analysis,dataDirectory:dataDir,apply:true});
      return;
    }
    throw Object.assign(new Error("初筛只接受本模块 Markdown 报告；旧联合 JSON 不再派生回填其他模块"),{code:"invalid_codex_monitoring_analysis"});
  }else await persistCodexMonitoringAnalysis({monitorId:indexed.monitorId,module:indexed.module,analysis,dataDirectory:dataDir,apply:true});
  });
}

async function drainWebGptBusinessAnalyses({limit=1,force=false}={}){
  if(!chatGptWebBusinessAnalysisConfigured){
    webGptBusinessAnalysisStatus.status="not_configured";
    webGptBusinessAnalysisStatus.lastError="网页 GPT 经营分析未启用";
    return {...webGptBusinessAnalysisStatus};
  }
  const now=Date.now(),allRequests=requestedCodexAnalysisRequestIndex();
  const deferredUntil=allRequests.map(item=>webGptBusinessAnalysisBackoff.get(`${item.monitorId}:${item.module}:${item.inputFingerprint}`)||0).filter(until=>until>now);
  const available=allRequests.filter(item=>!webGptBusinessAnalysisTargets.blocked[webGptBusinessAnalysisTargetKey(item.monitorId,item.module)]&&(force||(webGptBusinessAnalysisBackoff.get(`${item.monitorId}:${item.module}:${item.inputFingerprint}`)||0)<=now)).slice(0,Math.max(1,Math.min(2,Number(limit)||1)));
  // 退避轮询没有真正发起请求时保留上一条失败原因，避免前台把限额、
  // 权限或接口故障误显示为普通“等待分析”。成功回填后再清除。
  Object.assign(webGptBusinessAnalysisStatus,{status:available.length?"running":"idle",startedAt:new Date().toISOString(),pending:available.length,deferred:force?0:deferredUntil.length,nextRetryAt:force||!deferredUntil.length?"":new Date(Math.min(...deferredUntil)).toISOString(),processed:0,failed:0});
  const generated=await Promise.allSettled(available.map(async indexed=>{
    const request=currentBusinessAnalysisRequest(indexed);
    if(request.inputFingerprint!==indexed.inputFingerprint)throw Object.assign(new Error("分析输入已更新，本轮跳过旧请求"),{status:409});
    const analysis=await generateChatGptWebBusinessAnalysis(request,{kind:indexed.kind});
    return {indexed,analysis};
  }));
  for(let index=0;index<generated.length;index+=1){
    const indexed=available[index],key=`${indexed.monitorId}:${indexed.module}:${indexed.inputFingerprint}`,result=generated[index];
    try{
      if(result.status==="rejected")throw result.reason;
      const request=currentBusinessAnalysisRequest(result.value.indexed);
      if(request.inputFingerprint!==result.value.indexed.inputFingerprint)throw Object.assign(new Error("分析输入已更新，本轮跳过旧结果"),{status:409});
      await persistWebGptBusinessAnalysis(result.value.indexed,result.value.analysis);
      webGptBusinessAnalysisTargets.clearFailures(webGptBusinessAnalysisTargetKey(indexed.monitorId,indexed.module));
      webGptBusinessAnalysisBackoff.delete(key);
      webGptBusinessAnalysisTargets.retry(key,0);
      webGptBusinessAnalysisTargets.delete(webGptBusinessAnalysisTargetKey(indexed.monitorId,indexed.module));
      webGptBusinessAnalysisStatus.processed+=1;
    }catch(error){
      const message=sanitizeChatGptWebBusinessAnalysisError(error);
      if(error?.code!=='chatgpt_web_workers_busy'&&webGptBusinessAnalysisTargets.recordFailure(webGptBusinessAnalysisTargetKey(indexed.monitorId,indexed.module))>=3)webGptBusinessAnalysisTargets.block(webGptBusinessAnalysisTargetKey(indexed.monitorId,indexed.module),'连续三次失败，已暂停自动重试。'+message);
      if(requiresHumanAction(error)||requiresAnalysisReview(error))webGptBusinessAnalysisTargets.block(webGptBusinessAnalysisTargetKey(indexed.monitorId,indexed.module),message);
      webGptBusinessAnalysisBackoff.set(key,Date.now()+chatGptWebBusinessAnalysisRetryDelay(error));
      webGptBusinessAnalysisTargets.retry(key,webGptBusinessAnalysisBackoff.get(key));
      webGptBusinessAnalysisStatus.failed+=1;
      webGptBusinessAnalysisStatus.lastError=message;
      webGptBusinessAnalysisStatus.lastFailedMonitorId=indexed.monitorId;
      webGptBusinessAnalysisStatus.lastFailedModule=indexed.module;
      console.error(`[chatgpt-web-business-analysis] ${indexed.monitorId}/${indexed.module}: ${message}`);
    }
  }
  // A request that became valid through another concurrent write is complete
  // too; remove its explicit target instead of resurrecting it on the next tick.
  for(const key of [...webGptBusinessAnalysisTargets]){
    const separator=key.lastIndexOf(":"),monitorId=key.slice(0,separator),module=key.slice(separator+1);
    if(!codexAnalysisRequestIndex().some(item=>item.monitorId===monitorId&&item.module===module))webGptBusinessAnalysisTargets.delete(key);
  }
  const remaining=requestedCodexAnalysisRequestIndex(),retryTimes=remaining.map(item=>webGptBusinessAnalysisBackoff.get(`${item.monitorId}:${item.module}:${item.inputFingerprint}`)||0).filter(until=>until>Date.now());
  const failedStillPending=remaining.some(item=>item.monitorId===webGptBusinessAnalysisStatus.lastFailedMonitorId&&item.module===webGptBusinessAnalysisStatus.lastFailedModule);
  if(!failedStillPending)Object.assign(webGptBusinessAnalysisStatus,{lastError:"",lastFailedMonitorId:"",lastFailedModule:""});
  Object.assign(webGptBusinessAnalysisStatus,{status:webGptBusinessAnalysisStatus.failed?"partial":"idle",completedAt:new Date().toISOString(),pending:remaining.length,deferred:retryTimes.length,nextRetryAt:retryTimes.length?new Date(Math.min(...retryTimes)).toISOString():""});
  return {...webGptBusinessAnalysisStatus};
}

function startWebGptBusinessAnalysisWorker(options={}){
  if(webGptBusinessAnalysisRunning)return webGptBusinessAnalysisWorker;
  webGptBusinessAnalysisRunning=true;
  webGptBusinessAnalysisWorker=drainWebGptBusinessAnalyses(options).finally(()=>{webGptBusinessAnalysisRunning=false;});
  return webGptBusinessAnalysisWorker;
}

function productMonitorJobTerminalUpdate(monitor,{completedMessage="官方文件已校验并追加导入",partialMessage="官方文件已导入，部分对象或字段未返回"}={}) {
  const collection=monitor?.lastCollection||{};
  const status=String(collection.status||"").trim();
  if(status==="failed"){
    const error=String(collection.error||monitor?.error||"官方导出或导入失败").trim();
    return {
      status:"failed",
      phase:String(collection.phase||monitor?.collectionTask?.phase||collection.detailStage||monitor?.stage||"collection_failed").trim(),
      percent:0,
      error,
      message:String(collection.stage||error).trim(),
    };
  }
  if(status==="partial")return {status:"partial",phase:"completed",percent:100,error:String(collection.error||"").trim(),message:partialMessage};
  return {status:"completed",phase:"completed",percent:100,error:"",message:completedMessage};
}

async function executeNextProductMonitorScriptJob() {
  const job=await claimProductMonitorJob({worker:"local-official-export-script",leaseMinutes:120});
  if(!job)return {job:null};
  // 队列文件可能比对应档案活得更久（例如档案被删除、旧测试污染或迁移不完整）。
  // 在任何浏览器/官网操作前先把这种孤儿任务终止，避免它打开错误数据源并拖垮整个服务。
  if(!readProductMonitor(job.monitorId)){
    const message=`队列任务引用的商品监控不存在：${job.monitorId||"未提供 monitorId"}`;
    const failed=await updateProductMonitorJob(job.id,{
      status:"failed",
      phase:"orphaned_monitor",
      percent:0,
      error:message,
      message:`已隔离孤儿采集任务，未启动浏览器：${message}`,
      result:{monitorId:job.monitorId||"",skipped:true,reason:"monitor_not_found"},
    });
    console.error(`[product-monitor-worker] ${failed.id} ${message}`);
    return {job:failed,error:message,skipped:true};
  }
  let progressRelayBusy=false,progressRelay=null;
  try{
    // 复用检查只是防止重复点击官网导出；历史任务目录偶发损坏时应回退到正常导出，
    // 不能让已经 claim 的任务永久停在 claimed 状态。
    const isFastMossSnapshot=job.runKind==="scheduled"&&job.provider==="fastmoss";
    const reusableExport=isFastMossSnapshot?null:await reusableProductMonitorOfficialExport(job).catch(()=>null);
    await updateProductMonitorJob(job.id,reusableExport
      ? {status:"validating",phase:"reusing_downloaded_official_export",percent:45,message:"复用上次已下载的官网官方文件，未再次点击导出"}
      : isFastMossSnapshot
        ? {status:"exporting",phase:"selected_object_snapshot",percent:10,message:"本机脚本正在采集 FastMoss 已选商品与店铺轻量快照（不识图、不导出）"}
        : {status:"exporting",phase:"official_export_script",percent:10,message:"本机脚本正在执行官网官方导出（Codex 仅负责定时调度）"});
    await syncProductMonitorCollectionTask(job.monitorId,await readProductMonitorJob(job.id));
    progressRelay=setInterval(async()=>{
      if(progressRelayBusy)return;
      progressRelayBusy=true;
      try{
        const currentJob=await readProductMonitorJob(job.id);
        const monitor=readProductMonitor(job.monitorId),research=(isFastMossSnapshot?monitor?.lastCollection:monitor?.research)||{};
        if(currentJob?.status!=="exporting"||(!isFastMossSnapshot&&research.status!=="running"))return;
        const percent=Math.max(10,Math.min(89,Number(research.progress)||10));
        const message=String(research.stage||currentJob.message||"正在执行官网官方导出");
        if(percent!==Number(currentJob.percent)||message!==String(currentJob.message||"")){
          const updated=await updateProductMonitorJob(job.id,{status:"exporting",phase:isFastMossSnapshot?"selected_object_snapshot":"official_export_script",percent,message});
          if(readProductMonitor(job.monitorId))await syncProductMonitorCollectionTask(job.monitorId,updated);
        }
      }catch{}finally{progressRelayBusy=false;}
    },1_000);
    progressRelay.unref?.();
    let result;
    if(reusableExport)result={monitor:await importProductMonitorOfficialExport(job.monitorId,{
      provider:job.provider,
      filePath:reusableExport.sourceFile,
      collectedAt:reusableExport.collectedAt,
      periodKey:job.businessDate,
      runKind:job.runKind,
      jobId:job.id,
      requestedAt:job.createdAt,
      appliedFilters:reusableExport.appliedFilters,
      executorPeriodEvidence:reusableExport.executorPeriodEvidence,
      warnings:[`复用任务 ${reusableExport.previousJobId} 已下载的官方文件；本次未重复导出`],
      selected:job.selected,
    })};
    else if(job.runKind==="details")result=await runProductMonitorDetailRefresh(job.monitorId,{selected:job.selected,provider:job.provider,jobId:job.id,selectionSource:job.selectionSource});
    else if(job.runKind==="retry")result=await runProductMonitorRetryMissingDetails(job.monitorId,{selected:job.selected,provider:job.provider,jobId:job.id});
    else result={monitor:await runProductMonitor(job.monitorId,{discover:true,baseline:true,live:true,jobId:job.id,runKind:job.runKind,provider:job.provider,selected:job.selected,filters:{...(job.filters||{}),provider:job.provider,runKind:job.runKind,periodKey:job.periodKey||job.businessDate}})};
    const monitor=result.monitor||readProductMonitor(job.monitorId);
    const terminal=productMonitorJobTerminalUpdate(monitor,isFastMossSnapshot?{completedMessage:"FastMoss 已选对象轻量快照已追加保存",partialMessage:"FastMoss 轻量快照已保存，部分已选对象或字段未返回"}:{completedMessage:"脚本官方导出已完成并追加保存",partialMessage:"脚本官方导出已完成，部分字段未返回"});
    const completed=await updateProductMonitorJob(job.id,{...terminal,result:{monitorId:job.monitorId,batchId:monitor.lastCollection?.batchId||"",sourceFile:monitor.lastCollection?.sourceFile||monitor.monitoringSourceMeta?.latestExportFile||monitor.research?.sourceFile||monitor.imageSearch?.exportFile||""}});
    await syncProductMonitorCollectionTask(job.monitorId,completed);
    const analysisModule=businessAnalysisModuleAfterCollection(completed,monitor);
    if(analysisModule){
      requestWebGptBusinessAnalysis(job.monitorId,analysisModule);
      if(analysisModule==="competitor_monitoring"&&monitor.monitoredShopIds?.length)requestWebGptBusinessAnalysis(job.monitorId,"competitor_shop_monitoring");
      void startWebGptBusinessAnalysisWorker();
    }
    return {job:completed,monitor};
  }catch(error){
    const message=String(error?.message||error),waitingLogin=/登录|验证码|扫码/.test(message),needsAttention=/额度|套餐|权限|导出次数|提取次数|次数上限/.test(message);
    const failedMonitor=readProductMonitor(job.monitorId);
    const downloadedFile=String(failedMonitor?.lastCollection?.sourceFile||failedMonitor?.monitoringSourceMeta?.latestExportFile||failedMonitor?.imageSearch?.exportFile||"").trim();
    let reusableResult;
    if(["discovery","scheduled"].includes(job.runKind)&&downloadedFile&&/\.xlsx?$/i.test(downloadedFile)){
      try{
        const downloadedStat=await stat(downloadedFile);
        if(downloadedStat.isFile()&&downloadedStat.size>0)reusableResult={
          monitorId:job.monitorId,
          provider:job.provider,
          sourceFile:downloadedFile,
          collectedAt:String(failedMonitor?.monitoringSourceMeta?.updatedAt||failedMonitor?.imageSearch?.generatedAt||new Date().toISOString()),
          appliedFilters:Array.isArray(failedMonitor?.monitoringSourceMeta?.appliedFilters)
            ? failedMonitor.monitoringSourceMeta.appliedFilters
            : (Array.isArray(failedMonitor?.imageSearch?.applied)?failedMonitor.imageSearch.applied:[]),
          executorPeriodEvidence:failedMonitor?.monitoringSourceMeta?.executorPeriodEvidence||failedMonitor?.lastCollection?.executorPeriodEvidence||failedMonitor?.imageSearch?.executorPeriodEvidence||null,
          officialExportDownloaded:true,
          importCompleted:false,
        };
      }catch{}
    }
    const failed=await updateProductMonitorJob(job.id,{status:waitingLogin?"waiting_login":needsAttention?"needs_attention":"failed",phase:waitingLogin?"waiting_login":needsAttention?"needs_attention":"script_failed",percent:0,error:message,message:`官网导出脚本未完成：${message}`,...(reusableResult?{result:reusableResult}:{})});
    if(failedMonitor)await syncProductMonitorCollectionTask(job.monitorId,failed);
    return {job:failed,error:message};
  }finally{
    if(progressRelay)clearInterval(progressRelay);
  }
}

async function drainProductMonitorScriptJobs() {
  const completed=[];
  while (true) {
    let result;
    try{result=await executeNextProductMonitorScriptJob();}
    catch(error){
      // I/O 等系统级错误不能通过紧循环重试，但也不能形成未处理 Promise 让 3108 退出。
      const message=String(error?.message||error);
      console.error(`[product-monitor-worker] 队列暂停：${message}`);
      completed.push({job:null,error:message,workerPaused:true});
      break;
    }
    if(!result.job)break;
    completed.push(result);
  }
  return completed;
}

function startProductMonitorScriptWorker() {
  productMonitorScriptWorker=productMonitorScriptWorker.catch(()=>{}).then(()=>drainProductMonitorScriptJobs());
  return productMonitorScriptWorker;
}

function kickQueuedProductMonitorScript(result) {
  // Reusing a pending idempotent job must still wake the worker. Previously a /research
  // job could remain pending forever because only newly-created jobs triggered execution.
  if(result?.job?.status==="pending")void startProductMonitorScriptWorker();
  return result;
}

function json(response, status, value) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Access-Control-Allow-Origin": response.corsOrigin || "null", "Access-Control-Allow-Credentials":"true", "Vary":"Origin", "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, X-Filename, X-Growth-Workbench", "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS" });
  response.end(JSON.stringify(value));
}

async function downloadable(response,file,contentType){
  const data=await readFile(file);
  response.writeHead(200,{"Content-Type":contentType,"Content-Length":data.length,"Content-Disposition":`attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,"Access-Control-Allow-Origin":response.corsOrigin||"null","Vary":"Origin"});
  response.end(data);
}

function isLoopback(value="") {
  return ["127.0.0.1","::1","::ffff:127.0.0.1","localhost"].includes(String(value).toLowerCase());
}

function trustedOrigin(request) {
  const origin=String(request.headers.origin||"");
  if(!origin)return "";
  try{
    const parsed=new URL(origin),hostName=String(request.headers.host||"").replace(/^\[/,"").replace(/\].*$/,"").split(":")[0].toLowerCase(),originName=parsed.hostname.toLowerCase();
    const localWorkbench=["3000","3001"].includes(parsed.port)&&(originName===hostName||(isLoopback(originName)&&isLoopback(hostName)));
    const deployedWorkbench=parsed.protocol==="https:"&&(originName==="growth.example.com"||originName.endsWith(".growth.example.com"));
    return localWorkbench||deployedWorkbench?parsed.origin:"";
  }catch{return "";}
}

function mutationAllowed(request,origin) {
  if(!request.method||!["POST","PUT","PATCH","DELETE"].includes(request.method))return true;
  const remote=String(request.socket?.remoteAddress||"");
  if(!request.headers.origin)return isLoopback(remote);
  const originPort=origin?new URL(origin).port:"";
  return Boolean(origin)&&(originPort==="3001"||request.headers["x-growth-workbench"]==="1");
}

async function body(request, raw = false) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > bodyLimit) throw Object.assign(new Error("文件超过 30MB"), { status: 413 });
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  return raw ? buffer : buffer.length ? JSON.parse(buffer.toString("utf8")) : {};
}

function safeName(value) {
  return path.basename(decodeURIComponent(String(value || "export.csv"))).replace(/[^\p{L}\p{N}._-]+/gu, "_");
}

async function parseImport(buffer, fileName) {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".json")) {
    const value = JSON.parse(buffer.toString("utf8"));
    return Array.isArray(value) ? value : Array.isArray(value.data) ? value.data : Array.isArray(value.list) ? value.list : Array.isArray(value.rows) ? value.rows : [];
  }
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(lower.endsWith(".csv") ? buffer.toString("utf8") : buffer, { type: lower.endsWith(".csv") ? "string" : "buffer", cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { defval: "" });
}

function csvCell(value) {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function packageCsv(pack) {
  const fields = ["videoId", "title", "videoUrl", "productName", "creator", "market", "views", "likes", "comments", "shares", "orders", "gmv", "publishedAt", "score", "selected", "sourceNames"];
  const rows = Array.isArray(pack.rankingVideos) ? pack.rankingVideos : pack.videos;
  return `\ufeff${fields.join(",")}\n${rows.map((row) => fields.map((field) => csvCell(field === "sourceNames" ? row.sourceNames.join("|") : row[field])).join(",")).join("\n")}\n`;
}

function setCollectionRunStatus(task, status, extra = {}) {
  const runId = String(task.collectionRunId || "");
  if (!runId) return;
  task.collectionRuns = (Array.isArray(task.collectionRuns) ? task.collectionRuns : []).map((run) => run.id === runId
    ? { ...run, status, ...extra }
    : run);
}

function processAlive(pid) {
  try {
    if (!Number.isInteger(Number(pid)) || Number(pid) < 1) return false;
    process.kill(Number(pid), 0);
    return true;
  } catch { return false; }
}

async function exportTask(task, format) {
  const pack = buildGrowthPackage(task);
  await mkdir(exportDir, { recursive: true });
  const extension = format === "csv" ? "csv" : "json";
  const fileName = `${task.id}_growth-workbench.${extension}`;
  const file = path.join(exportDir, fileName);
  await writeFile(file, format === "csv" ? packageCsv(pack) : `${JSON.stringify(pack, null, 2)}\n`, "utf8");
  await writeJsonAtomic(path.join(taskPath(task.id), "result.json"), pack);
  task.status = "completed";
  task.phase = "completed";
  task.exportFile = file;
  addEvent(task, `已生成增长工作台 ${format.toUpperCase()} 数据包：${fileName}`);
  await saveTask(task);
  return { file, fileName, contentType: format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8" };
}

async function syncTaskToGrowthWorkbench(task) {
  const pack = buildGrowthPackage(task);
  const response = await fetch(growthWorkbenchApi, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(pack),
  }).catch((error) => { throw Object.assign(new Error(`增长工作台连接失败：${error.message}`), { status: 502 }); });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || `增长工作台同步失败（${response.status}）`), { status: 502 });
  await Promise.all([
    writeJsonAtomic(path.join(taskPath(task.id), "result.json"), pack),
    task.collectionRunId ? writeJsonAtomic(path.join(taskPath(task.id), "runs", task.collectionRunId, "result.json"), pack) : Promise.resolve(),
  ]);
  task.status = "completed";
  task.phase = "completed";
  task.growthSync = { status: "completed", syncedAt: new Date().toISOString(), endpoint: growthWorkbenchApi, exportId: pack.exportId, videoCount: pack.videos.length, rankingCount: pack.rankingVideos.length };
  task.collectionRuns = (task.collectionRuns || []).map((run) => run.id === task.collectionRunId
    ? { ...run, status: "completed", completedAt: task.growthSync.syncedAt, exportId: pack.exportId, rankingCount: pack.rankingVideos.length, videoCount: pack.videos.length }
    : run);
  addEvent(task, `已同步完整榜单 ${pack.rankingVideos.length} 条、严格候选 ${pack.videos.length} 条到增长工作台`);
  await saveTask(task);
  return result;
}

function attachRankingVideos(task, normalized) {
  const candidates = new Map(task.candidates.map((candidate) => [candidate.videoId || candidate.id, candidate]));
  task.rankingVideos = normalized.map(({ sources, ...video }) => ({
    ...video,
    score: Number(candidates.get(video.videoId || video.id)?.score || video.score || 0),
    selected: candidates.has(video.videoId || video.id),
    provenance: (sources || []).map((source) => ({
      provider:source.provider,
      importedAt:source.importedAt,
      collectedAt:source.collectedAt||source.importedAt,
      batchId:source.batchId||"",
      taskId:source.taskId||task.id,
      sourceType:source.sourceType||"",
      collectionMode:source.collectionMode||"",
      sourceUrl:source.sourceUrl||"",
      isComplete:source.isComplete===true,
    })),
  }));
}

async function ingestSourceRows(task, provider, payload, mode) {
  const normalized = normalizeRows(payload.rows || [], provider, task);
  const provenance={
    batchId:payload.batchId||task.collectionRunId||"",
    taskId:task.id,
    sourceType:payload.sourceType||`${provider}_${mode}`,
    collectionMode:payload.collectionMode||mode,
    collectedAt:payload.collectedAt||new Date().toISOString(),
    sourceUrl:payload.sourceUrl||providers[provider].startUrl,
    isComplete:payload.isComplete===true,
  };
  for(const row of normalized){
    row.sources=(row.sources||[]).map(source=>({...source,...provenance}));
  }
  const productOnly = Boolean(payload.execution?.productOnly && payload.execution?.productSearch);
  const matchedProductName = String(payload.execution?.productSearch?.name || "").trim();
  if (provider === "zhenghe" && matchedProductName && !String(task.product?.name || "").trim()) {
    task.product.name = matchedProductName;
    task.name = matchedProductName;
  }
  if (provider === "zhenghe" && /product\/search\/detail\?id=\d+/i.test(String(payload.sourceUrl || ""))) {
    task.product.productUrl = String(payload.sourceUrl);
  }
  const batchFile=provider==="fastmoss"&&provenance.batchId
    ? path.join(taskPath(task.id), "source-results", "fastmoss-batches", `${provenance.batchId.replace(/[^\w.-]+/g,"_")}.json`)
    : "";
  await Promise.all([
    writeJsonAtomic(path.join(taskPath(task.id), "source-results", `${provider}.json`), normalized),
    task.collectionRunId ? writeJsonAtomic(path.join(taskPath(task.id), "runs", task.collectionRunId, "source-results", `${provider}.json`), normalized) : Promise.resolve(),
    batchFile ? writeJsonAtomic(batchFile, normalized) : Promise.resolve(),
  ]);
  task.candidates = mergeCandidates(task.candidates.filter((candidate) => !candidate.sourceNames?.includes(provider)), normalized, task);
  attachRankingVideos(task, normalized);
  const sourceBatch={
    batchId:provenance.batchId,collectedAt:provenance.collectedAt,sourceType:provenance.sourceType,collectionMode:provenance.collectionMode,
    rowCount:normalized.length,sourceUrl:provenance.sourceUrl,evidence:payload.evidence||[],missingFields:payload.missingFields||[],batchFile,
  };
  const previousBatches=Array.isArray(task.sources[provider]?.batches)?task.sources[provider].batches:[];
  task.sources[provider] = {
    ...task.sources[provider],
    status: "imported",
    phase: "imported",
    importedCount: normalized.length,
    exportedCount: payload.rows?.length || normalized.length,
    importedAt: payload.collectedAt || new Date().toISOString(),
    account: payload.account,
    appliedFilters: payload.appliedFilters || [],
    sourceUrl: payload.sourceUrl || providers[provider].startUrl,
    warnings: payload.warnings || [],
    batchId:provenance.batchId,
    sourceType:provenance.sourceType,
    collectionMode:provenance.collectionMode,
    isComplete:provenance.isComplete,
    evidence:payload.evidence||[],
    missingFields:payload.missingFields||[],
    importMode: mode,
    execution: payload.execution,
    matchMode: payload.execution?.matchMode || "",
    lastError: "",
    batches:provider==="fastmoss"?[...previousBatches.filter(item=>item.batchId!==sourceBatch.batchId),sourceBatch]:task.sources[provider]?.batches,
    message: productOnly ? `${providers[provider].name} 识图商品已回填。` : `${providers[provider].name} 自动脚本已回填 ${normalized.length} 条真实视频。`,
  };
  task.status = productOnly ? "product_matched" : normalized.length ? "ready_for_review" : "completed_no_match";
  task.phase = task.status;
  setCollectionRunStatus(task, normalized.length ? "collected" : "completed_no_match", {
    collectedAt: payload.collectedAt || new Date().toISOString(),
    rankingCount: normalized.length,
    candidateCount: task.candidates.length,
  });
  addEvent(task, productOnly
    ? `${providers[provider].name} 已识别商品“${payload.execution.productSearch.name}”，等待查看商品详情或采集关联视频`
    : normalized.length
    ? `${providers[provider].name} ${mode === "automatic-script" ? "自动脚本" : "浏览器"}已回填 ${normalized.length} 条，入选视频 ${task.candidates.length} 条`
    : `${providers[provider].name} 已完成真实采集，但没有可回填视频`);
  await saveTask(task);
  await maybeAutoSyncGrowth(task);
  return { importedCount: normalized.length, rankingCount: task.rankingVideos.length, candidateCount: task.candidates.length, growthSync: task.growthSync || null };
}

async function maybeAutoSyncGrowth(task) {
  if (!task.autoSyncGrowth || task.growthSync?.status === "completed") return false;
  if (!task.candidates.length && !task.rankingVideos?.length) return false;
  const lastAttempt = Date.parse(task.growthSync?.attemptedAt || 0) || 0;
  if (task.growthSync?.status === "failed" && Date.now() - lastAttempt < 15_000) return false;
  task.growthSync = { ...(task.growthSync || {}), status: "syncing", attemptedAt: new Date().toISOString(), endpoint: growthWorkbenchApi };
  await saveTask(task);
  try {
    await syncTaskToGrowthWorkbench(task);
    return true;
  } catch (error) {
    task.status = "ready_for_growth";
    task.phase = "ready_for_growth";
    task.growthSync = { ...task.growthSync, status: "failed", error: error.message };
    addEvent(task, `自动同步增长工作台失败：${error.message}`, "warn");
    await saveTask(task);
    return false;
  }
}

async function startZhengheScript(taskId, message = "已请求启动郑和自动采集脚本。") {
  const currentTask = await readTask(taskId);
  const activePhases = new Set(["script_starting", "waiting_script_slot", "waiting_login", "script_filtering", "script_collecting"]);
  if (activePhases.has(String(currentTask.phase || "")) && processAlive(currentTask.sources?.zhenghe?.scriptPid)) {
    return {
      task: currentTask,
      launched: {
        pid: currentTask.sources.zhenghe.scriptPid,
        collectionRunId: currentTask.collectionRunId,
        startedAt: currentTask.sources.zhenghe.scriptStartedAt,
        reused: true,
      },
    };
  }
  let knownProductUrl = String(currentTask.product?.productUrl || "");
  if (!/product\/search\/detail\?id=\d+/i.test(knownProductUrl)) {
    const productKey = String(currentTask.product?.name || "").trim().toLowerCase();
    const market = String(currentTask.filters?.market || "").toUpperCase();
    const previous = (await listTasks()).find((candidate) => candidate.id !== taskId
      && String(candidate.product?.name || "").trim().toLowerCase() === productKey
      && String(candidate.filters?.market || "").toUpperCase() === market
      && /product\/search\/detail\?id=\d+/i.test(String(candidate.sources?.zhenghe?.sourceUrl || "")));
    if (previous) knownProductUrl = String(previous.sources.zhenghe.sourceUrl);
  }
  const task = await updateTask(taskId, (value) => {
    const startedAt = new Date().toISOString();
    if (knownProductUrl && value.product.productUrl !== knownProductUrl) {
      value.product.productUrl = knownProductUrl;
      addEvent(value, `已从同商品历史任务锁定郑和商品详情：${knownProductUrl}`);
    }
    const collectionRevision = Math.max(0, Number(value.collectionRevision) || 0) + 1;
    const collectionRunId = `run_${collectionRevision}_${Date.now()}`;
    value.collectionRevision = collectionRevision;
    value.collectionRunId = collectionRunId;
    const previousRuns = (Array.isArray(value.collectionRuns) ? value.collectionRuns : []).map((run) => ["collecting", "script_starting", "waiting_script_slot", "waiting_login", "script_filtering", "script_collecting"].includes(run.status)
      ? { ...run, status: "superseded", completedAt: startedAt, error: "新采集批次启动前未正常结束" }
      : run);
    value.collectionRuns = [...previousRuns, {
      id: collectionRunId,
      revision: collectionRevision,
      startedAt,
      status: "collecting",
      previousExportId: value.growthSync?.exportId || "",
    }];
    value.status = "script_starting";
    value.phase = "script_starting";
    if (value.growthSync?.status === "completed") {
      value.growthSync = {
        status: "pending_resync",
        previousSyncedAt: value.growthSync.syncedAt,
        endpoint: value.growthSync.endpoint,
      };
    }
    value.sources.zhenghe = {
      ...value.sources.zhenghe,
      status: "script_starting",
      phase: "script_starting",
      scriptPercent: 0,
      collectedCount: 0,
      lastError: "",
      message: "正在启动郑和自动采集脚本；完成后会直接回填并同步增长工作台。",
    };
    addEvent(value, message, "info");
  });
  let launched;
  try {
    launched = await launchZhengheScript(task.id, { collectionRunId: task.collectionRunId });
    await updateTask(task.id, (value) => {
      const source = value.sources.zhenghe || {};
      value.sources.zhenghe = { ...source, scriptPid: launched.pid, scriptStartedAt: launched.startedAt };
      if (source.status === "script_starting") {
        value.status = "script_collecting";
        value.phase = "script_starting";
        value.sources.zhenghe.status = "script_collecting";
      }
      addEvent(value, `郑和自动采集脚本已启动（PID ${launched.pid}）。`);
    });
  } catch (error) {
    await updateTask(task.id, (value) => {
      value.status = "failed";
      value.phase = "script_failed";
      value.sources.zhenghe = { ...value.sources.zhenghe, status: "failed", phase: "script_failed", lastError: error.message };
      setCollectionRunStatus(value, "failed", { completedAt: new Date().toISOString(), error: error.message });
      addEvent(value, `郑和自动采集脚本启动失败：${error.message}`, "warn");
    });
    throw error;
  }
  return { task: await readTask(task.id), launched };
}

async function applyBrowserJob(task, provider, job) {
  const resultTimestamp = Date.parse(job.result?.collectedAt || 0) || 0;
  const importedTimestamp = Date.parse(task.sources[provider]?.importedAt || 0) || 0;
  if (job.result && (task.sources[provider]?.status !== "imported" || resultTimestamp > importedTimestamp)) {
    const normalized = normalizeRows(job.result.rows, provider, task);
    await writeJsonAtomic(path.join(taskPath(task.id), "source-results", `${provider}.json`), normalized);
    task.candidates = mergeCandidates(task.candidates.filter((candidate) => !candidate.sourceNames?.includes(provider)), normalized, task);
    attachRankingVideos(task, normalized);
    task.sources[provider] = {
      ...task.sources[provider], status: "imported", phase: "imported", importedCount: normalized.length,
      importedAt: job.result.collectedAt || new Date().toISOString(), account: job.result.account,
      appliedFilters: job.result.appliedFilters, sourceUrl: job.result.sourceUrl, warnings: job.result.warnings || [],
      message: `${providers[provider].name} 已由 Codex 浏览器回填 ${normalized.length} 条，筛选后保留 ${task.candidates.length} 条候选视频。`,
      wakeRequested: false, handoffRequired: false, lastError: "",
    };
    task.status = task.candidates.length ? "ready_for_review" : "completed_no_match";
    task.phase = task.status;
    addEvent(task, task.candidates.length
      ? `${providers[provider].name} 通过 Codex 浏览器回填 ${normalized.length} 条，候选池现有 ${task.candidates.length} 条`
      : `${providers[provider].name} 已完成真实采集，但没有与商品相关且满足阈值的视频`);
    await saveTask(task);
    await maybeAutoSyncGrowth(task);
    return true;
  }
  if (job.blocked || job.error) {
    const message = job.blocked?.reason || job.error?.error || "Codex 浏览器任务需要处理";
    if (task.sources[provider]?.lastError !== message) {
      task.sources[provider] = { ...task.sources[provider], status: "failed", phase: "blocked", lastError: message };
      task.phase = "blocked";
      addEvent(task, message, "warn");
      await saveTask(task);
    }
    return true;
  }
  return false;
}

async function syncTaskBrowserJobs(task) {
  for (const provider of Object.keys(task.sources || {})) {
    const jobId = task.sources[provider]?.browserJobId;
    if (jobId) await applyBrowserJob(task, provider, await readBrowserJob(jobId));
  }
  await maybeAutoSyncGrowth(task);
}

async function handler(request, response) {
  const origin=trustedOrigin(request);
  response.corsOrigin=origin||"null";
  if(request.headers.origin&&!origin)return json(response,403,{error:"请求来源不受信任；请从增长工作台 3000 端口或采集界面 3001 端口访问自动化服务"});
  if(!mutationAllowed(request,origin))return json(response,403,{error:"写操作已拒绝：请从增长工作台发起，或在本机使用自动化接口"});
  if (request.method === "OPTIONS") return json(response, 204, {});
  if(!trustedLocalAutomation(request)){
    const auth=await fetch("http://127.0.0.1:3000/api/auth/me",{headers:{cookie:request.headers.cookie||"",authorization:request.headers.authorization||""},signal:AbortSignal.timeout(5000)}).then(async res=>res.ok?(await res.json()).user:null).catch(()=>null);
    if(!isSusie(auth))return json(response,401,{error:"请使用 Susie 管理员账号登录商品监控"});
  }
  const url = new URL(request.url, `http://${request.headers.host || `127.0.0.1:${port}`}`);
  if (request.method === "GET" && url.pathname === "/api/health") return json(response, 200, {
    ok: true,
    service: "competitor-video-workflow",
    port,
    collectionScheduling: { scheduler:"codex", executor:"local-script", codexHeartbeatEnabled:true, internalSchedulersEnabled:false, execution:"zhenghe-export-fastmoss-snapshot" },
    businessAnalysis: { enabled:true, configured:chatGptWebBusinessAnalysisConfigured, provider:"chatgpt-web", model:"ChatGPT Web", trigger:"event-driven-plus-recovery-poll", pollSeconds:30, ...webGptBusinessAnalysisStatus },
    zhengheScript: { enabled:true, mode:"official-platform-export-only", loginState:"checked-when-export-runs", apiEnabled:false, domCollectionEnabled:false, snapshotsEnabled:false, officialExport:true, storesCredentials:false },
    fastmoss: { enabled: true, mode: "selected-object-lightweight-snapshot", loginState:"checked-when-snapshot-runs", apiEnabled:false, snapshotsEnabled:true, imageSearchEnabled:false, detailExportEnabled:false, selectedObjectsOnly:true, storesCredentials: false, crawlerRequired: false },
    geminiScript: {
      enabled: true,
      configured: geminiApiConfigured,
      mode: "node-script-gemini-api",
      model: geminiModel,
      storesCredentials: false,
      analysisBrowserRequired: false,
      sourceMediaMode: "local-asset-or-headless-capture",
    },
    browserBridge: bridgeStatus(),
    productMonitorQueue: productMonitorQueueStatus(),
  });
  if (request.method === "GET" && url.pathname === "/api/config") return json(response, 200, { providers: publicProviders() });
  if (request.method === "GET" && url.pathname === "/api/product-analysis-standard") return json(response,200,{standard:PRODUCT_ANALYSIS_STANDARD});
  if (request.method === "POST" && url.pathname === "/api/zhenghe/open-detail") return json(response, 200, await openZhengheDetail(await body(request)));
  if (request.method === "GET" && url.pathname === "/api/intelligence/dashboard") {
    const opportunities = listOpportunities({ date: url.searchParams.get("date") || "", limit: Number(url.searchParams.get("limit")) || 100 });
    const top10 = opportunities.opportunities.filter(item => !["observing", "stable_hit", "decline"].includes(item.lifecycleStage)).slice(0, 10);
    return json(response, 200, {
      status: intelligenceStatus(), opportunities,
      top10, alerts: listAlerts({ status: "open", limit: 50 }),
      testTasks: listTestTasks(), report: readReport(url.searchParams.get("date") || ""),
      collectionRuns: listCollectionRuns(20), scheduler: schedulerConfig(), catalog: listCatalogProducts(),
      rankingDetails: listRankingDetails({ date: opportunities.date }),
      productAiAnalyses: listProductAiAnalyses(),
      clusters: listVideoClusters(), videos: listVideoIntelligence(100), diffusionSignals: listDiffusionSignals({ date: opportunities.date, limit: 20 }),
      opportunityResearch: await readOpportunityResearch(),
    });
  }
  if (request.method === "POST" && url.pathname === "/api/intelligence/snapshots/import") {
    const input = await body(request);
    const imported = ingestRankingSnapshot(input.payload || input, { snapshotDate: input.snapshotDate, capturedAt: input.capturedAt, batchId:input.batchId });
    return json(response, 201, { imported, status: intelligenceStatus() });
  }
  if (request.method === "POST" && url.pathname === "/api/intelligence/collections") {
    const input = await body(request);
    const dates = Array.isArray(input.dates) && input.dates.length ? input.dates : rankingDates(input.days || 1);
    return json(response, 202, { run: launchRankingCollection({ dates, runType: input.runType || (Number(input.days) > 1 ? "backfill" : "manual") }) });
  }
  if (request.method === "GET" && url.pathname === "/api/intelligence/collections") return json(response, 200, { runs: listCollectionRuns(Number(url.searchParams.get("limit")) || 20) });
  if (request.method === "POST" && url.pathname === "/api/intelligence/scheduler") return json(response, 200, { scheduler: updateSchedulerConfig(await body(request)) });
  if (request.method === "POST" && url.pathname === "/api/intelligence/reports/generate") {
    const input = await body(request);
    return json(response, 201, { report: await generateDailyIntelligenceReport(input.date || "") });
  }
  if (request.method === "POST" && url.pathname === "/api/intelligence/keyword-expansion") {
    const input = await body(request);
    return json(response, 200, { expansion: await expandProductKeywords(input.keyword, input.market) });
  }
  if (request.method === "POST" && url.pathname === "/api/intelligence/image-product-match") {
    return json(response, 200, await matchWorkbenchProductsByImage(await body(request)));
  }
  if (request.method === "GET" && url.pathname === "/api/intelligence/opportunity-research") return json(response,200,{research:await readOpportunityResearch()});
  if (request.method === "POST" && url.pathname === "/api/intelligence/opportunity-research") return json(response,201,{research:await runOpportunityResearch(await body(request))});
  // 兼容旧客户端路径，但强制走完整工作簿导出；不再执行“页面前 20 行即完成”的旧 DOM 链路。
  if (request.method === "POST" && url.pathname === "/api/intelligence/opportunity-research/enrich") return json(response,200,{deprecatedRoute:true,...await exportOpportunityDetails({...await body(request),resume:false})});
  if (request.method === "POST" && url.pathname === "/api/intelligence/opportunity-research/export-details") return json(response,200,await exportOpportunityDetails(await body(request)));
  if (request.method === "GET" && ["/api/product-monitor-jobs","/api/codex/product-monitor-jobs"].includes(url.pathname)) return json(response,200,{jobs:await listProductMonitorJobs({status:url.searchParams.get("status")||"",monitorId:url.searchParams.get("monitorId")||"",limit:Number(url.searchParams.get("limit"))||100}),queue:productMonitorQueueStatus()});
  if (request.method === "POST" && ["/api/product-monitor-jobs/sync-due","/api/codex/product-monitor-jobs/sync-due"].includes(url.pathname)) {
    const queued=await enqueueDueProductMonitorCollections(new Date());
    if(queued.length)void startProductMonitorScriptWorker();
    return json(response,200,{queued});
  }
  if (request.method === "POST" && ["/api/product-monitor-jobs/run-next","/api/codex/product-monitor-jobs/run-next"].includes(url.pathname)) {
    const result=await (productMonitorScriptWorker=productMonitorScriptWorker.catch(()=>{}).then(()=>executeNextProductMonitorScriptJob()));
    return json(response,200,result);
  }
  if (request.method === "POST" && url.pathname === "/api/codex/product-monitor-jobs/claim") {
    const input=await body(request),job=await claimProductMonitorJob(input);
    if(job)await syncProductMonitorCollectionTask(job.monitorId,job);
    return json(response,200,{job});
  }
  const productMonitorJobMatch=url.pathname.match(/^\/api\/codex\/product-monitor-jobs\/(cpmj_[a-z0-9_-]+)(?:\/(progress|complete|fail))?$/i);
  if(request.method==="GET"&&productMonitorJobMatch&&!productMonitorJobMatch[2])return json(response,200,{job:await readProductMonitorJob(productMonitorJobMatch[1])});
  if(request.method==="POST"&&productMonitorJobMatch?.[2]==="progress"){
    const job=await updateProductMonitorJob(productMonitorJobMatch[1],await body(request));await syncProductMonitorCollectionTask(job.monitorId,job);return json(response,200,{job});
  }
  if(request.method==="POST"&&productMonitorJobMatch?.[2]==="complete"){
    const job=await readProductMonitorJob(productMonitorJobMatch[1]),replay=productMonitorJobReplayDisposition(job,"complete");
    if(replay==="reuse")return json(response,200,{job,monitor:readProductMonitor(job.monitorId),reused:true});
    if(replay==="reject")throw Object.assign(new Error(`商品采集任务已经终止（${job.status}），不能再写入完成结果`),{status:409});
    if(settlingProductMonitorJobIds.has(job.id))return json(response,202,{job:await readProductMonitorJob(job.id),reused:true,inProgress:true});
    settlingProductMonitorJobIds.add(job.id);
    try{
      const input=await body(request);
      await updateProductMonitorJob(job.id,{status:"importing",phase:"importing_official_files",percent:90,message:"正在校验并导入官方导出文件"});
      try{
        const monitor=["details","retry"].includes(job.runKind)
          ? await importProductMonitorResearchSource(job.monitorId,{...input,jobId:job.id,runKind:job.runKind,requestedAt:job.createdAt,provider:job.provider,selected:job.selected})
          : job.runKind==="scheduled"&&job.provider==="fastmoss"
            ? await importFastMossMonitoringSnapshot(job.monitorId,{...input,jobId:job.id,periodKey:job.periodKey||job.businessDate,requestedAt:job.createdAt})
          : await importProductMonitorOfficialExport(job.monitorId,{...input,jobId:job.id,runKind:job.runKind,requestedAt:job.createdAt,provider:job.provider,selected:job.selected});
        const terminal=productMonitorJobTerminalUpdate(monitor);
        const completed=await updateProductMonitorJob(job.id,{...terminal,result:{monitorId:monitor.id,batchId:monitor.lastCollection?.batchId||"",exportedCount:monitor.lastCollection?.exportedCount??null,sourceFile:monitor.lastCollection?.sourceFile||monitor.monitoringSourceMeta?.latestExportFile||monitor.research?.sourceFile||monitor.imageSearch?.exportFile||"",warnings:input.warnings||[]}});
        await syncProductMonitorCollectionTask(job.monitorId,completed);
        const analysisModule=businessAnalysisModuleAfterCollection(completed,monitor);
        if(analysisModule){
          requestWebGptBusinessAnalysis(job.monitorId,analysisModule);
          if(analysisModule==="competitor_monitoring"&&monitor.monitoredShopIds?.length)requestWebGptBusinessAnalysis(job.monitorId,"competitor_shop_monitoring");
          void startWebGptBusinessAnalysisWorker();
        }
        return json(response,200,{job:completed,monitor});
      }catch(error){
        const failedMonitor=readProductMonitor(job.monitorId);
        const downloadedFile=String(failedMonitor?.lastCollection?.sourceFile||failedMonitor?.monitoringSourceMeta?.latestExportFile||failedMonitor?.imageSearch?.exportFile||input.filePath||"").trim();
        let reusableResult;
        if(["discovery","scheduled"].includes(job.runKind)&&downloadedFile&&/\.xlsx?$/i.test(downloadedFile)){
          try{
            const resolvedFile=path.resolve(downloadedFile),downloadedStat=await stat(resolvedFile);
            if(downloadedStat.isFile()&&downloadedStat.size>0)reusableResult={
              monitorId:job.monitorId,
              provider:job.provider,
              sourceFile:resolvedFile,
              collectedAt:String(input.collectedAt||failedMonitor?.monitoringSourceMeta?.updatedAt||failedMonitor?.imageSearch?.generatedAt||new Date().toISOString()),
              appliedFilters:Array.isArray(input.appliedFilters)?input.appliedFilters:(Array.isArray(failedMonitor?.monitoringSourceMeta?.appliedFilters)?failedMonitor.monitoringSourceMeta.appliedFilters:[]),
              executorPeriodEvidence:input.executorPeriodEvidence||failedMonitor?.monitoringSourceMeta?.executorPeriodEvidence||failedMonitor?.lastCollection?.executorPeriodEvidence||null,
              officialExportDownloaded:true,
              importCompleted:false,
            };
          }catch{}
        }
        const failed=await updateProductMonitorJob(job.id,{status:"failed",phase:"import_failed",percent:0,error:error.message,message:`官方文件导入失败：${error.message}`,...(reusableResult?{result:reusableResult}:{})});await syncProductMonitorCollectionTask(job.monitorId,failed);throw error;
      }
    }finally{settlingProductMonitorJobIds.delete(job.id);}
  }
  if(request.method==="POST"&&productMonitorJobMatch?.[2]==="fail"){
    const current=await readProductMonitorJob(productMonitorJobMatch[1]);
    if(productMonitorJobReplayDisposition(current,"fail")==="reuse")return json(response,200,{job:current,reused:true});
    if(settlingProductMonitorJobIds.has(current.id))return json(response,202,{job:await readProductMonitorJob(current.id),reused:true,inProgress:true});
    settlingProductMonitorJobIds.add(current.id);
    try{
      const input=await body(request),status=input.status==="waiting_login"||input.status==="needs_attention"?input.status:"failed";
      const job=await updateProductMonitorJob(current.id,{...input,status,phase:input.phase||status,percent:0,error:input.error||input.message||"官方导出未完成"});await syncProductMonitorCollectionTask(job.monitorId,job);return json(response,200,{job});
    }finally{settlingProductMonitorJobIds.delete(current.id);}
  }
  if (request.method === "GET" && url.pathname === "/api/product-monitors") return json(response, 200, { monitors:listProductMonitors() });
  if (request.method === "POST" && url.pathname === "/api/product-monitors") {
    const input=await body(request),headerKey=String(request.headers["idempotency-key"]||"").trim();
    if(headerKey&&input.idempotencyKey&&String(input.idempotencyKey).trim()!==headerKey)throw Object.assign(new Error("请求体与请求头的 idempotencyKey 必须一致"),{status:400});
    const created=await createProductMonitorWithResult({...input,idempotencyKey:input.idempotencyKey||headerKey});
    if(!created.reused)void startProductMonitorScriptWorker();
    return json(response,created.reused?200:201,created);
  }
  if(request.method==="GET"&&url.pathname==="/api/codex-analysis-requests"){
    const requests=requestedCodexAnalysisRequestIndex();
    return json(response,200,{schemaVersion:"codex-analysis-request-index.v1",generatedAt:new Date().toISOString(),count:requests.length,eligibleCount:codexAnalysisRequestIndex().length,requests});
  }
  if(request.method==="GET"&&url.pathname==="/api/product-monitor-revision")return json(response,200,{revision:productMonitorRevision()});
  if(request.method==="GET"&&url.pathname==="/api/analysis-progress")return json(response,200,{tasks:await readAnalysisProgress(chatGptWebAnalysisJobsDir,[...webGptBusinessAnalysisTargets],{blocked:webGptBusinessAnalysisTargets.blocked,fingerprints:Object.fromEntries(requestedCodexAnalysisRequestIndex().map(item=>[webGptBusinessAnalysisTargetKey(item.monitorId,item.module),item.inputFingerprint]))})});
  if(request.method==="GET"&&url.pathname==="/api/chatgpt-web-business-analysis")return json(response,200,{...webGptBusinessAnalysisStatus,...(Object.keys(webGptBusinessAnalysisTargets.blocked).length&&webGptBusinessAnalysisStatus.status!=="running"?{status:"needs_attention"}:{}),blockedRequests:webGptBusinessAnalysisTargets.blocked,shopIdentity:{pending:shopIdentityTargets.size,blocked:shopIdentityTargets.blocked},pendingRequests:requestedCodexAnalysisRequestIndex().length,eligibleRequests:codexAnalysisRequestIndex().length,provider:"chatgpt-web",model:"ChatGPT Web",configured:chatGptWebBusinessAnalysisConfigured});
  if(request.method==="POST"&&url.pathname==="/api/chatgpt-web-business-analysis/run"){
    const input=await body(request).catch(()=>({}));
    // 明确的人工重算可跳过内存退避；自动事件与恢复轮询仍遵守退避。
    const monitorId=text(input.monitorId);
    if(!monitorId)throw Object.assign(new Error("请指定商品及分析模块，不支持批量隐式启动"),{status:400});
    const requestedModule=text(input.module)||"snapshot_screening";
    if(!ACTIVE_ANALYSIS_MODULES.has(requestedModule))throw Object.assign(new Error("旧分析入口已停用，请刷新工作台并从对应模块启动"),{status:410});
    const targetMonitor=readProductMonitor(monitorId);
    if(!targetMonitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
    const targetKey=webGptBusinessAnalysisTargetKey(monitorId,requestedModule);
    if(currentAnalysisCompleted(targetMonitor,requestedModule))return json(response,200,{accepted:false,alreadyCompleted:true,message:'当前数据版本已有分析结果'});
    if(webGptBusinessAnalysisTargets.has(targetKey)&&!webGptBusinessAnalysisTargets.blocked[targetKey])return json(response,202,{accepted:true,alreadyQueued:true,running:webGptBusinessAnalysisRunning,message:'分析任务已在队列中，未重复启动'});
    if(requestedModule==='priority_detail_synthesis')await recoverStoredPriorityDetails(monitorId);
    webGptBusinessAnalysisTargets.resume(targetKey);
    if(!codexAnalysisRequestIndex().some(item=>item.monitorId===monitorId&&item.module===requestedModule)){
      const validation=validateCodexMonitoringAnalysis(targetMonitor,requestedModule,targetMonitor.codexModuleAnalyses?.[requestedModule]);
      if(currentAnalysisCompleted(targetMonitor,requestedModule))return json(response,200,{accepted:false,alreadyCompleted:true,message:"当前数据版本已有分析结果"});
      throw Object.assign(new Error(requestedModule==="priority_detail_synthesis"?"请先采集并校验重点店铺详情":"请先确认监控对象并采集有效 FastMoss 快照"),{status:409});
    }
    requestWebGptBusinessAnalysis(monitorId,requestedModule);
    void startWebGptBusinessAnalysisWorker({force:input.force!==false,limit:input.limit});
    return json(response,202,{accepted:true,provider:"chatgpt-web",running:true,pendingRequests:requestedCodexAnalysisRequestIndex().length});
  }
  const codexProductAnalysisMatch=url.pathname.match(/^\/api\/product-monitors\/([^/]+)\/codex-product-analysis$/);
  if(request.method==="GET"&&codexProductAnalysisMatch){
    const monitor=readProductMonitor(decodeURIComponent(codexProductAnalysisMatch[1]));
    if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
    return json(response,410,{error:"旧商品总览提示词入口已停用，请使用 codex-analysis/snapshot_screening"});
  }
  if(request.method==="POST"&&codexProductAnalysisMatch){
    const monitorId=decodeURIComponent(codexProductAnalysisMatch[1]),input=await body(request);
    const persisted=await commitProductMonitorAnalysis(monitorId,()=>persistCodexProductAnalysis({monitorId,analysis:input.analysis||input,dataDirectory:dataDir,apply:true}));
    return json(response,200,{persisted,monitor:readProductMonitor(monitorId)});
  }
  const codexAnalysisMatch=url.pathname.match(/^\/api\/product-monitors\/([^/]+)\/codex-analysis(?:\/(competitor_monitoring|competitor_shop_monitoring|snapshot_screening|priority_detail_synthesis))?$/);
  if(request.method==="GET"&&codexAnalysisMatch){
    const monitor=readProductMonitor(decodeURIComponent(codexAnalysisMatch[1]));
    if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
    const requested=codexAnalysisMatch[2];
    const modules=requested?[requested]:Object.values(CODEX_MONITORING_STAGE_MODULES);
    return json(response,200,{monitorId:monitor.id,requests:Object.fromEntries(modules.map(module=>[module,buildCodexMonitoringAnalysisRequest(monitor,module)]))});
  }
  if(request.method==="POST"&&codexAnalysisMatch?.[2]){
    const monitorId=decodeURIComponent(codexAnalysisMatch[1]),module=codexAnalysisMatch[2],input=await body(request);
    if(input.repairPresentation===true){
      const {repairReportPresentation}=await import('./product-monitor-store.mjs');
      return json(response,200,await repairReportPresentation(monitorId,module,input));
    }
    if(input.repairShopMapping===true&&module==="snapshot_screening"){
      const {repairPriorityShopMapping}=await import('./product-monitor-store.mjs');
      return json(response,200,await repairPriorityShopMapping(monitorId));
    }
    const persisted=await commitProductMonitorAnalysis(monitorId,()=>persistCodexMonitoringAnalysis({monitorId,module,analysis:input.analysis||input,dataDirectory:dataDir,apply:true}));
    const monitor=readProductMonitor(monitorId),states=monitor?.codexModuleAnalysisStates||{};
    const analysesReady=states[CODEX_MONITORING_STAGE_MODULES.snapshot_screening]?.status==="completed";
    const manualPriorityDetailReady=module===CODEX_MONITORING_STAGE_MODULES.snapshot_screening&&analysesReady&&["awaiting_zhenghe_official_detail_research","awaiting_official_detail_xlsx","partially_ready"].includes(monitor?.fastmossTwoStage?.stageTwo?.status);
    return json(response,200,{persisted,monitor,manualPriorityDetailReady,detailTask:null,detailStartPolicy:"human_confirmation_required"});
  }
  const sourceMatch=url.pathname.match(/^\/api\/product-monitors\/([^/]+)\/resolve-shop-sources$/);
  if(request.method==="POST"&&sourceMatch){const id=decodeURIComponent(sourceMatch[1]);shopIdentityTargets.resume(id);const result=await resolvePriorityShopSources(id);if(!result.failures.length)shopIdentityTargets.delete(id);else shopIdentityTargets.block(id,result.failures.join("；"));return json(response,200,result);}
  const productMonitorMatch = url.pathname.match(/^\/api\/product-monitors\/([^/]+)(?:\/(run|refresh|snapshot-refresh|detail-refresh|retry-missing|shops|targets|insight|settings|research|report))?$/);
  if (request.method === "GET" && productMonitorMatch && !productMonitorMatch[2]) {
    const monitor=readProductMonitor(decodeURIComponent(productMonitorMatch[1]));
    if(!monitor) throw Object.assign(new Error("商品监控不存在"),{status:404});
    return json(response,200,{monitor});
  }
  if (request.method === "DELETE" && productMonitorMatch && !productMonitorMatch[2]) return json(response,200,{monitor:await deleteProductMonitor(decodeURIComponent(productMonitorMatch[1]))});
  if (request.method === "POST" && productMonitorMatch?.[2] === "run") { const input=await body(request); const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(decodeURIComponent(productMonitorMatch[1]),{runKind:"discovery",reason:input.live?"manual_live":"manual_rescan"})); return json(response,202,{...result,queued:true}); }
  if (request.method === "POST" && productMonitorMatch?.[2] === "refresh") { const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(decodeURIComponent(productMonitorMatch[1]),{runKind:"scheduled",reason:"manual_full_refresh"})); return json(response,202,{...result,queued:true}); }
  if (request.method === "POST" && productMonitorMatch?.[2] === "snapshot-refresh") { const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(decodeURIComponent(productMonitorMatch[1]),{runKind:"scheduled",reason:"manual_product_table_refresh"})); return json(response,202,{...result,queued:true}); }
  if (request.method === "POST" && productMonitorMatch?.[2] === "detail-refresh") {
    const input=await body(request),id=decodeURIComponent(productMonitorMatch[1]);
    if(input.selectionSource==="snapshot_ai_priority"){
      const selected=input.selected?.shopIds,monitor=readProductMonitor(id);
      const allowed=new Set((monitor?.codexModuleAnalyses?.snapshot_screening?.priority_shops||[]).map(shop=>text(shop.shop_id)).filter(shopId=>(monitor?.monitoredShopIds||[]).includes(shopId)));
      if(!Array.isArray(selected)||!selected.length||selected.some(shopId=>!allowed.has(shopId)))return json(response,400,{error:"请选择当前分析中的已监控重点店铺"});
      const mapped=await resolvePriorityShopSources(id,[...new Set(selected)]);
      if(mapped.failures.length)return json(response,409,{error:mapped.failures.join("；"),failures:mapped.failures});
    }
    const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(id,{runKind:"details",reason:input.selectionSource==="product_overview_priority"?"manual_product_overview_priority_detail":"manual_detail_export",selected:input.selected,selectionSource:input.selectionSource}));
    return json(response,202,{...result,queued:true});
  }
  if (request.method === "POST" && productMonitorMatch?.[2] === "retry-missing") { const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(decodeURIComponent(productMonitorMatch[1]),{runKind:"retry",reason:"manual_retry_missing"})); return json(response,202,{...result,queued:true}); }
  if (request.method === "POST" && productMonitorMatch?.[2] === "shops") { const input=await body(request); return json(response,200,{monitor:await updateMonitoredShops(decodeURIComponent(productMonitorMatch[1]),input.shopIds||[])}); }
  if (request.method === "POST" && productMonitorMatch?.[2] === "targets") {
    const monitorId=decodeURIComponent(productMonitorMatch[1]);
    const monitor=await updateMonitoredTargets(monitorId,await body(request));
    // Saving the human-selected targets is the workflow boundary for the first
    // FastMoss baseline. Queue it here as well as in the UI so a lost follow-up
    // browser request cannot strand the archive in awaiting_monitoring_baseline.
    // The scheduled job key is period + selected-object fingerprint, therefore
    // the UI's compatibility follow-up reuses this job instead of collecting twice.
    let baseline=null;
    if(monitor.monitoringProvider==="fastmoss"&&monitor.stage==="waiting_for_monitoring_baseline"){
      baseline=kickQueuedProductMonitorScript(await queueProductMonitorCollection(monitorId,{runKind:"scheduled",reason:"initial_selected_object_baseline"}));
    }
    return json(response,200,{monitor,baselineJob:baseline?.job||null,baselineReused:Boolean(baseline?.reused)});
  }
  if (request.method === "POST" && productMonitorMatch?.[2] === "insight") {
    const monitorId=decodeURIComponent(productMonitorMatch[1]);
    const insight=await generateProductMonitorInsight(monitorId);
    const monitor=readProductMonitor(monitorId);
    const module="snapshot_screening";
    if(!codexAnalysisRequestIndex().some(item=>item.monitorId===monitorId&&item.module===module))return json(response,200,{insight,analysisRequested:false,message:"尚无可执行的商品总览初筛请求"});
    requestWebGptBusinessAnalysis(monitorId,module);
    void startWebGptBusinessAnalysisWorker();
    return json(response,202,{insight,analysisRequested:true});
  }
  if (request.method === "POST" && productMonitorMatch?.[2] === "research") { const result=kickQueuedProductMonitorScript(await queueProductMonitorCollection(decodeURIComponent(productMonitorMatch[1]),{runKind:"details",reason:"manual_research"})); return json(response,202,{...result,queued:true}); }
  if (request.method === "GET" && productMonitorMatch?.[2] === "report") {
    const monitor=readProductMonitor(decodeURIComponent(productMonitorMatch[1]));if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
    const format=url.searchParams.get("format")||"xlsx",analysisFormats=new Set(["analysis-xlsx","monitoring-xlsx","analysis-md","analysis-json"]);
    if(analysisFormats.has(format)){
      if(monitor.analysisReports?.status!=="completed")throw Object.assign(new Error("官方商品表统一分析报告尚未生成"),{status:409});
      const mapping={"analysis-xlsx":[monitor.analysisReports.analysisWorkbookFile,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],"monitoring-xlsx":[monitor.analysisReports.monitoringWorkbookFile,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],"analysis-md":[monitor.analysisReports.analysisReportFile,"text/markdown; charset=utf-8"],"analysis-json":[monitor.analysisReports.analysisSummaryFile,"application/json; charset=utf-8"]};
      return downloadable(response,...mapping[format]);
    }
    if(!["completed","partial"].includes(monitor.research?.status))throw Object.assign(new Error("逐行详情数据包尚未生成"),{status:409});
    const mapping={xlsx:[monitor.research.workbookFile,"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],md:[monitor.research.summaryFile,"text/markdown; charset=utf-8"],json:[monitor.research.sourceFile,"application/json; charset=utf-8"]};
    const selected=mapping[format];if(!selected)throw Object.assign(new Error("不支持的报告格式"),{status:400});return downloadable(response,...selected);
  }
  if (request.method === "POST" && productMonitorMatch?.[2] === "settings") return json(response,200,{monitor:await updateProductMonitor(decodeURIComponent(productMonitorMatch[1]),await body(request))});
  if (request.method === "GET" && url.pathname === "/api/intelligence/reports/latest") return json(response, 200, { report: readReport(url.searchParams.get("date") || "") });
  if (request.method === "GET" && url.pathname === "/api/intelligence/alerts") return json(response, 200, { alerts: listAlerts({ status: url.searchParams.get("status") ?? "open", limit: Number(url.searchParams.get("limit")) || 100 }) });
  if (request.method === "GET" && url.pathname === "/api/intelligence/test-tasks") return json(response, 200, { tasks: listTestTasks() });
  if (request.method === "POST" && url.pathname === "/api/intelligence/test-tasks") return json(response, 201, addTestTask(await body(request)));
  if (request.method === "GET" && url.pathname === "/api/intelligence/catalog") return json(response, 200, { products: listCatalogProducts() });
  if (request.method === "POST" && url.pathname === "/api/intelligence/catalog") return json(response, 201, { product: upsertCatalogProduct(await body(request)) });
  if (request.method === "GET" && url.pathname === "/api/intelligence/video-clusters") return json(response, 200, { clusters: listVideoClusters() });
  if (request.method === "GET" && url.pathname === "/api/intelligence/videos") return json(response, 200, { videos: listVideoIntelligence(Number(url.searchParams.get("limit")) || 100) });
  if (request.method === "POST" && url.pathname === "/api/intelligence/video-analyses/import") return json(response, 201, { intelligence: ingestVideoIntelligence(await body(request)) });
  const intelligenceProductMatch = url.pathname.match(/^\/api\/intelligence\/products\/([^/]+)\/timeline$/);
  if (request.method === "GET" && intelligenceProductMatch) {
    const timeline = productTimeline(decodeURIComponent(intelligenceProductMatch[1]));
    if (!timeline) throw Object.assign(new Error("商品生命周期不存在"), { status: 404 });
    return json(response, 200, { timeline });
  }
  const productAiMatch = url.pathname.match(/^\/api\/intelligence\/products\/([^/]+)\/ai-analysis$/);
  if (request.method === "GET" && productAiMatch) return json(response, 200, { analysis: readProductAiAnalysis(decodeURIComponent(productAiMatch[1])) });
  if (request.method === "POST" && productAiMatch) {
    const input = await body(request);
    return json(response, 201, { analysis: await generateProductAiAnalysis(decodeURIComponent(productAiMatch[1]), input.marketContext || {}) });
  }
  const intelligenceTaskMatch = url.pathname.match(/^\/api\/intelligence\/test-tasks\/([^/]+)$/);
  if (request.method === "POST" && intelligenceTaskMatch) return json(response, 200, { task: updateTestTask(decodeURIComponent(intelligenceTaskMatch[1]), await body(request)) });
  const intelligenceCollectionMatch = url.pathname.match(/^\/api\/intelligence\/collections\/([^/]+)$/);
  if (request.method === "GET" && intelligenceCollectionMatch) {
    const run = readCollectionRun(decodeURIComponent(intelligenceCollectionMatch[1]));
    if (!run) throw Object.assign(new Error("四榜采集批次不存在"), { status: 404 });
    return json(response, 200, { run });
  }
  if (request.method === "POST" && intelligenceCollectionMatch) return json(response, 200, { run: updateCollectionRun(decodeURIComponent(intelligenceCollectionMatch[1]), await body(request)) });
  const videoIntelligenceMatch = url.pathname.match(/^\/api\/intelligence\/videos\/([^/]+)$/);
  if (request.method === "GET" && videoIntelligenceMatch) return json(response, 200, { intelligence: getVideoIntelligence(decodeURIComponent(videoIntelligenceMatch[1])) });
  if (request.method === "GET" && url.pathname === "/api/tasks") {
    const tasks = await listTasks();
    for (const task of tasks) await syncTaskBrowserJobs(task);
    return json(response, 200, { tasks: await listTasks() });
  }
  if (request.method === "POST" && url.pathname === "/api/tasks") {
    const input = await body(request);
    if (!input.product?.name || !Array.isArray(input.sourceKeys) || !input.sourceKeys.length) throw Object.assign(new Error("商品名称和数据源不能为空"), { status: 400 });
    const sourceKeys = input.sourceKeys.filter((key) => providers[key]);
    return json(response, 201, { task: await createTask({ ...input, sourceKeys }) });
  }
  if (request.method === "POST" && url.pathname === "/api/automations/zhenghe") {
    const input = await body(request);
    if (!input.product?.name && !input.product?.imageUrl) throw Object.assign(new Error("请上传商品图片或填写商品名称"), { status: 400 });
    const requestKey = String(input.requestKey || "").trim();
    if (requestKey) {
      const existing = (await listTasks()).find((task) => task.requestKey === requestKey);
      if (existing) return json(response, 200, { task: existing, reused: true, message: "已复用同一次郑和采集请求" });
    }
    const task = await createTask({
      product: input.product,
      filters: input.filters || {},
      sourceKeys: ["zhenghe"],
      autoSyncGrowth: true,
      origin: "growth-workbench",
      requestKey,
    });
    const started = await startZhengheScript(task.id, "增长工作台已请求启动郑和自动采集脚本。");
    return json(response, 202, { task: started.task, script: started.launched, message: started.task.sources.zhenghe.message });
  }
  if (request.method === "GET" && url.pathname === "/api/gemini-jobs") return json(response, 200, { jobs: await listGeminiJobs() });
  if (request.method === "POST" && url.pathname === "/api/automations/gemini") {
    const input = await body(request);
    if (!geminiApiConfigured) throw Object.assign(new Error("Gemini API 尚未配置；请在竞品视频采集项目 .env 中添加 GEMINI_API_KEY 并重启服务"), { status: 503 });
    if (!input.video?.videoId && !input.video?.id) throw Object.assign(new Error("Gemini 解析缺少视频 ID"), { status: 400 });
    if (!input.video?.videoUrl) throw Object.assign(new Error("Gemini 解析缺少原视频链接"), { status: 400 });
    const created = await createGeminiJob({ request: input.request || {}, video: input.video, requestKey: input.requestKey || input.request?.id || "" });
    if (created.reused && created.job.status === "completed") {
      return json(response, 200, { job: created.job, reused: true, message: "该视频已完成 Gemini API 深度解析" });
    }
    if (created.reused && ["queued", "running", "waiting_login", "waiting_script_slot", "fetching_video", "uploading_video", "waiting_gemini", "validating_result"].includes(created.job.status) && processAlive(created.job.scriptPid)) {
      return json(response, 200, { job: created.job, reused: true, message: "已复用同一次 Gemini 视频解析任务" });
    }
    await updateGeminiJob(created.job.id, { provider: "gemini-api", executionMode: "node-script-gemini-api", status: "running", phase: "script_starting", percent: 8, attempts: Number(created.job.attempts || 0) + 1, message: "正在启动 Gemini API 视频解析脚本" });
    try {
      const script = await launchGeminiScript(created.job.id);
      const job = await updateGeminiJob(created.job.id, { status: "running", phase: "script_starting", percent: 10, scriptPid: script.pid, scriptStartedAt: script.startedAt, message: `Gemini API 视频解析脚本已启动（PID ${script.pid}）` });
      return json(response, 202, { job, script, reused: created.reused, message: job.message });
    } catch (error) {
      await updateGeminiJob(created.job.id, { status: "failed", phase: "failed", percent: 0, error: error.message, message: `Gemini 视频解析脚本启动失败：${error.message}` });
      throw error;
    }
  }
  const geminiMatch = url.pathname.match(/^\/api\/gemini-jobs\/(gvaj_[a-z0-9_-]+)(?:\/(progress|result))?$/i);
  if (geminiMatch) {
    const [, geminiJobId, geminiAction] = geminiMatch;
    if (request.method === "GET" && !geminiAction) return json(response, 200, { job: await readGeminiJob(geminiJobId) });
    if (request.method === "POST" && geminiAction === "progress") {
      const input = await body(request);
      const allowed = new Set(["script_starting", "waiting_script_slot", "waiting_login", "fetching_video", "uploading_video", "waiting_gemini", "validating_result", "failed"]);
      if (!allowed.has(String(input.phase || ""))) throw Object.assign(new Error("Gemini 脚本阶段无效"), { status: 400 });
      const failed = input.phase === "failed";
      const job = await updateGeminiJob(geminiJobId, {
        status: failed ? "failed" : input.phase,
        phase: input.phase,
        percent: input.percent,
        scriptPid: Number(input.pid) || undefined,
        error: failed ? String(input.error || input.message || "Gemini 解析失败") : "",
        message: input.message,
      });
      return json(response, 200, { ok: true, job });
    }
    if (request.method === "POST" && geminiAction === "result") {
      const input = await body(request);
      const job = await updateGeminiJob(geminiJobId, {
        status: "completed",
        phase: "completed",
        percent: 100,
        completedAt: new Date().toISOString(),
        analysisId: String(input.analysisId || ""),
        geminiConversationUrl: String(input.geminiConversationUrl || ""),
        analyzedAt: input.analyzedAt || new Date().toISOString(),
        error: "",
        message: "Gemini API 深度解析已完成并回填增长工作台",
      });
      return json(response, 200, { ok: true, job });
    }
    return json(response, 405, { error: "Gemini 任务操作不支持" });
  }
  const match = url.pathname.match(/^\/api\/tasks\/(cvw_[a-z0-9_-]+)(?:\/(.+))?$/i);
  if (!match) return json(response, 404, { error: "接口不存在" });
  const [, id, action] = match;
  if (request.method === "GET" && !action) return json(response, 200, { task: await readTask(id) });
  if (request.method === "POST" && action === "script-progress") {
    const input = await body(request);
    const current = await readTask(id);
    if (input.collectionRunId && input.collectionRunId !== current.collectionRunId) {
      return json(response, 202, { ok: false, stale: true, message: "已忽略过期采集批次的进度" });
    }
    const allowedPhases = new Set(["script_starting", "waiting_script_slot", "waiting_login", "script_filtering", "script_collecting", "script_failed"]);
    if (!allowedPhases.has(input.phase)) throw Object.assign(new Error("脚本阶段无效"), { status: 400 });
    const failed = input.phase === "script_failed";
    const task = await updateTask(id, value => {
      value.status = failed ? "failed" : input.phase;
      value.phase = input.phase;
      value.sources.zhenghe = {
        ...value.sources.zhenghe,
        status: failed ? "failed" : input.phase,
        phase: input.phase,
        scriptPid: Number(input.pid) || value.sources.zhenghe?.scriptPid,
        scriptPercent: Math.max(0, Math.min(100, Number(input.percent) || 0)),
        collectedCount: Math.max(0, Number(input.collectedCount) || 0),
        message: String(input.message || "郑和采集脚本正在执行"),
        lastError: failed ? String(input.error || input.message || "脚本执行失败") : "",
      };
      if (failed) setCollectionRunStatus(value, "failed", {
        completedAt: new Date().toISOString(),
        error: String(input.error || input.message || "脚本执行失败"),
      });
      addEvent(value, String(input.message || `脚本阶段更新：${input.phase}`), failed ? "warn" : "info");
    });
    return json(response, 200, { ok: true, task });
  }
  if (request.method === "POST" && action === "script-result") {
    const input = await body(request);
    const current = await readTask(id);
    if (input.collectionRunId && input.collectionRunId !== current.collectionRunId) {
      return json(response, 202, { ok: false, stale: true, message: "已忽略过期采集批次的结果，历史数据未被覆盖" });
    }
    if (input.provider !== "zhenghe") throw Object.assign(new Error("脚本结果数据源必须为郑和数据"), { status: 400 });
    if (!Array.isArray(input.rows)) throw Object.assign(new Error("脚本结果 rows 必须为数组"), { status: 400 });
    return json(response, 200, await ingestSourceRows(current, "zhenghe", input, "automatic-script"));
  }
  if (request.method === "POST" && action === "run-script") {
    const input = await body(request);
    if (input.provider && input.provider !== "zhenghe") throw Object.assign(new Error("当前自动脚本仅支持郑和数据"), { status: 400 });
    const task = await readTask(id);
    if (!task.sources.zhenghe) throw Object.assign(new Error("该任务未启用郑和数据"), { status: 400 });
    const started = await startZhengheScript(id, "已从采集项目重新启动郑和自动采集脚本。");
    return json(response, 202, { task: started.task, script: started.launched, message: started.task.sources.zhenghe.message });
  }
  if (request.method === "POST" && action === "open-source") {
    const input = await body(request);
    if (!providers[input.provider]) throw Object.assign(new Error("未知数据源"), { status: 400 });
    const result = {
      status: "browser_session_ready", phase: "ready", url: providers[input.provider].startUrl,
      message: `请在 Codex 浏览器打开并登录 ${providers[input.provider].name}；项目将复用同一会话，不再启动独立 Chrome。`,
    };
    await updateTask(id, (value) => { value.sources[input.provider] = { ...value.sources[input.provider], ...result }; value.phase = "collecting"; value.status = "collecting"; addEvent(value, result.message); });
    return json(response, 200, result);
  }
  if (request.method === "POST" && action === "run-source") {
    const input = await body(request);
    if (!providers[input.provider]) throw Object.assign(new Error("未知数据源"), { status: 400 });
    let task = await readTask(id);
    if(input.provider==="fastmoss"){
      await updateTask(id,value=>{
        value.status="collecting";value.phase="official_export";
        value.sources.fastmoss={...(value.sources.fastmoss||{}),status:"collecting",phase:"official_export",message:"正在已登录的专用采集浏览器中执行 FastMoss 官网导出；不会调用 API、读取页面列表或生成快照。",lastError:""};
        addEvent(value,value.sources.fastmoss.message);
      });
      task=await readTask(id);
      try{
        const exported=await runProvider("fastmoss",task);
        if(exported.status!=="downloaded"){
          await updateTask(id,value=>{
            value.status="collecting";value.phase="waiting_manual_export";
            value.sources.fastmoss={...(value.sources.fastmoss||{}),...exported,status:"waiting_export",phase:"waiting_manual_export"};
            addEvent(value,exported.message,"warn");
          });
          return json(response,202,{export:exported,task:await readTask(id)});
        }
        const buffer=await readFile(exported.downloadPath),rows=await parseImport(buffer,exported.fileName);
        if(!rows.length)throw new Error("FastMoss 官网已经下载文件，但文件中没有识别到记录；原始文件已保留，未用页面数据补位");
        const collectedAt=exported.exportedAt||new Date().toISOString();
        const batchId=`fastmoss_export_${collectedAt.replace(/\D/g,"").slice(0,17)}`;
        const result=await ingestSourceRows(task,"fastmoss",{
          rows,batchId,collectedAt,sourceUrl:exported.sourceUrl||exported.url,
          sourceType:"fastmoss_official_export",collectionMode:"official-platform-export",isComplete:false,
          appliedFilters:exported.appliedFilters||[],
          evidence:[{file:exported.downloadPath,fileName:exported.fileName,rowCount:rows.length,collectedAt,sourceUrl:exported.sourceUrl||exported.url,officialExportButton:exported.officialExportButton}],
          missingFields:["导出范围完整性由 FastMoss 当前套餐和官方文件范围决定"],
          execution:{mode:"official-platform-export",officialExport:true,apiUsed:false,snapshotCreated:false},
        },"official-platform-export");
        return json(response,200,{export:{...exported,batchId,rowCount:rows.length},...result,task:await readTask(id)});
      }catch(error){
        await updateTask(id,value=>{
          value.status="failed";value.phase="official_export_failed";
          value.sources.fastmoss={...(value.sources.fastmoss||{}),status:"failed",phase:"official_export_failed",lastError:error.message,message:`FastMoss 官网导出失败：${error.message}`};
          addEvent(value,value.sources.fastmoss.message,"warn");
        });
        throw error;
      }
    }
    const queued = await enqueueBrowserJob(task, input.provider);
    const result = {
      status: "queued", phase: "waiting_for_codex_browser", browserJobId: queued.jobId, wakeRequested: queued.wake.requested,
      handoffRequired: queued.wake.handoffRequired,
      message: `${providers[input.provider].name} 已生成 Codex 浏览器任务。请在桌面 Codex 前台执行；完成后结果会回填候选池。`,
    };
    await updateTask(id, (value) => {
      value.status = "collecting"; value.phase = "waiting_for_codex_browser";
      value.sources[input.provider] = { ...value.sources[input.provider], ...result };
      addEvent(value, result.message, "warn");
    });
    return json(response, 202, result);
  }
  if (request.method === "GET" && action === "browser-job") {
    const provider = url.searchParams.get("provider");
    if (!providers[provider]) throw Object.assign(new Error("未知数据源"), { status: 400 });
    const task = await readTask(id);
    const jobId = task.sources[provider]?.browserJobId;
    if (!jobId) throw Object.assign(new Error("该数据源还没有 Codex 浏览器任务"), { status: 404 });
    const job = await readBrowserJob(jobId);
    await applyBrowserJob(task, provider, job);
    return json(response, 200, { job, task: await readTask(id) });
  }
  if (request.method === "POST" && action === "browser-result") {
    const input = await body(request);
    const task = await readTask(id);
    const provider = input.provider;
    if (!providers[provider]) throw Object.assign(new Error("未知数据源"), { status: 400 });
    const jobId = task.sources[provider]?.browserJobId;
    if (!jobId || (input.jobId && input.jobId !== jobId)) throw Object.assign(new Error("浏览器任务不匹配"), { status: 409 });
    await submitBrowserResult(jobId, input);
    const job = await readBrowserJob(jobId);
    return json(response, 200, await ingestSourceRows(task, provider, job.result, "codex-browser-result"));
  }
  if (request.method === "POST" && action === "import") {
    const provider = url.searchParams.get("provider");
    if (!providers[provider]) throw Object.assign(new Error("未知数据源"), { status: 400 });
    const fileName = safeName(request.headers["x-filename"] || "export.csv");
    const buffer = await body(request, true);
    const rows = await parseImport(buffer, fileName);
    if (!rows.length) throw Object.assign(new Error("文件中没有识别到数据记录"), { status: 400 });
    const task = await readTask(id);
    const importedAt=new Date().toISOString();
    const batchId=`manual_${provider}_${importedAt.replace(/\D/g,"").slice(0,17)}`;
    const storedFile=path.join(taskPath(id), "imports", `${Date.now()}_${provider}_${fileName}`);
    await writeFile(storedFile, buffer);
    const normalized = normalizeRows(rows, provider, task);
    for(const row of normalized)row.sources=(row.sources||[]).map(source=>({...source,batchId,taskId:task.id,sourceType:"manual_platform_export",collectionMode:"uploaded_export_file",collectedAt:importedAt,isComplete:false}));
    await writeJsonAtomic(path.join(taskPath(id), "source-results", `${provider}.json`), normalized);
    task.candidates = mergeCandidates(task.candidates.filter((candidate) => !candidate.sourceNames?.includes(provider)), normalized, task);
    attachRankingVideos(task, normalized);
    task.sources[provider] = { ...task.sources[provider], status: "imported", phase: "imported", importedCount: normalized.length, exportedCount: rows.length, importedAt, batchId, sourceType:"manual_platform_export", collectionMode:"uploaded_export_file", isComplete:false, evidence:[{file:storedFile,fileName,rowCount:rows.length,collectedAt:importedAt}], missingFields:["导出范围完整性未验证"], importMode: "platform-ranking-export", fileName, lastError: "" };
    task.rawRanking = { provider, fileName, rowCount: rows.length, importedAt, batchId, sourceType:"manual_platform_export", filters: task.filters };
    task.status = "ready_for_review";
    task.phase = "ready_for_review";
    addEvent(task, `${providers[provider].name} 已导入文件中的 ${rows.length} 条记录；文件范围完整性未自动验证，按商品相关性与阈值筛选后 ${task.candidates.length} 条入选`);
    await saveTask(task);
    await maybeAutoSyncGrowth(task);
    return json(response, 200, { importedCount: normalized.length, rankingCount: task.rankingVideos.length, candidateCount: task.candidates.length, growthSync: task.growthSync || null });
  }
  if (request.method === "POST" && action === "demo") {
    return json(response,410,{error:"示例数据入口已禁用；请使用郑和真实采集或上传平台真实导出文件"});
  }
  if (request.method === "GET" && action === "export") {
    const format = url.searchParams.get("format") === "csv" ? "csv" : "json";
    const task = await readTask(id);
    if (!task.candidates.length && !task.rankingVideos?.length) throw Object.assign(new Error("没有可导出的视频榜单"), { status: 409 });
    const exported = await exportTask(task, format);
    const content = await readFile(exported.file);
    response.writeHead(200, { "Content-Type": exported.contentType, "Content-Disposition": `attachment; filename="${exported.fileName}"`, "Content-Length": content.length, "Access-Control-Allow-Origin": response.corsOrigin || "null", "Vary":"Origin" });
    return response.end(content);
  }
  if (request.method === "POST" && action === "sync-growth") {
    const task = await readTask(id);
    if (!task.candidates.length && !task.rankingVideos?.length) throw Object.assign(new Error("没有可同步的视频榜单"), { status: 409 });
    const result = await syncTaskToGrowthWorkbench(task);
    return json(response, 200, { ...result, message: `已同步 ${result.imported?.videoCount || task.candidates.length} 条候选视频到增长工作台` });
  }
  return json(response, 404, { error: "任务操作不存在" });
}

await ensureDataDirs();
for(const task of await listTasks()){
  if(recoverInterruptedVideoTask(task,new Date().toISOString(),processAlive))await saveTask(task);
}
initializeIntelligenceStore();
await initializeProductMonitors();
const server = http.createServer((request, response) => void handler(request, response).catch((error) => {
  console.error(error);
  json(response, error.status || 500, { error: error.message || "服务异常" });
}));
server.listen(port, "0.0.0.0", () => {
  console.log(`Competitor workflow automation: http://127.0.0.1:${port}`);
  // Collection jobs are durable. Browser analyses are event-triggered and must
  // never be reconstructed by scanning every historical archive on startup.
  void startProductMonitorScriptWorker();
});
const webGptBusinessAnalysisRecoveryTimer=setInterval(()=>void startWebGptBusinessAnalysisWorker(),30_000);
webGptBusinessAnalysisRecoveryTimer.unref?.();
