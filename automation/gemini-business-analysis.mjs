import { geminiApiKey, geminiBusinessAnalysisModel } from "./config.mjs";
import { CODEX_MONITORING_ANALYSIS_SCHEMA, MONITORING_ANALYSIS_AI_AUTHOR } from "./codex-monitoring-analysis.mjs";
import { CODEX_PRODUCT_ANALYSIS_SCHEMA, PRODUCT_ANALYSIS_AI_AUTHOR } from "./codex-product-analysis.mjs";

const apiBase=String(process.env.COMPETITOR_GEMINI_API_BASE_URL||"https://generativelanguage.googleapis.com").replace(/\/$/,"");
const text=value=>String(value??"").trim();
const PRODUCT_FACT_FIELDS=new Set(["productId","title","category","market","priceValue","priceUsd","sales","sales7d","totalSales","gmv7dValue","gmv7dUsd","relatedCreators","relatedVideos","relatedLives","listedAt","shop","shopId","shopType"]);
const SNAPSHOT_FIELDS=new Set(["productId","shopId","title","name","market","shop","shopType","capturedAt","collectedAt","currency","gmvCurrency","priceRaw","priceValue","priceUsd","sales","sales7d","totalSales","gmv7dValue","gmv7dUsd","gmvValue","gmvUsd","rank","categoryRank","relatedCreators","relatedVideos","relatedLives","newCreators","newVideos","newLives","productCount","newProductCount","reviewCount","commissionRate","listedAt","missingFields"]);
const MONITOR_IDENTITY_FIELDS=new Set(["id","productId","shopId","sourceShopId","title","name","category","market","shop","shopName","shopType","operationMode"]);
const MONITOR_CHANGE_FIELDS=new Set(["field","before","after","delta","rate","direction","currency","scope","formula","evidenceRefs"]);
const STAGE_PRODUCT_FIELDS=new Set(["productId","title","market","shopId","officialBatchCount","isBaseline","signals","evidenceRefs","missingFields"]);
const STAGE_SHOP_FIELDS=new Set(["shopId","name","market","shopType","sourceScope","officialBatchCount","isBaseline","priorityLevel","compositeScore","growthScore","activityScore","scaleScore","coMovementCount","changedProductIds","linkedProductIds","fieldReliability","evidenceRefs"]);
const STAGE_PRIORITY_FIELDS=new Set(["shopId","name","market","priorityRank","priorityLevel","compositeScore","growthScore","activityScore","scaleScore","signals","reasons","evidenceRefs"]);
const STAGE_LINK_FIELDS=new Set(["productId","shopId","market","productSignals","shopPriorityLevel","shopSourceScope","productDetailEligible","shopDetailEligible","evidenceRefs"]);
const PRODUCT_EVIDENCE_FIELD=/\.productId$/i;
const SNAPSHOT_EVIDENCE_FIELD=/\.(?:productId|shopId|title|name|market|capturedAt|collectedAt|priceValue|priceUsd|sales|sales7d|totalSales|gmv7dValue|gmv7dUsd|gmvValue|gmvUsd|rank|categoryRank|relatedCreators|relatedVideos|relatedLives|newCreators|newVideos|newLives|productCount|newProductCount|reviewCount|commissionRate)$/i;
const PROGRAM_EVIDENCE_FIELD=/\.(?:id|fact|interpretation|action|confidence|status|conclusion|count|median|share|rate|delta|totalSales|top1Share|top3Share|hhi|productCount|shopCount|market)$/i;

function compactValue(value){
  if(typeof value==="string"&&/^data:[^,]+;base64,/i.test(value))return "[商品原图作为独立图片输入附加]";
  if(Array.isArray(value))return value.map(item=>compactValue(item));
  if(value&&typeof value==="object")return Object.fromEntries(Object.entries(value).filter(([field])=>!/[Rr]awHtml|html|cookie|token|apiKey/.test(field)).map(([field,item])=>[field,compactValue(item)]));
  return value;
}

function compactEvidenceIndex(index={},includeValues=false){
  return Object.fromEntries(Object.entries(index).filter(([ref])=>{
    if(ref.startsWith("detail."))return true;
    if(/^archive\.|^officialExport\.|^productImage\./.test(ref))return !/imageUrl$/i.test(ref)||ref==="productImage.imageUrl";
    if(ref.startsWith("officialProduct."))return PRODUCT_EVIDENCE_FIELD.test(ref);
    if(ref.startsWith("fastmossSnapshot."))return SNAPSHOT_EVIDENCE_FIELD.test(ref);
    if(ref.startsWith("program.deterministicSections."))return false;
    if(/^program\.analysisInsights\.(?:findings|sectionInsights)\./.test(ref))return /\.(?:id|fact|interpretation|action|confidence|status)$/.test(ref);
    if(ref.startsWith("program.contentEvidenceAnalysis."))return /^program\.contentEvidenceAnalysis\.(?:coverage\.[^.]+\.(?:rows|rate)|findings\.\d+\.(?:id|label|evidenceLabel)|limitations\.\d+|productFamily|scopeStatus|sourcePolicy)$/.test(ref);
    if(ref.startsWith("program."))return PROGRAM_EVIDENCE_FIELD.test(ref)&&!ref.includes(".evidence.");
    return SNAPSHOT_EVIDENCE_FIELD.test(ref);
  }).map(([ref,entry])=>[ref,includeValues?compactValue(entry?.value):null]));
}

function compactInsightRows(rows=[]){
  return (Array.isArray(rows)?rows:[]).map(row=>{
    if(!row||typeof row!=="object")return row;
    return Object.fromEntries(["id","section","status","confidence","fact","interpretation","action"].flatMap(key=>Object.hasOwn(row,key)?[[key,compactValue(row[key])]]:[]));
  });
}

