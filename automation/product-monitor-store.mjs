import { access, copyFile, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import XLSX from "xlsx";
import { dataDir, growthWorkbenchApi } from "./config.mjs";
import { writeJsonAtomic } from "./store.mjs";
import { excludeInheritedFastMossMetrics } from "./fastmoss-metric-provenance.mjs";
import { parseZhengheMetric, parseZhengheProductExportRows, searchZhengheProductCandidates } from "./zhenghe-script-runner.mjs";
import { zhengheBrowserAutomationLockDir, zhengheBrowserQueueTimeoutMs } from "./zhenghe-browser-lock.mjs";
import { refreshProductAnalysis } from "./product-analysis-standard.mjs";
import { buildProductMonitorReportPackage } from "./product-monitor-report-package.mjs";
import { runFastMossMonitoringSnapshot, runFastMossProductMonitorExport } from "./browser-runner.mjs";
import { enqueueProductMonitorJob, listProductMonitorJobs, normalizeLegacyCappedProductMonitorJob, productMonitorBusinessDate, productMonitorDiscoveryFingerprint, productMonitorScheduledPeriodKey } from "./codex-product-monitor-queue.mjs";
import { buildFastMossTwoStageMonitoringDecision } from "./fastmoss-two-stage-monitoring-decision.mjs";
import { MONITORING_ANALYSIS_AI_AUTHOR, refreshCodexMonitoringAnalysisStates, anchorScreeningAnalysisInput, validateCodexMonitoringAnalysis } from "./codex-monitoring-analysis.mjs";
import { PRODUCT_ANALYSIS_AI_AUTHOR } from "./codex-product-analysis.mjs";

const file = path.join(dataDir, "product-monitors.json");
const zhengheLockDir = zhengheBrowserAutomationLockDir;
const growthOrigin = new URL(growthWorkbenchApi).origin;
const MARKET_LABELS = { GLOBAL:"全球", US:"美国", ID:"印尼", UK:"英国", PH:"菲律宾", TH:"泰国", MY:"马来西亚", VN:"越南", SG:"新加坡", MX:"墨西哥", ES:"西班牙", DE:"德国", IT:"意大利", FR:"法国", BR:"巴西", JP:"日本", PL:"波兰", NL:"荷兰", BE:"比利时", CZ:"捷克", AT:"奥地利", GR:"希腊", PT:"葡萄牙", HU:"匈牙利" };
const PRODUCT_STATUSES = new Set(["pending_evaluation","pending_listing","testing","scaling","stable","paused_or_rejected"]);
const SCHEDULE_MODES = new Set(["daily","weekly","monthly"]);
const PRODUCT_STATUS_FOCUS = {
  pending_evaluation:"市场机会、竞争强度、价格带、全球成功案例与是否值得做",
  pending_listing:"定价、SKU、卖点、竞品、素材方向与首轮测试方案",
  testing:"当前售价竞争力、首轮素材与达人打法、测试变量和起量信号",
  scaling:"爆量原因、竞品变化、素材扩量、达人扩量与价格防守",
  stable:"生命周期、竞争变化、素材衰退、新增长点与产品矩阵",
  paused_or_rejected:"失败原因复盘、是否值得重启及其他国家、价格或产品形态机会",
};
export const PRODUCT_MONITOR_SNAPSHOT_CAPABILITIES = {
  mode:"zhenghe-official-export-plus-fastmoss-selected-object-snapshots",
  pageSnapshotsEnabled:true,
  apiPaginationEnabled:false,
  domCollectionEnabled:false,
  lightweightSnapshot:"只访问已选竞品与已关联店铺的 FastMoss 详情页，读取页面明确展示的汇总指标并追加不可变快照；不做识图、不下载详情、不扩展到未选对象",
  productRankingExport:["商品ID","标题","店铺","市场","本币价格","销量","本币GMV","排名（仅官网明确提供时）","关联达人/视频/直播汇总（以导出列为准）"],
  zhengheDetailExports:{status:"verified",product:["达人逐行明细","视频逐行明细","直播逐行明细","评论逐行明细"],shop:["商品逐行明细","达人逐行明细","视频逐行明细","直播逐行明细"]},
  fastmossDetailExports:{status:"entrypoints_observed_file_contract_unverified",product:["达人","视频","直播"],shop:["商品","达人","视频","直播"],unverified:["SKU","评论"],policy:"未验证实际下载文件与表头前，不自动触发、不标记完成"},
};
let monitors = [];
let productMonitorCreationQueue=Promise.resolve();
let productMonitorSaveQueue=Promise.resolve();

const now = () => new Date().toISOString();
const finalAnalysisReportStatus = monitor => monitor.analysisSummary?.templateAnalysis?.status === "completed" && monitor.analysisSummary?.templateAnalysis?.author === PRODUCT_ANALYSIS_AI_AUTHOR ? "completed" : "awaiting_ai";
const number = value => Number(value || 0);
const metric = value => value === null || value === undefined || value === "" ? null : Number(value);
const text = value => String(value ?? "").trim();
const tokens = value => text(value).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(item => item.length > 1);
const unique = values => [...new Set((values || []).filter(Boolean))];
const uniqueOfficialExportRecords = records => {
  const seen=new Set();
  return (records||[]).filter(record=>{
    const provider=text(record?.provider||"unknown");
    const period=text(record?.periodKey||record?.businessDate)||(text(record?.collectedAt)?productMonitorBusinessDate(record.collectedAt):"");
    const taskId=text(record?.taskId);
    const evidence=text(record?.fileHash||record?.sourceFile||record?.batchId);
    const key=taskId?`${provider}|task:${taskId}|evidence:${evidence}`:`${provider}|period:${period}|evidence:${evidence}`;
    if(!key||seen.has(key))return false;
    seen.add(key);return true;
  });
};
const productKey = product => text(product?.id || product?.productId || product?.productUrl || product?.title);
const shopKey = shop => text(shop?.sourceShopId || shop?.shopId || shop?.id || shop?.name);
const shopsShareIdentity = (left, right) => {
  const leftStable=text(left?.sourceShopId||left?.shopId),rightStable=text(right?.sourceShopId||right?.shopId);
  if(leftStable&&rightStable)return leftStable.toLowerCase()===rightStable.toLowerCase();
  const leftName=text(left?.name||left?.id),rightName=text(right?.name||right?.id);
  return Boolean(leftName&&rightName&&leftName.toLowerCase()===rightName.toLowerCase());
};
function resolveCandidateShop(candidates = [], value = "", market = "") {
  const requested=text(value),normalized=requested.toLowerCase();
  if(!requested)return null;
  const stableMatches=candidates.filter(shop=>[shop?.sourceShopId,shop?.shopId].map(text).some(alias=>alias.toLowerCase()===normalized));
  if(stableMatches.length)return stableMatches[0];
  const legacyMatches=candidates.filter(shop=>{
    const id=text(shop?.id),name=text(shop?.name);
    return id&&id.toLowerCase()===normalized&&id.toLowerCase()!==name.toLowerCase();
  });
  if(legacyMatches.length){
    const identities=unique(legacyMatches.map(shopKey));
    if(identities.length>1)throw Object.assign(new Error(`竞品店铺 ID 存在歧义：${requested}`),{status:400});
    return legacyMatches[0];
  }
  const nameMatches=candidates.filter(shop=>(!market||fastMossMarketCode(shop.market)===fastMossMarketCode(market))&&(text(shop?.name).toLowerCase()===normalized||(text(shop?.id).toLowerCase()===normalized&&!text(shop?.sourceShopId||shop?.shopId))));
  if(!nameMatches.length)return null;
  const stableNameMatches=nameMatches.filter(shop=>text(shop?.sourceShopId||shop?.shopId));
  const stableIdentities=unique(stableNameMatches.map(shopKey));
  if(stableIdentities.length>1)throw Object.assign(new Error(`竞品店铺名称对应多家候选，请改用 shopId：${requested}`),{status:400});
  return stableNameMatches[0]||nameMatches[0];
}
const eventId = () => `pme_${randomUUID()}`;
const VERIFIED_OFFICIAL_EXPORT_SCHEMA="verified-official-product-export.v1";
const OFFICIAL_EXPORT_PROVIDER_CONTRACTS=Object.freeze({
  fastmoss:{sourceType:"fastmoss_product_search_workbook",collectionMode:"fastmoss_workbook_export"},
  zhenghe:{sourceType:"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export"},
});
const PRODUCT_MONITOR_PROVIDERS=new Set(Object.keys(OFFICIAL_EXPORT_PROVIDER_CONTRACTS));
const OFFICIAL_PRODUCT_EXPORT_VERSION=/^([a-f\d]{64})\|(fastmoss|zhenghe)-official-export-v1$/i;
const OFFICIAL_SHOP_EXPORT_VERSION=/^zhenghe-shop-official-export-v2\|[a-f\d]{64}$/i;
const FASTMOSS_SNAPSHOT_VERSION=/^([a-f\d]{64})\|fastmoss-selected-object-snapshot-v1$/i;

export function officialProductComparisonSnapshot(snapshot = {}) {
  const lightweight=FASTMOSS_SNAPSHOT_VERSION.exec(text(snapshot?.sourceVersion));
  if(lightweight)return text(snapshot?.sourceType)==="fastmoss_selected_object_snapshot"&&text(snapshot?.collectionMode)==="fastmoss_lightweight_snapshot"&&text(snapshot?.evidence?.snapshotHash).toLowerCase()===lightweight[1].toLowerCase();
  const version=OFFICIAL_PRODUCT_EXPORT_VERSION.exec(text(snapshot?.sourceVersion));
  if(!version)return false;
  const contract=OFFICIAL_EXPORT_PROVIDER_CONTRACTS[version[2].toLowerCase()];
  if(!contract||text(snapshot?.sourceType)!==contract.sourceType||text(snapshot?.collectionMode)!==contract.collectionMode)return false;
  const evidenceHash=text(snapshot?.evidence?.fileHash);
  if(version[2].toLowerCase()==="fastmoss")return Boolean(evidenceHash)&&evidenceHash.toLowerCase()===version[1].toLowerCase();
  return !evidenceHash||evidenceHash.toLowerCase()===version[1].toLowerCase();
}

export function officialShopComparisonSnapshot(snapshot = {}) {
  const lightweight=FASTMOSS_SNAPSHOT_VERSION.exec(text(snapshot?.sourceVersion));
  if(lightweight)return text(snapshot?.sourceType)==="fastmoss_selected_object_snapshot"&&text(snapshot?.collectionMode)==="fastmoss_lightweight_snapshot"&&text(snapshot?.evidence?.snapshotHash).toLowerCase()===lightweight[1].toLowerCase();
  return text(snapshot?.sourceType)==="zhenghe_shop_detail_workbook"&&OFFICIAL_SHOP_EXPORT_VERSION.test(text(snapshot?.sourceVersion));
}

const normalizedProductMonitorProvider=(value,fallback="zhenghe")=>PRODUCT_MONITOR_PROVIDERS.has(text(value))?text(value):(PRODUCT_MONITOR_PROVIDERS.has(text(fallback))?text(fallback):"zhenghe");
export function productMonitorProviderForRun(monitor = {}, runKind = "discovery") {
  const kind=text(runKind)||"discovery",legacy=normalizedProductMonitorProvider(monitor.discoveryProvider);
  if(kind==="scheduled")return normalizedProductMonitorProvider(monitor.monitoringProvider,legacy);
  if(kind==="details"||kind==="retry")return normalizedProductMonitorProvider(monitor.detailProvider,legacy);
  return legacy;
}

const latestOfficialProductComparisonSnapshot=history=>[...(Array.isArray(history)?history:[])].reverse().find(officialProductComparisonSnapshot)||null;
const latestOfficialProductComparisonSnapshotForProvider=(history,provider)=>[...(Array.isArray(history)?history:[])].reverse().find(snapshot=>officialProductComparisonSnapshot(snapshot)&&officialProductProvider(snapshot)===provider)||null;
const officialProductBatchIdentity=snapshot=>{
  const taskId=text(snapshot?.taskId),batchId=text(snapshot?.batchId),periodKey=text(snapshot?.periodKey);
  return `${taskId?`task:${taskId}`:batchId?`batch:${batchId}`:periodKey?`period:${periodKey}`:"legacy"}|${text(snapshot?.sourceVersion)}`;
};
const hasOfficialProductBatch=(history,snapshot)=>(Array.isArray(history)?history:[]).some(item=>officialProductComparisonSnapshot(item)&&officialProductBatchIdentity(item)===officialProductBatchIdentity(snapshot));

function creationRequestKey(input = {}) {
  const requestId=text(input.requestId),idempotencyKey=text(input.idempotencyKey);
  if(requestId&&idempotencyKey&&requestId!==idempotencyKey)throw Object.assign(new Error("requestId 与 idempotencyKey 必须一致"),{status:400});
  const key=requestId||idempotencyKey;
  if(key.length>200||/[\u0000-\u001f\u007f]/.test(key))throw Object.assign(new Error("建档幂等键格式无效"),{status:400});
  return key;
}

export function productMonitorCreationFingerprint(input = {}) {
  // 新档案的数据源组合是固定业务口径，忽略旧客户端残留的 provider 字段。
  const discoveryProvider="zhenghe",monitoringProvider="fastmoss",detailProvider="zhenghe";
  const market=text(input.market||input.markets?.[0]||"GLOBAL");
  const payload={
    discoveryProvider,monitoringProvider,detailProvider,
    product:{name:text(input.name),category:text(input.category),brand:text(input.brand),keywords:text(input.keywords),description:text(input.description),imageUrl:text(input.imageUrl),productUrl:text(input.productUrl),currency:text(input.currency)||"USD",currentPrice:text(input.currentPrice),plannedPrice:text(input.plannedPrice)},
    markets:unique(input.markets?.length?input.markets.map(text):[market]).sort((a,b)=>a.localeCompare(b)),
    market,
    owner:text(input.owner)||"运营团队",
    productStatus:PRODUCT_STATUSES.has(input.productStatus)?input.productStatus:"pending_evaluation",
    scheduleMode:SCHEDULE_MODES.has(input.scheduleMode)?input.scheduleMode:"daily",
    analysisGoals:unique(input.analysisGoals?.length?input.analysisGoals.map(text):["market","competitor","store","content"]).sort((a,b)=>a.localeCompare(b)),
    notes:text(input.notes),
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function safeMonitorId(value) {
  const id=text(value);
  if(!/^pm_[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)||id.includes(".."))throw Object.assign(new Error("商品监控 ID 非法"),{status:400});
  return id;
}

function safeDataPath(root,...segments) {
  const base=path.resolve(root),resolved=path.resolve(base,...segments.map(text));
  const relative=path.relative(base,resolved);
  if(!relative||relative.startsWith(`..${path.sep}`)||relative===".."||path.isAbsolute(relative))throw Object.assign(new Error("报告或归档输出路径必须位于数据目录内"),{status:400});
  return resolved;
}

function existingSafeDataPath(value) {
  const base=path.resolve(dataDir),resolved=path.resolve(text(value)),relative=path.relative(base,resolved);
  if(!text(value)||relative.startsWith(`..${path.sep}`)||relative===".."||path.isAbsolute(relative))throw Object.assign(new Error("历史报告路径必须位于数据目录内"),{status:400});
  return resolved;
}

function normalizedIsoTimestamp(value,fallback=now()) {
  const candidate=text(value)||fallback,parsed=new Date(candidate);
  if(!Number.isFinite(parsed.getTime()))throw Object.assign(new Error("采集时间无效"),{status:400});
  return parsed.toISOString();
}

const coverage=(expected,matched)=>({expected,matched,rate:expected?matched/expected:1});

function verifiedOfficialExportMetadata({monitor,provider,sourceFile,fileHash,rowCount,productCount,collectedAt,periodMetadata=null,provenance="current_bound_export"}) {
  const contract=OFFICIAL_EXPORT_PROVIDER_CONTRACTS[provider],resolvedFile=path.resolve(sourceFile);
  const candidateIds=unique((monitor.candidateProducts||[]).map(productKey)),selectedIds=unique((monitor.monitoredProductIds||[]).map(text));
  const candidateSet=new Set(candidateIds),selectedMatched=selectedIds.filter(id=>candidateSet.has(id)).length;
  if(!contract||!resolvedFile||!/^[a-f\d]{64}$/i.test(text(fileHash))||!Number.isInteger(rowCount)||rowCount<1||!Number.isInteger(productCount)||productCount<1||candidateIds.length<1){
    throw new Error("官方商品表验证元数据不完整，已停止分析");
  }
  return {
    schemaVersion:VERIFIED_OFFICIAL_EXPORT_SCHEMA,status:"verified",provider,
    sourceType:contract.sourceType,collectionMode:contract.collectionMode,
    sourceFile:resolvedFile,sourceFiles:[resolvedFile],fileHash,rowCount,productCount,
    files:[{sourceFile:resolvedFile,fileName:path.basename(resolvedFile),fileHash,rowCount,productCount}],
    candidateCoverage:coverage(candidateIds.length,candidateIds.length),selectedCoverage:coverage(selectedIds.length,selectedMatched),
    collectedAt,verifiedAt:now(),provenance,
    periodMetadata:periodMetadata&&typeof periodMetadata==="object"?{
      status:text(periodMetadata.status),
      snapshotPeriod:text(periodMetadata.snapshotPeriod),
      snapshotDateRange:text(periodMetadata.snapshotDateRange),
      periodMetadataError:text(periodMetadata.periodMetadataError),
      sources:unique(periodMetadata.sources||[]),
      metricHeaders:unique(periodMetadata.metricHeaders||[]),
      periodFieldHeaders:unique(periodMetadata.periodFieldHeaders||[]),
    }:null,
  };
}

function failedOfficialExportMetadata({provider,sourceFile="",fileHash="",rowCount=0,productCount=0,collectedAt=now(),reason="官方商品表验证失败",provenance="current_bound_export"}={}) {
  const contract=OFFICIAL_EXPORT_PROVIDER_CONTRACTS[provider]||{};
  const resolvedFile=text(sourceFile)?path.resolve(sourceFile):"";
  return {
    schemaVersion:VERIFIED_OFFICIAL_EXPORT_SCHEMA,status:"failed",provider:text(provider),
    sourceType:text(contract.sourceType),collectionMode:text(contract.collectionMode),
    sourceFile:resolvedFile,sourceFiles:resolvedFile?[resolvedFile]:[],fileHash:text(fileHash),rowCount:number(rowCount),productCount:number(productCount),
    files:resolvedFile?[{sourceFile:resolvedFile,fileName:path.basename(resolvedFile),fileHash:text(fileHash),rowCount:number(rowCount),productCount:number(productCount)}]:[],
    candidateCoverage:coverage(0,0),selectedCoverage:coverage(0,0),collectedAt,verifiedAt:now(),provenance,
    failureCode:"official_product_export_verification_failed",failureReason:text(reason),
  };
}

function refreshVerifiedSelectedCoverage(monitor) {
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport;
  if(verified?.schemaVersion!==VERIFIED_OFFICIAL_EXPORT_SCHEMA||verified.status!=="verified")return;
  const selectedProductIds=unique((monitor.monitoredProductIds||[]).map(text)),candidateIds=new Set((monitor.candidateProducts||[]).map(productKey));
  const matchedProductIds=selectedProductIds.filter(productId=>candidateIds.has(productId));
  verified.selectedProductIds=selectedProductIds;
  verified.missingSelectedProductIds=selectedProductIds.filter(productId=>!candidateIds.has(productId));
  verified.selectedCoverage=coverage(selectedProductIds.length,matchedProductIds.length);
}

function isZhengheProductDetailUrl(value) {
  try {
    const url=new URL(text(value));
    return url.hostname==="tk.zhenghedata.com"&&/^\/product\/search\/detail(?:-old)?$/.test(url.pathname)&&Boolean(url.searchParams.get("id"));
  } catch { return false; }
}

function isTikTokProductUrl(value) {
  try {
    const url=new URL(text(value));
    return /(^|\.)tiktok\.com$/.test(url.hostname)&&/^\/view\/product\//.test(url.pathname);
  } catch { return false; }
}

export function resolveZhengheProductDetailUrl(productId, ...values) {
  const direct=values.map(text).find(isZhengheProductDetailUrl);
  if(direct)return direct;
  const id=text(productId);
  return /^\d+$/.test(id)?`https://tk.zhenghedata.com/product/search/detail?id=${encodeURIComponent(id)}`:"";
}

export function validateLiveProductSearchResult(search = {}) {
  const products=Array.isArray(search.products)?search.products:[];
  if(!products.length) throw new Error("郑和商品搜索没有返回商品结果");
  if(search.collectionMode!=="zhenghe_workbook_export") throw new Error(`郑和全部结果官方导出失败（当前模式 ${search.collectionMode||"未知"}），已停止导入本批次`);
  if(Number(search.exportedCount||0)<1) throw new Error("郑和官方导出文件没有返回有效商品行，已停止导入本批次");
  return products;
}

function workbookValue(row = {}, exact = [], patterns = []) {
  for (const key of exact) if (row[key] !== undefined && text(row[key]) !== "") return row[key];
  for (const [key, value] of Object.entries(row)) {
    const header=text(key).toLowerCase();
    if (patterns.some(pattern => pattern.test(header)) && text(value) !== "") return value;
  }
  return "";
}

const OFFICIAL_EXPORT_USABLE_STATUSES=new Set(["completed","capped"]);
const isOfficialWorkbookModule=value=>Boolean(value?.file)&&/xlsx|workbook|official_export/i.test(text(value?.sourceType)||text(value?.file));
const isUsableOfficialWorkbookModule=value=>OFFICIAL_EXPORT_USABLE_STATUSES.has(text(value?.status))&&isOfficialWorkbookModule(value);
const acceptedOfficialModuleStatus=value=>isUsableOfficialWorkbookModule(value)?"completed":text(value?.status);
const capOnlyExportError=value=>/2,?000|触及.*上限|达到.*上限|平台上限|不能视为完整全集/.test(text(value));
const acceptedOfficialModuleError=value=>isUsableOfficialWorkbookModule(value)&&capOnlyExportError(value?.error)?"":text(value?.error);
const completedCollectionMode=value=>text(value).endsWith("-partial")?text(value).slice(0,-8):text(value);

function legacyCappedSourceAssessment(source = {}) {
  const cappedReferences=[],nonCapEntityMissingFields=[];
  const collect=(type,entities,idField)=>{
    for(const entity of entities||[]){
      const id=text(entity?.[idField]),modules=entity?.moduleStatuses||entity?.exports||{},cappedKeys=[];
      for(const [moduleKey,module] of Object.entries(modules)){
        if(text(module?.status)!=="capped"||!isOfficialWorkbookModule(module))continue;
        cappedKeys.push(moduleKey);cappedReferences.push({type,id,moduleKey});
      }
      for(const field of entity?.missingFields||[]){
        const missingField=text(field);
        if(missingField&&!cappedKeys.includes(missingField))nonCapEntityMissingFields.push(`${type}:${id||"unknown"}:${missingField}`);
      }
    }
  };
  collect("product",source.details,"productId");collect("shop",source.shops,"shopId");
  const rootMissingFields=(source.missingFields||[]).map(text).filter(Boolean);
  const capRelatedRootField=field=>capOnlyExportError(field)||cappedReferences.some(reference=>{
    const exact=`${reference.type}:${reference.id}:${reference.moduleKey}`;
    return field===reference.moduleKey||field===exact||field.startsWith(`${exact}.`);
  });
  const nonCapMissingFields=unique([
    ...nonCapEntityMissingFields,
    ...rootMissingFields.filter(field=>!capRelatedRootField(field)),
  ]);
  return {
    count:cappedReferences.length,
    capOnly:cappedReferences.length>0&&nonCapMissingFields.length===0,
    nonCapMissingCount:nonCapMissingFields.length,
    retainedMissingFields:nonCapMissingFields,
  };
}

function researchQualityWithSourceAssessment(quality = {}, assessment = {}) {
  const nonCapMissingCount=number(assessment.nonCapMissingCount);
  if(!nonCapMissingCount||quality.status!=="completed")return quality;
  return {
    ...quality,
    status:"partial",
    issueCount:number(quality.issueCount)+nonCapMissingCount,
    stage:`详情部分完成：${nonCapMissingCount} 个真实缺失字段仍未采集`,
  };
}

function officialMetric(value) {
  if(value===null||value===undefined||text(value)==="")return null;
  const parsed=parseZhengheMetric(value);
  return Number.isFinite(parsed)?parsed:null;
}

function officialShopProductId(row = {}) {
  const explicit=text(workbookValue(row,["商品ID","商品 ID","产品ID","Product ID"],[/商品.*id/i,/产品.*id/i,/product.*id/i]));
  if(explicit)return explicit;
  const url=text(workbookValue(row,["商品链接","商品详情链接","Product URL"],[/商品.*链接/i,/product.*url/i]));
  return url.match(/(?:\/view\/product\/|[?&](?:id|productId)=)(\d{6,})/i)?.[1]||"";
}

function canonicalRowsDigest(rows = []) {
  const canonical=(Array.isArray(rows)?rows:[]).map(row=>Object.fromEntries(Object.keys(row||{}).sort().map(key=>[key,row[key]])));
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function summarizeOfficialShopProductRows(productExport = {}) {
  if(!isUsableOfficialWorkbookModule(productExport))return null;
  const rowsAvailable=productExport.rowsAvailable!==false&&Array.isArray(productExport.rows);
  const sourceRows=rowsAvailable?productExport.rows:[];
  const seen=new Set(),rows=[];
  for(const [index,row] of sourceRows.entries()){
    const productId=officialShopProductId(row);
    const key=productId?`product:${productId}`:`row:${index}`;
    if(seen.has(key))continue;
    seen.add(key);rows.push({row,productId});
  }
  const salesValues=rows.map(({row})=>officialMetric(workbookValue(row,["销量","近30天销量","近 30 天销量","30D Sales"],[/^销量$/,/近\s*30\s*天.*销量/i,/30d.*sales/i])));
  const gmvCnyValues=rows.map(({row})=>officialMetric(workbookValue(row,["销售额(CNY)","销售额（CNY）","GMV(CNY)","GMV（CNY）"],[/(?:销售额|gmv).*cny/i])));
  const hasSales=rows.length===0||salesValues.some(value=>value!==null);
  const hasGmvCny=rows.length===0||gmvCnyValues.some(value=>value!==null);
  const productIds=unique(rows.map(item=>item.productId));
  const productCount=rowsAvailable?rows.length:metric(productExport.rowCount);
  return {
    status:acceptedOfficialModuleStatus(productExport),isComplete:true,
    limitReached:Boolean(productExport.limitReached),rowCount:metric(productExport.rowCount),productCount,
    activeProductCount:rowsAvailable&&hasSales?rows.filter((_,index)=>(salesValues[index]??0)>0).length:null,
    activeProductDefinition:"官方商品表中销量 > 0",
    sales:rowsAvailable&&hasSales?salesValues.reduce((sum,value)=>sum+(value??0),0):null,
    gmvCny:rowsAvailable&&hasGmvCny?Math.round(gmvCnyValues.reduce((sum,value)=>sum+(value??0),0)*100)/100:null,
    productIds:rowsAvailable?productIds:null,
    missingFields:unique([
      !rowsAvailable?"products.rows":"",
      rowsAvailable&&productIds.length<rows.length?"productId":"",
      rowsAvailable&&!hasSales?"sales":"",
      rowsAvailable&&!hasGmvCny?"gmvCny":"",
    ]),
  };
}

function officialShopExportEvidence(exports = {}) {
  return Object.fromEntries(["products","creators","videos","lives"].flatMap(key=>{
    const value=exports?.[key];
    if(!isUsableOfficialWorkbookModule(value))return [];
    const rowsAvailable=value.rowsAvailable!==false&&Array.isArray(value.rows);
    const contentHash=text(value.fileHash||value.sha256)||(rowsAvailable?canonicalRowsDigest(value.rows):createHash("sha256").update(`${text(value.file)}|${number(value.rowCount)}`).digest("hex"));
    return [[key,{status:"completed",sourceType:text(value.sourceType),file:text(value.file),sourceFileName:text(value.sourceFileName),rowCount:metric(value.rowCount),limitReached:Boolean(value.limitReached),isComplete:true,contentHash,collectedAt:text(value.collectedAt),period:text(value.period)}]];
  }));
}

export function officialShopExportSourceVersion(exports = {}) {
  const evidence=officialShopExportEvidence(exports),keys=Object.keys(evidence).sort();
  if(!keys.length)return "";
  // 同一官方 XLSX 被恢复或重试读取时，解析时间会变化，但文件证据没有变化；
  // 新一轮真实导出会生成新的时间戳文件路径，因此仍会建立新的历史快照。
  const stable=keys.map(key=>[key,evidence[key].status,evidence[key].rowCount,evidence[key].limitReached,evidence[key].contentHash,evidence[key].file]);
  return `zhenghe-shop-official-export-v2|${createHash("sha256").update(JSON.stringify(stable)).digest("hex")}`;
}

function stableFastMossId(row = {}, index = 0) {
  const explicit=text(workbookValue(row,["商品ID","商品 ID","Product ID"],[/product.*id/i,/商品.*id/]));
  if (explicit) return explicit;
  const url=text(workbookValue(row,["商品链接","商品详情链接","Product URL"],[/product.*url/i,/商品.*链接/]));
  const urlId=url.match(/(?:product\/|[?&](?:id|productId)=)(\d{6,})/i)?.[1];
  if (urlId) return urlId;
  const identityParts=[
    workbookValue(row,["商品名称","商品标题","Product Name","Title"],[/商品.*(?:名称|标题)/,/product.*name/i,/^title$/i]),
    workbookValue(row,["店铺名称","店铺","Shop Name"],[/店铺.*名称/,/^店铺$/,/shop.*name/i]),
    workbookValue(row,["国家/地区","市场","Country/Region"],[/国家|地区|市场/,/country|region|market/i]),
  ].map(text);
  const identity=identityParts.some(Boolean)?identityParts.join("|"):`empty-row-${index}`;
  return `fastmoss_${createHash("sha256").update(identity).digest("hex").slice(0,24)}`;
}

function fastMossMarketCode(value) {
  const label=text(value);
  const aliases={美国:"US",印尼:"ID",印度尼西亚:"ID",英国:"UK",菲律宾:"PH",泰国:"TH",马来西亚:"MY",越南:"VN",新加坡:"SG",墨西哥:"MX",巴西:"BR",日本:"JP",全球:"GLOBAL",全部:"GLOBAL"};
  return aliases[label] || Object.entries(MARKET_LABELS).find(([,marketLabel])=>marketLabel===label)?.[0] || label.toUpperCase();
}

const FASTMOSS_MARKET_CURRENCIES=Object.freeze({US:"USD",ID:"IDR",UK:"GBP",PH:"PHP",TH:"THB",MY:"MYR",VN:"VND",SG:"SGD",MX:"MXN",BR:"BRL",JP:"JPY"});
function fastMossCurrencyCode(explicitValue="",marketCode="",...rawValues){
  const explicit=text(explicitValue).toUpperCase().replace(/[^A-Z]/g,"");
  if(/^[A-Z]{3}$/.test(explicit))return explicit;
  const raw=rawValues.map(text).find(Boolean)||"";
  if(/^RM/i.test(raw))return "MYR";
  if(/^Rp/i.test(raw))return "IDR";
  if(/^R\$/i.test(raw))return "BRL";
  if(/^S\$/i.test(raw))return "SGD";
  if(/^US\$/i.test(raw))return "USD";
  if(/^₱/.test(raw))return "PHP";
  if(/^฿/.test(raw))return "THB";
  if(/^₫/.test(raw)||/đ/i.test(raw))return "VND";
  if(/^£/.test(raw))return "GBP";
  if(/^€/.test(raw))return "EUR";
  return FASTMOSS_MARKET_CURRENCIES[text(marketCode).toUpperCase()]||"";
}

function normalizedFastMossRollingPeriod(value="") {
  const raw=text(value);
  if(!raw)return "";
  const compact=raw.replace(/\s+/g,"").toLowerCase();
  const direct=compact.match(/^(?:recent|last)?(\d+)(?:d|day|days)?$/i);
  const chinese=compact.match(/(?:近|最近)(\d+)(?:天|日)/);
  const english=raw.match(/\b(\d+)\s*(?:d|day|days)\b/i);
  const days=Number(chinese?.[1]||english?.[1]||direct?.[1]||0);
  return days>0?`recent${days}`:"";
}

function fastMossOfficialPeriodMetadata(headers=[],rows=[],executorEvidence=null,{workbookHeaders=headers,workbookRows=rows}={}) {
  const metricHeaders=(headers||[]).map(text).filter(header=>/(?:销量|销售额|gmv|sales|revenue)/i.test(header));
  const headerPeriods=unique(metricHeaders.map(normalizedFastMossRollingPeriod).filter(Boolean));
  const periodKeys=(workbookHeaders||[]).filter(header=>/^(?:统计周期|数据周期|时间周期|period|data period)$/i.test(text(header)));
  const rangeKeys=(workbookHeaders||[]).filter(header=>/^(?:统计日期|数据日期|日期范围|统计区间|date range|date period)$/i.test(text(header)));
  const workbookPeriodValues=unique((workbookRows||[]).flatMap(row=>periodKeys.map(key=>text(row?.[key]))).filter(Boolean));
  const workbookPeriods=unique(workbookPeriodValues.map(normalizedFastMossRollingPeriod).filter(Boolean));
  const dateRangePattern=/20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}\s*(?:~|～|至|—|–|-{2,})\s*20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/;
  const workbookDateRanges=unique([
    ...(workbookRows||[]).flatMap(row=>rangeKeys.map(key=>text(row?.[key]))),
    ...workbookPeriodValues,
    ...(workbookHeaders||[]).map(text),
  ].filter(value=>dateRangePattern.test(value)).map(value=>value.match(dateRangePattern)?.[0]||"").filter(Boolean));
  const verifiedExecutor=executorEvidence?.status==="verified"&&executorEvidence?.source==="fastmoss_browser_filter_verification"
    ? normalizedFastMossRollingPeriod(executorEvidence.snapshotPeriod||executorEvidence.period)
    : "";
  const periodCandidates=unique([...headerPeriods,...workbookPeriods,...(verifiedExecutor?[verifiedExecutor]:[])]);
  let periodMetadataError="";
  if(periodCandidates.length>1)periodMetadataError="period_metadata_conflict";
  else if(workbookDateRanges.length>1)periodMetadataError="date_range_conflict";
  else if(!periodCandidates.length&&!workbookDateRanges.length)periodMetadataError="period_metadata_missing";
  const snapshotPeriod=periodMetadataError?"":(periodCandidates[0]||"");
  const snapshotDateRange=periodMetadataError?"":(workbookDateRanges[0]||"");
  const sources=unique([
    headerPeriods.length?"official_xlsx_metric_header":"",
    workbookPeriods.length||workbookDateRanges.length?"official_xlsx_period_field":"",
    verifiedExecutor?"fastmoss_browser_filter_verification":"",
  ]);
  return {
    status:periodMetadataError?"not_verified":"verified",
    snapshotPeriod,
    snapshotDateRange,
    periodMetadataError,
    sources,
    metricHeaders,
    periodFieldHeaders:unique([...periodKeys,...rangeKeys]),
  };
}

function verifiedFastMossExecutorPeriodEvidence(result={}) {
  const applied=Array.isArray(result.appliedFilters)?result.appliedFilters.map(text):[];
  const period=applied.some(item=>/^周期=近\s*7\s*(?:天|日)$/.test(item))?"recent7":"";
  if(!period||result.status!=="downloaded"||result.collectionMode!=="fastmoss_workbook_export"||result.sourceType!=="fastmoss_product_search_workbook"||Number(result.officialExportClicks)!==1)return null;
  return {status:"verified",source:"fastmoss_browser_filter_verification",snapshotPeriod:period,appliedFilters:applied};
}

export function parseFastMossProductExport(result = {}) {
  if (result.collectionMode !== "fastmoss_workbook_export" || result.sourceType !== "fastmoss_product_search_workbook") throw new Error("FastMoss 商品监控只接受图搜同款后的官方商品总表");
  if (Number(result.officialExportClicks) !== 1) throw new Error("FastMoss 商品表不是由单次官方导出生成，已停止导入");
  if (!result.downloadPath) throw new Error("FastMoss 官方导出文件路径缺失");
  const workbook=XLSX.readFile(result.downloadPath,{cellDates:true});
  const parseRows=(rows=[])=>rows.map((row,index)=>{
    const name=text(workbookValue(row,["商品名称","商品标题","Product Name","Title"],[/商品.*(?:名称|标题)/,/product.*name/i,/^title$/i]));
    const shop=text(workbookValue(row,["店铺名称","店铺","Shop Name"],[/店铺.*名称/,/^店铺$/,/shop.*name/i]));
    const shopId=text(workbookValue(row,["店铺ID","店铺 ID","Shop ID"],[/店铺.*id/i,/shop.*id/i]));
    const marketRaw=text(workbookValue(row,["国家/地区","市场","Country/Region","Market"],[/国家|地区|市场/,/country|region|market/i]));
    const priceRaw=text(workbookValue(row,["售价","商品售价","价格","Price"],[/售价|价格/,/^price$/i]));
    const salesRaw=text(workbookValue(row,["近7天销量","7天销量","近 7 天销量","7D Sales"],[/近\s*7\s*天.*销量|7d.*sales/i]));
    const gmvRaw=text(workbookValue(row,["近7天GMV","7天GMV","近 7 天 GMV","7D GMV"],[/近\s*7\s*天.*gmv|7d.*gmv/i]));
    const totalSalesRaw=text(workbookValue(row,["总销量","累计销量","Total Sales"],[/总销量|累计销量|total.*sales/i]));
    const productUrl=text(workbookValue(row,["商品链接","商品详情链接","Product URL"],[/商品.*链接/,/product.*url/i]));
    const marketCode=fastMossMarketCode(marketRaw);
    const explicitCurrency=workbookValue(row,["币种","货币","Currency"],[/^币种$|^货币$/,/currency/i]);
    const currency=fastMossCurrencyCode(explicitCurrency,marketCode,priceRaw,gmvRaw);
    const priceValue=priceRaw ? parseZhengheMetric(priceRaw) : null;
    const gmvValue=gmvRaw ? parseZhengheMetric(gmvRaw) : null;
    return {
      id:stableFastMossId(row,index),
      name,
      imageUrl:text(workbookValue(row,["商品图片","商品主图","图片","Image"],[/商品.*(?:图片|主图)/,/^图片$/,/image/i])),
      category:text(workbookValue(row,["商品类目","类目","Category"],[/商品.*类目/,/^类目$/,/category/i])),
      shop,
      shopId,
      marketCode,
      market:marketRaw,
      currency,
      gmvCurrency:currency,
      price:priceValue,
      priceValue,
      priceUsd:currency==="USD"?priceValue:null,
      priceRaw,
      sales:salesRaw ? parseZhengheMetric(salesRaw) : null,
      salesRaw,
      gmv:gmvValue,
      gmvValue,
      gmvUsd:currency==="USD"?gmvValue:null,
      gmvRaw,
      totalSales:totalSalesRaw ? parseZhengheMetric(totalSalesRaw) : null,
      totalSalesRaw,
      relatedCreators:(value=>/\d/.test(text(value))?parseZhengheMetric(value):null)(workbookValue(row,["关联达人数","带货达人数","达人数量"],[/达人.*(?:数|量)/])),
      relatedVideos:(value=>/\d/.test(text(value))?parseZhengheMetric(value):null)(workbookValue(row,["关联视频数","带货视频数","视频数量"],[/视频.*(?:数|量)/])),
      relatedLives:(value=>/\d/.test(text(value))?parseZhengheMetric(value):null)(workbookValue(row,["关联直播数","带货直播数","直播数量"],[/直播.*(?:数|量)/])),
      commissionRate:(value=>/\d/.test(text(value))?parseZhengheMetric(value):null)(workbookValue(row,["佣金比例","佣金率","Commission Rate"],[/佣金/,/commission/i])),
      commissionRaw:text(workbookValue(row,["佣金比例","佣金率","Commission Rate"],[/佣金/,/commission/i])),
      listedAt:text(workbookValue(row,["上架时间","发布时间","Listed At"],[/上架.*时间|发布.*时间/,/listed/i])),
      shopType:text(workbookValue(row,["店铺类型","Shop Type"],[/店铺.*类型/,/shop.*type/i])),
      productUrl,
      source:"FastMoss 官网官方导出",
    };
  }).filter(product=>product.name&&product.shop);
  const sheets=workbook.SheetNames.map((sheetName,index)=>{
    const sheet=workbook.Sheets[sheetName];
    const rows=sheet?XLSX.utils.sheet_to_json(sheet,{defval:""}):[];
    const headers=unique(rows.flatMap(row=>Object.keys(row||{})));
    const products=parseRows(rows);
    return {sheetName,index,rows,headers,products};
  });
  const selected=[...sheets].sort((left,right)=>right.products.length-left.products.length||right.rows.length-left.rows.length||left.index-right.index)[0];
  if (!selected?.rows.length) {
    const names=workbook.SheetNames.length?workbook.SheetNames.join("、"):"未检测到工作表";
    throw new Error(`FastMoss 官方商品表没有数据行；工作表：${names}`);
  }
  if (!selected.products.length) {
    const detected=sheets.map(sheet=>`${sheet.sheetName}[${sheet.headers.join("、")||"无表头"}]`).join("；");
    throw new Error(`FastMoss 官方商品表缺少可识别的商品名称或店铺字段；工作表与表头：${detected||"未检测到"}；原始文件已保留，未使用页面数据补位`);
  }
  const periodMetadata=fastMossOfficialPeriodMetadata(selected.headers,selected.rows,result.executorPeriodEvidence,{
    workbookHeaders:unique(sheets.flatMap(sheet=>sheet.headers)),
    workbookRows:sheets.flatMap(sheet=>sheet.rows),
  });
  const products=selected.products.map(product=>({
    ...product,
    snapshotPeriod:periodMetadata.snapshotPeriod,
    snapshotDateRange:periodMetadata.snapshotDateRange,
    periodMetadataError:periodMetadata.periodMetadataError,
  }));
  return { products, rows:selected.rows, headers:selected.headers, sheetName:selected.sheetName,periodMetadata };
}

async function inspectCurrentOfficialProductExport(provider,filePath,{executorPeriodEvidence=null}={}) {
  const resolvedFile=path.resolve(text(filePath));
  if(!text(filePath)||!/\.xlsx?$/i.test(resolvedFile))throw new Error("官方商品表文件路径无效");
  const buffer=await readFile(resolvedFile),fileHash=createHash("sha256").update(buffer).digest("hex");
  if(provider==="fastmoss"){
    const parsed=parseFastMossProductExport({collectionMode:"fastmoss_workbook_export",sourceType:"fastmoss_product_search_workbook",officialExportClicks:1,downloadPath:resolvedFile,executorPeriodEvidence});
    return {sourceFile:resolvedFile,fileHash,rowCount:parsed.rows.length,productCount:parsed.products.length,periodMetadata:parsed.periodMetadata};
  }
  if(provider!=="zhenghe")throw new Error("官方商品表 provider 无效");
  const workbook=XLSX.read(buffer,{type:"buffer",cellDates:false});
  const rows=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{defval:"",raw:false}));
  const products=parseZhengheProductExportRows(rows);
  if(!rows.length||!products.length)throw new Error("郑和官方导出文件为空或未识别到商品表头");
  return {sourceFile:resolvedFile,fileHash,rowCount:rows.length,productCount:products.length};
}

export function recoverInterruptedProductCollection(monitor, recoveredAt=now()) {
  if(monitor?.status!=="running"&&monitor?.lastCollection?.status!=="running") return false;
  const error="服务重启导致上次本机官方导出任务中断，可重新加入队列";
  monitor.status="failed";
  monitor.error=error;
  monitor.updatedAt=recoveredAt;
  monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode,new Date(recoveredAt));
  monitor.lastCollection={...(monitor.lastCollection||{}),status:"failed",failedAt:recoveredAt,stage:"上次实时采集因服务中断",error};
  return true;
}

