import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  PRODUCT_ANALYSIS_STANDARD_VERSION,
  buildProductAnalysisSummary,
  classifyProductForAnalysis,
  createProductAnalysisProfile,
} from "../automation/product-analysis-standard.mjs";

const imageFingerprint=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,16);
const sha=value=>createHash("sha256").update(value).digest("hex");

function verifiedExport({provider="zhenghe",sourceFiles=["/tmp/official-product-export.xlsx"],rowCounts=[6],productCounts=rowCounts,candidateExpected=6,candidateMatched=candidateExpected,selectedExpected=0,selectedMatched=selectedExpected,collectedAt="2026-08-20T00:00:00.000Z",provenance="current_bound_export"}={}) {
  const packageMode=sourceFiles.length>1,files=sourceFiles.map((sourceFile,index)=>({sourceFile,fileName:sourceFile.split(/[\\/]/).at(-1),fileHash:sha(`${sourceFile}:${index}`),rowCount:rowCounts[index],productCount:productCounts[index]}));
  return {
    schemaVersion:"verified-official-product-export.v1",status:"verified",provider,
    sourceType:packageMode?`${provider}_official_export_package`:`${provider}_product_search_workbook`,
    collectionMode:packageMode?`${provider}_workbook_export_package`:`${provider}_workbook_export`,
    sourceFile:sourceFiles[0],sourceFiles,fileHash:packageMode?sha(JSON.stringify(files.map(file=>[file.fileName,file.fileHash]).sort())):files[0].fileHash,
    rowCount:rowCounts.reduce((sum,value)=>sum+value,0),productCount:productCounts.reduce((sum,value)=>sum+value,0),files,
    candidateCoverage:{expected:candidateExpected,matched:candidateMatched,rate:candidateExpected?candidateMatched/candidateExpected:1},
    selectedCoverage:{expected:selectedExpected,matched:selectedMatched,rate:selectedExpected?selectedMatched/selectedExpected:1},
    collectedAt,verifiedAt:"2026-09-01T12:00:00.000Z",provenance,
  };
}