function compactProgramCalculations(program={}){
  const insights=program.analysisInsights||{},content=program.contentEvidenceAnalysis||{};
  return compactValue({
    analysisInsights:{
      schemaVersion:insights.schemaVersion,mode:insights.mode,generatedFrom:insights.generatedFrom,
      concentration:insights.concentration,coreCoverage:insights.coreCoverage,coverage:insights.coverage,targetCoverage:insights.targetCoverage,
      sensitivity:insights.sensitivity,overallDecision:insights.overallDecision,
      findings:compactInsightRows(insights.findings),
      sectionInsights:Object.fromEntries(Object.entries(insights.sectionInsights||{}).map(([key,rows])=>[key,compactInsightRows(rows)])),
    },
    contentEvidenceAnalysis:{
      version:content.version,sourcePolicy:content.sourcePolicy,scopeStatus:content.scopeStatus,productFamily:content.productFamily,
      coverage:content.coverage,limitations:content.limitations,
      findings:(Array.isArray(content.findings)?content.findings:[]).map(row=>({id:row?.id,label:row?.label,evidenceLabel:row?.evidenceLabel,metrics:row?.metrics})),
      creatorSegments:content.creatorSegments,
      reviewThemes:(Array.isArray(content.reviewThemes)?content.reviewThemes:[]).map(({samples,...row})=>row),
      videoArchetypes:(Array.isArray(content.videoArchetypes)?content.videoArchetypes:[]).map(({samples,...row})=>row),
    },
  });
}

function compactSnapshotHistory(value={}){
  return Object.fromEntries(Object.entries(value||{}).map(([kind,records])=>[kind,Object.fromEntries(Object.entries(records||{}).map(([id,rows])=>[id,(Array.isArray(rows)?rows:[]).slice(-2).map(row=>Object.fromEntries(Object.entries(row||{}).filter(([field])=>SNAPSHOT_FIELDS.has(field))))]))]));
}

function compactObject(record={},allowed=new Set()){
  return Object.fromEntries(Object.entries(record||{}).filter(([field,value])=>allowed.has(field)&&value!==undefined&&value!==null&&value!==""&&(!Array.isArray(value)||value.length)).map(([field,value])=>[field,compactValue(value)]));
}

function compactSnapshotRow(row){
  if(!row||typeof row!=="object")return null;
  return compactObject(row,SNAPSHOT_FIELDS);
}

function compactComparison(comparison={}){
  if(!comparison||typeof comparison!=="object")return null;
  return compactValue({
    state:comparison.state,
    reason:comparison.reason,
    blockedComparisons:comparison.blockedComparisons,
    periodMetadata:comparison.periodMetadata,
    changes:(Array.isArray(comparison.changes)?comparison.changes:[]).map(change=>compactObject(change,MONITOR_CHANGE_FIELDS)),
  });
}

function compactMonitoringEntity(row={},type="product"){
  const idField=type==="shop"?"shopId":"productId";
  return compactValue({
    [idField]:row[idField],
    identity:compactObject(row.identity,MONITOR_IDENTITY_FIELDS),
    snapshotBatchCount:row.snapshotBatchCount,
    officialBatchCount:row.officialBatchCount,
    isBaseline:row.isBaseline,
    previous:compactSnapshotRow(row.previous),
    current:compactSnapshotRow(row.current),
    changes:(Array.isArray(row.changes)?row.changes:[]).map(change=>compactObject(change,MONITOR_CHANGE_FIELDS)),
    missingFields:row.missingFields,
  });
}

function compactStageOneCandidateFacts(stage={}){
  if(!stage||typeof stage!=="object")return null;
  return compactValue({
    status:stage.status,
    blockingReasons:stage.blockingReasons,
    baselinePolicy:stage.baselinePolicy,
    comparisonPolicy:stage.comparisonPolicy,
    crossMarketNormalization:stage.crossMarketNormalization,
    products:(Array.isArray(stage.products)?stage.products:[]).map(row=>({
      ...compactObject(row,STAGE_PRODUCT_FIELDS),
      comparison:compactValue({state:row.comparison?.state,reason:row.comparison?.reason,blockedComparisons:row.comparison?.blockedComparisons}),
    })),
    shops:(Array.isArray(stage.shops)?stage.shops:[]).map(row=>({
      ...compactObject(row,STAGE_SHOP_FIELDS),
      comparison:compactValue({state:row.comparison?.state,reason:row.comparison?.reason,blockedComparisons:row.comparison?.blockedComparisons}),
    })),
    priorityStores:(Array.isArray(stage.priorityStores)?stage.priorityStores:[]).map(row=>compactObject(row,STAGE_PRIORITY_FIELDS)),
    productShopLinks:(Array.isArray(stage.productShopLinks)?stage.productShopLinks:[]).map(row=>compactObject(row,STAGE_LINK_FIELDS)),
  });
}

function compactProductFact(row={}){
  return Object.fromEntries(Object.entries(row).filter(([key])=>PRODUCT_FACT_FIELDS.has(key)).map(([key,value])=>[key,typeof value==="string"&&value.length>160?`${value.slice(0,157)}…`:value]));
}

