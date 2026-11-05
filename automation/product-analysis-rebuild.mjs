import { access, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import XLSX from "xlsx";
import { dataDir as configuredDataDir } from "./config.mjs";
import { writeJsonAtomic } from "./store.mjs";
import { parseZhengheProductExportRows } from "./zhenghe-script-runner.mjs";
import { refreshProductAnalysis } from "./product-analysis-standard.mjs";
import { analysisContentSignature, persistOfficialAnalysisReports } from "./product-monitor-store.mjs";

const SCHEMA="verified-official-product-export.v1",PROVIDER="zhenghe";
const SINGLE_TYPE="zhenghe_product_search_workbook",PACKAGE_TYPE="zhenghe_official_export_package";
const SINGLE_MODE="zhenghe_workbook_export",PACKAGE_MODE="zhenghe_workbook_export_package";
const text=value=>String(value??"").trim();
const unique=values=>[...new Set((values||[]).filter(Boolean))];
const productId=value=>text(value?.id||value?.productId)||text(value?.productUrl).match(/(?:\/view\/product\/|[?&](?:id|productId)=)(\d{6,})/i)?.[1]||"";
const sha256=buffer=>createHash("sha256").update(buffer).digest("hex");
const norm=value=>text(value).toLowerCase().replace(/[\s_\-/]+/g,"");
const ID_HEADERS=new Set(["商品id","产品id","productid","商品链接","产品链接","详情链接","producturl","url"].map(norm));
const NAME_HEADERS=new Set(["商品名称","商品标题","产品名称","产品标题","商品信息"].map(norm));
const codedError=(code,message)=>Object.assign(new Error(message),{code});
async function fileExists(file){try{await access(file);return true;}catch{return false;}}
function inside(root,target){const relative=path.relative(path.resolve(root),path.resolve(target));return relative===""||(!relative.startsWith(`..${path.sep}`)&&relative!==".."&&!path.isAbsolute(relative));}
function safeWrite(root,target,label="写入路径"){if(!inside(root,target))throw codedError("unsafe_write_path",`${label}必须位于 dataDirectory 内：${target}`);return path.resolve(target);}
async function assertPhysicalWrite(root,target,label="写入路径"){
  const resolved=safeWrite(root,target,label),rootReal=await realpath(root);let ancestor=path.dirname(resolved);
  while(!await fileExists(ancestor)){const parent=path.dirname(ancestor);if(parent===ancestor)break;ancestor=parent;}
  const ancestorReal=await realpath(ancestor);if(!inside(rootReal,ancestorReal))throw codedError("unsafe_write_path",`${label}的父目录通过符号链接逃逸 dataDirectory：${target}`);
  return resolved;
}
function monitorId(value){const id=text(value);if(!/^pm_[a-z0-9][a-z0-9_-]{0,119}$/i.test(id))throw codedError("invalid_monitor_id",`monitor.id 无效：${id||"(empty)"}`);return id;}
function oneCoverage(expectedIds,actualIds){const expected=unique(expectedIds.map(text).filter(Boolean)),actual=new Set(actualIds.map(text).filter(Boolean)),matched=expected.filter(id=>actual.has(id)).length;return {expected:expected.length,matched,rate:expected.length?matched/expected.length:1};}
function monitorCoverage(monitor,ids=[]){return {candidate:oneCoverage((monitor.candidateProducts||[]).map(productId),ids),selected:oneCoverage((monitor.monitoredProductIds||[]).map(text),ids)};}

async function listWorkbooks(root){
  const files=[];async function visit(dir){for(const entry of await readdir(dir,{withFileTypes:true}).catch(()=>[])){const file=path.join(dir,entry.name);if(entry.isDirectory())await visit(file);else if(/\.xlsx?$/i.test(entry.name)&&!entry.name.startsWith("~$"))files.push(file);}}
  await visit(root);return files.sort();
}

export async function inspectOfficialProductWorkbook(filePath){
  const file=path.resolve(filePath),buffer=await readFile(file);if(!buffer.length)throw codedError("empty_workbook","官方商品表文件为空");
  let workbook;try{workbook=XLSX.read(buffer,{type:"buffer",cellDates:false});}catch(error){throw codedError("invalid_workbook",`无法解析官方商品表：${error.message}`);}
  const rows=workbook.SheetNames.flatMap(name=>XLSX.utils.sheet_to_json(workbook.Sheets[name],{defval:"",raw:false}));
  if(!rows.length)throw codedError("empty_product_table","官方商品表没有数据行");
  const headers=unique(rows.flatMap(row=>Object.keys(row||{})).map(norm));
  if(!headers.some(header=>ID_HEADERS.has(header))||!headers.some(header=>NAME_HEADERS.has(header)))throw codedError("invalid_product_schema","文件不是可识别的郑和商品表");
  const products=parseZhengheProductExportRows(rows),productIds=unique(products.map(productId));
  if(!products.length||!productIds.length||products.some(product=>!productId(product)))throw codedError("invalid_product_rows","郑和商品表必须包含非空且可识别的商品行与商品 ID");
  const info=await stat(file);
  return {file,fileName:path.basename(file),fileHash:sha256(buffer),rowCount:rows.length,productCount:products.length,productIds,products,collectedAt:info.mtime.toISOString(),provider:PROVIDER,sourceType:SINGLE_TYPE,collectionMode:SINGLE_MODE,schemaValid:true};
}

function strongProvenance(monitor){
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport||{},recovered=monitor.sourceMeta?.recoveredOfficialProductExport||{};
  return {
    hashes:new Set(unique([verified.fileHash,recovered.fileHash,monitor.imageSearch?.fileHash,monitor.sourceMeta?.imageSearch?.fileHash].map(text).filter(value=>/^[a-f0-9]{64}$/i.test(value)))),
    files:new Set(unique([
      verified.sourceFile,verified.file,recovered.sourceFile,recovered.file,
      monitor.imageSearch?.exportFile,monitor.sourceMeta?.imageSearch?.exportFile,
    ].map(value=>text(value)&&path.resolve(text(value))))),
  };
}
function taskProvenanceScore(monitor,item){
  const file=path.resolve(item.workbook.file),segments=file.split(path.sep),hints=unique([monitor.id,monitor.research?.batchId,monitor.lastCollection?.batchId].map(text));
  const configuredNames=unique((monitor.sourceMeta?.exportFiles||[]).map(value=>path.basename(text(value))));
  return hints.some(hint=>hint&&segments.includes(hint))||configuredNames.includes(item.workbook.fileName)?1:0;
}
export function chooseUniqueOfficialWorkbookMatch(monitor,workbooks=[],{candidateThreshold=.9,minimumLead=.05}={}){
  const eligible=workbooks.map(workbook=>({workbook,coverage:monitorCoverage(monitor,workbook.productIds)})).filter(item=>item.coverage.candidate.expected>0&&item.coverage.candidate.rate>=candidateThreshold);
  const byHash=new Map();for(const item of eligible){const old=byHash.get(item.workbook.fileHash);if(!old||item.workbook.file.localeCompare(old.workbook.file)>0)byHash.set(item.workbook.fileHash,item);}
  const candidates=[...byHash.values()].sort((a,b)=>a.workbook.file.localeCompare(b.workbook.file));
  if(!candidates.length)return {status:"not_found",match:null,candidates:[]};
  if(candidates.length===1)return {status:"matched",match:candidates[0],candidates};
  const provenance=strongProvenance(monitor),exact=candidates.filter(item=>provenance.hashes.has(item.workbook.fileHash)||provenance.files.has(path.resolve(item.workbook.file)));
  if(exact.length===1)return {status:"matched",match:exact[0],candidates,provenanceMatched:true};
  const taskBound=candidates.filter(item=>taskProvenanceScore(monitor,item));
  if(taskBound.length===1)return {status:"matched",match:taskBound[0],candidates,provenanceMatched:true};
  const ranked=[...candidates].sort((a,b)=>b.coverage.candidate.rate-a.coverage.candidate.rate||b.coverage.candidate.matched-a.coverage.candidate.matched||a.workbook.file.localeCompare(b.workbook.file));
  if(ranked[0].coverage.candidate.rate-ranked[1].coverage.candidate.rate+Number.EPSILON>=minimumLead)return {status:"matched",match:ranked[0],candidates:ranked,uniqueBest:true};
  return {status:"ambiguous",match:null,candidates:ranked.slice(0,10)};
}

const packageHash=files=>sha256(Buffer.from(JSON.stringify(files.map(item=>[item.fileName,item.fileHash]).sort((a,b)=>a[0].localeCompare(b[0])))));
const packageCoverage=(monitor,files)=>monitorCoverage(monitor,unique(files.flatMap(item=>item.productIds)));
function packageProducts(files){const byId=new Map();for(const file of files)for(const product of file.products){const id=productId(product);if(id&&!byId.has(id))byId.set(id,product);}return [...byId.values()];}
function packageCollectedAt(monitor,files){return text(monitor.sourceMeta?.verifiedOfficialProductExport?.collectedAt||monitor.sourceMeta?.officialExportPackage?.collectedAt||monitor.sourceMeta?.updatedAt)||files.map(item=>item.collectedAt).sort().at(-1)||"";}
function declaredPackageHashFailure(monitor,pack){
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport||{},legacy=monitor.sourceMeta?.officialExportPackage||{};
  const declaredPackageHashes=unique([verified.fileHash,legacy.packageHash].map(text).filter(value=>/^[a-f0-9]{64}$/i.test(value)));
  if(declaredPackageHashes.some(hash=>hash!==pack.packageHash))return "已绑定官方包的 manifest 哈希与文件成员不一致";
  const declaredMembers=[...(verified.files||[]),...(legacy.files||[])];
  for(const actual of pack.files){
    const declared=declaredMembers.find(item=>text(item?.sourceFile)&&path.resolve(text(item.sourceFile))===actual.file)||declaredMembers.find(item=>text(item?.fileName)===actual.fileName);
    const hash=text(declared?.fileHash);if(/^[a-f0-9]{64}$/i.test(hash)&&hash!==actual.fileHash)return `已绑定官方包成员哈希不一致：${actual.fileName}`;
  }
  return "";
}

async function inspectPackage(monitor,sourceFiles){
  if(!sourceFiles.length)return {status:"package_files_missing"};
  const files=[];for(const sourceFile of sourceFiles){try{files.push(await inspectOfficialProductWorkbook(sourceFile));}catch(error){return {status:error.code||"invalid_package_member",reason:error.message,sourceFile};}}
  const coverage=packageCoverage(monitor,files);
  return {status:"verified",files,coverage,products:packageProducts(files),packageHash:packageHash(files),sourceFiles:files.map(item=>item.file),collectedAt:packageCollectedAt(monitor,files)};
}
async function resolveLegacyPackage(monitor,legacyRoot,dataDirectory){
  const requiredNames=unique((monitor.sourceMeta?.exportFiles||[]).map(value=>path.basename(text(value))).filter(name=>/\.xlsx?$/i.test(name)));
  if(!requiredNames.length)return {status:"not_configured"};if(!legacyRoot)return {status:"legacy_root_required",requiredNames};
  const byName=new Map();for(const file of await listWorkbooks(legacyRoot)){const rows=byName.get(path.basename(file))||[];rows.push(file);byName.set(path.basename(file),rows);}
  const files=[],supplementalFiles=[];
  for(const fileName of requiredNames){
    const paths=byName.get(fileName)||[];if(!paths.length)return {status:"missing_legacy_file",fileName};
    const inspected=[];let nonProductOnly=true;
    for(const file of paths){
      try{inspected.push(await inspectOfficialProductWorkbook(file));nonProductOnly=false;}
      catch(error){
        // 店铺榜、达人榜、品类大盘和市场分布也是同一历史官方包的一部分，
        // 但不是商品逐行主表。它们不应让商品分析失败，也不能混入商品样本。
        if(error.code==="invalid_product_schema"){supplementalFiles.push(file);continue;}
        return {status:error.code||"invalid_legacy_file",reason:error.message,fileName,sourceFile:file};
      }
    }
    if(nonProductOnly)continue;
    if(unique(inspected.map(item=>item.fileHash)).length!==1)return {status:"ambiguous_legacy_file",fileName,paths};
    files.push(inspected.sort((a,b)=>a.file.localeCompare(b.file)).at(-1));
  }
  if(!files.length)return {status:"no_product_workbook",reason:"历史官方包中没有可识别的商品逐行主表",supplementalFiles};
  const coverage=packageCoverage(monitor,files);
  const hash=packageHash(files),archiveDir=safeWrite(dataDirectory,path.join(dataDirectory,"product-monitor-official-exports",monitorId(monitor.id),"legacy-package",hash.slice(0,16)),"官方归档目录");
  const sourceFiles=files.map(item=>safeWrite(dataDirectory,path.join(archiveDir,item.fileName),"官方归档文件"));
  for(const sourceFile of sourceFiles)await assertPhysicalWrite(dataDirectory,sourceFile,"官方归档文件");
  return {status:"verified",files,coverage,products:packageProducts(files),packageHash:hash,sourceFiles,collectedAt:packageCollectedAt(monitor,files),supplementalFiles,archiveCopies:files.map((item,index)=>({source:item.file,target:sourceFiles[index],fileHash:item.fileHash}))};
}

function identity(meta={}){return {status:meta.status,provider:meta.provider,sourceType:meta.sourceType,collectionMode:meta.collectionMode,sourceFile:meta.sourceFile,sourceFiles:meta.sourceFiles,fileHash:meta.fileHash,rowCount:meta.rowCount,productCount:meta.productCount,candidateCoverage:meta.candidateCoverage,selectedCoverage:meta.selectedCoverage,missingCandidateProductIds:meta.missingCandidateProductIds,missingSelectedProductIds:meta.missingSelectedProductIds,provenance:meta.provenance,failureCode:meta.failureCode,failureReason:meta.failureReason,files:meta.files};}
function verificationMeta(monitor,input){const old=monitor.sourceMeta?.verifiedOfficialProductExport||{},next={schemaVersion:SCHEMA,...input,verifiedAt:new Date().toISOString()};if(JSON.stringify(identity(old))===JSON.stringify(identity(next))&&text(old.verifiedAt))next.verifiedAt=old.verifiedAt;return next;}
const memberMeta=(item,sourceFile=item.file)=>({sourceFile,fileName:path.basename(sourceFile),fileHash:item.fileHash,rowCount:item.rowCount,productCount:item.productCount});
function failVerification(monitor,plan){
  const meta=verificationMeta(monitor,{status:"failed",provider:text(monitor.discoveryProvider||monitor.imageSearch?.provider)||PROVIDER,sourceType:text(monitor.sourceMeta?.sourceType||monitor.imageSearch?.sourceType),collectionMode:text(monitor.imageSearch?.collectionMode),sourceFile:text(plan.sourceFile),sourceFiles:(plan.sourceFiles||[]).map(text).filter(Boolean),fileHash:"",rowCount:0,productCount:0,candidateCoverage:plan.coverage?.candidate||null,selectedCoverage:plan.coverage?.selected||null,collectedAt:"",provenance:"current_bound_export",failureCode:plan.code,failureReason:plan.reason});
  monitor.sourceMeta={...(monitor.sourceMeta||{}),verifiedOfficialProductExport:meta};
}
function bindSingle(monitor,{workbook,coverage},provenance){
  const old=monitor.sourceMeta?.verifiedOfficialProductExport||{},collectedAt=old.fileHash===workbook.fileHash&&text(old.collectedAt)?old.collectedAt:workbook.collectedAt;
  monitor.imageSearch={...(monitor.imageSearch||{}),status:"success",provider:PROVIDER,mode:text(monitor.imageSearch?.mode)||(monitor.product?.imageUrl?"direct-image-search":"direct-text-search"),collectionMode:SINGLE_MODE,generatedAt:text(monitor.imageSearch?.generatedAt)||collectedAt,resultCount:workbook.productCount,exportedCount:workbook.rowCount,exportFile:workbook.file,exportFileName:workbook.fileName,sourceType:SINGLE_TYPE,fileHash:workbook.fileHash,recoveredFromExistingOfficialExport:provenance==="recovered_existing_export"};
  const ids=new Set(workbook.productIds),missingCandidateProductIds=unique((monitor.candidateProducts||[]).map(productId)).filter(id=>!ids.has(id)),missingSelectedProductIds=unique((monitor.monitoredProductIds||[]).map(text)).filter(id=>!ids.has(id));
  const verified=verificationMeta(monitor,{status:"verified",provider:PROVIDER,sourceType:SINGLE_TYPE,collectionMode:SINGLE_MODE,sourceFile:workbook.file,sourceFiles:[workbook.file],fileHash:workbook.fileHash,rowCount:workbook.rowCount,productCount:workbook.productCount,candidateCoverage:coverage.candidate,selectedCoverage:coverage.selected,missingCandidateProductIds,missingSelectedProductIds,collectedAt,provenance,files:[memberMeta(workbook)]});
  monitor.sourceMeta={...(monitor.sourceMeta||{}),source:text(monitor.sourceMeta?.source)||"郑和数据官网导出",sourceType:SINGLE_TYPE,updatedAt:text(monitor.sourceMeta?.updatedAt)||collectedAt,verifiedOfficialProductExport:verified};
  if(provenance==="recovered_existing_export")monitor.sourceMeta.recoveredOfficialProductExport={status:"verified",file:workbook.file,fileHash:workbook.fileHash,rowCount:workbook.rowCount,productCount:workbook.productCount,candidateCoverage:coverage.candidate,selectedCoverage:coverage.selected};
}
function bindPackage(monitor,pack,provenance){
  const files=pack.files.map((item,index)=>memberMeta(item,pack.sourceFiles[index])),rowCount=pack.files.reduce((sum,item)=>sum+item.rowCount,0),productCount=pack.files.reduce((sum,item)=>sum+item.productCount,0);
  const ids=new Set(unique(pack.files.flatMap(item=>item.productIds))),missingCandidateProductIds=unique((monitor.candidateProducts||[]).map(productId)).filter(id=>!ids.has(id)),missingSelectedProductIds=unique((monitor.monitoredProductIds||[]).map(text)).filter(id=>!ids.has(id));
  const verified=verificationMeta(monitor,{status:"verified",provider:PROVIDER,sourceType:PACKAGE_TYPE,collectionMode:PACKAGE_MODE,sourceFile:pack.sourceFiles[0]||"",sourceFiles:pack.sourceFiles,fileHash:pack.packageHash,rowCount,productCount,candidateCoverage:pack.coverage.candidate,selectedCoverage:pack.coverage.selected,missingCandidateProductIds,missingSelectedProductIds,collectedAt:pack.collectedAt,provenance,files});
  monitor.sourceMeta={...(monitor.sourceMeta||{}),source:text(monitor.sourceMeta?.source)||"郑和数据官网历史官方导出包",sourceType:PACKAGE_TYPE,verifiedOfficialProductExport:verified,officialExportPackage:{schemaVersion:"official-export-package.v1",status:"verified",packageHash:pack.packageHash,source:"郑和数据官网历史官方导出包",sourceType:PACKAGE_TYPE,sourceFiles:pack.sourceFiles,files,candidateCoverage:pack.coverage.candidate,selectedCoverage:pack.coverage.selected,collectedAt:pack.collectedAt,verifiedAt:verified.verifiedAt}};
}

const FACT_KEYS=new Set(["title","name","category","categoryName","imageUrl","market","marketCode","shop","shopName","shopType","operationMode","sales7d","sales","salesRaw","gmv7d","gmv","gmvRaw","gmv7dValue","gmvValue","gmv7dUsd","gmvUsd","price","priceValue","priceRaw","priceUsd","growthRate","exposure","exposureRaw","conversionRate","relatedCreators","creatorCount","relatedVideos","videoCount","relatedLives","liveCount","commissionRate","commissionRaw","totalSales","totalSalesRaw","listedAt","shopTotalSales","shopTotalSalesRaw","sourceRaw"]);
function officialFacts(product){return {id:productId(product),title:text(product.name),name:text(product.name),category:text(product.category),categoryName:text(product.category),imageUrl:text(product.imageUrl),market:text(product.marketCode),marketCode:text(product.marketCode),shop:text(product.shop),shopName:text(product.shop),shopType:text(product.shopType),operationMode:text(product.operationMode),sales7d:product.sales,sales:product.sales,salesRaw:text(product.salesRaw),gmv7d:product.gmv,gmv:product.gmv,gmv7dValue:product.gmv,gmvValue:product.gmv,gmvRaw:text(product.gmvRaw),price:product.price,priceValue:product.price,priceRaw:text(product.priceRaw),growthRate:product.growthRate,exposure:product.exposure,exposureRaw:text(product.exposureRaw),conversionRate:product.conversionRate,relatedCreators:product.relatedCreators,creatorCount:product.relatedCreators,relatedVideos:product.relatedVideos,videoCount:product.relatedVideos,relatedLives:product.relatedLives,liveCount:product.relatedLives,commissionRate:product.commissionRate,commissionRaw:text(product.commissionRaw),totalSales:product.totalSales,totalSalesRaw:text(product.totalSalesRaw),listedAt:text(product.listedAt),shopTotalSales:product.shopTotalSales,shopTotalSalesRaw:text(product.shopTotalSalesRaw),sourceRaw:product.sourceRaw};}
function rebuildFacts(monitor,products){
  const byId=new Map(products.map(product=>[productId(product),product]).filter(([id])=>id));
  monitor.candidateProducts=(monitor.candidateProducts||[]).map(candidate=>{
    const id=productId(candidate),official=byId.get(id),local={};
    for(const [key,value] of Object.entries(candidate))if(key!=="id"&&!FACT_KEYS.has(key)&&key!=="officialExportMissing")local[key]=value;
    return official?{...local,...officialFacts(official),officialExportMissing:false}:{...local,id,officialExportMissing:true};
  });
}
const analysisSignature=monitor=>analysisContentSignature({analysisProfile:monitor.analysisProfile||null,analysisSummary:monitor.analysisSummary||null});
const protectedState=monitor=>JSON.stringify({productSnapshots:monitor.productSnapshots,events:monitor.events,auditLog:monitor.auditLog,jobs:monitor.jobs,status:monitor.status,stage:monitor.stage});
function rebuildAnalysisMetrics(monitor){
  const summary=monitor.analysisSummary||{},targetCoreProductIds=[...(summary.marketAnalysis?.targetCore?.productIds||[])],classById=new Map((summary.classifications||[]).map(item=>[text(item.productId),text(item.classification)]));
  return {analysisPoolCount:summary.metrics?.analysisPoolCount??0,monitoredProductCount:summary.metrics?.selectedProductCount??0,returnedMonitoredProductCount:summary.metrics?.returnedSelectedProductCount??0,coreProductCount:summary.metrics?.coreProductCount??0,classCounts:summary.classCounts||{},targetMarket:text(summary.marketAnalysis?.targetMarket),targetCoreProductCount:summary.marketAnalysis?.targetCore?.productCount??0,targetCoreClassCounts:Object.fromEntries(["A","B"].map(label=>[label,targetCoreProductIds.filter(id=>classById.get(text(id))===label).length])),targetCoreProductIds};
}

async function planEvidence(monitor,inspected,{legacyRoot,dataDirectory,candidateThreshold,minimumLead}){
  if(text(monitor.discoveryProvider||PROVIDER).toLowerCase()!==PROVIDER)return {status:"failed",action:"provider_not_supported",code:"provider_mismatch",reason:"仅允许验证郑和官方商品导出"};
  const configured=unique([
    monitor.imageSearch?.exportFile,monitor.sourceMeta?.sourceFile,
    monitor.sourceMeta?.imageSearch?.exportFile,
    ...(monitor.sourceMeta?.sourceFiles||[]),
    ...(monitor.sourceMeta?.verifiedOfficialProductExport?.sourceFiles||[]),
    monitor.sourceMeta?.verifiedOfficialProductExport?.sourceFile,
    ...(monitor.sourceMeta?.officialExportPackage?.sourceFiles||[]),
    ...(monitor.sourceMeta?.exportFiles||[]),
  ].map(text).filter(Boolean).map(value=>path.resolve(dataDirectory,value)));
  const boundFiles=[];for(const candidate of configured)if(await fileExists(candidate))boundFiles.push(candidate);
  if(boundFiles.length>1){
    const pack=await inspectPackage(monitor,boundFiles);if(pack.status==="verified"){const hashFailure=declaredPackageHashFailure(monitor,pack);if(hashFailure)return {status:"failed",action:"validate_current_package",code:"file_hash_mismatch",reason:hashFailure,sourceFiles:boundFiles,coverage:pack.coverage};const old=monitor.sourceMeta?.verifiedOfficialProductExport||{},provenance=old.fileHash===pack.packageHash&&text(old.provenance)?old.provenance:"current_bound_export";return {status:"verified",action:"verify_current_bound_package",kind:"package",pack,products:pack.products,provenance};}
    return {status:"failed",action:"validate_current_package",code:pack.status,reason:pack.reason||"已绑定历史官方包未通过完整性校验",sourceFiles:boundFiles,coverage:pack.coverage};
  }
  const current=boundFiles[0]||"";
  if(current&&await fileExists(current)){
    const provider=text(monitor.imageSearch?.provider||monitor.discoveryProvider).toLowerCase(),type=text(monitor.imageSearch?.sourceType||monitor.sourceMeta?.sourceType),mode=text(monitor.imageSearch?.collectionMode);
    if(provider&&provider!==PROVIDER)return {status:"failed",action:"validate_current_export",code:"provider_mismatch",reason:`已绑定文件 provider 不正确：${provider}`,sourceFile:current};
    if(type&&type!==SINGLE_TYPE)return {status:"failed",action:"validate_current_export",code:"source_type_mismatch",reason:`已绑定文件 sourceType 不正确：${type}`,sourceFile:current};
    if(mode&&mode!==SINGLE_MODE)return {status:"failed",action:"validate_current_export",code:"collection_mode_mismatch",reason:`已绑定文件 collectionMode 不正确：${mode}`,sourceFile:current};
    let workbook;try{workbook=await inspectOfficialProductWorkbook(current);}catch(error){return {status:"failed",action:"validate_current_export",code:error.code||"invalid_current_export",reason:error.message,sourceFile:current};}
    const declaredHashes=unique([monitor.imageSearch?.fileHash,monitor.sourceMeta?.verifiedOfficialProductExport?.fileHash].map(text).filter(value=>/^[a-f0-9]{64}$/i.test(value)));
    if(declaredHashes.some(hash=>hash!==workbook.fileHash))return {status:"failed",action:"validate_current_export",code:"file_hash_mismatch",reason:"已绑定官方商品表的声明哈希与实际文件不一致",sourceFile:current};
    const coverage=monitorCoverage(monitor,workbook.productIds);
    const old=monitor.sourceMeta?.verifiedOfficialProductExport||{},provenance=old.fileHash===workbook.fileHash&&text(old.provenance)?old.provenance:"current_bound_export";
    return {status:"verified",action:"verify_current_bound_export",kind:"single",match:{workbook,coverage},products:workbook.products,provenance};
  }
  const selected=chooseUniqueOfficialWorkbookMatch(monitor,inspected,{candidateThreshold,minimumLead});
  if(selected.status==="matched")return {status:"verified",action:"bind_existing_single_export",kind:"single",match:selected.match,products:selected.match.workbook.products,provenance:"recovered_existing_export"};
  if(selected.status==="ambiguous")return {status:"failed",action:"single_export_ambiguous",code:"ambiguous_official_export",reason:"存在多个高覆盖且无法凭任务批次、文件名或哈希唯一判定的官方商品表"};
  const pack=await resolveLegacyPackage(monitor,legacyRoot,dataDirectory);if(pack.status==="verified")return {status:"verified",action:"bind_existing_legacy_package",kind:"package",pack,products:pack.products,provenance:"recovered_existing_export"};
  return {status:"failed",action:"bind_existing_legacy_package",code:pack.status,reason:pack.reason||`官方导出预检失败：${pack.status}`,sourceFile:pack.sourceFile,coverage:pack.coverage};
}

async function stageArchive(copies,stage,dataDirectory){for(const copy of copies){const relative=path.relative(dataDirectory,copy.target),target=safeWrite(stage,path.join(stage,relative),"临时归档文件");await mkdir(path.dirname(target),{recursive:true});await copyFile(copy.source,target);if(sha256(await readFile(target))!==copy.fileHash)throw codedError("archive_hash_mismatch",`临时归档哈希校验失败：${copy.target}`);}}
async function listFiles(root){const files=[];async function visit(dir){for(const entry of await readdir(dir,{withFileTypes:true}).catch(()=>[])){const file=path.join(dir,entry.name);if(entry.isDirectory())await visit(file);else files.push(file);}}await visit(root);return files.sort();}
async function commitStage(stage,dataDirectory){
  const backup=await mkdtemp(path.join(dataDirectory,".product-analysis-rebuild-backup-")),committed=[];
  try{for(const source of await listFiles(stage)){const relative=path.relative(stage,source),target=await assertPhysicalWrite(dataDirectory,path.join(dataDirectory,relative)),backupFile=path.join(backup,relative),existed=await fileExists(target);if(existed){await mkdir(path.dirname(backupFile),{recursive:true});await copyFile(target,backupFile);}await mkdir(path.dirname(target),{recursive:true});const temporary=`${target}.${process.pid}.rebuild.tmp`;await copyFile(source,temporary);await rename(temporary,target);committed.push({target,backupFile,existed});}}
  catch(error){for(const item of committed.reverse()){if(item.existed)await rename(item.backupFile,item.target).catch(()=>{});else await rm(item.target,{force:true}).catch(()=>{});}throw error;}
  finally{await rm(backup,{recursive:true,force:true});}
}
function relocate(value,stage,dataDirectory){if(typeof value==="string"&&inside(stage,value))return path.join(dataDirectory,path.relative(stage,value));if(Array.isArray(value))return value.map(item=>relocate(item,stage,dataDirectory));if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,relocate(item,stage,dataDirectory)]));return value;}

