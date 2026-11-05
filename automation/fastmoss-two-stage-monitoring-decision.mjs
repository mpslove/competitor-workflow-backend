import { createHash } from "node:crypto";
import { excludeInheritedFastMossMetrics } from "./fastmoss-metric-provenance.mjs";

export const FASTMOSS_TWO_STAGE_DECISION_SCHEMA="fastmoss-two-stage-monitoring-decision.v1";
export const FASTMOSS_TWO_STAGE_MISSING="未采集";
export const FASTMOSS_DETAIL_VERIFICATION_MANIFEST_SCHEMA="fastmoss-official-detail-verification-manifest.v1";
export const ZHENGHE_DETAIL_RESEARCH_SCHEMA="zhenghe-official-detail-research.v1";

const PRODUCT_SOURCE_TYPE="fastmoss_product_search_workbook";
const PRODUCT_COLLECTION_MODE="fastmoss_workbook_export";
const SHOP_SOURCE_TYPE="fastmoss_shop_detail_workbook";
const SHOP_COLLECTION_MODE="fastmoss_shop_workbook_export";
const PRODUCT_DETAIL_SOURCE_TYPE="fastmoss_product_detail_workbook";
const PRODUCT_VERSION=/^([a-f\d]{64})\|fastmoss-official-export-v1$/i;
const SHOP_VERSION=/^(?:([a-f\d]{64})\|fastmoss-shop-official-export-v1|fastmoss-shop-official-export-v1\|([a-f\d]{64}))$/i;
const PRODUCT_DETAIL_VERSION=/^(?:([a-f\d]{64})\|fastmoss-product-detail-official-export-v1|fastmoss-product-detail-official-export-v1\|([a-f\d]{64}))$/i;
const SNAPSHOT_SOURCE_TYPE="fastmoss_selected_object_snapshot";
const SNAPSHOT_COLLECTION_MODE="fastmoss_lightweight_snapshot";
const SNAPSHOT_VERSION=/^([a-f\d]{64})\|fastmoss-selected-object-snapshot-v1$/i;
const SNAPSHOT_LABELS=Object.freeze({
  product:Object.freeze({priceValue:["价格：","价格"],totalSales:["总销量"],gmvValue:["总GMV"],relatedVideos:["视频数量"],relatedCreators:["带货达人数"],relatedLives:["带货直播数"],reviewCount:["评论数：","评论数"]}),
  shop:Object.freeze({sales:["总销量"],gmvValue:["总销售额"],productCount:["在售商品数"],relatedVideos:["带货视频数"],relatedCreators:["带货达人数"],relatedLives:["带货直播数"]}),
});
const VOLATILE_KEYS=new Set(["generatedAt","updatedAt","evaluatedAt","verifiedAt","renderedAt","receivedAt"]);
const STRUCTURAL_FIELDS=new Set(["productCount","relatedVideos","relatedCreators","relatedLives","newProducts","newVideos","newCreators","newLives"]);
const ARCHIVE_PRODUCT_FIELDS=[
  "name","category","brand","keywords","description","coreFunction","productForm","materials","specifications",
  "usageScenarios","targetUsers","problemsSolved","substitutes","misleadingKeywords","currentPrice","plannedPrice",
  "currency","productUrl","imageUrl","imageFingerprint","imageHash",
];
const PRODUCT_ROW_FIELDS=[
  "productId","id","title","name","imageUrl","productUrl","category","market","marketCode","shop","shopName","shopId",
  "shopType","priceValue","priceUsd","priceRaw","currency","sales","sales7d","salesRaw","sales7dRaw","totalSales","totalSalesRaw","gmvValue",
  "gmvUsd","gmv7dValue","gmv7dUsd","gmvRaw","categoryRank","rank","rankType","rankScope","relatedCreators",
  "relatedVideos","relatedLives","newCreators","newVideos","newLives","snapshotPeriod","snapshotDateRange","batchId","taskId",
  "period","dateRange",
  "periodKey","schedulePeriodKey","collectionPeriodKey","businessDate",
  "source","sourceType","sourceVersion","collectionMode","collectedAt","capturedAt","missingFields","evidence","fieldReliability",
  "verifiedZeroFields",
];
const DETAIL_FACT_FIELDS=[
  "productId","shopId","name","title","market","marketCode","shopType","priceValue","priceUsd","priceRaw","currency","sales",
  "sales7d","salesRaw","gmvValue","gmvUsd","gmv7dValue","gmv7dUsd","gmvRaw","gmvCurrency","comparisonCurrency","categoryRank","rank","productCount",
  "relatedCreators","relatedVideos","relatedLives","newProducts","newProductCount","newCreators","newVideos","newLives","rating",
  "reviewCount","listedAt","missingFields","fieldReliability",
];
const SHOP_ROW_FIELDS=[...DETAIL_FACT_FIELDS,"sourceShopId","id","shopId","name","logoUrl","shopUrl","market","marketCode","shopType","operationMode","salesRaw","gmvRaw","followers","followersRaw","snapshotPeriod","snapshotDateRange","period","dateRange","periodKey","schedulePeriodKey","collectionPeriodKey","businessDate","source","sourceType","sourceVersion","collectionMode","collectedAt","capturedAt","batchId","taskId","missingFields","evidence","fieldReliability","verifiedZeroFields"];

const text=value=>String(value??"").trim();
const unique=values=>[...new Set((values||[]).map(text).filter(Boolean))];
const clamp=(value,min=0,max=100)=>Math.max(min,Math.min(max,value));
const round=(value,digits=2)=>Number(Number(value).toFixed(digits));
const hash=value=>createHash("sha256").update(String(value)).digest("hex");
const display=value=>value===null||value===undefined||value===""?FASTMOSS_TWO_STAGE_MISSING:value;

function stableValue(value,key=""){
  if(VOLATILE_KEYS.has(key))return undefined;
  if(Array.isArray(value))return value.map(item=>stableValue(item)).filter(item=>item!==undefined);
  if(value&&typeof value==="object")return Object.fromEntries(Object.keys(value).sort().flatMap(childKey=>{
    const child=stableValue(value[childKey],childKey);
    return child===undefined?[]:[[childKey,child]];
  }));
  return value;
}

