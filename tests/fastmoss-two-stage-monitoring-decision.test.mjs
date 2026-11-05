import assert from "node:assert/strict";
import test from "node:test";
import {
  FASTMOSS_DETAIL_VERIFICATION_MANIFEST_SCHEMA,
  buildFastMossTwoStageMonitoringDecision,
  isFastMossOfficialProductXlsxRow,
  isFastMossOfficialShopXlsxRow,
} from "../automation/fastmoss-two-stage-monitoring-decision.mjs";

const HASH_A="a".repeat(64),HASH_B="b".repeat(64),HASH_C="c".repeat(64),HASH_D="d".repeat(64);
const productRow=({id="p1",shopId="s1",hash=HASH_A,at="2026-09-01T02:00:00.000Z",market="MY",currency="MYR",sales=100,gmv=500,price=5,videos=10,creators=4,...extra}={})=>({
  productId:id,title:`Product ${id}`,shopId,shop:`Shop ${shopId}`,market,currency,sales,gmvValue:gmv,priceValue:price,relatedVideos:videos,relatedCreators:creators,
  snapshotPeriod:"recent7",source:"FastMoss 官网官方导出",sourceType:"fastmoss_product_search_workbook",collectionMode:"fastmoss_workbook_export",
  sourceVersion:`${hash}|fastmoss-official-export-v1`,evidence:{fileHash:hash},batchId:`batch-${hash[0]}`,capturedAt:at,...extra,
});
const shopRow=({id="s1",hash=HASH_A,at="2026-09-01T02:05:00.000Z",market="MY",currency="MYR",sales=1000,gmv=5000,productCount=20,videos=30,creators=8,...extra}={})=>({
  shopId:id,name:`Shop ${id}`,market,gmvCurrency:currency,sales,gmvValue:gmv,productCount,relatedVideos:videos,relatedCreators:creators,snapshotPeriod:"recent7",
  source:"FastMoss 官网官方导出",sourceType:"fastmoss_shop_detail_workbook",collectionMode:"fastmoss_shop_workbook_export",
  sourceVersion:`${hash}|fastmoss-shop-official-export-v1`,evidence:{fileHash:hash},batchId:`shop-batch-${hash[0]}`,capturedAt:at,...extra,
});
const monitor=overrides=>({
  id:"pm_fastmoss_two_stage",discoveryProvider:"fastmoss",market:"MY",markets:["MY"],scanPeriod:"recent7",scheduleMode:"daily",
  product:{name:"Silicone mask brush",category:"Beauty",imageUrl:"data:image/png;base64,AA==",currency:"MYR"},
  monitoredProductIds:["p1","p2"],monitoredShopIds:["s1","s2"],productSnapshots:{p1:[productRow()],p2:[productRow({id:"p2",shopId:"s2",sales:80,gmv:480})]},shopSnapshots:{},...overrides,
});
const withAiSelection=(input,{productIds=[],shopIds=[]}={})=>({
  ...input,
  codexModuleAnalysisStates:{...(input.codexModuleAnalysisStates||{}),snapshot_screening:{status:"completed"}},
  codexModuleAnalyses:{...(input.codexModuleAnalyses||{}),snapshot_screening:{status:"completed",author:"chatgpt-web",priority_products:productIds.map(product_id=>({product_id})),priority_shops:shopIds.map(shop_id=>({shop_id}))}},
});
test('shop page GMV does not inherit stale USD aliases',()=>{
 const row=(hash,gmv,at)=>shopRow({hash,gmv,at,currency:'USD',gmvRaw:`USD ${gmv}`,gmvUsd:3376.33,sourceType:'fastmoss_selected_object_snapshot',collectionMode:'fastmoss_lightweight_snapshot',sourceVersion:`${hash}|fastmoss-selected-object-snapshot-v1`,snapshotPeriod:'current_total',evidence:{snapshotHash:hash}});
 const result=buildFastMossTwoStageMonitoringDecision(monitor({shopSnapshots:{s1:[row(HASH_A,5576100,'2026-09-07T00:00:00Z'),row(HASH_B,5580500,'2026-09-08T00:00:00Z')]}}));
 const shop=result.stageOne.shops.find(s=>s.shopId==='s1'),change=shop.comparison.changes.find(c=>c.field==='gmv');
 assert.ok(change,JSON.stringify(shop.comparison));assert.equal(change.before,5576100);assert.equal(change.after,5580500);assert.equal(change.delta,4400);
 assert.equal(shop.fieldReliability.productCount.value,20);
});
const withVerifiedManifest=(detail,qualification,overrides={})=>({
  ...detail,
  verificationManifest:{
    schemaVersion:FASTMOSS_DETAIL_VERIFICATION_MANIFEST_SCHEMA,verified:true,verificationMethod:"file_sha256_and_xlsx_schema",
    sourceFile:`/verified/${detail.objectType}-${detail.objectId}.xlsx`,verifiedAt:"2026-09-02T03:00:00.000Z",fileHash:detail.evidence.fileHash,
    sourceVersion:detail.sourceVersion,sourceType:detail.sourceType,collectionMode:detail.collectionMode,objectType:detail.objectType,objectId:detail.objectId,
    idempotencyKey:detail.idempotencyKey,verifiedModules:[...qualification.requiredModules],...overrides,
  },
});

