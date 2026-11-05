import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

const previousWorkflowDataDir=process.env.COMPETITOR_WORKFLOW_DATA_DIR;
const isolatedWorkflowDataDir=await mkdtemp(path.join(os.tmpdir(),"fastmoss-integrity-file-"));
process.env.COMPETITOR_WORKFLOW_DATA_DIR=isolatedWorkflowDataDir;
test.after(async()=>{
  await rm(isolatedWorkflowDataDir,{recursive:true,force:true});
  if(previousWorkflowDataDir===undefined)delete process.env.COMPETITOR_WORKFLOW_DATA_DIR;
  else process.env.COMPETITOR_WORKFLOW_DATA_DIR=previousWorkflowDataDir;
});

function writeWorkbook(file, sheets) {
  const workbook=XLSX.utils.book_new();
  for (const [name,rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet(rows),name);
  }
  XLSX.writeFile(workbook,file);
}

const row=(id,shopId,sales,{market="马来西亚",price="RM10",category="官方面部护理"}={})=>({
  "商品ID":id,
  "商品名称":`FastMoss Product ${id}`,
  "商品类目":category,
  "店铺ID":shopId,
  "店铺名称":`Shop ${shopId}`,
  "国家/地区":market,
  "售价":price,
  "近7天销量":String(sales),
  "近7天GMV":price.startsWith("RM")?`RM${sales*10}`:`$${sales*10}`,
  "商品链接":`https://www.fastmoss.com/zh/e-commerce/detail/${id}`,
});

test("FastMoss 解析会选择真正的商品工作表，并返回可定位的表头诊断",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-multisheet-"));
  try{
    const store=await import(`../automation/product-monitor-store.mjs?multisheet=${Date.now()}`);
    const validFile=path.join(directory,"multi.xlsx");
    writeWorkbook(validFile,{
      "导出说明":[{"说明":"FastMoss 官方导出"}],
      "商品数据":[row("100000000001","shop-1",10)],
    });
    const parsed=store.parseFastMossProductExport({
      collectionMode:"fastmoss_workbook_export",
      sourceType:"fastmoss_product_search_workbook",
      officialExportClicks:1,
      downloadPath:validFile,
    });
    assert.equal(parsed.sheetName,"商品数据");
    assert.equal(parsed.products.length,1);
    assert.equal(parsed.products[0].id,"100000000001");
    assert.equal(parsed.periodMetadata.snapshotPeriod,"recent7");
    assert.equal(parsed.periodMetadata.periodMetadataError,"");
    assert.ok(parsed.periodMetadata.sources.includes("official_xlsx_metric_header"));
    assert.equal(parsed.products[0].snapshotPeriod,"recent7");

    const noPeriodFile=path.join(directory,"no-period.xlsx");
    writeWorkbook(noPeriodFile,{"商品数据":[{
      "商品ID":"100000000002","商品名称":"No period product","店铺名称":"No period shop","销量":"10","GMV":"RM100",
    }]});
    const noPeriod=store.parseFastMossProductExport({
      collectionMode:"fastmoss_workbook_export",
      sourceType:"fastmoss_product_search_workbook",
      officialExportClicks:1,
      downloadPath:noPeriodFile,
    });
    assert.equal(noPeriod.periodMetadata.snapshotPeriod,"","没有 XLSX 周期证据时不得默认 recent7");
    assert.equal(noPeriod.periodMetadata.periodMetadataError,"period_metadata_missing");
    assert.equal(noPeriod.products[0].periodMetadataError,"period_metadata_missing");
    const executorVerified=store.parseFastMossProductExport({
      collectionMode:"fastmoss_workbook_export",
      sourceType:"fastmoss_product_search_workbook",
      officialExportClicks:1,
      downloadPath:noPeriodFile,
      executorPeriodEvidence:{status:"verified",source:"fastmoss_browser_filter_verification",snapshotPeriod:"recent7"},
    });
    assert.equal(executorVerified.periodMetadata.snapshotPeriod,"recent7","经过执行器验证的筛选证据可以提供周期口径");
    assert.ok(executorVerified.periodMetadata.sources.includes("fastmoss_browser_filter_verification"));

    const separateMetadataFile=path.join(directory,"separate-period-sheet.xlsx");
    writeWorkbook(separateMetadataFile,{
      "导出说明":[{"统计周期":"近7天","日期范围":"2026-08-20 ~ 2026-08-26"}],
      "商品数据":[{"商品ID":"100000000003","商品名称":"Separate metadata","店铺名称":"Metadata shop","销量":"12","GMV":"RM120"}],
    });
    const separateMetadata=store.parseFastMossProductExport({
      collectionMode:"fastmoss_workbook_export",
      sourceType:"fastmoss_product_search_workbook",
      officialExportClicks:1,
      downloadPath:separateMetadataFile,
    });
    assert.equal(separateMetadata.periodMetadata.snapshotPeriod,"recent7","官网说明工作表中的明确周期字段也是 XLSX 证据");
    assert.equal(separateMetadata.periodMetadata.snapshotDateRange,"2026-08-20 ~ 2026-08-26");
    assert.ok(separateMetadata.periodMetadata.sources.includes("official_xlsx_period_field"));

    const invalidFile=path.join(directory,"invalid.xlsx");
    writeWorkbook(invalidFile,{
      "导出说明":[{"说明":"没有商品明细"}],
      "错误数据":[{"商品名称":"缺少店铺字段","任意列":"值"}],
    });
    assert.throws(()=>store.parseFastMossProductExport({
      collectionMode:"fastmoss_workbook_export",
      sourceType:"fastmoss_product_search_workbook",
      officialExportClicks:1,
      downloadPath:invalidFile,
    }),error=>{
      assert.match(error.message,/导出说明/);
      assert.match(error.message,/错误数据/);
      assert.match(error.message,/说明/);
      assert.match(error.message,/商品名称/);
      return true;
    });
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});

