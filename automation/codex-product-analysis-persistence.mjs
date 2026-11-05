import { createHash, randomUUID } from "node:crypto";
import { access, copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, unlink } from "node:fs/promises";
import path from "node:path";
import { buildDetailedProductAnalysisResult } from "./product-analysis-detailed-result.mjs";
import { buildCodexProductAnalysisRequest, PRODUCT_ANALYSIS_AI_AUTHOR } from "./codex-product-analysis.mjs";
import { refreshProductAnalysis } from "./product-analysis-standard.mjs";
import { persistOfficialAnalysisReports } from "./product-monitor-store.mjs";
import { writeJsonAtomic } from "./store.mjs";

const text=value=>String(value??"").trim();
const HISTORY_REF_SCHEMA="codex-product-analysis-history-ref.v1";
const codedError=(code,message)=>Object.assign(new Error(message),{code});
const safeMonitorId=value=>{
  const id=text(value);
  if(!/^pm_[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)||id.includes(".."))throw codedError("invalid_monitor_id",`商品档案 ID 无效：${id||"(empty)"}`);
  return id;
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

function deduplicatedAnalysisCandidates(products=[]){
  const rows=[],positions=new Map();
  for(const [index,product] of products.entries()){
    // 与 product-analysis-standard 的去重口径一致：无 ID 的同标题商品不合并。
    const key=text(product?.id||product?.productId||product?.productUrl)||`__missing_id_${index}`;
    if(positions.has(key)){const rowIndex=positions.get(key);rows[rowIndex]={...rows[rowIndex],...product};}
    else{positions.set(key,rows.length);rows.push(product);}
  }
  return rows;
}

/**
 * 恢复 refreshProductAnalysis 本轮真正交给 Codex 的完整规则证据草稿。
 * templateAnalysis.evidenceDraft 是供前台展示的包装摘要，不能再次用于计算
 * inputFingerprint，否则会丢失 productFamily/targetMarket 等字段而造成指纹漂移。
 */
export function currentCodexProductAnalysisEvidenceDraft(monitor={}){
  const summary=monitor.analysisSummary||{};
  if(!summary.marketAnalysis)return {};
  return buildDetailedProductAnalysisResult({
    monitor,
    profile:monitor.analysisProfile||{},
    marketAnalysis:summary.marketAnalysis,
    classifications:summary.classifications||[],
    candidates:deduplicatedAnalysisCandidates(monitor.candidateProducts||[]),
    dataGaps:summary.dataGaps||[],
  })||{};
}

/**
 * 只更新当前商品总览分析及其派生展示数据。采集事实、快照、任务和档案状态
 * 均属于受保护状态，Codex 分析写回不得修改。
 */
export function applyCodexAnalysisToMonitor(monitor={},analysis={}){
  const next=structuredClone(monitor),before=protectedState(next);
  delete next.codexAnalysis;
  refreshProductAnalysis(next);
  const evidenceDraft=currentCodexProductAnalysisEvidenceDraft(next);
  const expectedInputFingerprint=text(buildCodexProductAnalysisRequest(next,evidenceDraft).inputFingerprint);
  if(!expectedInputFingerprint)throw codedError("analysis_input_unavailable","当前档案尚未形成可供网页 GPT 使用的建档、原图与官方XLSX证据输入");
  if(text(analysis?.inputFingerprint)!==expectedInputFingerprint)throw codedError("invalid_codex_analysis",`商品档案 ${text(next.id)} 的 inputFingerprint 已失效（期望 ${expectedInputFingerprint}，收到 ${text(analysis?.inputFingerprint)||"未提供"}）；商品、原图、官方XLSX、监控对象、提示词或规则证据已变化`);
  next.codexAnalysis=structuredClone(analysis);
  refreshProductAnalysis(next);
  if(next.analysisSummary?.templateAnalysis?.status!=="completed"||next.analysisSummary?.templateAnalysis?.author!==PRODUCT_ANALYSIS_AI_AUTHOR){
    throw codedError("ai_analysis_not_adopted",`网页 GPT 分析未被采用：${(next.analysisSummary?.templateAnalysis?.validationErrors||[]).join("；")||"输入验证失败"}`);
  }
  if(protectedState(next)!==before)throw codedError("protected_state_changed","写回 Codex 分析不得改写快照、任务、采集状态或档案状态");
  return next;
}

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
  const relative=path.relative(base,resolved);let cursor=base;
  for(const part of relative.split(path.sep).filter(Boolean)){
    cursor=path.join(cursor,part);
    try{if((await lstat(cursor)).isSymbolicLink())throw codedError("unsafe_write_path",`历史路径不得包含符号链接：${cursor}`);}
    catch(error){if(error.code==="ENOENT")break;throw error;}
  }
}

