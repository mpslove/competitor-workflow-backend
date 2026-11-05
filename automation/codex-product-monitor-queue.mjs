import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { productMonitorJobsDir } from "./config.mjs";
import { writeJsonAtomic } from "./store.mjs";

const JOB_ID = /^cpmj_[a-z0-9_-]+$/i;
const ACTIVE = new Set(["pending", "claimed", "exporting", "validating", "importing"]);
const SUCCESS = new Set(["completed", "partial"]);
const TERMINAL = new Set(["completed", "partial", "failed", "waiting_login", "needs_attention"]);
const enqueueOperations=new Map();
const updateOperations=new Map();
let claimOperation=Promise.resolve();
const now = () => new Date().toISOString();
const text = value => String(value ?? "").trim();
const uniqueSorted = values => [...new Set((values || []).map(text).filter(Boolean))].sort((a, b) => a.localeCompare(b));
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);

function serializeEnqueue(idempotencyKey, operation) {
  const previous=enqueueOperations.get(idempotencyKey)||Promise.resolve();
  const running=previous.catch(()=>{}).then(operation);
  enqueueOperations.set(idempotencyKey,running);
  return running.finally(()=>{if(enqueueOperations.get(idempotencyKey)===running)enqueueOperations.delete(idempotencyKey);});
}

function serializeJobUpdate(jobId, operation) {
  const previous=updateOperations.get(jobId)||Promise.resolve();
  const running=previous.catch(()=>{}).then(operation);
  updateOperations.set(jobId,running);
  return running.finally(()=>{if(updateOperations.get(jobId)===running)updateOperations.delete(jobId);});
}