export function compactGeminiBusinessAnalysisRequest(request={}){
  const input=compactValue(request.input||{});
  if(Array.isArray(input.officialProductFacts))input.officialProductFacts=input.officialProductFacts.map(compactProductFact);
  if(input.selectedFastMossSnapshots)input.selectedFastMossSnapshots=compactSnapshotHistory(input.selectedFastMossSnapshots);
  if(input.programCalculations)input.programCalculations=compactProgramCalculations(request.input?.programCalculations||{});
  if(Array.isArray(input.competitorProducts))input.competitorProducts=input.competitorProducts.map(row=>compactMonitoringEntity(row,"product"));
  if(Array.isArray(input.competitorShops))input.competitorShops=input.competitorShops.map(row=>compactMonitoringEntity(row,"shop"));
  if(input.stageOneCandidateFacts)input.stageOneCandidateFacts=compactStageOneCandidateFacts(input.stageOneCandidateFacts);
  // 给模型发送精简后的真实值目录。它必须逐字复制 ref；服务端仍使用完整索引复核。
  input.evidenceIndex=compactEvidenceIndex(request.input?.evidenceIndex||{},true);
  const outputSeed=request.outputSeed?compactValue(request.outputSeed):null;
  if(outputSeed&&Array.isArray(outputSeed.competitor_cleaning)){
    outputSeed.competitor_cleaning_requirement={mustCoverEveryProductId:outputSeed.competitor_cleaning.map(row=>row.product_id).filter(Boolean)};
    delete outputSeed.competitor_cleaning;
  }
  return {...request,input,outputSeed};
}

export function sanitizeGeminiBusinessAnalysisError(error,secret=geminiApiKey){
  let message=text(error?.message||error||"Gemini API 分析失败");
  const cause=text(error?.cause?.message);
  if(cause&&!message.includes(cause))message=`${message}（${cause}）`;
  if(secret)message=message.split(secret).join("[REDACTED]");
  return message.replace(/([?&](?:key|api_key)=)[^&\s]+/gi,"$1[REDACTED]");
}

export function geminiBusinessAnalysisRetryDelay(error={}){
  const status=Number(error?.status);
  // 高负载、限流和网关超时通常是短暂故障；恢复轮询一分钟后重试。
  // 配置、权限和输出契约错误继续长退避，避免错误配置反复消耗请求。
  return [408,429,500,502,503,504].includes(status)||error?.name==="TimeoutError"
    ? 60_000
    : 10*60_000;
}

function extractJson(value){
  const source=text(value).replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,"");
  try{return JSON.parse(source);}
  catch{
    const start=source.indexOf("{");
    if(start>=0){
      let depth=0,inString=false,escaped=false;
      for(let index=start;index<source.length;index+=1){
        const char=source[index];
        if(inString){
          if(escaped)escaped=false;
          else if(char==="\\")escaped=true;
          else if(char==='"')inString=false;
          continue;
        }
        if(char==='"'){inString=true;continue;}
        if(char==="{")depth+=1;
        else if(char==="}"&&--depth===0)return JSON.parse(source.slice(start,index+1));
      }
    }
    throw new Error("Gemini API 没有返回可解析的 JSON");
  }
}

function responseText(payload={}){
  return (payload.candidates||[]).flatMap(candidate=>candidate?.content?.parts||[]).map(part=>text(part?.text)).filter(Boolean).join("\n");
}

function productImagePart(request={}){
  const value=text(request.input?.productImageEvidence?.imageUrl||request.input?.archive?.product?.imageUrl);
  const match=/^data:([^;,]+);base64,(.+)$/is.exec(value);
  return match?{inlineData:{mimeType:match[1],data:match[2]}}:null;
}

