#!/usr/bin/env node
import { createHash } from "node:crypto";
import { link, lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dataDir as configuredDataDir } from "../automation/config.mjs";
import { buildCodexProductAnalysisRequest } from "../automation/codex-product-analysis.mjs";
import { currentCodexProductAnalysisEvidenceDraft } from "../automation/codex-product-analysis-persistence.mjs";
import { refreshProductAnalysis } from "../automation/product-analysis-standard.mjs";

const text=value=>String(value??"").trim();
const codedError=(code,message)=>Object.assign(new Error(message),{code});
const safeMonitorId=value=>{
  const id=text(value);
  if(!/^pm_[a-z0-9][a-z0-9._-]{0,127}$/i.test(id)||id.includes(".."))throw codedError("invalid_monitor_id",`商品档案 ID 无效：${id||"(empty)"}`);
  return id;
};
const canonical=value=>{
  if(Array.isArray(value))return value.map(canonical);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().flatMap(key=>value[key]===undefined?[]:[[key,canonical(value[key])]]));
  return value;
};
const serialized=value=>`${JSON.stringify(canonical(value),null,2)}\n`;

async function writeRequestOnce(file,request){
  const body=serialized(request);await mkdir(path.dirname(file),{recursive:true});
  const temporary=`${file}.${process.pid}.tmp`;
  try{
    await writeFile(temporary,body,{encoding:"utf8",flag:"wx",mode:0o600});
    try{await link(temporary,file);return "created";}
    catch(error){
      if(error.code!=="EEXIST"&&error.code!=="ENOTEMPTY")throw error;
      const existing=await readFile(file,"utf8");
      if(existing!==body)throw codedError("request_conflict",`同一输入指纹已有不同请求内容，拒绝覆盖：${file}`);
      return "reused";
    }
  }finally{await rm(temporary,{force:true});}
}

async function verifyBoundOfficialFiles(monitor){
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport||{},sources=[
    ...(verified.sourceFiles||[]),verified.sourceFile,...(verified.files||[]).map(item=>item?.sourceFile),
  ].map(text).filter(Boolean);
  const uniqueSources=[...new Set(sources.map(file=>path.resolve(file)))],gaps=[],files=[];
  if(!uniqueSources.length)return {gaps:["已校验官网 XLSX 没有绑定源文件路径"],files};
  for(const file of uniqueSources){
    if(!/\.xlsx?$/i.test(file)){gaps.push(`绑定文件不是 XLSX：${path.basename(file)}`);continue;}
    let buffer;
    try{buffer=await readFile(file);}catch(error){gaps.push(`绑定 XLSX 不可读取：${path.basename(file)}（${error.code||error.message}）`);continue;}
    const hash=createHash("sha256").update(buffer).digest("hex"),member=(verified.files||[]).find(item=>path.resolve(text(item?.sourceFile||""))===file)||(verified.files||[]).find(item=>text(item?.fileName)===path.basename(file));
    const declared=text(member?.fileHash||(uniqueSources.length===1?verified.fileHash:""));
    if(/^[a-f\d]{64}$/i.test(declared)&&declared.toLowerCase()!==hash)gaps.push(`绑定 XLSX 哈希不一致：${path.basename(file)}`);
    files.push({file,fileName:path.basename(file),fileHash:hash,size:buffer.length});
  }
  return {gaps,files};
}

async function preflightRequest(monitor,request){
  const input=request.input||{},gaps=[...(input.dataGaps||[])],blockers=[];
  const archiveProduct=input.archive?.product||{};
  const hasArchiveIdentity=Boolean([
    archiveProduct.name,archiveProduct.description,archiveProduct.keywords,archiveProduct.category,
    archiveProduct.coreFunction,archiveProduct.productForm,input.productImageEvidence?.imageUrl,
    input.productImageEvidence?.recognition?.description,input.productImageEvidence?.recognition?.productType,
  ].some(value=>Array.isArray(value)?value.some(text):text(value)));
  if(!hasArchiveIdentity)blockers.push("商品档案、绑定原图和图片识别都无法识别当前商品");
  const fileVerification=await verifyBoundOfficialFiles(monitor);
  // 缺少官方 XLSX 是分析结果中的 data gap，不应使整个档案无法产生
  // “先补数据”结论。但若声称已校验的 XLSX 实体丢失或哈希不符，
  // 候选行便不再可验证，必须阻断以免将旧内存行当成官方事实。
  if(input.verifiedOfficialXlsx&&fileVerification.gaps.length)blockers.push(...fileVerification.gaps);
  else gaps.push(...fileVerification.gaps);
  const uniqueGaps=[...new Set(gaps.map(text).filter(Boolean))],uniqueBlockers=[...new Set(blockers.map(text).filter(Boolean))];
  return {
    status:uniqueBlockers.length?"blocked":uniqueGaps.length?"ready_with_gaps":"ready",
    blockers:uniqueBlockers,
    gaps:uniqueGaps,
    monitorId:monitor.id,
    name:text(monitor.product?.name)||"未命名商品",
    promptId:request.promptId,
    promptVersion:request.promptVersion,
    promptHash:request.promptHash,
    inputFingerprint:request.inputFingerprint,
    officialRowCount:input.verifiedOfficialXlsx?.rowCount??0,
    officialProductCount:input.officialProductFacts?.length??0,
    verifiedSourceFiles:fileVerification.files,
    imageEvidenceBound:Boolean(text(input.archive?.product?.imageUrl)),
  };
}