function stableHash(value){return hash(JSON.stringify(stableValue(value)));}
function pick(row={},fields=[]){
  return Object.fromEntries(fields.flatMap(field=>Object.hasOwn(row||{},field)?[[field,stableValue(row[field],field)]]:[]));
}
function sanitizedFastMossSnapshot(row={},type="product"){
  row=excludeInheritedFastMossMetrics(row,type);
  if(text(row.collectionMode)!==SNAPSHOT_COLLECTION_MODE)return row;
  const observations=Array.isArray(row.evidence?.observations)?row.evidence.observations:[];
  // Early snapshots did not always retain observations. Keep those records visible,
  // but only quarantine snapshots that contain positive proof of the legacy broad-DOM extractor.
  if(!observations.length)return row;
  const specs=SNAPSHOT_LABELS[type]||SNAPSHOT_LABELS.product,invalidFields=[];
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
function number(value){
  if(value===null||value===undefined||value==="")return null;
  if(typeof value==="string"&&!/^-?[\d,.]+(?:e[+-]?\d+)?$/i.test(value.trim()))return null;
  const parsed=Number(String(value).replaceAll(",",""));
  return Number.isFinite(parsed)?parsed:null;
}
function shopId(row={}){return text(row.shopId||row.sourceShopId||row.id||row.shop||row.shopName);}
function batchHash(row={}){
  const version=text(row.sourceVersion),match=PRODUCT_VERSION.exec(version)||SHOP_VERSION.exec(version)||PRODUCT_DETAIL_VERSION.exec(version)||SNAPSHOT_VERSION.exec(version);
  return text(row.evidence?.snapshotHash||row.evidence?.fileHash||row.snapshotHash||row.fileHash||match?.[1]||match?.[2]).toLowerCase();
}
function capturedAt(row={}){return text(row.capturedAt||row.collectedAt);}
function batchKey(row={}){
  if(!row)return "";
  const taskId=text(row.taskId),batchId=text(row.batchId),explicitPeriodKey=text(row.periodKey||row.schedulePeriodKey||row.collectionPeriodKey||row.businessDate);
  const periodKey=explicitPeriodKey||(!taskId&&!batchId?capturedAt(row).slice(0,10):"");
  if(taskId||batchId||periodKey)return `identity:${stableHash({taskId,batchId,periodKey})}`;
  return batchHash(row)||text(row.sourceVersion);
}
function sortHistory(rows=[]){
  return [...rows].sort((a,b)=>capturedAt(a).localeCompare(capturedAt(b))||batchKey(a).localeCompare(batchKey(b)));
}
function dedupeHistory(rows=[]){
  const seen=new Set();
  return sortHistory(rows).filter(row=>{const key=batchKey(row);if(!key||seen.has(key))return false;seen.add(key);return true;});
}

const MARKET_ALIASES=Object.freeze({
  US:"US",USA:"US","UNITED STATES":"US",美国:"US",ID:"ID",INDONESIA:"ID",印尼:"ID",印度尼西亚:"ID",
  UK:"UK",GB:"UK","UNITED KINGDOM":"UK",英国:"UK",PH:"PH",PHILIPPINES:"PH",菲律宾:"PH",TH:"TH",THAILAND:"TH",泰国:"TH",
  MY:"MY",MALAYSIA:"MY",马来西亚:"MY",VN:"VN",VIETNAM:"VN",越南:"VN",SG:"SG",SINGAPORE:"SG",新加坡:"SG",
  MX:"MX",MEXICO:"MX",墨西哥:"MX",BR:"BR",BRAZIL:"BR",巴西:"BR",JP:"JP",JAPAN:"JP",日本:"JP",
  GLOBAL:"GLOBAL",全球:"GLOBAL",全部:"GLOBAL",
});
function marketOf(row={}){
  const raw=text(row.marketCode||row.market||row.sourceMarket).toUpperCase();
  return MARKET_ALIASES[raw]||raw;
}
function normalizedRealMarkets(values=[]){
  return unique(values).map(value=>MARKET_ALIASES[value.toUpperCase()]||value.toUpperCase()).filter(value=>value&&value!=="GLOBAL"&&value!==FASTMOSS_TWO_STAGE_MISSING).sort();
}
function selectedZhengheCandidateMarketsOf(monitor={},productId=""){
  if(text(monitor.discoveryProvider)!=="zhenghe")return [];
  return normalizedRealMarkets((monitor.candidateProducts||[]).filter(candidate=>exactObjectId(candidate,"product")===text(productId)).map(candidate=>marketOf(candidate)));
}
function currentFastMossMarketsOf(rows=[]){
  const official=sortHistory((rows||[]).filter(row=>isFastMossOfficialProductXlsxRow(row)&&marketOf(row)&&marketOf(row)!=="GLOBAL"));
  if(!official.length)return [];
  const current=official.at(-1),currentIdentity=batchKey(current);
  return normalizedRealMarkets(official.filter(row=>batchKey(row)===currentIdentity).map(row=>marketOf(row)));
}
function selectedMarketsOf(monitor={},productId="",rows=[]){
  const candidateMarkets=selectedZhengheCandidateMarketsOf(monitor,productId),currentMarkets=currentFastMossMarketsOf(rows);
  // 建档目标市场用于最终经营判断，但人工选择的竞品可以来自其他参考市场。
  // 混合流程中，郑和候选行的对象市场才是该商品跨平台匹配的权威口径。
  if(candidateMarkets.length&&currentMarkets.length){
    const currentSet=new Set(currentMarkets),intersection=candidateMarkets.filter(market=>currentSet.has(market));
    // 郑和已选候选是跨平台身份映射的权威市场。当前 FastMoss 行若与其冲突，
    // 继续保留郑和市场并排除冲突行，不能把同一商品跨市场拼成相邻批次。
    return intersection.length?intersection:candidateMarkets;
  }
  if(candidateMarkets.length)return candidateMarkets;
  if(currentMarkets.length)return currentMarkets;
  const target=targetMarketOf(monitor);
  if(target!=="GLOBAL"&&target!==FASTMOSS_TWO_STAGE_MISSING)return [target];
  return normalizedRealMarkets(monitor.markets);
}
function exactSelectedMarket(monitor={},row={},productId="",rows=[]){
  if(!text(monitor.monitoringProvider))return true;
  const market=marketOf(row),selected=selectedMarketsOf(monitor,productId,rows);
  // 人工选择的监控对象允许跨市场；应按该对象自己的市场匹配快照，
  // 不能再次强制套用商品档案的单一目标市场。
  return Boolean(market&&selected.includes(market));
}
function targetMarketOf(monitor={}){
  const raw=text(monitor.market||monitor.markets?.[0]).toUpperCase();
  return MARKET_ALIASES[raw]||raw||FASTMOSS_TWO_STAGE_MISSING;
}
function currencyFromRaw(raw=""){
  const value=text(raw).replaceAll(" ","");
  if(/^RM/i.test(value))return "MYR";
  if(/^Rp/i.test(value))return "IDR";
  if(/^R\$/i.test(value))return "BRL";
  if(/^S\$/i.test(value))return "SGD";
  if(/^US\$/i.test(value))return "USD";
  if(/^₱/.test(value))return "PHP";
  if(/^฿/.test(value))return "THB";
  if(/^₫/.test(value)||/đ/i.test(value))return "VND";
  if(/^£/.test(value))return "GBP";
  if(/^€/.test(value))return "EUR";
  if(/^\$/.test(value))return "USD";
  return "";
}
function currencyFor(row={},field=""){
  if(/Usd$/i.test(field))return "USD";
  if(/price/i.test(field))return currencyFromRaw(row.priceRaw)||text(row.currency).toUpperCase();
  return text(row.comparisonCurrency||row.gmvCurrency||row.currency).toUpperCase()||currencyFromRaw(/price/i.test(field)?row.priceRaw:row.gmvRaw);
}
function parsedDateRange(value=""){
  const raw=text(value),dates=[...raw.matchAll(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/g)].map(match=>{
    const year=Number(match[1]),month=Number(match[2]),day=Number(match[3]),timestamp=Date.UTC(year,month-1,day),date=new Date(timestamp);
    return Number.isFinite(timestamp)&&date.getUTCFullYear()===year&&date.getUTCMonth()===month-1&&date.getUTCDate()===day?timestamp:null;
  }).filter(value=>value!==null);
  if(!raw)return null;
  if(dates.length<2)return {raw,valid:false,reason:"date_range_unparseable"};
  const [start,end]=dates;
  if(end<start)return {raw,valid:false,reason:"date_range_reversed"};
  const windowDays=Math.round((end-start)/86_400_000)+1;
  return {raw,valid:windowDays>0,windowDays,signature:`rolling_days:${windowDays}`,reason:windowDays>0?"":"date_range_invalid"};
}

function parsedPeriod(value=""){
  const raw=text(value);if(!raw)return null;
  const compact=raw.toLowerCase().replaceAll(" ","");
  const dayMatch=compact.match(/^(?:recent|last|near)?(\d+)(?:d|day|days)?$/i)||compact.match(/^(?:近|过去)(\d+)(?:天|日)$/);
  if(dayMatch){const windowDays=Number(dayMatch[1]);return {raw,valid:windowDays>0,windowDays,signature:`rolling_days:${windowDays}`,reason:windowDays>0?"":"period_invalid"};}
  if(["today","今日","今天"].includes(compact))return {raw,valid:true,windowDays:1,signature:"rolling_days:1"};
  return {raw,valid:true,windowDays:null,signature:`period_label:${compact}`};
}

function officialPeriodMetadata(row={}){
  if(text(row.periodMetadataError))return {valid:false,reason:text(row.periodMetadataError),period:FASTMOSS_TWO_STAGE_MISSING,dateRange:FASTMOSS_TWO_STAGE_MISSING,signature:""};
  const periodRaw=text(row.snapshotPeriod||row.period||row.evidence?.snapshotPeriod||row.evidence?.period);
  const dateRangeRaw=text(row.snapshotDateRange||row.dateRange||row.evidence?.snapshotDateRange||row.evidence?.dateRange);
  if(!periodRaw&&!dateRangeRaw)return {valid:false,reason:"period_metadata_missing",period:FASTMOSS_TWO_STAGE_MISSING,dateRange:FASTMOSS_TWO_STAGE_MISSING,signature:""};
  const period=parsedPeriod(periodRaw),dateRange=parsedDateRange(dateRangeRaw);
  if(period&&!period.valid)return {valid:false,reason:period.reason,period:periodRaw,dateRange:display(dateRangeRaw),signature:""};
  if(dateRange&&!dateRange.valid)return {valid:false,reason:dateRange.reason,period:display(periodRaw),dateRange:dateRangeRaw,signature:""};
  if(period?.windowDays&&dateRange?.windowDays&&period.windowDays!==dateRange.windowDays){
    return {valid:false,reason:"period_date_range_inconsistent",period:periodRaw,dateRange:dateRangeRaw,periodDays:period.windowDays,dateRangeDays:dateRange.windowDays,signature:""};
  }
  const signature=period?.signature||dateRange?.signature||"";
  return {valid:Boolean(signature),reason:signature?"":"period_metadata_invalid",period:display(periodRaw),dateRange:display(dateRangeRaw),windowDays:period?.windowDays||dateRange?.windowDays||undefined,signature};
}

export function isFastMossOfficialProductXlsxRow(row={}){
  const snapshot=SNAPSHOT_VERSION.exec(text(row.sourceVersion));
  if(snapshot)return text(row.sourceType)===SNAPSHOT_SOURCE_TYPE&&text(row.collectionMode)===SNAPSHOT_COLLECTION_MODE&&batchHash(row)===snapshot[1].toLowerCase();
  const match=PRODUCT_VERSION.exec(text(row.sourceVersion));
  if(!match||text(row.sourceType)!==PRODUCT_SOURCE_TYPE||text(row.collectionMode)!==PRODUCT_COLLECTION_MODE)return false;
  const evidenceHash=text(row.evidence?.fileHash).toLowerCase();
  return Boolean(evidenceHash)&&evidenceHash===match[1].toLowerCase();
}

export function isFastMossOfficialShopXlsxRow(row={}){
  const snapshot=SNAPSHOT_VERSION.exec(text(row.sourceVersion));
  if(snapshot)return text(row.sourceType)===SNAPSHOT_SOURCE_TYPE&&text(row.collectionMode)===SNAPSHOT_COLLECTION_MODE&&batchHash(row)===snapshot[1].toLowerCase();
  const match=SHOP_VERSION.exec(text(row.sourceVersion));
  if(!match||text(row.sourceType)!==SHOP_SOURCE_TYPE||text(row.collectionMode)!==SHOP_COLLECTION_MODE)return false;
  const expected=text(match[1]||match[2]).toLowerCase(),evidenceHash=text(row.evidence?.fileHash).toLowerCase();
  return Boolean(evidenceHash)&&evidenceHash===expected;
}

function sourceEvidence(row={},ref=""){
  const periodMetadata=officialPeriodMetadata(row);
  return stableValue({
    ref,source:text(row.source)||"FastMoss 官网",sourceType:text(row.sourceType),collectionMode:text(row.collectionMode),
    sourceVersion:text(row.sourceVersion),evidenceHash:batchHash(row),batchId:text(row.batchId),taskId:text(row.taskId),collectedAt:capturedAt(row),
    periodMetadata,
    verificationManifest:row.verificationManifest,
  });
}

function selectedOfficialProductHistories(monitor={}){
  return Object.fromEntries(unique(monitor.monitoredProductIds).sort().map(id=>[
    id,(()=>{
      const rows=(monitor.productSnapshots?.[id]||[]).filter(row=>isFastMossOfficialProductXlsxRow(row)&&text(row.productId||row.id)===id);
      return dedupeHistory(rows.filter(row=>exactSelectedMarket(monitor,row,id,rows)).map(row=>sanitizedFastMossSnapshot(row,"product")).filter(row=>!row._legacyInvalidCapture&&hasSnapshotMetric(row,"product")).map(row=>pick(row,PRODUCT_ROW_FIELDS)));
    })(),
  ]));
}
function selectedMonitoringShopHistories(monitor={}){
  return Object.fromEntries(unique(monitor.monitoredShopIds).sort().map(id=>[
    id,dedupeHistory((monitor.shopSnapshots?.[id]||[]).filter(row=>text(row.sourceType)===SNAPSHOT_SOURCE_TYPE&&text(row.collectionMode)===SNAPSHOT_COLLECTION_MODE&&SNAPSHOT_VERSION.test(text(row.sourceVersion))&&shopId(row)===id).map(row=>sanitizedFastMossSnapshot(row,"shop")).filter(row=>!row._legacyInvalidCapture&&hasSnapshotMetric(row,"shop")).map(row=>pick(row,SHOP_ROW_FIELDS))),
  ]));
}
function hasSnapshotMetric(row={},type="product"){
  return Object.keys(SNAPSHOT_LABELS[type]||SNAPSHOT_LABELS.product).some(field=>number(row[field])!==null);
}
function fieldValue(row={},field,aliases=[]){
  // Page snapshots use the observed native amount, never inherited workbook USD aliases.
  if(text(row.collectionMode)===SNAPSHOT_COLLECTION_MODE&&field==="price")return {value:number(row.priceValue),key:"priceValue"};
  if(text(row.collectionMode)===SNAPSHOT_COLLECTION_MODE&&["gmv","gmv7d"].includes(field))return {value:number(row.gmvValue),key:"gmvValue"};
  for(const key of [field,...aliases]){const value=number(row[key]);if(value!==null)return {value,key};}
  return {value:null,key:""};
}
function fieldReliability(row={},field,value,{scope="entity",positiveBusiness=false}={}){
  const configuredEntry=row.fieldReliability?.[field];
  const configured=text(configuredEntry&&typeof configuredEntry==="object"?configuredEntry.status:configuredEntry).toLowerCase();
  const verifiedZero=(row.verifiedZeroFields||[]).map(text).includes(field)||["verified","reliable","source_zero"].includes(configured);
  if(value===null)return {status:"missing",usable:false,value:FASTMOSS_TWO_STAGE_MISSING,reason:`${field} 未采集`};
  if((row.missingFields||[]).map(text).some(item=>item===`${field}.partial`))return {status:"partial",usable:false,value:FASTMOSS_TWO_STAGE_MISSING,rawValue:value,reason:`${field} 仅部分已选对象有值，不能作为完整汇总参与评分`};
  if(STRUCTURAL_FIELDS.has(field)&&value===0&&positiveBusiness&&!verifiedZero){
    return {status:"unverified_zero",usable:false,value:FASTMOSS_TWO_STAGE_MISSING,rawValue:0,reason:`${field} 为 0，但销量或 GMV 为正；官网文件未证明该 0 是真实值`};
  }
  if(scope==="selected_product_proxy")return {status:"scope_limited",usable:true,value,reason:"仅代表已选竞品轻量快照的汇总，不代表店铺整体"};
  const snapshot=text(row.collectionMode)==="fastmoss_lightweight_snapshot";
  return {status:"reliable",usable:true,value,reason:value===0?(snapshot?"FastMoss 页面快照明确返回 0":"官网 XLSX 明确返回 0"):(snapshot?"来自 FastMoss 已选对象轻量快照":"来自 FastMoss 官方 XLSX")};
}

const PRODUCT_METRICS=Object.freeze([
  // FastMoss 商品详情页当前展示的是“总销量”。轻量快照比较的是相邻时点的
  // 累计值增量；旧官方表若提供 sales7d/sales 仍可沿用同一变化口径。
  {field:"sales7d",aliases:["sales","totalSales"]},
  {field:"gmv7d",aliases:["gmv7dUsd","gmv7dValue","gmvUsd","gmvValue"],money:true,rawField:"gmvRaw"},
  {field:"price",aliases:["priceUsd","priceValue"],money:true,rawField:"priceRaw"},
  {field:"categoryRank",aliases:["categoryRank","rank"],rank:true},
  {field:"relatedVideos",aliases:[]},
  {field:"relatedCreators",aliases:[]},
  {field:"relatedLives",aliases:[]},
]);
const SHOP_METRICS=Object.freeze([
  {field:"sales",aliases:["sales7d"]},
  {field:"gmv",aliases:["gmvUsd","gmvValue","gmv7dUsd","gmv7dValue"],money:true,rawField:"gmvRaw"},
  {field:"productCount",aliases:[]},
  {field:"relatedVideos",aliases:[]},
  {field:"relatedCreators",aliases:[]},
  {field:"relatedLives",aliases:[]},
  {field:"newProducts",aliases:["newProductCount"]},
  {field:"newVideos",aliases:[]},
  {field:"newCreators",aliases:[]},
  {field:"newLives",aliases:[]},
]);

function compareRows(previous,current,metrics,{scope="entity"}={}){
  if(!current)return {state:"missing",reason:"尚无有效的 FastMoss 已选对象快照",changes:[],blockedComparisons:metrics.map(metric=>({field:metric.field,reason:"selected_snapshot_missing"}))};
  if(!previous)return {state:"baseline",reason:"首次基线不计算变化",changes:[],blockedComparisons:[]};
  const previousMarket=marketOf(previous),currentMarket=marketOf(current);
  if(!previousMarket||!currentMarket||previousMarket!==currentMarket){
    return {state:"not_comparable",reason:"相邻官方 XLSX 批次市场不同或市场未采集，禁止混比",changes:[],blockedComparisons:metrics.map(metric=>({field:metric.field,reason:"market_mismatch_or_missing"}))};
  }
  const previousPeriod=officialPeriodMetadata(previous),currentPeriod=officialPeriodMetadata(current);
  if(!previousPeriod.valid||!currentPeriod.valid){
    const reason=!previousPeriod.valid?previousPeriod.reason:currentPeriod.reason;
    return {state:"not_comparable",reason:"相邻官方 XLSX 批次缺少有效的实际周期/日期范围元数据，禁止使用档案默认值补位",periodMetadata:{previous:previousPeriod,current:currentPeriod},changes:[],blockedComparisons:metrics.map(metric=>({field:metric.field,reason}))};
  }
  if(previousPeriod.signature!==currentPeriod.signature){
    return {state:"not_comparable",reason:"相邻官方 XLSX 批次的实际统计周期不一致，禁止混比",periodMetadata:{previous:previousPeriod,current:currentPeriod},changes:[],blockedComparisons:metrics.map(metric=>({field:metric.field,reason:"period_mismatch"}))};
  }
  const changes=[],blockedComparisons=[];
  for(const metric of metrics){
    const before=fieldValue(previous,metric.field,metric.aliases),after=fieldValue(current,metric.field,metric.aliases);
    if(before.value===null||after.value===null){blockedComparisons.push({field:metric.field,reason:"missing_value"});continue;}
    const beforeCurrency=metric.money?currencyFor(previous,before.key):"",afterCurrency=metric.money?currencyFor(current,after.key):"";
    if(metric.money&&(!beforeCurrency||!afterCurrency||beforeCurrency!==afterCurrency)){
      blockedComparisons.push({field:metric.field,reason:"currency_mismatch_or_missing",beforeCurrency:display(beforeCurrency),afterCurrency:display(afterCurrency)});continue;
    }
    if(metric.rank){
      const beforeType=text(previous.rankType),afterType=text(current.rankType),beforeScope=text(previous.rankScope),afterScope=text(current.rankScope);
      if((beforeType||afterType)&&beforeType!==afterType||((beforeScope||afterScope)&&beforeScope!==afterScope)){
        blockedComparisons.push({field:metric.field,reason:"rank_scope_mismatch"});continue;
      }
    }
    const delta=after.value-before.value,rate=before.value===0?null:delta/Math.abs(before.value);
    changes.push({
      field:metric.field,before:before.value,after:after.value,delta,rate:rate===null?FASTMOSS_TWO_STAGE_MISSING:round(rate,4),
      direction:delta===0?"unchanged":metric.rank?(delta<0?"up":"down"):(delta>0?"up":"down"),currency:metric.money?beforeCurrency:undefined,
      scope,formula:rate===null?"after - before":"(after - before) / abs(before)",
    });
  }
  return {state:"comparable",reason:"同一已选对象、同市场、同统计周期；金额字段同时满足同币种",periodMetadata:{previous:previousPeriod,current:currentPeriod},changes,blockedComparisons};
}

function significantProductSignals(comparison={}){
  return comparison.changes.filter(change=>{
    if(change.field==="categoryRank")return Math.abs(change.delta)>=3;
    if(["relatedVideos","relatedCreators","relatedLives"].includes(change.field))return change.delta>0;
    return typeof change.rate==="number"&&Math.abs(change.rate)>=(["price"].includes(change.field)?.1:.2);
  }).map(change=>({field:change.field,direction:change.direction,delta:change.delta,rate:change.rate}));
}

function buildProductDecisions(monitor,productHistories,evidenceIndex){
  return Object.entries(productHistories).map(([id,history])=>{
    const current=history.at(-1)||null,previous=history.length>1?history.at(-2):null,prefix=`product.${encodeURIComponent(id)}`;
    if(current)evidenceIndex[`${prefix}.current`]=sourceEvidence(current,`${prefix}.current`);
    if(previous)evidenceIndex[`${prefix}.previous`]=sourceEvidence(previous,`${prefix}.previous`);
    const comparison=compareRows(previous,current,PRODUCT_METRICS);
    const signals=significantProductSignals(comparison);
    return stableValue({
      productId:id,title:display(current?.title||current?.name),shopId:display(current?shopId(current):""),market:display(current?marketOf(current):""),
      officialBatchCount:history.length,isBaseline:history.length===1,currentBatch:current?batchKey(current):FASTMOSS_TWO_STAGE_MISSING,
      comparison,signals,current:current?{
        sales7d:display(fieldValue(current,"sales7d",["sales","totalSales"]).value),salesScope:text(current.snapshotPeriod)==="current_total"?"相邻快照累计销量":"统计周期销量",gmv7d:display(fieldValue(current,"gmv7d",["gmv7dUsd","gmv7dValue","gmvUsd","gmvValue"]).value),
        gmvCurrency:display(currencyFor(current,fieldValue(current,"gmv7d",["gmv7dUsd","gmv7dValue","gmvUsd","gmvValue"]).key)),
        price:display(fieldValue(current,"price",["priceUsd","priceValue"]).value),priceCurrency:display(currencyFor(current,fieldValue(current,"price",["priceUsd","priceValue"]).key)),
        categoryRank:display(fieldValue(current,"categoryRank",["rank"]).value),relatedVideos:display(fieldValue(current,"relatedVideos").value),
        relatedCreators:display(fieldValue(current,"relatedCreators").value),relatedLives:display(fieldValue(current,"relatedLives").value),
      }:{sales7d:FASTMOSS_TWO_STAGE_MISSING,gmv7d:FASTMOSS_TWO_STAGE_MISSING,gmvCurrency:FASTMOSS_TWO_STAGE_MISSING,price:FASTMOSS_TWO_STAGE_MISSING,priceCurrency:FASTMOSS_TWO_STAGE_MISSING,categoryRank:FASTMOSS_TWO_STAGE_MISSING,relatedVideos:FASTMOSS_TWO_STAGE_MISSING,relatedCreators:FASTMOSS_TWO_STAGE_MISSING,relatedLives:FASTMOSS_TWO_STAGE_MISSING},
      evidenceRefs:[current?`${prefix}.current`:"",previous?`${prefix}.previous`:""].filter(Boolean),missingFields:current?unique(current.missingFields):["FastMoss 官方 XLSX 当前行"],
    });
  });
}

function aggregateProductProxyBatches(shopKey,productHistories,evidenceIndex){
  const batches=new Map();
  const expectedSelectedProductIds=unique(Object.entries(productHistories).flatMap(([selectedProductId,history])=>(history||[]).some(row=>shopId(row)===shopKey)?[selectedProductId]:[])).sort();
  for(const [selectedProductId,history] of Object.entries(productHistories))for(const row of history){
    if(shopId(row)!==shopKey)continue;
    const key=batchKey(row);if(!key)continue;
    const group=batches.get(key)||{key,rows:[],capturedAt:capturedAt(row)};group.rows.push({selectedProductId,row});
    if(capturedAt(row)>group.capturedAt)group.capturedAt=capturedAt(row);batches.set(key,group);
  }
  return [...batches.values()].sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt)||a.key.localeCompare(b.key)).map(group=>{
    const markets=unique(group.rows.map(({row})=>marketOf(row))),currencies=unique(group.rows.map(({row})=>currencyFor(row,fieldValue(row,"gmv7d",["gmv7dUsd","gmv7dValue","gmvUsd","gmvValue"]).key))),salesValues=group.rows.map(({row})=>fieldValue(row,"sales7d",["sales"]).value),gmvValues=group.rows.map(({row})=>fieldValue(row,"gmv7d",["gmv7dUsd","gmv7dValue","gmvUsd","gmvValue"]).value);
    const periodMetadata=group.rows.map(({row})=>officialPeriodMetadata(row)),periodSignatures=unique(periodMetadata.filter(item=>item.valid).map(item=>item.signature));
    const invalidPeriod=periodMetadata.find(item=>!item.valid),periodMetadataError=invalidPeriod?.reason||(periodSignatures.length!==1?"period_mismatch_within_batch":"");
    const snapshotPeriods=unique(group.rows.map(({row})=>text(row.snapshotPeriod||row.period||row.evidence?.snapshotPeriod||row.evidence?.period)));
    const snapshotDateRanges=unique(group.rows.map(({row})=>text(row.snapshotDateRange||row.dateRange||row.evidence?.snapshotDateRange||row.evidence?.dateRange)));
    const sum=values=>values.some(value=>value!==null)?values.reduce((total,value)=>total+(value??0),0):null;
    const aggregateField=field=>{const values=group.rows.map(({row})=>fieldValue(row,field).value);return {value:sum(values),partial:values.some(value=>value===null)};};
    const videos=aggregateField("relatedVideos"),creators=aggregateField("relatedCreators"),lives=aggregateField("relatedLives");
    const refs=group.rows.map(({selectedProductId,row})=>{
      const ref=`shop.${encodeURIComponent(shopKey)}.proxy.${encodeURIComponent(group.key)}.${encodeURIComponent(selectedProductId)}`;
      evidenceIndex[ref]=sourceEvidence(row,ref);return ref;
    });
    const returnedSelectedProductIds=unique(group.rows.map(row=>row.selectedProductId)).sort(),missingSelectedProductIds=expectedSelectedProductIds.filter(id=>!returnedSelectedProductIds.includes(id));
    return {
      shopId:shopKey,name:text(group.rows[0]?.row.shop||group.rows[0]?.row.shopName),market:markets.length===1?markets[0]:"",
      sales:sum(salesValues),gmvValue:currencies.length===1?sum(gmvValues):null,gmvCurrency:currencies.length===1?currencies[0]:"",
      relatedVideos:videos.value,relatedCreators:creators.value,relatedLives:lives.value,
      selectedProductCount:returnedSelectedProductIds.length,expectedSelectedProductIds,returnedSelectedProductIds,missingSelectedProductIds,coverageComplete:expectedSelectedProductIds.length>0&&!missingSelectedProductIds.length,sourceScope:"selected_product_proxy",
      snapshotPeriod:snapshotPeriods.length===1?snapshotPeriods[0]:"",snapshotDateRange:snapshotDateRanges.length===1?snapshotDateRanges[0]:"",periodMetadataError,
      source:"FastMoss 官网官方商品总表",sourceType:PRODUCT_SOURCE_TYPE,collectionMode:PRODUCT_COLLECTION_MODE,sourceVersion:group.rows[0].row.sourceVersion,
      evidence:{fileHash:batchHash(group.rows[0].row),periodMetadata},batchId:group.rows[0].row.batchId,taskId:group.rows[0].row.taskId,periodKey:group.rows[0].row.periodKey,businessDate:group.rows[0].row.businessDate,capturedAt:group.capturedAt,evidenceRefs:refs,
      missingFields:unique([...(markets.length===1?[]:["market"]),...(currencies.length===1?[]:["gmvCurrency"]),...(periodMetadataError?[`periodMetadata.${periodMetadataError}`]:[]),...(missingSelectedProductIds.length?["selectedProducts.partial"]:[]),...(salesValues.some(value=>value===null)?["sales.partial"]:[]),...(gmvValues.some(value=>value===null)?["gmv.partial"]:[]),...(videos.partial?["relatedVideos.partial"]:[]),...(creators.partial?["relatedCreators.partial"]:[]),...(lives.partial?["relatedLives.partial"]:[])]),
    };
  });
}