function baseMonitor() {
  return {
    id:"pm-bath-brush",
    market:"GLOBAL",
    scanPeriod:"recent7",
    productStatus:"pending_evaluation",
    discoveryProvider:"zhenghe",
    imageSearch:{provider:"zhenghe",exportFile:"/tmp/official-product-export.xlsx",exportFileName:"official-product-export.xlsx",exportedCount:6,generatedAt:"2026-08-20T00:00:00.000Z",sourceType:"zhenghe_product_search_workbook"},
    sourceMeta:{source:"郑和官方导出",sourceType:"zhenghe_product_search_workbook",verifiedOfficialProductExport:verifiedExport()},
    product:{name:"硅胶洗澡刷 身体清洁刷",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",keywords:"硅胶,洗澡刷,去角质",description:"用于身体清洁和去角质",currency:"USD"},
    candidateProducts:[
      {id:"a",title:"硅胶洗澡刷 去角质身体清洁刷",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",market:"美国",shop:"Bath A",matchTier:"strong",priceUsd:12,sales7d:100,relatedVideos:10,relatedCreators:4},
      {id:"b",title:"长柄沐浴身体刷",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",market:"美国",shop:"Bath B",priceUsd:18,sales7d:80,relatedVideos:4,relatedCreators:2},
      {id:"c",title:"硅胶面部清洁刷",category:"美妆个护 > 美容护肤 > 面部护理工具",market:"美国",shop:"Face C",matchTier:"strong",priceUsd:8,sales7d:60},
      {id:"d",title:"香水喷雾瓶",category:"美妆个护 > 香水",market:"美国",shop:"Beauty D",priceUsd:20,sales7d:50},
      {id:"e",title:"手机充电移动电源",category:"手机数码 > 充电设备",market:"美国",shop:"Tech E",priceUsd:25,sales7d:40},
      {id:"my",title:"硅胶洗澡刷",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",market:"马来西亚",shop:"Bath MY",matchTier:"strong",priceUsd:30,priceRaw:"RM30",sales7d:70},
    ],
    productSnapshots:{},
  };
}

function imageConflictMonitor({reviewed=false,confidence="high",withLegacyExport=true,verifiedOfficialProductExport=null}={}) {
  const imageUrl="data:image/png;base64,current-image";
  return {
    id:"pm-image-conflict",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",
    product:{name:"SALE COMBO 10 KẸP MỎ VỊT 5CM",category:"美发用品 > 发夹",imageUrl,keywords:"duck bill clip,hair clip",description:"Metal duck bill hair clip",brand:"OLD CLIP BRAND",currency:"USD"},
    imageRecognition:{status:"completed",imageFingerprint:imageFingerprint(imageUrl),sourceType:"codex_image_review",description:"transparent disposable long ice pop bags for frozen juice treats",productType:"一次性长条冰棒袋",productForm:["长条透明食品袋"],coreFunction:"盛装饮料后冷冻制作冰棒",usageScenarios:["家庭自制冰棒"],archiveAlignmentReviewed:reviewed,archiveConflict:true,archiveConflictReason:"当前原图是一次性长条冰棒袋，与旧档案鸭嘴夹名称冲突",confidence},
    discoveryProvider:"zhenghe",
    ...(withLegacyExport?{imageSearch:{status:"success",provider:"zhenghe",mode:"direct-image-search",exportFile:"/tmp/ice-pop-products.xlsx",exportFileName:"ice-pop-products.xlsx",exportedCount:1,generatedAt:"2026-09-01T08:00:00.000Z",sourceType:"zhenghe_product_search_workbook"},sourceMeta:{source:"郑和官方导出",sourceType:"zhenghe_product_search_workbook",verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/ice-pop-products.xlsx"],rowCounts:[1],candidateExpected:1,selectedExpected:1})}}:{}),
    ...(verifiedOfficialProductExport?{sourceMeta:{source:"郑和官方导出",sourceType:verifiedOfficialProductExport.sourceType,verifiedOfficialProductExport}}:{}),
    monitoredProductIds:["ice"],
    candidateProducts:[{id:"ice",title:"100-Pack Transparent Disposable Long Ice Pop Bags for Frozen Juice Treats",category:"厨房用品 > 冰淇淋工具",market:"美国",shop:"Frozen Treat Shop",matchTier:"strong",autoSelectable:true,priceUsd:8,sales7d:20}],
    productSnapshots:{},
  };
}

test("每个商品生成独立定义版本，不沿用上一商品的当前定义",()=>{
  const first=baseMonitor(),firstProfile=createProductAnalysisProfile(first);
  const second={...first,id:"pm-powerbank",product:{name:"磁吸移动电源",category:"手机数码 > 充电设备",keywords:"磁吸,充电宝",description:"手机无线充电"}};
  const secondProfile=createProductAnalysisProfile(second,firstProfile);
  assert.equal(firstProfile.standardVersion,PRODUCT_ANALYSIS_STANDARD_VERSION);
  assert.notEqual(secondProfile.inputFingerprint,firstProfile.inputFingerprint);
  assert.equal(secondProfile.definitionVersion,2);
  assert.match(secondProfile.definition.productType,/移动电源/);
  assert.doesNotMatch(secondProfile.definition.essentialFeatures.join("、"),/洗澡刷|去角质/);
  assert.equal(secondProfile.definitionHistory.length,1);
});

test("A+B进入正式分析，C/D/E排除且动态价格带按市场与币种生成",()=>{
  const monitor=baseMonitor(),summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.classCounts.A,2);
  assert.equal(summary.classCounts.B,1);
  assert.equal(summary.classCounts.C,1);
  assert.equal(summary.classCounts.D,1);
  assert.equal(summary.classCounts.E,1);
  assert.deepEqual(new Set(summary.coreProductIds),new Set(["a","b","my"]));
  assert.equal(summary.metrics.coreProductCount,3);
  assert.equal(summary.metrics.currencyComparable,false);
  assert.match(summary.crossMarketPolicy.rule,/不汇总或直接比较GMV\/价格/);
  assert.deepEqual(new Set(summary.priceBands.map(group=>`${group.market}:${group.currency}`)),new Set(["美国:USD","马来西亚:MYR"]));
  assert.ok(summary.priceBands.every(group=>group.method.includes("分位数")));
  assert.ok(summary.priceBands.flatMap(group=>group.bands).every(band=>!/\$0[–-]5/.test(band.range)));
});

test("档案售价只与同币种市场价格带做数值对照",()=>{
  const monitor=baseMonitor();
  monitor.market="BR";
  monitor.product={...monitor.product,currentPrice:"50",currency:"USD"};
  monitor.candidateProducts.push({id:"br",title:"Escova de banho em silicone",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",market:"巴西",shop:"Bath BR",matchTier:"strong",priceRaw:"R$49.90",priceValue:49.9,sales7d:32});
  let summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  let comparison=summary.marketAnalysis.priceAnalysis.archivePriceComparison;
  assert.equal(comparison.status,"currency_mismatch");
  assert.equal(comparison.comparable,false);
  assert.equal(comparison.archiveCurrency,"USD");
  assert.equal(comparison.referenceCurrency,"BRL");
  assert.equal(comparison.exchangeRateEvidence,null);
  assert.match(comparison.reason,/当前无明确汇率证据，不能直接进行数值对照/);

  monitor.product.currency="BRL";
  summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  comparison=summary.marketAnalysis.priceAnalysis.archivePriceComparison;
  assert.equal(comparison.status,"same_currency");
  assert.equal(comparison.comparable,true);
  assert.match(comparison.reason,/币种均为 BRL/);
});

test("原币数值为空时回退到真实备用价格字段而不是写成0",()=>{
  const monitor=baseMonitor();
  monitor.candidateProducts[0]={...monitor.candidateProducts[0],priceValue:"",priceUsd:12,gmv7dValue:"",gmv7dUsd:1200};
  monitor.monitoredProductIds=["a"];
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  const usBand=summary.priceBands.find(group=>group.market==="美国");
  assert.equal(usBand.quartiles.q25,13.5);
  assert.equal(usBand.quartiles.median,15);
  assert.ok(usBand.bands.some(band=>band.productIds.includes("a")&&band.min===12));
  assert.equal(summary.dataGaps.some(item=>item.field==="真实售价"),false);
});

test("首份、重复相同和不同周期快照均不能伪造趋势",()=>{
  const monitor=baseMonitor(),first={capturedAt:"2026-08-26T00:00:00Z",snapshotPeriod:"近7天",priceRaw:"$12",sales7d:100,gmvRaw:"$1,200",rank:1,relatedVideos:10,relatedCreators:4};
  monitor.productSnapshots={a:[first]};
  let summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.snapshotQuality.canStateTrend,false);
  assert.match(summary.snapshotQuality.entities[0].issue,/首次基线/);
  monitor.productSnapshots.a.push({...first,capturedAt:"2026-08-27T00:00:00Z"});
  summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.snapshotQuality.canStateTrend,false);
  assert.equal(summary.snapshotQuality.identicalRepeatedEntityCount,1);
  monitor.productSnapshots.a.push({...first,capturedAt:"2026-08-28T00:00:00Z",sales7d:120});
  summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.snapshotQuality.canStateTrend,true);
  monitor.productSnapshots.a.push({...first,capturedAt:"2026-08-29T00:00:00Z",snapshotPeriod:"近30天",sales7d:130});
  summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.snapshotQuality.canStateTrend,false);
  assert.match(summary.snapshotQuality.entities[0].issue,/统计周期不一致/);
});

test("已有监控对象时完整官方XLSX仍是分析全集，监控选择保持独立",()=>{
  const monitor=baseMonitor();
  monitor.monitoredProductIds=["a","c"];
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.analysisPoolSource,"official_xlsx_candidates");
  assert.equal(summary.metrics.rawProductCount,6);
  assert.equal(summary.metrics.analysisPoolCount,6);
  assert.equal(summary.metrics.selectedProductCount,2);
  assert.equal(summary.metrics.returnedSelectedProductCount,2);
  assert.equal(summary.metrics.coreProductCount,3);
  assert.deepEqual(new Set(summary.coreProductIds),new Set(["a","b","my"]));
  assert.equal(summary.classifications.find(item=>item.productId==="a").reviewStatus,"operator_selected");
  assert.equal(summary.classifications.find(item=>item.productId==="c").classification,"C");
  assert.equal(summary.classifications.find(item=>item.productId==="c").includedInCore,false);
  assert.equal(summary.classifications.find(item=>item.productId==="b").includedInCore,true);
  assert.equal(summary.marketAnalysis.sample.coreCount,3);
  assert.equal(summary.templateAnalysis.schemaVersion,"product-analysis-template.v1");
});

test("同一官方候选在选择监控前后A–E分类不变",()=>{
  const candidate={id:"selection-sensitive",title:"Body Exfoliation Sponge",category:"美妆个护 > 洗浴与身体护理 > 身体护理工具",market:"马来西亚",matchTier:"related"};
  const monitor={id:"pm-selection-neutral",product:{name:"Soap Dispenser Shower Brush",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具"},candidateProducts:[candidate],monitoredProductIds:[]};
  const profile={definitionId:"selection-neutral",definition:{productType:"Soap Dispenser Shower Brush",essentialFeatures:["dispenser","shower brush","soap reservoir","body exfoliation"],excludedProducts:[]}};
  const unselected=classifyProductForAnalysis(candidate,monitor,profile),selected=classifyProductForAnalysis(candidate,{...monitor,monitoredProductIds:[candidate.id]},profile);
  const classificationEvidence=entry=>({classification:entry.classification,reason:entry.reason,confidence:entry.confidence,matchedFeatures:entry.matchedFeatures,matchedDiscriminatingFeatures:entry.matchedDiscriminatingFeatures,semanticConcepts:entry.semanticConcepts,featureOverlap:entry.featureOverlap,discriminatingOverlap:entry.discriminatingOverlap,includedInCore:entry.includedInCore});
  assert.deepEqual(classificationEvidence(selected),classificationEvidence(unselected));
  assert.equal(unselected.classification,"C");
  assert.equal(unselected.operatorSelected,false);
  assert.equal(unselected.reviewStatus,"rule_generated");
  assert.equal(selected.operatorSelected,true);
  assert.equal(selected.reviewStatus,"operator_selected");

  const imageBound=baseMonitor();
  imageBound.product={...imageBound.product,imageUrl:"data:image/png;base64,selection-neutral"};
  imageBound.imageSearch={...imageBound.imageSearch,status:"success",mode:"direct-image-search"};
  imageBound.candidateProducts=imageBound.candidateProducts.map((item,index)=>({...item,directImageMatch:true,autoSelectable:index<2}));
  imageBound.monitoredProductIds=[];
  const profileBefore=createProductAnalysisProfile(imageBound);
  imageBound.monitoredProductIds=["c"];
  const profileAfter=createProductAnalysisProfile(imageBound);
  assert.equal(profileAfter.inputFingerprint,profileBefore.inputFingerprint);
  assert.deepEqual(profileAfter.definition,profileBefore.definition);
});

test("目标市场相关官方候选即使未被监控也进入市场分析，监控统计仍为5",()=>{
  const monitor=baseMonitor();
  monitor.market="MY";
  monitor.monitoredProductIds=["a","b","c","d","e"];
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.metrics.rawProductCount,6);
  assert.equal(summary.metrics.deduplicatedProductCount,6);
  assert.equal(summary.metrics.analysisPoolCount,6);
  assert.equal(summary.metrics.selectedProductCount,5);
  assert.equal(summary.metrics.returnedSelectedProductCount,5);
  assert.equal(summary.marketAnalysis.targetMarket,"马来西亚");
  assert.equal(summary.marketAnalysis.targetCore.productCount,1);
  assert.deepEqual(summary.marketAnalysis.targetCore.productIds,["my"]);
  assert.equal(summary.classifications.find(item=>item.productId==="my").operatorSelected,false);
  assert.equal(summary.classifications.find(item=>item.productId==="my").includedInCore,true);
});

test("已选竞品本批未返回时保留真实选择数并声明数据缺口",()=>{
  const monitor=baseMonitor();
  monitor.monitoredProductIds=["a","c","missing-product"];
  monitor.research={
    status:"partial",
    counts:{detailsCompleted:2,shops:2,shopsCompleted:1},
    retryPlan:{productIds:[],shopIds:[],cappedProductIds:[],cappedShopIds:["shop-capped"]},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.metrics.selectedProductCount,3);
  assert.equal(summary.metrics.returnedSelectedProductCount,2);
  assert.equal(summary.metrics.missingSelectedProductCount,1);
  assert.deepEqual(summary.missingSelectedProductIds,["missing-product"]);
  assert.match(summary.dataGaps.find(item=>item.field==="已选竞品本批返回完整性")?.impact||"",/已选 3 个竞品，本批仅返回 2 个/);
  assert.equal(summary.dataGaps.find(item=>item.field==="竞品商品\/店铺逐行详情"),undefined,"仅有历史 capped 元数据时不得再生成逐行详情缺口");
});

test("官方实际返回 2,000 行的 cap-only 历史元数据不产生详情 gap 或补导建议",()=>{
  const monitor=baseMonitor();
  monitor.monitoredProductIds=["a","b"];
  monitor.research={
    status:"completed",
    counts:{details:2,detailsCompleted:2,shops:2,shopsCompleted:2},
    retryPlan:{productIds:[],shopIds:[],cappedProductIds:["a"],cappedShopIds:["shop-a"]},
    details:[{productId:"a",status:"completed",moduleStatuses:{videos:{status:"completed",sourceType:"zhenghe_detail_xlsx_official_export",file:"/tmp/a-videos.xlsx",rowCount:2000,limitReached:true}},videos:[{productId:"a",videoId:"v1"}]}],
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  const detailGap=summary.dataGaps.find(item=>item.field==="竞品商品/店铺逐行详情");
  assert.equal(detailGap,undefined,"2,000 行仅保留来源事实，不得被分析层解释为缺口");
  assert.doesNotMatch(JSON.stringify(summary.dataGaps),/触及导出上限|额度恢复后分批导出|补导/);
});

test("只监控C类商品不会从完整官方分析中移除A/B",()=>{
  const monitor=baseMonitor();
  monitor.monitoredProductIds=["c"];
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.classCounts.A,2);
  assert.equal(summary.classCounts.B,1);
  assert.equal(summary.classCounts.C,1);
  assert.equal(summary.metrics.selectedProductCount,1);
  assert.equal(summary.metrics.coreProductCount,3);
  assert.equal(summary.dataGaps.some(item=>item.field==="A+B核心商品"),false);
});

test("运营已选且仅命中通用词时不能误判为A类直接同款",()=>{
  const monitor={
    id:"pm-dispenser-brush",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",
    product:{name:"Sikat Mandi Dispenser Silicon / Shower Brush Silicone",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",keywords:"dispenser,silicone,shower brush",description:"带皂液分配器的身体洗澡刷"},
    monitoredProductIds:["face-brush"],
    candidateProducts:[{id:"face-brush",title:"Soft Silicone Finger Face Cleansing Brush",category:"美妆个护 > 美容护肤 > 面部护理工具",matchTier:"strong",autoSelectable:true,directImageMatch:true,market:"菲律宾",sales7d:100}],
    productSnapshots:{},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.classCounts.A,0);
  assert.equal(summary.classCounts.B,0);
  assert.equal(summary.classCounts.C,1);
  assert.equal(summary.classifications[0].includedInCore,false);
});

test("马来语面部硅胶刷的通用词不能冒充沐浴分配刷核心结构",()=>{
  const monitor={
    id:"pm-malay-generic",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",
    product:{name:"Sikat Mandi Dispenser Silicon / Shower Brush",category:"美妆个护",description:""},
    monitoredProductIds:["face-brush"],
    candidateProducts:[{id:"face-brush",title:"Berus Basuh Silikon, Bentuk Selipar, Bersih Dalam, Urut Muka, Lembut dan Lembut, Alat Penjagaan Kulit Muka, Set 3 Keping",category:"美妆个护 - 美容护肤 - 面部护理工具",market:"马来西亚",matchTier:"strong",autoSelectable:true,sales7d:200}],
    productSnapshots:{},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.classCounts.B,0);
  assert.equal(summary.classCounts.C+summary.classCounts.D,1);
  assert.equal(summary.metrics.coreProductCount,0);
});

test("与当前商品无重合的残留关键词不会污染核心功能和关键特征",()=>{
  const monitor={
    id:"pm-stale-keyword",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",
    product:{name:"Sikat Mandi Dispenser Silicon / Shower Brush",category:"美妆个护",keywords:"洗脸刷",imageUrl:"data:image/png;base64,current-image"},
    candidateProducts:[],productSnapshots:{},
  };
  const profile=createProductAnalysisProfile(monitor);
  assert.equal(profile.definition.coreFunction,"未采集");
  assert.equal(profile.definition.identityConflict.keywordConflict,true);
  assert.doesNotMatch(profile.definition.essentialFeatures.join("、"),/洗脸刷/);
  assert.match(profile.definition.warnings.join("；"),/疑似残留关键词/);
});

test("建档未填写产品形态时用完整官方XLSX的A/B类目多数共识回退并保留AI推断来源",()=>{
  const monitor={
    id:"pm-bracelet-consensus",market:"FR",scanPeriod:"recent7",productStatus:"scaling",
    discoveryProvider:"zhenghe",
    product:{name:"Pulseira Feminina com Berloques Aço Inoxidável Pingentes Acessório de Moda Bracelete Feminino",category:"时尚配件 - 平价饰品 - 手环与手链",imageUrl:"data:image/jpeg;base64,bracelet",currency:"USD"},
    imageSearch:{status:"success",mode:"direct-image-search",provider:"zhenghe",exportFile:"/tmp/bracelet.xlsx",exportedCount:386},
    sourceMeta:{verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/bracelet.xlsx"],rowCounts:[386],productCounts:[386],candidateExpected:6,selectedExpected:0})},
    monitoredProductIds:[],
    candidateProducts:[
      {id:"a",title:"Pulseira Feminina com Berloques",category:"时尚配件 - 平价饰品 - 手环与手链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
      {id:"b",title:"Women's Charm Bracelet",category:"时尚配件 - 平价饰品 - 手环与手链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
      {id:"c",title:"KPOP Charm Bracelet",category:"时尚配件 - 平价饰品 - 手环与手链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
      {id:"d",title:"Charm Bracelet",category:"时尚配件 - 平价饰品 - 手环与手链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
      {id:"e",title:"Complete Charm Bracelet",category:"时尚配件 - 平价饰品 - 手环与手链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
      {id:"f",title:"Crystal Charm Bracelet and Anklet",category:"珠宝与衍生品 - 非天然水晶 - 非天然水晶手链&脚链",directImageMatch:true,autoSelectable:true,matchTier:"strong"},
    ],productSnapshots:{},
  };
  const profile=createProductAnalysisProfile(monitor),definition=profile.definition;
  assert.deepEqual(definition.productForm,["手环与手链"]);
  assert.equal(definition.coreFunction,"手腕佩戴与装饰");
  assert.notEqual(definition.coreFunction,monitor.product.name);
  assert.equal(definition.fieldEvidence.productForm.evidenceLabel,"AI推断");
  assert.equal(definition.fieldEvidence.productForm.sourceType,"official_ab_category_consensus");
  assert.equal(definition.fieldEvidence.productForm.supportCount,5);
  assert.equal(definition.fieldEvidence.productForm.eligibleCount,5);
  assert.equal(definition.fieldEvidence.coreFunction.sourceField,"candidateProducts.category");
  assert.match(definition.warnings.join("；"),/【AI推断】.*完整官方 XLSX.*5\/5.*candidateProducts\.category/);
  assert.equal(definition.missingDefinitionFields.includes("产品形态"),false);
});

test("建档明确形态和核心功能优先于完整官方候选类目共识",()=>{
  const monitor=baseMonitor();
  monitor.product.productForm="可拆卸双头硅胶刷";
  monitor.product.coreFunction="面膜涂抹与面部清洁";
  monitor.monitoredProductIds=["a","b"];
  const definition=createProductAnalysisProfile(monitor).definition;
  assert.deepEqual(definition.productForm,["可拆卸双头硅胶刷"]);
  assert.equal(definition.coreFunction,"面膜涂抹与面部清洁");
  assert.equal(definition.fieldEvidence.productForm.evidenceLabel,"数据事实");
  assert.equal(definition.fieldEvidence.coreFunction.sourceField,"product.coreFunction");
  assert.doesNotMatch(definition.warnings.join("；"),/完整官方 XLSX 的 A\/B/);
});

test("女式运动两件套只用当前建档语义补全定义并读取已挂载视频明细",()=>{
  const imageUrl="data:image/jpeg;base64,women-sports-set";
  const candidates=[
    ["a","Women's 2 Piece Workout Set Short Sleeve Top High Waist Leggings","美国","Fit A",120],
    ["b","Women Yoga Set Gym Crop Top and High Waist Leggings","菲律宾","Fit B",98],
    ["c","Women's Fitness Two Piece Athletic Set","英国","Fit C",76],
    ["d","Women Sports Set Short Sleeve Shirt and Tights","美国","Fit D",55],
    ["e","Women's Activewear Set","菲律宾","Fit E",33],
  ].map(([id,title,market,shop,sales7d])=>({id,title,market,shop,sales7d,directImageMatch:true,autoSelectable:true,matchTier:"strong",category:"运动与户外 > 运动服饰 > 运动套装"}));
  candidates.push({id:"my-unmonitored",title:"Women Summer Outdoor Sports 2Pcs Set, Slim Fit Stretch Quick Dry Short Sleeve Top Shorts Yoga Gym Running Workout Outfit",market:"MY",shop:"Fit MY",sales7d:64,directImageMatch:true,autoSelectable:false,matchTier:"related",category:"运动与户外 > 运动服饰 > 运动套装"});
  const monitor={
    id:"pm-women-sports-set",market:"MY",scanPeriod:"recent7",productStatus:"pending_evaluation",discoveryProvider:"zhenghe",
    product:{name:"女式运动套装 短袖上衣＋高腰紧身裤 2件套",category:"运动与户外",keywords:"女式运动套装,短袖运动上衣,高腰紧身裤,两件套,瑜伽,健身,弹力面料,修身",imageUrl,currency:"MYR"},
    imageSearch:{status:"success",mode:"direct-image-search",provider:"zhenghe",exportFile:"/tmp/women-sports-set.xlsx"},
    sourceMeta:{verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/women-sports-set.xlsx"],rowCounts:[451],productCounts:[451],candidateExpected:451,selectedExpected:5,selectedMatched:5})},
    monitoredProductIds:candidates.slice(0,5).map(item=>item.id),candidateProducts:candidates,productSnapshots:{},
    research:{status:"partial",details:[{productId:"a",videos:[{videoId:"v1",productId:"a",videoUrl:"https://example.test/v1"}]}],counts:{detailsCompleted:5,shops:5,shopsCompleted:1},retryPlan:{productIds:[],shopIds:[],cappedProductIds:[],cappedShopIds:["shop-b","shop-c","shop-d","shop-e"]}},
  };
  const profile=createProductAnalysisProfile(monitor),summary=buildProductAnalysisSummary(monitor,profile),definition=profile.definition;
  assert.equal(profile.standardVersion,"tiktok-shop-global-product-analysis.v1.8");
  assert.equal(definition.productType,"女式运动两件套");
  assert.deepEqual(definition.productForm,["短袖运动上衣＋高腰紧身裤两件套"]);
  assert.equal(definition.coreFunction,"运动与健身训练穿着");
  assert.deepEqual(definition.usageScenarios,["瑜伽","健身训练"]);
  assert.deepEqual(definition.specifications,["2件套"]);
  assert.deepEqual(definition.targetUsers,["女性"]);
  assert.deepEqual(definition.materials,[]);
  assert.equal(definition.fieldEvidence.productForm.evidenceLabel,"高相关");
  assert.equal(definition.fieldEvidence.coreFunction.sourceType,"archive_semantic_rule");
  assert.match(definition.warnings.join("；"),/不是像素识别或商品功效证明/);
  assert.equal(summary.marketAnalysis.contentDirections.hasVideoDetail,true);
  assert.equal(summary.marketAnalysis.contentDirections.videoDetailCount,1);
  assert.equal(summary.dataGaps.some(item=>item.field==="视频与商品关联键"),false);
  assert.equal(summary.metrics.analysisPoolCount,6);
  assert.equal(summary.metrics.selectedProductCount,5);
  assert.equal(summary.marketAnalysis.targetMarket,"马来西亚");
  assert.deepEqual(summary.marketAnalysis.targetCore.productIds,["my-unmonitored"]);
  const malaysiaClassification=summary.classifications.find(item=>item.productId==="my-unmonitored");
  assert.equal(malaysiaClassification.classification,"B");
  assert.equal(malaysiaClassification.operatorSelected,false);
  assert.deepEqual(malaysiaClassification.semanticConcepts,["women_sports_apparel_set"]);
});

test("没有至少两个官方A/B类目证据时不从长标题臆造产品形态或核心功能",()=>{
  const monitor=baseMonitor();
  monitor.product={name:"Very Long Product Marketing Title With Many Unverified Claims And Features",imageUrl:"",currency:"USD"};
  monitor.monitoredProductIds=["a"];
  const definition=createProductAnalysisProfile(monitor).definition;
  assert.deepEqual(definition.productForm,[]);
  assert.equal(definition.coreFunction,"未采集");
  assert.equal(definition.fieldEvidence.productForm,undefined);
});

test("分析前按商品ID去重并生成国家结构、价格结构与跨市场验证",()=>{
  const monitor=baseMonitor();
  monitor.candidateProducts.push({...monitor.candidateProducts[0],sales7d:120});
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.metrics.rawProductCount,7);
  assert.equal(summary.metrics.deduplicatedProductCount,6);
  assert.equal(summary.metrics.duplicateProductCount,1);
  assert.ok(summary.countryStructures.some(item=>item.market==="美国"&&item.productCount>=2));
  assert.ok(summary.countryPriceStructures.length>0);
  assert.equal(summary.globalSameCases.some(item=>item.marketCount>=2),true);
  assert.ok(["跨市场重复验证","单点强案例","证据不足"].includes(summary.validationSummary.label));
  assert.match(summary.priceBands[0].method,/显著价格断层/);
});

test("图片描述与残留名称冲突时暂停市场结论",()=>{
  const monitor=imageConflictMonitor({reviewed:false,withLegacyExport:true});
  const profile=createProductAnalysisProfile(monitor),summary=buildProductAnalysisSummary(monitor,profile);
  assert.equal(profile.definition.identityConflict.detected,true);
  assert.equal(profile.definition.identityConflict.blocking,true);
  assert.equal(profile.definition.imageDefinitionOverride.applied,false);
  assert.equal(profile.definition.definitionBasis,"current_image_description_and_keywords");
  assert.match(profile.definition.productType,/冰棒袋/);
  assert.doesNotMatch(profile.definition.essentialFeatures.join("、"),/kẹp|mỏ|vịt|duck|hair|clip/i);
  assert.equal(profile.definition.analysisBlocked,true);
  assert.equal(summary.analysisGate.blocked,true);
  assert.equal(summary.analysisGate.evidenceStatus.officialExport,true);
  assert.match(summary.analysisGate.reasons.join("；"),/图片语义与建档名称冲突/);
  assert.equal(summary.marketAnalysis,null);
  assert.equal(summary.metrics.coreProductCount,0);
  assert.equal(summary.classifications[0].reviewStatus,"operator_selected");
  assert.ok(summary.definitionWarnings.length>=1);
});

test("人工复核的中高置信度图片定义冲突在官方表已归档时解锁且不受旧档案污染",()=>{
  const monitor=imageConflictMonitor({reviewed:true,confidence:"medium",withLegacyExport:true});
  const profile=createProductAnalysisProfile(monitor),summary=buildProductAnalysisSummary(monitor,profile),definition=profile.definition;
  assert.equal(definition.identityConflict.detected,true);
  assert.equal(definition.identityConflict.blocking,false);
  assert.equal(definition.identityConflict.resolution,"reviewed_current_image_definition_override");
  assert.equal(definition.imageDefinitionOverride.applied,true);
  assert.equal(definition.imageDefinitionOverride.evidenceSource,"codex_image_review");
  assert.equal(definition.imageDefinitionOverride.recognitionConfidence,"medium");
  assert.equal(definition.definitionBasis,"reviewed_current_image_definition_override");
  assert.equal(definition.analysisBlocked,false);
  assert.equal(definition.productType,"一次性长条冰棒袋");
  assert.equal(definition.coreFunction,"盛装饮料后冷冻制作冰棒");
  assert.deepEqual(definition.productForm,["长条透明食品袋"]);
  assert.deepEqual(definition.usageScenarios,["家庭自制冰棒"]);
  assert.deepEqual(definition.optionalFeatures,[]);
  assert.doesNotMatch(definition.essentialFeatures.join("、"),/sale|combo|kẹp|mỏ|vịt|duck|hair|clip|metal|old/i);
  assert.match(definition.warnings.join("；"),/【已人工复核的图片定义覆盖】/);
  assert.equal(summary.analysisGate.blocked,false);
  assert.ok(summary.marketAnalysis);
  assert.equal(summary.metrics.coreProductCount,1);
  assert.equal(summary.classifications[0].classification,"A");
});

test("图片定义覆盖后的面部清洁刷不会因清洁二字误判为家居类",()=>{
  const imageUrl="data:image/png;base64,face-brush-image";
  const monitor={
    id:"pm-reviewed-face-brush",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",discoveryProvider:"zhenghe",
    product:{name:"旧档案沐浴分配刷",category:"家居用品 > 浴室用品",imageUrl,keywords:"shower dispenser",currency:"USD"},
    imageRecognition:{status:"completed",imageFingerprint:imageFingerprint(imageUrl),sourceType:"codex_image_review",description:"原图为指套式硅胶面部清洁刷，带细密硅胶刷毛",productType:"指套式硅胶面部清洁刷",productForm:["手指穿戴式硅胶刷"],coreFunction:"辅助面部清洁与轻柔按摩",usageScenarios:["洁面按摩"],archiveAlignmentReviewed:true,archiveConflict:true,confidence:"high"},
    imageSearch:{status:"success",mode:"direct-image-search",provider:"zhenghe",exportFile:"/tmp/face-brush.xlsx"},
    sourceMeta:{verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/face-brush.xlsx"],rowCounts:[1],productCounts:[1],candidateExpected:1,selectedExpected:1})},
    monitoredProductIds:["face"],candidateProducts:[{id:"face",title:"Mini Finger Facial Cleansing Brush Soft Silicone Massage",category:"美妆个护 > 美容护肤 > 面部护理工具",market:"菲律宾",directImageMatch:true,autoSelectable:true,matchTier:"strong",sales7d:100}],productSnapshots:{},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.analysisGate.blocked,false);
  assert.equal(summary.classifications[0].classification,"A");
  assert.deepEqual(summary.classifications[0].semanticConcepts,["facial_cleaning_brush"]);
  assert.equal(summary.metrics.coreProductCount,1);
});

test("中文冰棒袋图片定义可以匹配官方表中的英文冰棒袋标题",()=>{
  const imageUrl="data:image/png;base64,ice-pop-zh-image";
  const monitor={
    id:"pm-reviewed-ice-pop",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",discoveryProvider:"zhenghe",
    product:{name:"旧档案鸭嘴夹",category:"美发用品 > 发夹",imageUrl,keywords:"hair clip",currency:"USD"},
    imageRecognition:{status:"completed",imageFingerprint:imageFingerprint(imageUrl),sourceType:"codex_image_review",description:"原图为多条透明细长冰棒袋，用于冷冻饮料",productType:"一次性长条冰棒袋",productForm:["细长透明塑料袋"],coreFunction:"盛装饮料后冷冻制作条状冰棒",usageScenarios:["家庭自制冰棒"],archiveAlignmentReviewed:true,archiveConflict:true,confidence:"high"},
    imageSearch:{status:"success",mode:"direct-image-search",provider:"zhenghe",exportFile:"/tmp/ice-pop-zh.xlsx"},
    sourceMeta:{verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/ice-pop-zh.xlsx"],rowCounts:[1],productCounts:[1],candidateExpected:1,selectedExpected:1})},
    monitoredProductIds:["ice"],candidateProducts:[{id:"ice",title:"100 Pack Disposable Ice Popsicle Bags with Zip Seals",category:"厨房用品 > 厨房器具 > 冰淇淋工具",market:"美国",directImageMatch:true,autoSelectable:true,matchTier:"strong",sales7d:30}],productSnapshots:{},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.classifications[0].classification,"A");
  assert.deepEqual(summary.classifications[0].semanticConcepts,["ice_pop_bag"]);
  assert.equal(summary.metrics.coreProductCount,1);
});

test("没有A/B时仍生成模板分析并把已选图搜替代品单独列为非核心参考",()=>{
  const monitor={
    id:"pm-perfume-reference",market:"GLOBAL",scanPeriod:"recent7",productStatus:"pending_evaluation",discoveryProvider:"zhenghe",
    product:{name:"Black Rose Leather Coffee 女士香水",category:"美妆个护 > 香水 > 女士香水",productForm:"圆形玻璃香水瓶",coreFunction:"个人香氛",currency:"USD"},
    sourceMeta:{verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/perfume.xlsx"],rowCounts:[1],productCounts:[1],candidateExpected:1,selectedExpected:1})},
    monitoredProductIds:["perfume"],candidateProducts:[{id:"perfume",title:"Black Ocean Eau de Parfum",category:"美妆个护 > 香水 > 无性别香水",market:"泰国",directImageMatch:true,matchTier:"related",sales7d:50,priceRaw:"฿199",priceValue:199}],productSnapshots:{},
  };
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.metrics.coreProductCount,0);
  assert.equal(summary.classifications[0].classification,"C");
  assert.equal(summary.marketAnalysis.nonCoreReference.productCount,1);
  assert.equal(summary.templateAnalysis.nonCoreReference.productCount,1);
  assert.match(summary.marketAnalysis.judgment.worthDoing,/低成本产品定义与素材验证/);
  assert.match(summary.dataGaps.find(item=>item.field==="A+B核心商品")?.impact||"",/仍可基于建档\/原图输出产品定义/);
});

test("人工复核图片冲突在缺少官方XLSX或置信度不足时仍阻断",()=>{
  const withoutExport=imageConflictMonitor({reviewed:true,confidence:"high",withLegacyExport:false});
  let profile=createProductAnalysisProfile(withoutExport),summary=buildProductAnalysisSummary(withoutExport,profile);
  assert.equal(profile.definition.imageDefinitionOverride.eligible,true);
  assert.equal(profile.definition.imageDefinitionOverride.applied,false);
  assert.equal(profile.definition.identityConflict.blocking,true);
  assert.equal(summary.analysisGate.blocked,true);
  assert.match(summary.analysisGate.reasons.join("；"),/尚无已归档的官方 XLSX/);

  const lowConfidence=imageConflictMonitor({reviewed:true,confidence:"low",withLegacyExport:true});
  profile=createProductAnalysisProfile(lowConfidence);summary=buildProductAnalysisSummary(lowConfidence,profile);
  assert.equal(profile.definition.imageDefinitionOverride.eligible,false);
  assert.equal(profile.definition.imageDefinitionOverride.applied,false);
  assert.equal(summary.analysisGate.blocked,true);
});

test("verified官方导出包可替代单文件门禁并完整暴露来源证据",()=>{
  const verifiedOfficialProductExport=verifiedExport({sourceFiles:["/tmp/export-part-1.xlsx","C:\\exports\\export-part-2.xlsx"],rowCounts:[2,3],productCounts:[2,3],candidateExpected:3,candidateMatched:2,selectedExpected:2,selectedMatched:1,collectedAt:"2026-09-01T09:30:00.000Z",provenance:"recovered_existing_export"});
  const monitor=imageConflictMonitor({reviewed:true,confidence:"high",withLegacyExport:false,verifiedOfficialProductExport});
  const profile=createProductAnalysisProfile(monitor),summary=buildProductAnalysisSummary(monitor,profile);
  assert.equal(profile.definition.imageDefinitionOverride.applied,true);
  assert.equal(profile.definition.analysisBlocked,false);
  assert.equal(summary.analysisGate.evidenceStatus.officialExport,true);
  assert.equal(summary.analysisGate.evidenceStatus.officialExportMode,"verified_official_export_package");
  assert.deepEqual(summary.analysisGate.evidenceStatus.sourceFiles,["/tmp/export-part-1.xlsx","C:\\exports\\export-part-2.xlsx"]);
  assert.equal(summary.dataValidity.sourceFile,"/tmp/export-part-1.xlsx");
  assert.deepEqual(summary.dataValidity.sourceFiles,["/tmp/export-part-1.xlsx","C:\\exports\\export-part-2.xlsx"]);
  assert.equal(summary.dataValidity.exportedCount,5);
  assert.equal(summary.dataValidity.collectedAt,"2026-09-01T09:30:00.000Z");
  assert.deepEqual(summary.marketAnalysis.sourceFiles,["/tmp/export-part-1.xlsx","C:\\exports\\export-part-2.xlsx"]);
  assert.equal(summary.marketAnalysis.exportedCount,5);
  assert.equal(summary.marketAnalysis.collectedAt,"2026-09-01T09:30:00.000Z");
  assert.deepEqual(summary.analysisGate.evidenceStatus.candidateCoverage,{expected:3,matched:2,rate:2/3,missing:1});
  assert.deepEqual(summary.analysisGate.evidenceStatus.selectedCoverage,{expected:2,matched:1,rate:.5,missing:1});
});

test("verified官方导出包允许已选覆盖期望为0并支持A/B类目共识",()=>{
  const monitor=baseMonitor();
  delete monitor.imageSearch;
  monitor.monitoredProductIds=[];
  monitor.sourceMeta={verifiedOfficialProductExport:verifiedExport({sourceFiles:["/tmp/all-products.xlsx"],candidateExpected:6,selectedExpected:0,collectedAt:"2026-09-01T10:00:00.000Z"})};
  const definition=createProductAnalysisProfile(monitor).definition;
  assert.equal(definition.analysisBlocked,false);
  assert.deepEqual(definition.productForm,["洗澡工具"]);
  assert.equal(definition.fieldEvidence.productForm.sourceType,"official_ab_category_consensus");

  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.analysisGate.evidenceStatus.officialExport,true);
  assert.equal(summary.analysisGate.blocked,false);
});

test("失败、空表、假路径旧元数据、跨provider及损坏成员不能解除缺表门禁",()=>{
  const valid=verifiedExport({sourceFiles:["/tmp/a.xlsx"],rowCounts:[1],candidateExpected:1,selectedExpected:1});
  const invalidMetadata=[
    {...valid,status:"failed",failureReason:"0 rows"},
    {...valid,rowCount:0,files:[{...valid.files[0],rowCount:0}]},
    {...valid,provider:"fastmoss"},
    {...valid,fileHash:"not-a-sha256"},
    {...valid,sourceFile:"relative/a.xlsx",sourceFiles:["relative/a.xlsx"],files:[{...valid.files[0],sourceFile:"relative/a.xlsx"}]},
    {...valid,files:[{...valid.files[0],fileHash:""}]},
  ];
  for(const verifiedOfficialProductExport of invalidMetadata){
    const monitor=imageConflictMonitor({reviewed:true,withLegacyExport:false,verifiedOfficialProductExport});
    const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
    assert.equal(summary.analysisGate.evidenceStatus.officialExport,false);
    assert.equal(summary.analysisGate.blocked,true);
    assert.match(summary.analysisGate.reasons.join("；"),/尚无已归档的官方 XLSX/);
  }
  const legacy=imageConflictMonitor({reviewed:true,withLegacyExport:false});
  legacy.imageSearch={exportFile:"/tmp/fake.xlsx",exportedCount:99,provider:"zhenghe",sourceType:"zhenghe_product_search_workbook"};
  const legacySummary=buildProductAnalysisSummary(legacy,createProductAnalysisProfile(legacy));
  assert.equal(legacySummary.analysisGate.evidenceStatus.officialExport,false);
  assert.equal(legacySummary.analysisGate.blocked,true);
});

test("只有图片但没有真实图片描述时不把人工关键词冒充图片定义",()=>{
  const monitor=baseMonitor();
  monitor.product.imageUrl="data:image/png;base64,current-image";
  monitor.product.keywords="洗脸刷";
  monitor.product.description="";
  const profile=createProductAnalysisProfile(monitor);
  assert.equal(profile.definition.definitionBasis,"archive_fields");
  assert.equal(profile.definition.analysisBlocked,true);
  assert.match(profile.definition.productType,/硅胶洗澡刷/);
  assert.match(profile.definition.warnings.join("；"),/图片语义描述/);
  assert.ok(!profile.definition.sourceFields.includes("product.imageUrl"));
});

test("当前原图绑定的官方识图导出可继续市场分析但不冒充像素语义",()=>{
  const monitor=baseMonitor();
  monitor.market="FR";
  monitor.product.imageUrl="data:image/png;base64,current-image";
  monitor.imageSearch={...monitor.imageSearch,status:"success",mode:"direct-image-search",provider:"zhenghe"};
  monitor.candidateProducts=monitor.candidateProducts.map((product,index)=>({...product,directImageMatch:true,autoSelectable:index<5}));
  monitor.candidateProducts.push({id:"fr",title:"Brosse de bain en silicone",category:"美妆个护 > 洗浴与身体护理 > 洗澡工具",market:"法国",shop:"Bath FR",priceRaw:"€9.90",priceValue:9.9,sales7d:32,directImageMatch:true,autoSelectable:true});
  const profile=createProductAnalysisProfile(monitor),summary=buildProductAnalysisSummary(monitor,profile);
  assert.equal(profile.definition.imageEvidence.verified,true);
  assert.equal(profile.definition.imageEvidence.semanticVerified,false);
  assert.equal(profile.definition.imageEvidence.searchBoundVerified,true);
  assert.equal(profile.definition.imageEvidence.status,"official_image_search_verified");
  assert.equal(profile.definition.analysisBlocked,false);
  assert.equal(summary.analysisGate.blocked,false);
  assert.ok(summary.marketAnalysis);
  assert.equal(summary.marketAnalysis.targetMarket,"法国");
  assert.equal(summary.marketAnalysis.targetCore.productCount,1);
  assert.match(profile.definition.warnings.join("；"),/不是直接像素语义识别/);
  assert.equal(profile.definition.missingDefinitionFields.includes("产品形态"),false);
  assert.equal(profile.definition.fieldEvidence.productForm.sourceType,"official_ab_category_consensus");
});

test("缺少稳定商品ID时不按同标题错误去重",()=>{
  const monitor=baseMonitor();
  monitor.monitoredProductIds=[];
  monitor.candidateProducts=[
    {title:"Same title",shop:"Shop A",market:"美国",category:"美妆个护",sales7d:10},
    {title:"Same title",shop:"Shop B",market:"英国",category:"美妆个护",sales7d:20},
  ];
  const summary=buildProductAnalysisSummary(monitor,createProductAnalysisProfile(monitor));
  assert.equal(summary.metrics.rawProductCount,2);
  assert.equal(summary.metrics.deduplicatedProductCount,2);
  assert.equal(summary.dataValidity.missingProductIdCount,2);
});