export function nextProductMonitorRunAt(scheduleMode="daily",after=new Date()) {
  const mode=SCHEDULE_MODES.has(scheduleMode)?scheduleMode:"daily",base=new Date(after),candidate=new Date(after);
  candidate.setHours(2,0,0,0);
  if(mode==="daily") {
    if(candidate<=base) candidate.setDate(candidate.getDate()+1);
  } else if(mode==="weekly") {
    const days=(1-candidate.getDay()+7)%7;
    candidate.setDate(candidate.getDate()+days);
    if(candidate<=base) candidate.setDate(candidate.getDate()+7);
  } else {
    candidate.setDate(2);
    if(candidate<=base) candidate.setMonth(candidate.getMonth()+1,2);
  }
  return candidate.toISOString();
}
const MATCH_STOPWORDS = new Set([
  "a","an","and","the","for","from","with","into","of","to","in","on","by","or","set","kit","pack","pcs","piece","pieces","new","best","seller","official","shop","store","product","products","home","supplies","tool","tools","easy","stainless","steel","portable","multi","all",
  "商品","产品","套装","组合","工具","家居","用品","官方","旗舰店","专卖店",
]);
const SEMANTIC_GROUPS = [
  ["mop","mops","拖把","拖布","地拖","拖地"],
  ["bucket","buckets","pail","水桶","桶"],
  ["wringer","wring","spin","rotating","甩干","脱水","旋转"],
  ["earbud","earbuds","earphone","earphones","headphone","headphones","headset","earplug","earplugs","耳机"],
  ["serum","essence","精华","精华液"],
  ["brush","brushes","刷子","化妆刷"],
  ["perfume","fragrance","cologne","香水"],
  ["cup","bottle","tumbler","水杯","杯子"],
  ["washer","pressure","sprayer","watergun","清洗机","洗车机","水枪","高压"],
];

const matchTokens = value => unique(tokens(value).filter(token => !MATCH_STOPWORDS.has(token) && !/^\d+$/.test(token)));
const semanticGroup = token => SEMANTIC_GROUPS.find(group => group.includes(token));
const categoryFamily = value => {
  const input=text(value).toLowerCase();
  if(/美妆|个护|beauty|personal care|skin|hair/.test(input)) return "beauty";
  if(/家居|家装|清洁|home|household|cleaning|kitchen/.test(input)) return "home";
  if(/手机|数码|电子|electronic|phone|computer/.test(input)) return "electronics";
  if(/服装|女装|男装|鞋|fashion|apparel|clothing/.test(input)) return "fashion";
  if(/宠物|pet/.test(input)) return "pet";
  if(/母婴|baby|kids/.test(input)) return "baby";
  if(/运动|户外|sports|outdoor/.test(input)) return "sports";
  return "";
};
const categoryMatches = (candidate, wanted) => {
  const target=text(wanted).toLowerCase(), value=text(candidate).toLowerCase();
  if(!target) return true;
  if(!value) return false;
  const root=target.split(/\s*(?:>|›|／|\/|-|—)\s*/)[0];
  if(root && value.includes(root)) return true;
  const targetFamily=categoryFamily(target), candidateFamily=categoryFamily(value);
  return Boolean(targetFamily && candidateFamily && targetFamily===candidateFamily);
};

export function productMatchProfile(value, monitor) {
  const raw=text(value).toLowerCase();
  const haystack=new Set(matchTokens(raw));
  const nameWanted=matchTokens(`${monitor.product.name} ${monitor.product.brand}`);
  const keywordWanted=matchTokens(monitor.product.keywords);
  const coreWanted=unique([...nameWanted,...keywordWanted]);
  const categoryWanted=matchTokens(monitor.product.category);
  const matchTerm=token => {
    if(haystack.has(token)) return "exact";
    const group=semanticGroup(token);
    if(group?.some(term=>haystack.has(term)||raw.includes(term))) return "semantic";
    if(token.length>=5&&[...haystack].some(item=>item.length>=5&&(item.startsWith(token)||token.startsWith(item)))) return "partial";
    return "";
  };
  const matchedTerms=coreWanted.map(term=>({term,mode:matchTerm(term)})).filter(item=>item.mode);
  const matchedNames=matchedTerms.filter(item=>nameWanted.includes(item.term));
  const matchedCategories=categoryWanted.map(term=>({term,mode:matchTerm(term)})).filter(item=>item.mode);
  const sameFamily=Boolean(categoryFamily(monitor.product.category)&&categoryFamily(monitor.product.category)===categoryFamily(value));
  const score=matchedTerms.reduce((sum,item)=>sum+(item.mode==="partial"?4:10),0)+matchedCategories.length*2+(sameFamily?3:0);
  const strong=matchedNames.length>=2||matchedTerms.length>=3||(matchedNames.length>=1&&(matchedTerms.length>=2||sameFamily));
  const related=!strong&&matchedTerms.length>=1;
  return { score, matchTier:strong?"strong":related?"related":"weak", matchedTerms:matchedTerms.map(item=>item.term), sameFamily, autoSelectable:strong };
}

const alive = pid => { try { if(!Number.isInteger(pid)||pid<1)return false; process.kill(pid,0); return true; } catch { return false; } };
async function acquireZhengheLock(monitorId) {
  const deadline=Date.now()+zhengheBrowserQueueTimeoutMs();
  while(Date.now()<deadline){
    try {
      await mkdir(zhengheLockDir);
      await writeJsonAtomic(path.join(zhengheLockDir,"owner.json"),{pid:process.pid,taskId:`product-monitor:${monitorId}`,acquiredAt:now()});
      return;
    } catch(error) {
      if(error.code!=="EEXIST") throw error;
      let owner={}; try{owner=JSON.parse(await readFile(path.join(zhengheLockDir,"owner.json"),"utf8"));}catch{}
      if(!alive(Number(owner.pid))){await rm(zhengheLockDir,{recursive:true,force:true});continue;}
      await new Promise(resolve=>setTimeout(resolve,1_500));
    }
  }
  throw new Error("郑和浏览器正在执行其他采集任务，请稍后重新扫描");
}
async function releaseZhengheLock(monitorId) {
  let owner={}; try{owner=JSON.parse(await readFile(path.join(zhengheLockDir,"owner.json"),"utf8"));}catch{}
  if(owner.taskId===`product-monitor:${monitorId}`) await rm(zhengheLockDir,{recursive:true,force:true});
}

let monitorStoreRevision=Date.now();
export const productMonitorRevision=()=>String(monitorStoreRevision);
function save() {
  const operation=productMonitorSaveQueue.catch(()=>{}).then(async()=>{await mkdir(dataDir,{recursive:true});await writeJsonAtomic(file,monitors);monitorStoreRevision+=1;});
  productMonitorSaveQueue=operation.then(()=>undefined,()=>undefined);
  return operation;
}

// Serialize external analysis persistence with normal store saves. Never run
// startup recovery while a collection is active; merge analysis fields only.
export async function repairReportPresentation(monitorId,module,{markdown,inputFingerprint}) {
  const monitor=readProductMonitor(monitorId),analysis=monitor?.codexModuleAnalyses?.[module];
  if(!analysis||analysis.inputFingerprint!==inputFingerprint)throw Object.assign(new Error("报告已变化，不能应用旧展示"),{status:409});
  if(typeof markdown!=="string"||!markdown.trim()||markdown.length>200000)throw Object.assign(new Error("展示内容无效"),{status:400});
  monitor.reportPresentations||={};
  monitor.reportPresentations[module]={markdown,inputFingerprint,generatedAt:analysis.generatedAt,updatedAt:now()};
  await save();return {ok:true};
}

export async function repairPriorityShopMapping(monitorId) {
  const monitor=readProductMonitor(monitorId);
  const analysis=monitor?.codexModuleAnalyses?.snapshot_screening;
  if(!analysis?.raw_report)throw new Error("没有可恢复的分析原文");
  const {parseUnifiedPriorityShops}=await import('./chatgpt-web-business-analysis.mjs');
  const {buildCodexMonitoringAnalysisRequest}=await import('./codex-monitoring-analysis.mjs');
  const shops=parseUnifiedPriorityShops(analysis.raw_report,buildCodexMonitoringAnalysisRequest(monitor,'snapshot_screening'));
  analysis.priority_shops=shops;
  if(analysis.competitor_shop_monitoring)analysis.competitor_shop_monitoring.priority_stores=shops;
  // 只重建操作对象映射，不更新旧报告的输入指纹、生成时间或有效性。
  await save();
  return {shops};
}

export function commitProductMonitorAnalysis(monitorId,writeAnalysis) {
  const operation=productMonitorSaveQueue.catch(()=>{}).then(async()=>{
    await mkdir(dataDir,{recursive:true});
    await writeJsonAtomic(file,monitors);
    let result;
    try {result=await writeAnalysis();}
    finally {
      const stored=JSON.parse(await readFile(file,'utf8')).find(row=>row.id===monitorId);
      const live=monitors.find(row=>row.id===monitorId);
      if(stored&&live){
        for(const key of ['codexAnalysis','codexAnalysisHistoryRefs','codexModuleAnalyses','codexModuleAnalysisHistoryRefs','codexModuleAnalysisInputs']){
          if(Object.hasOwn(stored,key))live[key]=stored[key];
        }
        refreshSummary(live);
      }
      await writeJsonAtomic(file,monitors);
      monitorStoreRevision+=1;
    }
    return result;
  });
  productMonitorSaveQueue=operation.then(()=>undefined,()=>undefined);
  return operation;
}

export function normalizeResearchDetails(details = []) {
  return (Array.isArray(details) ? details : []).map(detail => {
    const firstVideo=(detail.videos||[])[0]||{},firstCreator=(detail.creators||[])[0]||{};
    const moduleRows={creators:(detail.creators||[]).length,videos:(detail.videos||[]).length,lives:(detail.lives||[]).length,reviews:(detail.reviews||[]).length};
    const moduleStatuses=Object.fromEntries(Object.keys(moduleRows).map(key=>{
      const exported=normalizeOfficialAvailability(detail.moduleStatuses?.[key]||detail.exports?.[key]);
      if(exported?.status==="failed")return [key,{...exported,rowCount:null,file:"",rows:[],rowsAvailable:false,isComplete:false,terminal:false}];
      if(text(exported?.status)==="unavailable")return [key,{...exported,status:"unavailable",sourceType:text(exported.sourceType)||"official_export_unavailable",rowCount:null,file:"",sourceFileName:text(exported.sourceFileName),rows:[],rowsAvailable:false,isComplete:false,terminal:true,error:text(exported.error)||`${key} 官网暂无可导出数据`}];
      const rowCount=exported?.rowCount??exported?.rows?.length??moduleRows[key],sourceType=text(exported?.sourceType);
      const limitReached=Boolean(exported?.limitReached||(/xlsx|export/i.test(sourceType)&&Number(rowCount)>=2000));
      const officialFile=Boolean(exported?.file)&&/xlsx|workbook|official_export/i.test(sourceType||text(exported?.file));
      const rows=Array.isArray(exported?.rows)?exported.rows:Array.isArray(detail[key])?detail[key]:[];
      const rowsAvailable=Array.isArray(exported?.rows)||Array.isArray(detail[key]);
      if(exported?.status&&officialFile){
        const accepted=OFFICIAL_EXPORT_USABLE_STATUSES.has(text(exported.status)),status=accepted?"completed":text(exported.status);
        return [key,{...exported,status,rowCount,rows:accepted?rows:[],rowsAvailable:accepted&&rowsAvailable,isComplete:accepted?true:exported.isComplete,limitReached:Boolean(exported.limitReached||limitReached),error:accepted?acceptedOfficialModuleError(exported):text(exported.error)}];
      }
      if(exported?.file)return [key,{...exported,status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount,file:text(exported.file),sourceFileName:text(exported.sourceFileName),rows,rowsAvailable,isComplete:true,limitReached,error:""}];
      return [key,{status:"missing",sourceType:"not_collected",rowCount:0,file:"",sourceFileName:"",rows:[],rowsAvailable:false,isComplete:false,error:`${key} 未取得郑和官方导出文件；非导出数据已忽略`}];
    }));
    const missingFields=Object.entries(moduleStatuses).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    const resolvedStatus=detail.status==="failed"?"failed":missingFields.length?"partial":"completed";
    const sourceId=text(detail.sourceId||detail.zhengheProductId||detail.productId||firstVideo.productId||firstCreator.productId);
    const objectId=text(detail.objectId||detail.monitorObjectId||detail.qualifiedObjectId)||sourceId;
    return {
      productId:objectId,objectType:text(detail.objectType)||"product",objectId,monitorObjectId:objectId,
      sourceId,sourceMarket:text(detail.sourceMarket||detail.market||detail.marketCode),market:text(detail.market||detail.sourceMarket),marketCode:text(detail.marketCode||detail.sourceMarket),
      idempotencyKey:text(detail.idempotencyKey),researchSourceType:text(detail.researchSourceType||detail.sourceType),researchCollectionMode:text(detail.researchCollectionMode||detail.collectionMode),researchSchemaVersion:text(detail.researchSchemaVersion||detail.schemaVersion),verified:detail.verified===true,
      productTitle:text(firstVideo.productTitle||firstCreator.productTitle),
      sourceUrl:text(detail.sourceUrl||firstVideo.sourceUrl||firstCreator.sourceUrl),
      capturedAt:text(detail.capturedAt),status:resolvedStatus,error:resolvedStatus==="completed"&&capOnlyExportError(detail.error)?"":text(detail.error),collectionMode:resolvedStatus==="completed"?completedCollectionMode(detail.collectionMode):text(detail.collectionMode),overview:detail.overview||{},shop:detail.shop||{},
      moduleStatuses,exports:moduleStatuses,missingFields,
      videos:(OFFICIAL_EXPORT_USABLE_STATUSES.has(moduleStatuses.videos?.status)?(Array.isArray(detail.videos)&&detail.videos.length?detail.videos:moduleStatuses.videos?.rows||[]):[]).map(item=>({
        productId:text(item.productId),videoId:text(item.videoId),title:text(item.title),creator:text(item.creator),country:text(item.country),
        videoUrl:text(item.videoUrl),analysisUrl:text(item.analysisUrl),imageUrl:text(item.imageUrl),publishedAt:text(item.publishedAt),
        durationSeconds:number(item.durationSeconds),sales:number(item.sales),salesRaw:text(item.salesRaw),gmv:number(item.gmv),gmvRaw:text(item.gmvRaw),
        views:number(item.views),viewsRaw:text(item.viewsRaw),engagementRateRaw:text(item.engagementRateRaw),likes:number(item.likes),comments:number(item.comments),shares:number(item.shares)
      })),
      creators:(OFFICIAL_EXPORT_USABLE_STATUSES.has(moduleStatuses.creators?.status)?(Array.isArray(detail.creators)&&detail.creators.length?detail.creators:moduleStatuses.creators?.rows||[]):[]).map(item=>({
        productId:text(item.productId),creatorId:text(item.creatorId),nickname:text(item.nickname),profileUrl:text(item.profileUrl),country:text(item.country),imageUrl:text(item.imageUrl),
        sales:number(item.sales),salesRaw:text(item.salesRaw),gmv:number(item.gmv),gmvRaw:text(item.gmvRaw),followers:number(item.followers),followersRaw:text(item.followersRaw),
        videos:number(item.videos),videosRaw:text(item.videosRaw),lives:number(item.lives),livesRaw:text(item.livesRaw)
      })),
      lives:(OFFICIAL_EXPORT_USABLE_STATUSES.has(moduleStatuses.lives?.status)?(Array.isArray(detail.lives)&&detail.lives.length?detail.lives:moduleStatuses.lives?.rows||[]):[]).map(({raw,...item})=>item),reviews:(OFFICIAL_EXPORT_USABLE_STATUSES.has(moduleStatuses.reviews?.status)?(Array.isArray(detail.reviews)&&detail.reviews.length?detail.reviews:moduleStatuses.reviews?.rows||[]):[]).map(({raw,...item})=>item)
    };
  });
}

export function normalizeResearchShops(shops = []) {
  return (Array.isArray(shops) ? shops : []).map(shop=>{
    const keys=["products","creators","videos","lives"];
    const exports=Object.fromEntries(keys.map(key=>{
      const value=normalizeOfficialAvailability(shop.moduleStatuses?.[key]||shop.exports?.[key]);
      if(value?.status==="failed")return [key,{...value,rowCount:null,file:"",rows:[],rowsAvailable:false,isComplete:false,terminal:false}];
      if(!value)return [key,{status:"missing",sourceType:"not_collected",rowCount:0,file:"",sourceFileName:"",rows:[],rowsAvailable:false,isComplete:false,error:`${key} 未采集`}];
      if(text(value.status)==="unavailable")return [key,{...value,status:"unavailable",sourceType:text(value.sourceType)||"official_export_unavailable",rowCount:null,file:"",sourceFileName:text(value.sourceFileName),rows:[],rowsAvailable:false,isComplete:false,terminal:true,error:text(value.error)||`${key} 官网暂无可导出数据`}];
      const rowCount=value.rowCount===null||value.rowCount===undefined?0:number(value.rowCount),sourceType=text(value.sourceType),limitReached=Boolean(value.limitReached||(/xlsx|export/i.test(sourceType)&&rowCount>=2000)),rawStatus=text(value.status)||(value.file?"completed":"failed");
      if(!value.file||!/xlsx|workbook|official_export/i.test(sourceType||text(value.file)))return [key,{status:"missing",sourceType:"not_collected",rowCount:0,file:"",sourceFileName:"",rows:[],rowsAvailable:false,isComplete:false,error:`${key} 未取得郑和官方导出文件；非导出数据已忽略`}];
      const accepted=OFFICIAL_EXPORT_USABLE_STATUSES.has(rawStatus),status=accepted?"completed":rawStatus,rows=Array.isArray(value.rows)?value.rows:Array.isArray(shop[key])?shop[key]:[],rowsAvailable=Array.isArray(value.rows)||Array.isArray(shop[key]);
      return [key,{...value,status,sourceType:text(value.sourceType)||(value.file?"zhenghe_shop_xlsx":"not_collected"),file:text(value.file),sourceFileName:text(value.sourceFileName),rowCount,rows:accepted?rows:[],rowsAvailable:accepted&&rowsAvailable,isComplete:accepted?true:value.isComplete,limitReached,error:accepted?acceptedOfficialModuleError(value):text(value.error)}];
    }));
    const missingFields=Object.entries(exports).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    const resolvedStatus=shop.status==="failed"?"failed":missingFields.length?"partial":"completed";
    const sourceId=text(shop.sourceId||shop.zhengheShopId||shop.shopId||shop.overview?.shopId);
    const objectId=text(shop.objectId||shop.monitorObjectId||shop.qualifiedObjectId)||sourceId;
    return {
      shopId:objectId,objectType:text(shop.objectType)||"shop",objectId,monitorObjectId:objectId,
      sourceId,sourceMarket:text(shop.sourceMarket||shop.market||shop.marketCode||shop.overview?.market),market:text(shop.market||shop.sourceMarket||shop.overview?.market),marketCode:text(shop.marketCode||shop.sourceMarket),
      idempotencyKey:text(shop.idempotencyKey),researchSourceType:text(shop.researchSourceType||shop.sourceType),researchCollectionMode:text(shop.researchCollectionMode||shop.collectionMode),researchSchemaVersion:text(shop.researchSchemaVersion||shop.schemaVersion),verified:shop.verified===true,
      name:text(shop.name),logoUrl:text(shop.logoUrl),detailUrl:text(shop.detailUrl||shop.sourceUrl),
      sourceUrl:text(shop.sourceUrl),capturedAt:text(shop.capturedAt),status:resolvedStatus,error:resolvedStatus==="completed"&&capOnlyExportError(shop.error)?"":text(shop.error),
      collectionMode:resolvedStatus==="completed"?completedCollectionMode(shop.collectionMode):text(shop.collectionMode),overview:shop.overview||{},exports,moduleStatuses:exports,missingFields,
      products:OFFICIAL_EXPORT_USABLE_STATUSES.has(exports.products?.status)?exports.products.rows:[],creators:OFFICIAL_EXPORT_USABLE_STATUSES.has(exports.creators?.status)?exports.creators.rows:[],videos:OFFICIAL_EXPORT_USABLE_STATUSES.has(exports.videos?.status)?exports.videos.rows:[],lives:OFFICIAL_EXPORT_USABLE_STATUSES.has(exports.lives?.status)?exports.lives.rows:[],
    };
  });
}

function normalizeOfficialAvailability(value) {
  if(value?.status==="unavailable"&&/未触发 XLSX 下载|官方导出失败|timeout/i.test(text(value.error)))return {...value,status:"failed",terminal:false,sourceType:"zhenghe_official_export_failed"};
  return value;
}

export async function resolvePriorityShopSources(id,selectedShopIds=null) {
  const monitor=readProductMonitor(id);if(!monitor)throw new Error("商品档案不存在");
  const priorities=(monitor.codexModuleAnalyses?.snapshot_screening?.priority_shops||[]).filter(shop=>!selectedShopIds||selectedShopIds.includes(text(shop.shop_id)));
  if(!priorities.length)return {monitor,failures:[]};
  await acquireZhengheLock(id);
  let browser;const failures=[];
  try{
    const {chromium}=await import("playwright-core");
    const {ensureZhengheIdentityBrowser}=await import("./zhenghe-script-runner.mjs");
    for(const shop of priorities){
      const objectId=text(shop.shop_id);
      if(!(monitor.monitoredShopIds||[]).includes(objectId))continue;
      const candidates=(monitor.candidateProducts||[]).filter(p=>p.sourceProvider==="zhenghe"&&text(p.shop).toLowerCase()===text(shop.name).toLowerCase()&&(monitor.monitoredProductIds||[]).includes(text(p.id)));
      const markets=unique(candidates.map(p=>text(p.market)));
      if(!candidates.length||markets.length!==1){failures.push(`${shop.name}：无法唯一关联同市场郑和商品`);continue;}
      const market=markets[0];
      const previous=(monitor.zhengheSourceMappings?.shops||[]).find(m=>m.objectId===objectId&&m.market===market&&m.sourceId);
      if(previous)continue;
      if(!browser)browser=await chromium.connectOverCDP(await ensureZhengheIdentityBrowser());
      const page=await browser.contexts()[0].newPage();
      try{
        const product=candidates[0],url=new URL(product.productUrl);
        if(url.hostname!=="tk.zhenghedata.com"||url.pathname!=="/product/search/detail"||url.searchParams.get("id")!==text(product.id))throw new Error("商品详情地址不匹配");
        await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:30000});
        const pageText=await page.locator('body').innerText();
        if(/验证码|手机号登录|扫码登录|注册 \/ 登录/.test(pageText)&&!/商品概览/.test(pageText))throw new Error("郑和登录或验证码需要人工处理");
        const links=page.locator('a[href*="/shop/search/detail"]');
        await links.first().waitFor({state:"attached",timeout:20000});
        const rows=await links.evaluateAll(nodes=>nodes.map(n=>({name:(n.textContent||"").trim(),href:n.href})));
        const matched=rows.filter(r=>r.name.toLowerCase()===text(shop.name).toLowerCase());
        const valid=(matched.length?matched:rows).flatMap(r=>{try{const u=new URL(r.href);return u.hostname==="tk.zhenghedata.com"&&u.pathname==="/shop/search/detail"&&/^\d+$/.test(u.searchParams.get("id")||"")?[u.searchParams.get("id")]:[];}catch{return [];}});
        const ids=unique(valid);if(ids.length!==1)throw new Error("店铺导航不唯一，未保存映射");
        monitor.zhengheSourceMappings={...monitor.zhengheSourceMappings,shops:[...(monitor.zhengheSourceMappings?.shops||[]),{objectType:"shop",objectId,provider:"zhenghe",sourceId:ids[0],market,source:"zhenghe_product_shop_navigation",sourceUrl:url.href,verifiedAt:now()}]};
      }catch(error){failures.push(`${shop.name}：${error.message}`);}finally{await page.close().catch(()=>{});}
    }
    refreshFastMossTwoStageDecision(monitor);await save();
    return {monitor,failures};
  }finally{if(browser)await browser.close().catch(()=>{});await releaseZhengheLock(id);}
}

function qualifiedZhengheDetailTargets(monitor = {}) {
  const decision=buildFastMossTwoStageMonitoringDecision(monitor,{detailResearch:null});
  return (decision.stageOne?.eligibleDetailTargets||[]).filter(target=>target.provider==="zhenghe"&&target.sourceId&&target.sourceId!=="unavailable");
}

function researchSelectedRows(source = {}, objectType = "product") {
  return objectType==="product"
    ? [...(source.selectedProducts||[]),...(source.products||[])]
    : [...(source.selectedShops||[])];
}

function researchSourceId(entity = {}, objectType = "product") {
  return text(entity.sourceId||(objectType==="product"?entity.zhengheProductId||entity.productId:entity.zhengheShopId||entity.shopId));
}

function explicitResearchMarket(entity = {}, selected = {}) {
  const raw=text(entity.sourceMarket||entity.market||entity.marketCode||selected.sourceMarket||selected.market||selected.marketCode);
  if(!raw)return "";
  return fastMossMarketCode(raw);
}

function attachZhengheDetailQualificationMetadata(monitor, source = {}) {
  const targets=qualifiedZhengheDetailTargets(monitor);
  const attach=(entity,objectType)=>{
    const sourceId=researchSourceId(entity,objectType);
    if(!sourceId)return entity;
    const selected=researchSelectedRows(source,objectType).find(row=>researchSourceId(row,objectType)===sourceId)||{};
    const declaredMarket=explicitResearchMarket(entity,selected);
    let matches=targets.filter(target=>target.objectType===objectType&&text(target.sourceId)===sourceId);
    if(declaredMarket&&declaredMarket!=="GLOBAL")matches=matches.filter(target=>fastMossMarketCode(target.sourceMarket)===declaredMarket);
    // Only a single exact Stage-1 qualification may supply missing metadata. Ambiguous
    // source IDs stay untouched and will be rejected by the Stage-2 exact ID+market gate.
    if(matches.length!==1)return entity;
    const qualification=matches[0];
    const objectId=text(entity.objectId||entity.monitorObjectId||entity.qualifiedObjectId)||text(qualification.objectId);
    const sourceMarket=text(entity.sourceMarket)||text(qualification.sourceMarket);
    return {
      ...entity,
      objectType:text(entity.objectType)||objectType,
      objectId,monitorObjectId:objectId,qualifiedObjectId:objectId,
      sourceId,
      sourceMarket,
      market:text(entity.market)||sourceMarket,
      marketCode:text(entity.marketCode)||sourceMarket,
      idempotencyKey:text(entity.idempotencyKey)||text(qualification.idempotencyKey),
      researchSourceType:text(entity.researchSourceType||entity.sourceType||source.sourceType),
      researchCollectionMode:text(entity.researchCollectionMode||entity.collectionMode||source.collectionMode),
      researchSchemaVersion:text(entity.researchSchemaVersion||entity.schemaVersion||source.schemaVersion),
    };
  };
  source.details=(source.details||[]).map(entity=>attach(entity,"product"));
  source.shops=(source.shops||[]).map(entity=>attach(entity,"shop"));
  return source;
}

export function productMonitorExportManifestSummary(monitor = {}) {
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport||{};
  const mainFiles=verified.status==="verified"?unique([
    ...(verified.files||[]).map(item=>text(item?.sourceFile)),
    ...(verified.sourceFiles||[]).map(text),
    text(verified.sourceFile),
  ].filter(Boolean).map(file=>path.resolve(file))):[];
  const allFiles=new Set(mainFiles),objectModules=new Set();
  let productModuleReferences=0,shopModuleReferences=0;
  const collectModules=(entityType,entities,idField)=>{
    for(const [index,entity] of (entities||[]).entries()){
      const entityId=text(entity?.[idField])||`missing-${index+1}`;
      for(const [moduleName,module] of Object.entries(entity?.moduleStatuses||entity?.exports||{})){
        const filePath=text(module?.file||module?.sourceFile);
        if(!filePath||!/\.xlsx?$/i.test(filePath))continue;
        allFiles.add(path.resolve(filePath));
        objectModules.add(`${entityType}:${entityId}:${moduleName}`);
        if(entityType==="product")productModuleReferences+=1;else shopModuleReferences+=1;
      }
    }
  };
  collectModules("product",monitor.research?.details,"productId");
  collectModules("shop",monitor.research?.shops,"shopId");
  const productModuleFileCount=[...objectModules].filter(key=>key.startsWith("product:")).length;
  const shopModuleFileCount=[...objectModules].filter(key=>key.startsWith("shop:")).length;
  const moduleFileReferenceCount=productModuleReferences+shopModuleReferences;
  return {
    sourcePolicy:"archived-official-files-only",
    mainTableFileCount:mainFiles.length,
    productModuleFileCount,
    shopModuleFileCount,
    moduleFileReferenceCount,
    duplicateObjectModuleCount:moduleFileReferenceCount-productModuleFileCount-shopModuleFileCount,
    duplicateFileReferenceCount:mainFiles.length+moduleFileReferenceCount-allFiles.size,
    officialExportFileCount:allFiles.size,
    doesNotRepresentClickCount:true,
  };
}