export async function rebuildProductAnalysesFromExistingExports({apply=false,dataDirectory=configuredDataDir,legacyExportRoot="",candidateThreshold=.9,minimumLead=.05,monitorIds=[]}={}){
  const data=path.resolve(dataDirectory),file=safeWrite(data,path.join(data,"product-monitors.json"),"商品档案文件"),original=await readFile(file),source=JSON.parse(original.toString("utf8"));
  if(!Array.isArray(source))throw codedError("invalid_monitor_store","product-monitors.json 必须是数组");source.forEach(monitor=>monitorId(monitor.id));
  const requestedIds=new Set(unique((monitorIds||[]).map(text).filter(Boolean)));for(const id of requestedIds)monitorId(id);
  const missingRequested=[...requestedIds].filter(id=>!source.some(monitor=>text(monitor.id)===id));
  if(missingRequested.length)throw codedError("monitor_not_found",`未找到指定商品档案：${missingRequested.join(", ")}`);
  const inspected=[];for(const workbook of await listWorkbooks(path.join(data,"product-search-exports"))){try{inspected.push(await inspectOfficialProductWorkbook(workbook));}catch{/* invalid files cannot be recovery evidence */}}
  const monitors=structuredClone(source),plans=[],results=[];let changed=0,verifiedCount=0,failedCount=0;
  for(const monitor of monitors){
    if(requestedIds.size&&!requestedIds.has(text(monitor.id))){plans.push(null);results.push({monitorId:text(monitor.id),name:text(monitor.product?.name),selected:false,skipped:true,changed:false,reportWritten:false});continue;}
    const before=JSON.stringify(monitor),beforeAnalysis=analysisSignature(monitor),protectedBefore=protectedState(monitor),plan=await planEvidence(monitor,inspected,{legacyRoot:legacyExportRoot,dataDirectory:data,candidateThreshold,minimumLead});plans.push(plan);
    if(plan.status==="verified"){if(plan.kind==="single")bindSingle(monitor,plan.match,plan.provenance);else bindPackage(monitor,plan.pack,plan.provenance);rebuildFacts(monitor,plan.products);verifiedCount+=1;}else{failVerification(monitor,plan);failedCount+=1;}
    const oldProfile=monitor.analysisProfile,oldSummary=monitor.analysisSummary;refreshProductAnalysis(monitor);if(beforeAnalysis&&beforeAnalysis===analysisSignature(monitor)){monitor.analysisProfile=oldProfile;monitor.analysisSummary=oldSummary;}
    if(protectedState(monitor)!==protectedBefore)throw codedError("protected_state_changed",`离线重建不得改写 ${monitor.id} 的快照、事件、审计、jobs 或状态`);
    const monitorChanged=JSON.stringify(monitor)!==before;if(monitorChanged)changed+=1;
    results.push({monitorId:text(monitor.id),name:text(monitor.product?.name),selected:true,changed:monitorChanged,reportWritten:false,evidenceAction:plan.action,evidenceStatus:plan.status==="verified"?"verified":plan.code,analysisBlocked:Boolean(monitor.analysisSummary?.analysisGate?.blocked),blockReasons:[...(monitor.analysisSummary?.analysisGate?.reasons||[])],officialExportMode:text(monitor.analysisSummary?.dataValidity?.officialExportMode),analysisMetrics:rebuildAnalysisMetrics(monitor),verification:monitor.sourceMeta?.verifiedOfficialProductExport});
  }
  let reportsWritten=0;
  if(apply&&changed){
    const stage=await mkdtemp(path.join(data,".product-analysis-rebuild-stage-"));
    try{
      for(const plan of plans)if(plan?.status==="verified"&&plan.kind==="package"&&plan.pack.archiveCopies?.length)await stageArchive(plan.pack.archiveCopies,stage,data);
      for(let index=0;index<monitors.length;index+=1){if(!plans[index]||!results[index]?.changed)continue;const written=await persistOfficialAnalysisReports(monitors[index],{dataDirectory:stage});if(written){reportsWritten+=1;results[index].reportWritten=true;monitors[index]=relocate(monitors[index],stage,data);}}
      await writeJsonAtomic(path.join(stage,"product-monitors.json"),monitors);await commitStage(stage,data);
    }finally{await rm(stage,{recursive:true,force:true});}
  }
  return {mode:apply?"apply":"dry-run",monitorCount:monitors.length,selectedMonitorCount:requestedIds.size||monitors.length,workbookCount:inspected.length,changed,reportsWritten,preflight:{completed:true,monitorCount:requestedIds.size||monitors.length,verifiedCount,failedCount},results};
}
