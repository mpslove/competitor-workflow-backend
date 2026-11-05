import assert from "node:assert/strict";
import {mkdtemp,rm,writeFile} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

function workbook(file,rows){
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet(rows),"商品");
  XLSX.writeFile(book,file);
}

const productId="1737122834304304630",shopId="7494626569732457974";
const row=(sales,{market="马来西亚",price="RM10"}={})=>({
  "商品ID":productId,"商品名称":"Silicone Face Brush","商品类目":"美容护肤 > 面部护理工具",
  "店铺ID":shopId,"店铺名称":"Exact Shop","国家/地区":market,"售价":price,
  "近7天销量":String(sales),"近7天GMV":`RM${sales*10}`,
  "商品链接":`https://www.fastmoss.com/zh/e-commerce/detail/${productId}`,
});

test("混合档案由郑和发现、FastMoss 精确周期基线且不覆盖候选",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"monitor-hybrid-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const store=await import(`../automation/product-monitor-store.mjs?hybrid=${Date.now()}`);
    await store.initializeProductMonitors();
    const created=await store.createProductMonitor({discoveryProvider:"fastmoss",name:"Silicone Face Brush",imageUrl:"data:image/png;base64,AA==",market:"MY"});
    assert.deepEqual([created.discoveryProvider,created.monitoringProvider,created.detailProvider],["zhenghe","fastmoss","zhenghe"]);
    assert.equal(store.productMonitorOfficialExportFilters(created,{provider:"zhenghe",runKind:"discovery"}).market,"GLOBAL");
    assert.equal(store.productMonitorOfficialExportFilters(created,{provider:"fastmoss",runKind:"scheduled"}).market,"MY");

    const discoveryFile=path.join(directory,"zhenghe.xlsx");
    workbook(discoveryFile,[row(100)]);
    const discovered=await store.importProductMonitorOfficialExport(created.id,{provider:"zhenghe",runKind:"discovery",filePath:discoveryFile,jobId:"discovery-job",collectedAt:"2026-09-01T02:00:00.000Z"});
    assert.equal(discovered.candidateProducts[0].sourceIds.zhenghe.productId,productId);
    const selected=await store.updateMonitoredTargets(created.id,{productIds:[productId],shopIds:[]});
    assert.equal(selected.stage,"waiting_for_monitoring_baseline");
    assert.equal(selected.productSnapshots[productId],undefined,"郑和发现表不得建立 FastMoss 可比基线");
    const candidatesBefore=JSON.stringify(selected.candidateProducts),shopsBefore=JSON.stringify(selected.candidateShops),imageSearchBefore=JSON.stringify(selected.imageSearch);

    const baselineFile=path.join(directory,"fastmoss-baseline.xlsx");
    workbook(baselineFile,[row(120)]);
    const baseline=await store.importProductMonitorOfficialExport(created.id,{provider:"fastmoss",runKind:"scheduled",filePath:baselineFile,jobId:"scheduled-1",periodKey:"daily:2026-09-02",collectedAt:"2026-09-02T02:00:00.000Z",selected:{productIds:[productId],shopIds:[shopId]}});
    assert.equal(baseline.lastCollection.status,"completed");
    assert.equal(baseline.lastCollection.baselineOnly,true);
    assert.equal(baseline.productSnapshots[productId].length,1);
    assert.equal(baseline.productSnapshots[productId][0].provider,"fastmoss");
    assert.equal(JSON.stringify(baseline.candidateProducts),candidatesBefore);
    assert.equal(JSON.stringify(baseline.candidateShops),shopsBefore);
    assert.equal(JSON.stringify(baseline.imageSearch),imageSearchBefore);

    await assert.rejects(
      store.importProductMonitorOfficialExport(created.id,{provider:"fastmoss",runKind:"scheduled",filePath:baselineFile,jobId:"scheduled-stale-shops",periodKey:"daily:2026-09-02",collectedAt:"2026-09-02T02:00:00.000Z",selected:{productIds:[productId],shopIds:["stale-shop-id"]}}),
      /监控店铺选择已变化/,
    );

    const changedFile=path.join(directory,"fastmoss-changed.xlsx");
    workbook(changedFile,[row(160)]);
    const changed=await store.importProductMonitorOfficialExport(created.id,{provider:"fastmoss",runKind:"scheduled",filePath:changedFile,jobId:"scheduled-2",periodKey:"daily:2026-09-03",collectedAt:"2026-09-03T02:00:00.000Z",selected:{productIds:[productId],shopIds:[shopId]}});
    assert.equal(changed.productSnapshots[productId].length,2);
    assert.ok(changed.events.some(event=>event.type==="sales"&&event.before===120&&event.after===160));
    const productQualification=changed.fastmossTwoStage.stageOne.detailQualifications.find(item=>item.objectType==="product"&&item.eligible);
    const shopQualification=changed.fastmossTwoStage.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.eligible);
    assert.equal(productQualification.sourceId,productId);
    assert.equal(productQualification.sourceMarket,"MY");
    assert.equal(shopQualification.sourceId,shopId);
    assert.equal(shopQualification.sourceMarket,"MY");

    const moduleStatus=(module,sourceType)=>({module,status:"completed",sourceType,rowCount:1,file:path.join(directory,`${module}.xlsx`),rows:[{}],isComplete:true});
    const detailSourceFile=path.join(directory,"zhenghe-priority-detail-source.json");
    // The real Zhenghe runner emits GLOBAL at package level. Per-object market and
    // qualification metadata must be retained from Stage 1 rather than lost while
    // normalizing the official source.json.
    await writeFile(detailSourceFile,JSON.stringify({
      schemaVersion:"product-monitor-analysis-source.v1",reportDate:"2026-09-03",batchId:"zhenghe-priority-detail-1",market:"GLOBAL",
      sourceType:"zhenghe_official_detail_package",collectionMode:"codex-official-xlsx-export-only",
      selectedProducts:[{id:productId,title:"Silicone Face Brush"}],
      details:[{productId,status:"completed",overview:{productId,sales7d:160},moduleStatuses:{
        creators:moduleStatus("creators","zhenghe_detail_xlsx_official_export"),videos:moduleStatus("videos","zhenghe_detail_xlsx_official_export"),
        lives:moduleStatus("lives","zhenghe_detail_xlsx_official_export"),reviews:moduleStatus("reviews","zhenghe_detail_xlsx_official_export"),
      },creators:[],videos:[],lives:[],reviews:[]}],
      shops:[{shopId,name:"Exact Shop",status:"completed",overview:{shopId,name:"Exact Shop"},moduleStatuses:{
        products:moduleStatus("products","zhenghe_shop_xlsx_official_export"),creators:moduleStatus("shop-creators","zhenghe_shop_xlsx_official_export"),
        videos:moduleStatus("shop-videos","zhenghe_shop_xlsx_official_export"),lives:moduleStatus("shop-lives","zhenghe_shop_xlsx_official_export"),
      }}],
    }),"utf8");
    const detailed=await store.importProductMonitorResearchSource(created.id,{resultFilePath:detailSourceFile,runKind:"details",collectedAt:"2026-09-03T03:00:00.000Z"});
    assert.equal(detailed.fastmossTwoStage.stageTwo.status,"not_required","导入详情本身不能代替当前 AI 重点清单");
    assert.equal(detailed.fastmossTwoStage.stageTwo.acceptedDetailCount,0,"未获当前重点清单认可的详情仅归档，不自动送入综合分析");
    assert.deepEqual(detailed.research.details.map(item=>({objectType:item.objectType,objectId:item.objectId,sourceId:item.sourceId,sourceMarket:item.sourceMarket,idempotencyKey:item.idempotencyKey})),[{
      objectType:"product",objectId:productId,sourceId:productId,sourceMarket:"MY",idempotencyKey:productQualification.idempotencyKey,
    }]);
    assert.deepEqual(detailed.research.shops.map(item=>({objectType:item.objectType,objectId:item.objectId,sourceId:item.sourceId,sourceMarket:item.sourceMarket,idempotencyKey:item.idempotencyKey})),[{
      objectType:"shop",objectId:shopId,sourceId:shopId,sourceMarket:"MY",idempotencyKey:shopQualification.idempotencyKey,
    }]);

    const wrongMarketFile=path.join(directory,"fastmoss-wrong-market.xlsx");
    workbook(wrongMarketFile,[row(999,{market:"菲律宾",price:"₱10"})]);
    const failed=await store.importProductMonitorOfficialExport(created.id,{provider:"fastmoss",runKind:"scheduled",filePath:wrongMarketFile,jobId:"scheduled-3",periodKey:"daily:2026-09-04",collectedAt:"2026-09-04T02:00:00.000Z",selected:{productIds:[productId],shopIds:[shopId]}});
    assert.equal(failed.lastCollection.status,"failed");
    assert.match(failed.lastCollection.error,/productId\+market/);
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});