test("官方 FastMoss XLSX 契约严格排除 DOM、API、郑和及伪造文件哈希",()=>{
  assert.equal(isFastMossOfficialProductXlsxRow(productRow()),true);
  assert.equal(isFastMossOfficialProductXlsxRow({...productRow(),collectionMode:"fastmoss_dom_snapshot"}),false);
  assert.equal(isFastMossOfficialProductXlsxRow({...productRow(),sourceType:"zhenghe_product_search_workbook"}),false);
  assert.equal(isFastMossOfficialProductXlsxRow({...productRow(),evidence:{fileHash:HASH_B}}),false);
  assert.equal(isFastMossOfficialProductXlsxRow({...productRow(),evidence:{}}),false);
  assert.equal(isFastMossOfficialShopXlsxRow(shopRow()),true);
  assert.equal(isFastMossOfficialShopXlsxRow({...shopRow(),collectionMode:"fastmoss_api"}),false);
  assert.equal(isFastMossOfficialShopXlsxRow({...shopRow(),evidence:{}}),false);
});

test("首次 FastMoss 官方批次只建立基线，未采集字段不伪装成 0",()=>{
  const row=productRow();delete row.relatedVideos;delete row.relatedCreators;
  const input=monitor({productSnapshots:{p1:[row]},monitoredProductIds:["p1"],monitoredShopIds:["s1"]});
  const before=structuredClone(input),result=buildFastMossTwoStageMonitoringDecision(input);
  assert.deepEqual(input,before,"决策核心不得修改档案或历史");
  assert.equal(result.stageOne.products[0].isBaseline,true);
  assert.equal(result.stageOne.status,"baseline_only");
  assert.deepEqual(result.stageOne.priorityStores,[]);
  assert.equal(result.stageOne.detailQualifications.every(item=>item.eligible===true),true,"程序只校验快照和身份，不用变化规则预筛 AI 候选");
  assert.equal(result.stageTwo.status,"not_required");
  assert.equal(result.stageOne.products[0].comparison.state,"baseline");
  assert.deepEqual(result.stageOne.products[0].comparison.changes,[]);
  assert.equal(result.stageOne.products[0].current.relatedVideos,"未采集");
  assert.equal(result.stageOne.products[0].current.relatedCreators,"未采集");
  assert.equal(result.stageOne.shops[0].sourceScope,"selected_product_proxy");
  assert.equal(result.stageOne.shops[0].fieldReliability.productCount.value,"未采集");
  assert.deepEqual(result.sideEffects,{browser:false,export:false,fileWrite:false,monitorMutation:false});
});

test("没有官方批次的对象不是基线；多批次口径不可比时明确阻断并给出原因",()=>{
  const noBatch=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[]},shopSnapshots:{}}));
  assert.equal(noBatch.stageOne.products[0].isBaseline,false);
  assert.equal(noBatch.stageOne.products[0].comparison.state,"missing");
  assert.equal(noBatch.stageOne.status,"insufficient_data");

  const blocked=buildFastMossTwoStageMonitoringDecision(monitor({
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],shopSnapshots:{},
    productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",snapshotPeriod:"recent30",sales:140})]},
  }));
  assert.equal(blocked.stageOne.status,"blocked_not_comparable");
  assert.ok(blocked.stageOne.blockingReasons.length>=1);
  assert.ok(blocked.stageOne.blockingReasons.every(item=>item.officialBatchCount===2));
  assert.ok(blocked.stageOne.blockingReasons.some(item=>item.objectType==="product"&&item.objectId==="p1"&&item.blockedComparisons.some(reason=>reason.reason==="period_mismatch")));
});

test("只读已选对象官方历史；同市场同币种计算变化，跨币种金额不混比",()=>{
  const p1=[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:140,gmv:700,price:4.5,videos:15,creators:6})];
  const p2=[productRow({id:"p2",shopId:"s2",currency:"MYR",price:6}),productRow({id:"p2",shopId:"s2",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",currency:"USD",price:7,sales:120,gmv:900})];
  const ignored=productRow({id:"p3",shopId:"s3",hash:HASH_C,sales:999999});
  const nonOfficial={...productRow({hash:HASH_C,sales:888888}),sourceType:"fastmoss_dom_snapshot",collectionMode:"dom"};
  const result=buildFastMossTwoStageMonitoringDecision(monitor({productSnapshots:{p1:[...p1,nonOfficial],p2,p3:[ignored]},monitoredProductIds:["p1","p2"],monitoredShopIds:["s1","s2"],candidateProducts:[{id:"p3",sales:123456}]}));
  const first=result.stageOne.products.find(row=>row.productId==="p1"),second=result.stageOne.products.find(row=>row.productId==="p2");
  assert.equal(first.comparison.state,"comparable");
  assert.equal(first.comparison.changes.find(change=>change.field==="sales7d").rate,.4);
  assert.ok(first.signals.some(signal=>signal.field==="sales7d"));
  assert.ok(second.comparison.blockedComparisons.some(item=>item.field==="gmv7d"&&item.reason==="currency_mismatch_or_missing"));
  assert.ok(second.comparison.blockedComparisons.some(item=>item.field==="price"&&item.reason==="currency_mismatch_or_missing"));
  assert.equal(result.selected.productIds.includes("p3"),false);
  assert.equal(JSON.stringify(result).includes("999999"),false);
  assert.equal(JSON.stringify(result).includes("888888"),false);
  assert.equal(result.excludedSourceSummary.selectedProductRowsExcluded,1);
  assert.equal(result.excludedSourceSummary.unselectedProductRowsExcluded,1);
});

test("商品页面轻量快照用相邻累计总销量计算增量，不把总销量误标成缺失",()=>{
  const snapshot=(hashValue,at,totalSales)=>{
    const row={
    ...productRow({hash:hashValue,at,totalSales,snapshotPeriod:"current_total"}),
    source:"FastMoss 官网轻量快照",sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",
    sourceVersion:`${hashValue}|fastmoss-selected-object-snapshot-v1`,evidence:{snapshotHash:hashValue,observations:[{field:"totalSales",label:"总销量",value:String(totalSales),visibleText:`${totalSales} 总销量`}]},
    };delete row.sales;return row;
  };
  const result=buildFastMossTwoStageMonitoringDecision(monitor({
    monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[snapshot(HASH_A,"2026-09-01T02:00:00.000Z",100),snapshot(HASH_B,"2026-09-02T02:00:00.000Z",140)]},shopSnapshots:{},
  }));
  const product=result.stageOne.products[0];
  assert.equal(product.comparison.state,"comparable");
  assert.equal(product.comparison.changes.find(change=>change.field==="sales7d").rate,.4);
  assert.equal(product.current.sales7d,140);
  assert.equal(product.current.salesScope,"相邻快照累计销量");
});

