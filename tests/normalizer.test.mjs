import assert from "node:assert/strict";
import test from "node:test";
import { buildGrowthPackage, mergeCandidates, normalizeRows } from "../automation/normalizer.mjs";
import { recoverInterruptedVideoTask } from "../automation/store.mjs";

test("视频指标空值保持未采集，显式 0 仍保留为 0", () => {
  const task={product:{name:"测试商品",keywords:[]},filters:{market:"US",sortBy:"orders",targetCount:10,minViews:0,minOrders:0,minGmv:0}};
  const [missing,zero]=normalizeRows([
    {video_id:"missing",title:"missing metrics"},
    {video_id:"zero",title:"explicit zero",views:"0",orders:0,gmv:"0"},
  ],"zhenghe",task);
  assert.equal(missing.views,null);
  assert.equal(missing.orders,null);
  assert.equal(missing.gmv,null);
  assert.equal(zero.views,0);
  assert.equal(zero.orders,0);
  assert.equal(zero.gmv,0);
});

test("服务重启后清理没有存活进程的视频采集状态",()=>{
  const task={status:"collecting",phase:"waiting_login",sources:{zhenghe:{status:"waiting_login",scriptPid:999999}},collectionRuns:[{id:"run_1",status:"collecting"}],events:[]};
  assert.equal(recoverInterruptedVideoTask(task,"2026-08-27T00:00:00.000Z",()=>false),true);
  assert.equal(task.status,"failed");
  assert.equal(task.sources.zhenghe.status,"failed");
  assert.equal(task.collectionRuns[0].status,"failed");
});
import { normalizeSearchPeriod, preferredProductSearchMode, selectFirstSearchProduct, selectProductMatch } from "../automation/zhenghe-script-runner.mjs";

const task = {
  id: "cvw_test",
  product: { name: "Wireless Earbuds", keywords: ["earbuds"] },
  filters: { market: "US", minViews: 1000, minOrders: 10, minGmv: 100, sortBy: "orders", targetCount: 100 },
  sources: { fastmoss: { status: "imported", importedCount: 1 }, kalodata: { status: "imported", importedCount: 1 } },
};

test("normalizes Chinese headers, video covers and deduplicates platform records", () => {
  const first = normalizeRows([{ 视频ID: "123", 视频标题: "Best Wireless Earbuds", 视频链接: "https://www.tiktok.com/@a/video/123", 视频封面: "https://image.zhenghedata.com/video/cover.jpeg", 播放量: "1.2M", 订单量: "2.3K", GMV: "$70,000", 达人名称: "@a" }], "fastmoss", task);
  const second = normalizeRows([{ video_id: "123", title: "Best Wireless Earbuds", views: 1250000, orders: 2400, gmv: 72000, creator: "@a" }], "kalodata", task);
  const merged = mergeCandidates(first, second, task);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].sourceNames.sort(), ["fastmoss", "kalodata"]);
  assert.equal(merged[0].orders, 2400);
  assert.equal(merged[0].coverUrl, "https://image.zhenghedata.com/video/cover.jpeg");
  assert.ok(merged[0].score > 60);
});

test("builds versioned growth workbench package", () => {
  const candidates = mergeCandidates(normalizeRows([{ 视频ID: "123", 视频标题: "Wireless Earbuds test", 播放量: 100000, 订单量: 100, GMV: 3000 }], "fastmoss", task), [], task);
  const pack = buildGrowthPackage({ ...task, candidates });
  assert.equal(pack.schemaVersion, "growth-workbench.competitor-videos.v1");
  assert.equal(pack.summary.videoCount, 1);
  assert.equal(pack.videos[0].provenance[0].provider, "fastmoss");
});

test("preserves historical videos by assigning each collection run a stable export id", () => {
  const candidates = mergeCandidates(normalizeRows([{ 视频ID: "123", 视频标题: "Wireless Earbuds test", 播放量: 100000, 订单量: 100, GMV: 3000 }], "fastmoss", task), [], task);
  const first = buildGrowthPackage({ ...task, collectionRevision: 1, collectionRunId: "run_1_1000", candidates });
  const repeatedSync = buildGrowthPackage({ ...task, collectionRevision: 1, collectionRunId: "run_1_1000", candidates });
  const nextRun = buildGrowthPackage({ ...task, collectionRevision: 2, collectionRunId: "run_2_2000", candidates });
  assert.equal(first.exportId, repeatedSync.exportId);
  assert.notEqual(first.exportId, nextRun.exportId);
  assert.equal(nextRun.collectionRevision, 2);
});

