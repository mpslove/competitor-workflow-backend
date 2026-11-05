import assert from "node:assert/strict";
import test from "node:test";

import {
  applyResearchFacts,
  normalizeResearchDetails,
  normalizeResearchShops,
  officialShopExportSourceVersion,
  productMonitorExportManifestSummary,
  productMonitorRetryPlan,
  summarizeOfficialShopProductRows,
} from "../automation/product-monitor-store.mjs";

test("官方导出清单按主表和唯一对象模块计数，不冒充点击次数",()=>{
  const details=Array.from({length:5},(_,index)=>({productId:`p${index+1}`,moduleStatuses:Object.fromEntries(["creators","videos","lives","reviews"].map(module=>[module,{file:`/tmp/p${index+1}-${module}.xlsx`,status:"completed",sourceType:"zhenghe_detail_xlsx"}]))}));
  const shops=Array.from({length:5},(_,index)=>({shopId:`s${index+1}`,exports:Object.fromEntries(["products","creators","videos","lives"].map(module=>[module,{file:`/tmp/s${index+1}-${module}.xlsx`,status:"completed",sourceType:"zhenghe_shop_xlsx_official_export"}]))}));
  const summary=productMonitorExportManifestSummary({
    sourceMeta:{verifiedOfficialProductExport:{status:"verified",sourceFile:"/tmp/main.xlsx",sourceFiles:["/tmp/main.xlsx"],files:[{sourceFile:"/tmp/main.xlsx"}]}},
    research:{details,shops},
  });
  assert.deepEqual(summary,{
    sourcePolicy:"archived-official-files-only",mainTableFileCount:1,productModuleFileCount:20,shopModuleFileCount:20,moduleFileReferenceCount:40,
    duplicateObjectModuleCount:0,duplicateFileReferenceCount:0,officialExportFileCount:41,doesNotRepresentClickCount:true,
  });
});

const officialModule=(module,{status="completed",rowCount=0,file=`/tmp/${module}.xlsx`,rows,limitReached=false,collectedAt="2026-09-01T02:00:00.000Z"}={})=>({
  module,status,sourceType:"zhenghe_shop_xlsx_official_export",rowCount,file,sourceFileName:`${module}.xlsx`,rows,limitReached,collectedAt,
});

const productRows=(sales=10)=>[
  {"商品标题":"Product A","商品链接":"https://www.tiktok.com/view/product/1234567890123456789?region=us","销量":sales,"销售额(CNY)":`¥${(sales*2.5).toFixed(2)}`},
  {"商品标题":"Product B","商品链接":"https://www.tiktok.com/view/product/2234567890123456789?region=us","销量":0,"销售额(CNY)":"¥0.00"},
  // 同一商品 ID 的重复行不能重复计入店铺汇总。
  {"商品标题":"Product A duplicate","商品链接":"https://www.tiktok.com/view/product/1234567890123456789?region=us","销量":999,"销售额(CNY)":"¥999.00"},
];

function normalizedShop(rows,{capturedAt="2026-09-01T02:00:00.000Z",fileSuffix="first"}={}) {
  return normalizeResearchShops([{
    shopId:"shop-real-1",name:"Official Shop",capturedAt,collectionMode:"zhenghe-shop-official-xlsx-export",
    moduleStatuses:{
      products:officialModule("products",{rowCount:rows.length,file:`/tmp/products-${fileSuffix}.xlsx`}),
      videos:officialModule("videos",{status:"capped",rowCount:2000,file:`/tmp/videos-${fileSuffix}.xlsx`,rows:[{videoId:"video-1"}],limitReached:true}),
      creators:officialModule("creators",{rowCount:0,file:`/tmp/creators-${fileSuffix}.xlsx`,rows:[]}),
      lives:officialModule("lives",{rowCount:0,file:`/tmp/lives-${fileSuffix}.xlsx`,rows:[]}),
    },
    products:rows,
  }])[0];
}

function emptyMonitor() {
  return {
    id:"pm-shop-summary",product:{name:"Test product"},productStatus:"pending_evaluation",markets:["US"],market:"US",
    candidateProducts:[],candidateShops:[{id:"legacy-shop",name:"Official Shop",sales:999,gmv:999,gmvValue:999,gmvUsd:999,productCount:999,activeProductCount:999,relatedCreators:999}],
    monitoredProductIds:[],monitoredShopIds:["legacy-shop"],productSnapshots:{},shopSnapshots:{},events:[],snapshots:[],lastRunAt:null,sourceMeta:null,
  };
}