function compareShopRows(previous,current,metrics,options={}){
  if(options.scope!=="selected_product_proxy"||!previous||!current)return compareRows(previous,current,metrics,options);
  const expected=unique([...(previous.expectedSelectedProductIds||[]),...(current.expectedSelectedProductIds||[])]).sort(),before=unique(previous.returnedSelectedProductIds).sort(),after=unique(current.returnedSelectedProductIds).sort();
  const sameCoverage=before.length===after.length&&before.every((id,index)=>id===after[index]),previousComplete=expected.length>0&&expected.every(id=>before.includes(id)),currentComplete=expected.length>0&&expected.every(id=>after.includes(id));
  if(!sameCoverage||!previousComplete||!currentComplete){
    const detail={reason:"selected_product_coverage_mismatch",expectedSelectedProductIds:expected,previousReturnedProductIds:before,currentReturnedProductIds:after,previousMissingProductIds:expected.filter(id=>!before.includes(id)),currentMissingProductIds:expected.filter(id=>!after.includes(id))};
    return {state:"not_comparable",reason:"相邻官方 XLSX 批次的已选商品覆盖不一致或缺失，禁止用不完整商品汇总推断店铺变化",changes:[],blockedComparisons:metrics.map(metric=>({field:metric.field,...detail}))};
  }
  return compareRows(previous,current,metrics,options);
}