test("FastMoss 官方导出筛选使用任务或档案选定类目，不回退为硬编码全部类目",async()=>{
  const store=await import(`../automation/product-monitor-store.mjs?filters=${Date.now()}`);
  const monitor={discoveryProvider:"fastmoss",market:"MY",scanMarket:"MY",scanPeriod:"recent7",scanSortBy:"orders",product:{category:"美容护肤 > 面部护理工具"}};
  assert.equal(store.productMonitorOfficialExportFilters(monitor).category,"美容护肤 > 面部护理工具");
  assert.equal(store.productMonitorOfficialExportFilters(monitor,{category:"美妆个护 > 洗浴工具"}).category,"美妆个护 > 洗浴工具","队列固化的任务筛选应优先于后来变动的档案值");
  assert.equal(store.productMonitorOfficialExportFilters({...monitor,product:{category:""}}).category,"ALL");
  const source=await readFile(new URL("../automation/product-monitor-store.mjs",import.meta.url),"utf8");
  assert.match(source,/runFastMossProductMonitorExport\(\{id:monitor\.id,product:monitor\.product,filters:officialExportFilters\}\)/);
  assert.match(source,/searchZhengheProductCandidates\(\{product:monitor\.product,market:officialExportFilters\.market,searchPeriod:officialExportFilters\.searchPeriod,sortBy:officialExportFilters\.sortBy,limit:2000,categoryFilter:officialExportFilters\.category\}\)/);
});

