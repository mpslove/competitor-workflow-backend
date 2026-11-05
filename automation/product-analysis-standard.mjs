import { createHash } from "node:crypto";
import {
  buildDetailedProductAnalysisResult,
  buildProductSpecificDecisionSupport,
} from "./product-analysis-detailed-result.mjs";
import { buildCodexTemplateAnalysis } from "./codex-product-analysis.mjs";
import { refreshCodexMonitoringAnalysisStates } from "./codex-monitoring-analysis.mjs";

export const PRODUCT_ANALYSIS_STANDARD_VERSION = "tiktok-shop-global-product-analysis.v1.8";
const PRODUCT_ANALYSIS_RULE_REVISION = "2026-09-02.cross-field-evidence-synthesis.v3";

export const PRODUCT_ANALYSIS_STANDARD = Object.freeze({
  version:PRODUCT_ANALYSIS_STANDARD_VERSION,
  name:"TikTok Shop 全球商品分析工作台统一口径",
  sourceDocument:"TikTok Shop 全球商品分析工作台｜迁移交接说明",
  classificationClasses:["A","B","C","D","E"],
  coreClasses:["A","B"],
  conclusionLabels:["数据事实","高相关","AI推断","测试建议"],
  truthPolicy:{demoData:false,missingAsZero:false,firstSnapshotIsChange:false,singleSnapshotTrend:false,crossCurrencyTotals:false},
  outputs:["analysis_report.md","analysis_summary.json","analysis_detail.xlsx","monitoring_list.xlsx"],
});

const STAGE_FOCUS = Object.freeze({
  pending_evaluation:["市场需求","竞争强度","进入门槛","可迁移结构","是否值得做"],
  pending_listing:["首发SKU","动态价格情景","产品差异","详情页","首批素材","合规","成本","Go/No-Go条件"],
  testing:["曝光到支付漏斗","实际成交价","贡献利润","素材与达人测试","起量信号"],
  scaling:["边际利润","素材衰减","达人扩展","库存与退款","竞争反应","单素材依赖"],
  stable:["SKU矩阵","利润款与引流款","复购","库存周转","品牌防守","跨国复制"],
  paused_or_rejected:["市场失败原因","产品失败原因","价格与内容问题","利润与供应链问题","调整或退出条件"],
});

const STOPWORDS = new Set([
  "the","and","for","with","from","into","this","that","set","kit","pack","pcs","piece","new","sale","combo","best","seller","official","shop","store","product","products",
  "商品","产品","套装","组合","官方","旗舰店","专卖店","全球","市场","用品","工具",
]);

const GENERIC_FEATURE_TOKENS = new Set([
  "brush","sikat","silicone","silicon","clean","cleaner","cleaning","tool","tools","soft","mini","portable","set","kit","pack","pcs",
  "berus","basuh","bersih","mandi","sabun","silikon","lembut","muka","kulit","alat","penjagaan","urut","bentuk","keping","spon","spons","busa",
  "cepillo","limpieza","limpiador","silicona","suave","escova","limpeza","macio","banho","rosto","facial","corpo","body","bath","shower",
  "刷","清洁","硅胶","工具","用品","套装","组合","便携","柔软",
]);

const MARKET_CURRENCIES = Object.freeze({
  美国:"USD",英国:"GBP",欧盟:"EUR",德国:"EUR",法国:"EUR",西班牙:"EUR",意大利:"EUR",荷兰:"EUR",葡萄牙:"EUR",比利时:"EUR",奥地利:"EUR",波兰:"PLN",匈牙利:"HUF",捷克:"CZK",
  印尼:"IDR",马来西亚:"MYR",菲律宾:"PHP",泰国:"THB",越南:"VND",新加坡:"SGD",日本:"JPY",巴西:"BRL",墨西哥:"MXN",
});

const numberOrNull = value => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const text = value => String(value ?? "").trim();
const unique = values => [...new Set((values || []).filter(Boolean))];
const list = value => unique(Array.isArray(value)?value.map(text):text(value).split(/[,，;；|\n]+/).map(text));
const stableProductKey = product => text(product?.id || product?.productId || product?.productUrl);
const productKey = product => text(product?.id || product?.productId || product?.productUrl || product?.title);
const numberField = (record, keys) => {
  for (const key of keys) { const value=numberOrNull(record?.[key]); if(value!==null)return value; }
  return null;
};
const salesOf = product => numberField(product,["sales7d","sales"]);
const gmvOf = product => numberField(product,["gmv7dValue","gmvValue","gmv7dUsd","gmvUsd"]);
const priceOf = product => numberField(product,["priceValue","priceUsd","price"]);
const totalSalesOf = product => numberField(product,["totalSales","salesTotal","cumulativeSales"]);

const VERIFIED_OFFICIAL_EXPORT_SCHEMA="verified-official-product-export.v1";
const OFFICIAL_EXPORT_PROVIDER_CONTRACTS=Object.freeze({
  fastmoss:{singleSourceType:"fastmoss_product_search_workbook",singleCollectionMode:"fastmoss_workbook_export",packageSourceType:"fastmoss_official_export_package",packageCollectionMode:"fastmoss_workbook_export_package"},
  zhenghe:{singleSourceType:"zhenghe_product_search_workbook",singleCollectionMode:"zhenghe_workbook_export",packageSourceType:"zhenghe_official_export_package",packageCollectionMode:"zhenghe_workbook_export_package"},
});
const isAbsolutePortablePath=value=>/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(text(value));
const isSha256=value=>/^[a-f\d]{64}$/i.test(text(value));
const portableBaseName=value=>text(value).split(/[\\/]/).at(-1)||"";
const isIsoTimestamp=value=>Number.isFinite(Date.parse(text(value)));
const VERIFIED_EXPORT_PROVENANCE=new Set(["current_bound_export","recovered_existing_export"]);
const coverageValue=value=>{
  const expected=numberOrNull(value?.expected),matched=numberOrNull(value?.matched);
  if(expected===null||matched===null||!Number.isInteger(expected)||!Number.isInteger(matched)||expected<0||matched<0||matched>expected)return null;
  return {expected,matched,rate:expected?matched/expected:1,missing:expected-matched};
};

function officialExportEvidence(monitor = {}) {
  // This synchronous gate never probes the filesystem. It trusts only metadata
  // issued by the asynchronous import/rebuild preflight after the workbook bytes,
  // parsed rows, hashes and monitor coverage have all been verified.
  const verified=monitor.sourceMeta?.verifiedOfficialProductExport&&typeof monitor.sourceMeta.verifiedOfficialProductExport==="object"
    ? monitor.sourceMeta.verifiedOfficialProductExport:{};
  const provider=text(verified.provider).toLowerCase(),contract=OFFICIAL_EXPORT_PROVIDER_CONTRACTS[provider];
  const sourceType=text(verified.sourceType),collectionMode=text(verified.collectionMode);
  const packageMode=Boolean(contract&&sourceType===contract.packageSourceType&&collectionMode===contract.packageCollectionMode);
  const singleMode=Boolean(contract&&sourceType===contract.singleSourceType&&collectionMode===contract.singleCollectionMode);
  const sourceFile=text(verified.sourceFile),sourceFiles=Array.isArray(verified.sourceFiles)?verified.sourceFiles.map(text):[];
  const files=Array.isArray(verified.files)?verified.files:[];
  const rowCount=numberOrNull(verified.rowCount),productCount=numberOrNull(verified.productCount);
  const candidateCoverage=coverageValue(verified.candidateCoverage),selectedCoverage=coverageValue(verified.selectedCoverage);
  const expectedProvider=text(monitor.discoveryProvider||monitor.imageSearch?.provider).toLowerCase();
  const pathContractValid=Boolean(
    sourceFile&&isAbsolutePortablePath(sourceFile)&&sourceFiles.length&&sourceFiles[0]===sourceFile&&
    sourceFiles.every(isAbsolutePortablePath)&&new Set(sourceFiles).size===sourceFiles.length
  );
  const memberContractValid=Boolean(
    files.length===sourceFiles.length&&files.every((member,index)=>{
      const memberPath=text(member?.sourceFile),memberRows=numberOrNull(member?.rowCount),memberProducts=numberOrNull(member?.productCount);
      return memberPath===sourceFiles[index]&&text(member?.fileName)===portableBaseName(memberPath)&&isSha256(member?.fileHash)&&Number.isInteger(memberRows)&&memberRows>0&&Number.isInteger(memberProducts)&&memberProducts>0;
    })
  );
  const memberRowCount=files.reduce((sum,member)=>sum+(numberOrNull(member?.rowCount)||0),0);
  const memberProductCount=files.reduce((sum,member)=>sum+(numberOrNull(member?.productCount)||0),0);
  const packageManifestHash=createHash("sha256").update(JSON.stringify(files.map(member=>[text(member?.fileName),text(member?.fileHash)]).sort((left,right)=>left[0].localeCompare(right[0])))).digest("hex");
  const commonVerified=Boolean(
    text(verified.schemaVersion)===VERIFIED_OFFICIAL_EXPORT_SCHEMA&&text(verified.status).toLowerCase()==="verified"&&
    contract&&(!expectedProvider||provider===expectedProvider)&&pathContractValid&&memberContractValid&&isSha256(verified.fileHash)&&
    Number.isInteger(rowCount)&&rowCount>0&&Number.isInteger(productCount)&&productCount>0&&
    candidateCoverage?.expected>0&&selectedCoverage&&
    isIsoTimestamp(verified.collectedAt)&&isIsoTimestamp(verified.verifiedAt)&&VERIFIED_EXPORT_PROVENANCE.has(text(verified.provenance))
  );
  const singleVerified=Boolean(commonVerified&&singleMode&&sourceFiles.length===1&&files.length===1&&verified.fileHash===files[0].fileHash&&rowCount===files[0].rowCount&&productCount===files[0].productCount);
  const packageVerified=Boolean(commonVerified&&packageMode&&rowCount===memberRowCount&&productCount===memberProductCount&&text(verified.fileHash)===packageManifestHash);
  const available=singleVerified||packageVerified;
  const verifiedSourceFiles=available?sourceFiles:[];
  return {
    available,
    mode:packageVerified?"verified_official_export_package":singleVerified?"verified_official_export_file":"missing",
    packageVerified,
    sourceFiles:verifiedSourceFiles,
    sourceFile:verifiedSourceFiles[0]||"",
    sourceFileNames:verifiedSourceFiles.map(file=>file.split(/[\\/]/).at(-1)||file),
    exportedCount:available?rowCount:null,
    productCount:available?productCount:null,
    collectedAt:available?text(verified.collectedAt):"",
    source:available?text(verified.source||monitor.sourceMeta?.source||monitor.source):"",
    provider:available?provider:"",
    sourceType:available?sourceType:"",
    collectionMode:available?collectionMode:"",
    candidateCoverage:available?candidateCoverage:null,
    selectedCoverage:available?selectedCoverage:null,
    missingCandidateProductIds:available?unique((verified.missingCandidateProductIds||[]).map(text)):[],
    missingSelectedProductIds:available?unique((verified.missingSelectedProductIds||[]).map(text)):[],
    verificationStatus:text(verified.status)||"missing",
  };
}

function normalizedTokens(value) {
  return unique(text(value).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(token=>token.length>1&&!STOPWORDS.has(token)&&!/^\d+$/.test(token)));
}

function tokenSimilar(left, right) {
  const a=text(left).toLowerCase(),b=text(right).toLowerCase();if(!a||!b)return false;if(a===b)return true;
  const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(`${a}${b}`),minimum=cjk?2:5;
  return a.length>=minimum&&b.length>=minimum&&(a.includes(b)||b.includes(a));
}

function categoryParts(value) {
  return text(value).toLowerCase().split(/\s*(?:>|›|／|\/|-|—)\s*/).filter(Boolean);
}

function displayCategoryParts(value) {
  return text(value).split(/\s*(?:>|›|／|\/|-|—)\s*/).map(text).filter(Boolean);
}

function conciseArchiveCoreFunction(input = {}) {
  const explicit=text(input.coreFunction);
  if(explicit)return {value:explicit.slice(0,48),sourceField:"product.coreFunction",evidenceLabel:"数据事实"};
  const problem=list(input.problemsSolved)[0];
  if(problem&&problem.length<=40)return {value:problem,sourceField:"product.problemsSolved",evidenceLabel:"数据事实"};
  const description=text(input.description).replace(/[。.!！；;].*$/u,"").replace(/^用于/u,"").trim();
  if(description&&description.length<=40&&/(清洁|护理|充电|收纳|佩戴|装饰|固定|切割|测量|烹饪|储存|喂食|按摩|去角质|防护|美化|clean|charge|store|wear|decorat|massage)/i.test(description)){
    return {value:description,sourceField:"product.description",evidenceLabel:"数据事实"};
  }
  return null;
}

function conciseCoreFunctionFromStructure(value) {
  const structure=text(value);
  const rules=[
    [/手环|手链|bracelet/i,"手腕佩戴与装饰"],
    [/项链|necklace/i,"颈部佩戴与装饰"],
    [/耳环|耳饰|earring/i,"耳部佩戴与装饰"],
    [/戒指|ring/i,"手指佩戴与装饰"],
    [/面部.*清洁|洗脸|洁面|facial.*clean/i,"面部清洁"],
    [/洗澡|沐浴|身体.*清洁|bath|shower/i,"身体清洁"],
    [/拖把|拖布|mop/i,"地面清洁"],
    [/移动电源|充电宝|power\s*bank/i,"移动充电"],
  ];
  return rules.find(([pattern])=>pattern.test(structure))?.[1]||"";
}

