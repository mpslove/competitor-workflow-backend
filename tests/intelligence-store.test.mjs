import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

test("SQLite 数据底座保存快照、生命周期、测品任务与视频商品匹配", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "growth-intelligence-"));
  process.env.COMPETITOR_WORKFLOW_DATA_DIR = directory;
  process.env.COMPETITOR_INTELLIGENCE_DB = path.join(directory, "test.sqlite");
  const store = await import(`../automation/intelligence-store.mjs?test=${Date.now()}`);
  try {
    const days = [
      ["2026-08-16", 500, 47, 12],
      ["2026-08-14", 80, 12, 3],
      ["2026-08-15", 220, 24, 7],
    ];
    for (const [date, sales, videos, creators] of days) {
      store.ingestRankingSnapshot({ dataDate: date, products: [{
        id: "p1", title: "Hydration Bottle", category: "Home", market: "US", rank: 8,
        priceUsd: 25, sales, relatedVideos: videos, relatedCreators: creators,
      }] }, { snapshotDate: date });
    }
    const dashboard = store.listOpportunities({ limit: 10 });
    assert.equal(store.intelligenceStatus().historyDays, 3);
    assert.equal(store.intelligenceStatus().observationRows, 3);
    assert.equal(dashboard.opportunities[0].lifecycleStage, "exploding", "乱序历史回补后必须重算后续日期");
    assert.equal(store.productTimeline("p1").history.length, 3);
    assert.equal(store.addTestTask({ productId: "p1" }).task.status, "pending_review");

    const repeated={ dataDate:"2026-08-16",products:[{id:"p1",title:"Hydration Bottle",category:"Home",market:"US",rank:7,priceUsd:25,sales:510}] };
    store.ingestRankingSnapshot(repeated,{snapshotDate:"2026-08-16",batchId:"same-date-a"});
    store.ingestRankingSnapshot(repeated,{snapshotDate:"2026-08-16",batchId:"same-date-a"});
    store.ingestRankingSnapshot({...repeated,products:[{...repeated.products[0],sales:520}]},{snapshotDate:"2026-08-16",batchId:"same-date-b"});
    assert.equal(store.intelligenceStatus().historyDays,3,"每日派生视图仍按日期去重");
    assert.equal(store.intelligenceStatus().observationRows,5,"同日不同批次必须追加，同批次重试必须幂等");

    store.ingestVideoIntelligence({
      videoId: "v1", analyzedAt: "2026-08-16T10:00:00.000Z", executiveSummary: "hydration bottle demo",
      transferableProductRequirements: ["hydration bottle drink"],
      replicability: { structureSimplicity: 80, creatorIndependence: 80, productTransferability: 80, shootingEase: 80, proofReproducibility: 80 },
      structurePattern: { label: "痛点解决", hook: "痛点", body: "演示", proof: "对比", cta: "购买" },
    });
    store.upsertCatalogProduct({ sku: "SKU-1", name: "Hydration Bottle", category: "Home", market: "US" });
    const intelligence = store.getVideoIntelligence("v1");
    assert.equal(intelligence.replicationScore, 80);
    assert.equal(intelligence.matches[0].product.sku, "SKU-1");
    store.ingestVideoIntelligence({
      videoId: "v1", analyzedAt: "2026-08-16T11:00:00.000Z", executiveSummary: "hydration bottle demo",
      transferableProductRequirements: ["hydration bottle drink"],
      replicability: { structureSimplicity: 80, creatorIndependence: 80, productTransferability: 80, shootingEase: 80, proofReproducibility: 80 },
      structurePattern: { label: "痛点解决", hook: "痛点", body: "演示", proof: "对比", cta: "购买" },
    });
    assert.equal(store.listVideoClusters()[0].videoCount, 1, "重复分析同一视频不能虚增聚类数量");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