test("官方 XLSX 实际返回 2,000 行即完成，保留返回行数与 limitReached 事实",()=>{
  const details=normalizeResearchDetails([{
    productId:"product-1",
    moduleStatuses:{
      creators:{status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount:0,file:"/tmp/detail-creators.xlsx",rows:[]},
      videos:{status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount:2000,file:"/tmp/detail-videos.xlsx",rows:[{productId:"product-1",videoId:"video-1"}],limitReached:true},
      lives:{status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount:0,file:"/tmp/detail-lives.xlsx",rows:[]},
      reviews:{status:"completed",sourceType:"zhenghe_detail_xlsx",rowCount:0,file:"/tmp/detail-reviews.xlsx",rows:[]},
    },
  }]);
  assert.equal(details[0].moduleStatuses.videos.status,"completed");
  assert.equal(details[0].moduleStatuses.videos.isComplete,true);
  assert.equal(details[0].moduleStatuses.videos.rowCount,2000);
  assert.equal(details[0].moduleStatuses.videos.limitReached,true);
  assert.equal(details[0].moduleStatuses.videos.rows.length,1);
  assert.equal(details[0].videos.length,1);
  assert.equal(details[0].status,"completed","官网本次实际返回多少就接收多少，不能因 2,000 行改成部分完成");

  const shop=normalizedShop(productRows());
  assert.equal(shop.exports.videos.status,"completed");
  assert.equal(shop.exports.videos.isComplete,true);
  assert.equal(shop.exports.videos.rowCount,2000);
  assert.equal(shop.exports.videos.limitReached,true);
  assert.equal(shop.exports.videos.rows.length,1);
  assert.equal(shop.videos.length,1);
  assert.deepEqual(shop.missingFields,[]);
  assert.equal(shop.status,"completed","2,000 行只是来源事实，不能制造 gap 或 retry");
  const retryPlan=productMonitorRetryPlan({monitoredProductIds:["product-1"],monitoredShopIds:["shop-real-1"],research:{details,shops:[shop]}});
  assert.deepEqual(retryPlan.productIds,[]);
  assert.deepEqual(retryPlan.shopIds,[]);
  assert.deepEqual(retryPlan.cappedProductIds,[]);
  assert.deepEqual(retryPlan.cappedShopIds,[]);
});

test("官网明确暂无数据的 unavailable 模块保留 null 且不进入重复补抓",()=>{
  const [detail]=normalizeResearchDetails([{
    productId:"product-unavailable",
    moduleStatuses:{
      creators:{status:"unavailable",sourceType:"zhenghe_official_export_unavailable",rowCount:null,terminal:true,error:"官网暂无达人数据"},
      videos:officialModule("videos",{rowCount:1,rows:[{productId:"product-unavailable",videoId:"video-1"}]}),
      lives:{status:"unavailable",sourceType:"zhenghe_official_export_unavailable",rowCount:null,terminal:true},
      reviews:{status:"unavailable",sourceType:"zhenghe_official_export_unavailable",rowCount:null,terminal:true},
    },
  }]);
  assert.equal(detail.moduleStatuses.creators.status,"unavailable");
  assert.equal(detail.moduleStatuses.creators.sourceType,"zhenghe_official_export_unavailable");
  assert.equal(detail.moduleStatuses.creators.rowCount,null);
  assert.equal(detail.moduleStatuses.creators.terminal,true);
  assert.equal(detail.moduleStatuses.creators.isComplete,false);
  assert.equal(detail.moduleStatuses.creators.file,"");
  assert.deepEqual(detail.creators,[]);
  assert.equal(detail.status,"partial");
  const retryPlan=productMonitorRetryPlan({monitoredProductIds:["product-unavailable"],monitoredShopIds:[],research:{details:[detail],shops:[]}});
  assert.deepEqual(retryPlan.productIds,[]);
  assert.deepEqual(retryPlan.unavailableProductIds,["product-unavailable"]);

  const [shop]=normalizeResearchShops([{
    shopId:"shop-unavailable",name:"Unavailable Shop",
    moduleStatuses:Object.fromEntries(["products","creators","videos","lives"].map(module=>[module,{status:"unavailable",sourceType:"zhenghe_official_export_unavailable",rowCount:null,terminal:true}]))
  }]);
  assert.equal(shop.exports.products.status,"unavailable");
  assert.equal(shop.exports.products.sourceType,"zhenghe_official_export_unavailable");
  assert.equal(shop.exports.products.rowCount,null);
  assert.equal(shop.exports.products.terminal,true);
  assert.equal(shop.exports.products.isComplete,false);
  assert.deepEqual(shop.products,[]);
  const shopRetryPlan=productMonitorRetryPlan({monitoredProductIds:[],monitoredShopIds:["shop-unavailable"],research:{details:[],shops:[shop]}});
  assert.deepEqual(shopRetryPlan.shopIds,[]);
  assert.deepEqual(shopRetryPlan.unavailableShopIds,["shop-unavailable"]);
});