function archiveSemanticDefinitionHints(input = {}, { keywordConflict=false, identityConflict=false } = {}) {
  if(identityConflict)return {};
  const safeKeywords=keywordConflict?"":text(input.keywords);
  const sourceText=[input.name,input.category,input.description,safeKeywords].map(text).filter(Boolean).join(" ");
  const hints={};
  const evidence=(sourceField,ruleId,confidence="medium")=>({
    evidenceLabel:"高相关",
    sourceType:"archive_semantic_rule",
    sourceField,
    ruleId,
    confidence,
    officialImageSearchBound:Boolean(input.imageSearchBoundVerified&&input.officialExportAvailable),
  });
  const sportsSet=/(?:女式|女士|女性|women'?s?|woman|ladies|female)/i.test(sourceText)
    &&/(?:运动|瑜伽|健身|训练|sports?|yoga|fitness|workout|gym)/i.test(sourceText)
    &&/(?:两件套|2\s*件套|二件套|2\s*[- ]?piece|two\s*[- ]?piece|套装|set)/i.test(sourceText);
  if(sportsSet){
    const shortSleeve=/(?:短袖|short\s*sleeve)/i.test(sourceText);
    const top=/(?:上衣|运动上衣|crop\s*top|sports?\s*top|shirt)/i.test(sourceText);
    const highWaist=/(?:高腰|high\s*waist)/i.test(sourceText);
    const leggings=/(?:紧身裤|瑜伽裤|打底裤|leggings?|tights?)/i.test(sourceText);
    const formParts=[];
    if(shortSleeve||top)formParts.push(`${shortSleeve?"短袖":""}运动上衣`);
    if(highWaist||leggings)formParts.push(`${highWaist?"高腰":""}${leggings?"紧身裤":"运动下装"}`);
    hints.productType={value:"女式运动两件套",evidence:evidence("product.name, product.category, product.keywords","sports_apparel_set.product_type")};
    hints.productForm={value:[formParts.length?`${formParts.join("＋")}两件套`:"女式运动两件套"],evidence:evidence("product.name, product.keywords","sports_apparel_set.form")};
    hints.coreFunction={value:"运动与健身训练穿着",evidence:evidence("product.name, product.category, product.keywords","sports_apparel_set.core_function")};
    const scenarios=[];
    if(/瑜伽|yoga/i.test(sourceText))scenarios.push("瑜伽");
    if(/健身|训练|fitness|workout|gym/i.test(sourceText))scenarios.push("健身训练");
    if(scenarios.length)hints.usageScenarios={value:unique(scenarios),evidence:evidence("product.keywords, product.name","sports_apparel_set.scenarios")};
    hints.specifications={value:["2件套"],evidence:evidence("product.name, product.keywords","sports_apparel_set.specification","high")};
    hints.targetUsers={value:["女性"],evidence:evidence("product.name, product.keywords","sports_apparel_set.target_users","high")};
  }
  return hints;
}

function officialAbCategoryConsensus(monitor = {}, definition = {}) {
  const exportEvidence=officialExportEvidence(monitor);
  if(!exportEvidence.available||exportEvidence.exportedCount===null||exportEvidence.exportedCount<=0)return null;
  const draftProfile={definition};
  const eligible=(monitor.candidateProducts||[]).map(product=>({
    product,
    classification:classifyProductForAnalysis(product,monitor,draftProfile).classification,
  })).filter(item=>["A","B"].includes(item.classification)&&text(item.product.category||item.product.categoryName));
  if(eligible.length<2)return null;
  const groups=new Map();
  for(const item of eligible){
    const category=text(item.product.category||item.product.categoryName),key=category.toLowerCase().replace(/\s+/g,"");
    const group=groups.get(key)||{category,items:[]};group.items.push(item);groups.set(key,group);
  }
  const winner=[...groups.values()].sort((a,b)=>b.items.length-a.items.length||b.category.length-a.category.length)[0];
  if(!winner||winner.items.length<2||winner.items.length/eligible.length<0.6)return null;
  const parts=displayCategoryParts(winner.category),structure=parts.at(-1)||"";
  if(!structure)return null;
  return {
    structure,categoryPath:winner.category,supportCount:winner.items.length,eligibleCount:eligible.length,
    confidence:Number((winner.items.length/eligible.length).toFixed(3)),
    sourceProductIds:winner.items.map(item=>productKey(item.product)),
    sourceClassifications:unique(winner.items.map(item=>item.classification)),
  };
}

function applyDefinitionEvidenceFallback(definition = {}, input = {}, consensus = null) {
  const next={...definition,fieldEvidence:{...(definition.fieldEvidence||{})}};
  if(!next.productForm?.length&&consensus){
    next.productForm=[consensus.structure];
    next.fieldEvidence.productForm={
      evidenceLabel:"AI推断",sourceType:"official_ab_category_consensus",sourceField:"candidateProducts.category",
      categoryPath:consensus.categoryPath,supportCount:consensus.supportCount,eligibleCount:consensus.eligibleCount,
      confidence:consensus.confidence,sourceProductIds:consensus.sourceProductIds,sourceClassifications:consensus.sourceClassifications,
    };
    next.warnings=[...(next.warnings||[]),`【AI推断】建档未填写产品形态；根据完整官方 XLSX 的 A/B 商品中 ${consensus.supportCount}/${consensus.eligibleCount} 个官方导出类目“${consensus.categoryPath}”的共识，暂记为“${consensus.structure}”。来源：candidateProducts.category。`];
  }
  if(next.coreFunction==="未采集"&&consensus){
    const inferred=conciseCoreFunctionFromStructure(consensus.structure);
    if(inferred){
      next.coreFunction=inferred;
      next.fieldEvidence.coreFunction={
        evidenceLabel:"AI推断",sourceType:"official_ab_category_consensus",sourceField:"candidateProducts.category",
        categoryPath:consensus.categoryPath,supportCount:consensus.supportCount,eligibleCount:consensus.eligibleCount,
        confidence:consensus.confidence,sourceProductIds:consensus.sourceProductIds,
      };
    }
  }
  next.missingDefinitionFields=Object.entries({产品形态:next.productForm,使用场景:next.usageScenarios,规格容量尺寸:next.specifications,材质成分技术:next.materials,目标用户:next.targetUsers,解决问题:next.problemsSolved,替代品:next.substitutes,易误匹配词:next.misleadingKeywords}).filter(([,value])=>!value?.length).map(([field])=>field);
  return next;
}

function categoryFamily(value) {
  const input=text(value).toLowerCase();
  if(/美妆|个护|面部|洁面|护肤|美容|洗浴|沐浴|beauty|personal care|skin|skincare|facial|face\s*care|makeup|bath|shower|hair|香水|perfume|fragrance/.test(input))return "beauty";
  if(/家居|家装|厨房|家务|地面清洁|表面清洁|冰棒|冰棍|冰淇淋|popsicle|ice\s*pop|home|household|floor\s*cleaning|surface\s*cleaning|kitchen/.test(input))return "home";
  if(/手机|数码|电子|electronic|phone|computer/.test(input))return "electronics";
  if(/服装|女装|男装|鞋|fashion|apparel|clothing/.test(input))return "fashion";
  if(/宠物|pet/.test(input))return "pet";
  if(/母婴|baby|kids/.test(input))return "baby";
  if(/食品|饮料|food|beverage/.test(input))return "food";
  if(/汽车|摩托|auto|automotive|motorcycle/.test(input))return "automotive";
  if(/五金|工具|hardware|socket|wrench|drill/.test(input))return "hardware";
  if(/运动|户外|sports|outdoor/.test(input))return "sports";
  return "";
}

const SEMANTIC_PRODUCT_CONCEPTS = Object.freeze([
  {
    id:"women_sports_apparel_set",core:true,
    target:/(?:女式|女士|女性|women'?s?|woman|ladies|female).*(?:运动|瑜伽|健身|sports?|yoga|fitness|workout|gym).*(?:两件套|2\s*件套|二件套|2\s*[- ]?piece|two\s*[- ]?piece|套装|set)|(?:运动|瑜伽|健身|sports?|yoga|fitness|workout|gym).*(?:女式|女士|女性|women'?s?|woman|ladies|female).*(?:两件套|2\s*件套|二件套|2\s*[- ]?piece|two\s*[- ]?piece|套装|set)/i,
    // Official exports mix English/Malay titles with a Chinese category path.
    // Require all three independent signals (adult female + sports + apparel set)
    // and reject explicit men's/children's rows so a broad sports category alone
    // cannot promote unrelated garments into the A/B analysis universe.
    candidate:/^(?!.*(?:\bmen(?:'s)?\b|\blelaki\b|\bbudak\b|儿童|男士|男式|男装))(?=.*(?:\bwom(?:a|e)n(?:'s)?\b|\bwanita\b|\bladies\b|\bfemale\b|女式|女士|女性))(?=.*(?:运动|\bsports?\b|\bsukan\b|\byoga\b|\bfitness\b|\bworkout\b|\bgym\b))(?=.*(?:运动套装|两件套|2\s*件套|二件套|\b2\s*pcs?\b|\b2\s*[- ]?pieces?\b|\btwo\s*[- ]?pieces?\b|\bset\b|\bsut\b)).*$/i,
  },
  {
    id:"facial_cleaning_brush",core:true,
    target:/指套式.*(?:面部|洁面).*刷|面部.*(?:清洁|洁面).*刷|洗脸刷|facial.*(?:clean|wash).*brush|finger.*face.*brush/i,
    candidate:/面部护理工具|面部美容仪器|指套式.*刷|洗脸刷|洁面刷|facial.*(?:clean|wash).*brush|finger.*(?:face|facial).*brush|face.*cleans(?:er|ing).*brush|berus.*(?:muka|wajah)|pembersih.*muka/i,
  },
  {
    id:"ice_pop_bag",core:true,
    target:/一次性.*(?:冰棒|冰棍).*袋|长条.*(?:冰棒|冰棍).*袋|(?:冰棒|冰棍).*包装袋|popsicle.*bag|ice\s*pop.*bag|ice\s*candy.*bag/i,
    candidate:/popsicle.*bag|ice\s*pop.*bag|ice\s*candy.*bag|freezer.*tube|ice\s*cream.*bag|túi.*(?:làm\s*kem|kem|sữa\s*chua|nước\s*trái\s*cây)|ถุง.*(?:ไอศกรีม|ไอติม)|冰棒袋|冰棍袋|冰淇淋袋/i,
  },
  {
    id:"personal_fragrance",core:false,
    target:/香水|香氛|perfume|fragrance|parfum/i,
    candidate:/香水|香氛|perfume|fragrance|parfum|eau\s+de\s+(?:parfum|toilette)/i,
  },
  {
    id:"cleaning_wipe",core:false,
    target:/清洁布|擦拭布|抹布|预裁片状|抽取式盒装|cleaning\s*(?:cloth|wipe)|wiping\s*cloth/i,
    candidate:/厨房用纸|湿巾|餐巾纸|毛巾|cleaning\s*(?:cloth|wipe)|kitchen\s*(?:tissue|paper\s*towel)|paper\s*towel|face\s*towel|facial\s*(?:wipe|towel)|wet\s*wipes?|tisu\s*kotak/i,
  },
]);

function semanticProductConcepts(definition = {}, candidateText = "") {
  const targetText=[definition.productType,definition.coreFunction,...(definition.productForm||[]),...(definition.usageScenarios||[]),...(definition.problemsSolved||[])].map(text).filter(Boolean).join(" ");
  return SEMANTIC_PRODUCT_CONCEPTS.filter(concept=>concept.target.test(targetText)&&concept.candidate.test(candidateText));
}

function hash(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,16);
}

function productDefinitionInput(monitor = {}) {
  const product=monitor.product||{};
  const imageFingerprint=product.imageUrl?hash(text(product.imageUrl)):"";
  const recognition=monitor.imageRecognition&&typeof monitor.imageRecognition==="object"?monitor.imageRecognition:{};
  const recognitionFingerprint=text(recognition.imageFingerprint);
  const recognitionDescription=text(recognition.description||recognition.productDescription);
  const verifiedImageRecognition=Boolean(imageFingerprint&&recognition.status==="completed"&&recognitionFingerprint===imageFingerprint&&recognitionDescription);
  const imageRecognitionConfidence=verifiedImageRecognition?text(recognition.confidence).toLowerCase():"";
  const legacyImageDescription=text(product.imageDescription);
  const legacyImageDescriptionVerified=Boolean(imageFingerprint&&legacyImageDescription&&text(product.imageDescriptionFingerprint)===imageFingerprint);
  const imageSearchCandidates=(monitor.candidateProducts||[]).filter(item=>item?.directImageMatch);
  const strongImageCandidates=imageSearchCandidates.filter(item=>item?.autoSelectable);
  const imageEvidenceRows=(strongImageCandidates.length?strongImageCandidates:imageSearchCandidates).slice(0,20);
  const officialExport=officialExportEvidence(monitor),officialExportAvailable=officialExport.available;
  // 当前原图可以通过两种真实证据进入分析：与图片指纹绑定的结构化识别，
  // 或当前原图实际触发平台官网识图且官方商品总表已归档。后者只能证明
  // “本批候选由当前原图搜出”，不能冒充像素语义识别。
  const officialImageSearchBound=Boolean(
    imageFingerprint&&
    monitor.imageSearch?.status==="success"&&
    monitor.imageSearch?.mode==="direct-image-search"&&
    officialExportAvailable&&
    imageEvidenceRows.length
  );
  return {
    ruleRevision:PRODUCT_ANALYSIS_RULE_REVISION,
    monitorId:text(monitor.id),
    name:text(product.name),category:text(product.category),brand:text(product.brand),keywords:text(product.keywords),description:text(product.description),imageDescription:verifiedImageRecognition?recognitionDescription:legacyImageDescriptionVerified?legacyImageDescription:"",productUrl:text(product.productUrl),
    productForm:text(product.productForm||product.form),coreFunction:text(product.coreFunction||product.primaryFunction),usageScenario:text(product.usageScenario||product.scenario),specifications:text(product.specifications||product.specification||product.size),materials:text(product.materials||product.material||product.ingredients),targetUsers:text(product.targetUsers||product.targetUser),problemsSolved:text(product.problemsSolved||product.painPoint||product.problem),substitutes:text(product.substitutes||product.alternatives),excludedProducts:text(product.excludedProducts||monitor.excludedProducts),misleadingKeywords:text(product.misleadingKeywords),analysisGoal:text(product.analysisGoal||monitor.analysisGoal),
    imageFingerprint,
    imageEvidenceStatus:verifiedImageRecognition||legacyImageDescriptionVerified?"verified":officialImageSearchBound?"official_image_search_verified":recognitionDescription?"stale_or_unverified":"missing",
    imageEvidenceSource:verifiedImageRecognition?text(recognition.sourceType||recognition.generator||"codex_image_review"):legacyImageDescriptionVerified?"verified_archive_image_description":officialImageSearchBound?`${text(monitor.imageSearch?.provider||monitor.discoveryProvider)||"platform"}_official_image_search_export`:"",
    imageSemanticVerified:verifiedImageRecognition||legacyImageDescriptionVerified,
    imageSearchBoundVerified:officialImageSearchBound,
    imageArchiveAlignmentReviewed:verifiedImageRecognition&&Boolean(recognition.archiveAlignmentReviewed),
    imageArchiveConflict:verifiedImageRecognition&&Boolean(recognition.archiveConflict),
    imageArchiveConflictReason:verifiedImageRecognition?text(recognition.archiveConflictReason):"",
    imageRecognitionConfidence,
    reviewedImageDefinitionOverrideEligible:Boolean(
      verifiedImageRecognition&&
      recognition.archiveAlignmentReviewed===true&&
      recognition.archiveConflict===true&&
      ["high","medium"].includes(imageRecognitionConfidence)
    ),
    imageProductType:verifiedImageRecognition?text(recognition.productType):"",
    imageProductForm:verifiedImageRecognition?list(recognition.productForm):[],
    imageCoreFunction:verifiedImageRecognition?text(recognition.coreFunction):"",
    imageUsageScenarios:verifiedImageRecognition?list(recognition.usageScenarios):[],
    imageSearchProvider:text(monitor.imageSearch?.provider||monitor.discoveryProvider),
    imageSearchEvidence:imageEvidenceRows.map(item=>`${text(item.title||item.name)} ${text(item.category)}`.trim()).filter(Boolean).join("\n"),
    imageSearchEvidenceCount:imageEvidenceRows.length,
    officialExportAvailable,
    officialExportMode:officialExport.mode,
    officialExportSourceFiles:officialExport.sourceFiles,
    officialExportCount:officialExport.exportedCount,
    officialExportCollectedAt:officialExport.collectedAt,
    targetMarket:text(monitor.market||"GLOBAL"),productStatus:text(monitor.productStatus||"pending_evaluation"),dataPeriod:text(monitor.scanPeriod||"recent7"),
    plannedPrice:text(product.plannedPrice),currentPrice:text(product.currentPrice),currency:text(product.currency||"USD"),
  };
}