function refreshProductMonitorExportManifest(monitor) {
  const summary=productMonitorExportManifestSummary(monitor);
  if(!monitor.sourceMeta&&summary.officialExportFileCount===0)return summary;
  monitor.sourceMeta={...(monitor.sourceMeta||{}),officialExportFileCount:summary.officialExportFileCount,exportManifestSummary:summary};
  return summary;
}

export function productMonitorResearchCounts(source = {}, details = [], shops = []) {
  return {
    products:Math.max(source.selectedProducts?.length||0,source.periods?.recent30?.length||0,details.length),
    detailsCompleted:details.filter(item=>item.status==="completed").length,
    detailsPartial:details.filter(item=>item.status==="partial").length,
    detailsFailed:details.filter(item=>item.status==="failed").length,
    shops:shops.length,
    shopsCompleted:shops.filter(item=>item.status==="completed").length,
    shopsPartial:shops.filter(item=>item.status==="partial").length,
    shopsFailed:shops.filter(item=>item.status==="failed").length,
    videos:details.flatMap(item=>item.videos||[]).length,
    creators:details.flatMap(item=>item.creators||[]).length,
    lives:details.flatMap(item=>item.lives||[]).length,
    reviews:details.flatMap(item=>item.reviews||[]).length,
    shopProducts:shops.reduce((sum,item)=>sum+number(item.exports?.products?.rowCount),0),
    shopCreators:shops.reduce((sum,item)=>sum+number(item.exports?.creators?.rowCount),0),
    shopVideos:shops.reduce((sum,item)=>sum+number(item.exports?.videos?.rowCount),0),
    shopLives:shops.reduce((sum,item)=>sum+number(item.exports?.lives?.rowCount),0),
  };
}

export function productMonitorResearchCoverage(monitor = {}, details = [], shops = []) {
  const collectedProductIds=new Set((details||[]).map(item=>text(item.productId)).filter(Boolean));
  const shopAliases=new Set((shops||[]).flatMap(item=>[
    text(item.shopId),text(item.sourceShopId),text(item.id),text(item.name),
  ]).filter(Boolean).map(value=>value.toLowerCase()));
  const expectedProductIds=unique((monitor.detailCollectionSelection?.productIds||monitor.monitoredProductIds||[]).map(String));
  const expectedShopIds=unique((monitor.detailCollectionSelection?.shopIds||monitor.monitoredShopIds||[]).map(String));
  return {
    expectedProductIds,
    expectedShopIds,
    missingProductIds:expectedProductIds.filter(id=>!collectedProductIds.has(id)),
    missingShopIds:expectedShopIds.filter(id=>!shopAliases.has(text(id).toLowerCase())),
  };
}

export function productMonitorRetryPlan(monitor = {}) {
  const details=monitor.research?.details||[],shops=monitor.research?.shops||[];
  const coverage=productMonitorResearchCoverage(monitor,details,shops);
  const moduleStates=item=>Object.values(item?.moduleStatuses||item?.exports||{}).map(module=>acceptedOfficialModuleStatus(module)).filter(Boolean);
  const terminalIncomplete=new Set(["unavailable"]);
  const retryable=item=>{
    const states=moduleStates(item),incomplete=states.filter(status=>status!=="completed");
    if(incomplete.length&&incomplete.every(status=>terminalIncomplete.has(status)))return false;
    if(item?.status==="failed")return true;
    if(states.length)return incomplete.some(status=>!terminalIncomplete.has(status));
    return item?.status!=="completed";
  };
  const unavailable=item=>moduleStates(item).some(status=>status==="unavailable");
  return {
    productIds:unique([...details.filter(retryable).map(item=>text(item.productId)),...coverage.missingProductIds]),
    shopIds:unique([...shops.filter(retryable).map(item=>text(item.shopId)),...coverage.missingShopIds]),
    missingProductIds:coverage.missingProductIds,
    missingShopIds:coverage.missingShopIds,
    // 保留字段兼容旧前端，但官方文件返回 2,000 行属于已完成证据，不再进入 capped/补导队列。
    cappedProductIds:[],
    cappedShopIds:[],
    unavailableProductIds:unique(details.filter(unavailable).map(item=>text(item.productId))),
    unavailableShopIds:unique(shops.filter(unavailable).map(item=>text(item.shopId))),
  };
}

export function productMonitorResearchQuality(monitor = {}, details = [], shops = []) {
  const retryPlan=productMonitorRetryPlan({...monitor,research:{...(monitor.research||{}),details,shops}});
  const entityComplete=item=>{
    const modules=Object.values(item?.moduleStatuses||item?.exports||{});
    return modules.length?modules.every(module=>acceptedOfficialModuleStatus(module)==="completed"):item?.status==="completed";
  };
  const incompleteEntities=new Set([
    ...details.filter(item=>!entityComplete(item)).map(item=>`product:${text(item.productId)}`),
    ...shops.filter(item=>!entityComplete(item)).map(item=>`shop:${text(item.shopId)}`),
    ...retryPlan.missingProductIds.map(id=>`product:${id}`),
    ...retryPlan.missingShopIds.map(id=>`shop:${id}`),
  ]);
  const unavailableEntities=new Set([
    ...retryPlan.unavailableProductIds.map(id=>`product:${id}`),
    ...retryPlan.unavailableShopIds.map(id=>`shop:${id}`),
  ]);
  const missingTargetCount=retryPlan.missingProductIds.length+retryPlan.missingShopIds.length;
  const issueCount=incompleteEntities.size;
  return {
    status:issueCount?"partial":"completed",
    issueCount,
    cappedCount:0,
    unavailableCount:unavailableEntities.size,
    missingTargetCount,
    retryPlan,
    stage:issueCount
      ? `详情部分完成：${issueCount} 个商品/店铺未取得官方文件（${missingTargetCount} 个目标未返回，${unavailableEntities.size} 个官网暂无数据）`
      : "已选竞品与竞品店详情采集完成",
  };
}

async function hydrateResearchDetails(monitor) {
  if(!["completed","partial"].includes(monitor.research?.status)||!monitor.research.sourceFile)return;
  try{
    const sourceFile=existingSafeDataPath(monitor.research.sourceFile),source=JSON.parse(await readFile(sourceFile,"utf8"));
    const legacyCap=legacyCappedSourceAssessment(source);
    monitor.research.details=normalizeResearchDetails(source.details);monitor.research.shops=normalizeResearchShops(source.shops);
    const actualShopIds=unique((source.shops||[]).map(shop=>text(shop.shopId)).filter(Boolean));
    const needsShopIdMigration=actualShopIds.some(id=>!monitor.monitoredShopIds.includes(id)||text(monitor.shopSnapshots?.[id]?.at(-1)?.shopId)!==id);
    if((actualShopIds.length&&needsShopIdMigration)||legacyCap.count)monitor.research.applied=applyResearchFacts(monitor,monitor.research.details,monitor.research.shops,source);
    const directQuality=productMonitorResearchQuality(monitor,monitor.research.details,monitor.research.shops);
    const quality=monitor.detailCollectionSelection?directQuality:researchQualityWithSourceAssessment(directQuality,legacyCap);
    monitor.research.counts={...productMonitorResearchCounts(source,monitor.research.details,monitor.research.shops),detailsMissing:quality.retryPlan.missingProductIds.length,shopsMissing:quality.retryPlan.missingShopIds.length};
    monitor.research.counts.products=monitor.detailCollectionSelection?.productIds?.length??Math.max(monitor.research.counts.products,monitor.monitoredProductIds.length);
    monitor.research.counts.shops=monitor.detailCollectionSelection?.shopIds?.length??Math.max(monitor.research.counts.shops,monitor.monitoredShopIds.length);
    monitor.research.status=quality.status;monitor.research.stage=quality.stage;monitor.research.retryPlan=quality.retryPlan;
    const sourceMissingFields=monitor.detailCollectionSelection?[...monitor.research.details,...monitor.research.shops].flatMap(item=>item.missingFields||[]):legacyCap.count?legacyCap.retainedMissingFields:(source.missingFields||[]);
    monitor.research.missingFields=unique([...sourceMissingFields,...quality.retryPlan.missingProductIds.map(id=>`product:${id}:detail`),...quality.retryPlan.missingShopIds.map(id=>`shop:${id}:detail`)]);
    if(legacyCap.capOnly&&quality.status==="completed"&&quality.missingTargetCount===0){
      // This is a policy migration only: the official XLSX files and their row counts stay
      // untouched. Canonicalize every derived copy so no layer can schedule a re-export.
      source.details=monitor.research.details;source.shops=monitor.research.shops;source.status="completed";source.missingFields=monitor.research.missingFields;
      source.exportRowPolicy={name:"accept-official-export-row-count.v1",legacyCappedModulesAccepted:legacyCap.count,normalizedAt:now()};
      await writeJsonAtomic(sourceFile,source);
      const reportPackage=await buildProductMonitorReportPackage(source,sourceFile);
      const batchDirectory=text(monitor.research.batchDirectory)?existingSafeDataPath(monitor.research.batchDirectory):"";
      if(batchDirectory){
        await mkdir(batchDirectory,{recursive:true});
        await Promise.all([
          copyFile(sourceFile,path.join(batchDirectory,"source.json")),copyFile(reportPackage.workbookFile,path.join(batchDirectory,"AI分析数据包.xlsx")),copyFile(reportPackage.summaryFile,path.join(batchDirectory,"今日变化摘要.md")),
          copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json")),
        ]);
      }
      Object.assign(monitor.research,{sourceFile,workbookFile:reportPackage.workbookFile,summaryFile:reportPackage.summaryFile,analysisWorkbookFile:reportPackage.analysisWorkbookFile,monitoringWorkbookFile:reportPackage.monitoringWorkbookFile,analysisReportFile:reportPackage.analysisReportFile,analysisSummaryFile:reportPackage.analysisSummaryFile,exportRowPolicy:source.exportRowPolicy});
      const jobId=text(monitor.collectionTask?.jobId||monitor.lastCollection?.taskId);
      if(/^cpmj_[a-z0-9_-]+$/i.test(jobId)){
        const job=await normalizeLegacyCappedProductMonitorJob(jobId,{policy:"accept-official-export-row-count.v1",cappedModuleCount:legacyCap.count,qualityStatus:quality.status,missingTargetCount:quality.missingTargetCount,nonCapMissingCount:legacyCap.nonCapMissingCount,monitorId:monitor.id,batchId:text(monitor.research.batchId),sourceFile});
        monitor.collectionTask={...(monitor.collectionTask||{}),jobId:job.id,status:job.status,phase:job.phase,percent:job.percent,message:job.message,error:text(job.error),updatedAt:job.updatedAt};
      }
    }
    if(monitor.research.analysisWorkbookFile&&monitor.research.analysisSummaryFile)monitor.analysisReports={...(monitor.analysisReports||{}),status:finalAnalysisReportStatus(monitor),generatedAt:monitor.research.completedAt||monitor.analysisReports?.generatedAt,reportDate:monitor.research.reportDate||monitor.analysisReports?.reportDate,batchId:monitor.research.batchId||monitor.analysisReports?.batchId,batchDirectory:monitor.research.batchDirectory||monitor.analysisReports?.batchDirectory,sourceFile:monitor.research.sourceFile,analysisWorkbookFile:monitor.research.analysisWorkbookFile,monitoringWorkbookFile:monitor.research.monitoringWorkbookFile,analysisReportFile:monitor.research.analysisReportFile,analysisSummaryFile:monitor.research.analysisSummaryFile,sourceType:text(source.sourceType)||text(monitor.analysisReports?.sourceType),sourcePolicy:"official_export_only",selectedProductCount:monitor.monitoredProductIds.length};
    if(monitor.lastCollection?.detailsCompleted!==undefined)monitor.lastCollection={...(monitor.lastCollection||{}),status:quality.status,stage:quality.stage,detailsCompleted:monitor.research.counts.detailsCompleted,detailsPartial:monitor.research.counts.detailsPartial,detailsMissing:monitor.research.counts.detailsMissing,shopsCompleted:monitor.research.counts.shopsCompleted,shopsPartial:monitor.research.counts.shopsPartial,shopsMissing:monitor.research.counts.shopsMissing,retryPlan:quality.retryPlan,error:""};
    // 旧版本把 2,000 行官方 XLSX 标成 capped/needs_attention。初始化时按
    // “官网实际导出多少就接收多少”迁移为正常监控，且不创建补导任务。
    if(legacyCap.capOnly&&quality.status==="completed"&&monitor.status==="needs_attention"&&["details_partial","needs_attention"].includes(text(monitor.stage))){
      monitor.status="monitoring";monitor.stage="monitoring";monitor.error="";
    }
    refreshProductMonitorExportManifest(monitor);
  }
  catch{}
}

function migrateMonitor(input = {}) {
  const monitor = { ...input };
  const legacySchedule=monitor.schemaVersion!=="product-monitor.v3";
  monitor.schemaVersion = "product-monitor.v3";
  monitor.product = { brand:"", description:"", currency:"USD", currentPrice:"", plannedPrice:"", ...monitor.product };
  monitor.market = monitor.market || "GLOBAL";
  monitor.markets = unique(monitor.markets?.length ? monitor.markets : [monitor.market]);
  monitor.scanMarket = monitor.scanMarket || "GLOBAL";
  monitor.scanSortBy = "orders";
  monitor.scanPeriod = monitor.scanPeriod || "recent7";
  monitor.scanTargetCount = "all";
  monitor.discoveryProvider = normalizedProductMonitorProvider(monitor.discoveryProvider);
  monitor.monitoringProvider = normalizedProductMonitorProvider(monitor.monitoringProvider,monitor.discoveryProvider);
  monitor.detailProvider = normalizedProductMonitorProvider(monitor.detailProvider,monitor.discoveryProvider);
  // 当前商品监控统一采用“郑和发现 -> FastMoss 已选对象快照 -> 郑和重点详情”。
  // 旧档案曾把 monitoringProvider 默认为 discoveryProvider，导致保存监控对象后
  // 直接启动郑和详情导出，并被前端误报为 FastMoss 快照失败。只要档案的发现源
  // 是郑和，就在读取时补齐新的职责分工；不会改写任何既有导出或历史快照。
  if(monitor.discoveryProvider==="zhenghe"){
    monitor.monitoringProvider="fastmoss";
    monitor.detailProvider="zhenghe";
    monitor.collectionPolicy="zhenghe_discovery_fastmoss_selected_snapshot_zhenghe_priority_details";
  }
  const legacyFastMossSinglePolicy=monitor.discoveryProvider === "fastmoss"&&(!monitor.collectionPolicy||monitor.collectionPolicy === "single_official_product_export");
  if(legacyFastMossSinglePolicy)monitor.collectionPolicy="zhenghe_discovery_fastmoss_selected_snapshot_zhenghe_priority_details";
  else monitor.collectionPolicy = monitor.collectionPolicy || "official_export_history";
  // Codex 只负责到点触发；官网导出与导入始终由本机脚本执行。
  monitor.collectionOwner = "local-script";
  if (monitor.collectionTask && typeof monitor.collectionTask === "object") {
    monitor.collectionTask = { ...monitor.collectionTask, owner:"local-script", scheduler:"codex" };
  }
  if (monitor.lastCollection && typeof monitor.lastCollection === "object") {
    monitor.lastCollection = { ...monitor.lastCollection, collectionOwner:"local-script", scheduler:"codex" };
    const missingProducts=unique((monitor.lastCollection.missingProductIds||[]).map(text));
    const missingShops=unique((monitor.lastCollection.missingShopIds||[]).map(text));
    if(monitor.monitoringProvider==="fastmoss"&&monitor.lastCollection.status==="completed"&&(missingProducts.length||missingShops.length)){
      const status=monitor.monitoredProductIds?.length&&missingProducts.length>=monitor.monitoredProductIds.length?"failed":"partial";
      monitor.lastCollection={...monitor.lastCollection,status,missingProductIds:missingProducts,missingShopIds:missingShops,stage:`历史 FastMoss 官方商品表未完整返回已选对象（商品 ${missingProducts.length}，店铺 ${missingShops.length}）`};
      if(monitor.collectionTask&&typeof monitor.collectionTask==="object")monitor.collectionTask={...monitor.collectionTask,status};
    }
  }
  // 只为旧版“一次性 FastMoss 导出”档案开启周期迁移；用户后来明确暂停的
  // 新版档案必须保持暂停，不能在每次加载时被悄悄重新开启。
  monitor.automaticCollection = legacyFastMossSinglePolicy ? true : monitor.automaticCollection !== false;
  monitor.owner = text(monitor.owner) || "运营团队";
  monitor.analysisGoals = unique(monitor.analysisGoals?.length ? monitor.analysisGoals : ["market", "competitor", "store", "content"]);
  monitor.notes = text(monitor.notes);
  monitor.candidateProducts = Array.isArray(monitor.candidateProducts) ? monitor.candidateProducts : [];
  monitor.candidateShops = Array.isArray(monitor.candidateShops) ? monitor.candidateShops : [];
  if(monitor.discoveryProvider==="fastmoss")monitor.candidateShops=monitor.candidateShops.map(shop=>({
    ...shop,
    operationMode:/郑和/.test(text(shop?.operationMode))?"FastMoss图搜结果":text(shop?.operationMode),
  }));
  monitor.monitoredProductIds = unique(monitor.monitoredProductIds || []);
  monitor.monitoredShopIds = unique(monitor.monitoredShopIds || []);
  monitor.productSnapshots = monitor.productSnapshots && typeof monitor.productSnapshots === "object" ? monitor.productSnapshots : {};
  monitor.productSnapshots = Object.fromEntries(
    Object.entries(monitor.productSnapshots).map(([productId, history]) => [
      productId,
      restoreProductContentHistory(history).map(normalizeProductSnapshotRank).map(row=>excludeInheritedFastMossMetrics(row,"product")),
    ]),
  );
  applyCategorySalesRanks(monitor);
  monitor.shopSnapshots = monitor.shopSnapshots && typeof monitor.shopSnapshots === "object" ? monitor.shopSnapshots : (monitor.snapshots || {});
  monitor.shopSnapshots = Object.fromEntries(Object.entries(monitor.shopSnapshots).map(([shopId,history])=>[
    shopId,
    (Array.isArray(history)?history:[]).map(snapshot=>text(snapshot?.sourceType)==="zhenghe_shop_detail_workbook"
      ? {...snapshot,comparisonEligible:officialShopComparisonSnapshot(snapshot),comparisonCurrency:officialShopComparisonSnapshot(snapshot)?"CNY":"",...(officialShopComparisonSnapshot(snapshot)?{}:{supersededComparisonReason:"旧版店铺详情记录缺少可比的官方商品表金额口径"})}
      : excludeInheritedFastMossMetrics(snapshot,"shop")),
  ]));
  monitor.snapshots = monitor.shopSnapshots;
  monitor.events = Array.isArray(monitor.events) ? monitor.events : [];
  monitor.auditLog = Array.isArray(monitor.auditLog) ? monitor.auditLog : [];
  if (!monitor.auditLog.length && monitor.createdAt) monitor.auditLog.push({ id:`pma_${randomUUID()}`, at:monitor.createdAt, action:"archive_created", title:"创建商品档案", changes:[], actor:monitor.owner || "运营团队" });
  monitor.events = monitor.events.filter(event => !isLegacyFieldBackfillEvent(monitor, event) && !isInvalidRankEvent(monitor, event) && !isInvalidFastMossProductDiffEvent(monitor,event));
  refreshCategorySalesRankEvents(monitor);
  monitor.stage = monitor.stage || (monitor.monitoredProductIds.length || monitor.monitoredShopIds.length ? "monitoring" : "selecting");
  monitor.status = monitor.status || "draft";
  // 已取得官方商品表候选、但尚未选择任何监控对象时，不能标记为“监控中”。
  // 这也修复旧版本在任务完成回调中被错误覆盖为 monitoring 的存量档案。
  if (
    !monitor.monitoredProductIds.length &&
    !monitor.monitoredShopIds.length &&
    (monitor.candidateProducts.length || monitor.candidateShops.length) &&
    monitor.status === "monitoring" &&
    monitor.stage === "monitoring"
  ) {
    monitor.status = "awaiting_selection";
    monitor.stage = "selecting";
    monitor.nextRunAt = null;
  }
  monitor.intervalMinutes = Math.max(15, number(monitor.intervalMinutes) || 1440);
  monitor.productStatus = PRODUCT_STATUSES.has(monitor.productStatus) ? monitor.productStatus : "pending_evaluation";
  monitor.scheduleMode = SCHEDULE_MODES.has(monitor.scheduleMode) ? monitor.scheduleMode : "daily";
  if(legacySchedule&&monitor.status==="monitoring") monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode);
  if(monitor.monitoringProvider==="fastmoss"&&monitor.automaticCollection&&monitor.status==="monitoring"&&!monitor.nextRunAt)monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode);
  monitor.aiInsight = monitor.aiInsight || null;
  monitor.analysisHistory = Array.isArray(monitor.analysisHistory) ? monitor.analysisHistory : [];
  monitor.imageRecognition = monitor.imageRecognition || null;
  monitor.imageSearch = monitor.imageSearch || null;
  monitor.lastCollection = monitor.lastCollection || null;
  monitor.sourceMeta = monitor.sourceMeta || null;
  monitor.research = monitor.research || null;
  monitor.analysisReports = monitor.analysisReports || null;
  monitor.updatedAt = monitor.updatedAt || monitor.createdAt || now();
  refreshVerifiedSelectedCoverage(monitor);
  refreshProductMonitorExportManifest(monitor);
  refreshProductAnalysis(monitor);
  refreshFastMossTwoStageDecision(monitor);
  return monitor;
}

function normalizeProductSnapshotRank(snapshot = {}) {
  const normalized={...snapshot};
  const explicitCategoryRank=metric(normalized.categoryRank);
  if(explicitCategoryRank!==null&&["category","category_sales"].includes(normalized.rankType)){
    normalized.rank=explicitCategoryRank;
    normalized.rankType=normalized.rankType||"category";
    return normalized;
  }
  // 商品识图/搜索导出中的“排名”只是当前搜索结果的行序号，不是类目市场排名。
  // 保留为搜索证据，但绝不参与竞品排名变化计算。
  const legacyRank=metric(normalized.searchRank ?? normalized.rank);
  if(legacyRank!==null)normalized.searchRank=legacyRank;
  normalized.rank=null;
  normalized.rankType=legacyRank===null?"unavailable":"search_result";
  return normalized;
}

const categorySalesGroup=value=>text(value).split(/\s*(?:>|›|／|\/|-|—)\s*/)[0];
const productSnapshotBatchKey=snapshot=>text(snapshot?.batchId)||text(snapshot?.sourceVersion)||text(snapshot?.capturedAt);
const officialProductProvider=snapshot=>FASTMOSS_SNAPSHOT_VERSION.test(text(snapshot?.sourceVersion))?"fastmoss":(OFFICIAL_PRODUCT_EXPORT_VERSION.exec(text(snapshot?.sourceVersion))?.[2]?.toLowerCase()||"");
const productComparisonMarket=snapshot=>fastMossMarketCode(snapshot?.market);
const productComparisonPeriod=snapshot=>text(snapshot?.snapshotPeriod);
const productComparisonCurrency=snapshot=>text(snapshot?.gmvCurrency||snapshot?.currency).toUpperCase();

function selectedProductCoverageContext(monitor = {}, products = []) {
  const expectedProductIds=unique((monitor.monitoredProductIds||[]).map(text)).sort((a,b)=>a.localeCompare(b));
  const returnedIds=new Set((products||[]).map(productKey).filter(Boolean));
  const matchedProductIds=expectedProductIds.filter(id=>returnedIds.has(id));
  const missingProductIds=expectedProductIds.filter(id=>!returnedIds.has(id));
  const signature=createHash("sha256").update(JSON.stringify({expectedProductIds,matchedProductIds})).digest("hex");
  return {expected:expectedProductIds.length,matched:matchedProductIds.length,rate:expectedProductIds.length?matchedProductIds.length/expectedProductIds.length:1,expectedProductIds,matchedProductIds,missingProductIds,signature};
}

function missingSelectedShopIds(monitor = {}, products = [], provider=monitor.monitoringProvider) {
  if(provider!=="fastmoss")return [...(monitor.monitoredShopIds||[])];
  const returnedAliases=new Set((products||[]).flatMap(product=>[product?.shopId,product?.shop]).map(value=>text(value).toLowerCase()).filter(Boolean));
  return unique((monitor.monitoredShopIds||[]).map(text)).filter(shopId=>{
    const candidate=resolveCandidateShop(monitor.candidateShops||[],shopId);
    const aliases=[shopId,candidate?.sourceShopId,candidate?.shopId,candidate?.id,candidate?.name].map(value=>text(value).toLowerCase()).filter(Boolean);
    return !aliases.some(alias=>returnedAliases.has(alias));
  });
}

function productComparisonProvenance(monitor, products, provenance = {}) {
  const comparisonCoverage=selectedProductCoverageContext(monitor,products);
  const provenanceProvider=normalizedProductMonitorProvider(provenance.provider,monitor.monitoringProvider||monitor.discoveryProvider);
  const fastMoss=provenanceProvider==="fastmoss";
  const snapshotPeriod=text(provenance.snapshotPeriod||(fastMoss?"":monitor.sourceMeta?.scanPeriod||monitor.scanPeriod));
  const snapshotDateRange=text(provenance.snapshotDateRange);
  const periodMetadataError=text(provenance.periodMetadataError)||(fastMoss&&!snapshotPeriod&&!snapshotDateRange?"period_metadata_missing":"");
  return {
    ...provenance,provider:provenanceProvider,
    snapshotPeriod,
    snapshotDateRange,
    periodMetadataError,
    comparisonCoverage,
    comparisonCoverageSignature:comparisonCoverage.signature,
  };
}

function productSnapshotsComparable(previous, current, {rank=false} = {}) {
  const previousProvider=officialProductProvider(previous),currentProvider=officialProductProvider(current);
  if(!previousProvider||previousProvider!==currentProvider)return false;
  const pairs=[
    [productComparisonMarket(previous),productComparisonMarket(current)],
    [productComparisonPeriod(previous),productComparisonPeriod(current)],
    [productComparisonCurrency(previous),productComparisonCurrency(current)],
    [text(previous?.comparisonCoverageSignature),text(current?.comparisonCoverageSignature)],
  ];
  // FastMoss 历史在缺少任一口径字段时也不得参与差值；不能把旧版宽松记录误判成同口径。
  if(previousProvider==="fastmoss"&&pairs.some(([before,after])=>!before||!after))return false;
  if(pairs.some(([before,after])=>before&&after&&before!==after))return false;
  if(rank){
    const previousCategory=categorySalesGroup(previous?.category),currentCategory=categorySalesGroup(current?.category);
    const previousCohort=text(previous?.rankCohortId),currentCohort=text(current?.rankCohortId);
    if(!previousCategory||previousCategory!==currentCategory||!previousCohort||previousCohort!==currentCohort)return false;
  }
  return true;
}

export function applyCategorySalesRanks(monitor = {}) {
  const batches=new Map();
  const selectedProductIds=new Set((monitor.monitoredProductIds||[]).map(text));
  for(const [productId,history] of Object.entries(monitor.productSnapshots||{})){
    for(const snapshot of history||[]){
      snapshot.comparisonEligible=officialProductComparisonSnapshot(snapshot);
      snapshot.categoryRank=null;snapshot.rank=null;
      delete snapshot.rankMetric;delete snapshot.rankSampleSize;delete snapshot.rankScope;delete snapshot.rankCohortId;delete snapshot.rankBatchId;
      if(!selectedProductIds.has(productId)||!snapshot.comparisonEligible){
        snapshot.rankType=metric(snapshot.searchRank)===null?"unavailable":"search_result";
        continue;
      }
      const sales=metric(snapshot.sales7d??snapshot.sales),batchKey=productSnapshotBatchKey(snapshot);
      const category=categorySalesGroup(snapshot.category),market=productComparisonMarket(snapshot),period=productComparisonPeriod(snapshot),currency=productComparisonCurrency(snapshot),coverageSignature=text(snapshot.comparisonCoverageSignature);
      if(sales===null||!Number.isFinite(sales)||!batchKey||!category||!market||!period||!currency||!coverageSignature){snapshot.rankType="unavailable";continue;}
      const key=`${batchKey}|${market}|${category}|${period}|${currency}|${coverageSignature}`;
      if(!batches.has(key))batches.set(key,[]);
      batches.get(key).push({productId,snapshot,sales,category,batchKey,market,period,currency,coverageSignature});
    }
  }
  for(const entries of batches.values()){
    entries.sort((a,b)=>b.sales-a.sales||a.productId.localeCompare(b.productId));
    const cohortProductIds=entries.map(entry=>entry.productId).sort((a,b)=>a.localeCompare(b));
    const first=entries[0];
    const rankCohortId=createHash("sha256").update(JSON.stringify({productIds:cohortProductIds,market:first.market,category:first.category,period:first.period,currency:first.currency,coverageSignature:first.coverageSignature})).digest("hex");
    entries.forEach((entry,index)=>{
      Object.assign(entry.snapshot,{
        categoryRank:index+1,rank:index+1,rankType:"category_sales",rankMetric:"sales7d",
        rankSampleSize:entries.length,rankScope:`当前档案已选竞品 · ${entry.market} · ${entry.category} · ${entry.period} · 同批次销量降序`,
        rankCohortId,rankBatchId:entry.batchKey,
      });
    });
  }
  return monitor;
}

function refreshCategorySalesRankEvents(monitor = {}) {
  monitor.events=(monitor.events||[]).filter(event=>!(event.entityType==="product"&&event.type==="rank"));
  const selectedProductIds=new Set((monitor.monitoredProductIds||[]).map(text));
  for(const [productId,history] of Object.entries(monitor.productSnapshots||{})){
    if(!selectedProductIds.has(productId))continue;
    const comparableHistory=(history||[]).filter(officialProductComparisonSnapshot).sort((a,b)=>text(a.capturedAt).localeCompare(text(b.capturedAt)));
    for(let index=1;index<comparableHistory.length;index+=1){
      const previous=comparableHistory[index-1],current=comparableHistory[index];
      if(previous?.rankType!=="category_sales"||current?.rankType!=="category_sales")continue;
      if(!productSnapshotsComparable(previous,current,{rank:true}))continue;
      const before=metric(previous.categoryRank),after=metric(current.categoryRank);
      if(before===null||after===null||before===after)continue;
      const delta=after-before,direction=delta<0?"提升":"下降",at=text(current.capturedAt),stableAt=at.replace(/[^\dA-Za-z]+/g,"");
      monitor.events.push({
        id:`pme_rank_${productId}_${stableAt}`,entityType:"product",entityId:productId,type:"rank",severity:Math.abs(delta)>=10?"high":"medium",
        title:`类目销量排名${direction}`,message:`${current.title||productId}：类目销量排名 #${before} → #${after}`,before,after,delta,rate:before?delta/Math.abs(before):null,
        at,source:"official-export-rules",sourceType:"category_sales_rank",evidence:{metric:"sales7d",previousSales:metric(previous.sales7d??previous.sales),currentSales:metric(current.sales7d??current.sales),scope:current.rankScope,sampleSize:current.rankSampleSize,rankCohortId:current.rankCohortId},
      });
    }
  }
}

function isLegacyFieldBackfillEvent(monitor, event) {
  if (event?.type !== "price_change" || number(event.before) !== 0) return false;
  const histories=event.entityType === "product" ? monitor.productSnapshots : monitor.shopSnapshots;
  const rows=histories?.[event.entityId] || [];
  const currentIndex=rows.findIndex(row => text(row.capturedAt) === text(event.at));
  if(currentIndex < 1) return false;
  const key=event.entityType === "product" ? "priceUsd" : "averagePriceUsd";
  const previous=rows[currentIndex-1];
  return previous?.[key] === undefined || previous?.[key] === null || previous?.[key] === "";
}

function sourceEvidenceVersion(value) {
  // 历史 sourceVersion 的第三段是本地识图执行时间，不代表郑和榜单换版。
  // 排名只有在郑和数据日期或上游更新时间变化后才具有可比意义。
  return text(value).split("|").slice(0,2).join("|");
}

function isInvalidRankEvent(monitor, event) {
  if (event?.type !== "rank") return false;
  const histories=event.entityType === "product" ? monitor.productSnapshots : monitor.shopSnapshots;
  const rows=histories?.[event.entityId] || [];
  const currentIndex=rows.findIndex(row => text(row.capturedAt) === text(event.at));
  if(currentIndex < 1) return false;
  const previous=rows[currentIndex-1],current=rows[currentIndex];
  if(event.entityType==="product"){
    if(!(["category","category_sales"].includes(previous?.rankType)&&["category","category_sales"].includes(current?.rankType)))return true;
    if(previous.rankType==="category_sales"&&current.rankType==="category_sales")return !productSnapshotsComparable(previous,current,{rank:true});
  }
  return Boolean(sourceEvidenceVersion(previous?.sourceVersion) && sourceEvidenceVersion(previous?.sourceVersion) === sourceEvidenceVersion(current?.sourceVersion));
}

function isInvalidFastMossProductDiffEvent(monitor, event) {
  if(monitor?.monitoringProvider!=="fastmoss"||event?.entityType!=="product"||event?.type==="baseline")return false;
  const history=(monitor.productSnapshots?.[event.entityId]||[]).filter(officialProductComparisonSnapshot).sort((a,b)=>text(a.capturedAt).localeCompare(text(b.capturedAt)));
  const currentIndex=history.findIndex(snapshot=>text(snapshot.capturedAt)===text(event.at));
  // 旧版事件若无法精确追溯到两份相邻的 FastMoss 官网导出，也不能继续作为变化事实展示。
  if(currentIndex<1||officialProductProvider(history[currentIndex])!=="fastmoss")return true;
  return !productSnapshotsComparable(history[currentIndex-1],history[currentIndex],{rank:event.type==="rank"});
}

export function reconcileLatestProductSearchExport(monitor, products = []) {
  const byId=new Map((products||[]).map(product=>[text(product.id||product.productId),product]).filter(([id])=>id));
  let repaired=0;
  for(const [id,exported] of byId){
    const candidate=(monitor.candidateProducts||[]).find(item=>productKey(item)===id);
    const history=monitor.productSnapshots?.[id]||[],latest=history.at(-1);
    const facts={
      priceUsd:metric(exported.price),priceRaw:text(exported.priceRaw),
      gmvUsd:metric(exported.gmv),gmvRaw:text(exported.gmvRaw),
      sales:metric(exported.sales),salesRaw:text(exported.salesRaw),
      searchRank:metric(exported.exportRank??exported.rank),rank:null,rankType:"search_result",
    };
    const usable=Object.fromEntries(Object.entries(facts).filter(([,value])=>value!==undefined&&value!==null&&value!==""));
    if(candidate)Object.assign(candidate,usable,{rank:facts.searchRank});
    // Startup recovery of a discovery workbook must not rewrite a later
    // FastMoss observation with Zhenghe values or display strings.
    if(latest&&officialProductProvider(latest)!=="fastmoss"&&latest.sourceType!=="fastmoss_selected_object_snapshot"){
      Object.assign(latest,usable);latest.rank=null;latest.rankType="search_result";
    }
    if(candidate||latest)repaired+=1;
  }
  return repaired;
}

async function repairLatestProductSearchWorkbook(monitor) {
  const exportFile=text(monitor.imageSearch?.exportFile);
  if(!exportFile)return 0;
  try{
    const workbook=XLSX.readFile(exportFile),sheet=workbook.Sheets[workbook.SheetNames[0]];
    if(!sheet)return 0;
    const rows=XLSX.utils.sheet_to_json(sheet,{defval:""});
    const repaired=reconcileLatestProductSearchExport(monitor,parseZhengheProductExportRows(rows));
    if(repaired){applyCategorySalesRanks(monitor);refreshCategorySalesRankEvents(monitor);}
    return repaired;
  }catch{return 0;}
}

const ANALYSIS_VOLATILE_TIME_FIELDS=new Set([
  "generatedAt",
  "computedAt",
  "renderedAt",
  "refreshedAt",
  "evaluatedAt",
  "verifiedAt",
]);

function stableAnalysisContent(value, key="") {
  if(ANALYSIS_VOLATILE_TIME_FIELDS.has(key))return undefined;
  if(Array.isArray(value))return value.map(item=>stableAnalysisContent(item)).filter(item=>item!==undefined);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().flatMap(childKey=>{
    const child=stableAnalysisContent(value[childKey],childKey);
    return child===undefined?[]:[[childKey,child]];
  }));
  return value;
}