test("官方店铺商品 XLSX 按商品 ID 去重并汇总销量、CNY 销售额和活跃商品",()=>{
  const shop=normalizedShop(productRows());
  const summary=summarizeOfficialShopProductRows(shop.exports.products);
  assert.equal(summary.productCount,2);
  assert.equal(summary.activeProductCount,1);
  assert.equal(summary.sales,10);
  assert.equal(summary.gmvCny,25);
  assert.deepEqual(summary.productIds,["1234567890123456789","2234567890123456789"]);
  assert.equal(summary.activeProductDefinition,"官方商品表中销量 > 0");
});

test("店铺首批只建立基线，同一官方文件内容重试不重复快照，官方零行模块不继承旧指标",()=>{
  const monitor=emptyMonitor(),first=normalizedShop(productRows());
  applyResearchFacts(monitor,[],[first],{batchId:"batch-1",taskId:"task-1"});
  const candidate=monitor.candidateShops.find(shop=>shop.sourceShopId==="shop-real-1");
  assert.equal(candidate.sales,10);
  assert.equal(candidate.gmvValue,25);
  assert.equal(candidate.gmvUsd,null);
  assert.equal(candidate.productCount,2);
  assert.equal(candidate.activeProductCount,1);
  assert.equal(candidate.relatedCreators,0,"官网达人表真实返回零行时必须记录 0，不能继承旧指标");
  assert.equal(candidate.creatorDetailCount,0);
  assert.equal(candidate.officialExportCompleteness,"complete");
  assert.deepEqual(candidate.productIds,["1234567890123456789","2234567890123456789"]);
  assert.deepEqual(monitor.monitoredShopIds,["shop-real-1"]);
  assert.equal(monitor.shopSnapshots["shop-real-1"].length,1);
  assert.deepEqual(monitor.events.map(event=>event.type),["baseline"]);

  const firstVersion=officialShopExportSourceVersion(first.exports);
  const retry=normalizedShop(productRows(),{capturedAt:"2026-09-02T02:00:00.000Z",fileSuffix:"first"});
  assert.equal(officialShopExportSourceVersion(retry.exports),firstVersion,"同一官方文件被重试读取时仍是同一证据版本");
  applyResearchFacts(monitor,[],[retry],{batchId:"batch-retry",taskId:"task-retry"});
  assert.equal(monitor.shopSnapshots["shop-real-1"].length,1);
  assert.deepEqual(monitor.events.map(event=>event.type),["baseline"]);

  const changed=normalizedShop(productRows(20),{capturedAt:"2026-09-03T02:00:00.000Z",fileSuffix:"changed"});
  applyResearchFacts(monitor,[],[changed],{batchId:"batch-2",taskId:"task-2"});
  assert.equal(monitor.shopSnapshots["shop-real-1"].length,2);
  assert.equal(monitor.events.filter(event=>event.type==="baseline").length,1);
  assert.ok(monitor.events.some(event=>event.type==="sales"));
  assert.ok(monitor.events.some(event=>event.type==="gmv"));
});

test("旧版店铺汇总只保留审计历史，不与 CNY 官方商品表混算变化",()=>{
  const monitor=emptyMonitor();
  monitor.monitoredShopIds=["shop-real-1"];
  monitor.shopSnapshots["shop-real-1"]=[{shopId:"shop-real-1",name:"Official Shop",sourceType:"zhenghe_shop_detail_workbook",sourceVersion:"|2026-09-01|zhenghe-shop-detail-v1",capturedAt:"2026-09-01T01:00:00.000Z",gmvValue:100,sales:10,productCount:2}];
  monitor.events=[{id:"legacy-false-change",entityType:"shop",entityId:"shop-real-1",type:"gmv",at:"2026-09-01T01:00:00.000Z",before:1,after:100}];
  applyResearchFacts(monitor,[],[normalizedShop(productRows(),{capturedAt:"2026-09-02T02:00:00.000Z",fileSuffix:"official"})],{batchId:"batch-official",taskId:"task-official"});
  assert.equal(monitor.shopSnapshots["shop-real-1"].length,2,"原始历史必须保留");
  assert.equal(monitor.events.some(event=>event.id==="legacy-false-change"),false,"旧口径派生的伪变化必须移除");
  const shopEvents=monitor.events.filter(event=>event.entityType==="shop");
  assert.deepEqual(shopEvents.map(event=>event.type),["baseline"],"首份 CNY 官方商品表只能建立新基线");
});