export function downgradeUnsupportedMonitoringEvidence(analysis={},request={}){
  const evidenceIndex=request.input?.evidenceIndex||{},usable=new Set(Object.entries(evidenceIndex).flatMap(([ref,entry])=>{
    const value=entry&&typeof entry==="object"&&!Array.isArray(entry)&&Object.hasOwn(entry,"value")?entry.value:entry;
    return value===null||value===undefined||value===""||(Array.isArray(value)&&!value.length)?[]:[ref];
  })),output=structuredClone(analysis),downgraded=[];
  if(text(request.module)==="snapshot_screening"){
    const missing=[];
    if(!output.market_and_competition||typeof output.market_and_competition!=="object"||Array.isArray(output.market_and_competition)){
      output.market_and_competition={conclusion:"数据不足：Gemini 本次未返回市场与竞争概览",confidence:"insufficient",evidence:[]};missing.push("market_and_competition");
    }
    for(const field of ["product_and_shop_joint_signals","opportunities","risks"])if(!Array.isArray(output[field])){output[field]=[];missing.push(field);}
    if(!output.continue_monitoring||typeof output.continue_monitoring!=="object"||Array.isArray(output.continue_monitoring)){
      output.continue_monitoring={products:[],shops:[]};missing.push("continue_monitoring");
    }
    if(!output.content_and_creator_signals||typeof output.content_and_creator_signals!=="object"||Array.isArray(output.content_and_creator_signals)){
      output.content_and_creator_signals={conclusion:"数据不足：Gemini 本次未返回内容、达人或直播信号",evidence:[]};missing.push("content_and_creator_signals");
    }
    if(!Array.isArray(output.data_gaps))output.data_gaps=[];
    if(missing.length)output.data_gaps.push(`Gemini 本次未返回辅助板块：${missing.join("、")}；其余已完成结论继续回填`);
  }
  const refsForPrefix=(prefix,limit=6)=>{
    const preferred=[
      "current.totalSales","previous.totalSales","current.sales","previous.sales","current.gmvValue","previous.gmvValue",
      "current.relatedVideos","previous.relatedVideos","current.relatedCreators","previous.relatedCreators","current.relatedLives","previous.relatedLives",
      "current.totalRevenueValue","previous.totalRevenueValue","current.productCount","current.reviewCount","current.priceValue",
      "identity.productId","identity.shopId","identity.name","identity.title","identity.market",
    ];
    const matches=[
      ...preferred.map(field=>`${prefix}.${field}`).filter(ref=>usable.has(ref)),
      ...[...usable].filter(ref=>ref.startsWith(`${prefix}.`)),
    ];
    return [...new Set(matches)].slice(0,limit);
  };
  const resolveEntityId=(row,type)=>{
    const direct=text(type==="product"?(row?.product_id||row?.target):(row?.shop_id||row?.target));
    if(direct)return direct;
    const wanted=normalizedComparable(row?.name||row?.product||row?.shop||row?.store);
    if(!wanted)return "";
    const rows=type==="product"?(request.input?.competitorProducts||[]):(request.input?.competitorShops||[]);
    const matches=rows.filter(candidate=>{
      const identity=candidate?.identity||{};
      const candidateName=normalizedComparable(identity.name||identity.title||candidate?.name||candidate?.title);
      return candidateName&&(candidateName===wanted||candidateName.startsWith(wanted)||wanted.startsWith(candidateName));
    });
    if(matches.length!==1)return "";
    const identity=matches[0]?.identity||{};
    return text(type==="product"?(matches[0]?.productId||identity.productId||identity.id):(matches[0]?.shopId||identity.shopId||identity.sourceShopId||identity.id));
  };
  const entityEvidence=(row,label)=>{
    const target=text(row?.target),targetIsProduct=target&&refsForPrefix(`competitor.${encodeURIComponent(target)}`,1).length,targetIsShop=target&&refsForPrefix(`shop.${encodeURIComponent(target)}`,1).length;
    const type=row?.product_id||/priority_products|competitor_movers|product_findings/i.test(label)||targetIsProduct?"product":row?.shop_id||/priority_shops|priority_stores|shop_findings/i.test(label)||targetIsShop?"shop":"";
    if(!type)return [];
    const ids=[resolveEntityId(row,type),...(type==="shop"?(row?.related_product_ids||[]):[])].map(text).filter(Boolean);
    return [...new Set(ids.flatMap((id,index)=>refsForPrefix(`${index&&type==="shop"?"competitor":type==="product"?"competitor":"shop"}.${encodeURIComponent(id)}`)))].slice(0,8);
  };
  const repair=(row,label,{action=false}={})=>{
    if(!row||typeof row!=="object"||Array.isArray(row))return;
    const supplied=Array.isArray(row.evidence)?row.evidence.map(item=>text(typeof item==="string"?item:item?.ref)).filter(Boolean):[];
    const valid=[...new Set([...supplied.filter(ref=>usable.has(ref)),...entityEvidence(row,label)])];
    row.evidence=valid;
    if(valid.length||/(数据不足|暂无法判断|未采集|基线)/.test(text(action?row.reason:row.conclusion)))return;
    if(action)row.reason=`数据不足：${text(row.reason)||"缺少可验证证据"}`;
    else row.conclusion=`数据不足：${text(row.conclusion||row.statement||row.reason)||"缺少可验证证据"}`;
    downgraded.push(label);
  };
  const repairTree=(value,label)=>{
    if(!value||typeof value!=="object")return;
    if(Array.isArray(value)){value.forEach((item,index)=>repairTree(item,`${label}[${index}]`));return;}
    if(Object.hasOwn(value,"evidence"))repair(value,label,{action:/action/i.test(label)});
    for(const [key,item] of Object.entries(value))if(key!=="evidence")repairTree(item,`${label}.${key}`);
  };
  if(["snapshot_screening","priority_detail_synthesis"].includes(text(request.module))){
    repairTree(output,text(request.module));
  }else if(text(request.module)==="competitor_monitoring"){
    repair(output.market_status,"market_status");repair(output.price_analysis,"price_analysis");repair(output.content_signal,"content_signal");
    for(const field of ["competitor_movers","cross_country_signal","opportunities","risks"])(output[field]||[]).forEach((row,index)=>repair(row,`${field}[${index}]`));
  }else{
    repair(output.monitor_status,"monitor_status");
    for(const field of ["priority_stores","growth_signals","activity_signals","cross_country_signals"])(output[field]||[]).forEach((row,index)=>repair(row,`${field}[${index}]`));
  }
  if(!["snapshot_screening","priority_detail_synthesis"].includes(text(request.module)))(output.actions||[]).forEach((row,index)=>repair(row,`actions[${index}]`,{action:true}));
  if(downgraded.length){
    const gap=`Gemini 返回的 ${downgraded.join("、")} 缺少可验证证据引用，已降级为数据不足`;
    output.data_gaps=[...(Array.isArray(output.data_gaps)?output.data_gaps:[]),gap];
  }
  return output;
}

function plainObject(value){return Boolean(value&&typeof value==="object"&&!Array.isArray(value));}
function objectRows(value){
  const rows=Array.isArray(value)?value:plainObject(value)?[value]:[];
  return rows.filter(plainObject);
}
function combinedClaim(value,{confidence=false}={}){
  const source=plainObject(value)?value:{};
  return {...source,conclusion:text(source.conclusion||source.statement||source.reason)||"数据不足，暂无法判断",...(confidence?{confidence:text(source.confidence)||"insufficient"}:{}),evidence:Array.isArray(source.evidence)?source.evidence:[]};
}
function combinedClaimRows(value){return objectRows(value).map(row=>combinedClaim(row));}
function combinedActions(value){
  return objectRows(value).filter(row=>text(row.action)).slice(0,8).map(row=>({...row,priority:/^P[0-2]$/.test(text(row.priority))?text(row.priority):"P2",reason:text(row.reason)||"数据不足：尚缺少可验证的行动依据",evidence:Array.isArray(row.evidence)?row.evidence:[]}));
}