test("店铺仅在同市场同口径队列内评分，输出全部合格候选、可靠性和商品到店铺证据联动",()=>{
  const input=monitor({
    monitoredProductIds:["p1","p2","p3"],monitoredShopIds:["s1","s2","s3"],
    productSnapshots:{
      p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:170,gmv:850,videos:18,creators:8})],
      p2:[productRow({id:"p2",shopId:"s2",sales:90,gmv:540}),productRow({id:"p2",shopId:"s2",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:120,gmv:720,videos:14,creators:7})],
      p3:[productRow({id:"p3",shopId:"s3",market:"PH",currency:"PHP",sales:900,gmv:45000}),productRow({id:"p3",shopId:"s3",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",market:"PH",currency:"PHP",sales:1200,gmv:60000})],
    },
    shopSnapshots:{
      s1:[shopRow(),shopRow({hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:1500,gmv:7800,productCount:24,videos:45,creators:12,newProducts:4,newVideos:15,newCreators:4,newLives:1})],
      s2:[shopRow({id:"s2",sales:600,gmv:3000,productCount:0,videos:0,creators:0}),shopRow({id:"s2",hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:620,gmv:3100,productCount:0,videos:0,creators:0})],
      s3:[shopRow({id:"s3",market:"PH",currency:"PHP",sales:10000,gmv:500000}),shopRow({id:"s3",hash:HASH_C,at:"2026-09-02T02:05:00.000Z",market:"PH",currency:"PHP",sales:15000,gmv:750000,newVideos:30})],
    },
  });
  const result=buildFastMossTwoStageMonitoringDecision(input),shops=Object.fromEntries(result.stageOne.shops.map(row=>[row.shopId,row]));
  assert.deepEqual(result.stageOne.priorityStores.map(row=>row.shopId),["s1","s2"],"目标市场内应输出实际存在的 Top2，不混入菲律宾店铺");
  assert.equal(result.stageOne.perMarketTopStores.PH[0].shopId,"s3");
  assert.notEqual(shops.s1.scaleScore,"未采集");
  assert.equal(shops.s1.sourceScope,"selected_product_proxy");
  assert.equal(shops.s2.fieldReliability.productCount.status,"not_collected");
  assert.equal(shops.s2.fieldReliability.productCount.value,"未采集");
  assert.ok(result.stageOne.productShopLinks.some(link=>link.productId==="p1"&&link.shopId==="s1"));
  assert.ok(result.stageOne.productShopLinks.find(link=>link.productId==="p1").evidenceRefs.length>=2);
  assert.equal(result.stageOne.crossMarketNormalization.every(row=>row.absoluteGmvComparisonAllowed===false),true);

  const globalResult=buildFastMossTwoStageMonitoringDecision({...input,market:"GLOBAL",markets:["MY","PH"]});
  assert.deepEqual(globalResult.stageOne.priorityStores.map(row=>row.shopId),["s1","s3","s2"],"全球档案保留全部合格候选，再由 Gemini 按运营价值筛选重点");
  assert.equal(globalResult.stageOne.priorityScope,"global_normalized_candidates_no_fixed_limit_no_cross_market_absolute_amount");
  assert.equal(globalResult.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.objectId==="s1").eligible,true);
  assert.equal(globalResult.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.objectId==="s3").eligible,true);
  assert.notEqual(globalResult.stageOne.shops.find(row=>row.shopId==="s1").comparisonCohort,globalResult.stageOne.shops.find(row=>row.shopId==="s3").comparisonCohort,"不同市场/币种不得进入同一绝对金额评分队列");
  assert.equal(globalResult.stageOne.crossMarketNormalization.every(row=>row.absoluteGmvComparisonAllowed===false),true);
});