function inferredDefinition(input) {
  const nameTokens=normalizedTokens(input.name),keywordTokens=normalizedTokens(input.keywords),descriptionTokens=normalizedTokens(input.description),directImageTokens=normalizedTokens(input.imageDescription);
  const evidenceLines=text(input.imageSearchEvidence).split(/\n+/).map(normalizedTokens).filter(tokens=>tokens.length),evidenceFrequency=new Map();
  evidenceLines.forEach(tokens=>unique(tokens).forEach(token=>evidenceFrequency.set(token,(evidenceFrequency.get(token)||0)+1)));
  const minimumEvidenceHits=evidenceLines.length>=4?2:1,imageSearchTokens=[...evidenceFrequency.entries()].filter(([,count])=>count>=minimumEvidenceHits).sort((a,b)=>b[1]-a[1]).map(([token])=>token).slice(0,24);
  const directImageDefinitionAvailable=Boolean(input.imageFingerprint&&directImageTokens.length),imageSearchEvidenceAvailable=Boolean(input.imageFingerprint&&imageSearchTokens.length),imageSignalTokens=input.imageFingerprint?unique([...directImageTokens,...imageSearchTokens]):[];
  const imageDefinitionAvailable=directImageDefinitionAvailable||imageSearchEvidenceAvailable,sharedTokens=nameTokens.filter(token=>imageSignalTokens.some(signal=>tokenSimilar(signal,token)));
  const automaticIdentityConflict=Boolean(directImageDefinitionAvailable&&nameTokens.length>=2&&directImageTokens.length>=2&&!nameTokens.some(token=>directImageTokens.some(signal=>tokenSimilar(signal,token))));
  const identityConflict=input.imageArchiveAlignmentReviewed?Boolean(input.imageArchiveConflict):Boolean(input.imageArchiveConflict||automaticIdentityConflict);
  // 已与当前图片指纹绑定、由人工复核确认“旧档案名与原图冲突”的中高置信度
  // 结构化识别，可以成为当前商品定义的唯一覆盖来源。该覆盖只在官方 XLSX
  // 已归档时开放；旧名称、旧描述和残留关键词仍保留在审计字段中，但绝不进入
  // 核心定义或候选分类。
  const reviewedImageDefinitionOverride=Boolean(
    identityConflict&&
    input.reviewedImageDefinitionOverrideEligible&&
    input.officialExportAvailable
  );
  const keywordSharedTokens=keywordTokens.filter(token=>[...nameTokens,...imageSignalTokens,...descriptionTokens].some(signal=>tokenSimilar(signal,token)));
  const keywordConflict=Boolean(keywordTokens.length&&nameTokens.length>=2&&!keywordSharedTokens.length);
  const safeKeywordTokens=keywordConflict?[]:keywordTokens;
  const semanticHints=archiveSemanticDefinitionHints(input,{keywordConflict,identityConflict});
  const reviewedImageTokens=normalizedTokens([
    input.imageProductType,
    ...list(input.imageProductForm),
    input.imageCoreFunction,
    ...list(input.imageUsageScenarios),
  ].join(" "));
  const essentialFeatures=unique(identityConflict?[...directImageTokens,...reviewedImageTokens]:[...nameTokens,...descriptionTokens,...safeKeywordTokens,...imageSignalTokens]).slice(0,20);
  const keywordProductType=text(input.keywords).split(/[,，;；\n]/).map(text).find(Boolean)||"",nameProductType=text(input.name).split(/[\/|,，;；\n]/).map(text).find(Boolean)||"",imageProductType=text(input.imageDescription).split(/[,，;；\n]/).map(text).find(Boolean)||"",productType=directImageDefinitionAvailable?(imageProductType||input.category||"待补充产品定义"):(nameProductType||keywordProductType||input.category||"待补充产品定义");
  const warnings=[];
  if(identityConflict)warnings.push(input.imageArchiveConflictReason||`档案名称“${input.name}”与当前图片描述没有可验证的共同特征；当前以图片定义“${productType}”标记冲突，旧名称仅保留为档案标签。`);
  if(reviewedImageDefinitionOverride)warnings.push(`【已人工复核的图片定义覆盖】当前原图结构化识别已绑定图片指纹，置信度为 ${input.imageRecognitionConfidence}，且官方 XLSX 商品总表已归档；本次市场分析按图片定义“${input.imageProductType||productType}”执行。旧档案名称、描述和残留关键词仅保留为冲突审计证据，不进入核心定义或竞品分类。`);
  if(keywordConflict)warnings.push(`档案关键词“${input.keywords}”与当前商品名称、描述或图片语义没有可验证重合，已作为疑似残留关键词排除出核心功能和关键特征。`);
  if(imageSearchEvidenceAvailable&&!directImageDefinitionAvailable)warnings.push(`商品图片已用于${input.imageSearchProvider==="fastmoss"?"FastMoss":"所选平台"}图搜同款；当前以官方商品表中 ${input.imageSearchEvidenceCount} 个高相关候选的共识特征辅助产品定义，这不是直接像素语义识别。`);
  if(input.imageFingerprint&&!imageDefinitionAvailable)warnings.push("档案包含商品图片，但当前没有可验证的图片语义描述或识图结果证据；产品定义暂按档案名称、类目和其他可验证档案字段生成，不冒充图片分析结论。");
  const structuredBase=identityConflict?{
    productForm:list(input.imageProductForm),usageScenarios:list(input.imageUsageScenarios),specifications:[],materials:[],targetUsers:[],problemsSolved:[],substitutes:[],excludedProducts:[],misleadingKeywords:unique([...keywordTokens,...list(input.misleadingKeywords)]),
  }:{
    productForm:unique([...list(input.imageProductForm),...list(input.productForm)]),usageScenarios:unique([...list(input.imageUsageScenarios),...list(input.usageScenario)]),specifications:list(input.specifications),materials:list(input.materials),targetUsers:list(input.targetUsers),problemsSolved:list(input.problemsSolved),substitutes:list(input.substitutes),excludedProducts:list(input.excludedProducts),misleadingKeywords:unique([...list(input.misleadingKeywords),...(keywordConflict?keywordTokens:[])]),
  };
  const structured={
    ...structuredBase,
    productForm:structuredBase.productForm.length?structuredBase.productForm:(semanticHints.productForm?.value||[]),
    usageScenarios:structuredBase.usageScenarios.length?structuredBase.usageScenarios:(semanticHints.usageScenarios?.value||[]),
    specifications:structuredBase.specifications.length?structuredBase.specifications:(semanticHints.specifications?.value||[]),
    targetUsers:structuredBase.targetUsers.length?structuredBase.targetUsers:(semanticHints.targetUsers?.value||[]),
  };
  const archiveCoreFunction=conciseArchiveCoreFunction(input);
  const resolvedCoreFunction=input.imageCoreFunction||archiveCoreFunction?.value||semanticHints.coreFunction?.value||"未采集";
  const resolvedProductType=input.imageProductType||semanticHints.productType?.value||productType;
  const appliedSemanticFields=[
    !input.imageProductType&&semanticHints.productType?"产品类型":"",
    !list(input.imageProductForm).length&&!list(input.productForm).length&&semanticHints.productForm?"产品形态":"",
    !input.imageCoreFunction&&!archiveCoreFunction&&semanticHints.coreFunction?"核心功能":"",
    !list(input.imageUsageScenarios).length&&!list(input.usageScenario).length&&semanticHints.usageScenarios?"使用场景":"",
    !list(input.specifications).length&&semanticHints.specifications?"规格":"",
    !list(input.targetUsers).length&&semanticHints.targetUsers?"目标用户":"",
  ].filter(Boolean);
  if(appliedSemanticFields.length)warnings.push(`【高相关】${appliedSemanticFields.join("、")}根据当前建档名称、类目和未冲突关键词的受控语义规则补全；${input.imageSearchBoundVerified?"当前原图已绑定官方识图商品表，":""}这些字段仍不是像素识别或商品功效证明。`);
  const imageRequired=Boolean(input.imageFingerprint),imageSemanticVerified=Boolean(input.imageSemanticVerified),imageSearchBoundVerified=Boolean(input.imageSearchBoundVerified),imageVerified=imageSemanticVerified||imageSearchBoundVerified;
  const blockingIdentityConflict=Boolean(identityConflict&&!reviewedImageDefinitionOverride);
  const analysisBlocked=Boolean((imageRequired&&!imageVerified)||blockingIdentityConflict||!input.officialExportAvailable);
  const blockReasons=[];
  if(imageRequired&&!imageVerified)blockReasons.push(input.imageEvidenceStatus==="stale_or_unverified"?"已有图片描述未绑定当前商品图片，不能证明描述与当前图片一致":"当前商品图片尚未完成原图指纹绑定的官方识图导出或结构化识别");
  if(blockingIdentityConflict)blockReasons.push("当前图片语义与建档名称冲突，需先确认商品定义");
  if(!input.officialExportAvailable)blockReasons.push("当前商品尚无已归档的官方 XLSX 商品总表");
  if(analysisBlocked)warnings.push(`市场结论已暂停：${blockReasons.join("；")}。官方 XLSX 仍保留为原始证据，但不进入商品匹配、市场判断和行动建议。`);
  const missingDefinitionFields=Object.entries({产品形态:structured.productForm,使用场景:structured.usageScenarios,规格容量尺寸:structured.specifications,材质成分技术:structured.materials,目标用户:structured.targetUsers,解决问题:structured.problemsSolved,替代品:structured.substitutes,易误匹配词:structured.misleadingKeywords}).filter(([,value])=>!value.length).map(([field])=>field);
  return {
    productType:resolvedProductType,
    coreFunction:resolvedCoreFunction,
    essentialFeatures,
    optionalFeatures:identityConflict?[]:input.brand?[input.brand]:[],
    ...structured,
    missingDefinitionFields,
    analysisGoal:input.analysisGoal||null,
    targetMarket:input.targetMarket||"GLOBAL",
    productStatus:input.productStatus,
    dataPeriod:input.dataPeriod,
    plannedPrice:input.plannedPrice||null,
    currentPrice:input.currentPrice||null,
    currency:input.currency||null,
    archiveName:input.name||null,
    definitionBasis:reviewedImageDefinitionOverride?"reviewed_current_image_definition_override":directImageDefinitionAvailable?"current_image_description_and_keywords":appliedSemanticFields.length?"archive_semantic_rules_and_image_search_export":imageSearchEvidenceAvailable?"archive_fields_and_image_search_export":"archive_fields",
    imageEvidence:{required:imageRequired,verified:imageVerified,semanticVerified:imageSemanticVerified,searchBoundVerified:imageSearchBoundVerified,status:input.imageEvidenceStatus,source:input.imageEvidenceSource||null,imageFingerprint:input.imageFingerprint||null,recognitionConfidence:input.imageRecognitionConfidence||null},
    imageDefinitionOverride:{applied:reviewedImageDefinitionOverride,eligible:Boolean(input.reviewedImageDefinitionOverrideEligible),type:reviewedImageDefinitionOverride?"reviewed_current_image_definition_override":null,evidenceSource:reviewedImageDefinitionOverride?input.imageEvidenceSource||null:null,recognitionConfidence:input.imageRecognitionConfidence||null,archiveAlignmentReviewed:Boolean(input.imageArchiveAlignmentReviewed),archiveConflict:Boolean(input.imageArchiveConflict),officialExportArchived:Boolean(input.officialExportAvailable)},
    analysisBlocked,blockReasons,
    identityConflict:{detected:identityConflict,blocking:blockingIdentityConflict,resolution:reviewedImageDefinitionOverride?"reviewed_current_image_definition_override":null,nameTokenCount:nameTokens.length,imageSignalTokenCount:imageSignalTokens.length,sharedTokens,keywordConflict,keywordSharedTokens},
    warnings,
    fieldEvidence:{
      ...(!input.imageProductType&&semanticHints.productType?{productType:semanticHints.productType.evidence}:{}),
      ...(input.imageCoreFunction?{coreFunction:{evidenceLabel:"数据事实",sourceType:"verified_image_recognition",sourceField:"imageRecognition.coreFunction"}}:{}),
      ...(!input.imageCoreFunction&&archiveCoreFunction?{coreFunction:{evidenceLabel:archiveCoreFunction.evidenceLabel,sourceType:"archive_explicit_field",sourceField:archiveCoreFunction.sourceField}}:{}),
      ...(!input.imageCoreFunction&&!archiveCoreFunction&&semanticHints.coreFunction?{coreFunction:semanticHints.coreFunction.evidence}:{}),
      ...(structured.productForm.length?{productForm:list(input.imageProductForm).length?{evidenceLabel:"数据事实",sourceType:"verified_image_recognition",sourceField:"imageRecognition.productForm"}:list(input.productForm).length?{evidenceLabel:"数据事实",sourceType:"archive_explicit_field",sourceField:"product.productForm"}:semanticHints.productForm?.evidence}:{}),
      ...(structured.usageScenarios.length?{usageScenarios:list(input.imageUsageScenarios).length?{evidenceLabel:"数据事实",sourceType:"verified_image_recognition",sourceField:"imageRecognition.usageScenarios"}:list(input.usageScenario).length?{evidenceLabel:"数据事实",sourceType:"archive_explicit_field",sourceField:"product.usageScenario"}:semanticHints.usageScenarios?.evidence}:{}),
      ...(structured.specifications.length?{specifications:list(input.specifications).length?{evidenceLabel:"数据事实",sourceType:"archive_explicit_field",sourceField:"product.specifications"}:semanticHints.specifications?.evidence}:{}),
      ...(structured.targetUsers.length?{targetUsers:list(input.targetUsers).length?{evidenceLabel:"数据事实",sourceType:"archive_explicit_field",sourceField:"product.targetUsers"}:semanticHints.targetUsers?.evidence}:{}),
    },
    status:analysisBlocked?"blocked":input.name||input.category||input.keywords?(warnings.length?"generated_with_evidence_warning":"generated"):"incomplete",
    sourceFields:directImageDefinitionAvailable?["product.imageUrl","imageRecognition.imageFingerprint","imageRecognition.description","imageRecognition.productType","imageRecognition.productForm","imageRecognition.coreFunction","imageRecognition.usageScenarios","imageRecognition.archiveAlignmentReviewed","imageRecognition.archiveConflict","imageRecognition.confidence","sourceMeta.verifiedOfficialProductExport","market","productStatus","scanPeriod"]:imageSearchEvidenceAvailable?["product.imageUrl","imageSearch.provider","candidateProducts.directImageMatch","candidateProducts.title","candidateProducts.category","product.name","product.category","product.keywords","product.description","sourceMeta.verifiedOfficialProductExport","market","productStatus","scanPeriod"]:["product.name","product.category","product.brand","product.keywords","product.description","product.productForm","product.usageScenario","product.specifications","product.materials","product.targetUsers","product.problemsSolved","product.substitutes","product.excludedProducts","sourceMeta.verifiedOfficialProductExport","market","productStatus","scanPeriod"],
  };
}

