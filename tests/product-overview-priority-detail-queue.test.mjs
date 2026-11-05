import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import XLSX from "xlsx";

test("商品总览重点竞品仅排队所点商品并复用相同官方详情任务",async t=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"overview-priority-detail-"));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR=directory;
  const store=await import(`../automation/product-monitor-store.mjs?priority=${Date.now()}`);
  await store.initializeProductMonitors();
  const created=await store.createProductMonitor({name:"重点竞品详情测试",imageUrl:"data:image/png;base64,AA==",market:"US",scheduleMode:"daily"});
  const workbook=XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook,XLSX.utils.json_to_sheet([
    {"商品ID":"1730000000000000001","商品名称":"Priority Product","店铺ID":"7490000000000000001","店铺名称":"Shop One","国家/地区":"美国","售价":"$12.90","近7日销量":"200","商品链接":"https://example.test/product/1730000000000000001"},
    {"商品ID":"1730000000000000002","商品名称":"Ordinary Product","店铺ID":"7490000000000000002","店铺名称":"Shop Two","国家/地区":"美国","售价":"$9.90","近7日销量":"100","商品链接":"https://example.test/product/1730000000000000002"},
  ]),"商品");
  const exportFile=path.join(directory,"discovery.xlsx");
  XLSX.writeFile(workbook,exportFile);
  const imported=await store.importProductMonitorOfficialExport(created.id,{provider:"zhenghe",runKind:"discovery",filePath:exportFile,jobId:created.collectionTask.jobId,collectedAt:"2026-09-03T08:00:00.000Z"});
  const selected=await store.updateMonitoredTargets(created.id,{productIds:imported.candidateProducts.map(row=>row.id),shopIds:[]});
  const priorityProductId=imported.candidateProducts[0].id,ordinaryProductId=imported.candidateProducts[1].id;
  selected.codexAnalysis={status:"completed",author:"chatgpt-web",priority_competitors:[{product_id:priorityProductId,product:"Priority Product"}]};

  const first=await store.queueProductMonitorCollection(created.id,{runKind:"details",reason:"manual_product_overview_priority_detail",selectionSource:"product_overview_priority",selected:{productIds:[priorityProductId],shopIds:[]}});
  assert.deepEqual(first.job.selected.productIds,[priorityProductId]);
  assert.deepEqual(first.job.selected.shopIds,[]);
  assert.deepEqual(first.job.detailModules,["creators","videos","lives","reviews"]);
  assert.equal(first.job.selectionSource,"product_overview_priority");

  const repeated=await store.queueProductMonitorCollection(created.id,{runKind:"details",reason:"manual_product_overview_priority_detail",selectionSource:"product_overview_priority",selected:{productIds:[priorityProductId],shopIds:[]}});
  assert.equal(repeated.reused,true);
  assert.equal(repeated.job.id,first.job.id);
  await assert.rejects(
    store.queueProductMonitorCollection(created.id,{runKind:"details",selectionSource:"product_overview_priority",selected:{productIds:[ordinaryProductId],shopIds:[]}}),
    /不是当前网页 GPT 商品总览确认的重点竞品/,
  );
});
