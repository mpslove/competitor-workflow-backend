import test from "node:test";
import assert from "node:assert/strict";
import { productMonitorResearchCoverage, productMonitorResearchQuality, productMonitorRetryPlan, recoverInterruptedProductCollection, validateLiveProductSearchResult } from "../automation/product-monitor-store.mjs";

test("实时重新抓取只接受郑和完整工作簿导出",()=>{
  assert.throws(
    ()=>validateLiveProductSearchResult({products:[{id:"p1"}],collectionMode:"dom_fallback",exportedCount:1}),
    /全部结果官方导出失败/,
  );
});

test("实时重新抓取拒绝空导出，不会用旧数据冒充完成",()=>{
  assert.throws(
    ()=>validateLiveProductSearchResult({products:[{id:"p1"}],collectionMode:"zhenghe_workbook_export",exportedCount:0}),
    /没有返回有效商品行/,
  );
  assert.throws(
    ()=>validateLiveProductSearchResult({products:[],collectionMode:"zhenghe_workbook_export",exportedCount:0}),
    /没有返回商品结果/,
  );
});

test("实时重新抓取保留郑和导出的全部商品行",()=>{
  const products=Array.from({length:354},(_,index)=>({id:`p${index+1}`}));
  assert.equal(validateLiveProductSearchResult({products,collectionMode:"zhenghe_workbook_export",exportedCount:354}).length,354);
});

test("服务重启后不会把中断的实时采集永久显示为运行中或立即循环重试",()=>{
  const monitor={status:"running",scheduleMode:"daily",nextRunAt:"2026-08-26T18:00:00.000Z",error:"",updatedAt:"",lastCollection:{status:"running",requestedAt:"2026-08-27T01:00:00.000Z"}};
  assert.equal(recoverInterruptedProductCollection(monitor,"2026-08-27T02:00:00.000Z"),true);
  assert.equal(monitor.status,"failed");
  assert.equal(monitor.lastCollection.status,"failed");
  assert.match(monitor.error,/服务重启/);
  assert.ok(Date.parse(monitor.nextRunAt)>Date.parse("2026-08-27T02:00:00.000Z"));
});

test("失败项补抓只选择部分完成或模块失败的商品和店铺",()=>{
  const monitor={
    monitoredProductIds:["p1","p2","p3"],
    monitoredShopIds:["s1","s2","s3"],
    research:{
    details:[
      {productId:"p1",status:"completed",moduleStatuses:{videos:{status:"completed"}}},
      {productId:"p2",status:"partial",moduleStatuses:{creators:{status:"partial"},videos:{status:"completed"}}},
    ],
    shops:[
      {shopId:"s1",status:"completed",moduleStatuses:{products:{status:"completed"}}},
      {shopId:"s2",status:"partial",moduleStatuses:{videos:{status:"failed"}}},
    ],
  }};
  const plan=productMonitorRetryPlan(monitor);
  assert.deepEqual(plan.productIds,["p2","p3"]);
  assert.deepEqual(plan.shopIds,["s2","s3"]);
  assert.deepEqual(plan.missingProductIds,["p3"]);
  assert.deepEqual(plan.missingShopIds,["s3"]);
  assert.equal(plan.productIds.includes("p1"),false,"已完成商品不得重复补导");
  assert.equal(plan.shopIds.includes("s1"),false,"已完成店铺不得重复补导");
});

test("历史 capped 官方文件按官网实际返回行数完成，不进入补导队列",()=>{
  const monitor={research:{
    details:[{productId:"p1",status:"partial",moduleStatuses:{videos:{status:"capped",rowCount:2000,limitReached:true,file:"/tmp/product-videos.xlsx",sourceType:"zhenghe_detail_xlsx_official_export"}}}],
    shops:[{shopId:"s1",status:"partial",moduleStatuses:{creators:{status:"capped",rowCount:2000,limitReached:true,file:"/tmp/shop-creators.xlsx",sourceType:"zhenghe_shop_xlsx_official_export"}}}],
  }};
  const plan=productMonitorRetryPlan(monitor);
  assert.deepEqual(plan.productIds,[]);
  assert.deepEqual(plan.shopIds,[]);
  assert.deepEqual(plan.cappedProductIds,[]);
  assert.deepEqual(plan.cappedShopIds,[]);
  assert.equal(productMonitorResearchQuality(monitor,monitor.research.details,monitor.research.shops).status,"completed");
});

test("详情完成状态必须覆盖全部已选竞品和竞品店",()=>{
  const monitor={
    monitoredProductIds:["p1","p2","p3"],
    monitoredShopIds:["s1","Shop Two"],
    research:{details:[{productId:"p1",status:"completed",moduleStatuses:{videos:{status:"completed"}}}],shops:[{shopId:"s1",name:"Shop One",status:"completed",moduleStatuses:{products:{status:"completed"}}}]},
  };
  const coverage=productMonitorResearchCoverage(monitor,monitor.research.details,monitor.research.shops);
  assert.deepEqual(coverage.missingProductIds,["p2","p3"]);
  assert.deepEqual(coverage.missingShopIds,["Shop Two"]);
  const quality=productMonitorResearchQuality(monitor,monitor.research.details,monitor.research.shops);
  assert.equal(quality.status,"partial");
  assert.equal(quality.missingTargetCount,3);
  assert.deepEqual(quality.retryPlan.productIds,["p2","p3"]);
  assert.deepEqual(quality.retryPlan.shopIds,["Shop Two"]);
});