function analysisIdentity(analysis,monitorId){
  const schemaVersion=text(analysis?.schemaVersion),inputFingerprint=text(analysis?.inputFingerprint).toLowerCase();
  if(!["codex","gemini-api","chatgpt-web"].includes(text(analysis?.author).toLowerCase())||text(analysis?.monitorId)!==monitorId||!schemaVersion||!/^[a-f\d]{64}$/i.test(inputFingerprint)){
    throw codedError("unarchivable_current_analysis","现有商品总览分析缺少可验证的 AI 历史身份，拒绝覆盖");
  }
  const promptId=text(analysis?.promptId),promptVersion=text(analysis?.promptVersion),promptHash=text(analysis?.promptHash).toLowerCase();
  return {schemaVersion,inputFingerprint,promptId,promptVersion,promptHash};
}

function historyDescriptor(analysis,monitorId){
  const normalized=canonicalValue(analysis),identity=analysisIdentity(normalized,monitorId);
  const identityHash=contentHash(identity),relativePath=path.posix.join("product-analysis-history",monitorId,"overview",identity.inputFingerprint,`${identityHash}.json`);
  return {
    analysis:normalized,
    payload:canonicalJson(normalized),
    reference:{
      schemaVersion:HISTORY_REF_SCHEMA,
      analysisSchemaVersion:identity.schemaVersion,
      inputFingerprint:identity.inputFingerprint,
      identityHash,
      contentHash:contentHash(normalized),
      relativePath,
      promptId:identity.promptId,
      promptVersion:identity.promptVersion,
      promptHash:identity.promptHash,
      author:text(normalized.author).toLowerCase(),
      status:text(normalized.status)||"completed",
      generatedAt:text(normalized.generatedAt),
    },
  };
}

function historyDescriptors(previous,incoming,monitorId){
  const current=historyDescriptor(incoming,monitorId);
  if(!previous)return [current];
  const prior=historyDescriptor(previous,monitorId);
  if(prior.reference.identityHash!==current.reference.identityHash)return [prior,current];
  if(prior.reference.contentHash!==current.reference.contentHash)throw codedError("analysis_history_conflict",`同一提示词与输入指纹 ${current.reference.inputFingerprint} 已有不同分析内容，拒绝覆盖`);
  return [current];
}

function attachHistoryReferences(monitor,descriptors){
  if(monitor.codexAnalysisHistoryRefs!==undefined&&!Array.isArray(monitor.codexAnalysisHistoryRefs))throw codedError("invalid_analysis_history_refs","codexAnalysisHistoryRefs 必须是数组");
  const rows=[...(monitor.codexAnalysisHistoryRefs||[])];
  for(const {reference} of descriptors){
    const prior=rows.find(item=>text(item.identityHash)===reference.identityHash||text(item.relativePath)===reference.relativePath);
    if(prior){
      if(text(prior.contentHash)!==reference.contentHash||text(prior.relativePath)!==reference.relativePath)throw codedError("analysis_history_reference_conflict",`商品总览分析历史引用不一致：${reference.identityHash}`);
      continue;
    }
    rows.push(reference);
  }
  rows.sort((left,right)=>text(left.generatedAt).localeCompare(text(right.generatedAt))||text(left.identityHash).localeCompare(text(right.identityHash)));
  monitor.codexAnalysisHistoryRefs=rows;
}

async function inspectHistoryTarget(root,descriptor){
  const target=path.resolve(root,...descriptor.reference.relativePath.split("/"));
  await assertNoNestedSymlinks(root,target);await assertPhysicalWrite(root,target);
  if(!await fileExists(target))return {target,disposition:"missing"};
  let existing;
  try{existing=JSON.parse(await readFile(target,"utf8"));}
  catch(error){throw codedError("analysis_history_conflict",`分析历史文件不可解析，拒绝覆盖：${target}（${error.message}）`);}
  if(contentHash(existing)!==descriptor.reference.contentHash)throw codedError("analysis_history_conflict",`同一分析身份已有不同历史文件，拒绝覆盖：${target}`);
  return {target,disposition:"reused"};
}