test("filters adjacent but irrelevant category videos", () => {
  const specificTask = { ...task, product: { name: "TWS 耳机", keywords: ["wireless earbuds", "noise cancelling earbuds"] } };
  const rows = normalizeRows([
    { 视频ID: "earbud", 视频标题: "Bluetooth wireless earbuds with noise cancelling", 播放量: 20000, 订单量: 200, GMV: 2000 },
    { 视频ID: "wireless-audio", 视频标题: "Premium earbuds with wireless audio for travel", 播放量: 25000, 订单量: 250, GMV: 2500 },
    { 视频ID: "speaker", 视频标题: "Wireless induction speaker with noise reduction", 播放量: 30000, 订单量: 300, GMV: 3000 },
  ], "zhenghe", specificTask);
  assert.deepEqual(mergeCandidates(rows, [], specificTask).map((row) => row.videoId), ["wireless-audio", "earbud"]);
});

test("preserves source ranking for Zhenghe commission and related-video sorting", () => {
  const sourceSortedTask = { ...task, filters: { ...task.filters, minViews: 0, minOrders: 0, minGmv: 0, sortBy: "commission" } };
  const rows = normalizeRows([
    { video_id: "second", title: "Wireless Earbuds B", orders: 500, source_raw: { rank: 2 } },
    { video_id: "first", title: "Wireless Earbuds A", orders: 100, source_raw: { rank: 1 } },
  ], "zhenghe", sourceSortedTask);
  assert.deepEqual(mergeCandidates(rows, [], sourceSortedTask).map((row) => row.videoId), ["first", "second"]);
});

test("classifies legacy precise and fuzzy product matching", () => {
  assert.equal(selectProductMatch([{ id: "a", rank: 1, relevance: 0.8 }]).matchMode, "precise_product");
  assert.equal(selectProductMatch([{ id: "b", rank: 1, relevance: 0.4 }]).matchMode, "fuzzy_product");
  assert.equal(selectProductMatch([{ id: "c", rank: 1, relevance: 0.1 }]), null);
});

test("uses product-search period mapping and selects the first result for the requested market without category filtering", () => {
  assert.equal(normalizeSearchPeriod("recent7"), "recent7");
  assert.equal(normalizeSearchPeriod("daily"), "recent30");
  assert.equal(normalizeSearchPeriod("weekly"), "week");
  assert.equal(normalizeSearchPeriod("monthly"), "month");
  assert.deepEqual(selectFirstSearchProduct([
    { id: "cached-id", domRank: 1, name: "旧市场缓存第一名", marketCode: "ID", category: "无性别香水" },
    { id: "first", domRank: 2, name: "德国搜索第一名", marketCode: "DE", category: "面部护理" },
    { id: "later", domRank: 3, name: "德国香水第一名", marketCode: "DE", category: "无性别香水" },
    { id: "second", domRank: 4, name: "德国香水第二名", marketCode: "DE", category: "女士香水" },
  ], { market: "DE" }), { id: "first", domRank: 2, name: "德国搜索第一名", marketCode: "DE", category: "面部护理" });
});

test("uses Zhenghe image search whenever the product carries an image", () => {
  assert.equal(preferredProductSearchMode({ imageUrl: "https://image.zhenghedata.com/us/product/example.jpeg" }), "image_search");
  assert.equal(preferredProductSearchMode({ imageUrl: "data:image/png;base64,aGVsbG8=" }), "image_search");
  assert.equal(preferredProductSearchMode({ name: "无线耳机" }), "text_search_fallback");
});

test("uses adaptive strict-candidate quality when no numeric thresholds are configured", () => {
  const adaptiveTask = {
    ...task,
    product: { name: "香水", keywords: [] },
    filters: { ...task.filters, minViews: 0, minOrders: 0, minGmv: 0, targetCount: 10 },
  };
  const rows = normalizeRows([
    { video_id: "breakout", title: "Mirage 香水", views: 350900, orders: 1, gmv: 69.94 },
    { video_id: "weak", title: "香水展示", views: 640, orders: 0, gmv: 0 },
    { video_id: "empty", title: "香水", views: 44, orders: 0, gmv: 0 },
  ], "zhenghe", adaptiveTask);
  const candidates = mergeCandidates([], rows, adaptiveTask);
  assert.deepEqual(candidates.map((row) => row.videoId), ["breakout"]);
  assert.ok(candidates[0].score >= 30);
});