export function createProductAnalysisProfile(monitor = {}, previous = null, { forceNew=false } = {}) {
  const input=productDefinitionInput(monitor),fingerprint=hash(input);
  if(!forceNew&&previous?.standardVersion===PRODUCT_ANALYSIS_STANDARD_VERSION&&previous?.inputFingerprint===fingerprint)return previous;
  const previousVersion=Number(previous?.definitionVersion)||0,createdAt=new Date().toISOString();
  const history=Array.isArray(previous?.definitionHistory)?[...previous.definitionHistory]:[];
  if(previous?.definition)history.push({definitionId:previous.definitionId,definitionVersion:previous.definitionVersion,inputFingerprint:previous.inputFingerprint,createdAt:previous.createdAt,retiredAt:createdAt,definition:previous.definition});
  const baseDefinition=inferredDefinition(input),consensus=officialAbCategoryConsensus(monitor,baseDefinition),definition=applyDefinitionEvidenceFallback(baseDefinition,input,consensus),definitionVersion=previousVersion+1;
  return {
    standardVersion:PRODUCT_ANALYSIS_STANDARD_VERSION,
    standardName:PRODUCT_ANALYSIS_STANDARD.name,
    sourceDocument:PRODUCT_ANALYSIS_STANDARD.sourceDocument,
    inputFingerprint:fingerprint,
    definitionId:`pad_${hash({fingerprint,definitionVersion})}`,
    definitionVersion,
    createdAt,
    definition,
    classificationPolicy:{A:"直接同款：核心形态、功能和关键特征高度一致",B:"高度相似：功能与使用场景一致，允许容量、包装或次要特征不同",C:"替代品：解决相同需求但产品形态或工作方式不同",D:"同类非核心：属于相同大类但不解决当前商品的核心需求",E:"无关：跨类目或关键词误匹配"},
    coreClasses:["A","B"],
    evidenceLabels:[...PRODUCT_ANALYSIS_STANDARD.conclusionLabels],
    truthPolicy:{...PRODUCT_ANALYSIS_STANDARD.truthPolicy},
    definitionHistory:history.slice(-20),
  };
}

export function classifyProductForAnalysis(product = {}, monitor = {}, profile = createProductAnalysisProfile(monitor)) {
  const definition=profile.definition||{},targetCategory=definition.imageDefinitionOverride?.applied?"":text(monitor.product?.category),candidateCategory=text(product.category||product.categoryName);
  const essentialTokens=unique(definition.essentialFeatures||[]),categoryTokens=normalizedTokens(targetCategory),wanted=unique([...essentialTokens,...categoryTokens]),candidateText=`${text(product.title||product.name)} ${candidateCategory} ${text(product.shop)}`,candidateTextLower=candidateText.toLowerCase(),candidateTokens=new Set(normalizedTokens(candidateText));
  const matchesToken=token=>candidateTextLower.includes(text(token).toLowerCase())||candidateTokens.has(token)||[...candidateTokens].some(value=>tokenSimilar(value,token));
  const matched=wanted.filter(matchesToken),matchedEssential=essentialTokens.filter(matchesToken);
  const discriminatingTokens=essentialTokens.filter(token=>!GENERIC_FEATURE_TOKENS.has(text(token).toLowerCase())),matchedDiscriminating=discriminatingTokens.filter(matchesToken);
  const semanticConcepts=semanticProductConcepts(definition,candidateText),coreSemanticConcepts=semanticConcepts.filter(item=>item.core),referenceSemanticConcepts=semanticConcepts.filter(item=>!item.core);
  const overlap=essentialTokens.length?matchedEssential.length/essentialTokens.length:0,discriminatingOverlap=discriminatingTokens.length?matchedDiscriminating.length/discriminatingTokens.length:overlap,targetFamily=categoryFamily(targetCategory||definition.productType),candidateFamily=categoryFamily(candidateCategory||candidateText);
  const targetParts=categoryParts(targetCategory),candidateParts=categoryParts(candidateCategory),sameLeaf=Boolean(targetParts.length&&candidateParts.length&&targetParts.at(-1)===candidateParts.at(-1)),sameFamily=Boolean(targetFamily&&candidateFamily&&targetFamily===candidateFamily);
  const referenceOnlySemantic=Boolean(referenceSemanticConcepts.length&&!sameLeaf&&matchedDiscriminating.length<Math.max(2,Math.ceil(discriminatingTokens.length*.6)));
  const explicitlyExcluded=(definition.excludedProducts||[]).find(rule=>candidateText.toLowerCase().includes(text(rule).toLowerCase()));
  const selectedIds=new Set((monitor.monitoredProductIds||[]).map(text).filter(Boolean)),operatorSelected=selectedIds.has(productKey(product));
  let classification="E",confidence="low",reason="未命中当前商品定义，按无关样本排除";
  if(explicitlyExcluded){classification="E";confidence="high";reason=`命中当前商品排除项：${explicitlyExcluded}`;}
  else if(targetFamily&&candidateFamily&&targetFamily!==candidateFamily&&!semanticConcepts.length){classification="E";confidence="high";reason=`类目族不一致：目标 ${targetFamily}，候选 ${candidateFamily}`;}
  // Monitoring is metadata only: operator selection must never change A–E.
  // Classification is derived solely from the archived product definition,
  // verified official candidate facts, and the controlled semantic rules.
  else if(!referenceOnlySemantic&&(product.matchTier==="strong"||product.autoSelectable)&&((sameLeaf&&(matchedEssential.length>=1||!essentialTokens.length))||coreSemanticConcepts.length||discriminatingOverlap>=0.65)){
    classification="A";confidence=product.directImageMatch?"high":"medium";reason=`核心功能/类目一致，命中 ${matched.slice(0,6).join("、")||"郑和强相关证据"}`;
  }else if(!referenceOnlySemantic&&(sameLeaf||coreSemanticConcepts.length||(sameFamily&&discriminatingOverlap>=0.4))){
    classification="B";confidence=sameLeaf&&matched.length?"high":"medium";reason=`功能和使用场景高度相似${matched.length?`，命中 ${matched.slice(0,6).join("、")}`:"，关键特征仍需人工复核"}`;
  }else if(referenceOnlySemantic){classification="C";confidence="medium";reason=`解决相近需求，命中替代/同需求概念 ${referenceSemanticConcepts.map(item=>item.id).join("、")}，但核心结构证据不足`;}
  else if(sameFamily&&matchedEssential.length){classification="C";confidence="medium";reason=`解决相近需求但核心形态/特征不完全一致，命中 ${matchedEssential.slice(0,6).join("、")}`;}
  else if(sameFamily){classification="D";confidence="medium";reason="属于相同大类，但未命中当前商品核心特征";}
  // A/B eligibility belongs to the complete verified official XLSX universe.
  // Operator selection is a separate monitoring concern and must not shrink
  // market, structure, or price analysis to the monitored subset.
  const includedInCore=classification==="A"||classification==="B";
  return {productId:productKey(product),classification,reason,confidence,matchedFeatures:matched,matchedDiscriminatingFeatures:matchedDiscriminating,semanticConcepts:semanticConcepts.map(item=>item.id),featureOverlap:overlap,discriminatingOverlap,definitionId:profile.definitionId,standardVersion:PRODUCT_ANALYSIS_STANDARD_VERSION,reviewStatus:operatorSelected?"operator_selected":"rule_generated",operatorSelected,includedInCore};
}

function currencyFor(product) {
  const raw=text(product?.priceRaw||product?.gmvRaw);
  if(/^R\$/i.test(raw))return "BRL";
  if(/^RM/i.test(raw))return "MYR";
  if(/^Rp/i.test(raw))return "IDR";
  if(/₱/.test(raw))return "PHP";
  if(/฿/.test(raw))return "THB";
  if(/₫|đ/.test(raw))return "VND";
  if(/₩/.test(raw))return "KRW";
  if(/¥|￥/.test(raw))return text(product?.market)==="日本"?"JPY":"CNY";
  if(/£/.test(raw))return "GBP";
  if(/€/.test(raw))return "EUR";
  if(/\$/.test(raw))return MARKET_CURRENCIES[text(product?.market)]||"USD";
  return MARKET_CURRENCIES[text(product?.market)]||`LOCAL:${text(product?.market)||"UNKNOWN"}`;
}

function quantile(sorted, q) {
  if(!sorted.length)return null;
  const index=(sorted.length-1)*q,lower=Math.floor(index),upper=Math.ceil(index),weight=index-lower;
  return sorted[lower]+(sorted[upper]-sorted[lower])*weight;
}

function formatPrice(value) {
  if(value===null||value===undefined)return "未采集";
  return Number(value).toLocaleString("zh-CN",{maximumFractionDigits:2});
}

function structureOf(product = {}) {
  return text(product.productStructure||product.structure||product.format||product.category||product.categoryName)||"未采集";
}

function dedupeProducts(products = []) {
  const rows=[],positions=new Map(),duplicateProductIds=[];
  for(const [index,product] of products.entries()){
    // 没有商品ID/链接时不能仅按同标题合并，否则会误删不同国家或不同店铺的真实商品。
    const key=stableProductKey(product)||`__missing_id_${index}`;
    if(positions.has(key)){
      const rowIndex=positions.get(key);rows[rowIndex]={...rows[rowIndex],...product};duplicateProductIds.push(key);
    }else{positions.set(key,rows.length);rows.push(product);}
  }
  return {products:rows,duplicateProductIds:unique(duplicateProductIds)};
}

function significantPriceGaps(values = []) {
  const uniqueValues=unique(values).sort((a,b)=>a-b);if(uniqueValues.length<3)return [];
  const gaps=uniqueValues.slice(1).map((value,index)=>({from:uniqueValues[index],to:value,size:value-uniqueValues[index],midpoint:(value+uniqueValues[index])/2}));
  const positive=gaps.map(item=>item.size).filter(value=>value>0).sort((a,b)=>a-b),medianGap=quantile(positive,.5)||0,medianPrice=quantile(uniqueValues,.5)||0,threshold=Math.max(medianGap*1.8,medianPrice*.12);
  return gaps.filter(item=>item.size>=threshold).sort((a,b)=>b.size-a.size).slice(0,3);
}

function buildDynamicBands(products) {
  const groups=new Map();
  for(const product of products){
    const price=priceOf(product);if(price===null||price<0)continue;
    const market=text(product.market)||"未知市场",currency=currencyFor(product),key=`${market}|${currency}`,group=groups.get(key)||{market,currency,products:[]};group.products.push({product,price,sales:salesOf(product)||0});groups.set(key,group);
  }
  return [...groups.values()].map(group=>{
    const values=group.products.map(item=>item.price).sort((a,b)=>a-b),q1=quantile(values,.25),median=quantile(values,.5),q3=quantile(values,.75),gaps=significantPriceGaps(values),range=(values.at(-1)||0)-(values[0]||0);
    const cuts=unique([q1,median,q3].filter(Number.isFinite).map(cut=>{const nearest=[...gaps].sort((a,b)=>Math.abs(a.midpoint-cut)-Math.abs(b.midpoint-cut))[0];return nearest&&Math.abs(nearest.midpoint-cut)<=Math.max(range*.2,Number.EPSILON)?nearest.midpoint:cut;})).sort((a,b)=>a-b);
    const labels=["低价竞争区","主流成交区","中高价区","高价区"];
    const buckets=labels.map((label,index)=>({label,min:index===0?values[0]:cuts[index-1]??values.at(-1),max:index<3?cuts[index]??values.at(-1):values.at(-1),items:[]}));
    for(const item of group.products){let index=item.price<=cuts[0]?0:item.price<=cuts[1]?1:item.price<=cuts[2]?2:3;buckets[index].items.push(item);}
    const totalSales=group.products.reduce((sum,item)=>sum+item.sales,0);
    return {market:group.market,currency:group.currency,method:"分位数(Q25/Q50/Q75)+显著价格断层+成交集中度",sampleSize:group.products.length,quartiles:{q25:q1,median,q75:q3},detectedGaps:gaps,bands:buckets.filter(bucket=>bucket.items.length).map(bucket=>({label:bucket.label,min:bucket.min,max:bucket.max,range:`${group.currency} ${formatPrice(bucket.min)}–${formatPrice(bucket.max)}`,productCount:bucket.items.length,sales:bucket.items.reduce((sum,item)=>sum+item.sales,0),salesShare:totalSales?bucket.items.reduce((sum,item)=>sum+item.sales,0)/totalSales:null,structures:unique(bucket.items.map(item=>structureOf(item.product))),productIds:bucket.items.map(item=>productKey(item.product))}))};
  }).sort((a,b)=>b.sampleSize-a.sampleSize||a.market.localeCompare(b.market,"zh-CN"));
}

function concentration(values, take) {
  const sorted=values.filter(value=>Number.isFinite(value)&&value>=0).sort((a,b)=>b-a),total=sorted.reduce((sum,value)=>sum+value,0);
  return total?sorted.slice(0,take).reduce((sum,value)=>sum+value,0)/total:null;
}

function marketMetrics(products) {
  const groups=new Map();
  for(const product of products){const market=text(product.market)||"未知市场",row=groups.get(market)||{market,products:[],shops:new Map()};row.products.push(product);const shop=text(product.shop);if(shop){if(!row.shops.has(shop))row.shops.set(shop,[]);row.shops.get(shop).push(product);}groups.set(market,row);}
  return [...groups.values()].map(group=>{
    const sales=group.products.map(item=>salesOf(item)),collectedSales=sales.filter(value=>value!==null),periodSales=collectedSales.reduce((sum,value)=>sum+value,0),activeProducts=collectedSales.filter(value=>value>0).length,totalSalesValues=group.products.map(totalSalesOf).filter(value=>value!==null);
    const shopSales=[...group.shops.values()].map(items=>items.reduce((sum,item)=>sum+(salesOf(item)||0),0));
    const top1ProductConcentration=concentration(collectedSales,1),top1ShopConcentration=concentration(shopSales,1),validationLabel=top1ProductConcentration>=.8||top1ShopConcentration>=.8?"单点强案例":group.products.length>=3&&group.shops.size>=2&&periodSales>0?"市场内多点验证":"证据不足";
    return {market:group.market,productCount:group.products.length,shopCount:group.shops.size,periodSales:collectedSales.length?periodSales:null,cumulativeSales:totalSalesValues.length?totalSalesValues.reduce((sum,value)=>sum+value,0):null,salesCollectedCount:collectedSales.length,activeProductCount:activeProducts,activeProductRate:group.products.length?activeProducts/group.products.length:null,productEfficiency:collectedSales.length&&group.products.length?periodSales/group.products.length:null,shopEfficiency:collectedSales.length&&group.shops.size?periodSales/group.shops.size:null,top1ProductConcentration,top3ProductConcentration:concentration(collectedSales,3),top5ProductConcentration:concentration(collectedSales,5),top1ShopConcentration,top3ShopConcentration:concentration(shopSales,3),top5ShopConcentration:concentration(shopSales,5),creatorCoverage:group.products.length?group.products.filter(item=>numberOrNull(item.relatedCreators)>0).length/group.products.length:null,videoCoverage:group.products.length?group.products.filter(item=>numberOrNull(item.relatedVideos)>0).length/group.products.length:null,liveCoverage:group.products.length?group.products.filter(item=>numberOrNull(item.relatedLives)>0).length/group.products.length:null,dominantStructures:unique(group.products.sort((a,b)=>(salesOf(b)||0)-(salesOf(a)||0)).map(structureOf)).slice(0,3),currencies:unique(group.products.map(currencyFor)),validationLabel,evidenceLabel:validationLabel==="证据不足"?"测试建议":"数据事实",productIds:group.products.map(productKey)};
  }).sort((a,b)=>(b.periodSales||0)-(a.periodSales||0)||b.productCount-a.productCount);
}

