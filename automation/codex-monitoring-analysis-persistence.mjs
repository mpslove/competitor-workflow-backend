import { createHash, randomUUID } from "node:crypto";
import { access, link, lstat, mkdir, open, readFile, readdir, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import {
  CODEX_MONITORING_MODULES,
  CODEX_MONITORING_STAGE_MODULES,
  MONITORING_ANALYSIS_AI_AUTHOR,
  refreshCodexMonitoringAnalysisStates,
  validateCodexMonitoringAnalysis,
  anchorScreeningAnalysisInput,
} from "./codex-monitoring-analysis.mjs";
import { writeJsonAtomic } from "./store.mjs";

const text=value=>String(value??"").trim();
const HISTORY_REF_SCHEMA="codex-monitoring-analysis-history-ref.v1";
const SUPPORTED_MODULES=new Set([...Object.values(CODEX_MONITORING_MODULES),...Object.values(CODEX_MONITORING_STAGE_MODULES)]);
const codedError=(code,message)=>Object.assign(new Error(message),{code});
const safeMonitorId=value=>{
  const id=text(value);
  if(!/^pm_[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)||id.includes(".."))throw codedError("invalid_monitor_id",`商品档案 ID 无效：${id||"(empty)"}`);
  return id;
};
const safeModule=value=>{
  const module=text(value);
  if(!SUPPORTED_MODULES.has(module))throw codedError("invalid_monitoring_module",`不支持的监控分析模块：${module||"(empty)"}`);
  return module;
};
const inside=(root,target)=>{
  const relative=path.relative(path.resolve(root),path.resolve(target));
  return relative===""||(!relative.startsWith(`..${path.sep}`)&&relative!==".."&&!path.isAbsolute(relative));
};
const fileExists=async file=>{try{await access(file);return true;}catch{return false;}};
const canonicalValue=value=>{
  if(Array.isArray(value))return value.map(canonicalValue);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().flatMap(key=>value[key]===undefined?[]:[[key,canonicalValue(value[key])]]));
  return value;
};
const canonicalJson=value=>`${JSON.stringify(canonicalValue(value),null,2)}\n`;
const contentHash=value=>createHash("sha256").update(canonicalJson(value)).digest("hex");

const protectedState=monitor=>JSON.stringify({
  productSnapshots:monitor.productSnapshots,
  shopSnapshots:monitor.shopSnapshots,
  snapshots:monitor.snapshots,
  events:monitor.events,
  auditLog:monitor.auditLog,
  jobs:monitor.jobs,
  collectionTask:monitor.collectionTask,
  status:monitor.status,
  stage:monitor.stage,
  lastCollection:monitor.lastCollection,
  researchStatus:monitor.research?.status,
});

async function assertPhysicalWrite(root,target){
  const base=path.resolve(root),resolved=path.resolve(target);
  if(!inside(base,resolved))throw codedError("unsafe_write_path",`写入路径必须位于数据目录内：${resolved}`);
  const baseReal=await realpath(base);let ancestor=path.dirname(resolved);
  while(!await fileExists(ancestor)){const parent=path.dirname(ancestor);if(parent===ancestor)break;ancestor=parent;}
  const ancestorReal=await realpath(ancestor);
  if(!inside(baseReal,ancestorReal))throw codedError("unsafe_write_path",`写入路径通过符号链接逃逸数据目录：${resolved}`);
  if(await fileExists(resolved)){
    if((await lstat(resolved)).isSymbolicLink())throw codedError("unsafe_write_path",`拒绝通过符号链接读写：${resolved}`);
    const targetReal=await realpath(resolved);
    if(!inside(baseReal,targetReal))throw codedError("unsafe_write_path",`写入文件通过符号链接逃逸数据目录：${resolved}`);
  }
  return resolved;
}