export function productMonitorBusinessDate(value = new Date()) {
  const date=value instanceof Date?value:new Date(value);
  if(!Number.isFinite(date.getTime()))throw Object.assign(new Error("商品采集任务业务日期无效"),{status:400});
  const parts=Object.fromEntries(new Intl.DateTimeFormat("en-US",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(date).map(part=>[part.type,part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function normalizedPeriodKey(periodKey = "") {
  const period=text(periodKey);
  if(!period)return productMonitorBusinessDate();
  if(!/^\d{4}-\d{2}-\d{2}$/.test(period))throw Object.assign(new Error("商品采集任务业务日期格式无效"),{status:400});
  return period;
}

function scheduledPeriod(monitor = {}, periodKey = "") {
  const businessDate=normalizedPeriodKey(periodKey);
  const scheduleMode=["daily","weekly","monthly"].includes(text(monitor.scheduleMode))?text(monitor.scheduleMode):"daily";
  if(scheduleMode==="weekly"){
    const [year,month,day]=businessDate.split("-").map(Number);
    const monday=new Date(Date.UTC(year,month-1,day));
    monday.setUTCDate(monday.getUTCDate()-((monday.getUTCDay()+6)%7));
    const anchor=monday.toISOString().slice(0,10);
    return {businessDate:anchor,idempotencyPeriod:`weekly:${anchor}`};
  }
  if(scheduleMode==="monthly"){
    const anchor=`${businessDate.slice(0,7)}-02`;
    return {businessDate:anchor,idempotencyPeriod:`monthly:${businessDate.slice(0,7)}`};
  }
  return {businessDate,idempotencyPeriod:`daily:${businessDate}`};
}

export function productMonitorScheduledPeriodKey(monitor = {}, periodKey = "") {
  return scheduledPeriod(monitor,periodKey).idempotencyPeriod;
}

async function hasValidScheduledSourceFile(job = {}) {
  const sourceFile=text(job.result?.sourceFile);
  if(!sourceFile||!path.isAbsolute(sourceFile))return false;
  try{
    const sourceStat=await stat(sourceFile);
    return sourceStat.isFile()&&sourceStat.size>0;
  }catch{return false;}
}

export async function reusableProductMonitorOfficialExport(job = {}) {
  const runKind=text(job.runKind);
  if(!["discovery","scheduled"].includes(runKind)||!text(job.idempotencyKey)||!text(job.monitorId))return null;
  const provider=text(job.provider);
  const priorJobs=await listProductMonitorJobs({monitorId:job.monitorId,limit:500});
  for(const prior of priorJobs){
    if(prior.id===job.id||prior.idempotencyKey!==job.idempotencyKey)continue;
    if(!["failed","waiting_login","needs_attention"].includes(text(prior.status)))continue;
    const result=prior.result||{};
    if(result.officialExportDownloaded!==true||text(result.provider)!==provider)continue;
    const sourceFile=text(result.sourceFile);
    if(!sourceFile||!path.isAbsolute(sourceFile)||!/\.xlsx?$/i.test(sourceFile))continue;
    try{
      const sourceStat=await stat(sourceFile);
      if(!sourceStat.isFile()||sourceStat.size<1)continue;
    }catch{continue;}
    return {
      sourceFile,
      provider,
      previousJobId:prior.id,
      collectedAt:text(result.collectedAt||prior.failedAt||prior.updatedAt),
      appliedFilters:Array.isArray(result.appliedFilters)?result.appliedFilters:[],
      executorPeriodEvidence:result.executorPeriodEvidence&&typeof result.executorPeriodEvidence==="object"
        ? result.executorPeriodEvidence
        : null,
    };
  }
  return null;
}

export function productMonitorDiscoveryFingerprint(monitor = {}) {
  const imageUrl=text(monitor.product?.imageUrl);
  return digest({
    provider:productMonitorProviderForRunKind(monitor,"discovery"),
    product:{
      name:text(monitor.product?.name),
      category:text(monitor.product?.category),
      brand:text(monitor.product?.brand),
      keywords:text(monitor.product?.keywords),
      productUrl:text(monitor.product?.productUrl),
      imageRevision:imageUrl?createHash("sha256").update(imageUrl).digest("hex"):"",
    },
    filters:{
      market:text(monitor.scanMarket||monitor.market)||"GLOBAL",
      targetMarket:text(monitor.market)||"GLOBAL",
      sortBy:text(monitor.scanSortBy)||"orders",
      period:text(monitor.scanPeriod)||"recent7",
      targetCount:text(monitor.scanTargetCount)||"all",
    },
  });
}

export function productMonitorProviderForRunKind(monitor = {}, runKind = "discovery") {
  const kind=text(runKind)||"discovery";
  const requested=kind==="scheduled"
    ? monitor.monitoringProvider
    : (kind==="details"||kind==="retry")
      ? monitor.detailProvider
      : monitor.discoveryProvider;
  const legacy=text(monitor.discoveryProvider)||"zhenghe";
  return ["fastmoss","zhenghe"].includes(text(requested))?text(requested):(["fastmoss","zhenghe"].includes(legacy)?legacy:"zhenghe");
}

export function productMonitorCollectionFingerprint(monitor = {}, runKind = "scheduled") {
  const provider=productMonitorProviderForRunKind(monitor,runKind);
  return digest({
    provider,
    product:{
      name:text(monitor.product?.name),
      category:text(monitor.product?.category),
      imageRevision:text(monitor.product?.imageUrl)?createHash("sha256").update(text(monitor.product.imageUrl)).digest("hex"):"",
    },
    filters:{
      market:provider==="zhenghe"?text(monitor.scanMarket||"GLOBAL"):text(monitor.market||monitor.scanMarket||"GLOBAL"),
      sortBy:text(monitor.scanSortBy)||"orders",
      period:text(monitor.scanPeriod)||"recent7",
      targetCount:text(monitor.scanTargetCount)||"all",
    },
    selected:{
      productIds:uniqueSorted(monitor.monitoredProductIds),
      shopIds:uniqueSorted(monitor.monitoredShopIds),
    },
  });
}

export function productMonitorSelectionFingerprint(monitor = {}, detailModules = [], runKind = "details") {
  return digest({
    detailTargetProtocol:["details","retry"].includes(runKind)?"exact-qualified-targets-v2":undefined,
    provider:productMonitorProviderForRunKind(monitor,runKind),
    productIds:uniqueSorted(monitor.monitoredProductIds),
    shopIds:uniqueSorted(monitor.monitoredShopIds),
    detailModules:uniqueSorted(detailModules),
  });
}

export function isTerminalProductMonitorJobStatus(status = "") {
  return TERMINAL.has(text(status));
}

export function productMonitorJobReplayDisposition(job = {}, action = "") {
  if(!isTerminalProductMonitorJobStatus(job.status))return "proceed";
  if(action==="fail"||SUCCESS.has(text(job.status)))return "reuse";
  return "reject";
}

function jobPath(jobId) {
  if (!JOB_ID.test(text(jobId))) throw Object.assign(new Error("商品采集任务 ID 无效"), { status:400 });
  return path.join(productMonitorJobsDir, `${jobId}.json`);
}

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

async function saveJob(job) {
  await mkdir(productMonitorJobsDir, { recursive:true });
  job.updatedAt = now();
  await writeJsonAtomic(jobPath(job.id), job);
  return job;
}

export function productMonitorJobKey(monitor, runKind = "discovery", periodKey = "", detailModules = []) {
  const kind=text(runKind)||"discovery";
  if(kind==="discovery")return `${monitor.id}:discovery:${productMonitorDiscoveryFingerprint(monitor)}`;
  const period=kind==="scheduled"?productMonitorScheduledPeriodKey(monitor,periodKey):normalizedPeriodKey(periodKey);
  if(kind==="details"||kind==="retry")return `${monitor.id}:${kind}:${period}:${productMonitorSelectionFingerprint(monitor,detailModules,kind)}`;
  return `${monitor.id}:${kind}:${period}:${productMonitorCollectionFingerprint(monitor,kind)}`;
}

export async function listProductMonitorJobs({ status = "", monitorId = "", limit = 100 } = {}) {
  await mkdir(productMonitorJobsDir, { recursive:true });
  const files = (await readdir(productMonitorJobsDir)).filter(name => /^cpmj_.+\.json$/i.test(name));
  const jobs = (await Promise.all(files.map(name => readJson(path.join(productMonitorJobsDir, name))))).filter(Boolean);
  const filtered = jobs.filter(job => (!status || job.status === status) && (!monitorId || job.monitorId === monitorId));
  return filtered.sort((a, b) => text(b.createdAt).localeCompare(text(a.createdAt))).slice(0, Math.max(1, Math.min(500, Number(limit) || 100)));
}

export async function readProductMonitorJob(jobId) {
  const job = await readJson(jobPath(jobId));
  if (!job) throw Object.assign(new Error("商品采集任务不存在"), { status:404 });
  return job;
}

export async function enqueueProductMonitorJob(monitor, { runKind = "discovery", reason = "manual", periodKey = "", notBefore = "", detailModules = [], selectionSource = "" } = {}) {
  const freshSnapshot=runKind==="scheduled"&&reason==="manual_product_table_refresh"&&productMonitorProviderForRunKind(monitor,runKind)==="fastmoss";
  const resolvedDetailModules=detailModules.length ? detailModules : (["details","retry"].includes(runKind) ? ["creators", "videos", "lives", "reviews", "shops"] : []);
  const idempotencyKey = productMonitorJobKey(monitor, runKind, periodKey, resolvedDetailModules);
  const businessDate=runKind==="discovery"
    ? productMonitorBusinessDate()
    : runKind==="scheduled"
      ? scheduledPeriod(monitor,periodKey).businessDate
      : normalizedPeriodKey(periodKey);
  const requestFingerprint=runKind==="details"||runKind==="retry"
    ? productMonitorSelectionFingerprint(monitor,resolvedDetailModules,runKind)
    : runKind==="discovery"
      ? productMonitorDiscoveryFingerprint(monitor)
      : productMonitorCollectionFingerprint(monitor,runKind);
  return serializeEnqueue(idempotencyKey,async()=>{
    let existing=null;
    for(const job of await listProductMonitorJobs({ monitorId:monitor.id, limit:500 })){
      if(job.idempotencyKey!==idempotencyKey)continue;
      // Manual snapshot refresh creates a new observation, but repeated clicks
      // still join the active collection. Scheduled runs remain period-idempotent.
      if(freshSnapshot&&!ACTIVE.has(job.status))continue;
      if(ACTIVE.has(job.status)||job.status==="completed"){existing=job;break;}
      // A partial retry still has an explicit missing-module plan, so reusing it would make
      // the Retry button a no-op. Scheduled partials are reusable only when their imported
      // official source file still exists; otherwise the same period must be retryable.
      if(job.status==="partial"&&runKind!=="retry"&&(runKind!=="scheduled"||await hasValidScheduledSourceFile(job))){existing=job;break;}
    }
    if (existing) return { job:existing, reused:true };
    const createdAt = now();
    const provider = productMonitorProviderForRunKind(monitor,runKind);
    const job = {
    id:`cpmj_${Date.now()}_${randomUUID().slice(0, 8)}`,
    schemaVersion:"codex-product-monitor-job.v1",
    idempotencyKey,
    businessDate,
    requestFingerprint,
    monitorId:monitor.id,
    provider,
    runKind,
    reason,
    selectionSource:text(selectionSource),
    status:"pending",
    phase:"waiting_for_local_script",
    percent:0,
    createdAt,
    updatedAt:createdAt,
    notBefore:text(notBefore) || createdAt,
    attempts:0,
    lease:null,
    product:{
      name:text(monitor.product?.name),
      imageUrl:text(monitor.product?.imageUrl),
      productUrl:text(monitor.product?.productUrl),
      category:text(monitor.product?.category),
      brand:text(monitor.product?.brand),
      keywords:text(monitor.product?.keywords),
    },
    filters:{
      market:provider === "zhenghe" ? text(monitor.scanMarket||"GLOBAL") : text(monitor.market||monitor.scanMarket||"GLOBAL"),
      targetMarket:text(monitor.market || "GLOBAL"),
      category:text(monitor.product?.category || "ALL"),
      period:text(monitor.scanPeriod)||"recent7",
      sortBy:text(monitor.scanSortBy)||"orders",
      resultScope:text(monitor.scanTargetCount)||"all",
    },
    selected:{ productIds:[...(monitor.monitoredProductIds || [])], shopIds:[...(monitor.monitoredShopIds || [])] },
    detailModules:resolvedDetailModules,
    executionPolicy:{
      scheduler:"codex",
      executor:"local-script",
      browserSession:"dedicated-signed-in-collection-profile",
      officialExportOnly:!(runKind==="scheduled"&&provider==="fastmoss"),
      apiCollection:false,
      domCollection:runKind==="scheduled"&&provider==="fastmoss",
      pageSnapshotCollection:runKind==="scheduled"&&provider==="fastmoss",
      credentialAccess:false,
      singleBrowserJob:true,
    },
    instructions:[
      `使用已登录的 ${provider === "fastmoss" ? "FastMoss" : "郑和数据"} 浏览器会话。`,
      runKind==="scheduled"&&provider==="fastmoss"
        ? "只访问 selected 中已选商品和店铺的 FastMoss 详情页，读取页面明确显示的汇总指标并保存轻量快照；禁止识图、导出详情、调用隐藏 API、拦截网络或扩展到未选对象。"
        : "只操作官网界面并使用官网提供的导出按钮，XLSX/XLS 是唯一可导入的数据证据。",
      runKind==="scheduled"&&provider==="fastmoss"?"首份快照只建立基线；后续只比较同对象、同市场、同周期的相邻快照。":"禁止调用平台隐藏 API、读取页面逐行数据、拦截网络请求或保存页面数据快照。",
      "遇到登录失效、验证码、套餐权限或导出额度不足时立即停止，回传真实原因。",
      ["details","retry"].includes(runKind)
        ? "只对两阶段分析已筛出的重点商品和重点店铺，按 detailModules 逐项执行郑和官方详情导出并保留每个原始文件。"
        : runKind==="scheduled"
          ? "对 FastMoss 中 selected 的已选商品和店铺采集周期轻量快照；不重新识图、不重复导出商品总表，首批仅建立基线。"
          : "建档后上传档案商品图进入郑和识图，选择郑和结果类目（可选全部类目）并确认，设置全球、近7天、销量降序，官方导出全部商品总表。",
    ],
    resultContract:runKind === "details" || runKind === "retry"
      ? { resultFilePath:"仅由官方 XLSX/XLS 解析生成的 source.json 绝对路径", exportFiles:"官方详情 XLSX/XLS 文件绝对路径数组", collectedAt:"ISO-8601", warnings:"string[]" }
      : runKind==="scheduled"&&provider==="fastmoss"
        ? { schemaVersion:"fastmoss-selected-object-snapshot.v1", records:"仅 selected 对象的快照记录", collectedAt:"ISO-8601", snapshotHash:"sha256", failures:"真实缺口数组" }
        : { filePath:"官方商品总表 XLSX/XLS 文件绝对路径", collectedAt:"ISO-8601", warnings:"string[]" },
    };
    await saveJob(job);
    return { job, reused:false };
  });
}

async function claimProductMonitorJobUnlocked({ worker = "local-official-export-script", leaseMinutes = 30 } = {}) {
  const jobs = await listProductMonitorJobs({ limit:500 });
  const timestamp = Date.now();
  const claimable = jobs.filter(job => {
    if (job.status === "pending") return Date.parse(job.notBefore || job.createdAt) <= timestamp;
    if (!ACTIVE.has(job.status) || job.status === "pending") return false;
    return job.lease?.expiresAt && Date.parse(job.lease.expiresAt) <= timestamp;
  }).sort((a, b) => text(a.createdAt).localeCompare(text(b.createdAt)))[0];
  if (!claimable) return null;
  const claimedAt = now();
  claimable.status = "claimed";
  claimable.phase = "claimed_by_local_script";
  claimable.percent = Math.max(5, Number(claimable.percent) || 0);
  claimable.attempts = Number(claimable.attempts || 0) + 1;
  claimable.lease = { worker:text(worker) || "local-official-export-script", claimedAt, expiresAt:new Date(Date.now() + Math.max(5, Math.min(120, Number(leaseMinutes) || 30)) * 60_000).toISOString() };
  return saveJob(claimable);
}

export function claimProductMonitorJob(input = {}) {
  const operation=claimOperation.catch(()=>{}).then(()=>claimProductMonitorJobUnlocked(input));
  claimOperation=operation.then(()=>undefined,()=>undefined);
  return operation;
}

async function updateProductMonitorJobUnlocked(jobId, input = {}) {
  const job = await readProductMonitorJob(jobId);
  // 终态任务是不可变记录；回放完成/失败回调时直接复用，不重写时间戳或结果。
  if(isTerminalProductMonitorJobStatus(job.status))return job;
  const allowed = new Set(["claimed", "exporting", "validating", "importing", "waiting_login", "needs_attention", "completed", "partial", "failed"]);
  if (input.status && !allowed.has(text(input.status))) throw Object.assign(new Error("商品采集任务状态无效"), { status:400 });
  if (input.status) job.status = text(input.status);
  if (input.phase !== undefined) job.phase = text(input.phase);
  if (input.message !== undefined) job.message = text(input.message);
  if (input.percent !== undefined) job.percent = Math.max(0, Math.min(100, Number(input.percent) || 0));
  if (input.error !== undefined) job.error = text(input.error);
  if (input.result !== undefined) job.result = input.result;
  if (["completed", "partial", "failed", "waiting_login", "needs_attention"].includes(job.status)) job.lease = null;
  if (["completed", "partial"].includes(job.status)) job.completedAt = now();
  if (job.status === "failed") job.failedAt = now();
  return saveJob(job);
}

export function updateProductMonitorJob(jobId, input = {}) {
  return serializeJobUpdate(text(jobId),()=>updateProductMonitorJobUnlocked(jobId,input));
}

export function normalizeLegacyCappedProductMonitorJob(jobId, proof = {}) {
  return serializeJobUpdate(text(jobId),async()=>{
    const job=await readProductMonitorJob(jobId);
    if(job.status!=="partial")return job;
    const monitorId=text(proof.monitorId),batchId=text(proof.batchId),sourceFile=text(proof.sourceFile);
    const resultMonitorId=text(job.result?.monitorId),resultBatchId=text(job.result?.batchId),resultSourceFile=text(job.result?.sourceFile);
    const cappedModuleCount=Number(proof.cappedModuleCount)||0;
    const capOnlyEvidence=
      proof.policy==="accept-official-export-row-count.v1"&&
      proof.qualityStatus==="completed"&&
      Number(proof.missingTargetCount||0)===0&&
      Number(proof.nonCapMissingCount||0)===0;
    // General terminal records remain immutable. This is the sole narrow exception for
    // historical jobs whose actual module coverage proves that the former row-count
    // policy was their only "partial" reason. A caller-provided boolean is insufficient.
    if(
      !capOnlyEvidence||cappedModuleCount<1||job.phase!=="completed"||
      !monitorId||job.monitorId!==monitorId||resultMonitorId!==monitorId||
      !batchId||resultBatchId!==batchId||!sourceFile||path.resolve(resultSourceFile)!==path.resolve(sourceFile)
    )throw Object.assign(new Error("旧 capped 任务缺少可验证的官方文件完成证据，拒绝改写终态"),{status:409});
    job.status="completed";
    job.phase="completed";
    job.percent=100;
    job.error="";
    job.message="脚本官方导出已完成并按实际文件接收";
    job.normalization={policy:"accept-official-export-row-count.v1",reason:"legacy_capped_only",cappedModuleCount,normalizedAt:now()};
    // Keep the original completedAt as the immutable collection completion time.
    job.lease=null;
    return saveJob(job);
  });
}

export function productMonitorQueueStatus() {
  return {
    scheduler:"codex",
    executor:"local-script",
    mode:"zhenghe-official-export-fastmoss-selected-snapshot",
    officialExportOnly:false,
    zhengheOfficialExportOnly:true,
    fastmossSelectedSnapshots:true,
    apiCollection:false,
    domCollection:true,
    pageSnapshotCollection:true,
    storesCredentials:false,
    jobsDir:productMonitorJobsDir,
  };
}