export function analysisContentSignature(summary = null) {
  if (!summary || typeof summary !== "object") return "";
  return JSON.stringify(stableAnalysisContent(summary));
}

async function unifiedAnalysisReportsExist(research = {}) {
  const files=[research.analysisWorkbookFile,research.monitoringWorkbookFile,research.analysisReportFile,research.analysisSummaryFile].map(text).filter(Boolean);
  if(files.length!==4)return false;
  try{await Promise.all(files.map(filePath=>access(filePath)));return true;}catch{return false;}
}

async function backfillUnifiedAnalysisReports(monitor) {
  const sourceFile=text(monitor.research?.sourceFile);
  if(!sourceFile||!["completed","partial"].includes(monitor.research?.status))return false;
  try{
    const source=JSON.parse(await readFile(sourceFile,"utf8"));
    const reportsExist=await unifiedAnalysisReportsExist(monitor.research);
    if(reportsExist&&analysisContentSignature(source.analysisSummary)===analysisContentSignature(monitor.analysisSummary))return false;
    const selectedProducts=currentOfficialAnalysisProducts(monitor),analysisProducts=currentOfficialAnalysisUniverseProducts(monitor);
    source.selectedProductIds=[...(monitor.monitoredProductIds||[])];source.selectedProducts=selectedProducts;source.analysisProducts=analysisProducts;
    source.periods={...(source.periods||{}),recent7:selectedProducts};
    source.analysisProfile=monitor.analysisProfile||null;source.analysisSummary=monitor.analysisSummary||null;
    await writeJsonAtomic(sourceFile,source);
    const reportPackage=await buildProductMonitorReportPackage(source,sourceFile);
    Object.assign(monitor.research,{analysisWorkbookFile:reportPackage.analysisWorkbookFile,monitoringWorkbookFile:reportPackage.monitoringWorkbookFile,analysisReportFile:reportPackage.analysisReportFile,analysisSummaryFile:reportPackage.analysisSummaryFile});
    const batchDirectory=text(monitor.research.batchDirectory);
    if(batchDirectory){await mkdir(batchDirectory,{recursive:true});await Promise.all([copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json"))]);}
    return true;
  }catch(error){console.warn(`统一口径报告迁移失败 ${monitor.id}: ${error.message}`);return false;}
}

function currentOfficialAnalysisProducts(monitor) {
  const candidates=new Map((monitor.candidateProducts||[]).map(product=>[productKey(product),product]));
  return unique((monitor.monitoredProductIds||[]).map(String)).map(productId=>{
    const candidate=candidates.get(productId),latest=(monitor.productSnapshots?.[productId]||[]).at(-1);
    if(!candidate&&!latest)return null;
    return {...(latest||{}),...(candidate||{}),id:productId,productId};
  }).filter(Boolean);
}

function currentOfficialAnalysisUniverseProducts(monitor) {
  return (monitor.candidateProducts||[]).map(candidate=>{
    const productId=productKey(candidate),latest=(monitor.productSnapshots?.[productId]||[]).at(-1);
    return {...(latest||{}),...candidate,id:productId,productId};
  });
}

async function unifiedAnalysisReportFilesExist(reports = {}) {
  const files=[reports.sourceFile,reports.analysisWorkbookFile,reports.monitoringWorkbookFile,reports.analysisReportFile,reports.analysisSummaryFile].map(text).filter(Boolean);
  if(files.length!==5)return false;
  try{await Promise.all(files.map(filePath=>access(filePath)));return true;}catch{return false;}
}

export async function persistOfficialAnalysisReports(monitor, { force=false, dataDirectory=dataDir } = {}) {
  const monitorId=safeMonitorId(monitor?.id);
  const analysis=monitor.analysisSummary,marketAnalysis=analysis?.marketAnalysis;
  if(!marketAnalysis||analysis.analysisGate?.blocked||!(monitor.monitoredProductIds||[]).length)return false;
  const selectedProducts=currentOfficialAnalysisProducts(monitor),analysisProducts=currentOfficialAnalysisUniverseProducts(monitor);
  if(!analysisProducts.length)return false;
  const collectedAt=text(marketAnalysis.collectedAt||monitor.sourceMeta?.updatedAt||monitor.imageSearch?.generatedAt)||now();
  const reportDate=productMonitorBusinessDate(collectedAt);
  const reportedBatchId=text(marketAnalysis.batchId||monitor.lastCollection?.batchId),evidenceHash=text(monitor.imageSearch?.fileHash||monitor.sourceMeta?.officialExportPackage?.packageHash);
  const batchId=reportedBatchId&&reportedBatchId!=="未采集"?reportedBatchId:`${monitor.id}_${reportDate}_${evidenceHash.slice(0,12)||"official"}`;
  const reportSourceFiles=unique((analysis.dataValidity?.sourceFiles||[monitor.imageSearch?.exportFile]).map(text)).sort();
  const signature=createHash("sha256").update(JSON.stringify({analysis:analysisContentSignature(analysis),batchId,selectedProductIds:monitor.monitoredProductIds,sourceFiles:reportSourceFiles})).digest("hex");
  if(!force&&monitor.analysisReports?.signature===signature&&await unifiedAnalysisReportFilesExist(monitor.analysisReports))return false;
  const outputDir=safeDataPath(dataDirectory,"product-monitor-reports",monitorId,reportDate),sourceFile=safeDataPath(outputDir,"source.json");
  await mkdir(outputDir,{recursive:true});
  let existing={};
  try{existing=JSON.parse(await readFile(sourceFile,"utf8"));}catch{}
  // Offline analysis rebuilds write into a staging data directory. In that case the
  // staged source.json does not exist yet, while the monitor already carries the
  // verified official detail rows. Falling back to [] here used to overwrite a
  // successful 5/5 detail collection when the staged files were committed.
  const researchDetails=Array.isArray(monitor.research?.details)?monitor.research.details:[];
  const researchShops=Array.isArray(monitor.research?.shops)?monitor.research.shops:[];
  const details=Array.isArray(existing.details)&&existing.details.length?existing.details:researchDetails;
  const shops=Array.isArray(existing.shops)&&existing.shops.length?existing.shops:researchShops;
  const evidenceIndex={
    ...(monitor.research?.evidenceIndex||{}),
    ...(existing.evidenceIndex||{}),
    officialProductExport:text(monitor.imageSearch?.exportFile),
    officialProductExports:reportSourceFiles,
  };
  const source={
    ...existing,
    schemaVersion:"product-monitor-analysis-source.v1",
    reportDate,capturedAt:collectedAt,taskId:monitor.id,batchId,
    query:text(monitor.product?.name),market:text(monitor.market)||"GLOBAL",
    source:text(marketAnalysis.source||monitor.sourceMeta?.source)||"官方导出",
    sourceType:text(marketAnalysis.sourceType||monitor.sourceMeta?.sourceType||monitor.imageSearch?.sourceType),
    collectionMode:text(monitor.imageSearch?.collectionMode)||"official-export-only",
    sourcePolicy:"official_export_only",
    selectedProductIds:[...(monitor.monitoredProductIds||[])],selectedProducts,analysisProducts,
    periods:{...(existing.periods||{}),recent7:selectedProducts},
    details,
    shops,
    missingFields:unique([...(monitor.research?.missingFields||[]),...(existing.missingFields||[]),...(!details.length?["达人逐行明细","视频逐行明细","直播逐行明细","评论逐行明细"]:[])]),
    evidenceIndex,
    analysisProfile:monitor.analysisProfile||null,analysisSummary:analysis||null,
  };
  await writeJsonAtomic(sourceFile,source);
  const reportPackage=await buildProductMonitorReportPackage(source,sourceFile);
  const safeBatchId=batchId.replace(/[^\w.-]+/g,"_").replace(/\.{2,}/g,"_")||"official";
  const batchDirectory=safeDataPath(outputDir,"batches",safeBatchId);
  await mkdir(batchDirectory,{recursive:true});
  await Promise.all([
    copyFile(sourceFile,path.join(batchDirectory,"source.json")),
    copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),
    copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),
    copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),
    copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json")),
  ]);
  monitor.analysisReports={status:finalAnalysisReportStatus(monitor),generatedAt:now(),reportDate,batchId,batchDirectory,signature,sourceFile,analysisWorkbookFile:reportPackage.analysisWorkbookFile,monitoringWorkbookFile:reportPackage.monitoringWorkbookFile,analysisReportFile:reportPackage.analysisReportFile,analysisSummaryFile:reportPackage.analysisSummaryFile,sourceType:source.sourceType,sourcePolicy:"official_export_only",selectedProductCount:selectedProducts.length};
  return true;
}

export async function initializeProductMonitors() {
  try {
    monitors = JSON.parse(await readFile(file, "utf8")).map(migrateMonitor);
    // A browser collection process cannot survive an automation-service restart.
    // Do not leave the archive permanently locked in a misleading "running" state.
    for (const monitor of monitors) {
      recoverInterruptedProductCollection(monitor);
      if (monitor.research?.status !== "running") continue;
      monitor.research = {
        ...monitor.research,
        status:"failed",
        progress:0,
        stage:"上次详情采集因服务中断，可直接重新执行",
        error:"采集服务重启导致任务中断",
        failedAt:now(),
      };
    }
    for(const monitor of monitors){
      if(!monitor.research?.completedAt||monitor.detailCollectionSelection)continue;
      const jobs=await listProductMonitorJobs({monitorId:monitor.id,limit:500});
      const job=jobs.filter(job=>["details","retry"].includes(job.runKind)&&["completed","partial"].includes(job.status)&&job.completedAt>=monitor.research.startedAt&&job.createdAt<=monitor.research.completedAt).sort((a,b)=>b.createdAt.localeCompare(a.createdAt))[0];
      if(job?.selected)monitor.detailCollectionSelection={productIds:job.selected.productIds||[],shopIds:job.selected.shopIds||[]};
    }
    await Promise.all(monitors.map(hydrateResearchDetails));
    await Promise.all(monitors.map(repairLatestProductSearchWorkbook));
    monitors.forEach(repairOfficialShopEvents);
    await recoverScreeningInputAnchors();
    monitors.forEach(refreshSummary);
    await Promise.all(monitors.map(backfillUnifiedAnalysisReports));
    await Promise.all(monitors.map(monitor=>persistOfficialAnalysisReports(monitor)));
    await save();
  }
  catch (error) { if (error.code !== "ENOENT") throw error; monitors = []; }
}

async function recoverScreeningInputAnchors() {
  const pending=new Map(monitors.filter(m=>m.codexModuleAnalyses?.snapshot_screening?.raw_report&&!m.codexModuleAnalysisInputs?.snapshot_screening).map(m=>[m.id,m]));
  if(!pending.size)return;
  const root=path.join(dataDir,"chatgpt-web-analysis-jobs");
  const entries=await readdir(root,{withFileTypes:true}).catch(()=>[]);
  for(const entry of entries){
    if(!entry.isDirectory()||!/^webgpt_[a-z0-9]+$/i.test(entry.name))continue;
    try{
      const {request}=JSON.parse(await readFile(path.join(root,entry.name,"request.json"),"utf8"));
      const monitor=pending.get(request?.monitorId),analysis=monitor?.codexModuleAnalyses?.snapshot_screening;
      if(request?.module!=="snapshot_screening"||!analysis||request.inputFingerprint!==analysis.inputFingerprint)continue;
      if(validateCodexMonitoringAnalysis(monitor,"snapshot_screening",analysis,request.input).status!=="completed")continue;
      anchorScreeningAnalysisInput(monitor,analysis,request.input);pending.delete(monitor.id);
    }catch{}
  }
}
export async function normalizeLegacyAcceptedOfficialExports(id) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  await hydrateResearchDetails(monitor);refreshSummary(monitor);await save();return monitor;
}
export function listProductMonitors() { return [...monitors].sort((a,b)=>text(b.updatedAt).localeCompare(text(a.updatedAt))); }
export function readProductMonitor(id) { return monitors.find(item => item.id === id) || null; }
export async function deleteProductMonitor(id) { const index=monitors.findIndex(item=>item.id===id); if(index<0) throw Object.assign(new Error("商品监控不存在"),{status:404}); const [removed]=monitors.splice(index,1); await save(); return removed; }