function percentile(value,values=[]){
  if(value===null)return null;
  const sorted=values.filter(item=>item!==null).sort((a,b)=>a-b);if(!sorted.length)return null;if(sorted.length===1)return 50;
  const indexes=sorted.map((item,index)=>item===value?index:-1).filter(index=>index>=0),average=indexes.reduce((sum,index)=>sum+index,0)/indexes.length;
  return round(average/(sorted.length-1)*100);
}
function average(values=[]){const valid=values.filter(value=>typeof value==="number"&&Number.isFinite(value));return valid.length?round(valid.reduce((sum,value)=>sum+value,0)/valid.length):null;}
function growthComponent(rate){return typeof rate==="number"?round(clamp(50+rate*100)):null;}
function changeByField(comparison,field){return comparison.changes.find(change=>change.field===field)||null;}
function valueForScore(row,field,aliases=[]){return fieldValue(row,field,aliases).value;}

function buildShopBase(monitor,productHistories,products,evidenceIndex){
  const directHistories=selectedMonitoringShopHistories(monitor);
  return unique(monitor.monitoredShopIds).sort().map(id=>{
    const direct=directHistories[id]||[],history=direct.length?direct:aggregateProductProxyBatches(id,productHistories,evidenceIndex),scope=direct.length?"selected_shop_snapshot":"selected_product_proxy",current=history.at(-1)||null,previous=history.length>1?history.at(-2):null;
    if(direct.length){
      if(current)evidenceIndex[`shop.${encodeURIComponent(id)}.current`]=sourceEvidence(current,`shop.${encodeURIComponent(id)}.current`);
      if(previous)evidenceIndex[`shop.${encodeURIComponent(id)}.previous`]=sourceEvidence(previous,`shop.${encodeURIComponent(id)}.previous`);
    }
    const comparison=compareShopRows(previous,current,SHOP_METRICS,{scope});
    const sales=valueForScore(current||{},"sales",["sales7d"]),gmv=valueForScore(current||{},"gmv",["gmvUsd","gmvValue","gmv7dUsd","gmv7dValue"]),positiveBusiness=(sales??0)>0||(gmv??0)>0;
    const reliability=Object.fromEntries(SHOP_METRICS.map(metric=>{
      const metricValue=valueForScore(current||{},metric.field,metric.aliases);
      return [metric.field,fieldReliability(current||{},metric.field,metricValue,{scope,positiveBusiness})];
    }));
    if(scope==="selected_product_proxy")reliability.productCount={status:"not_collected",usable:false,value:FASTMOSS_TWO_STAGE_MISSING,reason:"官方商品总表只能确认已选竞品数量，不能代表店铺商品总数"};
    const linkedProducts=products.filter(product=>product.shopId===id);
    const changedProducts=linkedProducts.filter(product=>product.comparison.state==="comparable"&&product.signals.length);
    return {shopId:id,name:display(current?.name),market:display(current?marketOf(current):""),shopType:display(current?.shopType),sourceScope:scope,officialBatchCount:history.length,isBaseline:history.length===1,current,previous,comparison,fieldReliability:reliability,linkedProductIds:linkedProducts.map(product=>product.productId),changedProductIds:changedProducts.map(product=>product.productId),coMovementCount:changedProducts.length,evidenceRefs:direct.length?[current?`shop.${encodeURIComponent(id)}.current`:"",previous?`shop.${encodeURIComponent(id)}.previous`:""].filter(Boolean):unique(history.flatMap(row=>row.evidenceRefs||[]))};
  });
}

function assignShopScores(shops=[]){
  const cohorts=new Map();
  for(const shop of shops){
    const market=shop.market===FASTMOSS_TWO_STAGE_MISSING?"":shop.market,comparisonCurrency=currencyFor(shop.current||{},fieldValue(shop.current||{},"gmv",["gmvUsd","gmvValue","gmv7dUsd","gmv7dValue"]).key),key=`${market}|${shop.sourceScope}|${comparisonCurrency||"currency_missing"}`;
    if(!market)continue;const rows=cohorts.get(key)||[];rows.push(shop);cohorts.set(key,rows);
  }
  for(const [cohortKey,rows] of cohorts){
    const salesValues=rows.map(row=>row.fieldReliability.sales.usable?valueForScore(row.current||{},"sales",["sales7d"]):null),gmvValues=rows.map(row=>row.fieldReliability.gmv.usable?valueForScore(row.current||{},"gmv",["gmvUsd","gmvValue","gmv7dUsd","gmv7dValue"]):null);
    const activityRaw=rows.map(row=>{
      const direct=["newProducts","newVideos","newCreators","newLives"].map(field=>row.fieldReliability[field]?.usable?valueForScore(row.current||{},field,field==="newProducts"?["newProductCount"]:[]):null).filter(value=>value!==null);
      const deltas=["relatedVideos","relatedCreators","relatedLives","productCount"].map(field=>changeByField(row.comparison,field)?.delta).filter(value=>typeof value==="number"&&value>0);
      const coMovement=row.coMovementCount>1?row.coMovementCount:0;
      return [...direct,...deltas,coMovement].some(value=>value>0)?[...direct,...deltas,coMovement].reduce((sum,value)=>sum+Math.max(0,value),0):null;
    });
    const maxActivity=Math.max(0,...activityRaw.filter(value=>value!==null));
    rows.forEach((row,index)=>{
      const scaleScore=average([percentile(salesValues[index],salesValues),percentile(gmvValues[index],gmvValues)]),salesGrowth=changeByField(row.comparison,"sales")?.rate,gmvGrowth=changeByField(row.comparison,"gmv")?.rate,growthScore=average([growthComponent(salesGrowth),growthComponent(gmvGrowth)]),activityScore=activityRaw[index]===null?null:(maxActivity>0?round(Math.log1p(activityRaw[index])/Math.log1p(maxActivity)*100):0);
      const weighted=[[scaleScore,.4],[growthScore,.35],[activityScore,.25]].filter(([value])=>value!==null),compositeScore=weighted.length?round(weighted.reduce((sum,[value,weight])=>sum+value*weight,0)/weighted.reduce((sum,[,weight])=>sum+weight,0)):null;
      let priorityLevel=FASTMOSS_TWO_STAGE_MISSING;
      if(scaleScore!==null||growthScore!==null||activityScore!==null){
        if(scaleScore>=70&&growthScore>=65&&activityScore>=55)priorityLevel="S";
        else if(growthScore>=65||(growthScore>=55&&activityScore>=65))priorityLevel="A";
        else if(scaleScore>=65)priorityLevel="B";
        else priorityLevel="C";
      }
      Object.assign(row,{cohortKey,cohortSampleSize:rows.length,scaleScore:display(scaleScore),growthScore:display(growthScore),activityScore:display(activityScore),compositeScore:display(compositeScore),priorityLevel,activityRaw:display(activityRaw[index])});
    });
  }
  return shops;
}