const MARKET_ALIASES = Object.freeze({
  GLOBAL:"GLOBAL",GLOBALMARKET:"GLOBAL",全球:"GLOBAL",全部:"GLOBAL",
  MY:"马来西亚",MALAYSIA:"马来西亚",马来西亚:"马来西亚",
  ID:"印尼",IDN:"印尼",INDONESIA:"印尼",印度尼西亚:"印尼",印尼:"印尼",
  PH:"菲律宾",PHL:"菲律宾",PHILIPPINES:"菲律宾",菲律宾:"菲律宾",
  TH:"泰国",THA:"泰国",THAILAND:"泰国",泰国:"泰国",
  VN:"越南",VNM:"越南",VIETNAM:"越南",越南:"越南",
  SG:"新加坡",SGP:"新加坡",SINGAPORE:"新加坡",新加坡:"新加坡",
  US:"美国",USA:"美国",UNITEDSTATES:"美国",美国:"美国",
  GB:"英国",UK:"英国",GBR:"英国",UNITEDKINGDOM:"英国",英国:"英国",
  FR:"法国",FRA:"法国",FRANCE:"法国",法国:"法国",
  DE:"德国",DEU:"德国",GERMANY:"德国",德国:"德国",
  ES:"西班牙",ESP:"西班牙",SPAIN:"西班牙",西班牙:"西班牙",
  IT:"意大利",ITA:"意大利",ITALY:"意大利",意大利:"意大利",
  NL:"荷兰",NLD:"荷兰",NETHERLANDS:"荷兰",荷兰:"荷兰",
  PT:"葡萄牙",PRT:"葡萄牙",PORTUGAL:"葡萄牙",葡萄牙:"葡萄牙",
  BE:"比利时",BEL:"比利时",BELGIUM:"比利时",比利时:"比利时",
  AT:"奥地利",AUT:"奥地利",AUSTRIA:"奥地利",奥地利:"奥地利",
  PL:"波兰",POL:"波兰",POLAND:"波兰",波兰:"波兰",
  HU:"匈牙利",HUN:"匈牙利",HUNGARY:"匈牙利",匈牙利:"匈牙利",
  CZ:"捷克",CZE:"捷克",CZECHIA:"捷克",CZECHREPUBLIC:"捷克",捷克:"捷克",
  GR:"希腊",GRC:"希腊",GREECE:"希腊",希腊:"希腊",
  MX:"墨西哥",MEX:"墨西哥",MEXICO:"墨西哥",墨西哥:"墨西哥",
  BR:"巴西",BRA:"巴西",BRAZIL:"巴西",巴西:"巴西",
  JP:"日本",JPN:"日本",JAPAN:"日本",日本:"日本",
});

function normalizedMarket(value) {
  const raw=text(value),key=raw.toUpperCase().replace(/[\s_\-\/]+/g,"");
  return MARKET_ALIASES[key]||raw||"未知市场";
}

function sameMarket(left,right) {
  return normalizedMarket(left)===normalizedMarket(right);
}

function sumCollected(products, keys) {
  const values=products.map(product=>numberField(product,keys)).filter(value=>value!==null);
  return {value:values.length?values.reduce((sum,value)=>sum+value,0):null,collectedCount:values.length};
}

function priceEvidence(products = []) {
  const groups=new Map();
  for(const product of products){
    const value=priceOf(product);if(value===null)continue;
    const currency=currencyFor(product),group=groups.get(currency)||{currency,values:[]};group.values.push(value);groups.set(currency,group);
  }
  return [...groups.values()].map(group=>{
    const values=group.values.sort((a,b)=>a-b);
    return {currency:group.currency,sampleSize:values.length,min:values[0],median:quantile(values,.5),max:values.at(-1),q25:quantile(values,.25),q75:quantile(values,.75)};
  }).sort((a,b)=>b.sampleSize-a.sampleSize||a.currency.localeCompare(b.currency));
}

function normalizedCurrency(value) {
  const raw=text(value).toUpperCase().replace(/\s+/g,"");
  const aliases={"$":"USD","US$":"USD","R$":"BRL","RM":"MYR","RP":"IDR","€":"EUR","£":"GBP","¥":"JPY","￥":"JPY"};
  return aliases[raw]||raw;
}

function archivePriceComparison(definition = {}, priceRows = [], market = "未知市场") {
  const archivePrice=text(definition.currentPrice||definition.plannedPrice),archiveCurrency=normalizedCurrency(definition.currency),reference=priceRows[0]||null,referenceCurrency=normalizedCurrency(reference?.currency);
  if(!archivePrice)return {status:"archive_price_missing",comparable:false,archivePrice:null,archiveCurrency:archiveCurrency||null,referenceMarket:market,referenceCurrency:referenceCurrency||null,exchangeRateEvidence:null,reason:"档案未填写当前/计划售价，不能进行价格数值对照。"};
  if(!reference)return {status:"reference_price_missing",comparable:false,archivePrice,archiveCurrency:archiveCurrency||null,referenceMarket:market,referenceCurrency:null,exchangeRateEvidence:null,reason:`${market}没有可用的A/B同币种价格样本，不能进行价格数值对照。`};
  if(!archiveCurrency||!referenceCurrency)return {status:"currency_missing",comparable:false,archivePrice,archiveCurrency:archiveCurrency||null,referenceMarket:market,referenceCurrency:referenceCurrency||null,exchangeRateEvidence:null,reason:"档案价格或参考价格带币种未采集完整，不能进行价格数值对照。"};
  if(archiveCurrency!==referenceCurrency)return {status:"currency_mismatch",comparable:false,archivePrice,archiveCurrency,referenceMarket:market,referenceCurrency,exchangeRateEvidence:null,reason:`档案价格币种 ${archiveCurrency} 与 ${market} 价格带币种 ${referenceCurrency} 不一致；当前无明确汇率证据，不能直接进行数值对照。`};
  return {status:"same_currency",comparable:true,archivePrice,archiveCurrency,referenceMarket:market,referenceCurrency,exchangeRateEvidence:null,reason:`档案价格与 ${market} 价格带币种均为 ${archiveCurrency}，可以在保留同一币种口径后进行数值对照；这仍不代表利润成立。`};
}

function marketAnalysisMetrics(products = [], market = "未知市场") {
  const shops=new Map();
  for(const product of products){const shop=text(product.shop);if(!shop)continue;const rows=shops.get(shop)||[];rows.push(product);shops.set(shop,rows);}
  const sales=sumCollected(products,["sales7d","sales"]),cumulative=sumCollected(products,["totalSales","salesTotal","cumulativeSales"]),creators=sumCollected(products,["relatedCreators"]),videos=sumCollected(products,["relatedVideos","relatedVideos7d"]),lives=sumCollected(products,["relatedLives"]);
  const productSales=products.map(salesOf).filter(value=>value!==null),shopSales=[...shops.values()].map(rows=>rows.reduce((sum,row)=>sum+(salesOf(row)||0),0)),activeProductCount=productSales.filter(value=>value>0).length;
  return {
    market:normalizedMarket(market),productCount:products.length,shopCount:shops.size,periodSales:sales.value,cumulativeSales:cumulative.value,salesCollectedCount:sales.collectedCount,cumulativeSalesCollectedCount:cumulative.collectedCount,
    activeProductCount,activeProductRate:products.length?activeProductCount/products.length:null,productEfficiency:sales.value!==null&&products.length?sales.value/products.length:null,shopEfficiency:sales.value!==null&&shops.size?sales.value/shops.size:null,
    top1ProductConcentration:concentration(productSales,1),top3ProductConcentration:concentration(productSales,3),top1ShopConcentration:concentration(shopSales,1),
    relatedCreators:creators.value,relatedCreatorsCollectedCount:creators.collectedCount,relatedVideos:videos.value,relatedVideosCollectedCount:videos.collectedCount,relatedLives:lives.value,relatedLivesCollectedCount:lives.collectedCount,
    prices:priceEvidence(products),productIds:products.map(productKey),
  };
}

function targetValidation(metrics = {}, targetSpecified = true) {
  if(!targetSpecified)return {level:"target_market_missing",label:"目标市场未指定",evidenceLabel:"测试建议",summary:"档案目标市场为全球，当前只能展示全球扫描证据，不能替代单一国家进入判断。"};
  if(!metrics.productCount)return {level:"not_validated",label:"目标市场尚未验证",evidenceLabel:"数据事实",summary:"本批官方导出没有返回目标市场的A/B同款或高度相似商品。"};
  if(metrics.productCount>=3&&metrics.shopCount>=2&&(metrics.periodSales||0)>0)return {level:"multi_point",label:"目标市场多点验证",evidenceLabel:"数据事实",summary:`目标市场已有 ${metrics.productCount} 个A/B样本、${metrics.shopCount} 家店且存在周期销量。`};
  return {level:"limited",label:"目标市场有限验证",evidenceLabel:"数据事实",summary:`目标市场仅返回 ${metrics.productCount} 个A/B样本、${metrics.shopCount} 家店，样本不足以代表完整市场。`};
}

function skuTestRecommendations(priceRows = [], targetMarket = "未知市场", sampleSize = 0) {
  const main=priceRows[0];
  if(!main)return [{sku:"基础单品",structure:"与当前档案产品定义一致",testPrice:"未采集",role:"先补目标市场A/B真实售价",basis:"本批官方导出没有可用的目标市场同币种价格样本",evidenceLabel:"测试建议",confidence:"低"}];
  const range=(low,high)=>({min:main.median*low,max:main.median*high,currency:main.currency});
  const confidence=sampleSize>=5?"中":sampleSize>=3?"中低":"低";
  const basis=`以目标市场 ${main.sampleSize} 个同币种A/B价格样本中位数为规则基准；不是已验证成交价`;
  return [
    {sku:"基础单品",structure:"与当前档案产品定义一致",testPrice:range(.9,1.1),role:"引流与验证基础需求",basis,evidenceLabel:"测试建议",confidence},
    {sku:"双件装",structure:"同款×2",testPrice:range(1.65,1.95),role:"主推组合与客单提升",basis,evidenceLabel:"测试建议",confidence},
    {sku:"四件装",structure:"同款×4",testPrice:range(2.9,3.6),role:"家庭/分享/囤货场景",basis,evidenceLabel:"测试建议",confidence},
    {sku:"场景套装",structure:"当前商品＋强关联场景配件",testPrice:"待补配件成本后生成",role:"差异化与内容演示",basis:"需先补配件、包材、履约和佣金成本",evidenceLabel:"测试建议",confidence:"低"},
    {sku:"加购装",structure:"作为主商品附加购",testPrice:"待补主商品与加购策略",role:"提升转化与连带率",basis:"需结合店铺主商品、贡献利润和运费门槛",evidenceLabel:"测试建议",confidence:"低"},
  ];
}

const MARKET_LANGUAGES = Object.freeze({马来西亚:"当地语言＋英语",印尼:"印尼语＋英语",菲律宾:"英语＋菲律宾语",泰国:"泰语＋英语",越南:"越南语＋英语",新加坡:"英语",美国:"英语",英国:"英语",墨西哥:"西班牙语",巴西:"葡萄牙语",日本:"日语"});

function firstAvailable(values = [], fallback = "未采集") {
  const list=Array.isArray(values)?values:[values];
  return list.map(value=>Array.isArray(value)?value.find(Boolean):value).map(text).find(Boolean)||fallback;
}

function competitivenessDesign(profile, analysisContext = {}) {
  const definition=profile.definition||{},productType=text(definition.productType)||"当前商品",form=firstAvailable(definition.productForm,"产品形态未采集"),scenario=firstAvailable(definition.usageScenarios,"使用场景未采集"),problem=firstAvailable(definition.problemsSolved,"核心痛点未采集"),material=firstAvailable(definition.materials,"材质未采集"),targetMarket=analysisContext.targetMarket||"未采集",target=analysisContext.targetCore||{},structures=analysisContext.structures||[];
  const evidenceInsufficient=target.productCount<3,differentiationLevel=!structures.length?"结构证据不足":structures.length===1?"当前导出结构较集中，直接复制同结构差异化有限":"当前导出存在多种结构，需要选择可验证的差异点";
  const productSuggestions=[
    {direction:"核心功能可视化",suggestion:`围绕“${problem}”强化可被图片和短视频直接演示的功能差异`,evidenceLabel:"测试建议"},
    {direction:"结构与易用性",suggestion:`在“${form}”基础上验证尺寸、操作便利、握持/安装、清洁维护或收纳中的2–3项改进`,evidenceLabel:"测试建议"},
    {direction:"材质与耐用",suggestion:material==="材质未采集"?"先补材质、耐用性和检测证明；未补证据前不生成安全等级或功效卖点":`围绕已记录材质“${material}”验证耐用、清洁与使用体验；所有等级和安全声明必须有证明`,evidenceLabel:"测试建议"},
    {direction:"SKU组合",suggestion:"用基础单品、双件装、多件装或场景套装验证客单价与贡献利润，不只比较销量",evidenceLabel:"测试建议"},
  ];
  const packagingSuggestions=[
    {direction:"本地化信息",suggestion:`${MARKET_LANGUAGES[targetMarket]||"目标市场当地语言＋英语"}呈现核心功能、规格、使用步骤和维护方式`,evidenceLabel:"测试建议"},
    {direction:"功能识别",suggestion:`包装正面清楚展示“${productType}”的核心形态与使用结果，避免与C/D/E误匹配商品混淆`,evidenceLabel:"测试建议"},
    {direction:"套装表达",suggestion:"优先验证数量、颜色/规格区分和完整使用场景；包装必须与实际SKU一致",evidenceLabel:"测试建议"},
  ];
  const scenarioSuggestions=scenario==="使用场景未采集"?[{direction:"场景待补",suggestion:"档案未提供可验证使用场景，先补目标用户、使用步骤和问题后再生成具象场景",evidenceLabel:"数据缺口"}]:[
    {direction:"核心场景",suggestion:`围绕“${scenario}”展示使用前、操作过程和结果`,evidenceLabel:"测试建议"},
    {direction:"问题解决",suggestion:`围绕“${problem}”设计对比，但不得把体验差异表述成未经验证的治疗或绝对功效`,evidenceLabel:"测试建议"},
    {direction:"组合场景",suggestion:"验证独立销售、完整套装和主商品加购三种路径，比较转化率与单笔贡献利润",evidenceLabel:"测试建议"},
  ];
  return {productType,targetMarket,differentiationLevel,evidenceInsufficient,summary:evidenceInsufficient?`目标市场仅 ${target.productCount||0} 个A/B样本，当前只能形成差异化测试方向，不能证明某项设计已具备竞争优势。`:`目标市场已有 ${target.productCount} 个A/B样本，可围绕核心功能、结构易用性、包装和组合方式做条件式差异化测试。`,productSuggestions,packagingSuggestions,scenarioSuggestions,evidenceLabel:evidenceInsufficient?"测试建议":"综合判断"};
}

