import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const previousWorkflowDataDir=process.env.COMPETITOR_WORKFLOW_DATA_DIR;
const isolatedWorkflowDataDir=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-queue-file-"));
process.env.COMPETITOR_WORKFLOW_DATA_DIR=isolatedWorkflowDataDir;
test.after(async()=>{
  await rm(isolatedWorkflowDataDir,{recursive:true,force:true});
  if(previousWorkflowDataDir===undefined)delete process.env.COMPETITOR_WORKFLOW_DATA_DIR;
  else process.env.COMPETITOR_WORKFLOW_DATA_DIR=previousWorkflowDataDir;
});

test('manual FastMoss refresh creates a new snapshot after completion, concurrent clicks join it',async()=>{
  const queue=await import('../automation/codex-product-monitor-queue.mjs');
  const monitor={id:'pm_manual_snapshot',discoveryProvider:'zhenghe',monitoringProvider:'fastmoss',market:'PH',scheduleMode:'monthly',product:{name:'test'},monitoredProductIds:['p1'],monitoredShopIds:['s1']};
  const options={runKind:'scheduled',periodKey:'2026-09-08'};
  const baseline=await queue.enqueueProductMonitorJob(monitor,options);
  await queue.updateProductMonitorJob(baseline.job.id,{status:'completed'});
  assert.equal((await queue.enqueueProductMonitorJob(monitor,options)).job.id,baseline.job.id);
  const manual={...options,reason:'manual_product_table_refresh'};
  const clicks=await Promise.all([queue.enqueueProductMonitorJob(monitor,manual),queue.enqueueProductMonitorJob(monitor,manual)]);
  assert.notEqual(clicks[0].job.id,baseline.job.id);
  assert.equal(clicks[0].job.id,clicks[1].job.id);
  await queue.updateProductMonitorJob(clicks[0].job.id,{status:'completed'});
  const again=await queue.enqueueProductMonitorJob(monitor,manual);
  assert.notEqual(again.job.id,clicks[0].job.id);
  await queue.updateProductMonitorJob(again.job.id,{status:'completed'});
});