async function createHistoryTarget(root,descriptor,inspection){
  if(inspection.disposition==="reused")return "reused";
  const directory=path.dirname(inspection.target);
  await assertNoNestedSymlinks(root,directory);await assertPhysicalWrite(root,directory);await mkdir(directory,{recursive:true});
  await assertNoNestedSymlinks(root,directory);await assertPhysicalWrite(root,directory);
  const temporary=path.join(directory,`.${path.basename(inspection.target)}.${process.pid}.${randomUUID()}.tmp`);let handle;
  try{
    handle=await open(temporary,"wx",0o600);await handle.writeFile(descriptor.payload,"utf8");await handle.sync();await handle.close();handle=null;
    try{await link(temporary,inspection.target);}
    catch(error){
      if(error.code!=="EEXIST")throw error;
      const raced=await inspectHistoryTarget(root,descriptor);
      if(raced.disposition!=="reused")throw codedError("analysis_history_conflict",`分析历史并发写入冲突：${inspection.target}`);
      return "reused";
    }
    return "created";
  }finally{
    if(handle)await handle.close().catch(()=>{});
    await unlink(temporary).catch(error=>{if(error.code!=="ENOENT")throw error;});
  }
}

async function rollbackCreatedHistory(targets){
  const failures=[];
  for(const target of [...targets].reverse()){
    try{await unlink(target);}catch(error){if(error.code!=="ENOENT")failures.push(`${target}: ${error.message}`);}
  }
  return failures;
}

async function listFiles(root){
  const files=[];
  async function visit(directory){
    for(const entry of await readdir(directory,{withFileTypes:true}).catch(()=>[])){
      const file=path.join(directory,entry.name);
      if(entry.isDirectory())await visit(file);else files.push(file);
    }
  }
  await visit(root);return files.sort();
}

async function commitStage(stage,dataDirectory){
  const backup=await mkdtemp(path.join(dataDirectory,".codex-analysis-backup-")),committed=[];
  try{
    for(const source of await listFiles(stage)){
      const relative=path.relative(stage,source),target=await assertPhysicalWrite(dataDirectory,path.join(dataDirectory,relative));
      const backupFile=path.join(backup,relative),existed=await fileExists(target);
      if(existed){await mkdir(path.dirname(backupFile),{recursive:true});await copyFile(target,backupFile);}
      await mkdir(path.dirname(target),{recursive:true});
      const temporary=`${target}.${process.pid}.codex-analysis.tmp`;
      await copyFile(source,temporary);await rename(temporary,target);committed.push({target,backupFile,existed});
    }
  }catch(error){
    for(const item of committed.reverse()){
      if(item.existed)await rename(item.backupFile,item.target).catch(()=>{});else await rm(item.target,{force:true}).catch(()=>{});
    }
    throw error;
  }finally{await rm(backup,{recursive:true,force:true});}
}

function relocate(value,stage,dataDirectory){
  if(typeof value==="string"&&inside(stage,value))return path.join(dataDirectory,path.relative(stage,value));
  if(Array.isArray(value))return value.map(item=>relocate(item,stage,dataDirectory));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,relocate(item,stage,dataDirectory)]));
  return value;
}

function normalizeBatchDrafts(drafts){
  if(!Array.isArray(drafts)||!drafts.length)throw codedError("analysis_drafts_required","至少需要一个商品总览 Codex 分析草稿");
  const seen=new Set();
  return drafts.map((draft,index)=>{
    if(!draft||typeof draft!=="object")throw codedError("invalid_analysis_draft",`第 ${index+1} 个分析草稿必须是对象`);
    const analysis=draft.analysis&&typeof draft.analysis==="object"?draft.analysis:draft;
    if(!analysis||typeof analysis!=="object"||Array.isArray(analysis))throw codedError("invalid_analysis_draft",`第 ${index+1} 个分析草稿缺少 analysis 对象`);
    const monitorId=safeMonitorId(draft.monitorId||analysis.monitorId);
    if(seen.has(monitorId))throw codedError("duplicate_analysis_draft",`同一批次重复提供商品档案 ${monitorId}`);
    seen.add(monitorId);
    return {monitorId,analysis,sourceFile:text(draft.sourceFile)};
  }).sort((left,right)=>left.monitorId.localeCompare(right.monitorId));
}