async function assertNoNestedSymlinks(root,target){
  const base=path.resolve(root),resolved=path.resolve(target);
  if(!inside(base,resolved))throw codedError("unsafe_write_path",`历史路径必须位于数据目录内：${resolved}`);
  const relative=path.relative(base,resolved);
  let cursor=base;
  for(const part of relative.split(path.sep).filter(Boolean)){
    cursor=path.join(cursor,part);
    try{if((await lstat(cursor)).isSymbolicLink())throw codedError("unsafe_write_path",`历史路径不得包含符号链接：${cursor}`);}
    catch(error){if(error.code==="ENOENT")break;throw error;}
  }
}

function archivableAnalysis(analysis,monitorId,module){
  if(!analysis)return null;
  const fingerprint=text(analysis.inputFingerprint);
  if(!["codex","gemini-api","chatgpt-web"].includes(text(analysis.author).toLowerCase())||text(analysis.module)!==module||text(analysis.monitorId)!==monitorId||!/^[a-f\d]{64}$/i.test(fingerprint)){
    throw codedError("unarchivable_current_analysis",`现有 ${module} 分析缺少可验证的 AI 历史身份，拒绝覆盖`);
  }
  return canonicalValue(analysis);
}

function historyDescriptor(analysis,monitorId,module){
  const normalized=archivableAnalysis(analysis,monitorId,module),fingerprint=text(normalized.inputFingerprint).toLowerCase();
  const suffix=normalized.raw_report&&normalized.projectionVersion===1?`.projection-1.${contentHash(normalized)}`:"";
  const relativePath=path.posix.join("product-monitor-analysis",monitorId,module,`${fingerprint}${suffix}.json`);
  return {
    analysis:normalized,
    payload:canonicalJson(normalized),
    reference:{
      schemaVersion:HISTORY_REF_SCHEMA,module,inputFingerprint:fingerprint,contentHash:contentHash(normalized),relativePath,
      projectionVersion:normalized.projectionVersion===1?1:0,
      promptId:text(normalized.promptId),promptVersion:text(normalized.promptVersion),promptHash:text(normalized.promptHash),
      author:text(normalized.author).toLowerCase(),status:text(normalized.status)||"completed",generatedAt:text(normalized.generatedAt),
    },
  };
}

function historyDescriptors(previous,incoming,monitorId,module){
  const current=historyDescriptor(incoming,monitorId,module);
  if(!previous)return [current];
  const prior=historyDescriptor(previous,monitorId,module);
  if(prior.reference.inputFingerprint!==current.reference.inputFingerprint)return [prior,current];
  if(previous.raw_report&&previous.raw_report===incoming.raw_report&&previous.projectionVersion!==1&&incoming.projectionVersion===1)return [prior,current];
  if(prior.reference.contentHash!==current.reference.contentHash)throw codedError("analysis_history_conflict",`同一输入指纹 ${current.reference.inputFingerprint} 已有不同分析内容，拒绝覆盖`);
  return [current];
}

function attachHistoryReferences(monitor,module,descriptors){
  const history=monitor.codexModuleAnalysisHistoryRefs&&typeof monitor.codexModuleAnalysisHistoryRefs==="object"?monitor.codexModuleAnalysisHistoryRefs:{};
  const existing=history[module];
  if(existing!==undefined&&!Array.isArray(existing))throw codedError("invalid_analysis_history_refs",`${module} 历史引用必须是数组`);
  const rows=[...(existing||[])];
  for(const {reference} of descriptors){
    const prior=rows.find(item=>text(item.inputFingerprint).toLowerCase()===reference.inputFingerprint&&Number(item.projectionVersion||0)===reference.projectionVersion&&text(item.contentHash)===reference.contentHash);
    if(prior){
      // 相同内容保留既有历史路径；不同展示投影写入独立内容寻址文件。
      continue;
    }
    rows.push(reference);
  }
  rows.sort((a,b)=>text(a.generatedAt).localeCompare(text(b.generatedAt))||text(a.inputFingerprint).localeCompare(text(b.inputFingerprint)));
  monitor.codexModuleAnalysisHistoryRefs={...history,[module]:rows};
}