// 三份用户模板在同一次推理中有少量同名异形字段（例如商品总览的
// cross_country_signal 是对象，竞品模板中是数组）。这里仅校正 JSON
// 形状与空项，不创造业务判断；事实与 evidence 仍由后续门禁逐条复核。
export function normalizeCombinedSnapshotAnalysisShapes(analysis={},request={}){
  const output=structuredClone(plainObject(analysis)?analysis:{}),archiveProduct=request.input?.archive?.product||{},targetProduct=text(output.target_product||archiveProduct.name)||"未采集",targetMarket=text(output.target_market||request.input?.archive?.market||request.input?.archive?.targetMarket)||"未采集";
  const product=plainObject(output.product_overview)?output.product_overview:{};
  product.target_product=text(product.target_product)||targetProduct;product.target_market=text(product.target_market)||targetMarket;
  if(Array.isArray(product.cross_country_signal))product.cross_country_signal=product.cross_country_signal.find(plainObject)||{};
  output.product_overview=product;

  const competitor=plainObject(output.competitor_monitoring)?output.competitor_monitoring:{};
  competitor.target_product=text(competitor.target_product)||targetProduct;competitor.target_market=text(competitor.target_market)||targetMarket;
  competitor.market_status=combinedClaim(competitor.market_status,{confidence:true});
  competitor.price_analysis=combinedClaim(competitor.price_analysis,{confidence:true});
  competitor.content_signal=combinedClaim(competitor.content_signal);
  competitor.competitor_movers=combinedClaimRows(competitor.competitor_movers);
  competitor.cross_country_signal=combinedClaimRows(competitor.cross_country_signal);
  competitor.opportunities=combinedClaimRows(competitor.opportunities);competitor.risks=combinedClaimRows(competitor.risks);
  competitor.data_gaps=Array.isArray(competitor.data_gaps)?competitor.data_gaps:[];competitor.actions=combinedActions(competitor.actions).slice(0,5);
  output.competitor_monitoring=competitor;

  const shop=plainObject(output.competitor_shop_monitoring)?output.competitor_shop_monitoring:{};
  shop.target_product=text(shop.target_product)||targetProduct;shop.target_market=text(shop.target_market)||targetMarket;
  shop.monitor_status=combinedClaim(shop.monitor_status,{confidence:true});shop.market_store_summary=plainObject(shop.market_store_summary)?shop.market_store_summary:{};
  shop.priority_stores=combinedClaimRows(shop.priority_stores);shop.growth_signals=combinedClaimRows(shop.growth_signals);
  shop.activity_signals=combinedClaimRows(shop.activity_signals);shop.cross_country_signals=combinedClaimRows(shop.cross_country_signals);
  shop.data_quality_warnings=Array.isArray(shop.data_quality_warnings)?shop.data_quality_warnings:[];shop.data_gaps=Array.isArray(shop.data_gaps)?shop.data_gaps:[];shop.actions=combinedActions(shop.actions).slice(0,5);
  output.competitor_shop_monitoring=shop;
  return output;
}

const PRODUCT_CONFIDENCE_MAP=new Map([
  ["高","high"],["较高","high"],["high","high"],
  ["中","medium"],["中等","medium"],["medium","medium"],
  ["低","low"],["较低","low"],["low","low"],
  ["数据不足","insufficient"],["不足","insufficient"],["insufficient","insufficient"],
]);
const PRODUCT_MARKET_STATUSES=new Set(["🟢 目标市场已验证","🟡 海外已验证，本地待验证","🟠 单品验证","🔴 竞争强 / 进入谨慎","⚪ 数据不足"]);
const PRODUCT_DECISIONS=new Set(["🟢 加入重点测试","🟡 小规模测试","🟠 继续观察","🔴 暂不进入","⚪ 先补数据"]);
const PRODUCT_STAGES=new Set(["待评估","待补数据","测试准备","小规模测试","重点测试","放量观察","暂停","淘汰"]);
const PRODUCT_PRICE_STATUSES=new Set(["🟢 可形成价格参考","🟡 仅可辅助参考","⚪ 数据不足，暂无法判断"]);
const PRODUCT_RELEVANCE=new Set(["A","B","C","D","E","pending"]);

function normalizedConfidence(value){
  const source=text(value).replace(/^[🟢🟡🟠🔴⚪]\s*/,"");
  if(PRODUCT_CONFIDENCE_MAP.has(source))return PRODUCT_CONFIDENCE_MAP.get(source);
  if(/不足|无法判断|未采集/.test(source))return "insufficient";
  if(/高|strong/i.test(source))return "high";
  if(/中|一定依据|moderate/i.test(source))return "medium";
  if(/低|weak/i.test(source))return "low";
  return "insufficient";
}

function normalizedComparable(value){
  return text(value).normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,"");
}

function productEvidenceFallback(keys,kind="general"){
  const patterns={
    identification:[/^productImage\./,/^archive\.product\.(?:name|category|description|keywords|imageUrl)$/],
    market:[/^program\.analysisInsights\.concentration\.target\.(?:totalSales|top1Share|top3Share|activeIndependentShopCount|productCount)$/,/^archive\.market$/],
    price:[/^program\.analysisInsights\..*(?:price|Price).*(?:median|count|rate|share)$/,/^archive\.product\.(?:currentPrice|plannedPrice|currency)$/],
    content:[/^program\.contentEvidenceAnalysis\.coverage\..*(?:rows|rate|available)$/,/^fastmossSnapshot\..*\.(?:relatedCreators|relatedVideos|relatedLives|newCreators|newVideos|newLives)$/],
    cross:[/^program\.analysisInsights\.concentration\..*\.(?:market|totalSales|top1Share|top3Share)$/,/^officialProduct\..*\.market$/],
    general:[/^program\.analysisInsights\.coreCoverage\..*\.rate$/,/^archive\.product\.name$/,/^archive\.market$/],
  };
  for(const pattern of patterns[kind]||patterns.general){
    const found=keys.find(key=>pattern.test(key));
    if(found)return [found];
  }
  return keys.length?[keys[0]]:[];
}

/**
 * Gemini may return readable labels instead of contract enums, invent friendly
 * evidence aliases, or omit an XLSX product id. Keep the persistence schema
 * valid, but do not rewrite Gemini's business conclusion merely because its
 * evidence label is not an exact evidence-index path. In that case we attach
 * the nearest real input reference for traceability and preserve the result.
 */
