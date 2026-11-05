import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function waitFor(url, timeout = 8000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try { const response = await fetch(url); if (response.ok) return response.json(); }
    catch { /* service is still starting */ }
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`服务启动超时：${url}`);
}

async function waitForTask(url, predicate, timeout = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fetch(url).then(response => response.json()).catch(() => null);
    if (value?.task && predicate(value.task)) return value.task;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`任务状态等待超时：${url}`);
}

async function waitForGeminiJob(url, predicate, timeout = 10_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await fetch(url).then(response => response.json()).catch(() => null);
    if (value?.job && predicate(value.job)) return value.job;
    await new Promise(resolve => setTimeout(resolve, 80));
  }
  throw new Error(`Gemini 任务状态等待超时：${url}`);
}

test("增长工作台一键启动郑和脚本并自动回填、同步完整榜单", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "competitor-workflow-"));
  const fixturePath = path.join(directory, "zhenghe-script-fixture.json");
  await writeFile(fixturePath, JSON.stringify({
    account: { masked:"enterprise", plan:"enterprise_pro" },
    sourceUrl:"https://tk.zhenghedata.com/product/search/detail?id=10001",
    appliedFilters:["美国", "手机与数码", "近30天", "销量（降序）", "商品排名=第1名"],
    warnings:[],
    rows:[
      { video_id:"video_001", title:"TWS 测试耳机 commute test", video_url:"https://www.tiktok.com/@test/video/7000000000000000001", product_name:"TWS 测试耳机", creator:"creator-a", market:"US", views:20000, orders:101, gmv:1500 },
      { video_id:"video_002", title:"TWS 测试耳机 first look", video_url:"https://www.tiktok.com/@test/video/7000000000000000002", product_name:"TWS 测试耳机", creator:"creator-b", market:"US", views:9000, orders:80, gmv:900 },
    ],
  }), "utf8");
  let receivedPackage = null;
  const growthServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    receivedPackage = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ ok:true, imported:{ rankingCount:receivedPackage.rankingVideos.length, videoCount:receivedPackage.videos.length } }));
  });
  await new Promise(resolve => growthServer.listen(0, "127.0.0.1", resolve));
  const growthPort = growthServer.address().port;
  const workflowPort = 36000 + Math.floor(Math.random() * 2000);
  const child = spawn(process.execPath, [path.join(root, "automation/server.mjs")], {
    cwd: root,
    stdio: "ignore",
    env: {
      ...process.env,
      COMPETITOR_DISABLE_SCHEDULER: "true",
      COMPETITOR_WORKFLOW_PORT: String(workflowPort),
      COMPETITOR_WORKFLOW_DATA_DIR: directory,
      COMPETITOR_ZHENGHE_FIXTURE_PATH: fixturePath,
      GROWTH_WORKBENCH_API: `http://127.0.0.1:${growthPort}/api/growth/competitor-videos/import`,
    },
  });
  try {
    await waitFor(`http://127.0.0.1:${workflowPort}/api/health`);
    const input = {
      requestKey: "growth-request-001",
      product: { name:"TWS 测试耳机", category:"手机与数码" },
      filters: { sourceModule:"product_search_first", market:"US", searchPeriod:"recent30", sortBy:"orders", targetCount:100 },
    };
    const createdResponse = await fetch(`http://127.0.0.1:${workflowPort}/api/automations/zhenghe`, { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(input) });
    assert.equal(createdResponse.status, 202);
    const created = await createdResponse.json();
    assert.equal(created.task.origin, "growth-workbench");
    assert.equal(created.task.autoSyncGrowth, true);
    assert.equal(created.task.collectionRevision, 1);
    assert.match(created.task.collectionRunId, /^run_1_\d+$/);
    assert.ok(created.script.pid > 0);
    assert.equal(created.task.sources.zhenghe.scriptPid, created.script.pid);
    assert.notEqual(created.task.sources.zhenghe.status, "queued");

    const reusedResponse = await fetch(`http://127.0.0.1:${workflowPort}/api/automations/zhenghe`, { method:"POST", headers:{ "Content-Type":"application/json" }, body:JSON.stringify(input) });
    const reused = await reusedResponse.json();
    assert.equal(reused.reused, true);
    assert.equal(reused.task.id, created.task.id);

    const completed = await waitForTask(`http://127.0.0.1:${workflowPort}/api/tasks/${created.task.id}`, task => task.status === "completed");
    assert.equal(completed.sources.zhenghe.importMode, "automatic-script");
    assert.equal(completed.sources.zhenghe.execution.mode, "script-fixture");
    assert.equal(completed.rankingVideos.length, 2);
    assert.equal(completed.candidates.length, 2);
    assert.equal(completed.growthSync.status, "completed");
    assert.equal(receivedPackage.schemaVersion, "growth-workbench.competitor-videos.v1");
    assert.equal(receivedPackage.rankingVideos.length, 2);
    assert.equal(receivedPackage.videos.length, 2);
    assert.equal(receivedPackage.collectionRunId, created.task.collectionRunId);
    assert.match(receivedPackage.exportId, new RegExp(`^growth_${created.task.id}_run_1_\\d+$`));
    assert.equal(receivedPackage.rankingVideos[0].selected, true);
    assert.equal(receivedPackage.rankingVideos[1].selected, true);

    assert.equal(completed.growthSync.rankingCount, 2);
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => growthServer.close(resolve));
    await rm(directory, { recursive:true, force:true });
  }
});