function rankedShopSummary(shop){
  return stableValue({
    shopId:shop.shopId,name:shop.name,market:shop.market,shopType:shop.shopType,sourceScope:shop.sourceScope,officialBatchCount:shop.officialBatchCount,
    isBaseline:shop.isBaseline,scaleScore:shop.scaleScore,growthScore:shop.growthScore,activityScore:shop.activityScore,compositeScore:shop.compositeScore,
    priorityLevel:shop.priorityLevel,comparisonCohort:shop.cohortKey,currentSales:shop.fieldReliability.sales.value,currentGmv:shop.fieldReliability.gmv.value,
    linkedProductIds:shop.linkedProductIds,changedProductIds:shop.changedProductIds,coMovementCount:shop.coMovementCount,
    selectedProductCoverage:shop.sourceScope==="selected_product_proxy"?{
      expectedProductIds:unique(shop.current?.expectedSelectedProductIds).sort(),previousReturnedProductIds:unique(shop.previous?.returnedSelectedProductIds).sort(),currentReturnedProductIds:unique(shop.current?.returnedSelectedProductIds).sort(),
      previousComplete:Boolean(shop.previous?.coverageComplete),currentComplete:Boolean(shop.current?.coverageComplete),currentMissingProductIds:unique(shop.current?.missingSelectedProductIds).sort(),
    }:undefined,
    gmvCurrency:display(currencyFor(shop.current||{},fieldValue(shop.current||{},"gmv",["gmvUsd","gmvValue","gmv7dUsd","gmv7dValue"]).key)),
    comparison:shop.comparison,fieldReliability:shop.fieldReliability,evidenceRefs:shop.evidenceRefs,
  });
}
function shopSort(a,b){
  const value=row=>typeof row.compositeScore==="number"?row.compositeScore:-1;
  const growth=row=>typeof row.growthScore==="number"?row.growthScore:-1;
  return growth(b)-growth(a)||value(b)-value(a)||text(a.shopId).localeCompare(text(b.shopId));
}
function priorityStoresByMarket(shops,targetMarket){
  const eligible=shops.filter(shop=>shop.market!==FASTMOSS_TWO_STAGE_MISSING&&shop.comparison.state==="comparable"&&(significantShopSignals(shop).length||shop.coMovementCount>0));
  const groups=Object.groupBy(eligible,shop=>shop.market);
  const perMarket=Object.fromEntries(Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).map(([market,rows])=>[market,[...rows].sort(shopSort).map(rankedShopSummary)]));
  const targetIsSingle=targetMarket!==FASTMOSS_TWO_STAGE_MISSING&&targetMarket!=="GLOBAL";
  const globalPriorityCandidates=Object.entries(perMarket).sort(([a],[b])=>a.localeCompare(b)).flatMap(([,rows])=>rows).sort(shopSort);
  return {priorityStores:targetIsSingle?(perMarket[targetMarket]||[]):targetMarket==="GLOBAL"?globalPriorityCandidates:[],perMarketTopStores:perMarket,priorityScope:targetIsSingle?`target_market_candidates:${targetMarket}`:targetMarket==="GLOBAL"?"global_normalized_candidates_no_fixed_limit_no_cross_market_absolute_amount":"per_market_candidates_no_fixed_limit_no_cross_market_absolute_ranking"};
}

function baselineWatchlistByMarket(shops=[]){
  const groups=Object.groupBy(shops.filter(shop=>shop.market!==FASTMOSS_TWO_STAGE_MISSING),shop=>shop.market);
  return Object.fromEntries(Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).map(([market,rows])=>[market,[...rows].sort(shopSort).slice(0,3).map(rankedShopSummary)]));
}

function crossMarketPreparation(shops=[]){
  const groups=Object.groupBy(shops.filter(shop=>shop.market!==FASTMOSS_TWO_STAGE_MISSING),shop=>shop.market);
  return Object.entries(groups).sort(([a],[b])=>a.localeCompare(b)).map(([market,rows])=>{
    const rates=field=>rows.map(row=>changeByField(row.comparison,field)?.rate).filter(value=>typeof value==="number");
    const activityAverage=field=>{
      const values=rows.map(row=>row.fieldReliability[field]?.usable?valueForScore(row.current||{},field,field==="newProducts"?["newProductCount"]:[]):null).filter(value=>value!==null);
      return values.length?average(values):null;
    };
    return {market,shopCount:rows.length,comparableShopCount:rows.filter(row=>row.comparison.state==="comparable").length,averageSalesGrowthRate:display(average(rates("sales"))),averageGmvGrowthRate:display(average(rates("gmv"))),averageNewProductsPerValidStore:display(activityAverage("newProducts")),averageNewVideosPerValidStore:display(activityAverage("newVideos")),averageNewCreatorsPerValidStore:display(activityAverage("newCreators")),averageNewLivesPerValidStore:display(activityAverage("newLives")),absoluteGmvComparisonAllowed:false};
  });
}

function significantShopSignals(shop){
  return shop.comparison.changes.filter(change=>{
    if(["sales","gmv"].includes(change.field))return typeof change.rate==="number"&&Math.abs(change.rate)>=.2;
    return ["productCount","relatedVideos","relatedCreators","relatedLives","newProducts","newVideos","newCreators","newLives"].includes(change.field)&&change.delta>0;
  }).map(change=>change.field);
}
function providerPolicy(monitor={}){
  const legacyFastMoss=text(monitor.discoveryProvider)==="fastmoss"&&!text(monitor.monitoringProvider)&&!text(monitor.detailProvider);
  return {
    legacyFastMoss,
    monitoringProvider:text(monitor.monitoringProvider)||(legacyFastMoss?"fastmoss":text(monitor.discoveryProvider)),
    detailProvider:text(monitor.detailProvider)||(legacyFastMoss?"fastmoss":text(monitor.discoveryProvider)),
  };
}
function explicitZhengheId(value={},type="product"){
  const nested=value.sourceIds?.zhenghe;
  return text((nested&&typeof nested==="object"?(nested.sourceId||(type==="product"?nested.productId:nested.shopId)||nested.id):nested)||value.zhengheSourceId||(type==="product"?value.zhengheProductId:value.zhengheShopId));
}
function exactObjectId(value={},type="product"){
  if(type==="product")return text(value.objectId||value.productId||value.id);
  return text(value.objectId||value.sourceShopId||value.shopId||value.id);
}
function mappingRecords(value,type){
  if(Array.isArray(value))return value;
  if(!value||typeof value!=="object")return [];
  const plural=type==="product"?"products":"shops",nested=value[plural];
  if(Array.isArray(nested))return nested;
  if(nested&&typeof nested==="object")return Object.entries(nested).map(([objectId,mapping])=>typeof mapping==="object"?{objectId,...mapping}:{objectId,sourceId:mapping});
  return Object.entries(value).flatMap(([objectId,mapping])=>["products","shops"].includes(objectId)?[]:[typeof mapping==="object"?{objectId,...mapping}:{objectId,sourceId:mapping}]);
}
function exactZhengheSource(monitor,type,objectId,market){
  const normalizedMarket=MARKET_ALIASES[text(market).toUpperCase()]||text(market).toUpperCase(),records=[];
  for(const container of [monitor.zhengheSourceMappings,monitor.detailSourceMappings,monitor.sourceMappings]){
    for(const mapping of mappingRecords(container,type)){
      if(text(mapping.provider||"zhenghe")!=="zhenghe"||text(mapping.objectType||type)!==type)continue;
      records.push({...mapping,objectId:exactObjectId(mapping,type),sourceId:text(mapping.sourceId)||explicitZhengheId(mapping,type)});
    }
  }
  const candidates=type==="product"?(monitor.candidateProducts||[]):(monitor.candidateShops||[]);
  for(const candidate of candidates)records.push({
    objectId:exactObjectId(candidate,type),market:marketOf(candidate),sourceId:explicitZhengheId(candidate,type),source:"candidate_explicit_source_id",
  });
  if(type==="product")for(const snapshot of monitor.productSnapshots?.[objectId]||[]){
    records.push({objectId:exactObjectId(snapshot,"product"),market:marketOf(snapshot),sourceId:explicitZhengheId(snapshot,"product"),source:"snapshot_explicit_source_id"});
  }
  if(type==="shop")for(const product of monitor.candidateProducts||[]){
    const nested=product.sourceIds?.zhenghe;
    records.push({objectId:text(product.shopId||product.sourceShopId),market:marketOf(product),sourceId:text(product.zhengheShopId||product.shopSourceIds?.zhenghe||(nested&&typeof nested==="object"?nested.shopId:"")),source:"product_explicit_shop_source_id"});
  }
  const exact=records.filter(mapping=>mapping.objectId===text(objectId)&&(MARKET_ALIASES[text(mapping.market).toUpperCase()]||text(mapping.market).toUpperCase())===normalizedMarket&&text(mapping.sourceId));
  const sourceIds=unique(exact.map(mapping=>mapping.sourceId));
  if(sourceIds.length===1)return {provider:"zhenghe",sourceId:sourceIds[0],sourceIdStatus:"available",sourceMarket:normalizedMarket,mappingEvidence:text(exact[0].source)||"explicit_exact_mapping"};
  return {provider:"zhenghe",sourceId:"unavailable",sourceIdStatus:"unavailable",sourceMarket:normalizedMarket||"unavailable",mappingEvidence:sourceIds.length>1?"ambiguous_exact_zhenghe_source_id":"exact_zhenghe_source_id_unavailable"};
}
function detailKey(monitor,type,id,modules,currentBatches,reasons,{provider="fastmoss",sourceId=id,sourceMarket=targetMarketOf(monitor)}={}){
  return `${provider}-detail:${stableHash({schema:`${provider}-detail-qualification.v1`,monitorId:text(monitor.id),type,id,sourceId,sourceMarket,targetMarket:targetMarketOf(monitor),selectedProductIds:unique(monitor.monitoredProductIds).sort(),selectedShopIds:unique(monitor.monitoredShopIds).sort(),modules:[...modules].sort(),currentBatches:[...currentBatches].sort(),reasons:[...reasons].sort()})}`;
}
function buildQualifications(monitor,products,shops){
  const policy=providerPolicy(monitor),hybrid=policy.monitoringProvider==="fastmoss"&&policy.detailProvider==="zhenghe",productModules=["overview","creators","videos","lives","reviews"],shopModules=["products","creators","videos","lives"],qualifications=[];
  for(const product of products){
    const mapping=hybrid?exactZhengheSource(monitor,"product",product.productId,product.market):{provider:"fastmoss",sourceId:product.productId,sourceIdStatus:"available",sourceMarket:product.market,mappingEvidence:"same_provider_id"},technicalReasons=["selected_object_has_valid_fastmoss_snapshot",mapping.mappingEvidence],eligible=Boolean(product.officialBatchCount&&product.currentBatch&&mapping.sourceIdStatus==="available");
    const blockedReason=!product.officialBatchCount?"official_snapshot_missing":!product.currentBatch?"current_snapshot_missing":mapping.mappingEvidence;
    qualifications.push({objectType:"product",objectId:product.productId,...mapping,eligible,reasons:eligible?technicalReasons:[blockedReason],selectionPolicy:"ai_only_after_technical_identity_gate",requiredModules:eligible?productModules:[],idempotencyKey:eligible?detailKey(monitor,"product",product.productId,productModules,[product.currentBatch],technicalReasons,mapping):FASTMOSS_TWO_STAGE_MISSING,evidenceRefs:product.evidenceRefs});
  }
  for(const shop of shops){
    const verifiedMappings=mappingRecords(monitor.zhengheSourceMappings,"shop").filter(item=>item.objectId===shop.shopId&&item.source==="zhenghe_product_shop_navigation"&&item.verifiedAt);
    const verifiedMarket=unique(verifiedMappings.map(item=>item.market));
    const identityMarket=(!shop.market||shop.market===FASTMOSS_TWO_STAGE_MISSING)&&verifiedMarket.length===1?verifiedMarket[0]:shop.market;
    const aiSelected=(monitor.codexModuleAnalyses?.snapshot_screening?.priority_shops||[]).some(item=>item.shop_id===shop.shopId);
    const verifiedPriority=hybrid&&aiSelected&&verifiedMappings.length>0;
    const mapping=hybrid?exactZhengheSource(monitor,"shop",shop.shopId,identityMarket):{provider:"fastmoss",sourceId:shop.shopId,sourceIdStatus:"available",sourceMarket:shop.market,mappingEvidence:"same_provider_id"},technicalReasons=[verifiedPriority?"ai_priority_verified_official_shop_navigation":"selected_object_has_valid_fastmoss_snapshot",mapping.mappingEvidence],eligible=Boolean((verifiedPriority||(shop.current&&shop.officialBatchCount))&&mapping.sourceIdStatus==="available");
    const blockedReason=!shop.current||!shop.officialBatchCount?"official_snapshot_missing":mapping.mappingEvidence;
    qualifications.push({objectType:"shop",objectId:shop.shopId,...mapping,eligible,reasons:eligible?technicalReasons:[blockedReason],selectionPolicy:"ai_only_after_technical_identity_gate",requiredModules:eligible?shopModules:[],idempotencyKey:eligible?detailKey(monitor,"shop",shop.shopId,shopModules,[batchKey(shop.current)],technicalReasons,mapping):FASTMOSS_TWO_STAGE_MISSING,evidenceRefs:shop.evidenceRefs});
  }
  return qualifications;
}