test("GLOBAL 档案保留各市场全部合格候选，不做固定名额截断",()=>{
  const history=(id,shopId,market,currency,rate,index)=>[
    productRow({id,shopId,market,currency,sales:100,gmv:1000,hash:HASH_A,batchId:"period-1",taskId:"job-1",periodKey:"2026-09-01"}),
    productRow({id,shopId,market,currency,hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:100*(1+rate),gmv:1000*(1+rate),batchId:"period-2",taskId:"job-2",periodKey:"2026-09-02",videos:10+index}),
  ];
  const input=monitor({
    market:"GLOBAL",markets:["MY","PH"],monitoredProductIds:["p1","p2","p3","p4","p5","p6"],monitoredShopIds:["s1","s2","s3","s4","s5","s6"],
    productSnapshots:{
      p1:history("p1","s1","MY","MYR",.45,6),p2:history("p2","s2","MY","MYR",.4,5),p3:history("p3","s3","MY","MYR",.3,4),
      p4:history("p4","s4","PH","PHP",.42,3),p5:history("p5","s5","PH","PHP",.35,2),p6:history("p6","s6","PH","PHP",.25,1),
    },shopSnapshots:{},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input);
  assert.equal(result.stageOne.perMarketTopStores.MY.length,3);
  assert.equal(result.stageOne.perMarketTopStores.PH.length,3);
  assert.equal(result.stageOne.priorityStores.length,6);
  assert.deepEqual(result.stageOne.priorityStores.map(row=>row.shopId),["s1","s4","s2","s5","s3","s6"]);
  assert.equal(result.stageOne.detailQualifications.filter(item=>item.objectType==="shop"&&item.eligible).length,6);
});

test("详情阶段只等待网页 GPT 实际选中的重点对象，未选候选继续轻量监控",()=>{
  const input=monitor({
    monitoredProductIds:["p1","p2"],monitoredShopIds:["s1","s2"],
    productSnapshots:{
      p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:160,gmv:820})],
      p2:[productRow({id:"p2",shopId:"s2"}),productRow({id:"p2",shopId:"s2",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:760})],
    },
    shopSnapshots:{
      s1:[shopRow(),shopRow({hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:1400,gmv:7200})],
      s2:[shopRow({id:"s2"}),shopRow({id:"s2",hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:1350,gmv:6900})],
    },
    codexModuleAnalyses:{snapshot_screening:{status:"completed",author:"chatgpt-web",priority_products:[{product_id:"p1"}],priority_shops:[]}},
    codexModuleAnalysisStates:{snapshot_screening:{status:"completed"}},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input);
  assert.equal(result.stageOne.eligibleDetailTargets.length,4,"规则候选仍完整保留");
  assert.equal(result.stageTwo.expectedDetailCount,1,"详情门禁只等待 Gemini 选中的 p1");
  assert.deepEqual(result.stageTwo.pending.map(item=>`${item.objectType}:${item.objectId}`),["product:p1"]);
});

test("GLOBAL 档案从已选郑和候选及当前 FastMoss 官方行推导真实市场，不依赖档案 markets 列表",()=>{
  const input=monitor({
    discoveryProvider:"zhenghe",monitoringProvider:"fastmoss",detailProvider:"zhenghe",market:"GLOBAL",markets:["GLOBAL"],
    monitoredProductIds:["p1","p2","p3"],monitoredShopIds:["s1","s2","s3"],
    candidateProducts:[
      {id:"p1",market:"MY",shopId:"s1",zhengheProductId:"1737000000000000001",zhengheShopId:"7494000000000000001"},
      {id:"p2",market:"PH",shopId:"s2",zhengheProductId:"1737000000000000002",zhengheShopId:"7494000000000000002"},
    ],
    candidateShops:[
      {id:"s1",market:"MY",zhengheShopId:"7494000000000000001"},
      {id:"s2",market:"PH",zhengheShopId:"7494000000000000002"},
    ],
    productSnapshots:{
      p1:[
        productRow({id:"p1",shopId:"s1",market:"MY",currency:"MYR"}),
        productRow({id:"p1",shopId:"s1",market:"MY",currency:"MYR",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:750}),
        productRow({id:"p1",shopId:"s1",market:"PH",currency:"PHP",hash:HASH_D,at:"2026-09-03T02:00:00.000Z",sales:999999,gmv:999999}),
      ],
      p2:[
        productRow({id:"p2",shopId:"s2",market:"PH",currency:"PHP"}),
        productRow({id:"p2",shopId:"s2",market:"PH",currency:"PHP",hash:HASH_C,at:"2026-09-02T02:00:00.000Z",sales:140,gmv:700}),
      ],
      // p3 没有郑和候选市场时，使用它当前 FastMoss 官方行的真实市场回溯同市场历史。
      p3:[
        productRow({id:"p3",shopId:"s3",market:"ID",currency:"IDR"}),
        productRow({id:"p3",shopId:"s3",market:"ID",currency:"IDR",hash:HASH_C,at:"2026-09-02T02:00:00.000Z",sales:130,gmv:650}),
      ],
    },shopSnapshots:{},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input),products=Object.fromEntries(result.stageOne.products.map(row=>[row.productId,row]));
  assert.equal(products.p1.market,"MY");
  assert.equal(products.p1.officialBatchCount,2,"郑和候选的 MY 市场应排除同 ID 的冲突 PH 行");
  assert.equal(JSON.stringify(products.p1).includes("999999"),false);
  assert.equal(products.p2.market,"PH");
  assert.equal(products.p2.officialBatchCount,2);
  assert.equal(products.p3.market,"ID","缺少候选市场时应采用当前 FastMoss 官方行市场");
  assert.equal(products.p3.officialBatchCount,2);
  assert.deepEqual(Object.keys(result.stageOne.perMarketTopStores).sort(),["ID","MY","PH"]);
  assert.notEqual(result.stageOne.shops.find(row=>row.shopId==="s1").comparisonCohort,result.stageOne.shops.find(row=>row.shopId==="s2").comparisonCohort,"各真实市场仍须独立比较");
});

test("单一目标市场档案仍保留人工选择的跨市场竞品快照",()=>{
  const input=monitor({
    discoveryProvider:"zhenghe",monitoringProvider:"fastmoss",detailProvider:"zhenghe",market:"MY",markets:["MY"],
    monitoredProductIds:["p1"],monitoredShopIds:[],
    candidateProducts:[{id:"p1",market:"PH",shopId:"s1",zhengheProductId:"1737000000000000001"}],
    productSnapshots:{p1:[productRow({market:"PH",currency:"PHP"}),productRow({market:"PH",currency:"PHP",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:750})]},
    shopSnapshots:{},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input),product=result.stageOne.products[0];
  assert.equal(product.market,"PH");
  assert.equal(product.officialBatchCount,2);
  assert.equal(product.comparison.state,"comparable");
});

test("空 FastMoss 快照不计入有效相邻批次",()=>{
  const empty={...productRow(),sourceVersion:`${HASH_A}|fastmoss-selected-object-snapshot-v1`,sourceType:"fastmoss_selected_object_snapshot",collectionMode:"fastmoss_lightweight_snapshot",evidence:{snapshotHash:HASH_A},missingFields:["priceValue","totalSales","gmvValue","relatedVideos","relatedCreators","relatedLives","reviewCount"]};
  for(const field of ["priceValue","sales","gmvValue","relatedVideos","relatedCreators"])delete empty[field];
  const result=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[empty]},shopSnapshots:{}}));
  assert.equal(result.stageOne.products[0].officialBatchCount,0);
});

