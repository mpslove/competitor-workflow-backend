import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

const hash=value=>createHash("sha256").update(value).digest("hex");
const productId="1737122834304304630",shopId="7494626569732457974";

function discoveryWorkbook(file){
  const book=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book,XLSX.utils.json_to_sheet([{
    "商品ID":productId,"商品名称":"Silicone Face Brush","商品类目":"美容护肤 > 面部护理工具",
    "店铺ID":shopId,"店铺名称":"Exact Shop","国家/地区":"马来西亚","售价":"RM10",
    "近7天销量":"100","近7天GMV":"RM1000","商品链接":`https://tk.zhenghedata.com/product/${productId}`,
  }]),"商品");
  XLSX.writeFile(book,file);
}

function payload(seed,sales){
  return {
    schemaVersion:"fastmoss-selected-object-snapshot.v1",
    source:"FastMoss 官网可见页面",
    sourceType:"fastmoss_selected_object_snapshot",
    collectionMode:"fastmoss_lightweight_snapshot",
    snapshotHash:hash(seed),
    batchId:`batch-${seed}`,
    collectedAt:`2026-09-0${seed}T02:00:00.000Z`,
    periodKey:`daily:2026-09-0${seed}`,
    records:[
      {type:"product",id:productId,name:"Silicone Face Brush",market:"MY",sourceUrl:`https://www.fastmoss.com/zh/e-commerce/detail/${productId}`,metrics:{priceValue:10,sales7d:sales,gmv7dValue:sales*10,relatedVideos:12,relatedCreators:4},rawMetrics:{priceValue:"RM10",sales7d:String(sales),gmv7dValue:`RM${sales*10}`},missingFields:[],evidence:["页面可见文本"]},
      {type:"shop",id:shopId,name:"Exact Shop",market:"MY",sourceUrl:`https://www.fastmoss.com/zh/shop-marketing/detail/${shopId}`,metrics:{gmvValue:sales*20,sales:sales*2,productCount:30,relatedVideos:20,relatedCreators:8},rawMetrics:{gmvValue:`RM${sales*20}`,sales:String(sales*2)},missingFields:[],evidence:["页面可见文本"]},
    ],
    failures:[],
  };
}

test("FastMoss 周期阶段只接受已选对象页面快照并按内容哈希防重复",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"monitor-fastmoss-snapshot-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  try{
    const store=await import(`../automation/product-monitor-store.mjs?snapshot=${Date.now()}`);
    await store.initializeProductMonitors();
    const monitor=await store.createProductMonitor({name:"Silicone Face Brush",imageUrl:"data:image/png;base64,AA==",market:"MY"});
    const discoveryFile=path.join(directory,"zhenghe-discovery.xlsx");
    discoveryWorkbook(discoveryFile);
    await store.importProductMonitorOfficialExport(monitor.id,{provider:"zhenghe",runKind:"discovery",filePath:discoveryFile,jobId:"discovery-job",collectedAt:"2026-09-01T01:00:00.000Z"});
    await store.updateMonitoredTargets(monitor.id,{productIds:[productId],shopIds:[shopId]});

    const first=await store.importFastMossMonitoringSnapshot(monitor.id,payload("1",100));
    assert.equal(first.productSnapshots[productId].length,1);
    assert.equal(first.shopSnapshots[shopId].length,1);
    assert.equal(first.lastCollection.mode,"fastmoss-selected-object-snapshot");
    assert.equal(first.fastmossTwoStage.stageOne.status,"baseline_only");

    const duplicate=await store.importFastMossMonitoringSnapshot(monitor.id,payload("1",100));
    assert.equal(duplicate.productSnapshots[productId].length,1);
    assert.equal(duplicate.shopSnapshots[shopId].length,1);

    const second=await store.importFastMossMonitoringSnapshot(monitor.id,payload("2",160));
    assert.equal(second.productSnapshots[productId].length,2);
    assert.equal(second.shopSnapshots[shopId].length,2);
    assert.ok(second.events.some(event=>event.entityType==="product"&&event.type==="sales"&&event.before===100&&event.after===160));

    await assert.rejects(
      store.importFastMossMonitoringSnapshot(monitor.id,{...payload("3",180),records:[{...payload("3",180).records[0],id:"not-selected"}]}),
      /包含未选择对象/,
    );
    await assert.rejects(
      store.importFastMossMonitoringSnapshot(monitor.id,{...payload("3",180),collectionMode:"fastmoss-official-export"}),
      /只接受已选对象轻量快照/,
    );
    await assert.rejects(
      store.importFastMossMonitoringSnapshot(monitor.id,{...payload("3",180),records:[{type:"product",id:productId,metrics:{},rawMetrics:{},missingFields:["totalSales"]}]}),
      /拒绝空快照/,
    );
    const scheduled=second.nextRunAt,priorBatch=second.lastCollection.batchId;
    const recovered=await store.importFastMossMonitoringSnapshot(monitor.id,{...payload("4",190),recoveryOnly:true,records:[payload("4",190).records[1]]});
    assert.equal(recovered.nextRunAt,scheduled);
    assert.equal(recovered.lastCollection.batchId,priorBatch);
    assert.deepEqual(recovered.lastCollection.missingProductIds,[]);
    assert.equal(recovered.lastSnapshotRecovery.recoveryOnly,true);
  }finally{
    await rm(directory,{recursive:true,force:true});
  }
});