function productShopLinks(products,shops,qualifications){
  const selectedShops=new Set(shops.map(shop=>shop.shopId)),qualificationMap=new Map(qualifications.map(item=>[`${item.objectType}:${item.objectId}`,item]));
  return products.flatMap(product=>{
    const linkedShopId=product.shopId===FASTMOSS_TWO_STAGE_MISSING?"":product.shopId;if(!linkedShopId||!selectedShops.has(linkedShopId))return [];
    const shop=shops.find(item=>item.shopId===linkedShopId),productQualification=qualificationMap.get(`product:${product.productId}`),shopQualification=qualificationMap.get(`shop:${linkedShopId}`);
    return [{productId:product.productId,shopId:linkedShopId,market:product.market,productSignals:product.signals,shopSourceScope:shop.sourceScope,shopPriorityLevel:shop.priorityLevel,productDetailEligible:Boolean(productQualification?.eligible),shopDetailEligible:Boolean(shopQualification?.eligible),evidenceRefs:unique([...product.evidenceRefs,...shop.evidenceRefs])}];
  });
}

function isOfficialDetailResult(result={},qualification={}){
  const type=text(result.objectType),sourceType=text(result.sourceType),mode=text(result.collectionMode),match=type==="product"?PRODUCT_DETAIL_VERSION.exec(text(result.sourceVersion)):type==="shop"?SHOP_VERSION.exec(text(result.sourceVersion)):null;
  const expectedSource=type==="product"?PRODUCT_DETAIL_SOURCE_TYPE:type==="shop"?SHOP_SOURCE_TYPE:"",expectedMode=type==="product"?PRODUCT_COLLECTION_MODE:SHOP_COLLECTION_MODE;
  if(!match||sourceType!==expectedSource||mode!==expectedMode)return false;
  const expected=text(match[1]||match[2]).toLowerCase(),evidenceHash=text(result.evidence?.fileHash||result.fileHash).toLowerCase();
  if(!evidenceHash||evidenceHash!==expected)return false;
  const manifest=result.verificationManifest;
  if(!manifest||typeof manifest!=="object"||manifest.verified!==true||text(manifest.schemaVersion)!==FASTMOSS_DETAIL_VERIFICATION_MANIFEST_SCHEMA)return false;
  if(text(manifest.verificationMethod)!=="file_sha256_and_xlsx_schema"||!text(manifest.sourceFile)||!text(manifest.verifiedAt))return false;
  if(text(manifest.fileHash).toLowerCase()!==expected||text(manifest.sourceVersion)!==text(result.sourceVersion)||text(manifest.sourceType)!==sourceType||text(manifest.collectionMode)!==mode)return false;
  if(text(manifest.objectType)!==type||text(manifest.objectId)!==text(result.objectId)||text(manifest.idempotencyKey)!==text(result.idempotencyKey))return false;
  const verifiedModules=new Set(unique(manifest.verifiedModules));
  return (qualification.requiredModules||[]).every(module=>verifiedModules.has(module));
}
function acceptedDetailResults(detailResults,qualifications,evidenceIndex){
  const expected=new Map(qualifications.filter(item=>item.eligible).map(item=>[`${item.objectType}:${item.objectId}:${item.idempotencyKey}`,item])),accepted=[],rejected=[];
  for(const raw of Array.isArray(detailResults)?detailResults:[]){
    const key=`${text(raw.objectType)}:${text(raw.objectId)}:${text(raw.idempotencyKey)}`,qualification=expected.get(key);
    if(!qualification){rejected.push({objectType:display(raw.objectType),objectId:display(raw.objectId),reason:"not_qualified_or_idempotency_key_mismatch"});continue;}
    if(!isOfficialDetailResult(raw,qualification)){rejected.push({objectType:raw.objectType,objectId:raw.objectId,reason:"not_verified_fastmoss_official_xlsx"});continue;}
    const ref=`detail.${raw.objectType}.${encodeURIComponent(raw.objectId)}`;evidenceIndex[ref]=sourceEvidence(raw,ref);
    accepted.push(stableValue({objectType:raw.objectType,objectId:raw.objectId,idempotencyKey:raw.idempotencyKey,facts:pick(raw.facts||raw,DETAIL_FACT_FIELDS),missingFields:unique(raw.missingFields),evidenceRef:ref}));
    expected.delete(key);
  }
  return {accepted,rejected};
}

