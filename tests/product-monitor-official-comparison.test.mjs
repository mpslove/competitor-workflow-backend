import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

function writeFastMossWorkbook(file, { creators, videos }) {
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet([{
    "商品ID":"1234567890123456789",
    "商品名称":"Double Ended Silicone Mask Brush",
    "商品类目":"美妆个护",
    "店铺ID":"shop_beauty_001",
    "店铺名称":"Beauty Store",
    "国家/地区":"马来西亚",
    "售价":"RM4.90",
    "近7天销量":"321",
    "近7天GMV":"RM1572.90",
    "关联达人数":creators,
    "关联视频数":videos,
    "商品链接":"https://example.test/product/1234567890123456789",
  }]),"商品");
  XLSX.writeFile(workbook,file);
}

test("首份官方商品 XLSX 不和旧页面快照比较，官网显式 0 不被旧值覆盖", async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"product-monitor-official-comparison-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const store=await import(`../automation/product-monitor-store.mjs?test=${Date.now()}`);
    await store.initializeProductMonitors();
    const monitor=await store.createProductMonitor({
      name:"Double Ended Silicone Mask Brush",
      imageUrl:"data:image/png;base64,AA==",
      market:"MY",
      scheduleMode:"daily",
    });
    const discoveryFile=path.join(directory,"zhenghe-discovery.xlsx");
    writeFastMossWorkbook(discoveryFile,{creators:10,videos:30});
    const discovered=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"zhenghe",runKind:"discovery",filePath:discoveryFile,jobId:monitor.collectionTask.jobId,collectedAt:"2026-08-31T02:00:00.000Z",
    });
    const productId=discovered.candidateProducts[0].id;
    discovered.productSnapshots[productId]=[{
      productId,title:"旧页面快照",category:"美妆个护",sales:999,sales7d:999,priceValue:99,gmvValue:9999,
      relatedCreators:900,relatedVideos:800,rank:1,categoryRank:1,searchRank:88,rankType:"category_sales",
      sourceType:"zhenghe_product_detail_snapshot",collectionMode:"zhenghe-product-overview-snapshot",
      sourceVersion:"legacy-page-snapshot-v1",capturedAt:"2026-08-31T02:00:00.000Z",
    }];
    const selected=await store.updateMonitoredTargets(monitor.id,{productIds:[productId],shopIds:[]});

    const firstFile=path.join(directory,"fastmoss-first.xlsx");
    writeFastMossWorkbook(firstFile,{creators:12,videos:34});
    const imported=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-01",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},filePath:firstFile,jobId:"cpmj_fastmoss_first",collectedAt:"2026-09-01T02:00:00.000Z",
    });
    const [legacy,firstOfficial]=imported.productSnapshots[productId];
    assert.equal(store.officialProductComparisonSnapshot(legacy),false);
    assert.equal(legacy.comparisonEligible,false);
    assert.equal(legacy.categoryRank,null,"旧页面快照不得参与官网 XLSX 类目销量排名");
    assert.equal(legacy.rankType,"search_result");
    assert.equal(store.officialProductComparisonSnapshot(firstOfficial),true);
    assert.equal(firstOfficial.comparisonEligible,true);
    assert.equal(firstOfficial.categoryRank,1,"首份官网 XLSX 应参与当前批次类目销量排名");
    assert.equal(firstOfficial.rankType,"category_sales");
    assert.equal(firstOfficial.relatedCreators,12,"首份官网 XLSX 不得继承旧页面快照值");
    assert.equal(firstOfficial.relatedVideos,34,"首份官网 XLSX 不得继承旧页面快照值");
    assert.deepEqual(imported.events.filter(event=>event.entityId===productId).map(event=>event.type),["baseline"]);

    imported.productSnapshots[productId].push({
      ...firstOfficial,
      relatedCreators:777,relatedVideos:666,
      sourceType:"zhenghe_product_detail_snapshot",collectionMode:"zhenghe-product-overview-snapshot",
      sourceVersion:"intermediate-page-snapshot-v1",capturedAt:"2026-09-01T12:00:00.000Z",comparisonEligible:false,
    });

    const secondFile=path.join(directory,"fastmoss-second.xlsx");
    writeFastMossWorkbook(secondFile,{creators:0,videos:0});
    const changed=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},filePath:secondFile,jobId:"cpmj_fastmoss_second",collectedAt:"2026-09-02T02:00:00.000Z",
    });
    const secondOfficial=changed.productSnapshots[productId].at(-1);
    assert.equal(secondOfficial.comparisonEligible,true);
    assert.equal(secondOfficial.relatedCreators,0,"官网明确返回 0 时必须保留 0");
    assert.equal(secondOfficial.relatedVideos,0,"官网明确返回 0 时必须保留 0");
    assert.equal(secondOfficial.carriedForwardMetrics,undefined);
    assert.ok(changed.events.some(event=>event.entityId===productId&&event.type==="creator_change"&&event.before===12&&event.after===0));
    assert.ok(changed.events.some(event=>event.entityId===productId&&event.type==="video_change"&&event.before===34&&event.after===0));

    await store.initializeProductMonitors();
    const reloaded=store.readProductMonitor(monitor.id).productSnapshots[productId].at(-1);
    assert.equal(reloaded.relatedCreators,0,"服务重启后也不得把显式 0 恢复成旧非零值");
    assert.equal(reloaded.relatedVideos,0,"服务重启后也不得把显式 0 恢复成旧非零值");
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});