async function zhengheData() {
  const response = await fetch(`${growthOrigin}/api/growth/zhenghe-data`, { signal:AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`增长工作台郑和数据读取失败 (${response.status})`);
  const data = await response.json();
  if (!data?.updatedAt || !Array.isArray(data?.products)) throw new Error("增长工作台没有可验证的郑和榜单数据");
  return data;
}

function marketMatches(value, monitor) {
  const requested = unique(monitor.scanMarkets?.length ? monitor.scanMarkets : [monitor.scanMarket || "GLOBAL"]).map(code => MARKET_LABELS[code] || code).filter(item => item !== "全球");
  return !requested.length || requested.includes(text(value));
}

function mergeProducts(data) {
  const map = new Map();
  for (const [dataset, rows] of [["畅销商品榜", data.products], ["新品榜", data.productNew], ["热推榜", data.productHot], ["视频商品榜", data.productVideo]]) {
    for (const row of rows || []) {
      const key = productKey(row); if (!key) continue;
      const saved = map.get(key) || { ...row, sourceRankings:[] };
      const richer = Object.fromEntries(Object.entries(row).filter(([,value]) => value !== null && value !== "" && value !== undefined));
      map.set(key, { ...saved, ...richer, sourceRankings:unique([...(saved.sourceRankings || []), dataset]) });
    }
  }
  return [...map.values()];
}

function scoreMonitorProduct(item, monitor) {
  const profile = productMatchProfile(`${item.title} ${item.category} ${item.categoryName} ${item.shop}`, monitor);
  const momentum = Math.min(20, Math.log10(1 + Math.max(0, number(item.growthRate))) * 8);
  const content = Math.log10(1 + number(item.relatedVideos)) * 3 + Math.log10(1 + number(item.relatedCreators)) * 2;
  const commerce = Math.log10(1 + number(item.sales)) * 2 + Math.log10(1 + number(item.gmvUsd ?? item.gmvValue));
  return { ...item, relevanceScore:profile.score, monitorScore:Number((profile.score * 25 + momentum + content + commerce).toFixed(2)), matchTier:profile.matchTier, matchedTerms:profile.matchedTerms, autoSelectable:profile.autoSelectable, matchEvidence:profile.matchedTerms.length?`命中核心词：${profile.matchedTerms.join("、")}`:"无核心词命中" };
}

function discoverProducts(data, monitor, imageProducts = []) {
  const merged=mergeProducts(data);
  if(imageProducts.length){
    const provider=monitor.imageSearch?.provider||monitor.discoveryProvider||"zhenghe";
    const providerLabel=provider==="fastmoss"?"FastMoss":"郑和";
    const directMatches=imageProducts.map((result,index)=>{
      const market=text(result.market)||MARKET_LABELS[text(result.marketCode).toUpperCase()]||MARKET_LABELS[monitor.scanMarket]||monitor.scanMarket;
      const directSales=metric(result.sales), directGmv=metric(result.gmvValue??result.gmv), directPrice=metric(result.priceValue??result.price),currency=text(result.currency).toUpperCase();
      const productUrl=text(result.productUrl)||(provider==="zhenghe"?`https://tk.zhenghedata.com/product/search/detail?id=${encodeURIComponent(result.id)}`:"");
      const productId=text(result.id),shopId=text(result.shopId),realProductId=/^\d{6,}$/.test(productId)?productId:"",realShopId=/^\d{6,}$/.test(shopId)?shopId:"";
      return {id:productId,rank:index+1,searchRank:index+1,rankType:"search_result",title:text(result.name),imageUrl:text(result.imageUrl),category:text(result.category),shop:text(result.shop),shopId,market,currency,gmvCurrency:currency,sales:directSales,salesRaw:text(result.salesRaw),sales7d:directSales,sales7dRaw:text(result.salesRaw),gmvValue:directGmv,gmvUsd:currency==="USD"?directGmv:null,gmvRaw:text(result.gmvRaw),gmv7dValue:directGmv,gmv7dUsd:currency==="USD"?directGmv:null,gmv7dRaw:text(result.gmvRaw),priceValue:directPrice,priceUsd:currency==="USD"?directPrice:null,priceRaw:text(result.priceRaw),growthRate:metric(result.growthRate),exposure:metric(result.exposure),exposureRaw:text(result.exposureRaw),conversionRate:metric(result.conversionRate),relatedCreators:metric(result.relatedCreators),relatedVideos:metric(result.relatedVideos),relatedLives:metric(result.relatedLives),newVideos7d:metric(result.newVideos7d),risingMaterialCount:metric(result.risingMaterialCount),commissionRate:metric(result.commissionRate),commissionRaw:text(result.commissionRaw),totalSales:metric(result.totalSales),totalSalesRaw:text(result.totalSalesRaw),listedAt:text(result.listedAt),trendImageUrl:text(result.trendImageUrl),shopType:text(result.shopType),operationMode:text(result.operationMode),shopTotalSales:metric(result.shopTotalSales),shopTotalSalesRaw:text(result.shopTotalSalesRaw),snapshotPeriod:text(result.snapshotPeriod),snapshotDateRange:text(result.snapshotDateRange),periodMetadataError:text(result.periodMetadataError),productUrl,sourceProvider:provider,...(provider==="zhenghe"&&realProductId?{sourceIds:{zhenghe:{productId:realProductId,...(realShopId?{shopId:realShopId}:{}),...(market?{market}: {})}}}:{}),sourceRankings:[`${providerLabel}图搜同款官方导出`],relevanceScore:100-index,monitorScore:1000-index,matchTier:index<5?"strong":"related",matchedTerms:[],autoSelectable:index<5,directImageMatch:true,matchEvidence:`${providerLabel}图搜同款官方导出第 ${index+1} 名`};
    });
    // FastMoss 的候选范围只能以官网本次导出的真实行决定；档案类目是分析输入，
    // 不能在导入后再次静默删除官网已经返回的候选。
    if(provider==="fastmoss")return directMatches.sort((a,b)=>number(b.sales)-number(a.sales)||number(a.rank)-number(b.rank));
    const selectedCategory=text(monitor.product.category);
    const scoped=selectedCategory?directMatches.filter(item=>categoryMatches(item.category,selectedCategory)):directMatches;
    return scoped.map(item=>({...item,matchEvidence:`${providerLabel}图搜同款官方导出 · ${selectedCategory||"全部类目"}`})).sort((a,b)=>number(b.sales)-number(a.sales)||number(a.rank)-number(b.rank));
  }
  return merged.filter(item => marketMatches(item.market, monitor)).map(item=>scoreMonitorProduct(item,monitor)).filter(item=>item.matchTier!=="weak").sort((a,b)=>number(b.sales)-number(a.sales)||Number(b.autoSelectable)-Number(a.autoSelectable)||b.relevanceScore-a.relevanceScore||b.monitorScore-a.monitorScore||number(a.rank)-number(b.rank));
}

function discoverShops(data, monitor, products = []) {
  // 每个识图竞品的所属店铺都进入关联店铺候选，而不只取自动推荐的前 5 个。
  const directShops=[];
  const directShopKeys=new Set();
  for(const product of products){
    const name=text(product.shop),shopId=text(product.shopId),key=(shopId||name).toLowerCase();
    if(!key||directShopKeys.has(key))continue;
    directShopKeys.add(key);directShops.push({name,shopId,product});
  }
  const directShopNames=directShops.map(item=>item.name).filter(Boolean);
  const directStableIds=new Set(directShops.map(item=>item.shopId.toLowerCase()).filter(Boolean));
  const providerLabel=(monitor.imageSearch?.provider||monitor.discoveryProvider)==="fastmoss"?"FastMoss":"郑和";
  const productShops=new Set(directShopNames.map(name=>name.toLowerCase()));
  const ranked=(data.shops || []).filter(shop => marketMatches(shop.market || shop.country, monitor)).map(shop => {
    const profile = productMatchProfile(`${shop.name} ${shop.category} ${shop.shopType} ${shop.operationMode}`, monitor);
    const stableId=text(shop.shopId||shop.id),linked=directStableIds.has(stableId.toLowerCase())||productShops.has(text(shop.name).toLowerCase());
    const activity = Math.log10(1 + number(shop.sales)) + Math.log10(1 + number(shop.relatedVideos));
    const autoSelectable=linked;
    return { ...shop, sourceShopId:stableId, shopId:stableId, id:stableId||text(shop.name), ...(providerLabel==="郑和"&&/^\d{6,}$/.test(stableId)?{sourceIds:{zhenghe:{shopId:stableId,market:text(shop.market||shop.country)}}}:{}), relevanceScore:profile.score, linkedCandidate:linked, monitorScore:Number((profile.score*20+(linked?100:0)+activity).toFixed(2)),matchTier:linked?"strong":profile.matchTier,autoSelectable,matchEvidence:linked?`${providerLabel}图搜竞品所属店铺；指标来自${providerLabel}官网官方导出`:"" };
  }).filter(item=>item.linkedCandidate||item.matchTier==="strong");
  const rankedNames=new Set(ranked.map(item=>text(item.name).toLowerCase()));
  const identityOnly=directShops.filter(item=>!rankedNames.has(item.name.toLowerCase())).map((item,index)=>{
    const {name,shopId,product:linkedProduct}=item;
    const realShopId=/^\d{6,}$/.test(shopId)?shopId:"";
    return ({
    id:shopId||name,
    shopId,
    sourceShopId:shopId,
    ...(realShopId?{sourceIds:{zhenghe:{shopId:realShopId,market:text(linkedProduct.market)}}}:{}),
    name,
    market:text(linkedProduct.market)||MARKET_LABELS[monitor.scanMarket]||monitor.scanMarket||"全球",
    category:text(linkedProduct.category)||"未采集",
    shopType:text(linkedProduct.shopType)||"识图商品卖家",
    operationMode:`${providerLabel}图搜结果`,
    rank:null,
    sales:metric(linkedProduct.shopTotalSales),
    salesRaw:text(linkedProduct.shopTotalSalesRaw),
    gmvUsd:null,
    averagePriceUsd:null,
    productCount:null,
    relatedCreators:null,
    relatedVideos:null,
    relatedLives:null,
    relevanceScore:100-index,
    linkedCandidate:true,
    monitorScore:900-index,
    matchTier:"strong",
    autoSelectable:true,
    dataCompleteness:"identity-only",
    matchEvidence:`${providerLabel}图搜同款官方商品表中的真实卖家；店铺经营指标未单独导出`,
  });});
  return [...ranked,...identityOnly].sort((a,b)=>Number(b.linkedCandidate)-Number(a.linkedCandidate)||b.relevanceScore-a.relevanceScore||b.monitorScore-a.monitorScore||number(a.rank)-number(b.rank)).slice(0,2000);
}

function productSnapshot(product, sourceVersion, provenance={}) {
  const categoryRank=metric(product.categoryRank??(["category","category_sales"].includes(product.rankType)?product.rank:null));
  const searchRank=metric(product.searchRank??(product.directImageMatch?product.rank:null));
  const rankType=categoryRank===null?(searchRank===null?"unavailable":"search_result"):(product.rankType==="category_sales"?"category_sales":"category");
  const snapshot={ productId:productKey(product), title:product.title, imageUrl:product.imageUrl, productUrl:product.productUrl, category:product.category, market:product.market, shop:product.shop, shopId:text(product.shopId), shopLogoUrl:text(product.shopLogoUrl), shopUrl:text(product.shopUrl), shopType:text(product.shopType), shopTotalSales:metric(product.shopTotalSales), shopTotalSalesRaw:text(product.shopTotalSalesRaw), rank:categoryRank, categoryRank, searchRank, rankType, sales:metric(product.sales), salesRaw:text(product.salesRaw), sales7d:metric(product.sales7d), sales7dRaw:text(product.sales7dRaw), currency:text(product.currency).toUpperCase(), gmvCurrency:text(product.gmvCurrency||product.currency).toUpperCase(), gmvValue:metric(product.gmvValue), gmvUsd:metric(product.gmvUsd), gmvRaw:text(product.gmvRaw), gmv7dValue:metric(product.gmv7dValue), gmv7dUsd:metric(product.gmv7dUsd), priceValue:metric(product.priceValue), priceUsd:metric(product.priceUsd), priceRaw:text(product.priceRaw), totalSales:metric(product.totalSales), totalSalesRaw:text(product.totalSalesRaw), totalRevenueValue:metric(product.totalRevenueValue), totalRevenueRaw:text(product.totalRevenueRaw), growthRate:metric(product.growthRate), exposure:metric(product.exposure), exposureRaw:text(product.exposureRaw), conversionRate:metric(product.conversionRate), relatedCreators:metric(product.relatedCreators ?? product.totalCreators), relatedVideos:metric(product.relatedVideos), relatedLives:metric(product.relatedLives), newCreators:metric(product.newCreators), newVideos:metric(product.newVideos), newLives:metric(product.newLives), relatedVideoViews:metric(product.relatedVideoViews), commissionRate:metric(product.commissionRate), commissionRaw:text(product.commissionRaw), rating:metric(product.rating), reviewCount:metric(product.reviewCount), listedAt:text(product.listedAt), snapshotPeriod:text(product.snapshotPeriod), snapshotDateRange:text(product.snapshotDateRange), trendImageUrl:text(product.trendImageUrl), sourceRankings:product.sourceRankings || [], sourceVersion, ...provenance, capturedAt:text(provenance.collectedAt)||now() };
  snapshot.comparisonEligible=officialProductComparisonSnapshot(snapshot);
  return snapshot;
}
const PRODUCT_CONTENT_AGGREGATE_FIELDS=["relatedCreators","relatedVideos","relatedLives","relatedVideoViews"];
const PRODUCT_CONTENT_MISSING_ALIASES={
  relatedCreators:["relatedCreators","creators","creatorsTotal","totalCreators"],
  relatedVideos:["relatedVideos","videos","videosTotal"],
  relatedLives:["relatedLives","lives","livesTotal"],
  relatedVideoViews:["relatedVideoViews","videoViews","videosViews"],
};
const normalizedMissingField=value=>text(value).split(/[:.]/).at(-1).replace(/[^a-z\d]/gi,"").toLowerCase();
function snapshotFieldMissing(snapshot, key) {
  if(!Object.hasOwn(snapshot||{},key)||snapshot[key]===null||snapshot[key]===undefined||snapshot[key]==="")return true;
  const aliases=new Set((PRODUCT_CONTENT_MISSING_ALIASES[key]||[key]).map(normalizedMissingField));
  return (Array.isArray(snapshot.missingFields)?snapshot.missingFields:[]).some(field=>aliases.has(normalizedMissingField(field)));
}
function preserveProductContentAggregates(current, previous) {
  if (!previous||!officialProductComparisonSnapshot(current)||!officialProductComparisonSnapshot(previous)) return current;
  const carried=[];
  for (const key of PRODUCT_CONTENT_AGGREGATE_FIELDS) {
    const before=metric(previous[key]);
    // 官网明确返回的 0 是事实；只有字段不存在、为空或列入 missingFields 时才沿用上一份官网 XLSX。
    if (before !== null && snapshotFieldMissing(current,key)) {
      current[key]=before;
      carried.push(key);
    }
  }
  if (carried.length) current.carriedForwardMetrics=carried;
  return current;
}

function restoreProductContentHistory(history = []) {
  const remembered = {};
  return (Array.isArray(history) ? history : []).map(snapshot => {
    const restored = { ...snapshot };
    restored.comparisonEligible=officialProductComparisonSnapshot(restored);
    if(!restored.comparisonEligible)return restored;
    const carried = new Set(restored.carriedForwardMetrics || []);
    for (const key of PRODUCT_CONTENT_AGGREGATE_FIELDS) {
      const value = metric(restored[key]);
      if (snapshotFieldMissing(restored,key) && Object.hasOwn(remembered,key)) {
        restored[key] = remembered[key];
        carried.add(key);
      } else if (value !== null) {
        remembered[key] = value;
      }
    }
    if (carried.size) restored.carriedForwardMetrics = [...carried];
    return restored;
  });
}
function shopSnapshot(shop, sourceVersion, provenance={}) {
  const snapshot={ shopId:shopKey(shop), sourceShopId:text(shop.sourceShopId), name:shop.name, logoUrl:text(shop.logoUrl), shopUrl:text(shop.shopUrl||shop.detailUrl), category:shop.category, market:shop.market || shop.country || "—", shopType:shop.shopType, operationMode:shop.operationMode, rank:metric(shop.rank), sales:metric(shop.sales), salesRaw:text(shop.salesRaw), gmvValue:metric(shop.gmvValue), gmvUsd:metric(shop.gmvUsd), gmvRaw:text(shop.gmvRaw), averagePriceValue:metric(shop.averagePriceValue), averagePriceUsd:metric(shop.averagePriceUsd), averagePriceRaw:text(shop.averagePriceRaw), totalSales:metric(shop.totalSales), totalSalesRaw:text(shop.totalSalesRaw), totalRevenueValue:metric(shop.totalRevenueValue), totalRevenueRaw:text(shop.totalRevenueRaw), productCount:metric(shop.productCount), activeProductCount:metric(shop.activeProductCount), activeProductDefinition:text(shop.activeProductDefinition), productIds:Array.isArray(shop.productIds)?unique(shop.productIds.map(text)):null, relatedCreators:metric(shop.relatedCreators), relatedVideos:metric(shop.relatedVideos), relatedLives:metric(shop.relatedLives), newCreators:metric(shop.newCreators), newVideos:metric(shop.newVideos), newLives:metric(shop.newLives), rating:metric(shop.rating), reviewCount:metric(shop.reviewCount), followers:metric(shop.followers), followersRaw:text(shop.followersRaw), likes:metric(shop.likes), likesRaw:text(shop.likesRaw), accountVideos:metric(shop.accountVideos), accountVideosRaw:text(shop.accountVideosRaw), snapshotPeriod:text(shop.snapshotPeriod), snapshotDateRange:text(shop.snapshotDateRange), productDetailCount:metric(shop.productDetailCount), creatorDetailCount:metric(shop.creatorDetailCount), videoDetailCount:metric(shop.videoDetailCount), liveDetailCount:metric(shop.liveDetailCount), sourceUpdatedAt:text(shop.sourceUpdatedAt), dataCompleteness:text(shop.dataCompleteness), officialExportCompleteness:text(shop.officialExportCompleteness), detailMissingFields:Array.isArray(shop.detailMissingFields)?unique(shop.detailMissingFields.map(text)):[], sourceVersion, ...provenance, capturedAt:text(provenance.collectedAt)||now() };
  snapshot.comparisonEligible=officialShopComparisonSnapshot(snapshot);
  const fastMossLightweight=FASTMOSS_SNAPSHOT_VERSION.test(text(sourceVersion));
  const resolvedCurrency=fastMossLightweight?fastMossCurrencyCode(shop.gmvCurrency||shop.currency,fastMossMarketCode(shop.market),shop.gmvRaw,shop.averagePriceRaw):"CNY";
  snapshot.comparisonCurrency=snapshot.comparisonEligible?resolvedCurrency:"";
  snapshot.gmvCurrency=snapshot.comparisonEligible?resolvedCurrency:"";
  return snapshot;
}

function diffEvents(previous, current, type) {
  const comparisonEligible=type==="product"?officialProductComparisonSnapshot:officialShopComparisonSnapshot;
  if(!comparisonEligible(current))return [];
  const identity = type === "product" ? current.title : current.name;
  if (!previous||!comparisonEligible(previous)) return [{ id:eventId(), entityType:type, entityId:type === "product" ? current.productId : current.shopId, type:"baseline", severity:"info", title:"建立监控基线", message:`已建立${type === "product" ? "竞品" : "店铺"} ${identity} 的首个真实数据基线`, before:null, after:null, at:current.capturedAt }];
  if(type==="product"&&!productSnapshotsComparable(previous,current))return [];
  if(type==="shop"&&!shopSnapshotsComparable(previous,current))return [];
  const fields = type === "product"
    ? [{key:"rank",aliases:["rank"],label:"排名"},{key:"sales",aliases:["sales","sales7d"],label:"销量"},{key:"gmv",aliases:["gmvValue","gmvUsd","gmv7dValue","gmv7dUsd"],label:"GMV"},{key:"price",aliases:["priceValue","priceUsd"],label:"售价"},{key:"totalSales",aliases:["totalSales"],label:"累计销量"},{key:"relatedCreators",aliases:["relatedCreators"],label:"关联达人"},{key:"relatedVideos",aliases:["relatedVideos"],label:"关联视频"},{key:"relatedLives",aliases:["relatedLives"],label:"关联直播"},{key:"relatedVideoViews",aliases:["relatedVideoViews"],label:"视频播放"}]
    : [{key:"rank",aliases:["rank"],label:"排名"},{key:"sales",aliases:["sales"],label:"销量"},{key:"gmv",aliases:["gmvValue","gmvUsd"],label:"GMV"},{key:"averagePrice",aliases:["averagePriceValue","averagePriceUsd"],label:"平均售价"},{key:"productCount",aliases:["productCount"],label:"商品数"},{key:"relatedCreators",aliases:["relatedCreators"],label:"关联达人"},{key:"relatedVideos",aliases:["relatedVideos"],label:"关联视频"},{key:"relatedLives",aliases:["relatedLives"],label:"关联直播"}];
  const valueOf=(row,aliases)=>{for(const alias of aliases){const value=row?.[alias];if(value!==null&&value!==undefined&&value!=="")return Number(value);}return null;};
  return fields.flatMap(({key,aliases,label}) => {
    const before=valueOf(previous,aliases),after=valueOf(current,aliases);
    if(before===null||after===null||!Number.isFinite(before)||!Number.isFinite(after)||before===after)return [];
    if(type==="product"&&key==="rank"&&(previous.rankType!=="category"||current.rankType!=="category"))return [];
    // 同一版郑和榜单内重新识图会改变结果集序号，但这不是市场排名变化。
    if(key === "rank" && sourceEvidenceVersion(previous.sourceVersion) === sourceEvidenceVersion(current.sourceVersion)) return [];
    const rawKey=key==="price"?"priceRaw":key==="averagePrice"?"averagePriceRaw":key==="gmv"?"gmvRaw":"";
    if(rawKey&&text(previous[rawKey])&&text(previous[rawKey])===text(current[rawKey]))return [];
    const delta = after - before; const rate = before ? delta / Math.abs(before) : null;
    const highSignal = key === "rank" ? Math.abs(delta) >= 10 : ["price","averagePrice","productCount","relatedCreators","relatedVideos","relatedLives"].includes(key) || (rate != null && Math.abs(rate) >= .2);
    const actionType = key === "productCount" ? (delta > 0 ? "new_listing" : "delisting") : key === "price" || key === "averagePrice" ? "price_change" : key === "relatedVideos" ? "video_change" : key === "relatedCreators" ? "creator_change" : key;
    const direction=key === "rank" ? (delta < 0 ? "提升" : "下降") : (delta > 0 ? "上升" : "下降");
    return [{ id:eventId(), entityType:type, entityId:type === "product" ? current.productId : current.shopId, type:actionType, severity:highSignal ? "high" : "medium", title:`${label}${direction}`, message:`${identity}：${label} ${before.toLocaleString()} → ${after.toLocaleString()}`, before, after, delta, rate, at:current.capturedAt }];
  });
}

export function shopSnapshotsComparable(previous={},current={}) {
  if(!officialShopComparisonSnapshot(previous)||!officialShopComparisonSnapshot(current))return false;
  if(text(previous.sourceType)!==text(current.sourceType))return false;
  for(const key of ["market","snapshotPeriod","comparisonCurrency"]){
    const normalize=value=>text(value)==="—"?"":text(value);
    if(normalize(previous[key])!==normalize(current[key]))return false;
  }
  return true;
}

function repairOfficialShopEvents(monitor) {
  const preserved=(monitor.events||[]).filter(event=>event.entityType!=="shop"),rebuilt=[];
  for(const history of Object.values(monitor.shopSnapshots||{})){
    let previous=null;
    for(const current of (Array.isArray(history)?history:[]).filter(officialShopComparisonSnapshot).sort((a,b)=>text(a.capturedAt).localeCompare(text(b.capturedAt)))){
      if(previous?.sourceVersion===current.sourceVersion){Object.assign(previous,current);continue;}
      rebuilt.push(...diffEvents(previous,current,"shop"));previous=current;
    }
  }
  monitor.events=[...preserved,...rebuilt].sort((a,b)=>text(a.at).localeCompare(text(b.at)));
}

function evidenceInsight(monitor) {
  const events = monitor.events.filter(item => item.type !== "baseline").slice(-80);
  const high = events.filter(item => item.severity === "high");
  const videoUp = events.filter(item => item.type === "video_change" && item.delta > 0);
  const creatorUp = events.filter(item => item.type === "creator_change" && item.delta > 0);
  const priceDown = events.filter(item => item.type === "price_change" && item.delta < 0);
  const newListings = events.filter(item => item.type === "new_listing");
  const summary = !monitor.lastRunAt ? "档案已创建，尚未建立首个监控基线。" : !events.length ? "监控对象已建立基线，当前没有可证实的新变化。" : `最近监测到 ${events.length} 项真实变化，其中 ${high.length} 项需要优先处理。`;
  const stageFocus=PRODUCT_STATUS_FOCUS[monitor.productStatus]||PRODUCT_STATUS_FOCUS.pending_evaluation;
  const baselineOnlyActions=monitor.automaticCollection===false
    ? ["基于本次官方商品总表完成市场与竞品初筛", "需要趋势判断时由运营另行授权下一次官方导出", "缺失字段不参与结论"]
    : ["保持当前监控频率", "至少积累3个有效快照后再判断趋势", "缺失字段不参与结论"];
  return {
    generator:"evidence-rules", generatedAt:now(), confidence:events.length >= 6 ? "high" : events.length ? "medium" : "low", executiveSummary:summary,
    productStatus:monitor.productStatus, stageFocus,
    opportunities:[videoUp.length ? `${videoUp.length} 个对象出现关联视频增长，建议检查内容扩散来源。` : "尚未出现可确认的视频扩散信号。", creatorUp.length ? `${creatorUp.length} 个对象出现新增达人信号。` : "尚未出现可确认的达人扩散信号。"],
    risks:[priceDown.length ? `${priceDown.length} 个对象出现价格下探，需要核验毛利与跟价风险。` : "当前没有可确认的价格下探事件。", newListings.length ? `${newListings.length} 家店铺商品数增加，竞争供给可能扩大。` : "当前没有可确认的集中上新事件。"],
    actions:high.length ? ["优先查看高等级变化的原始前后值", "复核新增视频和达人是否与目标商品直接相关", "确认采购、毛利和履约条件后再进入测品"] : baselineOnlyActions,
    contentSignals:videoUp.slice(-5).map(item => item.message), evidenceEventIds:events.slice(-20).map(item => item.id),
  };
}

function refreshSummary(monitor) {
  const today = productMonitorBusinessDate();
  const todayEvents=monitor.events.filter(item=>{try{return text(item.at)&&productMonitorBusinessDate(item.at)===today&&item.type!=="baseline";}catch{return false;}});
  monitor.summary={ monitoredProducts:monitor.monitoredProductIds.length, monitoredShops:monitor.monitoredShopIds.length, todayChanges:todayEvents.length, anomalies:todayEvents.filter(item=>item.severity === "high").length, snapshotCount:Object.values(monitor.productSnapshots).reduce((sum,rows)=>sum+rows.length,0)+Object.values(monitor.shopSnapshots).reduce((sum,rows)=>sum+rows.length,0) };
  // 商品监控始终使用真实快照与变化事件的确定性规则，不调用外部大模型。
  monitor.aiInsight=evidenceInsight(monitor);
  refreshProductAnalysis(monitor);
  refreshFastMossTwoStageDecision(monitor);
  refreshCodexMonitoringAnalysisStates(monitor);
}

function refreshFastMossTwoStageDecision(monitor) {
  if(monitor.monitoringProvider!=="fastmoss")return;
  monitor.fastmossTwoStage=buildFastMossTwoStageMonitoringDecision(monitor,{detailResearch:monitor.research||null});
}

export async function recoverStoredPriorityDetails(id) {
  return commitProductMonitorAnalysis(id,async()=>{
    const monitor=readProductMonitor(id);if(!monitor)throw new Error("商品档案不存在");
    refreshFastMossTwoStageDecision(monitor);
    refreshCodexMonitoringAnalysisStates(monitor);
    return monitor.fastmossTwoStage?.stageTwo;
  });
}

async function createProductMonitorWithResultUnlocked(input = {}) {
  const requestKey=creationRequestKey(input),requestFingerprint=productMonitorCreationFingerprint(input);
  if(requestKey){
    const existing=monitors.find(item=>text(item.creationRequest?.key)===requestKey);
    if(existing){
      if(text(existing.creationRequest?.fingerprint)!==requestFingerprint)throw Object.assign(new Error("建档幂等键已被不同请求使用"),{status:409});
      if(!text(existing.collectionTask?.jobId)){
        const queued=await enqueueProductMonitorJob(existing,{runKind:"discovery",reason:"archive_created_recovery"});
        existing.collectionTask={jobId:queued.job.id,status:queued.job.status,phase:queued.job.phase,queuedAt:queued.job.createdAt,owner:"local-script",scheduler:"codex",runKind:"discovery",reused:queued.reused};
        existing.lastCollection={status:"queued",mode:`${existing.discoveryProvider}-official-export-only`,requestedAt:text(existing.createdAt)||now(),stage:"等待本机脚本使用专用登录浏览器下载郑和官方商品总表",taskId:queued.job.id,collectionOwner:"local-script",scheduler:"codex"};
        existing.updatedAt=now();await save();
      }
      return {monitor:existing,reused:true};
    }
  }
  const createdAt = now();
  const discoveryProvider="zhenghe",monitoringProvider="fastmoss",detailProvider="zhenghe";
  const monitor = migrateMonitor({ id:`pm_${randomUUID()}`, discoveryProvider, monitoringProvider, detailProvider, collectionOwner:"local-script", collectionPolicy:"zhenghe_discovery_fastmoss_selected_snapshot_zhenghe_priority_details", automaticCollection:true, product:{ name:text(input.name), category:text(input.category), brand:text(input.brand), keywords:text(input.keywords), description:text(input.description), imageUrl:text(input.imageUrl), productUrl:text(input.productUrl), currency:text(input.currency)||"USD", currentPrice:text(input.currentPrice), plannedPrice:text(input.plannedPrice) }, markets:unique(input.markets?.length ? input.markets : [input.market || "GLOBAL"]), market:text(input.market || input.markets?.[0] || "GLOBAL"), scanMarket:"GLOBAL", scanSortBy:"orders", scanTargetCount:"all", owner:text(input.owner) || "运营团队", productStatus:PRODUCT_STATUSES.has(input.productStatus)?input.productStatus:"pending_evaluation", scheduleMode:SCHEDULE_MODES.has(input.scheduleMode)?input.scheduleMode:"daily", analysisGoals:unique(input.analysisGoals?.length ? input.analysisGoals : ["market","competitor","store","content"]), notes:text(input.notes), status:"queued", stage:"waiting_for_local_script", createdAt, updatedAt:createdAt, lastRunAt:null, nextRunAt:null, candidateProducts:[], candidateShops:[], monitoredProductIds:[], monitoredShopIds:[], productSnapshots:{}, shopSnapshots:{}, snapshots:[], events:[], auditLog:[{id:`pma_${randomUUID()}`,at:createdAt,action:"archive_created",title:"创建商品档案",changes:[],actor:text(input.owner)||"运营团队"}], aiInsight:null, sourceMeta:null, creationRequest:requestKey?{key:requestKey,fingerprint:requestFingerprint,createdAt}:null });
  if (!monitor.product.imageUrl && !monitor.product.name && !monitor.product.productUrl) throw Object.assign(new Error("请上传商品图片、填写商品名称或商品链接"), { status:400 });
  monitors.unshift(monitor);
  await save();
  const queued=await enqueueProductMonitorJob(monitor,{runKind:"discovery",reason:"archive_created",periodKey:"initial"});
  monitor.collectionTask={jobId:queued.job.id,status:queued.job.status,phase:queued.job.phase,queuedAt:queued.job.createdAt,owner:"local-script",scheduler:"codex",runKind:"discovery"};
  monitor.lastCollection={status:"queued",mode:`${discoveryProvider}-official-export-only`,requestedAt:createdAt,stage:"等待本机脚本使用专用登录浏览器下载郑和官方商品总表",taskId:queued.job.id,collectionOwner:"local-script",scheduler:"codex"};
  monitor.updatedAt=now();
  await save();
  return {monitor,reused:false};
}

export function createProductMonitorWithResult(input = {}) {
  const operation=productMonitorCreationQueue.catch(()=>{}).then(()=>createProductMonitorWithResultUnlocked(input));
  productMonitorCreationQueue=operation.then(()=>undefined,()=>undefined);
  return operation;
}

export async function createProductMonitor(input = {}) {
  return (await createProductMonitorWithResult(input)).monitor;
}

export async function importProductMonitorOfficialExport(id, input = {}) {
  const monitorId=safeMonitorId(id),monitor=readProductMonitor(monitorId);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const runKind=text(input.runKind)||"discovery";
  const expectedProvider=productMonitorProviderForRun(monitor,runKind);
  const provider=normalizedProductMonitorProvider(input.provider,expectedProvider);
  if(provider!==expectedProvider)throw Object.assign(new Error(`官方导出来源与 ${runKind} 任务不一致：应为 ${expectedProvider}，实际为 ${provider}`),{status:409});
  const hybridFastMossScheduled=runKind==="scheduled"&&provider==="fastmoss"&&monitor.discoveryProvider!==provider;
  const queuedProductIds=Array.isArray(input.selected?.productIds)?unique(input.selected.productIds.map(text).filter(Boolean)).sort():null;
  const queuedShopIds=Array.isArray(input.selected?.shopIds)?unique(input.selected.shopIds.map(text).filter(Boolean)).sort():null;
  const selectedProductIds=unique((monitor.monitoredProductIds||[]).map(text).filter(Boolean)).sort();
  const selectedShopIds=unique((monitor.monitoredShopIds||[]).map(text).filter(Boolean)).sort();
  if(queuedProductIds&&JSON.stringify(queuedProductIds)!==JSON.stringify(selectedProductIds))throw Object.assign(new Error("任务入队后监控商品选择已变化，请重新创建周期任务"),{status:409});
  if(queuedShopIds&&JSON.stringify(queuedShopIds)!==JSON.stringify(selectedShopIds))throw Object.assign(new Error("任务入队后监控店铺选择已变化，请重新创建周期任务"),{status:409});
  const requestedFile=text(input.filePath);
  if(!requestedFile)throw Object.assign(new Error("官方导出文件路径缺失"),{status:400});
  const sourceFile=path.resolve(requestedFile);
  if(!/\.xlsx?$/i.test(sourceFile))throw Object.assign(new Error("只接受官网导出的 XLSX/XLS 文件"),{status:400});
  await access(sourceFile);
  const sourceStats=await stat(sourceFile);
  if(!sourceStats.isFile()||sourceStats.size<1)throw Object.assign(new Error("官方导出文件为空或不是普通文件"),{status:400});
  const sourceBuffer=await readFile(sourceFile);
  const fileHash=createHash("sha256").update(sourceBuffer).digest("hex");
  const sourceArtifactId=createHash("sha256").update(JSON.stringify({sourceFile,size:sourceStats.size,mtimeMs:Math.trunc(sourceStats.mtimeMs),fileHash})).digest("hex");
  const collectedAt=normalizedIsoTimestamp(input.collectedAt);
  const batchId=text(input.batchId)||`${monitorId}_${collectedAt.replace(/\D/g,"").slice(0,17)}`;
  const businessDate=productMonitorBusinessDate(collectedAt);
  const requestedPeriod=text(input.periodKey);
  const periodKey=runKind==="scheduled"
    ? (/^(daily|weekly|monthly):/.test(requestedPeriod)?requestedPeriod:productMonitorScheduledPeriodKey(monitor,requestedPeriod||businessDate))
    : `discovery:${businessDate}`;
  // 手工/建档导入没有队列 jobId 时，使用业务周期生成稳定任务标识。
  // 这样同周期同文件会复用；下一周期即使文件内容相同，也会保留新的真实采集记录。
  const taskId=text(input.jobId)||`manual:${monitorId}:${periodKey}`;
  const safeBatchId=batchId.replace(/[^\w.-]+/g,"_").replace(/\.{2,}/g,"_");
  if(!safeBatchId)throw Object.assign(new Error("官方导出批次 ID 非法"),{status:400});
  const safeName=path.basename(sourceFile).replace(/[^\p{L}\p{N}._-]+/gu,"_");
  const exportMetaOwner=hybridFastMossScheduled?(monitor.monitoringSourceMeta||{}):(monitor.sourceMeta||{});
  const existingExportHistory=exportMetaOwner.verifiedOfficialProductExportHistory||[];
  const previousSameFile=existingExportHistory.find(record=>
    text(record.fileHash)===fileHash&&text(record.provider)===provider&&(
      text(record.sourceArtifactId)===sourceArtifactId||text(record.taskId)===taskId||(!text(record.taskId)&&text(record.periodKey||record.businessDate)===periodKey)
    )
  );
  let archivedFile="";
  if(previousSameFile?.sourceFile){
    try{archivedFile=existingSafeDataPath(previousSameFile.sourceFile);await access(archivedFile);}catch{archivedFile="";}
  }
  if(!archivedFile){
    const archiveDir=safeDataPath(dataDir,"product-monitor-official-exports",monitorId,productMonitorBusinessDate(collectedAt),safeBatchId);
    await mkdir(archiveDir,{recursive:true});
    archivedFile=safeDataPath(archiveDir,safeName);
    if(sourceFile!==archivedFile)await copyFile(sourceFile,archivedFile);
  }
  const buffer=await readFile(archivedFile);
  if(createHash("sha256").update(buffer).digest("hex")!==fileHash)throw new Error("官方导出归档文件哈希校验失败");
  const appliedFilters=Array.isArray(input.appliedFilters)?input.appliedFilters.map(text).filter(Boolean):[];
  const executorPeriodEvidence=input.executorPeriodEvidence&&typeof input.executorPeriodEvidence==="object"
    ? input.executorPeriodEvidence
    : null;
  let imageProducts=[],headers=[],rowCount=0,collectionMode="",sourceLabel="",sourceType="",periodMetadata=null;
  try {
  if(provider==="fastmoss"){
    const parsed=parseFastMossProductExport({collectionMode:"fastmoss_workbook_export",sourceType:"fastmoss_product_search_workbook",officialExportClicks:1,downloadPath:archivedFile,executorPeriodEvidence});
    imageProducts=parsed.products;headers=parsed.headers;rowCount=parsed.rows.length;collectionMode="fastmoss_workbook_export";periodMetadata=parsed.periodMetadata;
  }else{
    const workbook=XLSX.read(buffer,{type:"buffer",cellDates:false});
    const rows=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{defval:"",raw:false}));
    imageProducts=parseZhengheProductExportRows(rows);headers=Object.keys(rows[0]||{});rowCount=rows.length;collectionMode="zhenghe_workbook_export";
    if(!imageProducts.length)throw new Error("郑和官方导出文件为空或未识别到商品表头");
  }
  if(hybridFastMossScheduled){
    if(!selectedProductIds.length)throw new Error("FastMoss 周期监控没有已选竞品，已停止导入");
    const candidatesById=new Map((monitor.candidateProducts||[]).map(product=>[productKey(product),product]));
    const matchedProducts=[];
    for(const productId of selectedProductIds){
      const candidate=candidatesById.get(productId);
      if(!candidate)continue;
      const expectedMarket=fastMossMarketCode(candidate.marketCode||candidate.market||monitor.market);
      if(!expectedMarket||expectedMarket==="GLOBAL")continue;
      const exact=imageProducts.find(product=>productKey(product)===productId&&fastMossMarketCode(product.marketCode||product.market)===expectedMarket);
      if(!exact)continue;
      // 身份、详情链接与郑和发现证据保持不变，仅用 FastMoss 官方行更新周期指标。
      matchedProducts.push({...candidate,...exact,id:productId,productId,title:text(candidate.title||candidate.name||exact.name),name:text(candidate.name||candidate.title||exact.name),shop:text(candidate.shop||exact.shop),shopId:text(candidate.shopId||exact.shopId),productUrl:text(candidate.productUrl||exact.productUrl),detailUrl:text(candidate.detailUrl),directImageMatch:true,source:"FastMoss 官网官方导出",sourceProvider:"fastmoss"});
    }
    const matchedIds=new Set(matchedProducts.map(productKey));
    const missingProductIds=selectedProductIds.filter(productId=>!matchedIds.has(productId));
    const missingShopIds=missingSelectedShopIds(monitor,matchedProducts,"fastmoss");
    const sourceLabel="FastMoss 官网官方导出",sourceType="fastmoss_product_search_workbook";
    const verifiedOfficialProductExport={
      ...verifiedOfficialExportMetadata({monitor,provider,sourceFile:archivedFile,fileHash,rowCount,productCount:imageProducts.length,collectedAt,periodMetadata}),
      selectedCoverage:coverage(selectedProductIds.length,matchedProducts.length),
      exactMatchPolicy:"productId+market",
      matchedProductIds:[...matchedIds],missingProductIds,
    };
    const exportRecord={batchId,taskId,periodKey,businessDate,collectedAt,provider,sourceFile:archivedFile,sourceArtifactId,fileHash,rowCount,productCount:imageProducts.length,sourceType,collectionMode,periodMetadata,appliedFilters,executorPeriodEvidence,selectedProductIds,matchedProductIds:[...matchedIds],missingProductIds};
    const officialExportHistory=previousSameFile?existingExportHistory:uniqueOfficialExportRecords([...existingExportHistory,exportRecord]);
    monitor.monitoringSourceMeta={...(monitor.monitoringSourceMeta||{}),source:sourceLabel,provider,sourceType,dataDate:businessDate,updatedAt:collectedAt,exportFiles:unique([...(monitor.monitoringSourceMeta?.exportFiles||[]),archivedFile]),productRows:rowCount,collectionMode,scanMarket:text(monitor.market)||"GLOBAL",scanPeriod:text(periodMetadata?.snapshotPeriod),officialExportClicks:1,officialExportBatches:officialExportHistory.length,latestExportFile:archivedFile,periodMetadata,appliedFilters,executorPeriodEvidence,verifiedOfficialProductExport,verifiedOfficialProductExportHistory:officialExportHistory};
    let productSnapshotsAdded=0;
    const sourceVersion=`${fileHash}|fastmoss-official-export-v1`;
    const provenance=productComparisonProvenance(monitor,matchedProducts,{provider:"fastmoss",batchId,taskId,periodKey,businessDate,snapshotPeriod:text(periodMetadata?.snapshotPeriod),snapshotDateRange:text(periodMetadata?.snapshotDateRange),periodMetadataError:text(periodMetadata?.periodMetadataError),source:sourceLabel,sourceType,collectionMode,evidence:{exportFileName:safeName,exportedCount:rowCount,fileHash,periodMetadata,exactMatchPolicy:"productId+market"},missingFields:text(periodMetadata?.periodMetadataError)?[`periodMetadata.${text(periodMetadata.periodMetadataError)}`]:[],collectedAt});
    for(const product of matchedProducts){
      const productId=productKey(product),history=monitor.productSnapshots[productId]||[];
      const previous=latestOfficialProductComparisonSnapshotForProvider(history,"fastmoss");
      const current=preserveProductContentAggregates(productSnapshot(product,sourceVersion,provenance),previous);
      if((previousSameFile&&history.some(item=>officialProductComparisonSnapshot(item)&&officialProductProvider(item)==="fastmoss"))||hasOfficialProductBatch(history,current))continue;
      monitor.events.push(...diffEvents(previous,current,"product"));
      monitor.productSnapshots[productId]=[...history,current];productSnapshotsAdded+=1;
    }
    applyCategorySalesRanks(monitor);refreshCategorySalesRankEvents(monitor);
    const collectionStatus=!matchedProducts.length?"failed":(missingProductIds.length||missingShopIds.length?"partial":"completed");
    monitor.status=collectionStatus==="failed"?"needs_attention":"monitoring";
    monitor.stage=collectionStatus==="failed"?"monitoring_exact_match_failed":"monitoring";
    monitor.lastRunAt=collectedAt;
    monitor.nextRunAt=monitor.automaticCollection&&collectionStatus!=="failed"?nextProductMonitorRunAt(monitor.scheduleMode,new Date(collectedAt)):null;
    monitor.error=collectionStatus==="failed"?`FastMoss 官方商品表未按 productId+market 精确匹配任何已选竞品：${missingProductIds.join("、")}`:"";
    monitor.updatedAt=now();
    monitor.collectionTask={jobId:taskId,status:collectionStatus,phase:collectionStatus==="completed"?"official_file_imported":"official_file_imported_with_coverage_gap",completedAt:monitor.updatedAt,owner:"local-script",scheduler:"codex",runKind,provider};
    monitor.lastCollection={status:collectionStatus,phase:collectionStatus==="completed"?"official_file_imported":"official_file_imported_with_coverage_gap",mode:"fastmoss-official-export-only",requestedAt:text(input.requestedAt)||collectedAt,completedAt:monitor.updatedAt,taskId,batchId,periodKey,businessDate,source:sourceLabel,sourceType,sourceVersion,collectionMode,sourceFile:archivedFile,exportFileName:safeName,exportedCount:rowCount,candidateCount:imageProducts.length,productSnapshotsAdded,shopSnapshotsAdded:0,missingProductIds,missingShopIds,warnings:Array.isArray(input.warnings)?input.warnings.map(text).filter(Boolean):[],error:monitor.error,periodMetadata,appliedFilters,executorPeriodEvidence,exactMatchPolicy:"productId+market",baselineOnly:matchedProducts.every(product=>!latestOfficialProductComparisonSnapshotForProvider((monitor.productSnapshots[productKey(product)]||[]).slice(0,-1),"fastmoss")),stage:collectionStatus==="completed"?"FastMoss 周期商品表已精确匹配并追加历史":`FastMoss 周期商品表匹配不完整（商品 ${missingProductIds.length}，店铺 ${missingShopIds.length}）`};
    monitor.auditLog.push({id:`pma_${randomUUID()}`,at:monitor.updatedAt,action:"monitoring_export_imported",title:"导入 FastMoss 周期监控官方商品表",changes:[{field:"monitoringSourceMeta.productRows",label:"导入商品行",before:"",after:String(rowCount)},{field:"monitoringSourceMeta.matchedProducts",label:"精确匹配商品",before:"",after:String(matchedProducts.length)}],actor:"本机脚本"});
    refreshSummary(monitor);await persistOfficialAnalysisReports(monitor);await save();return monitor;
  }
  const first=imageProducts[0];
  monitor.imageSearch={
    status:"success",provider,mode:monitor.product.imageUrl?"direct-image-search":"direct-text-search",collectionMode,
    generatedAt:collectedAt,selectedProductId:text(first?.id),selectedProductName:text(first?.name),resultCount:imageProducts.length,
    exportedCount:rowCount,exportFile:archivedFile,exportFileName:safeName,exportHeaders:headers,
    marketLabel:provider==="zhenghe"?"全球":MARKET_LABELS[monitor.market]||monitor.market,
    applied:Array.isArray(input.appliedFilters)?input.appliedFilters:(provider==="fastmoss"
      ? [periodMetadata?.snapshotPeriod?`周期=${periodMetadata.snapshotPeriod}（官方 XLSX 证据）`:""].filter(Boolean)
      : ["近7天","销量降序","全部结果"]),
    warnings:Array.isArray(input.warnings)?input.warnings.map(text).filter(Boolean):[],officialExportClicks:1,
    sourceType:provider==="fastmoss"?"fastmoss_product_search_workbook":"zhenghe_product_search_workbook",
    fileHash,
    ...(provider==="fastmoss"?{periodMetadata}:{}),
  };
  // 导入官方商品表不会清除已绑定当前图片指纹的图片识别证据。
  const retainedDetailedShops=provider==="zhenghe"?(monitor.candidateShops||[]).filter(shop=>text(shop.sourceShopId)&&shop.dataCompleteness==="zhenghe-shop-detail"):[];
  const emptyData={products:[],productNew:[],productHot:[],productVideo:[],shops:[]};
  monitor.candidateProducts=discoverProducts(emptyData,monitor,imageProducts);
  const discoveredShops=discoverShops(emptyData,monitor,monitor.candidateProducts);
  monitor.candidateShops=[...discoveredShops.filter(shop=>!retainedDetailedShops.some(detailed=>shopsShareIdentity(shop,detailed))),...retainedDetailedShops];
  if(!monitor.candidateProducts.length)throw new Error("官方商品总表没有匹配到当前商品；已保留原始文件，未使用其他数据补位");
  monitor.product.name ||= text(first?.name);
  monitor.discoveryMode=provider==="fastmoss"?"fastmoss-direct-image-search-official-export":"zhenghe-direct-image-search";
  sourceLabel=provider==="fastmoss"?"FastMoss 官网官方导出":"郑和数据官网导出";
  sourceType=monitor.imageSearch.sourceType;
  const verifiedOfficialProductExport=verifiedOfficialExportMetadata({monitor,provider,sourceFile:archivedFile,fileHash,rowCount,productCount:imageProducts.length,collectedAt,periodMetadata});
  const exportRecord={batchId,taskId,periodKey,businessDate,collectedAt,provider,sourceFile:archivedFile,sourceArtifactId,fileHash,rowCount,productCount:imageProducts.length,sourceType,collectionMode,...(provider==="fastmoss"?{periodMetadata}: {})};
  const officialExportHistory=previousSameFile?existingExportHistory:uniqueOfficialExportRecords([...existingExportHistory,exportRecord]);
  monitor.sourceMeta={...(monitor.sourceMeta||{}),source:sourceLabel,sourceType,dataDate:businessDate,updatedAt:collectedAt,exportFiles:unique([...(monitor.sourceMeta?.exportFiles||[]),archivedFile]),productRows:rowCount,shopRows:0,discoveryMode:monitor.discoveryMode,scanMarket:provider==="fastmoss"?(monitor.market||"GLOBAL"):"GLOBAL",scanSortBy:"orders",scanPeriod:provider==="fastmoss"?text(periodMetadata?.snapshotPeriod):"recent7",scanTargetCount:"all",collectionPolicy:monitor.collectionPolicy,officialExportClicks:1,officialExportBatches:officialExportHistory.length,imageSearch:monitor.imageSearch,verifiedOfficialProductExport,verifiedOfficialProductExportHistory:officialExportHistory};
  refreshProductMonitorExportManifest(monitor);
  } catch(error) {
    if(hybridFastMossScheduled){
      monitor.monitoringSourceMeta={...(monitor.monitoringSourceMeta||{}),provider,source:"FastMoss 官网官方导出",sourceType:"fastmoss_product_search_workbook",updatedAt:collectedAt,latestExportFile:archivedFile,appliedFilters,executorPeriodEvidence,verifiedOfficialProductExport:failedOfficialExportMetadata({provider,sourceFile:archivedFile,fileHash,rowCount,productCount:imageProducts.length,collectedAt,reason:error.message})};
      monitor.status="failed";monitor.stage="collection_failed";monitor.error=error.message;monitor.updatedAt=now();
      monitor.collectionTask={...(monitor.collectionTask||{}),jobId:taskId,status:"failed",phase:"official_file_validation_failed",owner:"local-script",scheduler:"codex",runKind,provider};
      monitor.lastCollection={...(monitor.lastCollection||{}),status:"failed",failedAt:monitor.updatedAt,stage:"FastMoss 周期商品表验证或精确匹配失败",error:error.message,taskId,batchId,periodKey,businessDate,sourceFile:archivedFile,runKind,provider,appliedFilters,executorPeriodEvidence};
      refreshSummary(monitor);await save();throw error;
    }
    monitor.imageSearch={status:"failed",provider,mode:monitor.product.imageUrl?"direct-image-search":"direct-text-search",collectionMode:OFFICIAL_EXPORT_PROVIDER_CONTRACTS[provider]?.collectionMode||"",generatedAt:collectedAt,error:error.message,exportFile:archivedFile,exportFileName:safeName,fileHash};
    monitor.sourceMeta={...(monitor.sourceMeta||{}),verifiedOfficialProductExport:failedOfficialExportMetadata({provider,sourceFile:archivedFile,fileHash,rowCount,productCount:imageProducts.length,collectedAt,reason:error.message})};
    monitor.status="failed";monitor.stage="collection_failed";monitor.error=error.message;monitor.updatedAt=now();
    monitor.collectionTask={...(monitor.collectionTask||{}),jobId:taskId,status:"failed",phase:"official_file_validation_failed",owner:"local-script",scheduler:"codex",runKind};
    monitor.lastCollection={...(monitor.lastCollection||{}),status:"failed",failedAt:monitor.updatedAt,stage:"官方商品表验证失败",error:error.message,taskId,batchId,periodKey,businessDate};
    refreshProductAnalysis(monitor);await save();throw error;
  }
  let productSnapshotsAdded=0;
  const missingProductIds=[];
  const sourceVersion=`${fileHash}|${provider}-official-export-v1`;
  const resolvedPeriodMetadata=provider==="fastmoss"?(periodMetadata||{}):{snapshotPeriod:"recent7"};
  const provenance=productComparisonProvenance(monitor,monitor.candidateProducts,{batchId,taskId,periodKey,businessDate,snapshotPeriod:text(resolvedPeriodMetadata.snapshotPeriod),snapshotDateRange:text(resolvedPeriodMetadata.snapshotDateRange),periodMetadataError:text(resolvedPeriodMetadata.periodMetadataError),source:sourceLabel,sourceType,collectionMode,evidence:{exportFileName:safeName,exportedCount:rowCount,fileHash,periodMetadata:resolvedPeriodMetadata},missingFields:text(resolvedPeriodMetadata.periodMetadataError)?[`periodMetadata.${text(resolvedPeriodMetadata.periodMetadataError)}`]:[],collectedAt});
  if(monitor.monitoredProductIds.length){
    const currentById=new Map(monitor.candidateProducts.map(item=>[productKey(item),item]));
    for(const productId of monitor.monitoredProductIds){
      const product=currentById.get(productId);if(!product){missingProductIds.push(productId);continue;}
      const history=monitor.productSnapshots[productId]||[];
      const previous=latestOfficialProductComparisonSnapshot(history);
      const current=preserveProductContentAggregates(productSnapshot(product,sourceVersion,provenance),previous);
      if((previousSameFile&&history.some(officialProductComparisonSnapshot))||hasOfficialProductBatch(history,current))continue;
      monitor.events.push(...diffEvents(previous,current,"product"));monitor.productSnapshots[productId]=[...history,current];productSnapshotsAdded+=1;
    }
    applyCategorySalesRanks(monitor);refreshCategorySalesRankEvents(monitor);
  }
  const missingShopIds=missingSelectedShopIds(monitor,monitor.candidateProducts);
  const statusMissingShopIds=provider==="fastmoss"?missingShopIds:[];
  const selectedProductCount=monitor.monitoredProductIds.length;
  const collectionStatus=selectedProductCount&&missingProductIds.length>=selectedProductCount?"failed":(missingProductIds.length||statusMissingShopIds.length?"partial":"completed");
  monitor.status=collectionStatus==="failed"?"needs_attention":(monitor.monitoredProductIds.length||monitor.monitoredShopIds.length?"monitoring":"awaiting_selection");
  monitor.stage=monitor.status==="monitoring"?"monitoring":"selecting";
  if(collectionStatus==="failed")monitor.stage="selected_products_missing";
  monitor.lastRunAt=collectedAt;
  monitor.nextRunAt=monitor.automaticCollection&&monitor.status==="monitoring"?nextProductMonitorRunAt(monitor.scheduleMode,new Date(collectedAt)):null;
  monitor.error=collectionStatus==="failed"?`官方商品表未返回任何已选竞品：${missingProductIds.join("、")}`:"";
  monitor.updatedAt=now();
  monitor.collectionTask={jobId:taskId,status:collectionStatus,phase:collectionStatus==="completed"?"official_file_imported":"official_file_imported_with_coverage_gap",completedAt:monitor.updatedAt,owner:"local-script",scheduler:"codex",runKind};
  monitor.lastCollection={status:collectionStatus,phase:collectionStatus==="completed"?"official_file_imported":"official_file_imported_with_coverage_gap",mode:`${provider}-official-export-only`,requestedAt:text(input.requestedAt)||collectedAt,completedAt:monitor.updatedAt,taskId,batchId,periodKey,businessDate,source:sourceLabel,sourceType,sourceVersion,collectionMode,exportFileName:safeName,exportedCount:rowCount,candidateCount:monitor.candidateProducts.length,productSnapshotsAdded,shopSnapshotsAdded:0,missingProductIds,missingShopIds,warnings:monitor.imageSearch.warnings,error:collectionStatus==="failed"?monitor.error:"",...(provider==="fastmoss"?{periodMetadata}:{}),stage:collectionStatus==="completed"?"本机脚本已校验官方商品表并追加历史":`官方商品表已导入，但未完整返回已选对象（商品 ${missingProductIds.length}，店铺 ${missingShopIds.length}）`};
  monitor.auditLog.push({id:`pma_${randomUUID()}`,at:monitor.updatedAt,action:"official_export_imported",title:`导入${provider==="fastmoss"?"FastMoss":"郑和"}官方商品表`,changes:[{field:"sourceMeta.productRows",label:"导入商品行",before:"",after:String(rowCount)}],actor:"本机脚本"});
  refreshSummary(monitor);await persistOfficialAnalysisReports(monitor);await save();return monitor;
}