function contentDirectionDesign(monitor, profile, analysisContext = {}) {
  const definition=profile.definition||{},productType=text(definition.productType)||"当前商品",coreFunction=text(definition.coreFunction)||productType,scenario=firstAvailable(definition.usageScenarios,"使用场景未采集"),problem=firstAvailable(definition.problemsSolved,"核心痛点未采集"),form=firstAvailable(definition.productForm,"产品形态未采集"),targetUser=firstAvailable(definition.targetUsers,"目标用户未采集");
  const videoRows=(monitor.research?.details||[]).flatMap(detail=>detail.videos||[]),hasVideoDetail=videoRows.length>0;
  const directions=[
    {name:"痛点对比",coreMessage:problem==="核心痛点未采集"?"先补核心痛点后再设计对比表达":`对比使用前后处理“${problem}”的步骤、耗时或操作差异`,shots:["问题出现的真实场景","旧方式或未使用状态","当前商品操作过程","结果与清洁/收纳"],validationMetrics:["3秒留存","商品点击率","加购率","支付转化率"],evidenceLabel:"测试建议"},
    {name:"核心结构与功能",coreMessage:`用近景拆解“${form}”，演示“${coreFunction}”，一条素材只讲一个可验证卖点`,shots:["产品首页帧与结构特写","关键部件/步骤","使用动作","结果和规格说明"],validationMetrics:["完播率","点击率","评论中的功能理解度"],evidenceLabel:"测试建议"},
    {name:"使用步骤与维护",coreMessage:scenario==="使用场景未采集"?"使用场景未采集，先补真实使用流程":`面向“${targetUser}”完整展示“${scenario}”的使用、清洁、保存和注意事项`,shots:["准备","分步骤操作","完成结果","清洁维护"],validationMetrics:["收藏率","评论问题","售后问题率"],evidenceLabel:"测试建议"},
    {name:"组合价值",coreMessage:"对比基础单品、双件/多件装、场景套装或加购方案；明确数量和用途，不只强调低价",shots:["不同SKU同框","数量/规格差异","分别对应的用户场景","价格与优惠说明"],validationMetrics:["各SKU转化率","客单价","单笔贡献利润","退款率"],evidenceLabel:"测试建议"},
  ];
  return {hasVideoDetail,videoDetailCount:videoRows.length,evidenceBoundary:hasVideoDetail?`当前有 ${videoRows.length} 条逐行视频明细，但在没有播放、点击、订单与商品销量时间窗对应关系前，仍不能证明某个脚本有效。`:"当前官方商品 XLSX 只有商品级关联视频数量，没有逐条视频播放、点击、订单和销量时间窗，因此不能证明某个脚本已经有效。",directions,prohibitedClaims:["未经证明的治疗、抗菌、防病或绝对功效","没有检测报告支持的材质等级、安全和认证声明","把规则生成的测试建议表述为已验证市场结论"],evidenceLabel:"测试建议"};
}

function validationPlanDesign(profile, skuRecommendations = []) {
  const definition=profile.definition||{},productType=text(definition.productType)||"当前商品",coreFunction=text(definition.coreFunction)||productType,scenario=firstAvailable(definition.usageScenarios,"使用场景未采集"),problem=firstAvailable(definition.problemsSolved,"核心痛点未采集"),skuNames=skuRecommendations.slice(0,3).map(row=>row.sku).filter(Boolean);
  const keywords=unique([productType,...(definition.essentialFeatures||[]).slice(0,5),scenario!=="使用场景未采集"?`${productType} ${scenario}`:"",problem!=="核心痛点未采集"?`${productType} ${problem}`:""].map(text)).slice(0,8);
  return {
    hypotheses:[
      {name:"核心价值是否被目标市场理解",test:[`基础产品表达：“${productType}”`,`功能表达：“${coreFunction}”`],observe:["3秒留存","商品点击率","商品访问","加购率","支付转化率"],decisionRule:"功能表达相对基础表达在点击、加购和支付中持续改善，才保留为主卖点",evidenceLabel:"测试建议"},
      {name:"组合SKU是否优于基础单品",test:skuNames.length?skuNames:["基础单品","双件装","多件/场景套装"],observe:["各SKU转化率","客单价","单笔贡献利润","退款率"],decisionRule:"不能只看销量；以贡献利润、转化和退款共同判断",evidenceLabel:"测试建议"},
      {name:"适合独立销售还是搭售",test:[`${productType}独立链接`,`${productType}场景套装`,"作为关联主商品的加购或赠品"],observe:["商品点击率","支付转化率","连带率","贡献利润"],decisionRule:"独立链接点击高但支付弱、套装或加购转化更好时，优先作为场景配件",evidenceLabel:"测试建议"},
    ],
    searchKeywords:keywords,
    keywordBoundary:keywords.length?"关键词只由当前档案产品类型、关键特征、场景和痛点组合生成；目标市场当地语同义词需人工确认后再用于下一批官方导出。":"当前档案缺少可用产品类型和关键特征，尚不能生成下一轮搜索词。",
  };
}