/** 发现 draftsRoot/<monitorId>/analysis.json；request.json 不会被误当成结果。 */
export async function discoverCodexProductAnalysisDrafts(draftsDirectory){
  if(!text(draftsDirectory))throw codedError("drafts_directory_required","draftsDirectory 不能为空");
  const root=path.resolve(draftsDirectory),rootStat=await lstat(root).catch(error=>{if(error.code==="ENOENT")throw codedError("drafts_directory_not_found",`草稿目录不存在：${root}`);throw error;});
  if(rootStat.isSymbolicLink()||!rootStat.isDirectory())throw codedError("invalid_drafts_directory",`草稿根目录必须是普通目录：${root}`);
  const drafts=[];
  for(const monitorEntry of (await readdir(root,{withFileTypes:true})).sort((left,right)=>left.name.localeCompare(right.name))){
    if(monitorEntry.name.startsWith("."))continue;
    if(monitorEntry.isSymbolicLink())throw codedError("unsafe_draft_path",`草稿目录不得是符号链接：${path.join(root,monitorEntry.name)}`);
    if(!monitorEntry.isDirectory())continue;
    const monitorId=safeMonitorId(monitorEntry.name),sourceFile=path.join(root,monitorEntry.name,"analysis.json");
    let entry;
    try{entry=await lstat(sourceFile);}catch(error){if(error.code==="ENOENT")continue;throw error;}
    if(entry.isSymbolicLink()||!entry.isFile())throw codedError("unsafe_draft_path",`分析草稿必须是普通 JSON 文件：${sourceFile}`);
    let analysis;
    try{analysis=JSON.parse(await readFile(sourceFile,"utf8"));}
    catch(error){throw codedError("invalid_analysis_draft_json",`分析草稿无法解析：${sourceFile}（${error.message}）`);}
    if(text(analysis?.monitorId)!==monitorId)throw codedError("analysis_draft_identity_mismatch",`草稿目录与内容 monitorId 不一致：${sourceFile}`);
    drafts.push({monitorId,analysis,sourceFile});
  }
  return normalizeBatchDrafts(drafts);
}

/**
 * 批量商品总览分析写回：全部草稿先内存校验、全部历史先只读预检，随后
 * 报告与 product-monitors.json 在同一 stage 提交；任何失败都不留下部分 store
 * 或本批新增历史。该函数不会调用浏览器、官网或导出逻辑。
 */