export async function importProductMonitorResearchSource(id, input = {}) {
  const monitorId=safeMonitorId(id),monitor=readProductMonitor(monitorId);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  if(productMonitorProviderForRun(monitor,text(input.runKind)||"details")!=="zhenghe")throw Object.assign(new Error("当前详情任务不是郑和官方导出来源"),{status:409});
  const suppliedFile=path.resolve(text(input.resultFilePath));
  if(!/\.json$/i.test(suppliedFile))throw Object.assign(new Error("详情导入需要 Codex 根据官方 XLSX 生成的 source.json"),{status:400});
  await access(suppliedFile);
  const source=JSON.parse(await readFile(suppliedFile,"utf8"));
  const serialized=JSON.stringify(source);
  if(/(?:sourceType|collectionMode)\"\s*:\s*\"[^\"]*(?:dom|api|snapshot)/i.test(serialized))throw Object.assign(new Error("详情结果包含 DOM/API/页面快照来源，已拒绝导入"),{status:400});
  const evidenceRows=[...(source.details||[]),...(source.shops||[])].flatMap(entity=>Object.values(entity.exports||entity.moduleStatuses||{}));
  const invalidEvidence=evidenceRows.find(evidence=>evidence&&evidence.status!=="missing"&&evidence.status!=="failed"&&!/(?:xlsx|xls|official[_ -]?export|not_collected)/i.test(text(evidence.sourceType)));
  if(invalidEvidence)throw Object.assign(new Error(`详情模块不是官方导出证据：${text(invalidEvidence.sourceType)||"未知来源"}`),{status:400});
  const suppliedReportDate=text(source.reportDate),reportDate=/^\d{4}-\d{2}-\d{2}$/.test(suppliedReportDate)?suppliedReportDate:productMonitorBusinessDate();
  const outputDir=safeDataPath(dataDir,"product-monitor-reports",monitorId,reportDate);
  const sourceFile=safeDataPath(outputDir,"source.json");
  const batchId=text(source.batchId||input.batchId)||`${monitor.id}_${reportDate}_${Date.now()}`;
  await mkdir(outputDir,{recursive:true});
  source.taskId=monitor.id;source.batchId=batchId;source.collectionMode="codex-official-xlsx-export-only";source.capturedAt=text(source.capturedAt)||text(input.collectedAt)||now();
  attachZhengheDetailQualificationMetadata(monitor,source);
  const legacyCap=legacyCappedSourceAssessment(source);
  const details=normalizeResearchDetails(source.details||[]),shops=normalizeResearchShops(source.shops||[]);
  source.details=details;source.shops=shops;
  const applied=applyResearchFacts(monitor,details,shops,source);
  const quality=researchQualityWithSourceAssessment(productMonitorResearchQuality(monitor,details,shops),legacyCap);
  const counts={...productMonitorResearchCounts(source,details,shops),detailsMissing:quality.retryPlan.missingProductIds.length,shopsMissing:quality.retryPlan.missingShopIds.length};
  counts.products=monitor.detailCollectionSelection?.productIds?.length??Math.max(counts.products,monitor.monitoredProductIds.length);counts.shops=monitor.detailCollectionSelection?.shopIds?.length??Math.max(counts.shops,monitor.monitoredShopIds.length);
  const sourceMissingFields=legacyCap.count?legacyCap.retainedMissingFields:(source.missingFields||[]);
  const missingFields=unique([...sourceMissingFields,...quality.retryPlan.missingProductIds.map(productId=>`product:${productId}:detail`),...quality.retryPlan.missingShopIds.map(shopId=>`shop:${shopId}:detail`)]);
  source.status=quality.status;source.missingFields=missingFields;
  if(legacyCap.capOnly&&quality.status==="completed"&&quality.missingTargetCount===0)source.exportRowPolicy={name:"accept-official-export-row-count.v1",legacyCappedModulesAccepted:legacyCap.count,normalizedAt:now()};
  // applyResearchFacts 只刷新了快照事实；先把本批逐行模块挂入 research 再重算，
  // 否则统一分析和随后生成的报告仍会把已导出的内容明细误报为“未采集”。
  monitor.research={...(monitor.research||{}),status:quality.status,runKind:text(input.runKind)||"details",taskId:monitor.id,batchId,counts,details,shops,missingFields,retryPlan:quality.retryPlan};
  refreshProductMonitorExportManifest(monitor);refreshSummary(monitor);
  source.analysisProfile=monitor.analysisProfile||null;source.analysisSummary=monitor.analysisSummary||null;
  await writeJsonAtomic(sourceFile,source);
  const reportPackage=await buildProductMonitorReportPackage(source,sourceFile);
  const safeBatchId=batchId.replace(/[^\w.-]+/g,"_").replace(/\.{2,}/g,"_")||"official";
  const batchDirectory=safeDataPath(outputDir,"batches",safeBatchId);
  await mkdir(batchDirectory,{recursive:true});
  await Promise.all([
    copyFile(sourceFile,path.join(batchDirectory,"source.json")),copyFile(reportPackage.workbookFile,path.join(batchDirectory,"AI分析数据包.xlsx")),copyFile(reportPackage.summaryFile,path.join(batchDirectory,"今日变化摘要.md")),
    copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json")),
  ]);
  monitor.research={status:quality.status,startedAt:text(input.requestedAt)||source.capturedAt,completedAt:now(),reportDate,query:text(source.query)||text(monitor.product.name),market:monitor.scanMarket||"GLOBAL",stage:quality.stage,progress:100,runKind:text(input.runKind)||"details",taskId:monitor.id,batchId,batchDirectory,sourceFile,workbookFile:reportPackage.workbookFile,summaryFile:reportPackage.summaryFile,analysisWorkbookFile:reportPackage.analysisWorkbookFile,monitoringWorkbookFile:reportPackage.monitoringWorkbookFile,analysisReportFile:reportPackage.analysisReportFile,analysisSummaryFile:reportPackage.analysisSummaryFile,counts,applied,collectionMode:source.collectionMode,details,shops,missingFields,retryPlan:quality.retryPlan,evidenceIndex:source.evidenceIndex||{},exportRowPolicy:source.exportRowPolicy||null};
  refreshProductMonitorExportManifest(monitor);refreshSummary(monitor);
  monitor.analysisReports={...(monitor.analysisReports||{}),status:finalAnalysisReportStatus(monitor),generatedAt:monitor.research.completedAt,reportDate,batchId,batchDirectory,sourceFile,analysisWorkbookFile:reportPackage.analysisWorkbookFile,monitoringWorkbookFile:reportPackage.monitoringWorkbookFile,analysisReportFile:reportPackage.analysisReportFile,analysisSummaryFile:reportPackage.analysisSummaryFile,sourceType:text(source.sourceType)||text(monitor.analysisReports?.sourceType),sourcePolicy:"official_export_only",selectedProductCount:monitor.monitoredProductIds.length};
  monitor.lastCollection={...(monitor.lastCollection||{}),status:quality.status,completedAt:now(),stage:quality.stage,runKind:text(input.runKind)||"details",detailsCompleted:counts.detailsCompleted,detailsPartial:counts.detailsPartial,detailsFailed:counts.detailsFailed,detailsMissing:counts.detailsMissing,detailTotal:counts.products,shopsCompleted:counts.shopsCompleted,shopsPartial:counts.shopsPartial,shopsFailed:counts.shopsFailed,shopsMissing:counts.shopsMissing,shopTotal:counts.shops,missingFields,retryPlan:quality.retryPlan,batchId,sourceFile,collectionOwner:"local-script",scheduler:"codex"};
  monitor.status=quality.status==="completed"?"monitoring":"needs_attention";monitor.stage=quality.status==="completed"?"monitoring":"details_partial";monitor.error="";monitor.updatedAt=now();refreshSummary(monitor);await save();return monitor;
}

export async function importFastMossMonitoringSnapshot(id,input={}) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const recoveryState=input.recoveryOnly===true?{lastCollection:structuredClone(monitor.lastCollection||{}),nextRunAt:monitor.nextRunAt,lastRunAt:monitor.lastRunAt,status:monitor.status,stage:monitor.stage,error:monitor.error}:null;
  if(text(input.schemaVersion)!=="fastmoss-selected-object-snapshot.v1"||text(input.sourceType)!=="fastmoss_selected_object_snapshot"||text(input.collectionMode)!=="fastmoss_lightweight_snapshot")throw new Error("FastMoss 周期监控只接受已选对象轻量快照");
  const snapshotHash=text(input.snapshotHash).toLowerCase();
  if(!/^[a-f\d]{64}$/.test(snapshotHash))throw new Error("FastMoss 轻量快照缺少有效内容哈希");
  const suppliedRecords=Array.isArray(input.records)?input.records:[],emptyRecords=suppliedRecords.filter(record=>!Object.values(record?.metrics||{}).some(value=>value!==null&&value!==undefined&&value!==""));
  if(suppliedRecords.length&&emptyRecords.length===suppliedRecords.length)throw new Error("FastMoss 轻量快照没有任何可验证指标，已拒绝空快照");
  const records=suppliedRecords.filter(record=>!emptyRecords.includes(record)),selectedProducts=new Set(monitor.monitoredProductIds.map(text)),selectedShops=new Set(monitor.monitoredShopIds.map(text));
  const unexpected=records.filter(record=>record.type==="product"?!selectedProducts.has(text(record.id)):record.type==="shop"?!selectedShops.has(text(record.id)):true);
  if(unexpected.length)throw new Error(`FastMoss 快照包含未选择对象，已拒绝导入：${unexpected.map(item=>`${item.type}:${item.id}`).join("、")}`);
  const collectedAt=text(input.collectedAt)||now(),taskId=text(input.jobId),batchId=text(input.batchId)||`fms_${snapshotHash.slice(0,16)}`,periodKey=text(input.periodKey)||productMonitorBusinessDate(collectedAt),sourceVersion=`${snapshotHash}|fastmoss-selected-object-snapshot-v1`;
  const coverageSignature=createHash("sha256").update(JSON.stringify([...selectedProducts].sort())).digest("hex");
  const provenance={source:"FastMoss 官网轻量快照",sourceProvider:"fastmoss",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",sourceVersion,collectedAt,taskId,batchId,periodKey,snapshotPeriod:"current_total",comparisonCoverageSignature:coverageSignature,evidence:{snapshotHash,records:records.length,snapshotPeriod:"current_total"},missingFields:[]};
  let productSnapshotsAdded=0,shopSnapshotsAdded=0;
  for(const record of records.filter(item=>item.type==="product")){
    const candidate=monitor.candidateProducts.find(item=>productKey(item)===text(record.id))||{};
    const raw=record.rawMetrics||{},values=record.metrics||{};
    const market=text(record.market||candidate.market),currency=fastMossCurrencyCode(candidate.currency,fastMossMarketCode(market),raw.priceValue,raw.gmv7dValue);
    const next=productSnapshot({...candidate,id:text(record.id),title:text(candidate.title||candidate.name||record.name),name:text(candidate.name||candidate.title||record.name),market,currency,gmvCurrency:currency,imageUrl:text(candidate.imageUrl||record.imageUrl),productUrl:text(candidate.productUrl||record.sourceUrl),priceValue:metric(values.priceValue),priceRaw:text(raw.priceValue),sales7d:metric(values.sales7d),sales7dRaw:text(raw.sales7d),gmvValue:metric(values.gmvValue),gmvRaw:text(raw.gmvValue||raw.gmv7dValue),gmv7dValue:metric(values.gmv7dValue),totalSales:metric(values.totalSales),totalSalesRaw:text(raw.totalSales),categoryRank:metric(values.categoryRank),rankType:values.categoryRank===null||values.categoryRank===undefined?"unavailable":"category_sales",relatedVideos:metric(values.relatedVideos),relatedCreators:metric(values.relatedCreators),relatedLives:metric(values.relatedLives),reviewCount:metric(values.reviewCount),snapshotPeriod:"current_total"},sourceVersion,{...provenance,missingFields:unique(record.missingFields),evidence:{snapshotHash,sourceUrl:text(record.sourceUrl),snapshotPeriod:"current_total",observations:record.evidence||[]}});
    Object.assign(next,excludeInheritedFastMossMetrics(next,"product"));
    const history=monitor.productSnapshots[text(record.id)]||(monitor.productSnapshots[text(record.id)]=[]);
    if(hasOfficialProductBatch(history,next))continue;
    const previous=latestOfficialProductComparisonSnapshotForProvider(history,"fastmoss");
    history.push(next);monitor.events.push(...diffEvents(previous,next,"product"));productSnapshotsAdded+=1;
  }
  for(const record of records.filter(item=>item.type==="shop")){
    const candidate=monitor.candidateShops.find(item=>shopKey(item)===text(record.id))||{};
    const raw=record.rawMetrics||{},values=record.metrics||{};
    const next=shopSnapshot({...candidate,id:text(record.id),sourceShopId:text(candidate.sourceShopId||candidate.shopId||record.id),name:text(candidate.name||record.name),market:text(record.market||candidate.market),logoUrl:text(candidate.logoUrl||record.imageUrl),shopUrl:text(candidate.shopUrl||record.sourceUrl),gmvValue:metric(values.gmvValue),gmvRaw:text(raw.gmvValue),sales:metric(values.sales),salesRaw:text(raw.sales),productCount:metric(values.productCount),relatedVideos:metric(values.relatedVideos),relatedCreators:metric(values.relatedCreators),relatedLives:metric(values.relatedLives),followers:metric(values.followers),followersRaw:text(raw.followers),snapshotPeriod:"current_total"},sourceVersion,{...provenance,missingFields:unique(record.missingFields),evidence:{snapshotHash,sourceUrl:text(record.sourceUrl),snapshotPeriod:"current_total",observations:record.evidence||[]}});
    Object.assign(next,excludeInheritedFastMossMetrics(next,"shop"));
    const history=monitor.shopSnapshots[text(record.id)]||(monitor.shopSnapshots[text(record.id)]=[]);
    if(history.some(item=>text(item.sourceVersion)===sourceVersion))continue;
    const previous=[...history].reverse().find(officialShopComparisonSnapshot)||null;
    history.push(next);monitor.events.push(...diffEvents(previous,next,"shop"));shopSnapshotsAdded+=1;
  }
  const returnedProducts=new Set(records.filter(item=>item.type==="product").map(item=>text(item.id))),returnedShops=new Set(records.filter(item=>item.type==="shop").map(item=>text(item.id))),missingProductIds=[...selectedProducts].filter(value=>!returnedProducts.has(value)),missingShopIds=[...selectedShops].filter(value=>!returnedShops.has(value));
  const status=records.length?(missingProductIds.length||missingShopIds.length?"partial":"completed"):"failed";
  monitor.monitoringSourceMeta={provider:"fastmoss",source:"FastMoss 官网轻量快照",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",updatedAt:collectedAt,lastSnapshotHash:snapshotHash,selectedOnly:true};
  const failures=[...(input.failures||[]),...emptyRecords.map(record=>({type:record.type,id:record.id,reason:"页面未返回任何可验证指标"}))];
  monitor.lastCollection={status,phase:"snapshot_imported",mode:"fastmoss-selected-object-snapshot",requestedAt:text(input.requestedAt)||collectedAt,completedAt:now(),taskId,batchId,periodKey,source:"FastMoss 官网轻量快照",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",productSnapshotsAdded,shopSnapshotsAdded,missingProductIds,missingShopIds,warnings:failures.map(item=>`${item.type}:${item.id||"未识别"} ${item.reason}`),stage:status==="completed"?"FastMoss 已选商品与店铺轻量快照已追加，等待网页 GPT 初筛分析":"FastMoss 轻量快照部分返回，已保留真实缺口"};
  applyCategorySalesRanks(monitor);
  refreshCategorySalesRankEvents(monitor);
  monitor.lastRunAt=collectedAt;
  monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode,collectedAt);
  monitor.status=status==="failed"?"failed":"monitoring";monitor.stage=status==="failed"?"collection_failed":"awaiting_ai_stage_one";monitor.error=status==="failed"?"FastMoss 轻量快照未返回任何已选对象":"";
  if(recoveryState){
    const recovery=monitor.lastCollection;
    Object.assign(monitor,recoveryState);
    monitor.lastCollection.missingProductIds=(monitor.lastCollection.missingProductIds||[]).filter(id=>!returnedProducts.has(id));
    monitor.lastCollection.missingShopIds=(monitor.lastCollection.missingShopIds||[]).filter(id=>!returnedShops.has(id));
    monitor.lastCollection.warnings=(monitor.lastCollection.warnings||[]).filter(w=>!records.some(r=>w.startsWith(`${r.type}:${r.id} `)));
    monitor.lastSnapshotRecovery={...recovery,recoveryOnly:true,scope:records.map(r=>({type:r.type,id:r.id})),failures};
  }
  monitor.updatedAt=now();refreshSummary(monitor);await save();return monitor;
}

function fastMossEligibleDetailSelection(monitor = {}, allowSavedScreening = false) {
  refreshFastMossTwoStageDecision(monitor);
  refreshCodexMonitoringAnalysisStates(monitor);
  const stageOne=monitor.fastmossTwoStage?.stageOne||{};
  const monitoredProducts=new Set((monitor.monitoredProductIds||[]).map(text));
  const monitoredShops=new Set((monitor.monitoredShopIds||[]).map(text));
  const targets=Array.isArray(stageOne.eligibleDetailTargets)&&stageOne.eligibleDetailTargets.length
    ? stageOne.eligibleDetailTargets
    : (stageOne.detailQualifications||[]).filter(target=>target.eligible);
  // eligibleProductIds / eligibleShopIds are Zhenghe source IDs in the hybrid flow.
  // The local runner selects current monitor objects first and resolves their explicit
  // Zhenghe source IDs separately, so filtering source IDs against monitor IDs loses
  // every target when the two namespaces differ.
  const ruleProducts=new Set(unique(targets.filter(target=>target.objectType==="product").map(target=>text(target.objectId))).filter(id=>monitoredProducts.has(id)));
  const ruleShops=new Set(unique(targets.filter(target=>target.objectType==="shop").map(target=>text(target.objectId))).filter(id=>monitoredShops.has(id)));
  const screening=monitor.codexModuleAnalyses?.snapshot_screening;
  const analysesReady=(monitor.codexModuleAnalysisStates?.snapshot_screening?.status==="completed"||(allowSavedScreening&&screening?.status==="completed"&&Boolean(text(screening?.raw_report))))&&text(screening?.author).toLowerCase()===MONITORING_ANALYSIS_AI_AUTHOR;
  const codexProducts=new Set((screening?.priority_products||[]).map(item=>text(item?.product_id)).filter(Boolean)),codexShops=new Set((screening?.priority_shops||[]).map(item=>text(item?.shop_id)).filter(Boolean));
  const productIds=[...ruleProducts].filter(id=>codexProducts.has(id)),shopIds=[...ruleShops].filter(id=>codexShops.has(id));
  return {productIds,shopIds,analysesReady,ruleProductIds:[...ruleProducts],ruleShopIds:[...ruleShops],codexProductIds:[...codexProducts],codexShopIds:[...codexShops]};
}

function requestedEligibleDetailSelection(eligible={},selected=null){
  if(!selected||typeof selected!=="object")return eligible;
  const requestedProducts=Array.isArray(selected.productIds)?unique(selected.productIds.map(text).filter(Boolean)):eligible.productIds;
  const requestedShops=Array.isArray(selected.shopIds)?unique(selected.shopIds.map(text).filter(Boolean)):eligible.shopIds;
  return {
    ...eligible,
    productIds:requestedProducts.filter(id=>(eligible.productIds||[]).includes(id)),
    shopIds:requestedShops.filter(id=>(eligible.shopIds||[]).includes(id)),
  };
}

function productOverviewPriorityDetailSelection(monitor = {}, selected = null) {
  const analysis=monitor.codexAnalysis||{};
  const analysisReady=analysis.status==="completed"&&analysis.author===PRODUCT_ANALYSIS_AI_AUTHOR;
  const monitoredProducts=new Set((monitor.monitoredProductIds||[]).map(text));
  const priorityProducts=new Set((analysis.priority_competitors||[]).map(item=>text(item?.product_id)).filter(Boolean));
  const requested=Array.isArray(selected?.productIds)?unique(selected.productIds.map(text).filter(Boolean)):[];
  return {analysisReady,productIds:requested.filter(id=>monitoredProducts.has(id)&&priorityProducts.has(id)),shopIds:[],priorityProductIds:[...priorityProducts]};
}

export async function queueProductMonitorCollection(id, { runKind="scheduled", reason="manual", periodKey="", selected=null, selectionSource="" } = {}) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const normalizedKind=["discovery","scheduled","details","retry"].includes(text(runKind))?text(runKind):"scheduled";
  const provider=productMonitorProviderForRun(monitor,normalizedKind);
  if(["details","retry"].includes(normalizedKind)&&provider!=="zhenghe")throw Object.assign(new Error("当前档案的详情来源不是已验证的郑和官方导出"),{status:409});
  if(["details","retry"].includes(normalizedKind)&&!monitor.monitoredProductIds.length&&!monitor.monitoredShopIds.length)throw Object.assign(new Error("请先选择需要监控的竞品和竞品店"),{status:409});
  let jobMonitor=monitor;
  if(["details","retry"].includes(normalizedKind)&&(monitor.monitoringProvider==="fastmoss"||selectionSource==="product_overview_priority")){
    const overviewRequest=selectionSource==="product_overview_priority",baseEligible=overviewRequest?productOverviewPriorityDetailSelection(monitor,selected):fastMossEligibleDetailSelection(monitor,selectionSource==="snapshot_ai_priority"&&Boolean(selected?.shopIds?.length)),eligible=requestedEligibleDetailSelection(baseEligible,selected);
    if(!eligible.analysisReady&&!eligible.analysesReady)throw Object.assign(new Error(overviewRequest?"当前商品总览网页 GPT 分析尚未完成或已经失效":"FastMoss 快照已准备，但网页 GPT 第一阶段重点筛选尚未完成，未启动郑和详情导出"),{status:409});
    if(!eligible.productIds.length&&!eligible.shopIds.length)throw Object.assign(new Error(overviewRequest?"所选商品不是当前网页 GPT 商品总览确认的重点竞品，未启动详情导出":"所选对象不是网页 GPT 重点清单与真实数据门禁共同确认的对象"),{status:409});
    if(overviewRequest&&eligible.productIds.every(productId=>(monitor.research?.details||[]).some(detail=>text(detail?.productId||detail?.objectId)===productId&&detail?.status==="completed")))throw Object.assign(new Error("所选重点竞品详情已完整采集，无需重复导出"),{status:409});
    jobMonitor={...monitor,monitoredProductIds:eligible.productIds,monitoredShopIds:eligible.shopIds};
  }
  if(normalizedKind==="retry"){
    const plan=productMonitorRetryPlan(monitor);
    if(!plan.productIds.length&&!plan.shopIds.length){
      const unavailableCount=plan.unavailableProductIds.length+plan.unavailableShopIds.length;
      throw Object.assign(new Error(unavailableCount?"当前缺口均为官网暂无可导出数据，不会重复点击导出":"当前没有需要补抓的详情模块"),{status:409});
    }
  }
  if(normalizedKind==="scheduled"&&provider===monitor.discoveryProvider){
    const requestedDate=text(periodKey)||productMonitorBusinessDate();
    const requestedPeriod=productMonitorScheduledPeriodKey(monitor,requestedDate);
    const requestFingerprint=productMonitorDiscoveryFingerprint(monitor);
    const completedDiscovery=(await listProductMonitorJobs({monitorId:monitor.id,limit:500})).find(job=>
      job.runKind==="discovery"&&job.status==="completed"&&text(job.requestFingerprint)===requestFingerprint&&
      productMonitorScheduledPeriodKey(monitor,text(job.businessDate||job.completedAt))===requestedPeriod
    );
    if(completedDiscovery){
      if(monitor.status!=="paused"){
        monitor.status="monitoring";monitor.stage="monitoring";monitor.error="";
        monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode,new Date(`${completedDiscovery.businessDate}T02:00:00+08:00`));
        monitor.updatedAt=now();await save();
      }
      return {monitor,job:completedDiscovery,reused:true};
    }
  }
  const detailModules=normalizedKind==="details"||normalizedKind==="retry"
    ?(selectionSource==="product_overview_priority"?["creators","videos","lives","reviews"]:["creators","videos","lives","reviews","shops"])
    :[];
  const queued=await enqueueProductMonitorJob(jobMonitor,{runKind:normalizedKind,reason,periodKey,selectionSource,detailModules});
  // 同周期成功任务命中幂等键时只返回已有结果，不能把已完成档案倒退成“排队中”。
  if(queued.reused&&["completed","partial"].includes(queued.job.status)){
    if(normalizedKind==="scheduled"&&monitor.status!=="paused"){
      monitor.status="monitoring";monitor.stage="monitoring";monitor.error="";
      monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode,new Date(`${queued.job.businessDate}T02:00:00+08:00`));
      monitor.updatedAt=now();await save();
    }
    return {monitor,job:queued.job,reused:true};
  }
  monitor.collectionTask={jobId:queued.job.id,status:queued.job.status,phase:queued.job.phase,queuedAt:queued.job.createdAt,owner:"local-script",scheduler:"codex",runKind:normalizedKind,reused:queued.reused};
  const queuedStage=normalizedKind==="details"||normalizedKind==="retry"
    ? "等待本机脚本仅导出 FastMoss 初筛重点对象的郑和官方明细"
    : normalizedKind==="scheduled"
      ? "等待本机脚本采集已选商品与店铺的 FastMoss 轻量快照"
      : "等待本机脚本进入郑和识图并官方导出商品总表";
  monitor.lastCollection={status:"queued",mode:normalizedKind==="scheduled"&&provider==="fastmoss"?"fastmoss-selected-object-snapshot":`${provider}-official-export-only`,requestedAt:now(),stage:queuedStage,taskId:queued.job.id,collectionOwner:"local-script",scheduler:"codex",runKind:normalizedKind,provider};
  if(monitor.status!=="paused")monitor.status="queued";
  monitor.stage="waiting_for_local_script";monitor.error="";monitor.updatedAt=now();await save();
  return {monitor,job:queued.job,reused:queued.reused};
}

export async function enqueueDueProductMonitorCollections(referenceDate = new Date()) {
  const queued=[];
  for(const monitor of monitors){
    if(!["codex","local-script"].includes(monitor.collectionOwner)||monitor.automaticCollection===false||monitor.status==="paused"||!["monitoring","waiting_for_monitoring_baseline"].includes(monitor.stage))continue;
    if(monitor.nextRunAt&&Date.parse(monitor.nextRunAt)>referenceDate.getTime())continue;
    const periodKey=productMonitorBusinessDate(referenceDate);
    const ranking=await queueProductMonitorCollection(monitor.id,{runKind:"scheduled",reason:"schedule_due",periodKey});
    queued.push({monitorId:monitor.id,jobId:ranking.job.id,runKind:"scheduled",reused:ranking.reused});
    // 定时任务只做轻量周期监控；详情必须等 FastMoss 第一阶段明确筛出重点对象后再单独入队。
  }
  return queued;
}

export async function syncProductMonitorCollectionTask(id, job = {}) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const preservedMissingProductIds=unique((monitor.lastCollection?.missingProductIds||[]).map(text));
  const preservedMissingShopIds=unique((monitor.lastCollection?.missingShopIds||[]).map(text));
  const selectedProductCount=monitor.monitoredProductIds.length;
  const jobProvider=normalizedProductMonitorProvider(job.provider,productMonitorProviderForRun(monitor,text(job.runKind)||"scheduled"));
  const fastMossCoverageStatus=jobProvider==="fastmoss"&&text(job.status)==="completed"&&(preservedMissingProductIds.length||preservedMissingShopIds.length)
    ? (selectedProductCount&&preservedMissingProductIds.length>=selectedProductCount?"failed":"partial")
    : "";
  const jobStatus=fastMossCoverageStatus||text(job.status);
  const coverageMessage=fastMossCoverageStatus?`FastMoss 轻量快照未完整返回已选对象（商品 ${preservedMissingProductIds.length}，店铺 ${preservedMissingShopIds.length}）`:"";
  monitor.collectionTask={...(monitor.collectionTask||{}),jobId:text(job.id)||monitor.collectionTask?.jobId,status:jobStatus||monitor.collectionTask?.status,phase:text(job.phase),percent:number(job.percent),message:coverageMessage||text(job.message),error:text(job.error)||monitor.collectionTask?.error,owner:"local-script",scheduler:"codex",runKind:text(job.runKind),updatedAt:text(job.updatedAt)||now()};
  monitor.lastCollection={...(monitor.lastCollection||{}),status:jobStatus||monitor.lastCollection?.status,stage:coverageMessage||text(job.message||job.phase)||monitor.lastCollection?.stage,error:text(job.error)||monitor.lastCollection?.error,taskId:text(job.id)||monitor.lastCollection?.taskId,collectionOwner:"local-script",scheduler:"codex",runKind:text(job.runKind)||monitor.lastCollection?.runKind,missingProductIds:preservedMissingProductIds,missingShopIds:preservedMissingShopIds};
  if(["claimed","exporting","validating","importing"].includes(jobStatus)){monitor.status="running";monitor.stage="local_script_collection";}
  if(jobStatus==="completed"){
    const hasTargets=Boolean(monitor.monitoredProductIds.length||monitor.monitoredShopIds.length);
    const hasCandidates=Boolean(monitor.candidateProducts.length||monitor.candidateShops.length);
    // 官方商品表导入完成只代表“候选已准备好”，不能跳过人工选择监控对象。
    // 只有已经绑定商品/店铺的档案才真正进入周期监控。
    if(hasTargets){monitor.status="monitoring";monitor.stage="monitoring";}
    else if(hasCandidates){monitor.status="awaiting_selection";monitor.stage="selecting";monitor.nextRunAt=null;}
    monitor.error="";
    if(job.result?.batchId||job.result?.sourceFile){
      monitor.lastCollection={
        ...(monitor.lastCollection||{}),
        status:jobStatus,
        batchId:text(job.result?.batchId)||monitor.lastCollection?.batchId,
        sourceFile:text(job.result?.sourceFile)||monitor.lastCollection?.sourceFile,
        source:jobProvider==="fastmoss"?"FastMoss 官网轻量快照":"郑和数据官网导出",
        sourceType:jobProvider==="fastmoss"?"fastmoss_selected_object_snapshot":(text(monitor.imageSearch?.sourceType)||"zhenghe_product_search_workbook"),
        exportFileName:jobProvider==="fastmoss"?"":(text(monitor.imageSearch?.exportFileName)||monitor.lastCollection?.exportFileName),
        exportedCount:jobProvider==="fastmoss"?0:(number(monitor.imageSearch?.exportedCount)||monitor.lastCollection?.exportedCount),
        candidateCount:(monitor.candidateProducts||[]).length,
      };
    }
  }
  if(jobStatus==="partial"){
    if(text(job.runKind)==="scheduled"){
      // 周期商品总表已成功导入但部分已选对象本批未返回，不等于详情任务失败。
      // 保留缺口证据并继续下个周期，避免一次缺行让整个档案永久停止调度。
      monitor.status="monitoring";monitor.stage="monitoring";monitor.error="";
      monitor.nextRunAt=nextProductMonitorRunAt(monitor.scheduleMode,new Date(text(job.completedAt||job.updatedAt)||now()));
    }else{
      monitor.status="needs_attention";monitor.stage="details_partial";monitor.error=text(job.error);
    }
  }
  if(jobStatus==="waiting_login"||jobStatus==="needs_attention"){monitor.status="needs_attention";monitor.stage=jobStatus;monitor.error=text(job.error||job.message);}
  if(jobStatus==="failed"){monitor.status="failed";monitor.stage="collection_failed";monitor.error=coverageMessage||text(job.error||job.message||"本机脚本官方导出失败");}
  monitor.updatedAt=now();await save();return monitor;
}

export function productMonitorOfficialExportFilters(monitor={},jobFilters={}) {
  const provider=normalizedProductMonitorProvider(jobFilters.provider,productMonitorProviderForRun(monitor,text(jobFilters.runKind)||"discovery"));
  return {
    market:text(jobFilters.market)||(provider==="zhenghe"?text(monitor.scanMarket):text(monitor.market||monitor.scanMarket))||"GLOBAL",
    category:text(jobFilters.category||monitor.product?.category)||"ALL",
    searchPeriod:text(jobFilters.searchPeriod||jobFilters.period||monitor.scanPeriod)||"recent7",
    sortBy:text(jobFilters.sortBy||monitor.scanSortBy)||"orders",
  };
}