const ZHENGHE_OFFICIAL_MODULE_SOURCE=/^zhenghe_(?:detail|shop)_(?:xlsx|xlsx_official_export|official_xlsx_export)$/;
const ZHENGHE_OFFICIAL_PACKAGE_SOURCE=new Set(["zhenghe_official_detail_package","zhenghe_product_detail_research","zhenghe_shop_detail_research","zhenghe_official_detail_research"]);
function officialZhengheModule(value={}){
  const status=text(value.status),sourceType=text(value.sourceType),mode=text(value.collectionMode);
  if(/(?:dom|api|page_snapshot)/i.test(`${sourceType}|${mode}`))return false;
  if(status==="unavailable")return sourceType==="zhenghe_official_export_unavailable"&&value.terminal===true&&!/未触发|失败|timeout/i.test(text(value.error));
  return status==="completed"&&ZHENGHE_OFFICIAL_MODULE_SOURCE.test(sourceType);
}
function normalizedZhengheModules(raw={},type="product",officialPackage=false){
  const required=type==="product"?["overview","creators","videos","lives","reviews"]:["products","creators","videos","lives"],statuses=raw.moduleStatuses||raw.exports||{};
  return Object.fromEntries(required.map(module=>{
    const value=statuses[module];
    if(value&&officialZhengheModule(value))return [module,stableValue({status:text(value.status),sourceType:text(value.sourceType),rowCount:value.rowCount??(Array.isArray(raw[module])?raw[module].length:"unavailable"),file:text(value.file)||"unavailable",isComplete:value.isComplete!==false,terminal:value.terminal===true})];
    if(module==="overview"&&officialPackage&&raw.overview&&typeof raw.overview==="object")return [module,{status:"completed",sourceType:"zhenghe_official_detail_package",rowCount:1,file:"unavailable",isComplete:true,terminal:false}];
    return [module,{status:"unavailable",sourceType:"zhenghe_official_export_unavailable",rowCount:"unavailable",file:"unavailable",isComplete:false,terminal:true}];
  }));
}
function zhengheResearchRows(value){
  const inputs=Array.isArray(value)?value:[value].filter(Boolean),rows=[];
  for(const input of inputs){
    if(!input||typeof input!=="object")continue;
    if(Array.isArray(input.details)||Array.isArray(input.shops)){
      const selected=[...(input.selectedProducts||[]),...(input.products||[])];
      for(const detail of input.details||[]){
        const sourceId=text(detail.sourceId||detail.zhengheProductId||detail.productId),selectedRow=selected.find(item=>text(item.sourceId||item.zhengheProductId||item.productId||item.id)===sourceId);
        rows.push({...detail,objectType:text(detail.objectType)||"product",objectId:text(detail.objectId||detail.monitorObjectId||detail.qualifiedObjectId),sourceId,sourceMarket:text(detail.sourceMarket||selectedRow?.sourceMarket||detail.market||selectedRow?.market),market:text(detail.market||detail.sourceMarket||selectedRow?.market||selectedRow?.sourceMarket||input.market),idempotencyKey:text(detail.idempotencyKey||selectedRow?.idempotencyKey),researchSourceType:text(detail.researchSourceType||input.sourceType),researchCollectionMode:text(detail.researchCollectionMode||input.collectionMode),researchSchemaVersion:text(detail.researchSchemaVersion||input.schemaVersion)});
      }
      for(const detail of input.shops||[]){
        const sourceId=text(detail.sourceId||detail.zhengheShopId||detail.shopId),selectedRow=(input.selectedShops||[]).find(item=>text(item.sourceId||item.zhengheShopId||item.shopId||item.id)===sourceId);
        rows.push({...detail,objectType:text(detail.objectType)||"shop",objectId:text(detail.objectId||detail.monitorObjectId||detail.qualifiedObjectId),sourceId,sourceMarket:text(detail.sourceMarket||detail.overview?.sourceMarket||selectedRow?.sourceMarket||detail.market||detail.overview?.market||selectedRow?.market),market:text(detail.market||detail.sourceMarket||detail.overview?.market||detail.overview?.sourceMarket||selectedRow?.market||selectedRow?.sourceMarket||input.market),idempotencyKey:text(detail.idempotencyKey||selectedRow?.idempotencyKey),researchSourceType:text(detail.researchSourceType||input.sourceType),researchCollectionMode:text(detail.researchCollectionMode||input.collectionMode),researchSchemaVersion:text(detail.researchSchemaVersion||input.schemaVersion)});
      }
      continue;
    }
    rows.push(input);
  }
  return rows;
}
function officialZhengheResearch(raw={}){
  const sourceType=text(raw.researchSourceType||raw.sourceType),mode=text(raw.researchCollectionMode||raw.collectionMode),schema=text(raw.researchSchemaVersion||raw.schemaVersion),type=text(raw.objectType);
  if(type!=="product"&&type!=="shop"||/fastmoss|(?:dom|api|page_snapshot)/i.test(`${sourceType}|${mode}`))return false;
  const officialPackage=ZHENGHE_OFFICIAL_PACKAGE_SOURCE.has(sourceType)&&/(?:official|codex).*(?:xlsx|export)|(?:xlsx|export).*official/i.test(mode);
  const schemaVerified=schema===ZHENGHE_DETAIL_RESEARCH_SCHEMA&&raw.verified===true;
  const supplied=Object.values(raw.moduleStatuses||raw.exports||{});
  return officialPackage||schemaVerified||supplied.some(officialZhengheModule);
}
const DETAIL_ROW_LIMITS=Object.freeze({products:80,skus:80,creators:80,videos:80,lives:80,reviews:120});
const DETAIL_ROW_DROP_KEYS=new Set(["rawHtml","html","cookie","token","apiKey","authorization"]);
function compactDetailRow(row={}){
  if(!row||typeof row!=="object"||Array.isArray(row))return row;
  return Object.fromEntries(Object.entries(row).flatMap(([key,value])=>{
    if(DETAIL_ROW_DROP_KEYS.has(key)||value===undefined)return [];
    if(typeof value==="string")return [[key,value.length>500?`${value.slice(0,497)}…`:value]];
    if(value&&typeof value==="object")return [];
    return [[key,value]];
  }));
}
function detailRowScore(row={}){
  for(const key of ["sales","sales7d","gmv","gmvValue","gmvUsd","views","viewCount","orders","orderCount","likes","likeCount"]){const value=Number(row?.[key]);if(Number.isFinite(value))return value;}
  return 0;
}
function numericDetailSummary(rows=[]){
  const fields=new Map();
  for(const row of rows)for(const [key,value] of Object.entries(row||{})){
    if(typeof value!=="number"||!Number.isFinite(value))continue;
    const state=fields.get(key)||{count:0,sum:0,min:value,max:value};state.count+=1;state.sum+=value;state.min=Math.min(state.min,value);state.max=Math.max(state.max,value);fields.set(key,state);
  }
  return Object.fromEntries([...fields].slice(0,24).map(([key,state])=>[key,{count:state.count,sum:round(state.sum),average:round(state.sum/state.count),min:state.min,max:state.max}]));
}
function detailModules(raw={},type="product",evidenceIndex={},baseRef="detail"){
  const required=type==="product"?["creators","videos","lives","reviews"]:["products","creators","videos","lives"],modules=[...required,...(Array.isArray(raw.skus)?["skus"]:[])],statuses=raw.moduleStatuses||raw.exports||{};
  return Object.fromEntries(modules.map(module=>{
    const sourceRows=Array.isArray(raw[module])?raw[module]:Array.isArray(statuses[module]?.rows)?statuses[module].rows:[],rows=sourceRows.map(compactDetailRow),limit=DETAIL_ROW_LIMITS[module]||80;
    const selected=[...rows].sort((a,b)=>detailRowScore(b)-detailRowScore(a)).slice(0,limit).map((row,index)=>{
      const evidenceRef=`${baseRef}.${module}.row.${index}`;evidenceIndex[evidenceRef]=stableValue({ref:evidenceRef,sourceType:text(statuses[module]?.sourceType)||"zhenghe_official_detail_row",collectionMode:"zhenghe_official_xlsx_export",value:{module,rowIndex:index,objectId:text(raw.objectId||raw.monitorObjectId||raw.productId||raw.shopId)}});
      return {...row,evidenceRef};
    });
    const summaryRef=`${baseRef}.${module}.summary`;evidenceIndex[summaryRef]=stableValue({ref:summaryRef,sourceType:text(statuses[module]?.sourceType)||"zhenghe_official_detail_module",collectionMode:"zhenghe_official_xlsx_export",value:{module,rowCount:statuses[module]?.rowCount??rows.length,includedRowCount:selected.length,truncated:rows.length>selected.length}});
    return [module,stableValue({status:text(statuses[module]?.status)||"unavailable",rowCount:statuses[module]?.rowCount??rows.length,includedRowCount:selected.length,truncated:rows.length>selected.length,numericSummary:numericDetailSummary(rows),summaryEvidenceRef:summaryRef,rows:selected})];
  }));
}
function acceptedZhengheResearch(detailResearch,qualifications,evidenceIndex,{analysisOnly=false}={}){
  const expected=qualifications.filter(item=>(analysisOnly||item.eligible)&&item.provider==="zhenghe"&&item.sourceIdStatus==="available"),bySource=new Map(expected.map(item=>[`${item.objectType}:${item.sourceId}:${item.sourceMarket}`,item])),accepted=[],rejected=[];
  for(const raw of zhengheResearchRows(detailResearch)){
    const type=text(raw.objectType),sourceId=text(raw.sourceId||(type==="product"?raw.productId:raw.shopId)),market=marketOf(raw),qualification=bySource.get(`${type}:${sourceId}:${market}`);
    if(!qualification){rejected.push({objectType:display(type),sourceId:display(sourceId),market:market||"unavailable",reason:!market?"market_unavailable":"not_qualified_or_exact_source_id_market_mismatch"});continue;}
    const declaredObjectId=text(raw.objectId||raw.monitorObjectId||raw.qualifiedObjectId);
    if(declaredObjectId&&declaredObjectId!==qualification.objectId){rejected.push({objectType:type,sourceId,market,reason:"monitor_object_id_mismatch"});continue;}
    if(!analysisOnly&&text(raw.idempotencyKey)&&text(raw.idempotencyKey)!==qualification.idempotencyKey){rejected.push({objectType:type,sourceId,market,reason:"idempotency_key_mismatch"});continue;}
    if(!officialZhengheResearch(raw)){rejected.push({objectType:type,sourceId,market,reason:"not_verified_zhenghe_official_detail_research"});continue;}
    if(!analysisOnly&&Object.values(raw.moduleStatuses||raw.exports||{}).some(value=>["failed","missing"].includes(text(value.status))||(text(value.status)==="unavailable"&&!officialZhengheModule(value)))){rejected.push({objectType:type,sourceId,market,reason:"official_detail_module_incomplete"});continue;}
    if(analysisOnly){
      const statuses=raw.moduleStatuses||raw.exports||{};
      if(!Object.values(statuses).some(value=>value.status==='completed'&&officialZhengheModule(value)))continue;
      for(const module of ['products','overview','creators','videos','lives','reviews','skus'])if(!officialZhengheModule(statuses[module]))raw[module]=[];
    }
    const officialPackage=ZHENGHE_OFFICIAL_PACKAGE_SOURCE.has(text(raw.researchSourceType||raw.sourceType)),modules=normalizedZhengheModules(raw,type,officialPackage),ref=`detail.zhenghe.${type}.${encodeURIComponent(sourceId)}`;
    if(analysisOnly)for(const [key,value] of Object.entries(raw.moduleStatuses||raw.exports||{}))if(['failed','missing'].includes(value.status)&&modules[key])modules[key]={...modules[key],status:value.status,terminal:false,error:text(value.error)};
    const moduleDetails=detailModules(raw,type,evidenceIndex,ref);
    evidenceIndex[ref]=stableValue({ref,provider:"zhenghe",source:"郑和官方详情研究结果",sourceType:text(raw.researchSourceType||raw.sourceType)||"unavailable",collectionMode:text(raw.researchCollectionMode||raw.collectionMode)||"unavailable",schemaVersion:text(raw.researchSchemaVersion||raw.schemaVersion)||"unavailable",objectType:type,objectId:qualification.objectId,sourceId,market,modules});
    accepted.push(stableValue({objectType:type,objectId:qualification.objectId,provider:"zhenghe",sourceId,sourceMarket:market,idempotencyKey:qualification.idempotencyKey,...(analysisOnly?{capturedAt:text(raw.capturedAt),originalIdempotencyKey:text(raw.idempotencyKey),historicalBatch:text(raw.idempotencyKey)!==qualification.idempotencyKey,analysisOnly:true}:{}),facts:pick(raw.facts||raw.overview||raw,DETAIL_FACT_FIELDS),moduleStatuses:modules,detailModules:moduleDetails,missingFields:Object.entries(modules).filter(([,value])=>value.status==="unavailable").map(([module])=>module),evidenceRef:ref}));
    bySource.delete(`${type}:${sourceId}:${market}`);
  }
  return {accepted,rejected};
}

export function availableDetailAnalysis(monitor){
  const evidenceIndex={};
  const decision=buildFastMossTwoStageMonitoringDecision(monitor,{detailResearch:null});
  const result=acceptedZhengheResearch(monitor.research,decision.stageOne.detailQualifications,evidenceIndex,{analysisOnly:true});
  return {officialDetails:result.accepted,evidenceIndex,rejected:result.rejected,sourcePolicy:'available_verified_modules; preserve capture times; historical batches are reference only; missing modules do not block analysis'};
}

function secondaryState(archive,stageOne,qualifications,detailResults,evidenceIndex,detailCapability={}){
  const expected=qualifications.filter(item=>item.eligible),{accepted,rejected}=acceptedDetailResults(detailResults,qualifications,evidenceIndex),acceptedKeys=new Set(accepted.map(item=>`${item.objectType}:${item.objectId}`)),pending=expected.filter(item=>!acceptedKeys.has(`${item.objectType}:${item.objectId}`)).map(item=>({objectType:item.objectType,objectId:item.objectId,idempotencyKey:item.idempotencyKey,requiredModules:item.requiredModules}));
  const capabilityVerified=detailCapability?.verified===true||accepted.length>0;
  let status="not_required";
  if(expected.length&&!accepted.length&&!capabilityVerified)status="blocked_unverified_official_detail_export";
  else if(expected.length&&!accepted.length)status="awaiting_official_detail_xlsx";
  else if(pending.length)status="partially_ready";
  else if(expected.length)status="ready_for_secondary_analysis";
  else if(!stageOne.products.some(item=>item.officialBatchCount)&&!stageOne.shops.some(item=>item.officialBatchCount))status="insufficient_data";
  return stableValue({
    status,detailExportCapability:{verified:capabilityVerified,status:capabilityVerified?"verified":"待验证",reason:capabilityVerified?"已存在经文件哈希校验的 FastMoss 官方详情 XLSX":"登录账号下的 FastMoss 官方店铺/商品详情导出入口尚未完成真实验证，不自动触发详情导出"},expectedDetailCount:expected.length,acceptedDetailCount:accepted.length,pending,rejected,
    analysisInput:status==="ready_for_secondary_analysis"||status==="partially_ready"?{sourcePolicy:"current_archive_selected_fastmoss_official_xlsx_only",archive,lightweightSignals:{products:stageOne.products.map(({productId,signals,comparison})=>({productId,signals,comparison})),priorityStores:stageOne.priorityStores,productShopLinks:stageOne.productShopLinks},officialDetails:accepted}:null,
  });
}