async function inspectHistoryTarget(root,descriptor){
  const target=path.resolve(root,...descriptor.reference.relativePath.split("/"));
  await assertNoNestedSymlinks(root,target);
  await assertPhysicalWrite(root,target);
  if(!await fileExists(target))return {target,disposition:"missing"};
  let existing;
  try{existing=JSON.parse(await readFile(target,"utf8"));}
  catch(error){throw codedError("analysis_history_conflict",`历史文件不可解析，拒绝覆盖：${target}（${error.message}）`);}
  if(contentHash(existing)!==descriptor.reference.contentHash)throw codedError("analysis_history_conflict",`同一输入指纹已有不同历史文件，拒绝覆盖：${target}`);
  return {target,disposition:"reused"};
}

async function createHistoryTarget(root,descriptor,inspection){
  if(inspection.disposition==="reused")return "reused";
  const directory=path.dirname(inspection.target);
  await assertNoNestedSymlinks(root,directory);
  await assertPhysicalWrite(root,directory);
  await mkdir(directory,{recursive:true});
  await assertNoNestedSymlinks(root,directory);
  await assertPhysicalWrite(root,directory);
  const temporary=path.join(directory,`.${path.basename(inspection.target)}.${process.pid}.${randomUUID()}.tmp`);
  let handle;
  try{
    handle=await open(temporary,"wx",0o600);
    await handle.writeFile(descriptor.payload,"utf8");
    await handle.sync();
    await handle.close();handle=null;
    try{await link(temporary,inspection.target);}
    catch(error){
      if(error.code!=="EEXIST")throw error;
      const raced=await inspectHistoryTarget(root,descriptor);
      if(raced.disposition!=="reused")throw codedError("analysis_history_conflict",`历史文件并发写入冲突：${inspection.target}`);
      return "reused";
    }
    return "created";
  }finally{
    if(handle)await handle.close().catch(()=>{});
    await unlink(temporary).catch(error=>{if(error.code!=="ENOENT")throw error;});
  }
}

export function applyCodexMonitoringAnalysisToMonitor(monitor={},module,analysis={}){
  const next=structuredClone(monitor),before=protectedState(next);
  refreshCodexMonitoringAnalysisStates(next);
  const validation=validateCodexMonitoringAnalysis(next,module,analysis);
  if(validation.status!=="completed")throw codedError("invalid_codex_monitoring_analysis",validation.errors.join("；")||"Codex 分析验证失败");
  next.codexModuleAnalyses={...(next.codexModuleAnalyses||{}),[module]:validation.analysis};
  anchorScreeningAnalysisInput(next,validation.analysis,validation.input);
  refreshCodexMonitoringAnalysisStates(next);
  const state=next.codexModuleAnalysisStates?.[module];
  if(state?.status!=="completed"||state?.author!==MONITORING_ANALYSIS_AI_AUTHOR)throw codedError("ai_monitoring_analysis_not_adopted",`网页 GPT ${module} 分析未被采用`);
  if(protectedState(next)!==before)throw codedError("protected_state_changed","写回 Codex 分析不得改写快照、事件、任务、采集状态或档案状态");
  return next;
}

function normalizeBatchDrafts(drafts){
  if(!Array.isArray(drafts)||!drafts.length)throw codedError("analysis_drafts_required","至少需要一个 Codex 监控分析草稿");
  const seen=new Set();
  return drafts.map((draft,index)=>{
    if(!draft||typeof draft!=="object")throw codedError("invalid_analysis_draft",`第 ${index+1} 个分析草稿必须是对象`);
    const analysis=draft.analysis;
    if(!analysis||typeof analysis!=="object"||Array.isArray(analysis))throw codedError("invalid_analysis_draft",`第 ${index+1} 个分析草稿缺少 analysis 对象`);
    const monitorId=safeMonitorId(draft.monitorId||analysis.monitorId),module=safeModule(draft.module||analysis.module),key=`${monitorId}\u0000${module}`;
    if(seen.has(key))throw codedError("duplicate_analysis_draft",`同一批次重复提供 ${monitorId}/${module}`);
    seen.add(key);
    return {monitorId,module,analysis,sourceFile:text(draft.sourceFile)};
  }).sort((left,right)=>left.monitorId.localeCompare(right.monitorId)||left.module.localeCompare(right.module));
}