test("FastMoss 部分返回保留缺失对象、真实任务 ID，并拒绝跨口径变化",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"fastmoss-integrity-"));
  try{
    const store=await import(`../automation/product-monitor-store.mjs?integrity=${Date.now()}`);
    await store.initializeProductMonitors();
    const monitor=await store.createProductMonitor({
      name:"本地档案名称",
      category:"官方面部护理",
      imageUrl:"data:image/png;base64,AA==",
      market:"MY",
      scheduleMode:"daily",
    });
    assert.deepEqual([monitor.discoveryProvider,monitor.monitoringProvider,monitor.detailProvider],["zhenghe","fastmoss","zhenghe"]);
    const discoveryFile=path.join(directory,"zhenghe-discovery.xlsx");
    writeWorkbook(discoveryFile,{"商品":[
      row("100000000001","shop-1",90),
      row("100000000002","shop-2",180),
    ]});
    const discovered=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"zhenghe",runKind:"discovery",filePath:discoveryFile,jobId:"cpmj_zhenghe_discovery",collectedAt:"2026-08-31T02:00:00.000Z",
    });
    assert.deepEqual(discovered.candidateProducts.map(product=>product.id).sort(),["100000000001","100000000002"],"郑和官方发现总表应生成可选择候选");
    assert.ok(discovered.candidateShops.every(shop=>shop.operationMode==="郑和图搜结果"));

    const selected=await store.updateMonitoredTargets(monitor.id,{productIds:["100000000001","100000000002"],shopIds:[]});
    assert.equal(selected.productSnapshots["100000000001"],undefined,"郑和发现总表不能兼作 FastMoss 周期基线");
    const firstFile=path.join(directory,"first.xlsx");
    writeWorkbook(firstFile,{"商品":[
      row("100000000001","shop-1",100),
      row("100000000002","shop-2",200),
    ]});
    const first=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"fastmoss",runKind:"scheduled",periodKey:"daily:2026-09-01",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},filePath:firstFile,jobId:"cpmj_fastmoss_first",collectedAt:"2026-09-01T02:00:00.000Z",
    });
    assert.deepEqual(first.candidateProducts.map(product=>product.id).sort(),["100000000001","100000000002"],"FastMoss 周期导入不得覆盖郑和候选池");
    assert.ok(first.candidateShops.every(shop=>shop.operationMode==="郑和图搜结果"));
    assert.equal(first.productSnapshots["100000000001"][0].taskId,"cpmj_fastmoss_first");
    assert.equal(first.lastCollection.taskId,"cpmj_fastmoss_first");
    assert.equal(first.productSnapshots["100000000001"][0].categoryRank,2);
    assert.equal(first.productSnapshots["100000000002"][0].categoryRank,1);

    const partialFile=path.join(directory,"partial.xlsx");
    writeWorkbook(partialFile,{"商品":[row("100000000001","shop-1",500)]});
    const partial=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"fastmoss",filePath:partialFile,jobId:"cpmj_fastmoss_partial",runKind:"scheduled",periodKey:"daily:2026-09-02",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},collectedAt:"2026-09-02T02:00:00.000Z",
    });
    assert.equal(partial.lastCollection.status,"partial");
    assert.deepEqual(partial.lastCollection.missingProductIds,["100000000002"]);
    assert.deepEqual(partial.lastCollection.missingShopIds,["shop-2"]);
    assert.equal(partial.collectionTask.status,"partial");
    assert.equal(partial.productSnapshots["100000000001"].at(-1).taskId,"cpmj_fastmoss_partial");
    assert.equal(partial.productSnapshots["100000000001"].at(-1).categoryRank,1,"当前批只给本批实际返回的已选对象排名");
    assert.equal(partial.events.filter(event=>event.at==="2026-09-02T02:00:00.000Z"&&event.type!=="baseline").length,0,"覆盖集合不同不得生成变化");

    const synced=await store.syncProductMonitorCollectionTask(monitor.id,{
      id:"cpmj_fastmoss_partial",status:"completed",runKind:"scheduled",phase:"completed",percent:100,updatedAt:"2026-09-02T02:01:00.000Z",
    });
    assert.equal(synced.lastCollection.status,"partial","队列 completed 不得覆盖导入时的覆盖缺口");
    assert.equal(synced.collectionTask.status,"partial");
    assert.deepEqual(synced.lastCollection.missingProductIds,["100000000002"]);

    const crossMarketFile=path.join(directory,"cross-market.xlsx");
    writeWorkbook(crossMarketFile,{"商品":[
      row("100000000001","shop-1",900,{market:"美国",price:"$12"}),
      row("100000000002","shop-2",800,{market:"美国",price:"$11"}),
    ]});
    const crossMarket=await store.importProductMonitorOfficialExport(monitor.id,{
      provider:"fastmoss",filePath:crossMarketFile,jobId:"cpmj_fastmoss_cross_market",runKind:"scheduled",periodKey:"daily:2026-09-03",selected:{productIds:selected.monitoredProductIds,shopIds:selected.monitoredShopIds},collectedAt:"2026-09-03T02:00:00.000Z",
    });
    assert.equal(crossMarket.events.filter(event=>event.at==="2026-09-03T02:00:00.000Z"&&event.type!=="baseline").length,0,"跨市场和币种不得生成变化");
    const fakeEvent={id:"legacy-cross-market",entityType:"product",entityId:"100000000001",type:"sales",before:500,after:900,at:"2026-09-03T02:00:00.000Z"};
    crossMarket.events.push(fakeEvent);
    await store.updateProductMonitor(monitor.id,{notes:"保存旧版跨口径事件测试"});
    await store.initializeProductMonitors();
    assert.equal(store.readProductMonitor(monitor.id).events.some(event=>event.id===fakeEvent.id),false,"迁移时必须移除 FastMoss 旧版跨口径事件");
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});