test("增长工作台提交视频后自动启动 Gemini 脚本并回填结构化结果", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "gemini-video-workflow-"));
  const videoId = "7000000000000000001";
  const fixturePath = path.join(directory, "gemini-analysis.json");
  await writeFile(fixturePath, JSON.stringify({
    schemaVersion:"growth-video-analysis.v1",
    provider:"gemini-api",
    modelLabel:"Gemini Flash",
    sourceVideo:{ videoId },
    shotBreakdown:[{ index:1,start:0,end:2,visual:"真实画面" }],
    creativeDirections:Array.from({ length:8 },(_,index)=>({ id:`dir_${index+1}`,name:`方向 ${index+1}` })),
    seedancePayload:{ ratio:"9:16",variants:3,selectedDirectionIds:["dir_1","dir_2","dir_3"] },
  }), "utf8");
  let receivedAnalysis = null;
  const growthServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    receivedAnalysis = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    response.writeHead(200, { "Content-Type":"application/json" });
    response.end(JSON.stringify({ ok:true, analysis:{ ...receivedAnalysis, analysisId:`analysis_${videoId}` } }));
  });
  await new Promise(resolve => growthServer.listen(0, "127.0.0.1", resolve));
  const growthPort = growthServer.address().port;
  const workflowPort = 38000 + Math.floor(Math.random() * 1000);
  const child = spawn(process.execPath, [path.join(root, "automation/server.mjs")], {
    cwd:root,
    stdio:"ignore",
    env:{
      ...process.env,
      COMPETITOR_DISABLE_SCHEDULER:"true",
      COMPETITOR_WORKFLOW_PORT:String(workflowPort),
      COMPETITOR_WORKFLOW_DATA_DIR:directory,
      COMPETITOR_GEMINI_FIXTURE_PATH:fixturePath,
      GROWTH_VIDEO_ANALYSIS_API:`http://127.0.0.1:${growthPort}/api/growth/video-analyses/import`,
    },
  });
  try {
    const health = await waitFor(`http://127.0.0.1:${workflowPort}/api/health`);
    assert.equal(health.geminiScript.enabled, true);
    assert.equal(health.geminiScript.mode, "node-script-gemini-api");
    assert.equal(health.geminiScript.configured, true);
    assert.equal(health.geminiScript.analysisBrowserRequired, false);
    const response = await fetch(`http://127.0.0.1:${workflowPort}/api/automations/gemini`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        requestKey:"gemini-request-001",
        request:{ id:"gva_request_001" },
        video:{ videoId,videoUrl:`https://www.tiktok.com/@test/video/${videoId}`,title:"TWS 测试耳机",productName:"TWS 测试耳机",market:"US" },
      }),
    });
    assert.equal(response.status, 202);
    const created = await response.json();
    assert.match(created.job.id, /^gvaj_/);
    assert.ok(created.script.pid > 0);
    const completed = await waitForGeminiJob(`http://127.0.0.1:${workflowPort}/api/gemini-jobs/${created.job.id}`, job => job.status === "completed");
    assert.equal(completed.videoId, videoId);
    assert.equal(completed.analysisId, `analysis_${videoId}`);
    assert.equal(receivedAnalysis.sourceVideo.videoId, videoId);
    assert.equal(receivedAnalysis.provider, "gemini-api");
    assert.equal(receivedAnalysis.creativeDirections.length, 8);
  } finally {
    child.kill("SIGTERM");
    await new Promise(resolve => growthServer.close(resolve));
    await rm(directory, { recursive:true, force:true });
  }
});