function buildOfficialExportMarketAnalysis(monitor, profile, candidates, classifications, rawProductCount = candidates.length) {
  const officialExport=officialExportEvidence(monitor);
  const classificationById=new Map(classifications.map(row=>[row.productId,row])),targetMarket=normalizedMarket(monitor.market||profile.definition?.targetMarket||"GLOBAL"),targetMarketSpecified=targetMarket!=="GLOBAL";
  const analysisCandidates=candidates;
  const analysisClassifications=classifications;
  const coreProducts=analysisCandidates.filter(product=>classificationById.get(productKey(product))?.includedInCore),targetCoreProducts=targetMarketSpecified?coreProducts.filter(product=>sameMarket(product.market,targetMarket)):coreProducts;
  const targetAllProducts=targetMarketSpecified?analysisCandidates.filter(product=>sameMarket(product.market,targetMarket)):analysisCandidates;
  const allClassCounts=Object.fromEntries(PRODUCT_ANALYSIS_STANDARD.classificationClasses.map(label=>[label,analysisClassifications.filter(row=>row.classification===label).length]));
  const targetClassCounts=Object.fromEntries(PRODUCT_ANALYSIS_STANDARD.classificationClasses.map(label=>[label,targetAllProducts.filter(product=>classificationById.get(productKey(product))?.classification===label).length]));
  const excludedTopSellers=targetAllProducts.filter(product=>["C","D","E"].includes(classificationById.get(productKey(product))?.classification)).sort((a,b)=>(salesOf(b)||0)-(salesOf(a)||0)).slice(0,5).map(product=>({productId:productKey(product),title:text(product.title||product.name)||"未命名商品",market:normalizedMarket(product.market),shop:text(product.shop)||"未采集",classification:classificationById.get(productKey(product))?.classification||"E",periodSales:salesOf(product),reason:classificationById.get(productKey(product))?.reason||"不属于A/B正式分析样本"}));
  const nonCoreReferenceProducts=analysisCandidates.filter(product=>["C","D","E"].includes(classificationById.get(productKey(product))?.classification));
  const nonCoreReferenceRows=nonCoreReferenceProducts.sort((a,b)=>(salesOf(b)||0)-(salesOf(a)||0)).slice(0,20).map(product=>{const row=classificationById.get(productKey(product))||{};return {productId:productKey(product),title:text(product.title||product.name)||"未命名商品",market:normalizedMarket(product.market),shop:text(product.shop)||"未采集",classification:row.classification||"E",periodSales:salesOf(product),price:priceOf(product),priceRaw:text(product.priceRaw)||null,reason:row.reason||"非A/B参考样本",evidenceLabel:"数据事实"};});
  const nonCoreReferenceMetrics=marketAnalysisMetrics(nonCoreReferenceProducts,targetMarketSpecified?targetMarket:"全球扫描");
  const targetCore=marketAnalysisMetrics(targetCoreProducts,targetMarketSpecified?targetMarket:"全球扫描"),validation=targetValidation(targetCore,targetMarketSpecified);
  const crossMarketRows=marketMetrics(coreProducts).map(row=>({...row,market:normalizedMarket(row.market),prices:priceEvidence(coreProducts.filter(product=>sameMarket(product.market,row.market)))}));
  const isSupplemental=market=>["GLOBAL","未知市场","全球","地区不明"].includes(normalizedMarket(market));
  const formalMarkets=crossMarketRows.filter(row=>!isSupplemental(row.market)),supplementalMarkets=crossMarketRows.filter(row=>isSupplemental(row.market));
  const strongestReference=formalMarkets.filter(row=>!targetMarketSpecified||!sameMarket(row.market,targetMarket)).sort((a,b)=>(b.periodSales||0)-(a.periodSales||0)||b.productCount-a.productCount)[0]||null;
  const structureGroups=new Map();
  for(const product of coreProducts){const structure=structureOf(product),group=structureGroups.get(structure)||{structure,products:[],shops:new Set(),markets:new Set(),classCounts:{A:0,B:0},periodSales:0,periodSalesCollectedCount:0,targetProductCount:0,targetPeriodSales:0,targetSalesCollectedCount:0,referenceProductCount:0,referencePeriodSales:0,referenceSalesCollectedCount:0};const classification=classificationById.get(productKey(product))?.classification||"B",sales=salesOf(product);group.products.push(product);if(text(product.shop))group.shops.add(text(product.shop));group.markets.add(normalizedMarket(product.market));group.classCounts[classification]=(group.classCounts[classification]||0)+1;if(sales!==null){group.periodSales+=sales;group.periodSalesCollectedCount+=1}if(targetMarketSpecified&&sameMarket(product.market,targetMarket)){group.targetProductCount+=1;if(sales!==null){group.targetPeriodSales+=sales;group.targetSalesCollectedCount+=1}}if(strongestReference&&sameMarket(product.market,strongestReference.market)){group.referenceProductCount+=1;if(sales!==null){group.referencePeriodSales+=sales;group.referenceSalesCollectedCount+=1}}structureGroups.set(structure,group);}
  const structures=[...structureGroups.values()].map(group=>({structure:group.structure,relationship:group.classCounts.A?`A直接同款 ${group.classCounts.A} / B高度相似 ${group.classCounts.B}`:`B高度相似 ${group.classCounts.B}`,productCount:group.products.length,shopCount:group.shops.size,markets:[...group.markets],periodSales:group.periodSalesCollectedCount?group.periodSales:null,targetProductCount:group.targetProductCount,targetPeriodSales:group.targetSalesCollectedCount?group.targetPeriodSales:null,referenceProductCount:group.referenceProductCount,referencePeriodSales:group.referenceSalesCollectedCount?group.referencePeriodSales:null,productIds:group.products.map(productKey)})).sort((a,b)=>(b.targetPeriodSales||0)-(a.targetPeriodSales||0)||(b.periodSales||0)-(a.periodSales||0));
  const targetPriceRows=targetMarketSpecified?(targetCore.prices||[]):[],referencePriceRows=strongestReference?.prices||[];
  const targetPriceSampleCount=targetPriceRows.reduce((sum,row)=>sum+(numberOrNull(row.sampleSize)||0),0);
  const archiveComparisonRows=targetPriceRows.length?targetPriceRows:referencePriceRows,archiveComparisonMarket=targetPriceRows.length?targetMarket:(strongestReference?.market||"未采集"),archivePriceComparisonResult=archivePriceComparison(profile.definition,archiveComparisonRows,archiveComparisonMarket);
  const risks=[];
  if(!targetMarketSpecified)risks.push("档案未指定单一目标市场，不能形成当地市场进入结论");
  if(targetCore.productCount<3)risks.push("目标市场A/B样本少于3个，价格、集中度和结构结论仅作有限验证");
  if(targetCore.top1ProductConcentration!==null&&targetCore.top1ProductConcentration>=.7)risks.push("目标市场周期销量高度集中于单一商品");
  if(targetCore.top1ShopConcentration!==null&&targetCore.top1ShopConcentration>=.7)risks.push("目标市场周期销量高度集中于单一店铺");
  if(!targetPriceRows.length)risks.push("目标市场A/B样本没有可用售价，不能生成数值测试价格");
  if(!coreProducts.length&&nonCoreReferenceRows.length)risks.push(`当前没有A/B同款量价样本；完整官方 XLSX 中 ${nonCoreReferenceRows.length} 个C/D/E结果只作为替代或误匹配参考，不能冒充当前商品市场规模`);
  const opportunities=[];
  if(validation.level==="multi_point")opportunities.push("目标市场已出现多个A/B商品和店铺，可进入差异化SKU与素材验证");
  else if(validation.level==="limited")opportunities.push("目标市场已有同款/高度相似成交证据，可先做小样本低预算验证");
  if(strongestReference)opportunities.push(`${strongestReference.market}可作为结构、内容与价格策略的参考市场，但金额不跨币种直接比较`);
  if(!coreProducts.length&&nonCoreReferenceRows.some(row=>row.classification==="C"))opportunities.push("本批存在C类替代品，可用于理解相邻需求、标题表达和低成本素材假设，但不用于当前商品A/B量价结论");
  const priceAnalysis={targetMarket,targetPrices:targetPriceRows,referenceMarket:strongestReference?.market||"未采集",referencePrices:referencePriceRows,sampleCount:targetPriceSampleCount,archivePriceComparison:archivePriceComparisonResult,conclusion:targetPriceSampleCount>=3?`目标市场已有 ${targetPriceSampleCount} 个A/B价格样本，可生成样本内价格分布；仍不代表真实成交价带。`:targetPriceSampleCount?`目标市场只有 ${targetPriceSampleCount} 个A/B价格样本，只能作为单点/有限价格证据。`:"目标市场A/B售价未采集，不能形成价格判断。",evidenceLabel:"数据事实"};
  const decisionSupport=buildProductSpecificDecisionSupport({monitor,profile,marketAnalysis:{targetMarket,targetCore:{...targetCore,validation},structures,priceAnalysis}});
  const exportMeta=monitor.imageSearch||monitor.sourceMeta?.imageSearch||{};
  const sourceFile=officialExport.sourceFile,sourceFiles=officialExport.sourceFiles,derivedBatchId=sourceFiles.map(file=>file.match(/\/(cvw_[^/]+)\//)?.[1]||"").find(Boolean)||"";
  const provider=text(monitor.discoveryProvider||exportMeta.provider).toLowerCase(),sourceType=text(monitor.sourceMeta?.sourceType||exportMeta.sourceType)||(provider==="fastmoss"?"fastmoss_product_search_workbook":"zhenghe_product_search_workbook");
  return {
    schemaVersion:"official-xlsx-market-analysis.v1",generatedAt:new Date().toISOString(),sourcePolicy:"official_export_only",source:officialExport.source||(provider==="fastmoss"?"FastMoss 官方导出":"郑和官方导出"),sourceType:officialExport.sourceType||sourceType,sourceFile,sourceFiles,sourceFileName:officialExport.sourceFileNames[0]||text(exportMeta.exportFileName),sourceFileNames:officialExport.sourceFileNames,collectedAt:officialExport.collectedAt||"未采集",exportedCount:officialExport.exportedCount,officialExportMode:officialExport.mode,candidateCoverage:officialExport.candidateCoverage,selectedCoverage:officialExport.selectedCoverage,missingCandidateProductIds:officialExport.missingCandidateProductIds,missingSelectedProductIds:officialExport.missingSelectedProductIds,taskId:text(monitor.id)||"未采集",batchId:text(monitor.research?.batchId)||derivedBatchId||"未采集",targetMarket,targetMarketSpecified,
    sample:{rawCount:rawProductCount,deduplicatedCount:candidates.length,analysisPoolCount:analysisCandidates.length,coreCount:coreProducts.length,targetReturnedCount:targetAllProducts.length,targetCoreCount:targetCoreProducts.length},
    cleaning:{classCounts:allClassCounts,targetClassCounts,classificationPolicy:profile.classificationPolicy,excludedTopSellers,coreRule:"正式市场分析只使用A直接同款与B高度相似；C/D/E保留为清洗证据，不进入核心销量、价格和跨国排名。"},
    nonCoreReference:{scope:"包含完整官方 XLSX 中被判为C/D/E的商品；用于替代关系、误匹配和测试假设，不进入A/B销量、价格、结构、市场排名或Go/No-Go结论。",productCount:nonCoreReferenceProducts.length,classCounts:Object.fromEntries(PRODUCT_ANALYSIS_STANDARD.classificationClasses.map(label=>[label,analysisClassifications.filter(row=>row.classification===label).length])),metrics:nonCoreReferenceMetrics,products:nonCoreReferenceRows,evidenceLabel:"数据事实"},
    targetCore:{...targetCore,validation},structures,
    crossMarket:{formalMarkets,supplementalMarkets,strongestReferenceMarket:strongestReference,rule:"正式跨国比较只使用A/B样本；GLOBAL、地区不明记录仅作补充；不同币种价格与GMV不直接换算或汇总。"},
    priceAnalysis,
    productFamily:decisionSupport.family,
    productFamilyLabel:decisionSupport.playbookLabel,
    skuRecommendations:decisionSupport.skuRecommendations,
    competitiveness:decisionSupport.competitiveness,
    contentDirections:decisionSupport.contentDirections,
    validationPlan:decisionSupport.validationPlan,
    judgment:{validation,opportunities,risks,worthDoing:validation.level==="multi_point"?"可进入条件式测试":validation.level==="limited"?"仅建议小规模验证":nonCoreReferenceRows.length?"不可据此判断市场进入；可做低成本产品定义与素材验证":"A/B同款证据不足；先修正竞品池或补充定义验证",evidenceLabel:validation.level==="not_validated"||validation.level==="target_market_missing"?"测试建议":"综合判断"},
  };
}

function countryStructureMetrics(products = []) {
  const groups=new Map(),marketSales=new Map();
  for(const product of products){const market=text(product.market)||"未知市场",sales=salesOf(product)||0;marketSales.set(market,(marketSales.get(market)||0)+sales);const structure=structureOf(product),key=`${market}|${structure}`,group=groups.get(key)||{market,structure,products:[],shops:new Set(),sales:0,prices:[],currencies:new Set()};group.products.push(product);if(text(product.shop))group.shops.add(text(product.shop));group.sales+=sales;const price=priceOf(product);if(price!==null)group.prices.push(price);group.currencies.add(currencyFor(product));groups.set(key,group);}
  return [...groups.values()].map(group=>({market:group.market,structure:group.structure,productCount:group.products.length,shopCount:group.shops.size,periodSales:group.sales,salesShare:(marketSales.get(group.market)||0)?group.sales/marketSales.get(group.market):null,medianPrice:group.prices.length?quantile(group.prices.sort((a,b)=>a-b),.5):null,currencies:[...group.currencies],creatorCoverage:group.products.length?group.products.filter(item=>numberOrNull(item.relatedCreators)>0).length/group.products.length:null,videoCoverage:group.products.length?group.products.filter(item=>numberOrNull(item.relatedVideos)>0).length/group.products.length:null,productIds:group.products.map(productKey)})).sort((a,b)=>a.market.localeCompare(b.market,"zh-CN")||b.periodSales-a.periodSales);
}

function countryPriceStructureMetrics(products = [], priceBands = []) {
  const bandByProduct=new Map();for(const group of priceBands)for(const band of group.bands||[])for(const id of band.productIds||[])bandByProduct.set(String(id),{label:band.label,range:band.range,currency:group.currency});
  const groups=new Map();
  for(const product of products){const market=text(product.market)||"未知市场",structure=structureOf(product),band=bandByProduct.get(productKey(product))||{label:"价格未采集",range:"未采集",currency:currencyFor(product)},key=`${market}|${band.label}|${structure}`,group=groups.get(key)||{market,priceBand:band.label,priceRange:band.range,currency:band.currency,structure,products:[],shops:new Set(),sales:0};group.products.push(product);if(text(product.shop))group.shops.add(text(product.shop));group.sales+=salesOf(product)||0;groups.set(key,group);}
  return [...groups.values()].map(group=>({market:group.market,priceBand:group.priceBand,priceRange:group.priceRange,currency:group.currency,structure:group.structure,productCount:group.products.length,shopCount:group.shops.size,periodSales:group.sales,productIds:group.products.map(productKey)})).sort((a,b)=>a.market.localeCompare(b.market,"zh-CN")||b.periodSales-a.periodSales);
}

function globalSameCases(countryStructures = []) {
  const groups=new Map();for(const row of countryStructures){const group=groups.get(row.structure)||{structure:row.structure,markets:new Set(),productCount:0,shopCount:0,periodSales:0,rows:[]};group.markets.add(row.market);group.productCount+=row.productCount;group.shopCount+=row.shopCount;group.periodSales+=row.periodSales||0;group.rows.push(row);groups.set(row.structure,group);}
  return [...groups.values()].map(group=>({structure:group.structure,markets:[...group.markets],marketCount:group.markets.size,productCount:group.productCount,shopCount:group.shopCount,periodSales:group.periodSales,validationLabel:group.markets.size>=2&&group.productCount>=3&&group.shopCount>=2?"跨市场重复验证":group.periodSales>0?"单点强案例":"证据不足",evidenceLabel:"数据事实"})).sort((a,b)=>b.marketCount-a.marketCount||b.periodSales-a.periodSales);
}

function snapshotSignature(snapshot = {}) {
  return JSON.stringify([snapshot.snapshotPeriod,snapshot.snapshotDateRange,snapshot.priceRaw,snapshot.sales7d??snapshot.sales,snapshot.gmv7dValue??snapshot.gmvValue??snapshot.gmvRaw,snapshot.categoryRank??snapshot.rank,snapshot.relatedVideos,snapshot.relatedCreators]);
}

function snapshotQuality(monitor = {}) {
  const entities=[];
  for(const [productId,history] of Object.entries(monitor.productSnapshots||{})){
    const rows=Array.isArray(history)?history:[],signatures=unique(rows.map(snapshotSignature)),periods=unique(rows.map(row=>text(row.snapshotPeriod||row.snapshotDateRange)).filter(Boolean));
    entities.push({productId,snapshotCount:rows.length,distinctFactCount:signatures.length,periods,canCompare:rows.length>=2&&signatures.length>=2&&periods.length<=1,issue:rows.length<2?"只有首次基线":signatures.length<2?"多次采集事实完全相同，疑似旧缓存或没有发生可验证变化":periods.length>1?"统计周期不一致，不可直接比较":""});
  }
  const comparable=entities.filter(item=>item.canCompare).length,identical=entities.filter(item=>item.snapshotCount>=2&&item.distinctFactCount<2).length;
  return {entityCount:entities.length,comparableEntityCount:comparable,identicalRepeatedEntityCount:identical,canStateTrend:comparable>0,rule:comparable>0?"仅对统计周期一致且事实发生变化的相邻真实快照描述变化":"当前没有满足条件的有效相邻快照，不输出增长、下降或趋势结论",entities};
}

function hasValue(value) { return value!==null&&value!==undefined&&text(value)!==""; }
function hasAnyValue(records, keys) { return records.some(record=>keys.some(key=>hasValue(record?.[key]))); }

function anomalyFacts(products = [], priceBands = []) {
  const bandByProduct=new Map();for(const group of priceBands)for(const band of group.bands||[])for(const id of band.productIds||[])bandByProduct.set(String(id),{group,band});
  const marketSales=new Map();for(const product of products){const market=text(product.market)||"未知市场",rows=marketSales.get(market)||[];const sales=salesOf(product);if(sales!==null)rows.push(sales);marketSales.set(market,rows);}
  const rows=[];
  for(const product of products){const id=productKey(product),market=text(product.market)||"未知市场",sales=salesOf(product),price=priceOf(product),reasons=[];const medianSales=quantile((marketSales.get(market)||[]).sort((a,b)=>a-b),.5);const bandInfo=bandByProduct.get(id);if(sales!==null&&medianSales>0&&sales>=medianSales*3)reasons.push("周期销量高于同市场中位数3倍，存在头部集中");if(price!==null&&bandInfo?.group?.quartiles?.q25>0&&price<bandInfo.group.quartiles.q25*.5)reasons.push("价格低于同市场Q25的一半，需核验低价、规格或促销口径");if(reasons.length)rows.push({productId:id,title:text(product.title||product.name)||"未命名商品",market,shop:text(product.shop)||"未采集",price:price??null,periodSales:sales,reasons,evidenceLabel:"数据事实"});}
  return rows;
}

function dataGaps(monitor, coreProducts, quality, context = {}) {
  const gaps=[];
  const add=(field,impact,priority,method,frequency,status="未采集")=>gaps.push({field,status,impact,priority,method,frequency});
  const product=monitor.product||{},definition=context.definition||{},costSources=[product,monitor.costModel||{},monitor.costs||{}],supplySources=[product,monitor.supplyChain||{}];
  if(!coreProducts.length)add("A+B核心商品","不能形成当前商品的同款量价、集中度和市场进入结论；仍可基于建档/原图输出产品定义、内容方向、验证假设，并将C/D/E明确标为非核心参考","P0","复核产品定义与已选竞品；优先补充可验证的直接同款或高度相似商品","每次定义或监控对象变化");
  if(definition.identityConflict?.keywordConflict)add("档案残留关键词","旧关键词会污染产品定义、竞品分类和价格结构","P0","删除或修正与当前商品不一致的档案关键词，并保存新的定义版本","立即","疑似污染");
  if((definition.missingDefinitionFields||[]).length)add("结构化产品定义",`缺少：${definition.missingDefinitionFields.join("、")}；影响A/B/C/D/E清洗和结构机会判断`,"P1","补充商品形态、场景、规格、材质、目标用户、解决问题、替代品和误匹配词","建档/定义变化时","部分完成");
  if(text(monitor.market||definition.targetMarket).toUpperCase()==="GLOBAL")add("目标国家/地区","只能输出全球扫描结果，不能完成目标国家进入决策","P1","在档案中选择本轮主分析国家；扫描市场仍可保持全球","每次分析目的变化时");
  if(!hasAnyValue([product],["plannedPrice","currentPrice"]))add("当前/计划售价","不能判断用户售价位于低价、主流或高价区，也不能给出条件式定价结论","P1","补充当地币计划售价或当前真实成交价","价格变化时");
  if(!hasAnyValue(costSources,["productCost","cost","packagingCost","fulfillmentCost","shippingCost","platformFee","creatorCommission","adCost","discountCost","tax","refundLoss"]))add("成本与贡献利润","不能回答商品是否值得做、价格是否成立或Go/No-Go","P0","补充产品、包材、履约物流、平台、佣金、广告、优惠、税费和退款损耗","成本变化时");
  if(!hasAnyValue([product,monitor.compliance||{}],["compliance","certifications","ingredients","testReport","listingEligibility"]))add("规格/成分/合规与可售性","不能确认是否能上架、宣传或安全交付","P0","补充规格、成分、检测报告和目标国家合规资料","上架前/资料变化时");
  if(!hasAnyValue(supplySources,["moq","leadTime","inventory","replenishmentCycle","capacity"]))add("MOQ、交期、库存与产能","不能判断首批备货、断货或供应风险","P1","补充供应商MOQ、交期、现货、补货周期和日产能","每周/供应变化时");
  if(!hasValue(definition.analysisGoal))add("本轮主要分析目的","建议动作只能按商品阶段给出，无法按本轮最重要决策排序","P2","在档案中补充本轮分析方向，例如选品、定价、上架、放量或止损","每轮分析");
  if(context.selectedProductCount>0&&context.missingSelectedProductIds.length){
    add("已选竞品本批返回完整性",`已选 ${context.selectedProductCount} 个竞品，本批仅返回 ${context.returnedSelectedProductCount} 个；缺失对象不进入本批市场、价格带和结构统计`,"P1","按相同筛选条件更新快照，并核查商品是否下架或已不在结果集","按档案频率","本批未返回");
  }
  if(coreProducts.length&&context.classCounts?.A===0){
    add("A类直接同款","当前正式样本只有B类高度相似商品，不能把相似品结论直接当作同款结论","P1","复核当前产品定义与已选竞品，补充至少1个可验证的直接同款","产品定义或监控对象变化时","待人工确认");
  }
  if(coreProducts.some(item=>salesOf(item)===null))add("周期销量","影响效率、集中度和动态价格带","P1","郑和商品搜索/详情快照","每日/每周");
  if(coreProducts.some(item=>priceOf(item)===null))add("真实售价","影响价格带和目标售价位置","P1","郑和商品详情快照","每日/每周");
  if(!quality.canStateTrend)add("有效相邻快照","不能判断增长、下降、爆发或衰退","P1","按同一统计周期再次采集并校验缓存","按档案频率");
  if(["testing","scaling","stable"].includes(monitor.productStatus)){
    add("Seller Center曝光/访客/加购/支付","不能诊断自身链接转化漏斗","P0","接入TikTok Shop Seller Center或运营上传","每日");
    if(!hasAnyValue([monitor.sellerMetrics||{}],["naturalOrders","adOrders","creatorOrders","liveOrders"]))add("自然/广告/达人/直播订单拆分","不能判断真实流量来源与渠道效率","P1","接入Seller Center渠道订单或运营上传","每日");
    if(!hasAnyValue([monitor.adMetrics||{}],["spend","cpa","roas","orders"]))add("广告消耗、CPA与ROAS","不能判断付费流量是否可持续","P1","接入TikTok Ads或上传投放报表","每日");
  }
  if(!(monitor.research?.details||[]).some(detail=>(detail.videos||[]).some(video=>text(video.productId||video.videoUrl))))add("视频与商品关联键","不能证明Hook、脚本或达人驱动销量","P1","郑和关联视频明细导出","每周");
  const retryPlan=monitor.research?.retryPlan||{},researchCounts=monitor.research?.counts||{};
  const retryableCount=(retryPlan.productIds||[]).length+(retryPlan.shopIds||[]).length;
  const cappedCount=(retryPlan.cappedProductIds||[]).length+(retryPlan.cappedShopIds||[]).length;
  const unavailableCount=(retryPlan.unavailableProductIds||[]).length+(retryPlan.unavailableShopIds||[]).length;
  const legacyCapOnly=monitor.research?.status==="partial"&&cappedCount>0&&retryableCount===0&&unavailableCount===0&&!(monitor.research?.missingFields||[]).length;
  const unresolvedResearch=monitor.research?.status==="failed"||retryableCount>0||unavailableCount>0||(monitor.research?.status==="partial"&&!legacyCapOnly);
  if(unresolvedResearch){
    const completedProducts=Number(researchCounts.detailsCompleted)||0,completedShops=Number(researchCounts.shopsCompleted)||0;
    const detail=`商品详情完成 ${completedProducts}/${context.selectedProductCount||coreProducts.length}，店铺详情完成 ${completedShops}/${Number(researchCounts.shops)||0}`;
    add("竞品商品/店铺逐行详情",detail,"P1","只补充失败、官网未返回或官网明确不可用的对象","失败后/下一监控周期","部分完成");
  }
  if(!hasAnyValue([monitor.afterSales||{},product],["refundOrders","returnOrders","cancelOrders","reviewIssues","customerServiceIssues"]))add("退款、退货与售后问题归因","不能判断产品质量、预期差、物流或客服风险","P2","接入Seller Center售后数据并按原因归类","每周");
  if(!hasAnyValue([monitor.lifecycleMetrics||{},product],["repeatPurchaseRate","ltv","customerCohort","brandSearch"]))add("复购、LTV与品牌生命周期","不能形成长期复购和品牌防守结论","P3","按月沉淀复购、客户分群、LTV和品牌搜索数据","每月");
  return gaps;
}

export function buildProductAnalysisSummary(monitor = {}, profileInput = null) {
  const profile=profileInput||createProductAnalysisProfile(monitor,monitor.analysisProfile),rawCandidates=Array.isArray(monitor.candidateProducts)?monitor.candidateProducts:[],deduped=dedupeProducts(rawCandidates),candidates=deduped.products;
  const officialExport=officialExportEvidence(monitor);
  const classifications=candidates.map(product=>classifyProductForAnalysis(product,monitor,profile)),byId=new Map(classifications.map(item=>[item.productId,item]));
  const selectedIds=new Set((monitor.monitoredProductIds||[]).map(text).filter(Boolean)),analysisPoolProducts=candidates;
  const returnedSelectedProducts=candidates.filter(product=>selectedIds.has(productKey(product))),returnedSelectedIds=new Set(returnedSelectedProducts.map(productKey)),missingSelectedProductIds=selectedIds.size?[...selectedIds].filter(id=>!returnedSelectedIds.has(id)):[];
  const coreProducts=analysisPoolProducts.filter(product=>byId.get(productKey(product))?.includedInCore),poolClassifications=classifications;
  const classCounts=Object.fromEntries(PRODUCT_ANALYSIS_STANDARD.classificationClasses.map(label=>[label,poolClassifications.filter(item=>item.classification===label).length])),discoveryClassCounts=Object.fromEntries(PRODUCT_ANALYSIS_STANDARD.classificationClasses.map(label=>[label,classifications.filter(item=>item.classification===label).length]));
  const quality=snapshotQuality(monitor),markets=marketMetrics(coreProducts),priceBands=buildDynamicBands(coreProducts),countryStructures=countryStructureMetrics(coreProducts),countryPriceStructures=countryPriceStructureMetrics(coreProducts,priceBands),sameCases=globalSameCases(countryStructures),currencies=unique(coreProducts.map(currencyFor));
  const analysisBlocked=Boolean(profile.definition?.analysisBlocked);
  const marketAnalysis=analysisBlocked?null:buildOfficialExportMarketAnalysis(monitor,profile,candidates,classifications,rawCandidates.length);
  const gaps=dataGaps(monitor,coreProducts,quality,{selectedProductCount:selectedIds.size,returnedSelectedProductCount:returnedSelectedProducts.length,missingSelectedProductIds,classCounts,definition:profile.definition});
  const currencyComparable=currencies.length<=1;
  const excludedProducts=classifications.filter(item=>!item.includedInCore).map(item=>({...item,exclusionReason:item.reason}));
  const crossMarketValidation=sameCases.some(item=>item.validationLabel==="跨市场重复验证")?"跨市场重复验证":markets.some(item=>item.validationLabel==="单点强案例")?"单点强案例":"证据不足";
  const stageFocus=STAGE_FOCUS[monitor.productStatus]||STAGE_FOCUS.pending_evaluation;
  const detailedResult=marketAnalysis?buildDetailedProductAnalysisResult({monitor,profile,marketAnalysis,classifications,candidates,dataGaps:gaps}):null;
  const templateAnalysis=marketAnalysis?buildCodexTemplateAnalysis({monitor,evidenceDraft:detailedResult,base:{
    schemaVersion:"product-analysis-template.v1",sourcePolicy:"archive_image_plus_archive_fields_plus_verified_official_xlsx",
    scope:"商品建档与当前原图用于定义分析对象；官方XLSX用于商品事实与市场样本；A/B进入正式量价结论，C/D/E只作清洗、替代关系与测试参考。缺失字段标记未采集，不阻断产品定义和低成本验证方案。",
    productDefinition:profile.definition,dataCleaning:marketAnalysis.cleaning,coreMarket:marketAnalysis.targetCore,productStructures:marketAnalysis.structures,crossMarket:marketAnalysis.crossMarket,priceAnalysis:marketAnalysis.priceAnalysis,skuRecommendations:marketAnalysis.skuRecommendations,competitiveness:marketAnalysis.competitiveness,contentDirections:marketAnalysis.contentDirections,validationPlan:marketAnalysis.validationPlan,nonCoreReference:marketAnalysis.nonCoreReference,
    analysisInsights:detailedResult?.analysisInsights||null,contentEvidenceAnalysis:detailedResult?.contentEvidenceAnalysis||null,
    productFamily:marketAnalysis.productFamily,productFamilyLabel:marketAnalysis.productFamilyLabel,reusePolicy:detailedResult?.reusePolicy||"same archived XLSX inputs rebuild analysis without export",
  }}):null;
  const codexAnalysisCompleted=templateAnalysis?.status==="completed";
  const codexActions=codexAnalysisCompleted?unique([
    ...(templateAnalysis.sectionMap?.["conclusion-first"]?.actions||[]),
    ...(templateAnalysis.sectionMap?.["worth-doing"]?.actions||[]),
    ...(templateAnalysis.sectionMap?.validation?.actions||[]),
  ].map(item=>text(item?.text||item?.content))):[];
  return {
    schemaVersion:"product-analysis-summary.v1",standardVersion:PRODUCT_ANALYSIS_STANDARD_VERSION,standardName:PRODUCT_ANALYSIS_STANDARD.name,generatedAt:new Date().toISOString(),monitorId:text(monitor.id),definitionId:profile.definitionId,definitionVersion:profile.definitionVersion,
    productDefinition:profile.definition,analysisGate:{blocked:analysisBlocked,reasons:[...(profile.definition?.blockReasons||[])],requiredEvidence:[profile.definition?.imageEvidence?.semanticVerified?"当前商品原图的结构化识别（图片指纹一致）":profile.definition?.imageEvidence?.searchBoundVerified?"当前商品原图指纹绑定的官方识图导出（不等同像素语义识别）":"当前商品原图的结构化识别或原图指纹绑定的官方识图导出","当前商品建档字段","当前商品官方 XLSX 导出"],evidenceStatus:{image:profile.definition?.imageEvidence?.status||"missing",archive:Boolean(text(monitor.product?.name)||text(monitor.product?.category)||text(monitor.product?.keywords)||text(monitor.product?.description)),officialExport:officialExport.available,officialExportMode:officialExport.mode,sourceFiles:officialExport.sourceFiles,candidateCoverage:officialExport.candidateCoverage,selectedCoverage:officialExport.selectedCoverage,missingCandidateProductIds:officialExport.missingCandidateProductIds,missingSelectedProductIds:officialExport.missingSelectedProductIds}},definitionWarnings:[...(profile.definition?.warnings||[])],classificationPolicy:profile.classificationPolicy,classifications,classCounts,discoveryClassCounts,coreClasses:["A","B"],analysisPoolSource:"official_xlsx_candidates",analysisPoolProductIds:analysisPoolProducts.map(productKey),monitoredProductIds:[...selectedIds],returnedMonitoredProductIds:returnedSelectedProducts.map(productKey),missingSelectedProductIds,coreProductIds:analysisBlocked?[]:coreProducts.map(productKey),excludedProductIds:poolClassifications.filter(item=>!item.includedInCore).map(item=>item.productId),discoveryExcludedProductIds:excludedProducts.map(item=>item.productId),excludedProducts,
    metrics:{rawProductCount:rawCandidates.length,deduplicatedProductCount:candidates.length,duplicateProductCount:deduped.duplicateProductIds.length,selectedProductCount:selectedIds.size,returnedSelectedProductCount:returnedSelectedProducts.length,missingSelectedProductCount:missingSelectedProductIds.length,analysisPoolCount:analysisPoolProducts.length,coreProductCount:analysisBlocked?0:coreProducts.length,excludedProductCount:analysisPoolProducts.length-(analysisBlocked?0:coreProducts.length),discoveryExcludedProductCount:candidates.length-(analysisBlocked?0:coreProducts.length),marketCount:analysisBlocked?0:markets.length,periodSales:analysisBlocked?null:coreProducts.some(item=>salesOf(item)!==null)?coreProducts.reduce((sum,item)=>sum+(salesOf(item)||0),0):null,cumulativeSales:analysisBlocked?null:coreProducts.some(item=>totalSalesOf(item)!==null)?coreProducts.reduce((sum,item)=>sum+(totalSalesOf(item)||0),0):null,activeProductRate:analysisBlocked?null:coreProducts.length?coreProducts.filter(item=>(salesOf(item)||0)>0).length/coreProducts.length:null,top1ProductConcentration:analysisBlocked?null:concentration(coreProducts.map(item=>salesOf(item)).filter(value=>value!==null),1),top3ProductConcentration:analysisBlocked?null:concentration(coreProducts.map(item=>salesOf(item)).filter(value=>value!==null),3),top5ProductConcentration:analysisBlocked?null:concentration(coreProducts.map(item=>salesOf(item)).filter(value=>value!==null),5),currencyComparable,currencies},
    dataValidity:{source:officialExport.source||text(monitor.sourceMeta?.source||monitor.source)||"未采集",sourceType:officialExport.sourceType||text(monitor.sourceMeta?.sourceType||monitor.imageSearch?.sourceType)||"未采集",sourceFile:officialExport.sourceFile||"未采集",sourceFiles:officialExport.sourceFiles,sourceFileName:officialExport.sourceFileNames[0]||"未采集",sourceFileNames:officialExport.sourceFileNames,exportedCount:officialExport.exportedCount,collectedAt:officialExport.collectedAt||text(monitor.lastCollectedAt||monitor.updatedAt)||"未采集",officialExportMode:officialExport.mode,candidateCoverage:officialExport.candidateCoverage,selectedCoverage:officialExport.selectedCoverage,missingCandidateProductIds:officialExport.missingCandidateProductIds,missingSelectedProductIds:officialExport.missingSelectedProductIds,batchId:text(monitor.research?.batchId)||"未采集",taskId:text(monitor.research?.taskId||monitor.id)||"未采集",sampleType:"完整官方 XLSX 去重候选",monitoringSampleType:"已选监控对象的本批返回样本",snapshotType:quality.canStateTrend?"连续可比较快照":"单次或不可比较快照",period:text(monitor.scanPeriod)||"未采集",rawProductCount:rawCandidates.length,deduplicatedProductCount:candidates.length,duplicateProductIds:deduped.duplicateProductIds,missingProductIdCount:candidates.filter(item=>!stableProductKey(item)).length,currencies},
    markets:analysisBlocked?[]:markets,priceBands:analysisBlocked?[]:priceBands,countryStructures:analysisBlocked?[]:countryStructures,countryPriceStructures:analysisBlocked?[]:countryPriceStructures,globalSameCases:analysisBlocked?[]:sameCases,anomalies:analysisBlocked?[]:anomalyFacts(coreProducts,priceBands),marketAnalysis,templateAnalysis,validationSummary:analysisBlocked?{label:"商品定义待确认",evidenceLabel:"数据限制",repeatedStructureCount:0,singlePointMarketCount:0}:{label:crossMarketValidation,evidenceLabel:crossMarketValidation==="证据不足"?"测试建议":"数据事实",repeatedStructureCount:sameCases.filter(item=>item.validationLabel==="跨市场重复验证").length,singlePointMarketCount:markets.filter(item=>item.validationLabel==="单点强案例").length},snapshotQuality:quality,
    crossMarketPolicy:{coreClasses:["A","B"],currencyComparable,rule:currencyComparable?"币种一致，可在保留当地币口径后比较金额":"存在不同币种，不汇总或直接比较GMV/价格；仅比较销量、效率、结构和内容供给"},
    stageDiagnosis:{productStatus:text(monitor.productStatus||"pending_evaluation"),focus:stageFocus,sellerCenterRequired:["testing","scaling","stable"].includes(monitor.productStatus),goNoGo:analysisBlocked?"商品定义证据未通过，暂停市场结论和执行建议":codexAnalysisCompleted?templateAnalysis.conclusion||"网页 GPT 已完成分析，但未单列Go/No-Go摘要":"规则引擎已生成证据草稿，等待网页 GPT 结合商品原图、建档与官方XLSX完成最终分析",roadmap:analysisBlocked||!codexAnalysisCompleted?[]:codexActions.map((action,index)=>({priority:index<2?"P0":index<5?"P1":"P2",sequence:index+1,focus:action,action,evidenceRequired:"由网页 GPT 基于当前输入证据形成；输入指纹变化后自动失效"}))},
    dataGaps:gaps,
    conclusionLabels:[...PRODUCT_ANALYSIS_STANDARD.conclusionLabels],
    truthPolicy:{...PRODUCT_ANALYSIS_STANDARD.truthPolicy},
    standardOutputs:[...PRODUCT_ANALYSIS_STANDARD.outputs],
  };
}

export function refreshProductAnalysis(monitor = {}, { definitionChanged=false } = {}) {
  monitor.analysisProfile=createProductAnalysisProfile(monitor,monitor.analysisProfile,{forceNew:definitionChanged});
  monitor.analysisSummary=buildProductAnalysisSummary(monitor,monitor.analysisProfile);
  refreshCodexMonitoringAnalysisStates(monitor);
  return monitor.analysisSummary;
}