/**
 * 从 product-monitors.json 的当前状态构造 Codex 请求。这里只读档案、已绑定图片
 * 字段和已校验官网 XLSX 派生事实；不会调用浏览器、官网、采集任务或导出函数。
 */
export async function prepareCodexProductAnalysisRequests({
  dataDirectory=configuredDataDir,
  outputDirectory="",
  monitorIds=[],
  write=false,
}={}){
  const data=path.resolve(dataDirectory),storeFile=path.join(data,"product-monitors.json"),source=JSON.parse(await readFile(storeFile,"utf8"));
  if(!Array.isArray(source))throw codedError("invalid_monitor_store","product-monitors.json 必须是数组");
  const selectedIds=new Set((monitorIds||[]).map(safeMonitorId));
  const missing=[...selectedIds].filter(id=>!source.some(monitor=>text(monitor.id)===id));
  if(missing.length)throw codedError("monitor_not_found",`未找到指定商品档案：${missing.join("、")}`);
  let output="";
  if(write){
    if(!text(outputDirectory))throw codedError("output_directory_required","写入请求文件时必须提供 outputDirectory");
    output=path.resolve(outputDirectory);
    const existing=await lstat(output).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
    if(existing?.isSymbolicLink()||existing&&!existing.isDirectory())throw codedError("invalid_output_directory",`输出目录必须是普通目录：${output}`);
  }
  const results=[];
  for(const original of source){
    const id=safeMonitorId(original.id);
    if(selectedIds.size&&!selectedIds.has(id))continue;
    const monitor=structuredClone(original);
    // 只在内存克隆上刷新确定性证据草稿，绝不写回生产 store。
    delete monitor.codexAnalysis;
    refreshProductAnalysis(monitor);
    const evidenceDraft=currentCodexProductAnalysisEvidenceDraft(monitor);
    const request=buildCodexProductAnalysisRequest(monitor,evidenceDraft),preflight=await preflightRequest(monitor,request);
    let requestFile="",disposition="not_written";
    if(write&&preflight.status!=="blocked"){
      requestFile=path.join(output,id,request.inputFingerprint,"request.json");
      disposition=await writeRequestOnce(requestFile,request);
    }
    results.push({...preflight,requestFile,disposition,...(!write?{request}: {})});
  }
  return {
    schemaVersion:"codex-product-analysis-prepare-batch.v1",
    mode:write?"write_requests":"dry-run",
    sourcePolicy:"archive_plus_bound_image_plus_verified_official_xlsx_only",
    collectionOrExportTriggered:false,
    monitorCount:results.length,
    readyCount:results.filter(item=>item.status!=="blocked").length,
    readyWithGapsCount:results.filter(item=>item.status==="ready_with_gaps").length,
    blockedCount:results.filter(item=>item.status==="blocked").length,
    outputDirectory:output||null,
    results,
  };
}

async function main(){
  const args=process.argv.slice(2),value=flag=>{const index=args.indexOf(flag);return index>=0?args[index+1]:"";};
  const monitorIds=args.flatMap((arg,index)=>arg==="--monitor-id"?[args[index+1]]:[]).filter(Boolean);
  const dataDirectory=value("--data-directory")||configuredDataDir,outputDirectory=value("--output-directory"),dryRun=args.includes("--dry-run"),write=Boolean(outputDirectory)&&!dryRun;
  const valueFlags=new Set(["--monitor-id","--data-directory","--output-directory"]);
  const unknown=args.filter((arg,index)=>!valueFlags.has(arg)&&arg!=="--dry-run"&&(index===0||!valueFlags.has(args[index-1])));
  if(valueFlags.has(args.at(-1)))throw codedError("missing_argument",`${args.at(-1)} 后缺少参数`);
  if(unknown.length)throw codedError("unknown_argument",`未知参数：${unknown.join(" ")}`);
  const result=await prepareCodexProductAnalysisRequests({dataDirectory,outputDirectory,monitorIds,write});
  process.stdout.write(`${JSON.stringify(result,null,2)}\n`);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  main().catch(error=>{console.error(`${error.code?`[${error.code}] `:""}${error.message}`);process.exitCode=1;});
}