test("Stage 1 固定使用当前周期已选商品代理，旧店铺详情历史不得替代或抬高筛选信号",()=>{
  const result=buildFastMossTwoStageMonitoringDecision(monitor({
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],
    productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:750,videos:15,creators:6})]},
    shopSnapshots:{s1:[
      shopRow({sales:1000,gmv:5000}),
      shopRow({hash:HASH_D,at:"2026-09-03T02:05:00.000Z",sales:999999,gmv:99999999,videos:9999,creators:9999,newProducts:999}),
    ]},
  }));
  const shop=result.stageOne.shops[0];
  assert.equal(shop.sourceScope,"selected_product_proxy");
  assert.equal(shop.currentSales,150);
  assert.equal(shop.currentGmv,750);
  assert.equal(shop.officialBatchCount,2);
  assert.equal(shop.comparison.state,"comparable");
  assert.equal(JSON.stringify(result.stageOne).includes("99999999"),false);
  assert.equal(result.excludedSourceSummary.selectedShopDetailRowsExcludedFromStageOne,2);
});

test("店铺商品代理覆盖不完整时保留真实缺口，但不由程序替 AI 淘汰",()=>{
  const input=monitor({
    monitoredProductIds:["p1","p2"],monitoredShopIds:["s1"],
    productSnapshots:{
      p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:180,gmv:900,videos:25})],
      p2:[productRow({id:"p2",shopId:"s1",sales:70,gmv:350})],
    },shopSnapshots:{},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input),shop=result.stageOne.shops[0];
  assert.equal(shop.comparison.state,"not_comparable");
  assert.equal(shop.comparison.blockedComparisons[0].reason,"selected_product_coverage_mismatch");
  assert.deepEqual(shop.selectedProductCoverage.expectedProductIds,["p1","p2"]);
  assert.deepEqual(shop.selectedProductCoverage.currentReturnedProductIds,["p1"]);
  assert.deepEqual(shop.selectedProductCoverage.currentMissingProductIds,["p2"]);
  assert.equal(result.stageOne.priorityStores.length,0);
  assert.equal(result.stageOne.detailQualifications.every(item=>item.eligible===true),true);
});

test("详情资格幂等且仅接受带已验证 manifest、覆盖必需模块的 FastMoss 官方详情 XLSX 回传",()=>{
  const input=monitor({
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],
    productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:750,videos:20})]},
    shopSnapshots:{s1:[shopRow(),shopRow({hash:HASH_C,at:"2026-09-02T02:05:00.000Z",sales:1400,gmv:7200,videos:45,creators:12,newVideos:15})]},
  });
  const selectedInput=withAiSelection(input,{productIds:["p1"],shopIds:["s1"]});
  const first=buildFastMossTwoStageMonitoringDecision(selectedInput),second=buildFastMossTwoStageMonitoringDecision({...selectedInput,candidateProducts:[{id:"ignored",sales:999}],updatedAt:"2099-01-01"});
  assert.equal(first.stageOneFingerprint,second.stageOneFingerprint);
  const productQualification=first.stageOne.detailQualifications.find(item=>item.objectType==="product"&&item.eligible),shopQualification=first.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.eligible);
  assert.ok(productQualification.idempotencyKey.startsWith("fastmoss-detail:"));
  assert.ok(shopQualification.idempotencyKey.startsWith("fastmoss-detail:"));
  assert.equal(first.stageTwo.status,"blocked_unverified_official_detail_export");
  assert.equal(first.stageTwo.detailExportCapability.verified,false);
  const declaredHashOnly={objectType:"product",objectId:"p1",idempotencyKey:productQualification.idempotencyKey,sourceType:"fastmoss_product_detail_workbook",collectionMode:"fastmoss_workbook_export",sourceVersion:`${HASH_D}|fastmoss-product-detail-official-export-v1`,evidence:{fileHash:HASH_D},facts:{productId:"p1",sales7d:155,relatedVideos:22}};
  const rejectedDom={objectType:"shop",objectId:"s1",idempotencyKey:shopQualification.idempotencyKey,sourceType:"fastmoss_shop_detail_workbook",collectionMode:"fastmoss_dom",sourceVersion:`${HASH_D}|fastmoss-shop-official-export-v1`,evidence:{fileHash:HASH_D},facts:{sales:999999}};
  const rejectedDeclared=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResults:[declaredHashOnly]});
  assert.equal(rejectedDeclared.stageTwo.acceptedDetailCount,0,"仅声明正确哈希、没有 verified manifest 的对象不得被接受");
  assert.equal(rejectedDeclared.stageTwo.rejected[0].reason,"not_verified_fastmoss_official_xlsx");
  const productDetail=withVerifiedManifest(declaredHashOnly,productQualification),incompleteManifest=withVerifiedManifest(declaredHashOnly,productQualification,{verifiedModules:["overview"]});
  const rejectedIncomplete=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResults:[incompleteManifest]});
  assert.equal(rejectedIncomplete.stageTwo.acceptedDetailCount,0,"manifest 未覆盖资格要求模块时不得被接受");
  const partial=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResults:[productDetail,rejectedDom]});
  assert.equal(partial.stageTwo.status,"partially_ready");
  assert.equal(partial.stageTwo.acceptedDetailCount,1);
  assert.equal(partial.stageTwo.rejected[0].reason,"not_verified_fastmoss_official_xlsx");
  assert.equal(JSON.stringify(partial.stageTwo.analysisInput).includes("999999"),false);
  const shopDetail=withVerifiedManifest({objectType:"shop",objectId:"s1",idempotencyKey:shopQualification.idempotencyKey,sourceType:"fastmoss_shop_detail_workbook",collectionMode:"fastmoss_shop_workbook_export",sourceVersion:`${HASH_D}|fastmoss-shop-official-export-v1`,evidence:{fileHash:HASH_D},facts:{shopId:"s1",sales:1100,productCount:21}},shopQualification);
  const ready=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResults:[productDetail,shopDetail]});
  assert.equal(ready.stageTwo.status,"ready_for_secondary_analysis");
  assert.equal(ready.stageTwo.acceptedDetailCount,2);
});

