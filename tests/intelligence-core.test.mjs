import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyLifecycle,
  detectOpportunityAlerts,
  mergeRankingProducts,
  normalizeProductId,
  replicationScore,
  scoreOpportunity,
  structureSignature,
} from "../automation/intelligence-core.mjs";

test("四榜按商品 ID 合并，缺失 ID 时使用稳定商品指纹", () => {
  const product = { title: "Hydration Bottle", shop: "Acme", market: "US" };
  assert.equal(normalizeProductId(product), normalizeProductId({ ...product }));
  const merged = mergeRankingProducts({
    products: [{ id: "p1", title: "Bottle", sales: 500, rank: 3 }],
    productHot: [{ productId: "p1", title: "Bottle", relatedVideos: 30, rank: 1 }],
    productVideo: [{ id: "p2", title: "Brush", rank: 2 }],
  });
  assert.equal(merged.length, 2);
  assert.deepEqual(merged.find(item => item.productId === "p1").sources.sort(), ["hot", "sales"]);
});

test("80→220→500 被识别为爆发机会并保留证据完整度", () => {
  const history = [
    { date: "2026-08-14", sales: 80, relatedVideos: 12, relatedCreators: 3, bestRank: 90, sources: ["new"] },
    { date: "2026-08-15", sales: 220, relatedVideos: 24, relatedCreators: 7, bestRank: 35, sources: ["new", "hot"] },
    { date: "2026-08-16", sales: 500, relatedVideos: 47, relatedCreators: 12, bestRank: 9, sources: ["sales", "new", "hot"] },
  ];
  assert.equal(classifyLifecycle(history), "exploding");
  const score = scoreOpportunity(history, history.at(-1));
  assert.ok(score.score >= 70);
  assert.ok(score.reasons.some(reason => reason.includes("关联视频增长")));
  assert.equal(score.dataCompleteness, 3 / 7);
});

test("连续三天下滑、达人拥挤和价格下探会产生提醒", () => {
  const alerts = detectOpportunityAlerts([
    { date: "2026-08-13", sales: 500, relatedCreators: 2, priceUsd: 30 },
    { date: "2026-08-14", sales: 400, relatedCreators: 3, priceUsd: 29 },
    { date: "2026-08-15", sales: 300, relatedCreators: 4, priceUsd: 28 },
    { date: "2026-08-16", sales: 200, relatedCreators: 15, priceUsd: 20 },
  ]);
  assert.deepEqual(new Set(alerts.map(item => item.type)), new Set(["three_day_decline", "creator_crowding", "price_drop"]));
});

test("视频复刻分与结构签名使用营销结构而非商品名", () => {
  const score = replicationScore({ replicability: {
    structureSimplicity: 80, creatorIndependence: 70, productTransferability: 90, shootingEase: 60, proofReproducibility: 50,
  } });
  assert.equal(score.score, 70);
  const signature = structureSignature({ reusableStructure: { hook: "痛点", structure: "演示", proof: "前后对比", cta: "下单" } });
  assert.equal(signature, "pattern:前后对比型");
});
