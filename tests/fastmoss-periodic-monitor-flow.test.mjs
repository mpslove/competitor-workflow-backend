import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

function writeOfficialProductWorkbook(file,{sales,gmv,videos,creators}){
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet([{
    "商品ID":"1737000777162654885","商品名称":"Double Ended Silicone Mask Brush","店铺ID":"7494221848017601701","店铺名称":"Beauty Store",
    "国家/地区":"马来西亚","售价":"RM4.90","近7天销量":String(sales),"近7天GMV":`RM${gmv}`,"关联达人数":String(creators),"关联视频数":String(videos),
    "商品链接":"https://www.fastmoss.com/zh/e-commerce/detail/1737000777162654885",
  }]),"商品");
  XLSX.writeFile(workbook,file);
}

test("FastMoss 周期总表只追加已选对象，基线不筛重点且同文件不重复归档",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-periodic-flow-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const store=await import(`../automation/product-monitor-store.mjs?periodic=${Date.now()}`);
    await store.initializeProductMonitors();
    const monitor=await store.createProductMonitor({name:"双头硅胶面膜刷",imageUrl:"data:image/png;base64,AA==",market:"MY",scheduleMode:"daily"});
    assert.deepEqual([monitor.discoveryProvider,monitor.monitoringProvider,monitor.detailProvider],["zhenghe","fastmoss","zhenghe"]);
    const discoveryFile=path.join(directory,"zhenghe-discovery.xlsx");
    writeOfficialProductWorkbook(discoveryFile,{sales:90,gmv:"441.00",videos:8,creators:3});
    const discovered=await store.importProductMonitorOfficialExport(monitor.id,{provider:"zhenghe",runKind:"discovery",filePath:discoveryFile,collectedAt:"2026-09-01T01:00:00.000Z",batchId:"discovery"});
    const productId=discovered.candidateProducts[0].id,shopId=discovered.candidateShops[0].sourceShopId||discovered.candidateShops[0].shopId;
    const selected=await store.updateMonitoredTargets(monitor.id,{productIds:[productId],shopIds:[shopId]});
    assert.equal(selected.stage,"waiting_for_monitoring_baseline");
    assert.equal(selected.productSnapshots[productId],undefined,"郑和发现总表不能兼作 FastMoss 周期基线");

    const firstFile=path.join(directory,"fastmoss-first.xlsx");
    writeOfficialProductWorkbook(firstFile,{sales:100,gmv:"490.00",videos:10,creators:4});
    const first=await store.importProductMonitorOfficialExport(monitor.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:[productId],shopIds:[shopId]},filePath:firstFile,collectedAt:"2026-09-01T18:00:00.000Z",batchId:"first"});
    assert.equal(first.fastmossTwoStage.stageOne.status,"baseline_only");
    assert.deepEqual(first.fastmossTwoStage.stageOne.priorityStores,[]);
    assert.equal(first.fastmossTwoStage.stageTwo.status,"not_required");

    const secondFile=path.join(directory,"fastmoss-second.xlsx");
    writeOfficialProductWorkbook(secondFile,{sales:160,gmv:"820.00",videos:19,creators:8});
    const second=await store.importProductMonitorOfficialExport(monitor.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-03",selected:{productIds:[productId],shopIds:[shopId]},filePath:secondFile,collectedAt:"2026-09-02T18:00:00.000Z",batchId:"second"});
    assert.equal(second.productSnapshots[productId].length,2);
    assert.equal(second.fastmossTwoStage.stageOne.status,"ready");
    assert.deepEqual(second.fastmossTwoStage.stageOne.priorityStores.map(store=>store.shopId),[shopId]);
    assert.equal(second.fastmossTwoStage.stageOne.detailQualifications.find(item=>item.objectType==="shop"&&item.objectId===shopId).eligible,true);
    assert.equal(second.fastmossTwoStage.stageTwo.status,"not_required","规则信号不能代替 AI 选店或人工确认详情");
    assert.equal(second.monitoringSourceMeta.officialExportBatches,2);
    assert.equal(second.monitoringSourceMeta.exportFiles.length,2);

    const replay=await store.importProductMonitorOfficialExport(monitor.id,{provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-03",selected:{productIds:[productId],shopIds:[shopId]},filePath:secondFile,collectedAt:"2026-09-02T19:00:00.000Z",batchId:"second-replay"});
    assert.equal(replay.productSnapshots[productId].length,2,"相同文件哈希不能新增历史快照");
    assert.equal(replay.monitoringSourceMeta.officialExportBatches,2,"相同文件哈希不能冒充第三个官方批次");
    assert.equal(replay.monitoringSourceMeta.exportFiles.length,2,"相同文件哈希应复用既有归档文件");
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});