async function rollbackCreatedHistory(targets){
  const failures=[];
  for(const target of [...targets].reverse()){
    try{await unlink(target);}
    catch(error){if(error.code!=="ENOENT")failures.push(`${target}: ${error.message}`);}
  }
  return failures;
}

/**
 * 自动发现 draftsRoot/<monitorId>/<module>.json。
 * 目录和文件均拒绝符号链接，避免批量任务无意读取到根目录之外的草稿。
 */
export async function discoverCodexMonitoringAnalysisDrafts(draftsDirectory){
  if(!text(draftsDirectory))throw codedError("drafts_directory_required","draftsDirectory 不能为空");
  const root=path.resolve(draftsDirectory),rootStat=await lstat(root).catch(error=>{if(error.code==="ENOENT")throw codedError("drafts_directory_not_found",`草稿目录不存在：${root}`);throw error;});
  if(rootStat.isSymbolicLink()||!rootStat.isDirectory())throw codedError("invalid_drafts_directory",`草稿根目录必须是普通目录：${root}`);
  const drafts=[];
  for(const monitorEntry of (await readdir(root,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    if(monitorEntry.name.startsWith("."))continue;
    if(monitorEntry.isSymbolicLink())throw codedError("unsafe_draft_path",`草稿目录不得是符号链接：${path.join(root,monitorEntry.name)}`);
    if(!monitorEntry.isDirectory())continue;
    const monitorId=safeMonitorId(monitorEntry.name),monitorDirectory=path.join(root,monitorEntry.name);
    for(const fileEntry of (await readdir(monitorDirectory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
      if(fileEntry.name.startsWith(".")||!fileEntry.name.endsWith(".json"))continue;
      const sourceFile=path.join(monitorDirectory,fileEntry.name);
      if(fileEntry.isSymbolicLink()||!fileEntry.isFile())throw codedError("unsafe_draft_path",`分析草稿必须是普通 JSON 文件：${sourceFile}`);
      const module=safeModule(fileEntry.name.slice(0,-5));
      let analysis;
      try{analysis=JSON.parse(await readFile(sourceFile,"utf8"));}
      catch(error){throw codedError("invalid_analysis_draft_json",`分析草稿无法解析：${sourceFile}（${error.message}）`);}
      if(text(analysis?.monitorId)!==monitorId||text(analysis?.module)!==module)throw codedError("analysis_draft_identity_mismatch",`草稿目录、文件名与内容身份不一致：${sourceFile}`);
      drafts.push({monitorId,module,analysis,sourceFile});
    }
  }
  return normalizeBatchDrafts(drafts);
}

/**
 * 将多个 Codex 监控分析作为一个批次写回：
 * 1. product-monitors.json 只读取一次；
 * 2. 所有草稿、受保护状态和历史冲突先完整预检；
 * 3. apply 时只做一次乐观并发校验，并最多原子写 store 一次；
 * 4. 历史文件只追加不覆盖，提交失败会撤销本批次新建且尚未入 store 的历史文件。
 */
export async function persistCodexMonitoringAnalysisBatch({drafts,dataDirectory,apply=false}={}){
  if(!text(dataDirectory))throw codedError("data_directory_required","dataDirectory 不能为空");
  const normalizedDrafts=normalizeBatchDrafts(drafts),data=path.resolve(dataDirectory);
  const storeFile=await assertPhysicalWrite(data,path.join(data,"product-monitors.json"));
  const initialStoreText=await readFile(storeFile,"utf8");
  let monitors;
  try{monitors=JSON.parse(initialStoreText);}
  catch(error){throw codedError("invalid_monitor_store",`product-monitors.json 无法解析：${error.message}`);}
  if(!Array.isArray(monitors))throw codedError("invalid_monitor_store","product-monitors.json 必须是数组");
  const initialStoreHash=contentHash(monitors),working=structuredClone(monitors),monitorIndexes=new Map();
  for(const [index,monitor] of working.entries()){
    const id=text(monitor?.id);
    if(monitorIndexes.has(id))throw codedError("duplicate_monitor_id",`product-monitors.json 存在重复档案 ID：${id||"(empty)"}`);
    monitorIndexes.set(id,index);
  }

  const prepared=[],uniqueDescriptors=new Map();
  // 第一阶段只做内存校验；这里任何草稿失败都不会创建目录、历史文件或改写 store。
  for(const draft of normalizedDrafts){
    const index=monitorIndexes.get(draft.monitorId);
    if(index===undefined)throw codedError("monitor_not_found",`未找到商品档案：${draft.monitorId}`);
    const current=working[index],before=protectedState(current),previous=current.codexModuleAnalyses?.[draft.module]||null;
    const next=applyCodexMonitoringAnalysisToMonitor(current,draft.module,draft.analysis);
    if(protectedState(next)!==before)throw codedError("protected_state_changed",`写回 ${draft.monitorId}/${draft.module} 前后受保护状态不一致`);
    const descriptors=historyDescriptors(previous,next.codexModuleAnalyses[draft.module],draft.monitorId,draft.module);
    attachHistoryReferences(next,draft.module,descriptors);
    working[index]=next;
    for(const descriptor of descriptors){
      const key=descriptor.reference.relativePath,prior=uniqueDescriptors.get(key);
      if(prior&&prior.reference.contentHash!==descriptor.reference.contentHash)throw codedError("analysis_history_conflict",`批次内历史路径内容冲突：${key}`);
      if(!prior)uniqueDescriptors.set(key,descriptor);
    }
    const state=next.codexModuleAnalysisStates[draft.module];
    prepared.push({
      monitorId:draft.monitorId,module:draft.module,sourceFile:draft.sourceFile,status:state.status,author:state.author,
      promptId:state.promptId,promptVersion:state.promptVersion,promptHash:state.promptHash,inputFingerprint:state.expectedInputFingerprint,
      descriptors,
    });
  }

  // 第二阶段仍是只读预检：确认所有历史目标均可安全复用或创建，不能覆盖不同内容。
  const inspections=new Map();
  for(const [key,descriptor] of uniqueDescriptors)inspections.set(key,await inspectHistoryTarget(data,descriptor));
  const storeChanged=initialStoreHash!==contentHash(working);
  const resultFor=(item,dispositions)=>({
    monitorId:item.monitorId,module:item.module,sourceFile:item.sourceFile,status:item.status,author:item.author,
    promptId:item.promptId,promptVersion:item.promptVersion,promptHash:item.promptHash,inputFingerprint:item.inputFingerprint,
    history:item.descriptors.map(descriptor=>({
      ...descriptor.reference,
      disposition:dispositions?.get(descriptor.reference.relativePath)||(inspections.get(descriptor.reference.relativePath).disposition==="reused"?"reused":apply?"pending_create":"would_create"),
    })),
  });
  const baseResult={
    schemaVersion:"codex-monitoring-analysis-batch-persistence.v1",
    mode:apply?"apply":"dry-run",
    draftCount:prepared.length,
    monitorCount:new Set(prepared.map(item=>item.monitorId)).size,
    storeDisposition:storeChanged?(apply?"pending_update":"would_update"):"unchanged",
    storeWriteCount:0,
    results:prepared.map(item=>resultFor(item)),
  };
  if(!apply)return baseResult;

  const dispositions=new Map(),createdTargets=[];
  try{
    for(const [key,descriptor] of uniqueDescriptors){
      const inspection=inspections.get(key),disposition=await createHistoryTarget(data,descriptor,inspection);
      dispositions.set(key,disposition);
      if(disposition==="created")createdTargets.push(inspection.target);
    }
    // 历史准备完成后、store 提交前只做这一次乐观并发校验；失败时撤销本批新建历史。
    let currentStore;
    try{currentStore=JSON.parse(await readFile(storeFile,"utf8"));}
    catch(error){throw codedError("monitor_store_changed",`商品监控数据在批量分析回填期间已变化或损坏：${error.message}`);}
    if(contentHash(currentStore)!==initialStoreHash)throw codedError("monitor_store_changed","商品监控数据在批量分析回填期间已更新；本批次未写入，请基于最新数据重新预检");
    if(storeChanged)await writeJsonAtomic(storeFile,working);
  }catch(error){
    const rollbackFailures=await rollbackCreatedHistory(createdTargets);
    if(rollbackFailures.length)error.rollbackErrors=rollbackFailures;
    throw error;
  }
  return {
    ...baseResult,
    storeDisposition:storeChanged?"updated":"unchanged",
    storeWriteCount:storeChanged?1:0,
    historyCreatedCount:[...dispositions.values()].filter(value=>value==="created").length,
    historyReusedCount:[...dispositions.values()].filter(value=>value==="reused").length,
    results:prepared.map(item=>resultFor(item,dispositions)),
  };
}

export async function persistCodexMonitoringAnalysis({monitorId,module,analysis,dataDirectory,apply=false}={}){
  const id=safeMonitorId(monitorId),data=path.resolve(text(dataDirectory));
  if(!text(dataDirectory))throw codedError("data_directory_required","dataDirectory 不能为空");
  const storeFile=await assertPhysicalWrite(data,path.join(data,"product-monitors.json"));
  const initialStoreText=await readFile(storeFile,"utf8"),monitors=JSON.parse(initialStoreText),initialStoreHash=contentHash(monitors);
  if(!Array.isArray(monitors))throw codedError("invalid_monitor_store","product-monitors.json 必须是数组");
  const index=monitors.findIndex(item=>text(item.id)===id);
  if(index<0)throw codedError("monitor_not_found",`未找到商品档案：${id}`);
  const before=protectedState(monitors[index]),previous=monitors[index].codexModuleAnalyses?.[module]||null,next=applyCodexMonitoringAnalysisToMonitor(monitors[index],module,analysis);
  if(protectedState(next)!==before)throw codedError("protected_state_changed","写回前后受保护状态不一致");
  const descriptors=historyDescriptors(previous,next.codexModuleAnalyses[module],id,module);
  attachHistoryReferences(next,module,descriptors);
  const inspections=[];
  for(const descriptor of descriptors)inspections.push(await inspectHistoryTarget(data,descriptor));
  const state=next.codexModuleAnalysisStates[module],baseResult={
    mode:apply?"apply":"dry-run",monitorId:id,module,status:state.status,author:state.author,
    promptId:state.promptId,promptVersion:state.promptVersion,promptHash:state.promptHash,inputFingerprint:state.expectedInputFingerprint,
    history:descriptors.map((descriptor,position)=>({...descriptor.reference,disposition:inspections[position].disposition==="reused"?"reused":apply?"pending_create":"would_create"})),
  };
  if(!apply)return baseResult;
  const dispositions=[];
  for(let index=0;index<descriptors.length;index++)dispositions.push(await createHistoryTarget(data,descriptors[index],inspections[index]));
  monitors[index]=next;
  const currentStore=JSON.parse(await readFile(storeFile,"utf8"));
  if(contentHash(currentStore)!==initialStoreHash)throw codedError("monitor_store_changed","商品监控数据在分析回填期间已更新；历史文件已安全追加，请基于最新数据重新校验后重试");
  const storeChanged=initialStoreHash!==contentHash(monitors);
  if(storeChanged)await writeJsonAtomic(storeFile,monitors);
  return {...baseResult,history:baseResult.history.map((item,index)=>({...item,disposition:dispositions[index]})),storeDisposition:storeChanged?"updated":"unchanged"};
}
