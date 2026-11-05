import { createHash } from "node:crypto";
import { availableDetailAnalysis } from "./fastmoss-two-stage-monitoring-decision.mjs";
import { readFileSync } from "node:fs";
import { excludeInheritedFastMossMetrics } from "./fastmoss-metric-provenance.mjs";
import { validateShopActivityReport } from "./shop-activity-report-validation.mjs";
import { buildCodexProductAnalysisInput, buildCodexProductAnalysisRequest } from "./codex-product-analysis.mjs";
import { chatGptWebAnalysisJobsDir } from "./config.mjs";
import { compareIdentityNavigationEnrichment, isSnapshotComparisonModule, recoverComparisonInputArchive, recoverMonitoringInputArchive } from "./monitoring-input-compatibility.mjs";
import { buildOperatorReportPresentation } from "./operator-report-presentation.mjs";
import { validateAnalysisReportBundle } from "./analysis-report-bundle.mjs";
import { reportEvidenceLinkage } from "./report-evidence-linkage.mjs";

export const CODEX_MONITORING_ANALYSIS_SCHEMA = "codex-monitoring-analysis.v1";
export const CODEX_MONITORING_INPUT_SCHEMA = "codex-monitoring-analysis-input.v1";
export const MONITORING_ANALYSIS_AI_AUTHOR = "chatgpt-web";
export const CODEX_MONITORING_MODULES = Object.freeze({
  competitor_monitoring: "competitor_monitoring",
  competitor_shop_monitoring: "competitor_shop_monitoring",
});
export const CODEX_MONITORING_STAGE_MODULES = Object.freeze({
  snapshot_screening: "snapshot_screening",
  priority_detail_synthesis: "priority_detail_synthesis",
});