test("Codex 商品采集队列持久化、幂等并支持领取", async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-queue-"));
  try{
    const queue=await import(`../automation/codex-product-monitor-queue.mjs?test=${Date.now()}`);
    const monitor={id:"pm_test",discoveryProvider:"zhenghe",market:"GLOBAL",product:{name:"测试商品",imageUrl:"data:image/png;base64,AA==",category:"美妆个护"},monitoredProductIds:[],monitoredShopIds:[]};
    assert.equal(queue.productMonitorBusinessDate("2026-09-01T15:59:59.999Z"),"2026-09-01");
    assert.equal(queue.productMonitorBusinessDate("2026-09-01T16:30:00.000Z"),"2026-09-02","业务日期必须按上海时区跨日");
    const discoveryKey=queue.productMonitorJobKey(monitor,"discovery","initial");
    assert.equal(discoveryKey,queue.productMonitorJobKey({...monitor,product:{...monitor.product}},"discovery","2026-09-02"),"相同扫描条件不得因调用日期重复导出");
    assert.notEqual(discoveryKey,queue.productMonitorJobKey({...monitor,product:{...monitor.product,imageUrl:"data:image/png;base64,BB=="}},"discovery"),"图片修订后必须生成新的扫描指纹");
    const detailsMonitor={...monitor,monitoredProductIds:["p2","p1"],monitoredShopIds:["s2","s1"]};
    const detailsKey=queue.productMonitorJobKey(detailsMonitor,"details","2026-09-02",["shops","videos"]);
    assert.equal(detailsKey,queue.productMonitorJobKey({...detailsMonitor,monitoredProductIds:["p1","p2"],monitoredShopIds:["s1","s2"]},"details","2026-09-02",["videos","shops"]),"选择顺序不能改变详情幂等键");
    assert.notEqual(detailsKey,queue.productMonitorJobKey({...detailsMonitor,monitoredProductIds:["p1"]},"details","2026-09-02",["videos","shops"]),"选择集合变化后必须生成新的详情幂等键");
    const first=await queue.enqueueProductMonitorJob(monitor,{runKind:"discovery",periodKey:"initial"});
    const duplicate=await queue.enqueueProductMonitorJob(monitor,{runKind:"discovery",periodKey:"initial"});
    assert.equal(duplicate.reused,true);
    assert.equal(duplicate.job.id,first.job.id);
    assert.equal(first.job.executionPolicy.officialExportOnly,true);
    assert.equal(first.job.executionPolicy.apiCollection,false);
    assert.equal(first.job.executionPolicy.domCollection,false);
    const concurrentClaims=await Promise.all(Array.from({length:12},()=>queue.claimProductMonitorJob({worker:"test-worker"})));
    const claimedJobs=concurrentClaims.filter(Boolean);
    assert.equal(claimedJobs.length,1,"并发领取同一任务只能有一个 worker 成功");
    const claimed=claimedJobs[0];
    assert.equal(claimed.id,first.job.id);
    assert.equal(claimed.status,"claimed");
    assert.equal(claimed.lease.worker,"test-worker");
    const terminalRace=await Promise.all([
      queue.updateProductMonitorJob(claimed.id,{status:"completed",phase:"completed",percent:100}),
      ...Array.from({length:11},(_,index)=>queue.updateProductMonitorJob(claimed.id,{status:"exporting",phase:`late-progress-${index}`,percent:index})),
    ]);
    const completed=await queue.readProductMonitorJob(claimed.id);
    assert.ok(terminalRace.every(job=>job.status==="completed"),"并发晚到进度不能覆盖终态或触发临时文件竞态");
    assert.equal(completed.phase,"completed");
    assert.equal(queue.productMonitorJobReplayDisposition(completed,"complete"),"reuse");
    const replayedComplete=await queue.updateProductMonitorJob(claimed.id,{status:"completed",phase:"changed",percent:0,error:"不应覆盖"});
    assert.deepEqual(replayedComplete,completed,"终态完成回放不能重复改写任务");
    const next=await queue.enqueueProductMonitorJob(monitor,{runKind:"discovery",periodKey:"initial"});
    assert.equal(next.reused,true);
    assert.equal(next.job.id,first.job.id);
    assert.equal(next.job.status,"completed");

    const scheduled=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-02"});
    const scheduledClaim=await queue.claimProductMonitorJob({worker:"test-worker"});
    assert.equal(scheduledClaim.id,scheduled.job.id);
    const failed=await queue.updateProductMonitorJob(scheduledClaim.id,{status:"failed",phase:"script_failed",percent:0,error:"官网导出失败"});
    assert.equal(failed.status,"failed");
    assert.ok(failed.failedAt);
    assert.equal(failed.completedAt,undefined,"失败任务不能写入完成时间");
    assert.equal(queue.productMonitorJobReplayDisposition(failed,"complete"),"reject");
    assert.equal(queue.productMonitorJobReplayDisposition(failed,"fail"),"reuse");
    const replayedFailure=await queue.updateProductMonitorJob(failed.id,{status:"failed",error:"不应覆盖"});
    assert.deepEqual(replayedFailure,failed,"终态失败回放不能重复改写任务");
    const retry=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-02"});
    assert.equal(retry.reused,false,"失败任务不能被复用为已完成结果");
    assert.notEqual(retry.job.id,failed.id);
    assert.equal(retry.job.status,"pending");
    const raceMonitor={...monitor,id:"pm_enqueue_race",product:{...monitor.product,name:"并发幂等测试"}};
    const concurrentEnqueues=await Promise.all(Array.from({length:12},()=>queue.enqueueProductMonitorJob(raceMonitor,{runKind:"discovery"})));
    assert.equal(new Set(concurrentEnqueues.map(item=>item.job.id)).size,1,"并发入队同一幂等键只能落一个任务");
    assert.equal(concurrentEnqueues.filter(item=>!item.reused).length,1);
    assert.equal((await queue.listProductMonitorJobs({monitorId:raceMonitor.id})).length,1);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("部分完成的补抓任务不会阻止下一次只补缺失模块", async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-retry-"));
  try{
    const queue=await import(`../automation/codex-product-monitor-queue.mjs?retry=${Date.now()}`);
    const monitor={id:"pm_retry_partial",discoveryProvider:"zhenghe",product:{name:"测试"},monitoredProductIds:["p1"],monitoredShopIds:[]};
    const first=await queue.enqueueProductMonitorJob(monitor,{runKind:"retry",periodKey:"2026-09-01"});
    await queue.updateProductMonitorJob(first.job.id,{status:"partial",phase:"completed",percent:100});
    const second=await queue.enqueueProductMonitorJob(monitor,{runKind:"retry",periodKey:"2026-09-01"});
    assert.equal(second.reused,false);
    assert.notEqual(second.job.id,first.job.id);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("scheduled 幂等周期按 daily、weekly、monthly 归一", async () => {
  const queue=await import(`../automation/codex-product-monitor-queue.mjs?period=${Date.now()}`);
  const monitor={id:"pm_schedule_period",discoveryProvider:"fastmoss",product:{name:"测试"}};
  const key=(scheduleMode,periodKey)=>queue.productMonitorJobKey({...monitor,scheduleMode},"scheduled",periodKey);
  assert.notEqual(key("daily","2026-09-02"),key("daily","2026-09-03"),"daily 应按上海业务日期分周期");
  assert.equal(key("weekly","2026-09-02"),key("weekly","2026-09-06"),"同一周应复用周一锚点");
  assert.notEqual(key("weekly","2026-09-06"),key("weekly","2026-09-07"),"跨周后应创建新周期");
  assert.match(key("weekly","2026-09-02"),/:weekly:2026-08-31:/);
  assert.equal(key("monthly","2026-09-01"),key("monthly","2026-09-30"),"同一自然月应复用月周期");
  assert.notEqual(key("monthly","2026-09-30"),key("monthly","2026-10-01"),"跨月后应创建新周期");
  assert.match(key("monthly","2026-09-30"),/:monthly:2026-09:/);
  assert.notEqual(key("daily","2026-08-31"),key("weekly","2026-08-31"),"切换频率时不得误复用另一种周期任务");
});

test("scheduled partial 仅在 sourceFile 真实有效时阻止同周期重试", async () => {
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-scheduled-partial-"));
  try{
    const queue=await import(`../automation/codex-product-monitor-queue.mjs?scheduledPartial=${Date.now()}`);
    const monitor={id:"pm_scheduled_partial",discoveryProvider:"fastmoss",scheduleMode:"daily",product:{name:"测试"},monitoredProductIds:["p1"],monitoredShopIds:[]};
    const first=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    await queue.updateProductMonitorJob(first.job.id,{status:"partial",phase:"completed",percent:100});
    const afterMissing=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    assert.equal(afterMissing.reused,false,"缺少 sourceFile 的 partial 不应阻断重试");
    assert.notEqual(afterMissing.job.id,first.job.id);

    const missingFile=path.join(directory,"missing.xlsx");
    await queue.updateProductMonitorJob(afterMissing.job.id,{status:"partial",phase:"completed",percent:100,result:{sourceFile:missingFile}});
    const afterNonexistent=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    assert.equal(afterNonexistent.reused,false,"不存在的 sourceFile 不应阻断重试");

    const validFile=path.join(directory,"official.xlsx");
    await writeFile(validFile,"official-export-evidence");
    await queue.updateProductMonitorJob(afterNonexistent.job.id,{status:"partial",phase:"completed",percent:100,result:{sourceFile:validFile}});
    const afterValid=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    assert.equal(afterValid.reused,true,"非空且存在的 sourceFile 应继续提供同周期幂等保护");
    assert.equal(afterValid.job.id,afterNonexistent.job.id);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("同周期官网文件已下载但导入失败时复用文件，不要求再次导出",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-export-resume-"));
  try{
    const queue=await import(`../automation/codex-product-monitor-queue.mjs?resume=${Date.now()}`);
    const monitor={id:"pm_resume_export",discoveryProvider:"fastmoss",scheduleMode:"daily",market:"MY",product:{name:"测试"},monitoredProductIds:["p1"],monitoredShopIds:[]};
    const first=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    const sourceFile=path.join(directory,"fastmoss-official.xlsx");
    await writeFile(sourceFile,"official-export-evidence");
    const executorPeriodEvidence={status:"verified",source:"fastmoss_browser_filter_verification",snapshotPeriod:"recent7"};
    await queue.updateProductMonitorJob(first.job.id,{status:"failed",phase:"script_failed",error:"解析失败",result:{provider:"fastmoss",sourceFile,collectedAt:"2026-09-03T02:03:00+08:00",officialExportDownloaded:true,importCompleted:false,appliedFilters:["市场=马来西亚"],executorPeriodEvidence}});
    const retry=await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"});
    const reusable=await queue.reusableProductMonitorOfficialExport(retry.job);
    assert.equal(reusable.sourceFile,sourceFile);
    assert.equal(reusable.previousJobId,first.job.id);
    assert.equal(reusable.provider,"fastmoss");
    assert.deepEqual(reusable.appliedFilters,["市场=马来西亚"]);
    assert.deepEqual(reusable.executorPeriodEvidence,executorPeriodEvidence);
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("只有实际模块覆盖证明为旧 capped-only 时才可把 partial 终态归一为 completed",async()=>{
  const directory=await mkdtemp(path.join(os.tmpdir(),"codex-product-monitor-cap-policy-"));
  try{
    const queue=await import(`../automation/codex-product-monitor-queue.mjs?capPolicy=${Date.now()}`);
    const monitor={id:"pm_cap_policy",discoveryProvider:"zhenghe",product:{name:"测试"},monitoredProductIds:["p1"],monitoredShopIds:["s1"]};
    const queued=await queue.enqueueProductMonitorJob(monitor,{runKind:"details",periodKey:"2026-09-02"});
    const sourceFile=path.join(directory,"reports","source.json"),batchId="batch-cap-policy";
    const partial=await queue.updateProductMonitorJob(queued.job.id,{status:"partial",phase:"completed",percent:100,message:"旧口径部分完成",result:{monitorId:monitor.id,batchId,sourceFile}});
    assert.equal(partial.status,"partial");
    await assert.rejects(
      queue.normalizeLegacyCappedProductMonitorJob(partial.id,{policy:"accept-official-export-row-count.v1",cappedModuleCount:2,qualityStatus:"completed",missingTargetCount:0,nonCapMissingCount:1,monitorId:monitor.id,batchId,sourceFile}),
      /缺少可验证的官方文件完成证据/,
    );
    assert.equal((await queue.readProductMonitorJob(partial.id)).status,"partial","非 cap 缺失存在时不得改写终态");
    const completed=await queue.normalizeLegacyCappedProductMonitorJob(partial.id,{policy:"accept-official-export-row-count.v1",cappedModuleCount:2,qualityStatus:"completed",missingTargetCount:0,nonCapMissingCount:0,monitorId:monitor.id,batchId,sourceFile});
    assert.equal(completed.status,"completed");
    assert.equal(completed.phase,"completed");
    assert.equal(completed.percent,100);
    assert.equal(completed.error,"");
    assert.equal(completed.message,"脚本官方导出已完成并按实际文件接收");
    assert.equal(completed.normalization.cappedModuleCount,2);
    assert.equal(completed.completedAt,partial.completedAt,"策略归一不得改写原始完成时间");
  }finally{await rm(directory,{recursive:true,force:true});}
});

test("混合来源任务按阶段路由，旧档案保持原 discoveryProvider", async () => {
  const queue=await import(`../automation/codex-product-monitor-queue.mjs?providerRouting=${Date.now()}`);
  const hybrid={
    id:"pm_hybrid_provider",
    discoveryProvider:"zhenghe",
    monitoringProvider:"fastmoss",
    detailProvider:"zhenghe",
    market:"MY",
    scanMarket:"GLOBAL",
    product:{name:"测试商品",imageUrl:"data:image/png;base64,AA=="},
    monitoredProductIds:["p1"],
    monitoredShopIds:["s1"],
  };
  assert.equal(queue.productMonitorProviderForRunKind(hybrid,"discovery"),"zhenghe");
  assert.equal(queue.productMonitorProviderForRunKind(hybrid,"scheduled"),"fastmoss");
  assert.equal(queue.productMonitorProviderForRunKind(hybrid,"details"),"zhenghe");
  assert.equal(queue.productMonitorProviderForRunKind(hybrid,"retry"),"zhenghe");

  const legacyZhenghe={...hybrid,monitoringProvider:undefined,detailProvider:undefined};
  assert.equal(queue.productMonitorProviderForRunKind(legacyZhenghe,"scheduled"),"zhenghe");
  assert.equal(queue.productMonitorProviderForRunKind(legacyZhenghe,"details"),"zhenghe");
  const legacyFastMoss={...legacyZhenghe,discoveryProvider:"fastmoss"};
  assert.equal(queue.productMonitorProviderForRunKind(legacyFastMoss,"discovery"),"fastmoss");
  assert.equal(queue.productMonitorProviderForRunKind(legacyFastMoss,"scheduled"),"fastmoss");
  assert.equal(queue.productMonitorProviderForRunKind(legacyFastMoss,"details"),"fastmoss");
});

test("各阶段幂等键包含该阶段真实 provider", async () => {
  const queue=await import(`../automation/codex-product-monitor-queue.mjs?providerFingerprint=${Date.now()}`);
  const monitor={
    id:"pm_provider_fingerprint",
    discoveryProvider:"zhenghe",
    monitoringProvider:"fastmoss",
    detailProvider:"zhenghe",
    scheduleMode:"daily",
    market:"MY",
    scanMarket:"GLOBAL",
    product:{name:"测试商品",imageUrl:"data:image/png;base64,AA=="},
    monitoredProductIds:["p1"],
    monitoredShopIds:["s1"],
  };
  const discoveryKey=queue.productMonitorJobKey(monitor,"discovery","2026-09-03");
  assert.equal(discoveryKey,queue.productMonitorJobKey({...monitor,monitoringProvider:"zhenghe",detailProvider:"fastmoss"},"discovery","2026-09-03"),"其他阶段来源不能改变发现任务幂等键");
  assert.notEqual(
    queue.productMonitorJobKey(monitor,"scheduled","2026-09-03"),
    queue.productMonitorJobKey({...monitor,monitoringProvider:"zhenghe"},"scheduled","2026-09-03"),
    "周期监控来源变化后不得复用旧来源任务",
  );
  assert.notEqual(
    queue.productMonitorJobKey(monitor,"details","2026-09-03",["shops","videos"]),
    queue.productMonitorJobKey({...monitor,detailProvider:"fastmoss"},"details","2026-09-03",["shops","videos"]),
    "详情来源变化后不得复用旧来源任务",
  );
  assert.notEqual(
    queue.productMonitorJobKey(monitor,"retry","2026-09-03",["shops","videos"]),
    queue.productMonitorJobKey({...monitor,detailProvider:"fastmoss"},"retry","2026-09-03",["shops","videos"]),
    "详情补抓来源变化后不得复用旧来源任务",
  );

  const selected={...monitor,monitoredProductIds:["p2","p1","p1"],monitoredShopIds:["s2","s1","s1"]};
  const selectedKey=queue.productMonitorJobKey(selected,"scheduled","2026-09-03");
  assert.equal(
    selectedKey,
    queue.productMonitorJobKey({...selected,monitoredProductIds:["p1","p2"],monitoredShopIds:["s1","s2"]},"scheduled","2026-09-03"),
    "已选对象仅顺序或重复项不同，不应重复创建同周期任务",
  );
  assert.notEqual(
    selectedKey,
    queue.productMonitorJobKey({...selected,monitoredProductIds:["p1"]},"scheduled","2026-09-03"),
    "同周期变更已选商品后不得复用旧任务",
  );
  assert.notEqual(
    selectedKey,
    queue.productMonitorJobKey({...selected,monitoredShopIds:["s1"]},"scheduled","2026-09-03"),
    "同周期变更已选店铺后不得复用旧任务",
  );
});

test("混合来源入队任务写入正确 provider 与市场", async () => {
  const queue=await import(`../automation/codex-product-monitor-queue.mjs?hybridJobs=${Date.now()}`);
  const monitor={
    id:"pm_hybrid_jobs",
    discoveryProvider:"zhenghe",
    monitoringProvider:"fastmoss",
    detailProvider:"zhenghe",
    scheduleMode:"daily",
    market:"MY",
    scanMarket:"GLOBAL",
    product:{name:"测试商品",imageUrl:"data:image/png;base64,AA=="},
    monitoredProductIds:["p1"],
    monitoredShopIds:["s1"],
  };
  const discovery=(await queue.enqueueProductMonitorJob(monitor,{runKind:"discovery"})).job;
  const scheduled=(await queue.enqueueProductMonitorJob(monitor,{runKind:"scheduled",periodKey:"2026-09-03"})).job;
  const details=(await queue.enqueueProductMonitorJob(monitor,{runKind:"details",periodKey:"2026-09-03",detailModules:["shops"]})).job;
  const retry=(await queue.enqueueProductMonitorJob(monitor,{runKind:"retry",periodKey:"2026-09-03",detailModules:["shops"]})).job;
  assert.equal(discovery.provider,"zhenghe");
  assert.equal(discovery.filters.market,"GLOBAL");
  assert.ok(discovery.instructions.some(line=>/建档后.*郑和识图/.test(line)));
  assert.ok(discovery.instructions.some(line=>/官方导出全部商品总表/.test(line)));
  assert.equal(scheduled.provider,"fastmoss");
  assert.equal(scheduled.filters.market,"MY");
  assert.ok(scheduled.instructions.some(line=>/已选商品和店铺.*FastMoss.*轻量快照/.test(line)));
  assert.ok(scheduled.instructions.every(line=>!/上传档案商品图进入郑和识图/.test(line)));
  assert.equal(details.provider,"zhenghe");
  assert.equal(details.filters.market,"GLOBAL");
  assert.equal(retry.provider,"zhenghe");
  assert.equal(retry.filters.market,"GLOBAL");
  assert.notEqual(details.idempotencyKey,retry.idempotencyKey,"详情与补抓必须保留各自阶段幂等键");

  const sameSelection=await queue.enqueueProductMonitorJob({...monitor,monitoredProductIds:["p1","p1"],monitoredShopIds:["s1","s1"]},{runKind:"scheduled",periodKey:"2026-09-03"});
  assert.equal(sameSelection.reused,true,"排序去重后相同的已选对象必须复用同周期任务");
  assert.equal(sameSelection.job.id,scheduled.id);
  const changedSelection=await queue.enqueueProductMonitorJob({...monitor,monitoredProductIds:["p1","p2"]},{runKind:"scheduled",periodKey:"2026-09-03"});
  assert.equal(changedSelection.reused,false,"同周期新增已选对象必须创建新任务");
  assert.notEqual(changedSelection.job.id,scheduled.id);
});