test("同店异动与基线均作为事实交给 AI，程序不代替 AI 决定详情名单",()=>{
  const input=monitor({
    monitoredProductIds:["p1","p2","p3"],monitoredShopIds:["s1","s2"],
    productSnapshots:{
      p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:150,gmv:760,videos:18})],
      p2:[productRow({id:"p2",shopId:"s1",sales:50,gmv:250}),productRow({id:"p2",shopId:"s1",hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:80,gmv:420,videos:14})],
      p3:[productRow({id:"p3",shopId:"s2",sales:300,gmv:1500})],
    },shopSnapshots:{},
  });
  const result=buildFastMossTwoStageMonitoringDecision(input),s1=result.stageOne.shops.find(row=>row.shopId==="s1"),s2=result.stageOne.shops.find(row=>row.shopId==="s2");
  assert.equal(result.stageOne.status,"ready");
  assert.equal(s1.coMovementCount,2);
  assert.deepEqual(s1.changedProductIds,["p1","p2"]);
  assert.equal(result.stageOne.priorityStores.some(row=>row.shopId==="s1"),true);
  assert.equal(result.stageOne.priorityStores.some(row=>row.shopId==="s2"),false);
  assert.equal(result.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.objectId==="s1").eligible,true);
  assert.equal(result.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.objectId==="s2").eligible,true);
  assert.equal(result.stageTwo.status,"not_required","没有 AI 结果时任何对象都不得进入详情队列");
});

test("相邻批次市场不同不计算任何变化，重复文件哈希不重复计批次",()=>{
  const duplicate={...productRow(),capturedAt:"2026-09-01T03:00:00.000Z"};
  const crossMarket=productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",market:"PH",currency:"PHP",sales:500,gmv:10000});
  const result=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[productRow(),duplicate,crossMarket]},shopSnapshots:{}}));
  assert.equal(result.stageOne.products[0].officialBatchCount,2);
  assert.equal(result.stageOne.products[0].comparison.state,"not_comparable");
  assert.deepEqual(result.stageOne.products[0].comparison.changes,[]);
  assert.equal(result.stageOne.products[0].signals.length,0);
  assert.equal(result.stageOne.status,"blocked_not_comparable");
  assert.equal(result.stageOne.blockingReasons[0].reason,"相邻官方 XLSX 批次市场不同或市场未采集，禁止混比");
});

test("周期门禁只信官方行的实际 period/dateRange；缺失、冲突或周期不同均不可比较",()=>{
  const missingBefore=productRow(),missingAfter=productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:140});
  delete missingBefore.snapshotPeriod;delete missingAfter.snapshotPeriod;
  const missing=buildFastMossTwoStageMonitoringDecision(monitor({scanPeriod:"recent7",monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[missingBefore,missingAfter]},shopSnapshots:{}}));
  assert.equal(missing.stageOne.products[0].comparison.state,"not_comparable");
  assert.equal(missing.stageOne.status,"blocked_not_comparable");
  assert.equal(missing.stageOne.products[0].comparison.blockedComparisons[0].reason,"period_metadata_missing","不得使用档案 scanPeriod=recent7 补齐官方行缺失的周期");

  const mismatch=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",snapshotPeriod:"recent30",sales:140})]},shopSnapshots:{}}));
  assert.equal(mismatch.stageOne.products[0].comparison.state,"not_comparable");
  assert.equal(mismatch.stageOne.products[0].comparison.blockedComparisons[0].reason,"period_mismatch");

  const conflicting=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[productRow({snapshotDateRange:"2026-08-26 ~ 2026-09-01"}),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",snapshotDateRange:"2026-08-04 ~ 2026-09-02",sales:140})]},shopSnapshots:{}}));
  assert.equal(conflicting.stageOne.products[0].comparison.state,"not_comparable");
  assert.equal(conflicting.stageOne.products[0].comparison.blockedComparisons[0].reason,"period_date_range_inconsistent");

  const rollingRanges=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[productRow({snapshotPeriod:"",snapshotDateRange:"2026-08-26 ~ 2026-09-01"}),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",snapshotPeriod:"",snapshotDateRange:"2026-08-27 ~ 2026-09-02",sales:140})]},shopSnapshots:{}}));
  assert.equal(rollingRanges.stageOne.products[0].comparison.state,"comparable","相邻滚动日期可以不同，但实际窗口长度必须一致");
  assert.equal(rollingRanges.stageOne.products[0].comparison.periodMetadata.current.windowDays,7);
});