export function sanitizeGeminiProductOverviewAnalysis(analysis={},request={}){
  const output=structuredClone(analysis&&typeof analysis==="object"?analysis:{});
  const evidenceIndex=request.input?.evidenceIndex||{},keys=Object.keys(evidenceIndex),allowed=new Set(keys);
  const suppliedRefs=value=>(Array.isArray(value)?value:[]).map(item=>text(typeof item==="string"?item:item?.ref)).filter(Boolean);
  const aliases=new Map();
  for(const [ref,entry] of Object.entries(evidenceIndex)){
    if(!/\.id$/.test(ref)||!text(entry?.value))continue;
    const alias=text(entry.value),prefix=ref.slice(0,-3);
    const preferred=[`${prefix}.fact`,`${prefix}.interpretation`,`${prefix}.status`,`${prefix}.confidence`,ref].filter(candidate=>allowed.has(candidate));
    aliases.set(alias,[...new Set([...(aliases.get(alias)||[]),...preferred])].slice(0,5));
  }
  const repairEvidence=(row,label,{textKey="conclusion",kind="general",required=true}={})=>{
    if(!row||typeof row!=="object"||Array.isArray(row))return;
    const supplied=suppliedRefs(row.evidence),valid=[...new Set(supplied.flatMap(ref=>allowed.has(ref)?[ref]:(aliases.get(ref)||[])))];
    if(valid.length){row.evidence=valid;return;}
    row.evidence=required?productEvidenceFallback(keys,kind):[];
  };

  if(output.product_identification)repairEvidence(output.product_identification,"product_identification",{textKey:"uncertainty",kind:"identification"});
  if(output.market_status){
    output.market_status.status=PRODUCT_MARKET_STATUSES.has(text(output.market_status.status))?text(output.market_status.status):"⚪ 数据不足";
    output.market_status.confidence=normalizedConfidence(output.market_status.confidence);
    repairEvidence(output.market_status,"market_status",{kind:"market"});
  }
  if(output.current_decision){
    output.current_decision.status=PRODUCT_DECISIONS.has(text(output.current_decision.status))?text(output.current_decision.status):"⚪ 先补数据";
    output.current_decision.confidence=normalizedConfidence(output.current_decision.confidence);
    repairEvidence(output.current_decision,"current_decision",{textKey:"reason",kind:"market"});
  }
  if(output.operation_stage){
    if(!PRODUCT_STAGES.has(text(output.operation_stage.current_stage)))output.operation_stage.current_stage="待补数据";
    if(!PRODUCT_STAGES.has(text(output.operation_stage.next_stage)))output.operation_stage.next_stage="待评估";
    repairEvidence(output.operation_stage,"operation_stage",{textKey:"stage_reason",kind:"general"});
  }

  if(output.market_overview&&typeof output.market_overview==="object"){
    output.market_overview.decision_metrics=(Array.isArray(output.market_overview.decision_metrics)?output.market_overview.decision_metrics:[])
      .filter(metric=>metric&&typeof metric==="object"&&!Array.isArray(metric)&&text(metric.label)&&metric.value!==null&&metric.value!==undefined&&text(metric.scope))
      .slice(0,6)
      .map(metric=>{
        const valid=suppliedRefs(metric.evidence).flatMap(ref=>allowed.has(ref)?[ref]:(aliases.get(ref)||[]));
        return valid.length?{...metric,evidence:[...new Set(valid)]}:null;
      }).filter(Boolean);
    if(!output.market_overview.decision_metrics.length){
      const concentration=request.input?.programCalculations?.analysisInsights?.concentration?.target||{};
      const metricDefinitions=[
        ["目标市场A/B样本",concentration.productCount,"productCount","当前郑和官方总表中目标市场A/B商品"],
        ["目标市场近7天销量",concentration.totalSales,"totalSales","目标市场A/B商品近7天销量合计"],
        ["有销量独立店铺",concentration.activeIndependentShopCount,"activeIndependentShopCount","目标市场A/B商品所属独立店铺"],
        ["TOP1销量占比",concentration.top1Share,"top1Share","目标市场A/B商品近7天销量"],
        ["TOP3销量占比",concentration.top3Share,"top3Share","目标市场A/B商品近7天销量"],
      ];
      output.market_overview.decision_metrics=metricDefinitions.flatMap(([label,value,field,scope])=>{
        const ref=`program.analysisInsights.concentration.target.${field}`;
        return value===null||value===undefined||!allowed.has(ref)?[]:[{label,value,scope,evidence:[ref]}];
      }).slice(0,6);
    }
  }

  const facts=Array.isArray(request.input?.officialProductFacts)?request.input.officialProductFacts:[];
  output.priority_competitors=(Array.isArray(output.priority_competitors)?output.priority_competitors:[]).slice(0,3).map(row=>{
    if(!row||typeof row!=="object"||Array.isArray(row))return null;
    let fact=facts.find(item=>text(item.productId)===text(row.product_id));
    if(!fact){
      const title=normalizedComparable(row.product),store=normalizedComparable(row.store),market=normalizedComparable(row.market);
      const matches=facts.filter(item=>{
        const candidateTitle=normalizedComparable(item.title||item.name),candidateStore=normalizedComparable(item.shop||item.shopName),candidateMarket=normalizedComparable(item.market||item.marketCode);
        const titleMatches=title&&candidateTitle&&(title===candidateTitle||candidateTitle.startsWith(title)||title.startsWith(candidateTitle));
        return titleMatches&&(!store||store===candidateStore)&&(!market||market===candidateMarket);
      });
      if(matches.length===1)fact=matches[0];
    }
    if(!fact?.productId)return null;
    const prefix=`officialProduct.${fact.productId}`,factRefs=["productId","title","shop","market","sales7d","gmv7dValue","priceValue","relatedCreators","relatedVideos"]
      .map(field=>`${prefix}.${field}`).filter(ref=>allowed.has(ref));
    row.product_id=text(fact.productId);
    row.product=text(fact.title||fact.name)||text(row.product)||"未采集";
    row.store=text(fact.shop||fact.shopName)||text(row.store)||"未采集";
    row.market=text(fact.market||fact.marketCode)||text(row.market)||"未采集";
    row.relevance=PRODUCT_RELEVANCE.has(text(row.relevance))?text(row.relevance):"pending";
    row.evidence=[...new Set([...suppliedRefs(row.evidence).flatMap(ref=>allowed.has(ref)?[ref]:(aliases.get(ref)||[])),...factRefs])];
    return row;
  }).filter(Boolean);

  if(output.difference_question)repairEvidence(output.difference_question,"difference_question",{textKey:"question",kind:"market",required:Boolean(text(output.difference_question.question))});
  if(output.price_analysis){
    output.price_analysis.status=PRODUCT_PRICE_STATUSES.has(text(output.price_analysis.status))?text(output.price_analysis.status):"⚪ 数据不足，暂无法判断";
    output.price_analysis.confidence=normalizedConfidence(output.price_analysis.confidence);
    repairEvidence(output.price_analysis,"price_analysis",{kind:"price"});
  }
  if(output.content_signal)repairEvidence(output.content_signal,"content_signal",{kind:"content"});
  if(output.cross_country_signal)repairEvidence(output.cross_country_signal,"cross_country_signal",{kind:"cross"});
  for(const field of ["opportunities","risks"]){
    output[field]=(Array.isArray(output[field])?output[field]:[]).slice(0,3).map((row,index)=>{
      const normalized=row&&typeof row==="object"&&!Array.isArray(row)?row:{conclusion:text(row)||"数据不足，暂无法判断"};
      repairEvidence(normalized,`${field}[${index}]`,{kind:"general"});
      return normalized;
    });
  }
  output.data_gaps=(Array.isArray(output.data_gaps)?output.data_gaps:[]).map(row=>row&&typeof row==="object"&&!Array.isArray(row)?row:{missing_data:text(row)||"未采集",impact:"影响当前判断置信度",next_action:"补齐对应官方数据"});
  if(output.business_action){
    repairEvidence(output.business_action,"business_action",{textKey:"reason",kind:"general"});
    if(output.operation_stage){output.business_action.current_stage=output.operation_stage.current_stage;output.business_action.next_stage=output.operation_stage.next_stage;}
  }
  output.intelligence_actions=(Array.isArray(output.intelligence_actions)?output.intelligence_actions:[]).slice(0,2);
  output.intelligence_actions.forEach((row,index)=>repairEvidence(row,`intelligence_actions[${index}]`,{textKey:"reason",kind:"general"}));
  if(output.current_decision?.status==="⚪ 先补数据"&&output.operation_stage){
    output.operation_stage.current_stage="待补数据";
    if(output.business_action)output.business_action.current_stage="待补数据";
  }
  return output;
}

