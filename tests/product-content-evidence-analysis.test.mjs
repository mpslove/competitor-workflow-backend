import test from "node:test";
import assert from "node:assert/strict";
import { buildContentEvidenceAnalysis } from "../automation/product-content-evidence-analysis.mjs";

function fixture() {
  return {
    monitoredProductIds: ["p1", "p2", "p3"],
    candidateProducts: [
      { id: "p1", sales7d: 120 },
      { id: "p2", sales7d: 60 },
      { id: "p3", sales7d: 20 },
    ],
    research: {
      details: [
        {
          productId: "p1",
          videos: [
            { productId: "p1", videoId: "v1", title: "Soft face brush demo", views: 100_000, sales: 300, gmv: 900, creator: "A" },
            { productId: "p1", videoId: "v1", title: "Soft face brush demo", views: 100_000, sales: 300, gmv: 900, creator: "A" },
            { productId: "p1", videoId: "v2", title: "How to use face brush tutorial", views: 10_000, sales: 10, gmv: 30, creator: "B" },
          ],
          creators: [
            { productId: "p1", creatorId: "c1", nickname: "A", followers: 10_000, sales: 100, gmv: 300 },
            { productId: "p1", creatorId: "c1", nickname: "A", followers: 10_000, sales: 100, gmv: 300 },
          ],
          lives: [{ productId: "p1", liveId: "l1", sales: 20, gmv: 60, viewers: 300 }],
          reviews: [
            { productId: "p1", reviewId: "r1", rating: 5, content: "Very soft and gentle brush" },
            { productId: "p1", reviewId: "r1", rating: 5, content: "Very soft and gentle brush" },
            { productId: "p1", reviewId: "r2", rating: 2, content: "Terlalu keras, kulit sakit" },
          ],
        },
        {
          productId: "p2",
          videos: [
            { videoId: "v3", title: "Face brush demo", views: 30_000, sales: 40 },
            { videoId: "v4", title: "Face brush tutorial", views: 20_000, sales: 20 },
          ],
          creators: [{ creatorId: "c2", nickname: "B", followers: 50_000, sales: 40, gmv: 120 }],
          reviews: [{ reviewId: "r3", rating: 4, content: "Mudah dibersihkan dan lembut" }],
        },
        {
          productId: "p3",
          videos: [{ videoId: "v5", title: "Brush review", views: 8_000, sales: 5 }],
          creators: [{ creatorId: "c3", nickname: "C", followers: 200_000, sales: 5, gmv: 15 }],
          reviews: [{ reviewId: "r4", rating: 3, content: "握持方便，但是刷头太硬刺激" }],
        },
      ],
    },
  };
}

test("按模块稳定键去重，同时保留跨商品的同类关系", () => {
  const result = buildContentEvidenceAnalysis({ monitor: fixture(), productFamily: "beauty", targetProductIds: ["p1", "p2", "p3"] });
  assert.equal(result.coverage.videos.rows, 5);
  assert.equal(result.coverage.creators.rows, 3);
  assert.equal(result.coverage.reviews.rows, 4);
  assert.equal(result.coverage.scope.videos.duplicateCount, 1);
  assert.equal(result.coverage.scope.creators.duplicateCount, 1);
  assert.equal(result.coverage.scope.reviews.duplicateCount, 1);
});

test("缺失字段保持null且不伪造效率或直播贡献", () => {
  const monitor = { research: { details: [{ productId: "p1", videos: [{ videoId: "v1", title: "only title" }], lives: [{ liveId: "l1", title: "only live title" }] }] } };
  const result = buildContentEvidenceAnalysis({ monitor, productFamily: "beauty", targetProductIds: ["p1"] });
  const efficiency = result.findings.find(row => row.id === "video-efficiency");
  const live = result.findings.find(row => row.id === "live-performance");
  assert.equal(efficiency.evidenceLabel, "不可判断");
  assert.equal(efficiency.metrics.salesPerThousandViews, null);
  assert.equal(live.evidenceLabel, "不可判断");
  assert.equal(live.metrics.shareOfProductTotals, null);
  assert.equal(result.coverage.videos.views.available, 0);
});

test("按品类和多语言词频输出真实评论主题与短样本", () => {
  const result = buildContentEvidenceAnalysis({ monitor: fixture(), productFamily: "beauty", targetProductIds: ["p1", "p2", "p3"] });
  const soft = result.reviewThemes.find(row => row.theme === "柔软与触感");
  const hard = result.reviewThemes.find(row => row.theme === "太硬或刺激");
  assert.equal(soft.reviewCount, 2);
  assert.equal(hard.reviewCount, 2);
  assert.match(soft.samples.map(row => row.content).join(" "), /soft|lembut/i);
  assert.match(hard.samples.map(row => row.content).join(" "), /keras|太硬/);
  assert.ok(soft.samples.every(row => row.content.length <= 90));
});

test("只给productId对齐后的相关线索，不输出因果结论", () => {
  const result = buildContentEvidenceAnalysis({ monitor: fixture(), productFamily: "beauty", targetProductIds: ["p1", "p2", "p3"] });
  const alignment = result.findings.find(row => row.id === "product-content-alignment");
  assert.equal(alignment.metrics.correlations.videos.sampleSize, 3);
  assert.notEqual(alignment.metrics.correlations.videos.coefficient, null);
  assert.match(alignment.summary, /相关.*不代表/);
  const serialized = JSON.stringify(result);
  assert.doesNotMatch(serialized, /内容(?:直接)?导致销量|视频驱动销量|粉丝量带来销量/);
  assert.match(serialized, /不(?:表示|代表)任何因果关系/);
});

test("缺少直播ID时按主播时间标题区分真实场次并去除完全重复行", () => {
  const monitor = { research: { details: [{ productId: "p1", lives: [
    { creator: "A", startedAt: "2026-09-01 10:00:00", title: "Morning", sales: 3 },
    { creator: "A", startedAt: "2026-09-01 10:00:00", title: "Morning", sales: 3 },
    { creator: "A", startedAt: "2026-09-02 10:00:00", title: "Morning", sales: 5 },
    { creator: "B", startedAt: "2026-09-01 10:00:00", title: "Morning", sales: 7 },
  ] }] } };
  const result = buildContentEvidenceAnalysis({ monitor, targetProductIds: ["p1"] });
  assert.equal(result.coverage.lives.rows, 3);
  assert.equal(result.coverage.scope.lives.duplicateCount, 1);
  const live = result.findings.find(row => row.id === "live-performance");
  assert.equal(live.metrics.salesTotal, 15);
});

test("指定商品时排除无法对齐和其他商品的明细", () => {
  const monitor = { research: { details: [{
    productId: "p1",
    videos: [{ videoId: "target", productId: "p1", views: 1 }, { videoId: "other", productId: "p2", views: 2 }],
  }, { videos: [{ videoId: "unassigned", views: 3 }] }] } };
  const result = buildContentEvidenceAnalysis({ monitor, targetProductIds: ["p1"] });
  assert.equal(result.coverage.videos.rows, 1);
  assert.equal(result.coverage.scope.videos.outsideTarget, 1);
  assert.equal(result.coverage.scope.videos.missingProductId, 1);
  assert.ok(result.limitations.some(row => /缺少productId/.test(row)));
});
