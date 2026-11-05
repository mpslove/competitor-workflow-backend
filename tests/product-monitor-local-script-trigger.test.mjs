import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("首次建档和手动采集入队后唤起本机官方导出脚本，重复建档不重复唤起", async () => {
  const source=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
  assert.match(source,/function startProductMonitorScriptWorker\(\)/);
  assert.match(source,/function kickQueuedProductMonitorScript\(result\)[\s\S]{0,400}result\?\.job\?\.status==="pending"[\s\S]{0,200}startProductMonitorScriptWorker\(\)/);
  assert.match(source,/const created=await createProductMonitorWithResult[\s\S]{0,200}if\(!created\.reused\)void startProductMonitorScriptWorker\(\)/);
  assert.match(source,/request\.headers\["idempotency-key"\][\s\S]{0,300}createProductMonitorWithResult/);
  assert.match(source,/created\.reused\?200:201/);
  assert.match(source,/productMonitorMatch\?\.\[2\] === "run"[\s\S]{0,500}kickQueuedProductMonitorScript/);
  assert.match(source,/productMonitorMatch\?\.\[2\] === "research"[\s\S]{0,500}kickQueuedProductMonitorScript/);
  assert.match(source,/sync-due[\s\S]{0,500}void startProductMonitorScriptWorker\(\)/);
  assert.match(source,/server\.listen[\s\S]{0,500}Collection jobs are durable[\s\S]{0,240}startProductMonitorScriptWorker\(\)/);
});

test("complete/fail 终态回放在读取请求体和导入前直接复用",async()=>{
  const source=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
  assert.match(source,/productMonitorJobReplayDisposition\(job,"complete"\)[\s\S]{0,180}replay==="reuse"[\s\S]{0,180}reused:true/);
  assert.match(source,/productMonitorJobReplayDisposition\(current,"fail"\)==="reuse"[\s\S]{0,180}reused:true/);
  assert.match(source,/settlingProductMonitorJobIds\.has\(job\.id\)[\s\S]{0,220}settlingProductMonitorJobIds\.add\(job\.id\)/);
  assert.match(source,/finally\{settlingProductMonitorJobIds\.delete\(job\.id\);\}/);
  assert.match(source,/finally\{settlingProductMonitorJobIds\.delete\(current\.id\);\}/);
  assert.match(source,/productMonitorJobMatch\?\.\[2\]===\"complete\"[\s\S]{0,4200}officialExportDownloaded:true,[\s\S]{0,300}importCompleted:false/,
    "外部 complete 导入失败后也必须保存已下载文件证据，避免重试再次点击官网导出");
  assert.match(source,/executorPeriodEvidence:input\.executorPeriodEvidence\|\|failedMonitor\?\.monitoringSourceMeta\?\.executorPeriodEvidence/,
    "FastMoss 重试复用必须保留由浏览器实际验证的周期证据");
});

test("本机导出返回的真实失败状态不会被误写成 completed",async()=>{
  const source=await readFile(new URL("../automation/server.mjs",import.meta.url),"utf8");
  assert.match(source,/function productMonitorJobTerminalUpdate\(monitor[\s\S]{0,500}status==="failed"[\s\S]{0,300}status:"failed"/);
  assert.match(source,/status:"failed",[\s\S]{0,200}phase:String\(collection\.phase\|\|monitor\?\.collectionTask\?\.phase\|\|collection\.detailStage\|\|monitor\?\.stage\|\|"collection_failed"\)[\s\S]{0,160}error,/);
  assert.match(source,/message:String\(collection\.stage\|\|error\)/);
  assert.equal((source.match(/const terminal=productMonitorJobTerminalUpdate\(monitor/g)||[]).length,2,"脚本 worker 与 complete 回调都必须使用同一终态映射");
  assert.match(source,/runProductMonitor\(job\.monitorId,\{discover:true,baseline:true,live:true,jobId:job\.id,runKind:job\.runKind,provider:job\.provider,selected:job\.selected,/,
    "执行官方导出时必须把队列中固化的运行类型、数据源和选择对象传给监控器");
  assert.match(source,/filters:\{\.\.\.\(job\.filters\|\|\{\}\),provider:job\.provider,runKind:job\.runKind,periodKey:job\.periodKey\|\|job\.businessDate\}/,
    "执行官方导出时必须把队列中固化的市场、类目和周期筛选传给监控器");
});