test("批次身份优先于文件哈希：同批重放去重，同内容跨周期保留为相邻历史",()=>{
  const first=productRow({hash:HASH_A,at:"2026-09-01T02:00:00.000Z",batchId:"period-1",taskId:"job-1",periodKey:"2026-09-01"});
  const sameBatchReplay={...first,capturedAt:"2026-09-01T03:00:00.000Z"};
  const nextPeriod=productRow({hash:HASH_A,at:"2026-09-02T02:00:00.000Z",batchId:"period-2",taskId:"job-2",periodKey:"2026-09-02"});
  const result=buildFastMossTwoStageMonitoringDecision(monitor({monitoredProductIds:["p1"],monitoredShopIds:[],productSnapshots:{p1:[first,sameBatchReplay,nextPeriod]},shopSnapshots:{}}));
  assert.equal(result.stageOne.products[0].officialBatchCount,2);
  assert.equal(result.stageOne.products[0].comparison.state,"comparable");
  assert.equal(result.stageOne.products[0].comparison.changes.every(change=>change.direction==="unchanged"),true);
});

test("混合流只读取 exact productId+market 的 FastMoss 周期批次，首批仍只建立基线",()=>{
  const wrongId=productRow({id:"other",hash:HASH_B,at:"2026-09-02T01:00:00.000Z",sales:999999});
  const wrongMarket=productRow({hash:HASH_C,at:"2026-09-02T01:30:00.000Z",market:"PH",currency:"PHP",sales:888888});
  const input=monitor({
    discoveryProvider:"zhenghe",monitoringProvider:"fastmoss",detailProvider:"zhenghe",
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],
    productSnapshots:{p1:[productRow(),wrongId,wrongMarket]},
    candidateProducts:[{id:"p1",market:"MY",shopId:"s1",zhengheProductId:"1737122834304304630",zhengheShopId:"7494626569732457974"}],
    candidateShops:[{id:"s1",shopId:"s1",market:"MY",zhengheShopId:"7494626569732457974"}],
  });
  const result=buildFastMossTwoStageMonitoringDecision(input);
  assert.equal(result.stageOne.monitoringProvider,"fastmoss");
  assert.equal(result.stageOne.detailProvider,"zhenghe");
  assert.equal(result.stageOne.products[0].officialBatchCount,1);
  assert.equal(result.stageOne.status,"baseline_only");
  assert.equal(JSON.stringify(result).includes("999999"),false);
  assert.equal(JSON.stringify(result).includes("888888"),false);
  assert.deepEqual(result.stageOne.eligibleDetailTargets.map(item=>item.objectId).sort(),["p1","s1"]);
  assert.equal(result.stageTwo.status,"not_required");
});

test("混合流重点对象只有 exact 郑和 source ID 映射才可进入详情队列，不按名称补位",()=>{
  const common={
    discoveryProvider:"zhenghe",monitoringProvider:"fastmoss",detailProvider:"zhenghe",
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],
    productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:160,gmv:820,videos:18})]},
  };
  const nameOnly=buildFastMossTwoStageMonitoringDecision(monitor({...common,
    candidateProducts:[{id:"zhenghe-other-product",title:"Product p1",market:"MY",shopId:"zhenghe-other-shop"}],
    candidateShops:[{id:"zhenghe-other-shop",name:"Shop s1",market:"MY"}],
  }));
  assert.equal(nameOnly.stageOne.priorityStores[0].shopId,"s1","重点判断仍来自 FastMoss 相邻批次");
  assert.deepEqual(nameOnly.stageOne.eligibleProductIds,[]);
  assert.deepEqual(nameOnly.stageOne.eligibleShopIds,[]);
  assert.equal(nameOnly.stageOne.unavailableDetailTargets.every(item=>item.sourceId==="unavailable"&&item.sourceIdStatus==="unavailable"),true);
  assert.equal(nameOnly.stageOne.detailQualifications.find(item=>item.objectType==="product").mappingEvidence,"exact_zhenghe_source_id_unavailable");

  const mappedInput=monitor({...common,
    candidateProducts:[{id:"p1",market:"MY",shopId:"s1",zhengheProductId:"1737122834304304630",zhengheShopId:"7494626569732457974"}],
    candidateShops:[{id:"s1",shopId:"s1",market:"MY",zhengheShopId:"7494626569732457974"}],
  });
  const mapped=buildFastMossTwoStageMonitoringDecision(withAiSelection(mappedInput,{productIds:["p1"],shopIds:["s1"]}));
  assert.deepEqual(mapped.stageOne.eligibleProductIds,["1737122834304304630"]);
  assert.deepEqual(mapped.stageOne.eligibleShopIds,["7494626569732457974"]);
  assert.equal(mapped.stageOne.eligibleDetailTargets.every(item=>item.provider==="zhenghe"&&item.sourceMarket==="MY"),true);
  assert.equal(mapped.stageTwo.status,"awaiting_zhenghe_official_detail_research");
  assert.equal(mapped.stageTwo.detailExportCapability.sideEffectTriggered,false);
  assert.deepEqual(mapped.sideEffects,{browser:false,export:false,fileWrite:false,monitorMutation:false});

  const productOnlyInput=monitor({...common,
    monitoredShopIds:[],candidateProducts:[{id:"p1",market:"MY",sourceIds:{zhenghe:{productId:"1737122834304304630"}}}],candidateShops:[],
  });
  const productOnly=buildFastMossTwoStageMonitoringDecision(withAiSelection(productOnlyInput,{productIds:["p1"]}));
  assert.deepEqual(productOnly.stageOne.eligibleProductIds,["1737122834304304630"],"商品显著变化可独立进入详情队列，不要求已选店铺同时有映射");
  assert.deepEqual(productOnly.stageOne.eligibleShopIds,[]);
});