export async function persistCodexProductAnalysisBatch({drafts,dataDirectory,apply=false}={}){
  if(!text(dataDirectory))throw codedError("data_directory_required","dataDirectory 不能为空");
  const normalizedDrafts=normalizeBatchDrafts(drafts),data=path.resolve(dataDirectory);
  const storeFile=await assertPhysicalWrite(data,path.join(data,"product-monitors.json")),initialStoreText=await readFile(storeFile,"utf8");
  let monitors;
  try{monitors=JSON.parse(initialStoreText);}catch(error){throw codedError("invalid_monitor_store",`product-monitors.json 无法解析：${error.message}`);}
  if(!Array.isArray(monitors))throw codedError("invalid_monitor_store","product-monitors.json 必须是数组");
  const initialStoreHash=contentHash(monitors),working=structuredClone(monitors),indexes=new Map();
  for(const [index,monitor] of working.entries()){
    const id=safeMonitorId(monitor?.id);
    if(indexes.has(id))throw codedError("duplicate_monitor_id",`product-monitors.json 存在重复档案 ID：${id}`);
    indexes.set(id,index);
  }
  const prepared=[],uniqueDescriptors=new Map();
  for(const draft of normalizedDrafts){
    const index=indexes.get(draft.monitorId);
    if(index===undefined)throw codedError("monitor_not_found",`未找到商品档案：${draft.monitorId}`);
    const current=working[index],before=protectedState(current),previous=current.codexAnalysis||null;
    let next=applyCodexAnalysisToMonitor(current,draft.analysis);
    if(protectedState(next)!==before)throw codedError("protected_state_changed",`写回 ${draft.monitorId} 前后受保护状态不一致`);
    const descriptors=historyDescriptors(previous,next.codexAnalysis,draft.monitorId),analysisChanged=!previous||contentHash(previous)!==contentHash(next.codexAnalysis);
    if(!analysisChanged){
      // refreshProductAnalysis 会更新派生 generatedAt；同一结果重放时沿用原派生内容，
      // 只允许补齐缺失的历史引用，保证重复批次真正幂等。
      next=structuredClone(current);
    }
    attachHistoryReferences(next,descriptors);working[index]=next;
    for(const descriptor of descriptors){
      const key=descriptor.reference.relativePath,prior=uniqueDescriptors.get(key);
      if(prior&&prior.reference.contentHash!==descriptor.reference.contentHash)throw codedError("analysis_history_conflict",`批次内历史路径内容冲突：${key}`);
      if(!prior)uniqueDescriptors.set(key,descriptor);
    }
    prepared.push({monitorId:draft.monitorId,sourceFile:draft.sourceFile,analysisChanged,descriptors,index,protectedBefore:before,reportWritten:false});
  }
  const inspections=new Map();
  for(const [key,descriptor] of uniqueDescriptors)inspections.set(key,await inspectHistoryTarget(data,descriptor));
  const storeChanged=initialStoreHash!==contentHash(working);
  const resultFor=(item,dispositions)=>({
    monitorId:item.monitorId,sourceFile:item.sourceFile,status:"completed",author:text(item.author)||PRODUCT_ANALYSIS_AI_AUTHOR,analysisChanged:item.analysisChanged,
    inputFingerprint:text(working[item.index].codexAnalysis?.inputFingerprint),promptId:text(working[item.index].codexAnalysis?.promptId),promptVersion:text(working[item.index].codexAnalysis?.promptVersion),promptHash:text(working[item.index].codexAnalysis?.promptHash),
    history:item.descriptors.map(descriptor=>({...descriptor.reference,disposition:dispositions?.get(descriptor.reference.relativePath)||(inspections.get(descriptor.reference.relativePath).disposition==="reused"?"reused":apply?"pending_create":"would_create")})),
    reportDisposition:item.analysisChanged?(apply?"pending_write":"would_write"):"unchanged",
  });
  const baseResult={
    schemaVersion:"codex-product-analysis-batch-persistence.v1",mode:apply?"apply":"dry-run",draftCount:prepared.length,
    monitorCount:prepared.length,storeDisposition:storeChanged?(apply?"pending_update":"would_update"):"unchanged",storeWriteCount:0,reportWriteCount:0,
    results:prepared.map(item=>resultFor(item)),
  };
  if(!apply)return baseResult;

  const stage=await mkdtemp(path.join(data,".codex-product-analysis-stage-")),dispositions=new Map(),createdTargets=[];
  try{
    let reportWriteCount=0;
    for(const item of prepared){
      if(!item.analysisChanged)continue;
      const written=await persistOfficialAnalysisReports(working[item.index],{force:true,dataDirectory:stage});
      if(written){reportWriteCount+=1;item.reportWritten=true;working[item.index]=relocate(working[item.index],stage,data);}
      if(protectedState(working[item.index])!==item.protectedBefore)throw codedError("protected_state_changed",`报告生成改写了 ${item.monitorId} 的受保护采集状态`);
    }
    const finalStoreChanged=initialStoreHash!==contentHash(working);
    if(finalStoreChanged)await writeJsonAtomic(path.join(stage,"product-monitors.json"),working);
    let currentStore;
    try{currentStore=JSON.parse(await readFile(storeFile,"utf8"));}
    catch(error){throw codedError("monitor_store_changed",`商品监控数据在批量分析回填期间已变化或损坏：${error.message}`);}
    if(contentHash(currentStore)!==initialStoreHash)throw codedError("monitor_store_changed","商品监控数据在批量分析回填期间已更新；本批次未写入，请基于最新数据重新生成分析");
    for(const [key,descriptor] of uniqueDescriptors){
      const inspection=inspections.get(key),disposition=await createHistoryTarget(data,descriptor,inspection);
      dispositions.set(key,disposition);if(disposition==="created")createdTargets.push(inspection.target);
    }
    currentStore=JSON.parse(await readFile(storeFile,"utf8"));
    if(contentHash(currentStore)!==initialStoreHash)throw codedError("monitor_store_changed","商品监控数据在历史准备后发生更新；本批次未写入，请重新预检");
    if(finalStoreChanged)await commitStage(stage,data);
    return {
      ...baseResult,storeDisposition:finalStoreChanged?"updated":"unchanged",storeWriteCount:finalStoreChanged?1:0,reportWriteCount,
      historyCreatedCount:[...dispositions.values()].filter(value=>value==="created").length,
      historyReusedCount:[...dispositions.values()].filter(value=>value==="reused").length,
      results:prepared.map(item=>({...resultFor(item,dispositions),reportDisposition:item.analysisChanged?(item.reportWritten?"written":"not_applicable"):"unchanged"})),
    };
  }catch(error){
    const rollbackFailures=await rollbackCreatedHistory(createdTargets);if(rollbackFailures.length)error.rollbackErrors=rollbackFailures;throw error;
  }finally{await rm(stage,{recursive:true,force:true});}
}

export async function persistCodexProductAnalysis({monitorId,analysis,dataDirectory,apply=false}={}){
  const id=safeMonitorId(monitorId);
  const batch=await persistCodexProductAnalysisBatch({drafts:[{monitorId:id,analysis}],dataDirectory,apply});
  const item=batch.results[0];
  return {...item,mode:batch.mode,storeDisposition:batch.storeDisposition,storeWriteCount:batch.storeWriteCount,reportWritten:item.reportDisposition==="written"};
}