const text=value=>String(value??"").trim();
const unique=values=>[...new Set((values||[]).map(text).filter(Boolean))];
const sha256=value=>createHash("sha256").update(String(value)).digest("hex");
const OFFICIAL_PRODUCT_EXPORT_VERSION=/^([a-f\d]{64})\|(fastmoss|zhenghe)-official-export-v1$/i;
const OFFICIAL_SHOP_EXPORT_VERSION=/^zhenghe-shop-official-export-v2\|([a-f\d]{64})$/i;
const FASTMOSS_SNAPSHOT_VERSION=/^([a-f\d]{64})\|fastmoss-selected-object-snapshot-v1$/i;
const FASTMOSS_SNAPSHOT_CONTRACT=Object.freeze({sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot"});
const FASTMOSS_SNAPSHOT_LABELS=Object.freeze({
  product:Object.freeze({priceValue:["价格：","价格"],totalSales:["总销量"],gmvValue:["总GMV"],relatedVideos:["视频数量"],relatedCreators:["带货达人数"],relatedLives:["带货直播数"],reviewCount:["评论数：","评论数"]}),
  shop:Object.freeze({sales:["总销量"],gmvValue:["总销售额"],productCount:["在售商品数"],relatedVideos:["带货视频数"],relatedCreators:["带货达人数"],relatedLives:["带货直播数"]}),
});
const OFFICIAL_PRODUCT_EXPORT_CONTRACTS=Object.freeze({
  fastmoss:{sourceType:"fastmoss_product_search_workbook",collectionMode:"fastmoss_workbook_export"},
  zhenghe:{sourceType:"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export"},
});
const VOLATILE_KEYS=new Set(["generatedAt","updatedAt","evaluatedAt","verifiedAt","renderedAt"]);
const PRODUCT_ARCHIVE_FIELDS=[
  "name","category","brand","keywords","description","coreFunction","productForm","materials","specifications",
  "usageScenarios","targetUsers","problemsSolved","substitutes","misleadingKeywords","currentPrice","plannedPrice",
  "currency","productUrl","imageUrl","imageFingerprint","imageHash",
];
const PRODUCT_FACT_FIELDS=[
  "productId","id","title","name","imageUrl","productUrl","category","market","marketCode","shop","shopName",
  "shopId","shopType","operationMode","price","priceRaw","priceValue","priceUsd","sales","salesRaw","sales7d",
  "sales7dRaw","gmv","gmvRaw","gmvValue","gmvUsd","gmv7dValue","gmv7dUsd","totalSales","totalSalesRaw",
  "categoryRank","rank","rankType","rankMetric","rankSampleSize","rankScope","relatedCreators","creatorCount",
  "relatedVideos","videoCount","relatedLives","liveCount","newCreators","newVideos","newLives","rating","reviewCount",
  "listedAt","batchId","taskId","source","sourceType","sourceVersion","collectionMode","collectedAt","capturedAt",
  "missingFields","evidence","snapshotPeriod","snapshotDateRange","comparisonCurrency","gmvCurrency","comparisonCoverageSignature",
];
const SHOP_FACT_FIELDS=[
  "shopId","id","sourceShopId","name","logoUrl","shopUrl","category","market","shopType","operationMode","rank",
  "sales","salesRaw","gmv","gmvValue","gmvUsd","gmvRaw","gmvCurrency","averagePriceValue","averagePriceUsd",
  "averagePriceRaw","totalSales","totalSalesRaw","totalRevenueValue","totalRevenueRaw","productCount","activeProductCount",
  "activeProductDefinition","productIds","relatedCreators","relatedVideos","relatedLives","newProducts","newProductCount",
  "newCreators","newVideos","newLives","rating","reviewCount","followers","likes","accountVideos","snapshotPeriod",
  "snapshotDateRange","productDetailCount","creatorDetailCount","videoDetailCount","liveDetailCount","sourceUpdatedAt",
  "dataCompleteness","officialExportCompleteness","comparisonEligible","comparisonCurrency","batchId","taskId","source",
  "sourceType","sourceVersion","collectionMode","collectedAt","capturedAt","missingFields","detailMissingFields","evidence",
];

function stableValue(value,key=""){
  if(VOLATILE_KEYS.has(key))return undefined;
  if(Array.isArray(value))return value.map(item=>stableValue(item)).filter(item=>item!==undefined);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().flatMap(childKey=>{
    const child=stableValue(value[childKey],childKey);
    return child===undefined?[]:[[childKey,child]];
  }));
  return value;
}

function stableHash(value){return sha256(JSON.stringify(stableValue(value)));}
function pick(record={},keys=[]){
  return Object.fromEntries(keys.flatMap(key=>Object.hasOwn(record||{},key)?[[key,stableValue(record[key],key)]]:[]));
}
function sanitizedFastMossSnapshot(row={},type="product"){
  row=excludeInheritedFastMossMetrics(row,type);
  if(text(row.collectionMode)!==FASTMOSS_SNAPSHOT_CONTRACT.collectionMode)return row;
  const observations=Array.isArray(row.evidence?.observations)?row.evidence.observations:[];
  if(!observations.length)return row;
  const specs=FASTMOSS_SNAPSHOT_LABELS[type]||FASTMOSS_SNAPSHOT_LABELS.product,invalidFields=[];
  for(const observation of observations){
    const field=text(observation?.field),label=text(observation?.label),visibleText=text(observation?.visibleText);
    if(field&&Object.hasOwn(specs,field)&&(!specs[field].includes(label)||(visibleText&&visibleText.length>180)))invalidFields.push(field);
  }
  const invalidCapturedFields=unique(invalidFields).filter(field=>Object.hasOwn(row,field)&&row[field]!==null&&row[field]!==undefined);
  if(!invalidCapturedFields.length)return row;
  const sanitized={...row,_legacyInvalidCapture:true,missingFields:unique([...(row.missingFields||[]),...invalidCapturedFields.map(field=>`${field}.invalid_legacy_capture`)])};
  const rawByField={priceValue:"priceRaw",totalSales:"totalSalesRaw",gmvValue:"gmvRaw",sales:"salesRaw"};
  for(const field of invalidCapturedFields){delete sanitized[field];if(rawByField[field])delete sanitized[rawByField[field]];}
  return sanitized;
}
function productKey(row={}){
  return text(row.productId||row.id)||text(row.productUrl).match(/(?:\/view\/product\/|[?&](?:id|productId)=)(\d{6,})/i)?.[1]||text(row.title||row.name);
}
function shopKey(row={}){
  return text(row.shopId||row.sourceShopId||row.id)||text(row.shopUrl).match(/[?&](?:id|shopId)=(\d{6,})/i)?.[1]||text(row.name||row.shop);
}
function safeRef(value){return encodeURIComponent(text(value)||"missing");}

const OUTPUT_CONTRACTS=Object.freeze({
  snapshot_screening:{
    instruction:"按 full-and-brief.v1 一次交付完整业务分析及同源工作台简报；完整报告保留分析深度，简报使用固定中文字段/表头，字数限制仅作用简报；不输出JSON，不跨模块回填。",
  },
  priority_detail_synthesis:{
    instruction:"按 full-and-brief.v1 一次交付完整业务分析及同源工作台简报；完整报告保留分析深度，简报使用固定中文字段/表头，字数限制仅作用简报；不输出JSON，不跨模块回填。",
  },
  competitor_monitoring:{
    instruction:"按 full-and-brief.v1 一次交付完整业务分析及同源工作台简报；完整报告保留分析深度，简报使用固定中文字段/表头，字数限制仅作用简报；不输出JSON，不跨模块回填。",
  },
  competitor_shop_monitoring:{
    instruction:"按 full-and-brief.v1 一次交付完整业务分析及同源工作台简报；完整报告保留分析深度，简报使用固定中文字段/表头，字数限制仅作用简报；不输出JSON，不跨模块回填。",
  },
});

function promptContent(file){return readFileSync(new URL(`./prompts/${file}`,import.meta.url),"utf8").trimEnd();}
function effectivePrompt(content){return content;}

function makePrompt({module,file,promptId,promptVersion,expectedSourceHash}){
  const content=promptContent(file),sourceHash=sha256(content);
  if(sourceHash!==expectedSourceHash)throw new Error(`${file} 内容与 ${promptVersion} 固定版本不一致；请提升版本后再修改`);
  const prompt=effectivePrompt(content,module);
  return Object.freeze({module,file,promptId,promptVersion,sourceHash,promptHash:sha256(prompt),content,prompt,outputContract:OUTPUT_CONTRACTS[module]});
}

const PROMPTS=Object.freeze({
  snapshot_screening:makePrompt({
    module:"snapshot_screening",file:"monitoring-snapshot-screening.v3.7.md",promptId:"tiktok-shop-monitoring-snapshot-screening",
    promptVersion:"3.7",expectedSourceHash:"79e35c22378cef6c03a71143286cfd38e99db06c9a946453d759e9721f4a286c",
  }),
  priority_detail_synthesis:makePrompt({
    module:"priority_detail_synthesis",file:"priority-detail-synthesis.v3.0.md",promptId:"tiktok-shop-priority-detail-synthesis",
    promptVersion:"3.0",expectedSourceHash:"93abb2ec98f73f2344bd1909dfb286f0c1fdb5e8e0170c9cd64f18b30f352b71",
  }),
  competitor_monitoring:makePrompt({
    module:"competitor_monitoring",file:"competitor-monitoring.v1.8.md",promptId:"tiktok-shop-competitor-monitoring-ai-analysis",
    promptVersion:"1.8",expectedSourceHash:"6e2d93dbefee069973ee05d70318ab9f51e7aa6935270cabe36cf9d457c49c12",
  }),
  competitor_shop_monitoring:makePrompt({
    module:"competitor_shop_monitoring",file:"competitor-shop-monitoring.v1.6.md",promptId:"tiktok-shop-competitor-shop-monitoring-ai-analysis",
    promptVersion:"1.6",expectedSourceHash:"b47d43b3c541066224dd514b37ec638cdf018c6a55034d50809536a4f2c2c268",
  }),
});

export function getCodexMonitoringPrompt(module){
  const spec=PROMPTS[text(module)];
  if(!spec)throw Object.assign(new Error(`不支持的 Codex 分析模块：${module}`),{code:"unsupported_analysis_module"});
  return spec;
}

function verifiedOfficialProductExport(monitor={}){
  const source=monitor.sourceMeta?.verifiedOfficialProductExport||{};
  const provider=text(source.provider).toLowerCase(),contract=OFFICIAL_PRODUCT_EXPORT_CONTRACTS[provider],fileHash=text(source.fileHash).toLowerCase();
  if(text(source.status)!=="verified"||!contract||text(source.sourceType)!==contract.sourceType||text(source.collectionMode)!==contract.collectionMode||!/^[a-f\d]{64}$/i.test(fileHash))return null;
  return stableValue({
    schemaVersion:text(source.schemaVersion),status:"verified",provider:text(source.provider),sourceType:text(source.sourceType),
    collectionMode:text(source.collectionMode),fileHash:text(source.fileHash),rowCount:source.rowCount??null,productCount:source.productCount??null,
    collectedAt:text(source.collectedAt),candidateCoverage:source.candidateCoverage||null,selectedCoverage:source.selectedCoverage||null,
    missingCandidateProductIds:unique(source.missingCandidateProductIds).sort(),missingSelectedProductIds:unique(source.missingSelectedProductIds).sort(),
    selectedProductIds:unique(source.selectedProductIds).sort(),files:(source.files||[]).map(item=>({
      fileName:text(item.fileName),fileHash:text(item.fileHash),rowCount:item.rowCount??null,productCount:item.productCount??null,
    })).sort((a,b)=>`${a.fileName}|${a.fileHash}`.localeCompare(`${b.fileName}|${b.fileHash}`)),
  });
}

function isOfficialProductXlsx(row={}){
  const snapshot=FASTMOSS_SNAPSHOT_VERSION.exec(text(row.sourceVersion));
  if(snapshot)return text(row.sourceType)===FASTMOSS_SNAPSHOT_CONTRACT.sourceType&&text(row.collectionMode)===FASTMOSS_SNAPSHOT_CONTRACT.collectionMode&&text(row.evidence?.snapshotHash).toLowerCase()===snapshot[1].toLowerCase();
  const version=OFFICIAL_PRODUCT_EXPORT_VERSION.exec(text(row.sourceVersion));
  if(!version)return false;
  const contract=OFFICIAL_PRODUCT_EXPORT_CONTRACTS[version[2].toLowerCase()];
  if(!contract||text(row.sourceType)!==contract.sourceType||text(row.collectionMode)!==contract.collectionMode)return false;
  const evidenceHash=text(row.evidence?.fileHash);
  return !evidenceHash||evidenceHash.toLowerCase()===version[1].toLowerCase();
}
function isOfficialShopXlsx(row={}){
  const snapshot=FASTMOSS_SNAPSHOT_VERSION.exec(text(row.sourceVersion));
  if(snapshot)return text(row.sourceType)===FASTMOSS_SNAPSHOT_CONTRACT.sourceType&&text(row.collectionMode)===FASTMOSS_SNAPSHOT_CONTRACT.collectionMode&&text(row.evidence?.snapshotHash).toLowerCase()===snapshot[1].toLowerCase();
  const version=OFFICIAL_SHOP_EXPORT_VERSION.exec(text(row.sourceVersion));
  if(text(row.sourceType)!=="zhenghe_shop_detail_workbook"||!version)return false;
  const evidenceHash=text(row.evidence?.fileHash);
  return !evidenceHash||evidenceHash.toLowerCase()===version[1].toLowerCase();
}
function batchIdentity(row={}){
  return text(row.evidence?.fileHash||row.fileHash||row.sourceVersion||row.batchId||row.capturedAt||row.collectedAt);
}
function sortHistory(rows=[]){
  return [...rows].sort((a,b)=>text(a.capturedAt||a.collectedAt||a.sourceUpdatedAt).localeCompare(text(b.capturedAt||b.collectedAt||b.sourceUpdatedAt))||batchIdentity(a).localeCompare(batchIdentity(b)));
}
function dedupeBatches(rows=[]){
  const seen=new Set();
  return sortHistory(rows).filter(row=>{const key=batchIdentity(row);if(!key||seen.has(key))return false;seen.add(key);return true;});
}
function currentVerifiedCandidate(candidate,verified){
  if(!candidate||!verified)return null;
  return {
    ...pick(candidate,PRODUCT_FACT_FIELDS),productId:productKey(candidate),sourceType:verified.sourceType,collectionMode:verified.collectionMode,
    sourceVersion:`${verified.fileHash}|${verified.provider}-official-export-v1`,collectedAt:verified.collectedAt,
    evidence:{fileHash:verified.fileHash,fileNames:verified.files.map(item=>item.fileName)},
  };
}
function sameVerifiedBatch(row,verified){
  if(!verified)return false;
  const version=OFFICIAL_PRODUCT_EXPORT_VERSION.exec(text(row?.sourceVersion));
  return Boolean(version&&version[1].toLowerCase()===text(verified.fileHash).toLowerCase()&&version[2].toLowerCase()===text(verified.provider).toLowerCase());
}

function comparableProductHistory(monitor,id){
  return dedupeBatches((monitor.productSnapshots?.[id]||[]).filter(row=>isOfficialProductXlsx(row)&&/fastmoss/i.test(`${row.sourceType}|${row.sourceVersion}`)).map(row=>sanitizedFastMossSnapshot(row,"product")).filter(row=>!row._legacyInvalidCapture).map(row=>pick(row,PRODUCT_FACT_FIELDS)));
}
function comparableShopHistory(monitor,id){
  return dedupeBatches((monitor.shopSnapshots?.[id]||[]).filter(row=>isOfficialShopXlsx(row)&&/fastmoss/i.test(`${row.sourceType}|${row.sourceVersion}`)).map(row=>sanitizedFastMossSnapshot(row,"shop")).filter(row=>!row._legacyInvalidCapture).map(row=>pick(row,SHOP_FACT_FIELDS)));
}

function numeric(value){
  if(value===null||value===undefined||value==="")return null;
  const number=Number(value);return Number.isFinite(number)?number:null;
}
const CHANGE_FIELDS=Object.freeze({
  product:["priceValue","priceUsd","sales","sales7d","totalSales","gmvValue","gmvUsd","gmv7dValue","gmv7dUsd","categoryRank","relatedVideos","relatedCreators","relatedLives"],
  shop:["sales","gmvValue","gmvUsd","productCount","relatedVideos","relatedCreators","relatedLives","newProductCount","newVideos","newCreators","newLives"],
});
function comparableCurrency(previous,current,field){
  if(!/gmv|price/i.test(field))return true;
  const previousCurrency=text(previous.comparisonCurrency||previous.gmvCurrency),currentCurrency=text(current.comparisonCurrency||current.gmvCurrency);
  return !previousCurrency||!currentCurrency||previousCurrency===currentCurrency;
}
function changes(previous,current,type,baseRef){
  if(!previous||!current)return [];
  for(const key of ["sourceType","market","snapshotPeriod","comparisonCoverageSignature"]){
    if(text(previous[key])&&text(current[key])&&text(previous[key])!==text(current[key]))return [];
  }
  return CHANGE_FIELDS[type].flatMap(field=>{
    const before=numeric(previous[field]),after=numeric(current[field]);
    if(before===null||after===null||!comparableCurrency(previous,current,field))return [];
    const delta=after-before,rate=before===0?null:delta/Math.abs(before);
    return [{field,before,after,delta,rate,formula:rate===null?"after - before":"(after - before) / abs(before)",evidenceRefs:[`${baseRef}.previous.${field}`,`${baseRef}.current.${field}`]}];
  });
}

function evidenceMeta(row={},fallback={}){
  return stableValue({
    source:text(row.source||fallback.source),sourceType:text(row.sourceType||fallback.sourceType),collectionMode:text(row.collectionMode||fallback.collectionMode),
    sourceVersion:text(row.sourceVersion),batchId:text(row.batchId),taskId:text(row.taskId),capturedAt:text(row.capturedAt||row.collectedAt),
    evidenceHash:text(row.evidence?.snapshotHash||row.evidence?.fileHash||fallback.fileHash),fileNames:fallback.files?.map(item=>item.fileName)||[],
  });
}
function addEvidence(index,ref,value,meta={}){
  if(value===undefined)return;
  index[ref]=stableValue({ref,value,...meta});
}
function addRecordEvidence(index,prefix,record={},meta={}){
  for(const [field,value] of Object.entries(record||{})){
    if(["evidence","missingFields","detailMissingFields"].includes(field))continue;
    addEvidence(index,`${prefix}.${field}`,value,meta);
  }
}
function archive(monitor={}){
  return stableValue({
    product:pick(monitor.product||{},PRODUCT_ARCHIVE_FIELDS),targetMarket:text(monitor.market),markets:unique(monitor.markets).sort(),
    scanMarket:text(monitor.scanMarket),scanPeriod:text(monitor.scanPeriod),productStatus:text(monitor.productStatus),
    analysisGoals:unique(monitor.analysisGoals).sort(),notes:text(monitor.notes),
  });
}

function buildProductEvidence(monitor,verified,index){
  const candidates=new Map((monitor.candidateProducts||[]).map(row=>[productKey(row),row]).filter(([id])=>id));
  return unique(monitor.monitoredProductIds).sort().map(id=>{
    const candidate=candidates.get(id),history=comparableProductHistory(monitor,id),previous=history.length>1?history.at(-2):null,current=history.at(-1)||null;
    const prefix=`competitor.${safeRef(id)}`,fallback=verified||{};
    const discoveryIdentity=pick(candidate||{},["id","productId","title","name","imageUrl","productUrl","category","market","shop","shopId","shopType"]);
    addRecordEvidence(index,`${prefix}.identity`,discoveryIdentity,{sourceType:verified?.sourceType||"zhenghe_product_search_workbook",collectionMode:"zhenghe_workbook_export",fileHash:verified?.fileHash});
    if(previous)addRecordEvidence(index,`${prefix}.previous`,previous,evidenceMeta(previous,fallback));
    if(current)addRecordEvidence(index,`${prefix}.current`,current,evidenceMeta(current,fallback));
    return stableValue({productId:id,identity:discoveryIdentity,snapshotBatchCount:history.length,officialBatchCount:history.length,isBaseline:history.length<2,previous,current,changes:changes(previous,current,"product",prefix),missingFields:unique([...(current?.missingFields||[]),...(current?[]:["fastmoss_current_snapshot"])]).sort()});
  });
}
function buildShopEvidence(monitor,index){
  const candidates=new Map((monitor.candidateShops||[]).map(row=>[shopKey(row),row]).filter(([id])=>id));
  return unique(monitor.monitoredShopIds).sort().map(id=>{
    const candidate=candidates.get(id),history=comparableShopHistory(monitor,id),previous=history.length>1?history.at(-2):null,current=history.at(-1)||null,prefix=`shop.${safeRef(id)}`;
    const identity=pick(candidate||{},["id","shopId","sourceShopId","name","logoUrl","shopUrl","market","shopType","operationMode"]);
    addRecordEvidence(index,`${prefix}.identity`,identity,{sourceType:"verified_official_product_xlsx_shop_link",collectionMode:"workbook_export"});
    if(previous)addRecordEvidence(index,`${prefix}.previous`,previous,evidenceMeta(previous));
    if(current)addRecordEvidence(index,`${prefix}.current`,current,evidenceMeta(current));
    return stableValue({shopId:id,identity,snapshotBatchCount:history.length,officialBatchCount:history.length,isBaseline:history.length<2,previous,current,changes:changes(previous,current,"shop",prefix),missingFields:unique([...(current?.missingFields||[]),...(current?.detailMissingFields||[]),...(current?[]:["fastmoss_current_shop_snapshot"])]).sort()});
  });
}
function excludedSourceSummary(monitor={}){
  const productRows=Object.values(monitor.productSnapshots||{}).flat(),shopRows=Object.values(monitor.shopSnapshots||{}).flat();
  const legacyInvalidProductRows=productRows.filter(row=>isOfficialProductXlsx(row)&&sanitizedFastMossSnapshot(row,"product")._legacyInvalidCapture);
  const legacyInvalidShopRows=shopRows.filter(row=>isOfficialShopXlsx(row)&&sanitizedFastMossSnapshot(row,"shop")._legacyInvalidCapture);
  return stableValue({
    productRowsExcluded:productRows.filter(row=>!isOfficialProductXlsx(row)).length,
    shopRowsExcluded:shopRows.filter(row=>!isOfficialShopXlsx(row)).length,
    legacyInvalidSnapshotRowsExcluded:legacyInvalidProductRows.length+legacyInvalidShopRows.length,
    excludedTypes:unique([...productRows.filter(row=>!isOfficialProductXlsx(row)),...shopRows.filter(row=>!isOfficialShopXlsx(row))].map(row=>`${text(row.sourceType)||"unknown"}|${text(row.collectionMode)||"unknown"}`)).sort(),
    policy:"只接收已选对象、带内容哈希的 FastMoss 轻量快照；未选对象、隐藏 API、网络拦截和未验证详情不得进入 Codex 事实输入",
  });
}

function aiStageOneCandidateFacts(stage={}){
  if(!stage||typeof stage!=="object")return null;
  const omit=(value,keys=[])=>Object.fromEntries(Object.entries(value||{}).filter(([key])=>!keys.includes(key)));
  return stableValue({
    ...omit(stage,["priorityStores","perMarketTopStores","priorityScope","baselineWatchlistByMarket","crossMarketNormalization","detailQualifications","eligibleDetailTargets","eligibleProductIds","eligibleShopIds","unavailableDetailTargets"]),
    shops:(stage.shops||[]).map(shop=>omit(shop,["scaleScore","growthScore","activityScore","compositeScore","priorityLevel","comparisonCohort"])),
    productShopLinks:(stage.productShopLinks||[]).map(link=>omit(link,["shopPriorityLevel","productDetailEligible","shopDetailEligible"])),
    aiSelectionPolicy:"AI 独立阅读全部已选对象的建档信息、郑和商品总表与 FastMoss 快照后决定重点；程序未提供阈值评分、规则候选、Top N 或预选名单。",
  });
}

export function buildCodexMonitoringAnalysisInput(monitor={},module){
  if(["competitor_monitoring","competitor_shop_monitoring"].includes(module)){
    const spec=getCodexMonitoringPrompt(module),evidenceIndex={};
    const archiveFacts={product:pick(monitor.product||{},["name","category","description","currentPrice","plannedPrice","currency"]),targetMarket:text(monitor.market)};
    addRecordEvidence(evidenceIndex,"archive.product",archiveFacts.product,{sourceType:"user_archive_input"});
    addEvidence(evidenceIndex,"archive.targetMarket",archiveFacts.targetMarket,{sourceType:"user_archive_input"});
    const products=buildProductEvidence(monitor,null,evidenceIndex);
    const shops=buildShopEvidence({...monitor,shopSnapshots:Object.fromEntries(Object.entries(monitor.shopSnapshots||{}).map(([id,rows])=>[id,rows.filter(row=>/fastmoss/i.test(`${row.sourceType}|${row.sourceVersion}`))]))},evidenceIndex);
    for(const row of shops){
      delete row.identity.logoUrl;
      for(const key of Object.keys(evidenceIndex))if(key.startsWith(`shop.${safeRef(row.shopId)}.identity.`))delete evidenceIndex[key];
    }
    for(const row of products){
      delete row.identity.imageUrl;
      for(const key of Object.keys(evidenceIndex))if(key.startsWith(`competitor.${safeRef(row.productId)}.identity.`))delete evidenceIndex[key];
    }
    return stableValue({schemaVersion:CODEX_MONITORING_INPUT_SCHEMA,module,monitorId:text(monitor.id),promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,
      analysisPhase:"snapshot_comparison",sourcePolicy:"brief_archive_plus_selected_fastmoss_adjacent_snapshots_only",archive:archiveFacts,
      monitoredObjects:{productIds:unique(monitor.monitoredProductIds).sort(),shopIds:shops.map(row=>row.shopId)},competitorProducts:products,competitorShops:shops,evidenceIndex,
      dataGaps:[...(products.length?(products.some(row=>row.isBaseline)?["缺少两份可比快照的商品只能建立基线，不判断增长"]:[]):["未选择竞品商品"]),...(module==="competitor_shop_monitoring"?(shops.length?(shops.some(row=>row.isBaseline)?["店铺缺少两份可比快照，只能建立基线"]:[]):["未选择竞品店铺"]):[])]});
  }
  const spec=getCodexMonitoringPrompt(module),verified=verifiedOfficialProductExport(monitor),evidenceIndex={},archiveFacts=archive(monitor);
  addRecordEvidence(evidenceIndex,"archive.product",archiveFacts.product,{sourceType:"user_archive_input"});
  addEvidence(evidenceIndex,"archive.targetMarket",archiveFacts.targetMarket,{sourceType:"user_archive_input"});
  addEvidence(evidenceIndex,"archive.scanMarket",archiveFacts.scanMarket,{sourceType:"user_archive_input"});
  const products=buildProductEvidence(monitor,verified,evidenceIndex),unifiedStage=Object.values(CODEX_MONITORING_STAGE_MODULES).includes(module),shops=module==="competitor_shop_monitoring"||unifiedStage?buildShopEvidence(monitor,evidenceIndex):[];
  const productOverviewInput=unifiedStage?buildCodexProductAnalysisInput(monitor):null;
  if(productOverviewInput)Object.assign(evidenceIndex,productOverviewInput.evidenceIndex||{});
  const detailStage=module==="priority_detail_synthesis",priorityDetailResearch=detailStage?availableDetailAnalysis(monitor):null;
  if(detailStage)Object.assign(evidenceIndex,priorityDetailResearch.evidenceIndex);
  const priorityDetails=detailStage&&Array.isArray(priorityDetailResearch?.officialDetails)?priorityDetailResearch.officialDetails:[];
  for(const row of priorityDetails){
    const ref=text(row.evidenceRef);
    if(ref&&monitor.fastmossTwoStage?.evidenceIndex?.[ref])evidenceIndex[ref]=monitor.fastmossTwoStage.evidenceIndex[ref];
  }
  const dataGaps=unique([
    ...(!verified?["缺少已校验官网商品 XLSX"]:[]),
    ...(!archiveFacts.targetMarket||archiveFacts.targetMarket==="GLOBAL"?["目标市场未明确到单一国家/地区"]:[]),
    ...(!text(archiveFacts.product.currentPrice||archiveFacts.product.plannedPrice)?["我的销售价格未采集"]:[]),
    ...(!products.length?["未选择竞品商品"]:[]),
    ...(products.some(row=>row.snapshotBatchCount<2)?["同一竞品缺少两份可比 FastMoss 快照，当前只能建立基线"]:[]),
    ...((module==="competitor_shop_monitoring"||unifiedStage)&&shops.some(row=>row.snapshotBatchCount<2)?["同一店铺缺少两份可比 FastMoss 快照，当前只能建立基线"]:[]),
    ...((module==="competitor_shop_monitoring"||unifiedStage)&&!shops.length?["未选择竞品店铺"]:[]),
    ...(detailStage&&!priorityDetails.length?["重点对象郑和官方详情尚未回填"]:[]),
  ]).sort();
  return stableValue({
    schemaVersion:CODEX_MONITORING_INPUT_SCHEMA,module,monitorId:text(monitor.id),promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,
    analysisPhase:detailStage?"priority_detail_review":"snapshot_screening",
    ...(detailStage?{analysisScope:{policy:'archive_and_all_available_verified_related_data',missingModulesBlockAnalysis:false,historicalDetails:'reference_only_with_capture_time',comparison:'same_object_market_currency_period_and_coverage_only',failedModules:'exclude_rows_preserve_failure; never interpret as zero'}}:{}),
    ...(detailStage?{detailDeliveryProtocol:"official-detail-workbooks-v2",navigationSources:[
      {label:"查看商品",name:text(monitor.product?.name),href:`#report-source/product/${encodeURIComponent(text(monitor.id))}`},
      ...products.flatMap(row=>[{label:"查看竞品",name:text(row.identity?.title),href:`#report-source/competitor/${encodeURIComponent(row.productId)}`},{label:"查看达人/视频",name:text(row.identity?.title),href:`#report-source/content/${encodeURIComponent(row.productId)}`}]),
      ...shops.map(row=>({label:"查看竞品店",name:text(row.identity?.name),href:`#report-source/shop/${encodeURIComponent(row.shopId)}`})),
    ]}:{}),
    sourcePolicy:priorityDetails.length?"archive_plus_zhenghe_discovery_xlsx_plus_selected_fastmoss_adjacent_snapshots_plus_priority_zhenghe_details":"archive_plus_zhenghe_discovery_xlsx_plus_selected_fastmoss_adjacent_snapshots",archive:archiveFacts,verifiedZhengheDiscoveryExport:verified,
    monitoredObjects:{productIds:unique(monitor.monitoredProductIds).sort(),shopIds:unique(monitor.monitoredShopIds).sort()},
    competitorProducts:products,competitorShops:shops,
    ...(productOverviewInput?{
      productImageEvidence:productOverviewInput.productImageEvidence,
      officialProductFacts:productOverviewInput.officialProductFacts,programCalculations:productOverviewInput.programCalculations,
      productOverviewDataGaps:productOverviewInput.dataGaps,
    }:{}),
    stageOneCandidateFacts:unifiedStage&&!detailStage?aiStageOneCandidateFacts(monitor.fastmossTwoStage?.stageOne):null,
    stageOneGeminiResult:detailStage?stableValue(monitor.codexModuleAnalyses?.snapshot_screening||null):null,
    priorityDetailResearch:priorityDetails.length?priorityDetailResearch:null,evidenceIndex,dataGaps,excludedSourceSummary:excludedSourceSummary(monitor),
  });
}

export function codexMonitoringAnalysisInputFingerprint(monitor={},module){
  return stableHash(buildCodexMonitoringAnalysisInput(monitor,module));
}
export function buildCodexMonitoringAnalysisRequest(monitor={},module){
  const spec=getCodexMonitoringPrompt(module),input=buildCodexMonitoringAnalysisInput(monitor,module);
  const sourceFiles=["competitor_monitoring","competitor_shop_monitoring"].includes(module)?[]:buildCodexProductAnalysisRequest(monitor).sourceFiles;
  return {schemaVersion:"codex-monitoring-analysis-request.v1",monitorId:text(monitor.id),sourceFiles,module,promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,inputFingerprint:stableHash(input),prompt:spec.prompt,input,outputContract:spec.outputContract};
}

function isInsufficient(value){return /数据不足|暂无法判断|未采集|基线/.test(text(value));}
function evidenceRefs(value){
  if(!Array.isArray(value))return [];
  return value.map(item=>text(typeof item==="string"?item:item?.ref)).filter(Boolean);
}
function requireEvidence(value,label,index,errors,{allowInsufficient=""}={}){
  const refs=evidenceRefs(value);
  if(!refs.length&&!isInsufficient(allowInsufficient))errors.push(`${label}.evidence 必须引用 input.evidenceIndex；数据不足时结论必须明确写“数据不足/暂无法判断/基线”`);
  for(const ref of refs)if(!Object.hasOwn(index,ref))errors.push(`${label}.evidence 引用了不存在的证据：${ref}`);
}
function requireArray(value,label,errors){if(!Array.isArray(value)){errors.push(`${label} 必须是数组`);return [];}return value;}
function requireObject(value,label,errors){if(!value||typeof value!=="object"||Array.isArray(value)){errors.push(`${label} 必须是对象`);return {};}return value;}
function requireText(value,label,errors){const normalized=text(value);if(!normalized)errors.push(`${label} 不能为空`);return normalized;}
function normalizeClaim(value,label,index,errors){
  const row=typeof value==="string"?{conclusion:value}:requireObject(value,label,errors),conclusion=requireText(row.conclusion||row.statement||row.reason,label,errors);
  requireEvidence(row.evidence, label,index,errors,{allowInsufficient:conclusion});
  return {...row,conclusion,evidence:evidenceRefs(row.evidence)};
}
function normalizePriorityClaim(value,label,index,errors){
  const claim=normalizeClaim(value,label,index,errors);
  if(!claim.evidence.length)errors.push(`${label}.evidence 不能为空；没有真实证据的对象不得列为重点`);
  return claim;
}
function normalizeAction(value,label,index,errors){
  const row=requireObject(value,label,errors),priority=requireText(row.priority,label,errors),action=requireText(row.action,label,errors),reason=requireText(row.reason,label,errors);
  if(!/^P[0-2]$/.test(priority))errors.push(`${label}.priority 只能是 P0/P1/P2`);
  requireEvidence(row.evidence,label,index,errors,{allowInsufficient:reason});
  return {...row,priority,action,reason,evidence:evidenceRefs(row.evidence)};
}

function normalizeCompetitorOutput(output,index,errors){
  requireText(output.target_product,"target_product",errors);requireText(output.target_market,"target_market",errors);
  const market=requireObject(output.market_status,"market_status",errors),price=requireObject(output.price_analysis,"price_analysis",errors),content=requireObject(output.content_signal,"content_signal",errors);
  requireText(market.conclusion,"market_status.conclusion",errors);requireText(market.confidence,"market_status.confidence",errors);requireEvidence(market.evidence,"market_status",index,errors,{allowInsufficient:market.conclusion});
  requireText(price.conclusion,"price_analysis.conclusion",errors);requireText(price.confidence,"price_analysis.confidence",errors);requireEvidence(price.evidence,"price_analysis",index,errors,{allowInsufficient:price.conclusion});
  requireText(content.conclusion,"content_signal.conclusion",errors);requireEvidence(content.evidence,"content_signal",index,errors,{allowInsufficient:content.conclusion});
  const movers=requireArray(output.competitor_movers,"competitor_movers",errors).map((row,i)=>normalizePriorityClaim(row,`competitor_movers[${i}]`,index,errors));
  const cross=requireArray(output.cross_country_signal,"cross_country_signal",errors).map((row,i)=>normalizeClaim(row,`cross_country_signal[${i}]`,index,errors));
  const opportunities=requireArray(output.opportunities,"opportunities",errors).map((row,i)=>normalizeClaim(row,`opportunities[${i}]`,index,errors));
  const risks=requireArray(output.risks,"risks",errors).map((row,i)=>normalizeClaim(row,`risks[${i}]`,index,errors));
  const gaps=requireArray(output.data_gaps,"data_gaps",errors),actions=requireArray(output.actions,"actions",errors).map((row,i)=>normalizeAction(row,`actions[${i}]`,index,errors));
  if(actions.length>5)errors.push("actions 最多 5 项");
  return {...output,market_status:{...market,evidence:evidenceRefs(market.evidence)},competitor_movers:movers,price_analysis:{...price,evidence:evidenceRefs(price.evidence)},content_signal:{...content,evidence:evidenceRefs(content.evidence)},cross_country_signal:cross,opportunities,risks,data_gaps:gaps,actions};
}
function normalizeShopOutput(output,index,errors){
  requireText(output.target_product,"target_product",errors);requireText(output.target_market,"target_market",errors);
  const status=requireObject(output.monitor_status,"monitor_status",errors),summary=requireObject(output.market_store_summary,"market_store_summary",errors);
  requireText(status.conclusion,"monitor_status.conclusion",errors);requireText(status.confidence,"monitor_status.confidence",errors);requireEvidence(status.evidence,"monitor_status",index,errors,{allowInsufficient:status.conclusion});
  const stores=requireArray(output.priority_stores,"priority_stores",errors).map((row,i)=>normalizePriorityClaim(row,`priority_stores[${i}]`,index,errors));
  const growth=requireArray(output.growth_signals,"growth_signals",errors).map((row,i)=>normalizeClaim(row,`growth_signals[${i}]`,index,errors));
  const activity=requireArray(output.activity_signals,"activity_signals",errors).map((row,i)=>normalizeClaim(row,`activity_signals[${i}]`,index,errors));
  const cross=requireArray(output.cross_country_signals,"cross_country_signals",errors).map((row,i)=>normalizeClaim(row,`cross_country_signals[${i}]`,index,errors));
  const warnings=requireArray(output.data_quality_warnings,"data_quality_warnings",errors),gaps=requireArray(output.data_gaps,"data_gaps",errors),actions=requireArray(output.actions,"actions",errors).map((row,i)=>normalizeAction(row,`actions[${i}]`,index,errors));
  if(actions.length>5)errors.push("actions 最多 5 项");
  return {...output,monitor_status:{...status,evidence:evidenceRefs(status.evidence)},market_store_summary:summary,priority_stores:stores,growth_signals:growth,activity_signals:activity,cross_country_signals:cross,data_quality_warnings:warnings,data_gaps:gaps,actions};
}

function validateNestedEvidence(value,label,index,errors){
  if(!value||typeof value!=="object")return;
  if(Array.isArray(value)){value.forEach((item,position)=>validateNestedEvidence(item,`${label}[${position}]`,index,errors));return;}
  if(Object.hasOwn(value,"evidence"))requireEvidence(value.evidence,label,index,errors,{allowInsufficient:text(value.conclusion||value.reason||value.summary)});
  for(const [key,item] of Object.entries(value))if(key!=="evidence")validateNestedEvidence(item,`${label}.${key}`,index,errors);
}
function normalizeSnapshotScreeningOutput(output,index,errors){
  requireText(output.target_product,"target_product",errors);requireText(output.target_market,"target_market",errors);
  const productOverview=requireObject(output.product_overview,"product_overview",errors);
  const competitorMonitoring=normalizeCompetitorOutput(requireObject(output.competitor_monitoring,"competitor_monitoring",errors),index,errors);
  const competitorShopMonitoring=normalizeShopOutput(requireObject(output.competitor_shop_monitoring,"competitor_shop_monitoring",errors),index,errors);
  const conclusion=normalizeClaim(output.screening_conclusion,"screening_conclusion",index,errors);
  const market=normalizeClaim(output.market_and_competition,"market_and_competition",index,errors);
  const joint=requireArray(output.product_and_shop_joint_signals,"product_and_shop_joint_signals",errors);
  const products=requireArray(output.priority_products,"priority_products",errors).map((row,i)=>{
    const item=normalizePriorityClaim(row,`priority_products[${i}]`,index,errors);
    requireText(item.product_id,`priority_products[${i}].product_id`,errors);requireText(item.why_priority,`priority_products[${i}].why_priority`,errors);return item;
  });
  const shops=requireArray(output.priority_shops,"priority_shops",errors).map((row,i)=>{
    const item=normalizePriorityClaim(row,`priority_shops[${i}]`,index,errors);
    requireText(item.shop_id,`priority_shops[${i}].shop_id`,errors);requireText(item.why_priority,`priority_shops[${i}].why_priority`,errors);return item;
  });
  const continueMonitoring=requireObject(output.continue_monitoring,"continue_monitoring",errors),content=requireObject(output.content_and_creator_signals,"content_and_creator_signals",errors);
  const opportunities=requireArray(output.opportunities,"opportunities",errors),risks=requireArray(output.risks,"risks",errors),gaps=requireArray(output.data_gaps,"data_gaps",errors),actions=requireArray(output.actions,"actions",errors).map((row,i)=>normalizeAction(row,`actions[${i}]`,index,errors));
  if(actions.length>8)errors.push("actions 最多 8 项");
  [joint,continueMonitoring,content,opportunities,risks].forEach((value,i)=>validateNestedEvidence(value,["product_and_shop_joint_signals","continue_monitoring","content_and_creator_signals","opportunities","risks"][i],index,errors));
  return {...output,product_overview:productOverview,competitor_monitoring:competitorMonitoring,competitor_shop_monitoring:competitorShopMonitoring,screening_conclusion:conclusion,market_and_competition:market,product_and_shop_joint_signals:joint,priority_products:products,priority_shops:shops,continue_monitoring:continueMonitoring,content_and_creator_signals:content,opportunities,risks,data_gaps:gaps,actions};
}
function normalizePriorityDetailOutput(output,index,errors){
  // Natural-language reports are displayed verbatim. Identity, prompt version
  // and input fingerprint remain checked by the outer validation boundary.
  if(text(output.raw_report))return {...output,raw_report:text(output.raw_report)};
  requireText(output.target_product,"target_product",errors);requireText(output.target_market,"target_market",errors);
  const conclusion=normalizeClaim(output.executive_conclusion,"executive_conclusion",index,errors);
  const requiredArrays=["stage_one_validation","priority_product_findings","priority_shop_findings","replicable_patterns","non_replicable_factors","opportunities","risks","validation_hypotheses","data_gaps"];
  const requiredObjects=["product_portfolio_analysis","sku_and_price_analysis","video_analysis","creator_analysis","live_analysis","review_and_user_insights"];
  const normalized={...output,executive_conclusion:conclusion};
  for(const field of requiredArrays)normalized[field]=requireArray(output[field],field,errors);
  for(const field of requiredObjects)normalized[field]=requireObject(output[field],field,errors);
  normalized.action_plan=requireArray(output.action_plan,"action_plan",errors);
  if(normalized.action_plan.length>10)errors.push("action_plan 最多 10 项");
  for(const field of [...requiredArrays.filter(field=>field!=="data_gaps"),...requiredObjects,"action_plan"])validateNestedEvidence(normalized[field],field,index,errors);
  return normalized;
}

function validateAgainstPrompt(monitor={},module,analysis={},savedInput=null,promptSpec=null){
  const spec=promptSpec||getCodexMonitoringPrompt(module),current=savedInput||buildCodexMonitoringAnalysisInput(monitor,module),expectedInputFingerprint=stableHash(current),errors=[];
  let input=current,compatibility=null;
  if(!savedInput&&isSnapshotComparisonModule(module)&&text(analysis.raw_report)&&text(analysis.inputFingerprint)!==expectedInputFingerprint){
    const saved=monitor.codexModuleAnalysisInputs?.[module]||recoverComparisonInputArchive(analysis,chatGptWebAnalysisJobsDir);
    if(saved?.input&&saved.reportHash===sha256(text(analysis.raw_report))&&stableHash(saved.input)===text(analysis.inputFingerprint)){
      const original=stableValue(saved.input),proof=compareIdentityNavigationEnrichment(original,current);
      if(proof){
        input=original;
        compatibility={status:"compatible",...proof,originalInputFingerprint:text(analysis.inputFingerprint),currentInputFingerprint:expectedInputFingerprint,reportHash:saved.reportHash,archiveSource:saved.source||"monitor_input_archive",...(saved.jobId?{archiveJobId:saved.jobId}:{})};
      }
    }
  }
  const validatedInputFingerprint=stableHash(input);
  const authorIsAccepted=text(analysis?.author).toLowerCase()===MONITORING_ANALYSIS_AI_AUTHOR;
  if(!analysis||typeof analysis!=="object")errors.push("AI 分析不存在");
  if(text(analysis.schemaVersion)!==CODEX_MONITORING_ANALYSIS_SCHEMA)errors.push(`schemaVersion 必须为 ${CODEX_MONITORING_ANALYSIS_SCHEMA}`);
  if(text(analysis.status)!=="completed")errors.push("status 必须为 completed");
  if(!authorIsAccepted)errors.push(`author 必须为 ${MONITORING_ANALYSIS_AI_AUTHOR}`);
  if(text(analysis.module)!==module)errors.push("module 与目标模块不一致");
  if(text(analysis.monitorId)!==text(monitor.id))errors.push("monitorId 与商品档案不一致");
  const generatedAt=requireText(analysis.generatedAt,"generatedAt",errors);
  if(generatedAt&&!Number.isFinite(Date.parse(generatedAt)))errors.push("generatedAt 必须是有效时间");
  if(text(analysis.promptId)!==spec.promptId||text(analysis.promptVersion)!==spec.promptVersion||text(analysis.promptHash)!==spec.promptHash)errors.push("提示词 ID、版本或哈希已失效");
  if(!/^[a-f\d]{64}$/i.test(text(analysis.inputFingerprint))||text(analysis.inputFingerprint)!==validatedInputFingerprint)errors.push("inputFingerprint 已失效，建档、监控对象或官方 XLSX 数据已变化");
  // Native reports do not contain machine evidence arrays. Preserve their text;
  // only verified selected IDs may become actionable detail-export targets.
  let narrative=null;
  if(text(analysis.raw_report)){
    let reportParts;
    try { reportParts=validateAnalysisReportBundle(analysis.raw_report,Boolean(spec.outputContract?.instruction?.includes('full-and-brief.v1'))); }
    catch(error) { errors.push(error.message); }
    errors.push(...reportEvidenceLinkage(reportParts,input.evidenceIndex).errors);
    if(module!=="priority_detail_synthesis"&&analysis.projectionVersion!==1)errors.push("报告展示适配需更新；复用已保存原文，不重新生成分析");
    if(module==="competitor_shop_monitoring"&&["1.4","1.5","1.6"].includes(analysis.promptVersion)&&analysis.promptHash===spec.promptHash)errors.push(...validateShopActivityReport(reportParts?.brief||analysis.raw_report,input,analysis.promptVersion));
    narrative=structuredClone(analysis);
    const products=new Set(input.competitorProducts.map(row=>row.productId)),shops=new Set(input.competitorShops.map(row=>row.shopId));
    const clean=block=>{
      if(!block||typeof block!=="object")return;
      for(const key of ['priority_products','competitor_movers'])if(Array.isArray(block[key]))block[key]=block[key].filter(row=>products.has(text(row.product_id)));
      for(const key of ['priority_shops','priority_stores'])if(Array.isArray(block[key]))block[key]=block[key].filter(row=>shops.has(text(row.shop_id)));
    };
    clean(narrative);clean(narrative.competitor_monitoring);clean(narrative.competitor_shop_monitoring);
  }
  const normalized=narrative||(module==="competitor_monitoring"?normalizeCompetitorOutput(analysis,input.evidenceIndex,errors)
    :module==="competitor_shop_monitoring"?normalizeShopOutput(analysis,input.evidenceIndex,errors)
    :module==="snapshot_screening"?normalizeSnapshotScreeningOutput(analysis,input.evidenceIndex,errors)
    :normalizePriorityDetailOutput(analysis,input.evidenceIndex,errors));
  return {status:errors.length?"invalidated":"completed",author:authorIsAccepted?MONITORING_ANALYSIS_AI_AUTHOR:null,errors,expectedInputFingerprint,...(!errors.length&&compatibility?{inputCompatibility:compatibility}:{}),promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,input,analysis:errors.length?null:{...normalized,schemaVersion:CODEX_MONITORING_ANALYSIS_SCHEMA,status:"completed",author:MONITORING_ANALYSIS_AI_AUTHOR,module,monitorId:text(monitor.id),promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,inputFingerprint:validatedInputFingerprint,generatedAt}};
}

// Every write/collection gate keeps requiring the active prompt. Historical
// prompts are accepted only by the separate read-only presentation path below.
export function validateCodexMonitoringAnalysis(monitor={},module,analysis={},savedInput=null){
  return validateAgainstPrompt(monitor,module,analysis,savedInput);
}

const HISTORICAL_PRESENTATION_PROMPTS=Object.freeze({
  snapshot_screening:{prefix:"monitoring-snapshot-screening",versions:["3.2","3.3","3.4","3.5","3.6"]},
  priority_detail_synthesis:{prefix:"priority-detail-synthesis",versions:["2.5","2.6","2.7","2.8","2.9"]},
  competitor_monitoring:{prefix:"competitor-monitoring",versions:["1.3","1.4","1.5","1.6","1.7"]},
  competitor_shop_monitoring:{prefix:"competitor-shop-monitoring",versions:["1.3","1.4","1.5"]},
});
function presentationPrompt(module,analysis){
  const active=getCodexMonitoringPrompt(module);
  if(text(analysis.promptId)!==active.promptId)return null;
  if(analysis.promptVersion===active.promptVersion&&analysis.promptHash===active.promptHash)return active;
  const history=HISTORICAL_PRESENTATION_PROMPTS[module];
  if(!history?.versions.includes(analysis.promptVersion))return null;
  try{
    const content=promptContent(`${history.prefix}.v${analysis.promptVersion}.md`),promptHash=sha256(content);
    return promptHash===analysis.promptHash?{...active,promptVersion:analysis.promptVersion,promptHash,sourceHash:promptHash,content,prompt:content,outputContract:null}:null;
  }catch{return null;}
}
function inputWithOriginalPrompt(current,original){
  return stableValue({...current,...Object.fromEntries(["promptId","promptVersion","promptHash"].map(key=>[key,original[key]]))});
}

export function operatorPresentationForAnalysis(monitor,module,analysis,currentInput=null){
  if(!text(analysis?.raw_report))return null;
  const current=currentInput||buildCodexMonitoringAnalysisInput(monitor,module),active=getCodexMonitoringPrompt(module),spec=presentationPrompt(module,analysis);
  const promptCurrent=Boolean(spec&&spec.promptHash===active.promptHash);
  const unavailable=reason=>buildOperatorReportPresentation({analysis,promptCurrent,validation:{status:"unverified",reason}});
  if(!spec)return unavailable("原提示词版本无法核验");
  let receipt=monitor.codexModuleAnalysisInputs?.[module]||recoverMonitoringInputArchive(analysis,chatGptWebAnalysisJobsDir);
  // A byte-equivalent reconstruction is also a full original-input proof; no
  // fields other than the known prompt header are excluded from this hash.
  if(!receipt){
    const reconstructed=inputWithOriginalPrompt(current,analysis);
    if(stableHash(reconstructed)===analysis.inputFingerprint)receipt={input:reconstructed,reportHash:sha256(text(analysis.raw_report)),source:"strict_input_reconstruction"};
  }
  if(!receipt?.input||receipt.reportHash!==sha256(text(analysis.raw_report))||stableHash(receipt.input)!==analysis.inputFingerprint)return unavailable("缺少可核验的原分析输入");
  const original=stableValue(receipt.input);
  if(original.module!==module||original.monitorId!==monitor.id||["promptId","promptVersion","promptHash"].some(key=>original[key]!==analysis[key]))return unavailable("原输入身份不匹配");
  if(!Array.isArray(original.competitorProducts)||!Array.isArray(original.competitorShops)||!original.evidenceIndex||typeof original.evidenceIndex!=="object")return unavailable("原输入结构无法核验");
  const originalValidation=validateAgainstPrompt(monitor,module,analysis,original,spec);
  if(originalValidation.status!=="completed")return unavailable("原分析未通过展示校验");
  const currentUnderOriginalPrompt=inputWithOriginalPrompt(current,original);
  const sameData=stableHash(currentUnderOriginalPrompt)===stableHash(original)||Boolean(compareIdentityNavigationEnrichment(original,currentUnderOriginalPrompt));
  return buildOperatorReportPresentation({analysis,input:original,displayEligible:true,current:sameData,promptCurrent,
    validation:{status:sameData?(promptCurrent?"current":"same_data_previous_prompt"):"historical",reason:sameData?(promptCurrent?"原分析数据仍适用":"数据未变，保留原版本分析"):"数据已变化，仅供历史参考"}});
}

export function codexMonitoringAnalysisState(monitor={},module){
  const existing=monitor.codexModuleAnalyses?.[module];
  if(!existing){
    const spec=getCodexMonitoringPrompt(module),input=buildCodexMonitoringAnalysisInput(monitor,module);
    return {status:"awaiting_ai",author:null,module,promptId:spec.promptId,promptVersion:spec.promptVersion,promptHash:spec.promptHash,expectedInputFingerprint:stableHash(input),errors:[],dataGaps:input.dataGaps};
  }
  const saved=monitor.codexModuleAnalysisInputs?.[module],current=buildCodexMonitoringAnalysisInput(monitor,module);
  const anchored=module==="snapshot_screening"&&saved?.input&&saved.reportHash===sha256(text(existing.raw_report))&&saved.scopeHash===screeningScopeHash(current)&&stableHash(saved.input)===text(existing.inputFingerprint);
  const validation=validateCodexMonitoringAnalysis(monitor,module,existing,anchored?saved.input:null);
  const operatorPresentation=operatorPresentationForAnalysis(monitor,module,existing,current);
  return {status:validation.status,author:validation.author,module,promptId:validation.promptId,promptVersion:validation.promptVersion,promptHash:validation.promptHash,expectedInputFingerprint:validation.expectedInputFingerprint,inputFingerprint:text(existing.inputFingerprint),...(validation.inputCompatibility?{inputCompatibility:validation.inputCompatibility}:{}),...(operatorPresentation?{operatorPresentation}:{}),errors:validation.errors,dataGaps:validation.input.dataGaps};
}

function screeningScopeHash(input={}) {
  return stableHash({archive:input.archive,discovery:input.verifiedZhengheDiscoveryExport,objects:input.monitoredObjects});
}

export function anchorScreeningAnalysisInput(monitor,analysis,input) {
  // Keep the existing entry point used by both persistence paths. Comparison
  // briefs also need their original receipt; never re-stamp a prior report.
  if((!Object.values(CODEX_MONITORING_STAGE_MODULES).includes(analysis.module)&&!isSnapshotComparisonModule(analysis.module))||!text(analysis.raw_report))return;
  if(stableHash(input)!==text(analysis.inputFingerprint))throw new Error("分析输入归档指纹不匹配");
  monitor.codexModuleAnalysisInputs={...(monitor.codexModuleAnalysisInputs||{}),[analysis.module]:{input:structuredClone(input),reportHash:sha256(text(analysis.raw_report)),...(analysis.module==="snapshot_screening"?{scopeHash:screeningScopeHash(input)}:{source:"monitor_input_archive"})}};
}

export function refreshCodexMonitoringAnalysisStates(monitor={}){
  monitor.codexModuleAnalyses=monitor.codexModuleAnalyses&&typeof monitor.codexModuleAnalyses==="object"?monitor.codexModuleAnalyses:{};
  monitor.codexModuleAnalysisStates=Object.fromEntries([...Object.values(CODEX_MONITORING_MODULES),...Object.values(CODEX_MONITORING_STAGE_MODULES)].map(module=>[module,codexMonitoringAnalysisState(monitor,module)]));
  return monitor.codexModuleAnalysisStates;
}