test("混合流 Stage 2 只验证 exact ID+market 的郑和官方详情研究结果，缺失模块显式 unavailable",()=>{
  const input=monitor({
    discoveryProvider:"zhenghe",monitoringProvider:"fastmoss",detailProvider:"zhenghe",
    monitoredProductIds:["p1"],monitoredShopIds:["s1"],
    productSnapshots:{p1:[productRow(),productRow({hash:HASH_B,at:"2026-09-02T02:00:00.000Z",sales:160,gmv:820,videos:18})]},
    candidateProducts:[{id:"p1",market:"MY",shopId:"s1",zhengheProductId:"1737122834304304630",zhengheShopId:"7494626569732457974"}],
    candidateShops:[{id:"s1",shopId:"s1",market:"MY",zhengheShopId:"7494626569732457974"}],
  });
  const moduleStatus=(sourceType="zhenghe_detail_xlsx_official_export")=>({status:"completed",sourceType,rowCount:1,file:"/verified/detail.xlsx",isComplete:true});
  const research={
    schemaVersion:"zhenghe-official-monitor-research.v1",sourceType:"zhenghe_official_detail_package",collectionMode:"codex-official-xlsx-export-only",market:"MY",
    selectedProducts:[{id:"1737122834304304630",market:"MY"}],
    details:[{productId:"1737122834304304630",status:"partial",overview:{productId:"1737122834304304630",sales7d:165},moduleStatuses:{creators:moduleStatus(),videos:moduleStatus(),lives:moduleStatus()},creators:[{creatorId:"c1",nickname:"真实达人",sales:32}],videos:[{videoId:"v1",title:"真实视频",views:1200,sales:18}],lives:[]}],
    shops:[{shopId:"7494626569732457974",status:"completed",overview:{shopId:"7494626569732457974",market:"MY",sales:1200},moduleStatuses:{products:moduleStatus("zhenghe_shop_xlsx_official_export"),creators:moduleStatus("zhenghe_shop_xlsx_official_export"),videos:moduleStatus("zhenghe_shop_xlsx_official_export"),lives:moduleStatus("zhenghe_shop_xlsx_official_export")},products:[{productId:"sp1",title:"真实店铺商品",sales:88}],creators:[],videos:[],lives:[]}],
  };
  const selectedInput=withAiSelection(input,{productIds:["p1"],shopIds:["s1"]});
  const ready=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResearch:research});
  assert.equal(ready.stageTwo.status,"ready_for_secondary_analysis");
  assert.equal(ready.stageTwo.acceptedDetailCount,2);
  const acceptedProduct=ready.stageTwo.analysisInput.officialDetails.find(item=>item.objectType==="product");
  assert.equal(acceptedProduct.objectId,"p1");
  assert.equal(acceptedProduct.sourceId,"1737122834304304630");
  assert.equal(acceptedProduct.moduleStatuses.reviews.status,"unavailable");
  assert.equal(acceptedProduct.moduleStatuses.reviews.sourceType,"zhenghe_official_export_unavailable");
  assert.equal(acceptedProduct.moduleStatuses.reviews.rowCount,"unavailable");
  assert.equal(acceptedProduct.detailModules.videos.rows[0].title,"真实视频");
  assert.equal(acceptedProduct.detailModules.creators.numericSummary.sales.sum,32);
  assert.match(acceptedProduct.detailModules.videos.rows[0].evidenceRef,/detail\.zhenghe\.product/);

  const failed=structuredClone(research);
  failed.shops[0].moduleStatuses.videos={status:"unavailable",terminal:true,sourceType:"zhenghe_official_export_unavailable",error:"未触发 XLSX 下载"};
  const blocked=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResearch:failed});
  assert.equal(blocked.stageTwo.status,"partially_ready");
  assert.ok(blocked.stageTwo.rejected.some(row=>row.reason==="official_detail_module_incomplete"));
  const selectedProductOnly={...selectedInput,detailCollectionSelection:{productIds:["p1"],shopIds:[]}};
  const scoped=buildFastMossTwoStageMonitoringDecision(selectedProductOnly,{detailResearch:failed});
  assert.equal(scoped.stageTwo.status,"ready_for_secondary_analysis");
  assert.deepEqual(scoped.stageTwo.analysisInput.officialDetails.map(row=>row.objectId),["p1"]);

  const wrongMarket=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResearch:{...research,market:"PH",selectedProducts:[{id:"1737122834304304630",market:"PH"}],shops:[]}});
  assert.equal(wrongMarket.stageTwo.acceptedDetailCount,0);
  assert.equal(wrongMarket.stageTwo.rejected[0].reason,"not_qualified_or_exact_source_id_market_mismatch");
  const fastmossDetail={objectType:"product",sourceId:"1737122834304304630",market:"MY",sourceType:"fastmoss_product_detail_workbook",collectionMode:"fastmoss_workbook_export",moduleStatuses:{videos:moduleStatus()}};
  const rejectedFastMoss=buildFastMossTwoStageMonitoringDecision(selectedInput,{detailResearch:[fastmossDetail]});
  assert.equal(rejectedFastMoss.stageTwo.acceptedDetailCount,0);
  assert.equal(rejectedFastMoss.stageTwo.rejected[0].reason,"not_verified_zhenghe_official_detail_research");
});