export async function runProductMonitor(id, { discover=false, baseline=true, live=false, jobId="", filters={}, runKind="discovery", provider="", selected=null } = {}) {
  const monitor = readProductMonitor(id); if (!monitor) throw Object.assign(new Error("商品监控不存在"), { status:404 });
  const resolvedRunKind=text(runKind)||text(filters.runKind)||"discovery";
  const resolvedProvider=normalizedProductMonitorProvider(provider||filters.provider,productMonitorProviderForRun(monitor,resolvedRunKind));
  if(resolvedProvider!==productMonitorProviderForRun(monitor,resolvedRunKind))throw Object.assign(new Error(`${resolvedRunKind} 任务来源不匹配`),{status:409});
  const officialExportFilters=productMonitorOfficialExportFilters(monitor,{...filters,provider:resolvedProvider,runKind:resolvedRunKind});
  if(live&&resolvedRunKind==="scheduled"&&resolvedProvider==="fastmoss"&&monitor.discoveryProvider!==resolvedProvider){
    const requestedAt=now();
    monitor.status="running";monitor.stage="local_script_collection";
    monitor.lastCollection={status:"running",mode:"fastmoss-selected-object-snapshot",requestedAt,stage:"正在采集已选商品与店铺的 FastMoss 轻量快照",taskId:text(jobId),runKind:resolvedRunKind,provider:resolvedProvider};
    monitor.updatedAt=requestedAt;await save();
    try{
      const selectedProductIds=new Set((selected?.productIds||monitor.monitoredProductIds).map(text)),selectedShopIds=new Set((selected?.shopIds||monitor.monitoredShopIds).map(text));
      const snapshot=await runFastMossMonitoringSnapshot({id:monitor.id,onProgress:async update=>{monitor.lastCollection={...monitor.lastCollection,...update};monitor.updatedAt=now();await save();},periodKey:text(filters.periodKey||filters.businessDate)||productMonitorBusinessDate(),selected:{
        products:[...selectedProductIds].map(id=>{const item=(monitor.candidateProducts||[]).find(candidate=>productKey(candidate)===id)||{};return {id,name:text(item.title||item.name),market:text(item.market),imageUrl:text(item.imageUrl),shopName:text(item.shop||item.shopName)};}),
        shops:[...selectedShopIds].map(id=>{const item=(monitor.candidateShops||[]).find(candidate=>shopKey(candidate)===id)||{};const candidateSourceId=text(item.sourceIds?.fastmoss?.shopId||item.fastmossShopId||item.sourceShopId||item.shopId);return {id,sourceId:/^\d{8,}$/.test(candidateSourceId)?candidateSourceId:"",name:text(item.name),market:text(item.market),imageUrl:text(item.logoUrl)};}),
      }});
      return importFastMossMonitoringSnapshot(monitor.id,{...snapshot,jobId,requestedAt,periodKey:text(filters.periodKey||filters.businessDate)});
    }catch(error){
      monitor.status="failed";monitor.stage="collection_failed";monitor.error=error.message;monitor.updatedAt=now();
      monitor.lastCollection={...(monitor.lastCollection||{}),status:"failed",phase:"snapshot_failed",failedAt:monitor.updatedAt,error:error.message,stage:"FastMoss 已选对象轻量快照失败"};
      await save();throw error;
    }
  }
  const previousStatus=monitor.status,requestedAt=now(),shouldDiscover=discover||live;
  const collectionBatchId=`${monitor.id}_${requestedAt.replace(/\D/g,"").slice(0,17)}`;
  const queuedStatuses=new Set(["queued","claimed","exporting","validating","importing"]);
  const collectionTaskId=text(jobId)||(queuedStatuses.has(text(monitor.collectionTask?.status))?text(monitor.collectionTask?.jobId):"")||`local:${monitor.id}:${requestedAt.replace(/\D/g,"").slice(0,17)}`;
  const missingProductIds=[],missingShopIds=[];
  monitor.status="running";
  provider=resolvedProvider;
  if(live) monitor.lastCollection={status:"running",mode:`${provider}-official-export-only`,requestedAt,stage:`正在等待${provider==="fastmoss"?"FastMoss":"郑和"}专用浏览器执行官方导出`,taskId:collectionTaskId};
  monitor.updatedAt=requestedAt; await save();
  try {
    const data=provider==="fastmoss"?{dataDate:"",updatedAt:"",shops:[]}:await zhengheData();
    let snapshotAdded=false,productSnapshotsAdded=0,shopSnapshotsAdded=0,sourceVersion="";
    if (shouldDiscover || !monitor.candidateProducts.length) {
      let imageProducts=[];
      let discoveryMode="strong-text-match";
      if(monitor.product.imageUrl||monitor.product.name||live){
        if(provider==="fastmoss"){
          let exported=null;
          try{
            if(!monitor.product.imageUrl)throw new Error("商品档案缺少 FastMoss 图搜同款所需图片");
            exported=await runFastMossProductMonitorExport({id:monitor.id,product:monitor.product,filters:officialExportFilters});
            const executorPeriodEvidence=verifiedFastMossExecutorPeriodEvidence(exported);
            const parsed=parseFastMossProductExport({...exported,executorPeriodEvidence});
            imageProducts=parsed.products;
            const first=imageProducts[0];
            monitor.product.name ||= text(first.name);
            monitor.imageSearch={status:"success",provider:"fastmoss",mode:"direct-image-search",collectionMode:exported.collectionMode,generatedAt:exported.exportedAt||now(),selectedProductId:text(first.id),selectedProductName:text(first.name),resultCount:imageProducts.length,exportedCount:parsed.rows.length,exportFile:text(exported.downloadPath),exportFileName:text(exported.fileName),exportHeaders:parsed.headers,marketLabel:MARKET_LABELS[officialExportFilters.market]||officialExportFilters.market,applied:exported.appliedFilters||[],warnings:[],officialExportClicks:1,sourceType:exported.sourceType,periodMetadata:parsed.periodMetadata,executorPeriodEvidence};
            // 官方导出只提供市场商品行，不替代或清除商品原图识别证据。
            discoveryMode="fastmoss-direct-image-search-official-export";
          }catch(error){
            monitor.imageSearch={status:"failed",provider:"fastmoss",mode:"direct-image-search",generatedAt:exported?.exportedAt||now(),error:error.message,collectionMode:exported?.collectionMode||"",sourceType:exported?.sourceType||"",exportFile:text(exported?.downloadPath),exportFileName:text(exported?.fileName),officialExportClicks:number(exported?.officialExportClicks)};
            throw new Error(`FastMoss 官方商品总表导出失败：${error.message}`);
          }
        }else{
          try {
            if(!monitor.product.imageUrl&&!monitor.product.name) throw new Error("商品档案缺少可用于郑和搜索的商品图片或商品名称");
            await acquireZhengheLock(monitor.id);
            if(live){monitor.lastCollection={...monitor.lastCollection,stage:"正在进入郑和商品搜索并导出全部结果"};monitor.updatedAt=now();await save();}
            const search=await searchZhengheProductCandidates({product:monitor.product,market:officialExportFilters.market,searchPeriod:officialExportFilters.searchPeriod,sortBy:officialExportFilters.sortBy,limit:2000,categoryFilter:officialExportFilters.category});
            imageProducts=validateLiveProductSearchResult(search);
            const first=imageProducts[0];
            monitor.product.name ||= text(first.name);
            monitor.imageSearch={status:"success",provider:"zhenghe",mode:search.searchMode==="image_search"?"direct-image-search":"direct-text-search",collectionMode:text(search.collectionMode)||"zhenghe_workbook_export",generatedAt:text(search.collectedAt)||now(),selectedProductId:text(search.selectedProductId),selectedProductName:text(search.selectedProductName),resultCount:imageProducts.length,exportedCount:number(search.exportedCount),exportFile:text(search.exportFile),exportFileName:text(search.exportFileName),exportHeaders:search.exportHeaders||[],marketLabel:search.marketLabel,applied:search.applied||[],warnings:search.warnings||[]};
            // 官方导出只提供市场商品行，不替代或清除商品原图识别证据。
            discoveryMode=search.searchMode==="image_search"?"zhenghe-direct-image-search":"zhenghe-direct-text-search";
          } catch(error) {
            monitor.imageSearch={status:"failed",provider:"zhenghe",mode:monitor.product.imageUrl?"direct-image-search":"direct-text-search",generatedAt:now(),error:error.message};
            throw new Error(`郑和完整结果导出失败：${error.message}`);
          } finally { await releaseZhengheLock(monitor.id); }
        }
      }
      const retainedDetailedShops=provider==="zhenghe"?(monitor.candidateShops||[]).filter(shop=>text(shop.sourceShopId)&&shop.dataCompleteness==="zhenghe-shop-detail"):[];
      monitor.candidateProducts=discoverProducts(data, monitor, imageProducts);
      const discoveredShops=discoverShops(data, monitor, monitor.candidateProducts);
      monitor.candidateShops=[...discoveredShops.filter(shop=>!retainedDetailedShops.some(detailed=>shopsShareIdentity(shop,detailed))),...retainedDetailedShops];
      if(!monitor.candidateProducts.length){
        const reason=monitor.imageSearch?.error?`${provider==="fastmoss"?"FastMoss":"郑和"}识图失败：${monitor.imageSearch.error}`:"未找到命中商品核心词的候选";
        throw new Error(`${reason}；系统已停止，不会用无关热销商品补位`);
      }
      monitor.discoveryMode=discoveryMode;
    }
    const sourceLabel=provider==="fastmoss"?"FastMoss 官网官方导出":"郑和数据官网导出";
    const sourceType=provider==="fastmoss"?"fastmoss_product_search_workbook":"zhenghe_product_search_workbook";
    const businessDate=productMonitorBusinessDate(monitor.imageSearch?.generatedAt||requestedAt);
    const periodKey=productMonitorScheduledPeriodKey(monitor,businessDate);
    let verifiedOfficialProductExport=monitor.sourceMeta?.verifiedOfficialProductExport;
    if(shouldDiscover||!verifiedOfficialProductExport){
      const inspected=await inspectCurrentOfficialProductExport(provider,monitor.imageSearch?.exportFile,{executorPeriodEvidence:monitor.imageSearch?.executorPeriodEvidence});
      monitor.imageSearch={...(monitor.imageSearch||{}),fileHash:inspected.fileHash,exportedCount:inspected.rowCount,resultCount:inspected.productCount,exportFile:inspected.sourceFile,...(provider==="fastmoss"?{periodMetadata:inspected.periodMetadata}: {})};
      verifiedOfficialProductExport=verifiedOfficialExportMetadata({monitor,provider,...inspected,collectedAt:normalizedIsoTimestamp(monitor.imageSearch.generatedAt)});
    }
    const exportRecord={batchId:collectionBatchId,taskId:collectionTaskId,periodKey,businessDate,collectedAt:text(monitor.imageSearch?.generatedAt)||requestedAt,provider,sourceFile:text(monitor.imageSearch?.exportFile),fileHash:text(verifiedOfficialProductExport?.fileHash),rowCount:number(monitor.imageSearch?.exportedCount),productCount:number(monitor.imageSearch?.resultCount),sourceType,collectionMode:text(monitor.imageSearch?.collectionMode),...(provider==="fastmoss"?{periodMetadata:monitor.imageSearch?.periodMetadata||null}: {})};
    const officialExportHistory=uniqueOfficialExportRecords([...(monitor.sourceMeta?.verifiedOfficialProductExportHistory||[]),exportRecord]);
    monitor.sourceMeta={ ...(monitor.sourceMeta||{}),source:sourceLabel, sourceType, dataDate:productMonitorBusinessDate(monitor.imageSearch?.generatedAt||now()), updatedAt:monitor.imageSearch?.generatedAt||now(), exportFiles:unique([...(monitor.sourceMeta?.exportFiles||[]),...[monitor.imageSearch?.exportFile].filter(Boolean)]), productRows:number(monitor.imageSearch?.exportedCount), shopRows:0, discoveryMode:monitor.discoveryMode||"strong-text-match", scanMarket:provider==="fastmoss"?(officialExportFilters.market||monitor.market||"GLOBAL"):"GLOBAL", scanSortBy:officialExportFilters.sortBy, scanPeriod:provider==="fastmoss"?text(monitor.imageSearch?.periodMetadata?.snapshotPeriod):(monitor.scanPeriod||"recent7"), scanTargetCount:"all", collectionPolicy:monitor.collectionPolicy, officialExportClicks:number(monitor.imageSearch?.officialExportClicks),officialExportBatches:officialExportHistory.length, imageSearch:monitor.imageSearch,verifiedOfficialProductExport,verifiedOfficialProductExportHistory:officialExportHistory };
    if (baseline && (monitor.monitoredProductIds.length || monitor.monitoredShopIds.length)) {
      // 历史比较记录只由本次数据源官网官方导出文件生成；“快照”是内部版本记录，不是页面抓取方式。
      sourceVersion=`${verifiedOfficialProductExport.fileHash}|${provider}-official-export-v1`;
      const currentProductsById=new Map(monitor.candidateProducts.filter(item=>item.directImageMatch).map(item=>[productKey(item),item]));
      const periodMetadata=provider==="fastmoss"?(monitor.imageSearch?.periodMetadata||{}):{snapshotPeriod:text(monitor.sourceMeta?.scanPeriod)};
      const snapshotProvenance=productComparisonProvenance(monitor,[...currentProductsById.values()],{batchId:collectionBatchId,taskId:collectionTaskId,periodKey,businessDate,snapshotPeriod:text(periodMetadata.snapshotPeriod),snapshotDateRange:text(periodMetadata.snapshotDateRange),periodMetadataError:text(periodMetadata.periodMetadataError),source:sourceLabel,sourceType,collectionMode:monitor.imageSearch?.collectionMode||"",evidence:{exportFileName:monitor.imageSearch?.exportFileName||"",exportedCount:number(monitor.imageSearch?.exportedCount),fileHash:verifiedOfficialProductExport.fileHash,periodMetadata},missingFields:text(periodMetadata.periodMetadataError)?[`periodMetadata.${text(periodMetadata.periodMetadataError)}`]:[],collectedAt:text(monitor.imageSearch?.generatedAt)||requestedAt});
      for (const id of monitor.monitoredProductIds) { const product=currentProductsById.get(id); if(!product){missingProductIds.push(id);continue;} const history=monitor.productSnapshots[id]||[]; const previous=latestOfficialProductComparisonSnapshot(history); const current=preserveProductContentAggregates(productSnapshot(product,sourceVersion,snapshotProvenance),previous); if(hasOfficialProductBatch(history,current))continue; monitor.events.push(...diffEvents(previous,current,"product")); monitor.productSnapshots[id]=[...history,current]; snapshotAdded=true;productSnapshotsAdded++; }
      // FastMoss 第一阶段的店铺覆盖只表示“已选商品所属店铺在本批仍有返回”，并不冒充店铺全量经营数据。
      missingShopIds.push(...missingSelectedShopIds(monitor,[...currentProductsById.values()]));
      applyCategorySalesRanks(monitor);
      refreshCategorySalesRankEvents(monitor);
      if(live&&!productSnapshotsAdded&&!shopSnapshotsAdded) throw new Error(`${provider==="fastmoss"?"FastMoss":"郑和"}官方导出已完成，但没有匹配到当前监控对象，未写入任何历史记录`);
      monitor.lastRunAt=now(); monitor.status=previousStatus === "paused" ? "paused" : "monitoring"; monitor.nextRunAt=monitor.automaticCollection&&monitor.status!=="paused"?nextProductMonitorRunAt(monitor.scheduleMode):null; monitor.stage="monitoring";
    } else if (monitor.monitoredProductIds.length || monitor.monitoredShopIds.length) {
      monitor.status=previousStatus === "paused" ? "paused" : "monitoring";
      monitor.stage="monitoring";
    } else {
      monitor.status="awaiting_selection"; monitor.stage="selecting"; monitor.nextRunAt=null;
    }
    monitor.error=""; monitor.updatedAt=now();
    if(live){
      const statusMissingShopIds=provider==="fastmoss"?missingShopIds:[];
      const selectedProductCount=monitor.monitoredProductIds.length;
      const collectionStatus=selectedProductCount&&missingProductIds.length>=selectedProductCount?"failed":(missingProductIds.length||statusMissingShopIds.length?"partial":"completed");
      monitor.lastCollection={status:collectionStatus,phase:collectionStatus==="completed"?"official_file_imported":"official_file_imported_with_coverage_gap",mode:`${provider}-official-export-only`,requestedAt,completedAt:monitor.updatedAt,taskId:collectionTaskId,batchId:collectionBatchId,periodKey,businessDate,source:sourceLabel,sourceType,sourceVersion,collectionMode:monitor.imageSearch?.collectionMode,exportFileName:monitor.imageSearch?.exportFileName||"",exportedCount:number(monitor.imageSearch?.exportedCount),candidateCount:number(monitor.imageSearch?.resultCount),productSnapshotsAdded,shopSnapshotsAdded,missingProductIds,missingShopIds,warnings:monitor.imageSearch?.warnings||[],error:collectionStatus==="failed"?`官方商品表未返回任何已选竞品：${missingProductIds.join("、")}`:"",stage:collectionStatus==="completed"?`${provider==="fastmoss"?"FastMoss":"郑和"}官方导出与历史记录更新已完成`:`官方商品表已导入，但未完整返回已选对象（商品 ${missingProductIds.length}，店铺 ${missingShopIds.length}）`};
    }
    refreshSummary(monitor);
    if (snapshotAdded) monitor.aiInsight=evidenceInsight(monitor);
    await save(); return monitor;
  } catch(error) {
    if(shouldDiscover||live){
      monitor.sourceMeta={...(monitor.sourceMeta||{}),verifiedOfficialProductExport:failedOfficialExportMetadata({provider,sourceFile:monitor.imageSearch?.exportFile,fileHash:monitor.imageSearch?.fileHash,rowCount:monitor.imageSearch?.exportedCount,productCount:monitor.imageSearch?.resultCount,collectedAt:text(monitor.imageSearch?.generatedAt)||requestedAt,reason:error.message})};
    }
    monitor.status="failed";monitor.stage="collection_failed";monitor.error=error.message;monitor.updatedAt=now();
    if(live)monitor.lastCollection={...monitor.lastCollection,status:"failed",phase:"official_export_failed",failedAt:monitor.updatedAt,stage:`${provider==="fastmoss"?"FastMoss":"郑和"}官方导出失败`,error:error.message,taskId:collectionTaskId,missingProductIds:unique([...(monitor.lastCollection?.missingProductIds||[]),...missingProductIds]),missingShopIds:unique([...(monitor.lastCollection?.missingShopIds||[]),...missingShopIds])};
    refreshProductAnalysis(monitor);await save();throw error;
  }
}

export async function updateMonitoredTargets(id, input = {}) {
  const monitor=readProductMonitor(id); if(!monitor) throw Object.assign(new Error("商品监控不存在"),{status:404});
  if(monitor.sourceMeta?.verifiedOfficialProductExport?.schemaVersion!==VERIFIED_OFFICIAL_EXPORT_SCHEMA||monitor.sourceMeta?.verifiedOfficialProductExport?.status!=="verified")throw Object.assign(new Error("尚未校验并绑定官方商品表，不能建立监控基线"),{status:409});
  const rawProductIds=input.productIds===undefined?monitor.monitoredProductIds:input.productIds;
  const rawShopIds=input.shopIds===undefined?monitor.monitoredShopIds:input.shopIds;
  if(!Array.isArray(rawProductIds)||!Array.isArray(rawShopIds))throw Object.assign(new Error("监控对象 ID 必须使用数组提交"),{status:400});
  const selectedProductIds=unique(rawProductIds.map(text).filter(Boolean));
  if(selectedProductIds.length<1)throw Object.assign(new Error("竞品商品必须至少选择 1 个"),{status:400});
  const candidates=new Map(monitor.candidateProducts.map(product=>[productKey(product),product]));
  const unknownProductIds=selectedProductIds.filter(productId=>!candidates.has(productId));
  if(unknownProductIds.length)throw Object.assign(new Error(`竞品商品不属于当前候选：${unknownProductIds.join("、")}`),{status:400});
  const shopCandidates=monitor.candidateShops||[];
  const selectedProducts=selectedProductIds.map(productId=>candidates.get(productId));
  const linkedShopResults=selectedProducts.map(product=>({
    productId:productKey(product),
    candidate:resolveCandidateShop(shopCandidates,product.shopId,product.market)||resolveCandidateShop(shopCandidates,product.shop,product.market),
  }));
  const productsWithoutShop=linkedShopResults.filter(item=>!item.candidate).map(item=>item.productId);
  if(productsWithoutShop.length)throw Object.assign(new Error(`以下已选竞品未能关联官方商品表中的店铺：${productsWithoutShop.join("、")}`),{status:409});
  const associatedShopIds=unique(linkedShopResults.map(item=>shopKey(item.candidate)).filter(Boolean));
  const requestedShopIds=input.shopIds===undefined?[]:unique(rawShopIds.map(text).filter(Boolean));
  const resolvedShops=requestedShopIds.map(shopId=>({requested:shopId,candidate:resolveCandidateShop(shopCandidates,shopId)}));
  const unknownShopIds=resolvedShops.filter(item=>!item.candidate).map(item=>item.requested);
  if(unknownShopIds.length)throw Object.assign(new Error(`竞品店铺不属于当前候选：${unknownShopIds.join("、")}`),{status:400});
  const unrelatedShopIds=resolvedShops.map(item=>shopKey(item.candidate)).filter(shopId=>shopId&&!associatedShopIds.includes(shopId));
  if(unrelatedShopIds.length)throw Object.assign(new Error(`竞品店必须来自本次已选竞品的所属店铺：${unique(unrelatedShopIds).join("、")}`),{status:400});
  // 店铺范围始终取全部已选竞品所属店铺的并集；前端漏传某家店时也不会静默丢失。
  const selectedShopIds=associatedShopIds;
  // 选品保存是两阶段监控的边界：发现表只能来自郑和，随后必须先建立
  // FastMoss 已选对象基线，不能因为旧档案字段残留而直接进入郑和详情导出。
  monitor.discoveryProvider="zhenghe";
  monitor.monitoringProvider="fastmoss";
  monitor.detailProvider="zhenghe";
  monitor.collectionPolicy="zhenghe_discovery_fastmoss_selected_snapshot_zhenghe_priority_details";
  monitor.monitoredProductIds=selectedProductIds;
  monitor.monitoredShopIds=selectedShopIds;
  refreshVerifiedSelectedCoverage(monitor);
  if(monitor.monitoringProvider!==monitor.discoveryProvider){
    // 郑和发现表只负责候选选择，不能冒充 FastMoss 周期基线。
    monitor.status="awaiting_monitoring_baseline";
    monitor.stage="waiting_for_monitoring_baseline";
    monitor.nextRunAt=monitor.automaticCollection?now():null;
    monitor.error="";monitor.updatedAt=now();
    monitor.lastCollection={status:"awaiting_baseline",phase:"monitoring_baseline_pending",mode:"fastmoss-selected-object-snapshot",requestedAt:monitor.updatedAt,stage:"已保存监控对象，等待 FastMoss 首批已选对象基线快照",runKind:"scheduled",provider:monitor.monitoringProvider,collectionOwner:"local-script",scheduler:"codex",missingProductIds:[],missingShopIds:[],error:""};
    monitor.auditLog.push({id:`pma_${randomUUID()}`,at:monitor.updatedAt,action:"monitoring_targets_selected",title:"选择监控对象并等待 FastMoss 首批基线",changes:[{field:"monitoredProductIds",label:"监控竞品",before:"",after:String(selectedProductIds.length)},{field:"monitoredShopIds",label:"关联店铺",before:"",after:String(selectedShopIds.length)}],actor:"运营团队"});
    refreshSummary(monitor);await persistOfficialAnalysisReports(monitor);await save();return monitor;
  }
  const collectedAt=text(monitor.sourceMeta?.updatedAt||monitor.imageSearch?.generatedAt)||now();
  const sourceVersion=text(monitor.lastCollection?.sourceVersion)||`${text(monitor.imageSearch?.fileHash||monitor.imageSearch?.exportFileName)}|${monitor.discoveryProvider}-official-export-v1`;
  const periodMetadata=monitor.discoveryProvider==="fastmoss"?(monitor.imageSearch?.periodMetadata||monitor.sourceMeta?.verifiedOfficialProductExport?.periodMetadata||{}):{snapshotPeriod:text(monitor.sourceMeta?.scanPeriod)};
  const provenance=productComparisonProvenance(monitor,selectedProducts,{
    batchId:text(monitor.lastCollection?.batchId)||`${monitor.id}_${collectedAt.replace(/\D/g,"").slice(0,17)}`,
    taskId:text(monitor.lastCollection?.taskId)||text(monitor.lastCollection?.batchId)||monitor.id,
    periodKey:text(monitor.lastCollection?.periodKey)||`discovery:${text(monitor.lastCollection?.taskId||monitor.lastCollection?.batchId)||monitor.id}`,
    businessDate:text(monitor.lastCollection?.businessDate)||productMonitorBusinessDate(collectedAt),
    source:text(monitor.sourceMeta?.source)||"官方导出",
    sourceType:text(monitor.sourceMeta?.sourceType)||text(monitor.imageSearch?.sourceType),
    collectionMode:text(monitor.imageSearch?.collectionMode),
    snapshotPeriod:text(periodMetadata.snapshotPeriod),snapshotDateRange:text(periodMetadata.snapshotDateRange),periodMetadataError:text(periodMetadata.periodMetadataError),
    evidence:{exportFileName:text(monitor.imageSearch?.exportFileName),exportedCount:number(monitor.imageSearch?.exportedCount),fileHash:text(monitor.imageSearch?.fileHash),periodMetadata},
    missingFields:text(periodMetadata.periodMetadataError)?[`periodMetadata.${text(periodMetadata.periodMetadataError)}`]:[],collectedAt,
  });
  for(const productId of monitor.monitoredProductIds){
    const product=candidates.get(productId);
    const history=monitor.productSnapshots[productId]||[];
    const previous=latestOfficialProductComparisonSnapshot(history);
    const current=preserveProductContentAggregates(productSnapshot(product,sourceVersion,provenance),previous);
    if(hasOfficialProductBatch(history,current))continue;
    monitor.events.push(...diffEvents(previous,current,"product"));
    monitor.productSnapshots[productId]=[...history,current];
  }
  applyCategorySalesRanks(monitor);refreshCategorySalesRankEvents(monitor);
  monitor.status="monitoring";monitor.stage="monitoring";monitor.lastRunAt=collectedAt;
  monitor.nextRunAt=monitor.automaticCollection?nextProductMonitorRunAt(monitor.scheduleMode,new Date(collectedAt)):null;
  monitor.updatedAt=now();monitor.error="";refreshSummary(monitor);monitor.aiInsight=evidenceInsight(monitor);await persistOfficialAnalysisReports(monitor);await save();return monitor;
}
export async function updateMonitoredShops(id, shopIds=[]) { return updateMonitoredTargets(id,{shopIds}); }

export async function updateProductMonitor(id, input = {}) {
  const monitor=readProductMonitor(id); if(!monitor) throw Object.assign(new Error("商品监控不存在"),{status:404});
  const changes=[];
  const setProductField=(key,value,label)=>{ if(value===undefined)return; const next=text(value),before=text(monitor.product?.[key]); if(before===next)return; monitor.product[key]=next; changes.push({field:`product.${key}`,label,before,after:next}); };
  setProductField("name",input.name,"商品名称");
  setProductField("category",input.category,"商品类目");
  setProductField("brand",input.brand,"品牌");
  setProductField("keywords",input.keywords,"商品描述 / 关键词");
  setProductField("productUrl",input.productUrl,"商品链接");
  setProductField("imageUrl",input.imageUrl,"商品图片");
  setProductField("currency",input.currency,"售价币种");
  setProductField("currentPrice",input.currentPrice,"当前售价");
  setProductField("plannedPrice",input.plannedPrice,"计划售价");
  if(input.imageRecognition!==undefined){
    const evidence=input.imageRecognition&&typeof input.imageRecognition==="object"?input.imageRecognition:null;
    if(!evidence)monitor.imageRecognition=null;
    else{
      const imageUrl=text(monitor.product?.imageUrl),expectedFingerprint=imageUrl?createHash("sha256").update(JSON.stringify(imageUrl)).digest("hex").slice(0,16):"";
      if(!expectedFingerprint)throw Object.assign(new Error("当前档案没有商品图片，不能写入图片识别证据"),{status:409});
      if(text(evidence.imageFingerprint)!==expectedFingerprint)throw Object.assign(new Error("图片识别证据与当前商品图片不一致，请重新识别当前图片"),{status:409});
      if(!text(evidence.description||evidence.productDescription))throw Object.assign(new Error("图片识别证据缺少可验证的图片描述"),{status:400});
      monitor.imageRecognition={status:"completed",sourceType:text(evidence.sourceType)||"codex_image_review",generator:text(evidence.generator)||"codex",generatedAt:text(evidence.generatedAt)||now(),imageFingerprint:expectedFingerprint,description:text(evidence.description||evidence.productDescription),productType:text(evidence.productType),productForm:Array.isArray(evidence.productForm)?evidence.productForm.map(text).filter(Boolean):[],coreFunction:text(evidence.coreFunction),usageScenarios:Array.isArray(evidence.usageScenarios)?evidence.usageScenarios.map(text).filter(Boolean):[],visualFeatures:Array.isArray(evidence.visualFeatures)?evidence.visualFeatures.map(text).filter(Boolean):[],archiveAlignmentReviewed:Boolean(evidence.archiveAlignmentReviewed),archiveConflict:Boolean(evidence.archiveConflict),archiveConflictReason:text(evidence.archiveConflictReason),confidence:text(evidence.confidence)||"medium"};
      changes.push({field:"imageRecognition",label:"商品原图结构化识别",before:"未验证",after:`已验证 ${expectedFingerprint}`});
    }
  }
  if(input.market !== undefined && text(input.market)!==text(monitor.market)){changes.push({field:"market",label:"目标市场",before:text(monitor.market),after:text(input.market)});monitor.market=text(input.market)||"GLOBAL";monitor.markets=[monitor.market];}
  if(input.owner !== undefined && (text(input.owner)||"未分配")!==monitor.owner) changes.push({field:"owner",label:"负责人",before:monitor.owner,after:text(input.owner)||"未分配"});
  if(PRODUCT_STATUSES.has(input.productStatus) && input.productStatus!==monitor.productStatus) changes.push({field:"productStatus",label:"商品状态",before:monitor.productStatus,after:input.productStatus});
  if(SCHEDULE_MODES.has(input.scheduleMode) && input.scheduleMode!==monitor.scheduleMode) changes.push({field:"scheduleMode",label:"监控频率",before:monitor.scheduleMode,after:input.scheduleMode});
  if(input.notes !== undefined && text(input.notes)!==monitor.notes) changes.push({field:"notes",label:"备注",before:monitor.notes,after:text(input.notes)});
  if(input.owner !== undefined) monitor.owner=text(input.owner) || "未分配";
  if(PRODUCT_STATUSES.has(input.productStatus)) monitor.productStatus=input.productStatus;
  if(SCHEDULE_MODES.has(input.scheduleMode)) monitor.scheduleMode=input.scheduleMode;
  if(input.status === "paused" || input.status === "monitoring") monitor.status=input.status;
  if(input.notes !== undefined) monitor.notes=text(input.notes);
  if(input.status === "paused") monitor.nextRunAt=null;
  if(input.status === "monitoring") monitor.stage="monitoring";
  if((input.status === "monitoring" || input.scheduleMode) && monitor.status === "monitoring") monitor.nextRunAt=monitor.automaticCollection?nextProductMonitorRunAt(monitor.scheduleMode):null;
  if(changes.length) monitor.auditLog.push({id:`pma_${randomUUID()}`,at:now(),action:"archive_updated",title:"修改商品档案",changes,actor:text(input.actor)||text(input.owner)||monitor.owner||"运营团队"});
  monitor.auditLog=monitor.auditLog.slice(-200);
  monitor.updatedAt=now(); refreshSummary(monitor); await persistOfficialAnalysisReports(monitor); await save(); return monitor;
}

export async function generateProductMonitorInsight(id) {
  const monitor=readProductMonitor(id); if(!monitor) throw Object.assign(new Error("商品监控不存在"),{status:404});
  refreshSummary(monitor);
  monitor.aiInsight=evidenceInsight(monitor);
  monitor.analysisHistory=[...(monitor.analysisHistory||[]),{
    id:`pmai_${randomUUID()}`,
    createdAt:monitor.aiInsight.generatedAt||now(),
    generator:monitor.aiInsight.generator||"evidence-rules",
    confidence:monitor.aiInsight.confidence||"low",
    evidenceEventIds:[...(monitor.aiInsight.evidenceEventIds||[])],
    result:structuredClone(monitor.aiInsight),
  }].slice(-30);
  monitor.updatedAt=now(); await persistOfficialAnalysisReports(monitor); await save(); return monitor.aiInsight;
}

const nullableZhengheMetric=value=>/\d/.test(text(value))?parseZhengheMetric(value):null;

function replaceLatestSnapshot(monitor, type, id, facts) {
  const histories=type==="product"?monitor.productSnapshots:monitor.shopSnapshots;
  const history=histories[id]||[],current=history.at(-1);
  if(!current)return false;
  const capturedAt=current.capturedAt;
  Object.assign(current,Object.fromEntries(Object.entries(facts).filter(([,value])=>value!==undefined&&value!==null&&value!=="")));
  monitor.events=monitor.events.filter(event=>!(event.entityType===type&&event.entityId===id&&text(event.at)===text(capturedAt)));
  monitor.events.push(...diffEvents(history.at(-2),current,type));
  return true;
}

export function applyResearchFacts(monitor, details = [], shops = [], collection = {}) {
  let productDetailsApplied=0,shopDetailsApplied=0;
  for(const detail of details.filter(item=>item?.status!=="failed")){
    const id=text(detail.productId),overview=detail.overview||{};
    if(!monitor.monitoredProductIds.includes(id))continue;
    const candidate=monitor.candidateProducts.find(item=>productKey(item)===id);
    const facts={
      // 商品详情页与识图榜单的价格/累计量可能处在不同更新时间与口径。
      // 详情事实使用独立字段保存，不能覆盖已建立快照的榜单原始值。
      detailPriceValue:nullableZhengheMetric(overview.price),detailPriceRaw:text(overview.price),
      detailTotalSales:nullableZhengheMetric(overview.totalSales),detailTotalSalesRaw:text(overview.totalSales),
      sales30d:nullableZhengheMetric(overview.periodSales),sales30dRaw:text(overview.periodSales),gmv30dRaw:text(overview.periodRevenue),
      exposure:nullableZhengheMetric(overview.exposure),exposureRaw:text(overview.exposure),conversionRate:nullableZhengheMetric(overview.conversionRate),
      detailRelatedCreators:nullableZhengheMetric(overview.creatorsTotal),detailRelatedVideos:nullableZhengheMetric(overview.videosTotal),detailRelatedLives:nullableZhengheMetric(overview.livesTotal),
      newCreators:nullableZhengheMetric(overview.creatorsNew),newVideos:nullableZhengheMetric(overview.videosNew),newLives:nullableZhengheMetric(overview.livesNew),
      listedAt:text(overview.listedAt),shopType:text(overview.shopType),detailCapturedAt:text(detail.capturedAt),detailCollectionMode:text(detail.collectionMode),
      shopId:text(detail.shop?.id||detail.shop?.shopId),shop:text(detail.shop?.name),shopUrl:text(detail.shop?.detailUrl),shopLogoUrl:text(detail.shop?.logoUrl),
      detailStatus:text(detail.status),detailMissingFields:Array.isArray(detail.missingFields)?detail.missingFields:[],detailBatchId:text(detail.batchId||collection.batchId),
    };
    if(candidate)Object.assign(candidate,Object.fromEntries(Object.entries(facts).filter(([,value])=>value!==undefined&&value!==null&&value!=="")));
    if(replaceLatestSnapshot(monitor,"product",id,facts))productDetailsApplied+=1;
  }
  const resolvedShopIds=[],replacedLegacyShopIds=new Set();
  for(const detail of shops.filter(item=>item?.shopId)){
    const overview=detail.overview||{},name=text(detail.name||overview.name),normalizedName=name.toLowerCase(),monitoredId=text(detail.shopId||overview.shopId);
    resolvedShopIds.push(monitoredId);
    const exports=detail.exports||{};
    let candidate=monitor.candidateShops.find(shop=>text(shop.sourceShopId)===monitoredId||shopKey(shop)===monitoredId);
    if(!candidate){
      const legacy=monitor.candidateShops.find(shop=>text(shop.name).toLowerCase()===normalizedName)||{};
      const legacyId=shopKey(legacy);
      if(legacyId&&monitor.monitoredShopIds.includes(legacyId))replacedLegacyShopIds.add(legacyId);
      candidate={...legacy,id:monitoredId,sourceShopId:monitoredId,name,linkedCandidate:true,autoSelectable:true,matchEvidence:"已选竞品详情页关联的真实店铺 ID"};
      monitor.candidateShops.push(candidate);
    }
    const productSummary=summarizeOfficialShopProductRows(exports.products),moduleCount=key=>isUsableOfficialWorkbookModule(exports[key])?metric(exports[key].rowCount):null;
    const evidence=officialShopExportEvidence(exports),sourceVersion=officialShopExportSourceVersion(exports);
    const detailMissingFields=unique([...(detail.missingFields||[]),...(productSummary?.missingFields||[]).map(field=>`products.${field}`)]);
    const fullyComplete=["products","creators","videos","lives"].every(key=>acceptedOfficialModuleStatus(exports[key])==="completed");
    const facts={
      shopId:monitoredId,sourceShopId:monitoredId,name:name||text(candidate.name),logoUrl:text(detail.logoUrl||overview.logoUrl||candidate.logoUrl),shopUrl:text(detail.detailUrl||detail.sourceUrl||candidate.shopUrl||candidate.detailUrl),
      category:text(overview.category||candidate.category),market:text(overview.market||candidate.market),shopType:text(overview.shopType||candidate.shopType),rank:null,
      sales:productSummary?.sales??null,salesRaw:productSummary?.sales===null||productSummary?.sales===undefined?"未采集":String(productSummary.sales),
      gmv:productSummary?.gmvCny??null,gmvValue:productSummary?.gmvCny??null,gmvUsd:null,gmvRaw:productSummary?.gmvCny===null||productSummary?.gmvCny===undefined?"未采集":`¥${productSummary.gmvCny.toFixed(2)}`,
      averagePrice:null,averagePriceValue:null,averagePriceUsd:null,averagePriceRaw:"未采集",totalSales:null,totalSalesRaw:"未采集",totalRevenue:null,totalRevenueValue:null,totalRevenueRaw:"未采集",
      productCount:productSummary?.productCount??null,activeProductCount:productSummary?.activeProductCount??null,activeProductDefinition:productSummary?.activeProductDefinition||"未采集",productIds:productSummary?.productIds??null,
      relatedCreators:moduleCount("creators"),relatedVideos:moduleCount("videos"),relatedLives:moduleCount("lives"),newProducts:null,newProductCount:null,newCreators:null,newVideos:null,newLives:null,
      rating:null,reviewCount:null,followers:null,followersRaw:"未采集",likes:null,likesRaw:"未采集",accountVideos:null,accountVideosRaw:"未采集",
      productDetailCount:moduleCount("products"),creatorDetailCount:moduleCount("creators"),videoDetailCount:moduleCount("videos"),liveDetailCount:moduleCount("lives"),
      sourceUpdatedAt:text(overview.sourceUpdatedAt)||Object.values(evidence).map(item=>item.collectedAt).filter(Boolean).sort().at(-1)||"",detailCapturedAt:text(detail.capturedAt),detailCollectionMode:text(detail.collectionMode),
      detailMissingFields,dataCompleteness:"zhenghe-shop-detail",officialExportCompleteness:fullyComplete?"complete":"partial",
    };
    candidate.id=monitoredId;candidate.sourceShopId=monitoredId;
    // 官方商品表/内容模块未提供的业务指标必须显式清空，不能继承候选店铺的旧汇总值。
    Object.assign(candidate,facts);
    if(!sourceVersion)continue;
    const history=monitor.shopSnapshots[monitoredId]||[],collectedAt=text(detail.capturedAt)||facts.sourceUpdatedAt||now(),detailBatchId=text(detail.batchId||collection.batchId);
    let existingIndex=history.findIndex(snapshot=>snapshot.sourceVersion===sourceVersion);
    // Policy-only normalization must update the existing batch in place. Reclassifying a
    // legacy capped XLSX as completed is not a new collection and must not create a snapshot.
    if(existingIndex<0&&detailBatchId)existingIndex=history.findIndex(snapshot=>text(snapshot.batchId)===detailBatchId);
    if(existingIndex>=0){
      Object.assign(history[existingIndex],facts,{sourceVersion,batchId:detailBatchId||history[existingIndex].batchId,collectionMode:text(detail.collectionMode),evidence,missingFields:detailMissingFields,comparisonEligible:true,comparisonCurrency:"CNY",gmvCurrency:"CNY"});
    }else{
      const current=shopSnapshot(candidate,sourceVersion,{batchId:detailBatchId,taskId:text(collection.taskId),source:"郑和数据企业版pro",sourceType:"zhenghe_shop_detail_workbook",collectionMode:text(detail.collectionMode),evidence,missingFields:detailMissingFields,collectedAt});
      monitor.shopSnapshots[monitoredId]=[...history,current];
    }
    if(detail.status==="completed")shopDetailsApplied+=1;
  }
  if(resolvedShopIds.length)monitor.monitoredShopIds=unique([...monitor.monitoredShopIds.filter(id=>!replacedLegacyShopIds.has(id)),...resolvedShopIds]);
  repairOfficialShopEvents(monitor);
  refreshSummary(monitor);
  return {productDetailsApplied,shopDetailsApplied};
}

function runResearchProcess(environment,onProgress=()=>{}) {
  const script=path.join(path.dirname(fileURLToPath(import.meta.url)),"run-product-browser-report.mjs");
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[script],{cwd:path.dirname(path.dirname(script)),env:{...process.env,...environment},stdio:["ignore","pipe","pipe"]});
    let output="",errors="",progressBuffer="",progressQueue=Promise.resolve();
    child.stdout.on("data",chunk=>{
      const value=String(chunk);output+=value;if(output.length>200_000)output=output.slice(-200_000);
      progressBuffer+=value;const lines=progressBuffer.split(/\r?\n/);progressBuffer=lines.pop()||"";
      for(const line of lines){
        const marker="__PRODUCT_MONITOR_PROGRESS__",index=line.indexOf(marker);if(index<0)continue;
        try{const progress=JSON.parse(line.slice(index+marker.length));progressQueue=progressQueue.then(()=>onProgress(progress)).catch(()=>{});}catch{}
      }
    });
    child.stderr.on("data",chunk=>{errors+=String(chunk);if(errors.length>100_000)errors=errors.slice(-100_000);});
    child.once("error",reject);
    child.once("exit",async code=>{
      await progressQueue;
      if(code===0){resolve({output,errors});return;}
      const rawError=errors.trim()||output.trim()||`深度研究脚本退出码 ${code}`;
      const explicitError=rawError.split(/\r?\n/).map(line=>line.trim()).find(line=>line.startsWith("Error: "))?.slice(7);
      reject(new Error(explicitError||rawError));
    });
  });
}

async function latestProductMonitorSourceFile(monitorId) {
  const root=safeDataPath(dataDir,"product-monitor-reports",safeMonitorId(monitorId));
  try{
    const dates=(await readdir(root,{withFileTypes:true})).filter(item=>item.isDirectory()).map(item=>item.name).sort().reverse();
    for(const date of dates){
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date))continue;
      const candidate=safeDataPath(root,date,"source.json");
      try{await access(candidate);return candidate;}catch{}
    }
  }catch{}
  return "";
}