function fixedIdentity(request={},kind="product_overview",modelLabel=""){
  const monitoring=kind==="monitoring";
  return {
    schemaVersion:monitoring?CODEX_MONITORING_ANALYSIS_SCHEMA:CODEX_PRODUCT_ANALYSIS_SCHEMA,
    status:"completed",
    author:monitoring?MONITORING_ANALYSIS_AI_AUTHOR:PRODUCT_ANALYSIS_AI_AUTHOR,
    ...(monitoring?{module:text(request.module)}:{}),
    monitorId:text(request.monitorId||request.input?.monitorId),
    promptId:text(request.promptId),
    promptVersion:text(request.promptVersion),
    promptHash:text(request.promptHash),
    inputFingerprint:text(request.inputFingerprint),
    generatedAt:new Date().toISOString(),
    analysisProvider:"gemini-api",
    modelLabel:text(modelLabel||geminiBusinessAnalysisModel),
  };
}

export function buildGeminiBusinessAnalysisPrompt(request={},kind="product_overview"){
  const compactRequest=compactGeminiBusinessAnalysisRequest(request),identity=fixedIdentity(request,kind,geminiBusinessAnalysisModel);
  return [
    request.prompt,
    "",
    "【本次任务】",
    "根据下面唯一允许使用的 input 生成最终分析 JSON。不要解释分析过程，不要输出 Markdown。",
    `顶层身份字段必须原样使用：${JSON.stringify(identity)}`,
    compactRequest.outputContract?`输出结构约束：${JSON.stringify(compactRequest.outputContract)}`:"",
    compactRequest.outputSeed?`输出种子仅用于结构与身份参考，pending 和草稿文案不是最终结论：${JSON.stringify(compactRequest.outputSeed)}`:"",
    kind==="product_overview"?"为控制接口输入与输出额度，本次不要输出 competitor_cleaning；服务端会从完整官方 XLSX 逐行种子补齐 pending 清洗记录。除此字段外，输出契约中的所有顶层与嵌套字段必须完整返回，禁止返回空对象。":text(request.module)==="snapshot_screening"?"这是一次联合快照分析。必须完整返回 product_overview、competitor_monitoring、competitor_shop_monitoring 以及重点筛选字段；product_overview.competitor_cleaning 无需返回，服务端会从完整官方 XLSX 种子补齐。三组结果来自同一次推理，但必须按各自模板和字段分别输出。":"target_product、target_market 和每个非数据不足判断的 evidence 都必须返回；evidence 必须从 input.evidenceIndex 的键中选择。",
    "input.evidenceIndex 是可引用的证据 ref 目录；事实值位于 input 的建档、商品、快照和规则计算字段中。优先在 evidence 中逐字复制对应的完整键，服务端会对简称做映射并补充真实输入来源。",
    "只有 input 中确实没有支持某项判断的数据时才写数据不足；不要仅因 evidence 路径拿不准而把已有数据和分析结论降级为数据不足。",
    `input：${JSON.stringify(compactRequest.input)}`,
  ].filter(Boolean).join("\n");
}