function hybridSecondaryState(archive,stageOne,qualifications,detailResearch,evidenceIndex){
  const expected=qualifications.filter(item=>item.eligible&&item.provider==="zhenghe"),{accepted,rejected}=acceptedZhengheResearch(detailResearch,qualifications,evidenceIndex),acceptedKeys=new Set(accepted.map(item=>`${item.objectType}:${item.objectId}`)),pending=expected.filter(item=>!acceptedKeys.has(`${item.objectType}:${item.objectId}`)).map(item=>({objectType:item.objectType,objectId:item.objectId,provider:item.provider,sourceId:item.sourceId,sourceMarket:item.sourceMarket,idempotencyKey:item.idempotencyKey,requiredModules:item.requiredModules}));
  let status="not_required";
  if(expected.length&&!accepted.length)status="awaiting_zhenghe_official_detail_research";
  else if(pending.length)status="partially_ready";
  else if(expected.length)status="ready_for_secondary_analysis";
  else if(!stageOne.products.some(item=>item.officialBatchCount)&&!stageOne.shops.some(item=>item.officialBatchCount))status="insufficient_data";
  return stableValue({
    status,provider:"zhenghe",detailExportCapability:{verified:true,status:expected.length?"awaiting_official_research":"no_eligible_exact_source_ids",provider:"zhenghe",sideEffectTriggered:false,reason:expected.length?"等待外部郑和官方详情研究结果；本决策器不触发导出":"没有同时满足重点信号与 exact 郑和 source ID+market 映射的对象"},expectedDetailCount:expected.length,acceptedDetailCount:accepted.length,pending,rejected,
    analysisInput:status==="ready_for_secondary_analysis"||status==="partially_ready"?{sourcePolicy:"selected_fastmoss_adjacent_snapshots_plus_verified_zhenghe_official_detail_research",archive,lightweightSignals:{products:stageOne.products.map(({productId,market,signals,comparison})=>({productId,market,signals,comparison})),priorityStores:stageOne.priorityStores,productShopLinks:stageOne.productShopLinks},officialDetails:accepted}:null,
  });
}

function archiveFacts(monitor={}){
  return stableValue({monitorId:text(monitor.id),product:pick(monitor.product||{},ARCHIVE_PRODUCT_FIELDS),targetMarket:targetMarketOf(monitor),markets:unique(monitor.markets).map(value=>MARKET_ALIASES[value.toUpperCase()]||value.toUpperCase()).sort(),scanPeriod:text(monitor.scanPeriod)||"recent7",productStatus:text(monitor.productStatus),scheduleMode:text(monitor.scheduleMode)});
}

function excludedSummary(monitor={}){
  const selectedProducts=new Set(unique(monitor.monitoredProductIds)),selectedShops=new Set(unique(monitor.monitoredShopIds));
  const selectedProductRows=Object.entries(monitor.productSnapshots||{}).filter(([id])=>selectedProducts.has(id)).flatMap(([,rows])=>rows||[]),selectedShopRows=Object.entries(monitor.shopSnapshots||{}).filter(([id])=>selectedShops.has(id)).flatMap(([,rows])=>rows||[]);
  const unselectedProductRows=Object.entries(monitor.productSnapshots||{}).filter(([id])=>!selectedProducts.has(id)).reduce((sum,[,rows])=>sum+(rows||[]).length,0),unselectedShopRows=Object.entries(monitor.shopSnapshots||{}).filter(([id])=>!selectedShops.has(id)).reduce((sum,[,rows])=>sum+(rows||[]).length,0);
  const selectedShopDetailRowsExcludedFromStageOne=selectedShopRows.filter(row=>text(row.sourceType)!==SNAPSHOT_SOURCE_TYPE||text(row.collectionMode)!==SNAPSHOT_COLLECTION_MODE).length;
  const legacyInvalidProductRows=selectedProductRows.filter(row=>isFastMossOfficialProductXlsxRow(row)&&sanitizedFastMossSnapshot(row,"product")._legacyInvalidCapture);
  const legacyInvalidShopRows=selectedShopRows.filter(row=>isFastMossOfficialShopXlsxRow(row)&&sanitizedFastMossSnapshot(row,"shop")._legacyInvalidCapture);
  return {selectedProductRowsExcluded:selectedProductRows.filter(row=>!isFastMossOfficialProductXlsxRow(row)).length,selectedShopRowsExcluded:selectedShopRows.filter(row=>!isFastMossOfficialShopXlsxRow(row)).length,legacyInvalidSnapshotRowsExcluded:legacyInvalidProductRows.length+legacyInvalidShopRows.length,selectedShopDetailRowsExcludedFromStageOne,unselectedProductRowsExcluded:unselectedProductRows,unselectedShopRowsExcluded:unselectedShopRows,policy:"Stage 1 只读取当前档案已选竞品和已关联店铺的 FastMoss 轻量快照；候选池、未选对象、API、详情导出和其他平台数据全部排除。Stage 2 才读取重点对象的郑和官方详情导出。"};
}

function stageOneState(products=[],shops=[]){
  const entities=[...products.map(item=>({objectType:"product",objectId:item.productId,...item})),...shops.map(item=>({objectType:"shop",objectId:item.shopId,...item}))];
  const blockingReasons=entities.filter(item=>item.officialBatchCount>1&&item.comparison.state==="not_comparable").map(item=>stableValue({
    objectType:item.objectType,objectId:item.objectId,officialBatchCount:item.officialBatchCount,reason:item.comparison.reason,
    blockedComparisons:item.comparison.blockedComparisons,periodMetadata:item.comparison.periodMetadata,
  }));
  const hasComparable=entities.some(item=>item.comparison.state==="comparable");
  const allExactlyOneValidBatch=entities.length>0&&entities.every(item=>item.officialBatchCount===1&&item.comparison.state==="baseline");
  const hasHistory=entities.some(item=>item.officialBatchCount>0);
  const status=blockingReasons.length?"blocked_not_comparable":hasComparable?"ready":allExactlyOneValidBatch?"baseline_only":"insufficient_data";
  return {status,blockingReasons,hasHistory,hasComparable,allExactlyOneValidBatch};
}

function aiSelectedQualifications(monitor={},qualifications=[]){
  const analysis=monitor.codexModuleAnalyses?.snapshot_screening,state=monitor.codexModuleAnalysisStates?.snapshot_screening;
  // Detail ingestion changes the live input fingerprint, not the saved
  // screening decision. Exact selected-object/source/market gates still apply.
  if(text(analysis?.author).toLowerCase()!=="chatgpt-web"||text(analysis?.status)!=="completed")return [];
  const productIds=new Set((analysis.priority_products||[]).map(item=>text(item?.product_id)).filter(Boolean)),shopIds=new Set((analysis.priority_shops||[]).map(item=>text(item?.shop_id)).filter(Boolean));
  return qualifications.filter(item=>item.eligible&&(item.objectType==="product"?productIds.has(item.objectId):item.objectType==="shop"?shopIds.has(item.objectId):false));
}

export function buildFastMossTwoStageMonitoringDecision(monitor={},options={}){
  const policy=providerPolicy(monitor),hybrid=policy.monitoringProvider==="fastmoss"&&policy.detailProvider==="zhenghe",archive=archiveFacts(monitor),evidenceIndex={},productHistories=selectedOfficialProductHistories(monitor),products=buildProductDecisions(monitor,productHistories,evidenceIndex),shops=assignShopScores(buildShopBase(monitor,productHistories,products,evidenceIndex)),priorities=priorityStoresByMarket(shops,archive.targetMarket),qualifications=buildQualifications(monitor,products,shops),links=productShopLinks(products,shops,qualifications),state=stageOneState(products,shops),eligibleDetailTargets=qualifications.filter(item=>item.eligible).map(item=>({objectType:item.objectType,objectId:item.objectId,provider:item.provider,sourceId:item.sourceId,sourceMarket:item.sourceMarket,idempotencyKey:item.idempotencyKey,requiredModules:item.requiredModules})),eligibleProductIds=eligibleDetailTargets.filter(item=>item.objectType==="product").map(item=>item.sourceId),eligibleShopIds=eligibleDetailTargets.filter(item=>item.objectType==="shop").map(item=>item.sourceId);
  const stageOne=stableValue({
    status:state.status,blockingReasons:state.blockingReasons,
    monitoringProvider:policy.monitoringProvider,detailProvider:policy.detailProvider,sourcePolicy:hybrid?"selected_exact_product_and_shop_fastmoss_adjacent_snapshots_only":"current_archive_selected_fastmoss_snapshots_only",baselinePolicy:"首个轻量快照只建立基线，不生成变化或异常",
    comparisonPolicy:"程序只整理同市场、同官方行/批次实际周期或日期范围的事实；周期元数据缺失时不使用档案默认值补位，价格和 GMV 还必须同币种。程序不按涨幅、规模、共振或 Top N 预筛重点；网页 GPT 独立判断重点店铺与商品。",
    detailSelectionPolicy:"ai_only; technical gate checks selected object, non-empty FastMoss snapshot, exact detail-source identity and idempotency only",
    products,shops:shops.map(rankedShopSummary),...priorities,baselineWatchlistByMarket:baselineWatchlistByMarket(shops),crossMarketNormalization:crossMarketPreparation(shops),detailQualifications:qualifications,eligibleDetailTargets,eligibleProductIds,eligibleShopIds,unavailableDetailTargets:qualifications.filter(item=>item.sourceIdStatus==="unavailable").map(item=>({objectType:item.objectType,objectId:item.objectId,provider:item.provider,sourceId:"unavailable",sourceIdStatus:"unavailable",sourceMarket:item.sourceMarket,reason:item.mappingEvidence})),productShopLinks:links,
  });
  const stageOneFingerprint=stableHash({archive,stageOne});
  const researchInput=options.detailResearch??options.detailResults??monitor.zhengheDetailResearch??monitor.detailResearch;
  const selectedQualifications=aiSelectedQualifications(monitor,qualifications).filter(item=>!monitor.detailCollectionSelection||(item.objectType==="shop"?monitor.detailCollectionSelection.shopIds:monitor.detailCollectionSelection.productIds)?.includes(item.objectId));
  const stageTwo=hybrid?hybridSecondaryState(archive,stageOne,selectedQualifications,researchInput,evidenceIndex):secondaryState(archive,stageOne,selectedQualifications,options.detailResults,evidenceIndex,options.detailExportCapability||monitor.sourceMeta?.fastmossDetailExportCapability);
  return stableValue({schemaVersion:FASTMOSS_TWO_STAGE_DECISION_SCHEMA,monitorId:text(monitor.id),archive,selected:{productIds:unique(monitor.monitoredProductIds).sort(),shopIds:unique(monitor.monitoredShopIds).sort()},stageOneFingerprint,stageOne,stageTwo,evidenceIndex,excludedSourceSummary:excludedSummary(monitor),sideEffects:{browser:false,export:false,fileWrite:false,monitorMutation:false}});
}