export async function runProductMonitorResearch(id,{detailLimit=5,productIds=[],shopIds=[],skipProducts=false,skipDerivedShops=false,skipRankingSearch=false,collectionRun=false,mergeExisting=false,runKind="details"}={}) {
  const monitorId=safeMonitorId(id),monitor=readProductMonitor(monitorId);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  if(productMonitorProviderForRun(monitor,runKind)!=="zhenghe")throw Object.assign(new Error("当前详情任务未配置郑和官方导出来源"),{status:409});
  if(monitor.research?.status==="running")throw Object.assign(new Error("该商品的深度研究正在运行"),{status:409});
  const reportDate=productMonitorBusinessDate(),outputDir=safeDataPath(dataDir,"product-monitor-reports",monitorId,reportDate),sourceFile=safeDataPath(outputDir,"source.json");
  const query=text(monitor.product.name)||text(monitor.product.keywords).split(",")[0]||text(monitor.product.category);
  if(!query)throw Object.assign(new Error("商品档案缺少可搜索的商品名或关键词"),{status:400});
  const requestedProductCount=skipProducts?0:unique((productIds||[]).map(String)).length;
  const requestedShopCount=unique((shopIds||[]).map(String)).length;
  if(skipRankingSearch)monitor.detailCollectionSelection={productIds:skipProducts?[]:unique(productIds.map(String)),shopIds:unique(shopIds.map(String))};
  const previousResearch=monitor.research||{};
  const previousSourceFile=text(previousResearch.sourceFile)||await latestProductMonitorSourceFile(monitor.id);
  // Keep the last verified result visible while an incremental/retry export is running.
  // Replacing research here made the UI temporarily lose all previously completed
  // product/shop details and also prevented exact shop targets from being resolved.
  monitor.research={...previousResearch,status:"running",startedAt:now(),completedAt:null,error:"",reportDate,query,market:monitor.scanMarket||"GLOBAL",stage:skipRankingSearch?"正在打开已选竞品详情并准备官方导出":"正在打开郑和商品搜索并准备官方导出",progress:5,collectionStrategy:"zhenghe-official-export-only",previousSourceFile};
  if(collectionRun)monitor.lastCollection={...(monitor.lastCollection||{}),status:"running",stage:requestedProductCount?`正在导出已选竞品详情 0/${requestedProductCount}`:`正在导出竞品店详情 0/${requestedShopCount}`,detailStage:requestedProductCount?"products":"shops",detailsCompleted:0,detailTotal:requestedProductCount,shopsCompleted:0,shopTotal:requestedShopCount};
  monitor.updatedAt=now();await save();
  try{
    await acquireZhengheLock(monitor.id);
    monitor.research={...monitor.research,stage:skipRankingSearch?"正在逐模块执行已选竞品官方导出":"正在执行郑和榜单与商品详情官方导出",progress:25};await save();
    const requestedIds=unique((productIds||[]).map(String));
    const exactProducts=(skipProducts?[]:(monitor.candidateProducts||[]))
      .filter(product=>!requestedIds.length||requestedIds.includes(productKey(product)))
      .map(product=>{
        const productId=productKey(product);
        const detailUrl=resolveZhengheProductDetailUrl(productId,product.detailUrl,product.sourceUrl,product.productUrl);
        return {
          id:productId,
          productId,
          title:text(product.title),
          detailUrl,
          shopUrl:text(product.shopUrl),shopLogoUrl:text(product.shopLogoUrl),
          platformProductUrl:isTikTokProductUrl(product.productUrl)?text(product.productUrl):text(product.platformProductUrl),
          market:text(product.market),
          shop:text(product.shop),
          category:text(product.category),
          imageUrl:text(product.imageUrl),
          rank:metric(product.rank),
          sales:metric(product.sales),salesRaw:text(product.salesRaw),sales7d:metric(product.sales7d),sales7dRaw:text(product.sales7dRaw),
          gmv:metric(product.gmv),gmvRaw:text(product.gmvRaw),gmvUsd:metric(product.gmvUsd),gmv7dUsd:metric(product.gmv7dUsd),gmv7dRaw:text(product.gmv7dRaw),
          price:metric(product.price),priceUsd:metric(product.priceUsd),priceRaw:text(product.priceRaw),
          exposure:metric(product.exposure),exposureRaw:text(product.exposureRaw),conversionRate:metric(product.conversionRate),growthRate:metric(product.growthRate),
          relatedCreators:metric(product.relatedCreators),relatedVideos:metric(product.relatedVideos),relatedLives:metric(product.relatedLives),
          commissionRate:metric(product.commissionRate),commissionRaw:text(product.commissionRaw),totalSales:metric(product.totalSales),totalSalesRaw:text(product.totalSalesRaw),
          listedAt:text(product.listedAt),shopType:text(product.shopType),operationMode:text(product.operationMode),shopId:text(product.shopId),capturedAt:text(product.capturedAt)||monitor.imageSearch?.completedAt||monitor.updatedAt,
        };
      })
      .filter(product=>product.detailUrl);
    const requestedShopIds=unique((shopIds||[]).map(String));
    let exactShops=(requestedShopIds.length?[...(monitor.research?.shops||[]),...(monitor.candidateShops||[]),...(monitor.research?.details||[]).map(detail=>detail.shop).filter(Boolean)]:[])
      .filter(shop=>requestedShopIds.includes(shopKey(shop))||requestedShopIds.some(id=>text(id).toLowerCase()===text(shop.name).toLowerCase()))
      .map(shop=>{
        const shopId=shopKey(shop);
        return {id:shopId,shopId,name:text(shop.name),detailUrl:text(shop.detailUrl||shop.shopUrl||shop.sourceUrl),logoUrl:text(shop.logoUrl),market:text(shop.market||shop.overview?.market),shopType:text(shop.shopType||shop.overview?.shopType)};
      })
      .filter(shop=>shop.id&&shop.detailUrl);
    if(skipRankingSearch&&requestedShopIds.length){
      const qualified=qualifiedZhengheDetailTargets(monitor);
      exactShops=requestedShopIds.map(objectId=>{
        const matches=qualified.filter(target=>target.objectType==="shop"&&target.objectId===objectId);
        if(matches.length!==1)throw new Error(`所选店铺 ${objectId} 缺少唯一郑和详情映射，已停止，禁止改采其他店铺`);
        const target=matches[0],shop=(monitor.candidateShops||[]).find(row=>shopKey(row)===objectId);
        return {id:target.sourceId,shopId:target.sourceId,objectId,monitorObjectId:objectId,name:shop?.name||objectId,market:target.sourceMarket,detailUrl:`https://tk.zhenghedata.com/shop/search/detail?id=${encodeURIComponent(target.sourceId)}`};
      });
    }
    if(skipRankingSearch&&!exactProducts.length&&!exactShops.length)throw new Error("没有可执行的所选详情对象，禁止退回商品搜索");
    const resolvedLimit=Math.max(1,Math.min(100,number(detailLimit)||exactProducts.length||5));
    const batchId=`${monitor.id}_${reportDate}_${Date.now()}`;
    const analysisContextFile=safeDataPath(outputDir,`analysis-context-${batchId.replace(/[^\w.-]+/g,"_")}.json`);
    await writeJsonAtomic(analysisContextFile,{profile:monitor.analysisProfile||null,summary:monitor.analysisSummary||null});
    await runResearchProcess({
      PRODUCT_QUERY:query,
      PRODUCT_MARKET:monitor.scanMarket||"GLOBAL",
      REPORT_DATE:reportDate,
      REPORT_SOURCE_FILE:sourceFile,
      PRODUCT_DETAIL_LIMIT:String(resolvedLimit),
      PRODUCT_DETAIL_PRODUCTS:JSON.stringify(exactProducts.slice(0,resolvedLimit)),
      PRODUCT_DETAIL_SHOPS:JSON.stringify(exactShops),
      PRODUCT_MONITOR_ID:monitor.id,
      PRODUCT_MONITOR_BATCH_ID:batchId,
      // 分析摘要可能包含数百行证据，放进环境变量会触发 macOS spawn E2BIG。
      PRODUCT_ANALYSIS_CONTEXT_FILE:analysisContextFile,
      PRODUCT_SKIP_RANKING_SEARCH:skipRankingSearch?"1":"0",
      PRODUCT_MERGE_EXISTING_REPORT:mergeExisting?"1":"0",
      PRODUCT_SKIP_DERIVED_SHOPS:skipDerivedShops||requestedShopIds.length?"1":"0",
      PRODUCT_COLLECTION_MODE:"official-export-only",
      PRODUCT_ALLOW_DETAIL_EXPORT:"1",
      PRODUCT_EXISTING_REPORT_FILE:previousSourceFile,
      PRODUCT_DETAIL_INCREMENTAL:"0",
      PRODUCT_DETAIL_RESUME:"1",
      PRODUCT_DETAIL_RETRY_MISSING_ONLY:runKind==="retry"?"1":"0",
    },async progress=>{
      const moduleLabels={creators:"达人",videos:"视频",lives:"直播",reviews:"评论",products:"商品"};
      if(progress.entityType==="product-module"||progress.entityType==="shop-module"){
        const shopModule=progress.entityType==="shop-module",entityIndex=Math.max(1,number(shopModule?progress.shopIndex:progress.productIndex)||1),entityTotal=Math.max(1,number(shopModule?progress.shopTotal:progress.productTotal)||1);
        const step=Math.max(0,number(progress.page)||0),rows=Math.max(0,number(progress.rows)||0),moduleLabel=moduleLabels[text(progress.module)]||text(progress.module)||"明细";
        const stage=`${shopModule?"竞品店":"竞品"} ${entityIndex}/${entityTotal} · ${moduleLabel}官方导出${step>=1?`完成（${rows} 行）`:"处理中"}`;
        const entityFraction=step>=1?1:0.35,base=shopModule?80:20,span=shopModule?18:60,progressValue=Math.min(shopModule?98:80,base+Math.round(((entityIndex-1+entityFraction)/entityTotal)*span));
        monitor.research={...monitor.research,stage,progress:progressValue,currentModule:text(progress.module),currentRows:rows,collectionStrategy:"zhenghe-official-export-only",...(shopModule?{currentShopId:text(progress.shopId),shopIndex:entityIndex,shopTotal:entityTotal}:{currentProductId:text(progress.productId),productIndex:entityIndex,productTotal:entityTotal})};
        if(collectionRun)monitor.lastCollection={...(monitor.lastCollection||{}),status:"running",stage,detailStage:shopModule?"shops":"products",currentModule:text(progress.module),currentRows:rows,collectionStrategy:"zhenghe-official-export-only"};
        monitor.updatedAt=now();await save();return;
      }
      const completed=Math.max(0,number(progress.completed)||0),total=Math.max(1,number(progress.total)||resolvedLimit);
      const shopProgress=progress.entityType==="shop";
      monitor.research={...monitor.research,stage:shopProgress?`正在导出竞品店详情 ${completed}/${total}`:`正在导出竞品详情 ${completed}/${total}`,progress:shopProgress?Math.min(98,80+Math.round(completed/total*18)):Math.min(80,20+Math.round(completed/total*60)),...(shopProgress?{shopsCompleted:completed,shopTotal:total,currentShopId:text(progress.shopId)}:{detailsCompleted:completed,detailTotal:total,currentProductId:text(progress.productId)})};
      if(collectionRun)monitor.lastCollection={...(monitor.lastCollection||{}),status:"running",stage:monitor.research.stage,detailStage:shopProgress?"shops":"products",...(shopProgress?{shopsCompleted:completed,shopTotal:total}:{detailsCompleted:completed,detailTotal:total})};
      monitor.updatedAt=now();await save();
    });
    const source=JSON.parse(await readFile(sourceFile,"utf8"));
    attachZhengheDetailQualificationMetadata(monitor,source);
    const details=normalizeResearchDetails(source.details||[]),shops=normalizeResearchShops(source.shops||[]);
    const resolvedBatchId=source.batchId||batchId;
    const applied=applyResearchFacts(monitor,details,shops,source);
    const quality=productMonitorResearchQuality(monitor,details,shops);
    const counts={...productMonitorResearchCounts(source,details,shops),detailsMissing:quality.retryPlan.missingProductIds.length,shopsMissing:quality.retryPlan.missingShopIds.length};
    counts.products=monitor.detailCollectionSelection?.productIds?.length??Math.max(counts.products,monitor.monitoredProductIds.length);counts.shops=monitor.detailCollectionSelection?.shopIds?.length??Math.max(counts.shops,monitor.monitoredShopIds.length);
    const missingFields=unique([...(source.missingFields||[]),...quality.retryPlan.missingProductIds.map(id=>`product:${id}:detail`),...quality.retryPlan.missingShopIds.map(id=>`shop:${id}:detail`)]);
    monitor.research={...(monitor.research||{}),status:quality.status,runKind,taskId:source.taskId||monitor.id,batchId:resolvedBatchId,counts,details,shops,missingFields,retryPlan:quality.retryPlan};
    refreshProductMonitorExportManifest(monitor);refreshSummary(monitor);
    source.analysisProfile=monitor.analysisProfile||null;source.analysisSummary=monitor.analysisSummary||null;
    await writeJsonAtomic(sourceFile,source);
    const safeResolvedBatchId=resolvedBatchId.replace(/[^\w.-]+/g,"_").replace(/\.{2,}/g,"_")||"official";
    const reportPackage=await buildProductMonitorReportPackage(source,sourceFile),batchDirectory=safeDataPath(outputDir,"batches",safeResolvedBatchId);
    await Promise.all([
      copyFile(sourceFile,path.join(batchDirectory,"source.json")),copyFile(reportPackage.workbookFile,path.join(batchDirectory,"AI分析数据包.xlsx")),copyFile(reportPackage.summaryFile,path.join(batchDirectory,"今日变化摘要.md")),
      copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json")),
    ]);
    monitor.research={status:quality.status,startedAt:monitor.research.startedAt,completedAt:now(),reportDate,query,market:monitor.scanMarket||"GLOBAL",stage:quality.stage,progress:100,runKind,taskId:source.taskId||monitor.id,batchId:resolvedBatchId,batchDirectory,sourceFile,workbookFile:safeDataPath(outputDir,"AI分析数据包.xlsx"),summaryFile:safeDataPath(outputDir,"今日变化摘要.md"),analysisWorkbookFile:safeDataPath(outputDir,"analysis_detail.xlsx"),monitoringWorkbookFile:safeDataPath(outputDir,"monitoring_list.xlsx"),analysisReportFile:safeDataPath(outputDir,"analysis_report.md"),analysisSummaryFile:safeDataPath(outputDir,"analysis_summary.json"),counts,applied,collectionMode:source.collectionMode,details,shops,missingFields,retryPlan:quality.retryPlan,evidenceIndex:source.evidenceIndex||{}};
    refreshProductMonitorExportManifest(monitor);refreshSummary(monitor);
    monitor.analysisReports={...(monitor.analysisReports||{}),status:finalAnalysisReportStatus(monitor),generatedAt:monitor.research.completedAt,reportDate,batchId:resolvedBatchId,batchDirectory:monitor.research.batchDirectory,sourceFile,analysisWorkbookFile:monitor.research.analysisWorkbookFile,monitoringWorkbookFile:monitor.research.monitoringWorkbookFile,analysisReportFile:monitor.research.analysisReportFile,analysisSummaryFile:monitor.research.analysisSummaryFile,sourceType:text(source.sourceType)||text(monitor.analysisReports?.sourceType),sourcePolicy:"official_export_only",selectedProductCount:monitor.monitoredProductIds.length};
    if(collectionRun)monitor.lastCollection={...(monitor.lastCollection||{}),status:quality.status,completedAt:now(),stage:quality.stage,runKind,detailsCompleted:counts.detailsCompleted,detailsPartial:counts.detailsPartial,detailsFailed:counts.detailsFailed,detailsMissing:counts.detailsMissing,detailTotal:counts.products,shopsCompleted:counts.shopsCompleted,shopsPartial:counts.shopsPartial,shopsFailed:counts.shopsFailed,shopsMissing:counts.shopsMissing,shopTotal:counts.shops,detailCounts:{videos:counts.videos,creators:counts.creators,lives:counts.lives,reviews:counts.reviews,shopProducts:counts.shopProducts,shopCreators:counts.shopCreators,shopVideos:counts.shopVideos,shopLives:counts.shopLives},missingFields,retryPlan:quality.retryPlan,batchId:resolvedBatchId,sourceFile,workbookFile:path.join(outputDir,"AI分析数据包.xlsx"),summaryFile:path.join(outputDir,"今日变化摘要.md"),analysisWorkbookFile:path.join(outputDir,"analysis_detail.xlsx"),monitoringWorkbookFile:path.join(outputDir,"monitoring_list.xlsx"),analysisReportFile:path.join(outputDir,"analysis_report.md"),analysisSummaryFile:path.join(outputDir,"analysis_summary.json")};
    monitor.updatedAt=now();await save();return monitor.research;
  }catch(error){monitor.research={...monitor.research,status:"failed",failedAt:now(),stage:"深度研究失败",error:error.message,progress:0};if(collectionRun)monitor.lastCollection={...(monitor.lastCollection||{}),status:"failed",failedAt:now(),stage:"已选竞品或竞品店详情采集失败",error:error.message};monitor.updatedAt=now();await save();throw error;}
  finally{await releaseZhengheLock(monitor.id);}
}

export async function runProductMonitorFullRefresh(id) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const productIds=unique((monitor.monitoredProductIds||[]).map(String));
  if(!productIds.length)throw Object.assign(new Error("当前商品还没有已筛选竞品，请先选择监控对象"),{status:409});
  await runProductMonitor(id,{discover:true,baseline:true,live:true});
  const current=readProductMonitor(id);
  current.lastCollection={...(current.lastCollection||{}),status:"running",stage:`榜单官方导出完成，正在导出 ${productIds.length} 个已选竞品详情`,detailsCompleted:0,detailTotal:productIds.length,collectionStrategy:"zhenghe-official-export-only"};current.updatedAt=now();await save();
  const research=await runProductMonitorResearch(id,{detailLimit:Math.min(productIds.length,100),productIds,skipRankingSearch:true,collectionRun:true});
  return {monitor:readProductMonitor(id),research};
}

function snapshotMissingFields(overview, mapping) {
  return Object.entries(mapping).filter(([,key])=>/^(?:|--|—|未采集)$/.test(text(overview?.[key]))).map(([field])=>field);
}

export function applyProductMonitorOverviewSnapshots(monitor, source = {}, batchId = "") {
  throw Object.assign(new Error("郑和页面概览快照写入已停用；请导入官网导出文件"),{status:410,code:"ZHENGHE_OFFICIAL_EXPORT_REQUIRED"});
  const sourceProducts=new Map((source.selectedProducts||[]).map(item=>[text(item.id||item.productId),item]));
  const collectedProductIds=new Set(),collectedShopTargets=new Set(),missingFields=[];
  let productSnapshotsAdded=0,shopSnapshotsAdded=0;
  for(const detail of (source.details||[]).filter(item=>item?.status!=="failed"&&item?.productId)){
    const id=text(detail.productId);
    if(!monitor.monitoredProductIds.includes(id))continue;
    const overview=detail.overview||{},selected=sourceProducts.get(id)||{};
    const candidate=monitor.candidateProducts.find(item=>productKey(item)===id)||selected;
    const entityMissing=snapshotMissingFields(overview,{
      price:"price",sales:"periodSales",gmv:"periodRevenue",totalSales:"totalSales",totalRevenue:"totalRevenue",
      exposure:"exposure",conversionRate:"conversionRate",relatedCreators:"creatorsTotal",newCreators:"creatorsNew",relatedVideos:"videosTotal",newVideos:"videosNew",relatedLives:"livesTotal",newLives:"livesNew",
      rating:"rating",reviewCount:"reviewCount",listedAt:"listedAt",
    });
    if(!text(detail.shop?.id||detail.shop?.shopId))entityMissing.push("shopId");
    if(!text(detail.shop?.logoUrl))entityMissing.push("shopLogoUrl");
    const facts={
      rank:null,
      priceValue:nullableZhengheMetric(overview.price),priceUsd:null,priceRaw:text(overview.price),
      sales:nullableZhengheMetric(overview.periodSales),salesRaw:text(overview.periodSales),sales7d:nullableZhengheMetric(overview.periodSales),sales7dRaw:text(overview.periodSales),
      gmvValue:nullableZhengheMetric(overview.periodRevenue),gmvUsd:null,gmvRaw:text(overview.periodRevenue),gmv7dValue:nullableZhengheMetric(overview.periodRevenue),
      totalSales:nullableZhengheMetric(overview.totalSales),totalSalesRaw:text(overview.totalSales),totalRevenueValue:nullableZhengheMetric(overview.totalRevenue),totalRevenueRaw:text(overview.totalRevenue),
      exposure:nullableZhengheMetric(overview.exposure),exposureRaw:text(overview.exposure),conversionRate:nullableZhengheMetric(overview.conversionRate),
      relatedCreators:nullableZhengheMetric(overview.creatorsTotal),relatedVideos:nullableZhengheMetric(overview.videosTotal),relatedLives:nullableZhengheMetric(overview.livesTotal),
      newCreators:nullableZhengheMetric(overview.creatorsNew),newVideos:nullableZhengheMetric(overview.videosNew),newLives:nullableZhengheMetric(overview.livesNew),
      rating:nullableZhengheMetric(overview.rating),reviewCount:nullableZhengheMetric(overview.reviewCount),listedAt:text(overview.listedAt),commissionRaw:text(overview.commission),
      snapshotPeriod:text(overview.period)||PRODUCT_MONITOR_SNAPSHOT_CAPABILITIES.product.period,snapshotDateRange:text(overview.dateRange),
      shopId:text(detail.shop?.id||detail.shop?.shopId),shop:text(detail.shop?.name||candidate.shop),shopUrl:text(detail.shop?.detailUrl),shopLogoUrl:text(detail.shop?.logoUrl),shopType:text(detail.shop?.shopType||overview.shopType||candidate.shopType),
    };
    const capturedAt=text(detail.capturedAt)||text(source.capturedAt)||now(),sourceVersion=`${text(overview.sourceUpdatedAt)}|${capturedAt}|zhenghe-product-overview-snapshot-v1`;
    const evidence={sourceUrl:text(detail.sourceUrl),period:facts.snapshotPeriod,dateRange:facts.snapshotDateRange,fields:Object.keys(overview)};
    const current=productSnapshot({...candidate,...facts,id,productId:id},sourceVersion,{batchId,taskId:text(source.taskId)||monitor.id,source:"郑和数据企业版pro",sourceType:"zhenghe_product_detail_snapshot",collectionMode:"zhenghe-product-overview-snapshot",evidence,missingFields:entityMissing,collectedAt:capturedAt});
    const history=monitor.productSnapshots[id]||[];
    monitor.events.push(...diffEvents(history.at(-1),current,"product"));
    monitor.productSnapshots[id]=[...history,current];
    if(candidate&&candidate!==selected){
      const {rank,...candidateFacts}=facts;
      Object.assign(candidate,candidateFacts,{detailCapturedAt:capturedAt,detailCollectionMode:"zhenghe-product-overview-snapshot",detailMissingFields:entityMissing});
    }
    collectedProductIds.add(id);productSnapshotsAdded+=1;
    missingFields.push(...entityMissing.map(field=>`product:${id}:${field}`));
  }

  const wantedShopIds=unique((monitor.monitoredShopIds||[]).map(String));
  const replacements=new Map();
  for(const detail of (source.shops||[]).filter(item=>item?.status!=="failed"&&item?.shopId)){
    const overview=detail.overview||{},actualId=text(detail.shopId||overview.shopId),name=text(detail.name||overview.name);
    const aliases=new Set([actualId,name].filter(Boolean).map(value=>value.toLowerCase()));
    const requestedId=wantedShopIds.find(id=>aliases.has(text(id).toLowerCase())||(monitor.candidateShops||[]).some(shop=>shopKey(shop)===id&&aliases.has(text(shop.name).toLowerCase())));
    if(!requestedId)continue;
    const entityMissing=snapshotMissingFields(overview,{
      sales:"periodSalesRaw",gmv:"periodRevenueRaw",averagePrice:"averagePriceRaw",productCount:"productCountRaw",activeProductCount:"activeProductCountRaw",
      totalSales:"totalSalesRaw",totalRevenue:"totalRevenueRaw",relatedCreators:"creatorsTotalRaw",newCreators:"creatorsNewRaw",relatedVideos:"videosTotalRaw",newVideos:"videosNewRaw",relatedLives:"livesTotalRaw",newLives:"livesNewRaw",
      rating:"rating",reviewCount:"reviewCountRaw",followers:"followersRaw",likes:"likesRaw",accountVideos:"accountVideosRaw",market:"market",shopType:"shopType",
    });
    if(!text(detail.logoUrl||overview.logoUrl))entityMissing.push("logoUrl");
    let candidate=monitor.candidateShops.find(shop=>shopKey(shop)===requestedId||text(shop.sourceShopId)===actualId||text(shop.name).toLowerCase()===name.toLowerCase());
    if(!candidate){candidate={id:actualId,sourceShopId:actualId,name,linkedCandidate:true,autoSelectable:true,matchEvidence:"已选竞品详情页关联的真实店铺 ID"};monitor.candidateShops.push(candidate);}
    const facts={
      id:actualId,shopId:actualId,sourceShopId:actualId,name:name||candidate.name,logoUrl:text(detail.logoUrl||overview.logoUrl),shopUrl:text(detail.detailUrl||detail.sourceUrl),
      category:text(overview.category)||candidate.category,market:text(overview.market)||candidate.market,shopType:text(overview.shopType)||candidate.shopType,
      rank:null,sales:nullableZhengheMetric(overview.periodSalesRaw),salesRaw:text(overview.periodSalesRaw),gmvValue:nullableZhengheMetric(overview.periodRevenueRaw),gmvUsd:null,gmvRaw:text(overview.periodRevenueRaw),
      averagePriceValue:nullableZhengheMetric(overview.averagePriceRaw),averagePriceUsd:null,averagePriceRaw:text(overview.averagePriceRaw),
      totalSales:nullableZhengheMetric(overview.totalSalesRaw),totalSalesRaw:text(overview.totalSalesRaw),totalRevenueValue:nullableZhengheMetric(overview.totalRevenueRaw),totalRevenueRaw:text(overview.totalRevenueRaw),
      productCount:nullableZhengheMetric(overview.productCountRaw),activeProductCount:nullableZhengheMetric(overview.activeProductCountRaw),
      relatedCreators:nullableZhengheMetric(overview.creatorsTotalRaw),relatedVideos:nullableZhengheMetric(overview.videosTotalRaw),relatedLives:nullableZhengheMetric(overview.livesTotalRaw),
      newCreators:nullableZhengheMetric(overview.creatorsNewRaw),newVideos:nullableZhengheMetric(overview.videosNewRaw),newLives:nullableZhengheMetric(overview.livesNewRaw),
      rating:nullableZhengheMetric(overview.rating),reviewCount:nullableZhengheMetric(overview.reviewCountRaw),followers:nullableZhengheMetric(overview.followersRaw),followersRaw:text(overview.followersRaw),likes:nullableZhengheMetric(overview.likesRaw),likesRaw:text(overview.likesRaw),accountVideos:nullableZhengheMetric(overview.accountVideosRaw),accountVideosRaw:text(overview.accountVideosRaw),
      snapshotPeriod:text(overview.period)||PRODUCT_MONITOR_SNAPSHOT_CAPABILITIES.shop.period,snapshotDateRange:text(overview.dateRange),sourceUpdatedAt:text(overview.sourceUpdatedAt),
      productDetailCount:null,creatorDetailCount:null,videoDetailCount:null,liveDetailCount:null,dataCompleteness:"zhenghe-shop-overview-snapshot",
    };
    const capturedAt=text(detail.capturedAt)||text(source.capturedAt)||now(),sourceVersion=`${text(overview.sourceUpdatedAt)}|${capturedAt}|zhenghe-shop-overview-snapshot-v1`;
    const evidence={sourceUrl:text(detail.sourceUrl),period:facts.snapshotPeriod,dateRange:facts.snapshotDateRange,fields:Object.keys(overview)};
    const previousHistory=monitor.shopSnapshots[actualId]||monitor.shopSnapshots[requestedId]||[];
    const current=shopSnapshot({...candidate,...facts},sourceVersion,{batchId,taskId:text(source.taskId)||monitor.id,source:"郑和数据企业版pro",sourceType:"zhenghe_shop_detail_snapshot",collectionMode:"zhenghe-shop-overview-snapshot",evidence,missingFields:entityMissing,collectedAt:capturedAt});
    monitor.events.push(...diffEvents(previousHistory.at(-1),current,"shop"));
    monitor.shopSnapshots[actualId]=[...previousHistory,current];
    if(actualId!==requestedId)delete monitor.shopSnapshots[requestedId];
    Object.assign(candidate,facts,{detailCapturedAt:capturedAt,detailCollectionMode:"zhenghe-shop-overview-snapshot",detailMissingFields:entityMissing});
    replacements.set(requestedId,actualId);collectedShopTargets.add(requestedId);shopSnapshotsAdded+=1;
    missingFields.push(...entityMissing.map(field=>`shop:${actualId}:${field}`));
  }
  if(replacements.size)monitor.monitoredShopIds=unique(monitor.monitoredShopIds.map(id=>replacements.get(id)||id));
  const missingProductIds=monitor.monitoredProductIds.filter(id=>!collectedProductIds.has(id));
  const missingShopIds=wantedShopIds.filter(id=>!collectedShopTargets.has(id));
  missingFields.push(...missingProductIds.map(id=>`product:${id}:overview`),...missingShopIds.map(id=>`shop:${id}:overview`));
  applyCategorySalesRanks(monitor);
  refreshCategorySalesRankEvents(monitor);
  refreshSummary(monitor);
  return {productSnapshotsAdded,shopSnapshotsAdded,missingProductIds,missingShopIds,missingFields:unique(missingFields)};
}

export function productMonitorSnapshotProducts(monitor = {}) {
  const candidates=new Map((monitor.candidateProducts||[]).map(product=>[productKey(product),product]));
  return unique((monitor.monitoredProductIds||[]).map(String)).map(productId=>{
    const latest=(monitor.productSnapshots?.[productId]||[]).at(-1)||{};
    const product={...latest,...(candidates.get(productId)||{})};
    const detailUrl=resolveZhengheProductDetailUrl(productId,product.detailUrl,product.sourceUrl,product.productUrl);
    const platformProductUrl=isTikTokProductUrl(product.productUrl)?text(product.productUrl):text(product.platformProductUrl);
    return {...product,id:productId,productId,title:text(product.title),detailUrl,platformProductUrl};
  }).filter(product=>product.detailUrl);
}

export async function runProductMonitorSnapshotRefresh(id) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const productIds=unique((monitor.monitoredProductIds||[]).map(String));
  const shopIds=unique((monitor.monitoredShopIds||[]).map(String));
  if(!productIds.length&&!shopIds.length)throw Object.assign(new Error("当前商品还没有已筛选竞品或竞品店，请先选择监控对象"),{status:409});
  if(monitor.research?.status==="running"||monitor.lastCollection?.status==="running")throw Object.assign(new Error("该商品已有采集任务正在运行"),{status:409});
  // 保留旧接口路径以兼容前端，但行为已经固定为“已选对象轻量页面快照”。
  // 同一档案、同一业务周期由队列幂等键防重；不会重新识图，也不会触发 FastMoss 导出或隐藏 API。
  return runProductMonitor(id,{discover:true,baseline:true,live:true,runKind:"scheduled",provider:productMonitorProviderForRun(monitor,"scheduled"),selected:{productIds,shopIds},filters:{runKind:"scheduled",provider:productMonitorProviderForRun(monitor,"scheduled")}});
}

export async function runProductMonitorDetailRefresh(id,{selected=null,provider="",jobId="",selectionSource=""}={}) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const expectedProvider=productMonitorProviderForRun(monitor,"details");
  if(expectedProvider!=="zhenghe"||provider&&provider!==expectedProvider)throw Object.assign(new Error("详情任务必须使用郑和官方导出"),{status:409});
  const eligible=selectionSource==="product_overview_priority"?productOverviewPriorityDetailSelection(monitor,selected):(monitor.monitoringProvider==="fastmoss"?fastMossEligibleDetailSelection(monitor):{productIds:monitor.monitoredProductIds,shopIds:monitor.monitoredShopIds});
  const requestedProducts=Array.isArray(selected?.productIds)?unique(selected.productIds.map(String)):eligible.productIds;
  const requestedShops=Array.isArray(selected?.shopIds)?unique(selected.shopIds.map(String)):eligible.shopIds;
  const productIds=requestedProducts.filter(id=>eligible.productIds.includes(id));
  const shopIds=requestedShops.filter(id=>eligible.shopIds.includes(id));
  if(!productIds.length&&!shopIds.length)throw Object.assign(new Error("当前商品还没有已筛选竞品或竞品店，请先选择监控对象"),{status:409});
  monitor.lastCollection={...(monitor.lastCollection||{}),status:"running",runKind:"details",provider:"zhenghe",taskId:text(jobId)||monitor.lastCollection?.taskId,stage:`正在逐模块导出 ${productIds.length} 个重点竞品及 ${shopIds.length} 家重点竞品店郑和官方明细`,detailsCompleted:0,detailTotal:productIds.length,shopsCompleted:0,shopTotal:shopIds.length,collectionStrategy:"zhenghe-official-export-only",incremental:false,resumable:true};monitor.updatedAt=now();await save();
  const research=await runProductMonitorResearch(id,{detailLimit:Math.max(1,Math.min(productIds.length,100)),productIds,shopIds,skipProducts:productIds.length===0,skipDerivedShops:selectionSource==="product_overview_priority",skipRankingSearch:true,collectionRun:true,runKind:"details"});
  return {monitor:readProductMonitor(id),research};
}

export async function runProductMonitorRetryMissingDetails(id,{selected=null,provider="",jobId=""}={}) {
  const monitor=readProductMonitor(id);if(!monitor)throw Object.assign(new Error("商品监控不存在"),{status:404});
  const expectedProvider=productMonitorProviderForRun(monitor,"retry");
  if(expectedProvider!=="zhenghe"||provider&&provider!==expectedProvider)throw Object.assign(new Error("详情补导任务必须使用郑和官方导出"),{status:409});
  const plan=productMonitorRetryPlan(monitor);
  if(!plan.productIds.length&&!plan.shopIds.length){
    throw Object.assign(new Error("当前没有失败或不完整的详情模块"),{status:409});
  }
  const missingShopNames=new Set(plan.missingShopIds.map(id=>text(id).toLowerCase()));
  const rediscoveryProductIds=(monitor.candidateProducts||[]).filter(product=>monitor.monitoredProductIds.includes(productKey(product))&&(
    missingShopNames.has(text(product.shop).toLowerCase())||missingShopNames.has(text(product.shopId).toLowerCase())
  )).map(product=>productKey(product));
  const eligible=monitor.monitoringProvider==="fastmoss"?fastMossEligibleDetailSelection(monitor):{productIds:monitor.monitoredProductIds,shopIds:monitor.monitoredShopIds};
  const selectedProducts=Array.isArray(selected?.productIds)?selected.productIds:eligible.productIds;
  const selectedShops=Array.isArray(selected?.shopIds)?selected.shopIds:eligible.shopIds;
  const retryProductIds=unique([...plan.productIds,...rediscoveryProductIds]).filter(id=>eligible.productIds.includes(id)&&selectedProducts.includes(id));
  const retryShopIds=plan.shopIds.filter(id=>eligible.shopIds.includes(id)&&selectedShops.includes(id));
  if(!retryProductIds.length&&!retryShopIds.length)throw Object.assign(new Error("重点对象中没有可补导的详情缺口"),{status:409});
  monitor.lastCollection={...(monitor.lastCollection||{}),status:"running",runKind:"retry",provider:"zhenghe",taskId:text(jobId)||monitor.lastCollection?.taskId,stage:`正在补导 ${retryProductIds.length} 个重点竞品、${retryShopIds.length} 家重点店铺`,retryPlan:{...plan,productIds:retryProductIds,shopIds:retryShopIds}};monitor.updatedAt=now();await save();
  const research=await runProductMonitorResearch(id,{detailLimit:Math.max(1,retryProductIds.length),productIds:retryProductIds,shopIds:retryShopIds,skipProducts:retryProductIds.length===0,skipDerivedShops:retryShopIds.length===0,skipRankingSearch:true,collectionRun:true,mergeExisting:true,runKind:"retry"});
  return {monitor:readProductMonitor(id),research,retryPlan:plan};
}