export async function generateGeminiBusinessAnalysis(request={},options={}){
  const apiKey=text(options.apiKey||geminiApiKey),model=text(options.model||geminiBusinessAnalysisModel),fetchImpl=options.fetchImpl||fetch;
  if(!apiKey)throw Object.assign(new Error("服务器未配置 GEMINI_API_KEY，不能生成经营分析"),{status:503,code:"gemini_not_configured"});
  const attempts=Math.max(1,Math.min(3,Number(options.attempts??process.env.GEMINI_BUSINESS_ANALYSIS_ATTEMPTS)||2));
  const fallbackModels=[...(Array.isArray(options.fallbackModels)?options.fallbackModels:text(process.env.GEMINI_BUSINESS_ANALYSIS_FALLBACK_MODELS||"gemini-3-flash-preview").split(","))].map(text).filter(value=>value&&value!==model);
  let lastError;
  for(let attempt=1;attempt<=attempts;attempt+=1){
    try{
      const requestModel=attempt===1?model:(fallbackModels[attempt-2]||model);
      const imagePart=productImagePart(request);
      const defaultMaxOutputTokens=text(request.module)==="snapshot_screening"?24576:16384;
      const response=await fetchImpl(`${apiBase}/v1beta/models/${encodeURIComponent(requestModel)}:generateContent`,{
        method:"POST",
        headers:{"content-type":"application/json","x-goog-api-key":apiKey},
        body:JSON.stringify({
          contents:[{role:"user",parts:[{text:buildGeminiBusinessAnalysisPrompt(request,options.kind)},...(imagePart?[imagePart]:[])]}],
          generationConfig:{
            temperature:0.1,
            responseMimeType:"application/json",
            maxOutputTokens:Math.max(8192,Number(options.maxOutputTokens??process.env.GEMINI_BUSINESS_ANALYSIS_MAX_OUTPUT_TOKENS)||defaultMaxOutputTokens),
          },
        }),
        signal:AbortSignal.timeout(Math.max(30000,Number(options.timeoutMs??process.env.GEMINI_BUSINESS_ANALYSIS_TIMEOUT_MS)||180000)),
      });
      const payload=await response.json().catch(()=>({}));
      if(!response.ok)throw Object.assign(new Error(payload?.error?.message||`Gemini API 返回 HTTP ${response.status}`),{status:response.status});
      const raw=extractJson(responseText(payload)),parsed=raw?.analysis&&typeof raw.analysis==="object"?raw.analysis:raw,shapeNormalized=options.kind==="monitoring"&&text(request.module)==="snapshot_screening"?normalizeCombinedSnapshotAnalysisShapes(parsed,request):parsed,analysis=options.kind==="monitoring"?downgradeUnsupportedMonitoringEvidence(shapeNormalized,request):sanitizeGeminiProductOverviewAnalysis(shapeNormalized,request),archiveProduct=request.input?.archive?.product||{};
      if(options.kind==="monitoring"&&text(request.module)==="snapshot_screening"&&analysis?.product_overview){
        analysis.product_overview=sanitizeGeminiProductOverviewAnalysis(analysis.product_overview,request);
      }
      // 全量清洗行来自已校验官方 XLSX 的服务端种子。模型请求只收到需覆盖的 ID，
      // 不能让它省略、截断或编造 447/2000 行清单；AI 负责其余经营判断。
      const cleaning=options.kind==="product_overview"&&Array.isArray(request.outputSeed?.competitor_cleaning)
        ?request.outputSeed.competitor_cleaning
        :analysis?.competitor_cleaning;
      return {...analysis,...fixedIdentity(request,options.kind,payload.modelVersion||requestModel),target_product:text(analysis?.target_product||archiveProduct.name)||"未采集",target_market:text(analysis?.target_market||request.input?.archive?.market||request.input?.archive?.targetMarket)||"未采集",...(options.kind==="product_overview"?{competitor_cleaning:cleaning}:{})};
    }catch(error){
      lastError=error;
      const retryable=[408,409,429,500,502,503,504].includes(Number(error?.status))||error?.name==="TimeoutError";
      if(!retryable||attempt===attempts)break;
      await new Promise(resolve=>setTimeout(resolve,Math.min(5000,500*2**(attempt-1))));
    }
  }
  throw Object.assign(new Error(sanitizeGeminiBusinessAnalysisError(lastError,apiKey)),{status:Number(lastError?.status)||502,code:"gemini_business_analysis_failed"});
}

export async function repairGeminiBusinessAnalysis(request={},analysis={},validationError,options={}){
  const errors=sanitizeGeminiBusinessAnalysisError(validationError).slice(0,12_000);
  const repaired=await generateGeminiBusinessAnalysis({
    ...request,
    prompt:`${request.prompt}\n\n【上次结果纠错】上次 JSON 未通过服务端回填门禁。请完整重写最终 JSON，不要解释；只使用原 input 和允许的 evidence ref。具体错误：${errors}`,
    outputSeed:{...analysis,competitor_cleaning:request.outputSeed?.competitor_cleaning},
  },{...options,attempts:1});
  const merge=(base,patch)=>{
    if(!patch||typeof patch!=="object"||Array.isArray(patch))return patch===undefined?base:patch;
    const source=base&&typeof base==="object"&&!Array.isArray(base)?base:{};
    return Object.fromEntries([...new Set([...Object.keys(source),...Object.keys(patch)])].map(key=>[key,Object.hasOwn(patch,key)?merge(source[key],patch[key]):source[key]]));
  };
  return options.kind==="monitoring"?downgradeUnsupportedMonitoringEvidence(merge(analysis,repaired),request):repaired;
}
