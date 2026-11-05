import test from "node:test";
import assert from "node:assert/strict";
import { buildProductAnalysisInsights } from "../automation/product-analysis-insight-engine.mjs";

const classification = candidates => candidates.map(row => ({ productId: row.id, classification: "A", includedInCore: true }));

function malaysiaFixture() {
  const candidates = [
    ["my-1", 10, 900, "MY Shop A", 10, 12, "2026-08-20"],
    ["my-2", 20, 700, "MY Shop B", 9, 10, "2026-07-15"],
    ["my-3", 30, 500, "MY Shop C", 8, 8, "2026-06-01"],
    ["my-4", 40, 300, "MY Shop D", 5, 6, "2026-03-01"],
    ["my-5", 50, 150, "MY Shop E", 3, 4, "2025-10-01"],
    ["my-6", 60, 50, "MY Shop F", 1, 2, "2025-01-01"],
    ["my-7", 70, 40, "MY Shop G", 7, 9, "2024-12-01"],
    ["my-8", 80, 30, "MY Shop H", 6, 7, "2024-10-01"],
    ["my-9", 90, 20, "MY Shop I", 4, 5, "2024-08-01"],
    ["my-10", 100, 10, "MY Shop J", 2, 3, "2024-06-01"],
  ].map(([id, priceValue, sales7d, shop, relatedCreators, relatedVideos, listedAt], index) => ({
    id, title: `Silicone facial brush ${index + 1}`, market: "马来西亚", currency: "MYR", priceValue, priceRaw: `RM${priceValue}`,
    sales7d, shop, relatedCreators, relatedVideos, relatedLives: index, listedAt,
    category: index < 5 ? "美妆个护 > 美容护肤 > 面部护理工具" : "美妆个护 > 洗浴与身体护理 > 清洁刷",
  }));
  return { monitor: { id: "pm-my-brush", market: "MY", product: { name: "双头硅胶面膜刷" } }, profile: { definition: { targetMarket: "马来西亚" } }, marketAnalysis: { targetMarket: "马来西亚", collectedAt: "2026-09-01T00:00:00.000Z" }, candidates, classifications: classification(candidates) };
}

test("真实风格样本计算相关性、价格分位效率、头部依赖和行动阈值", () => {
  const result = buildProductAnalysisInsights(malaysiaFixture());
  const price = result.findings.find(row => row.id === "price-sales-MYR");
  assert.equal(price.status, "calculated");
  assert.equal(price.evidence[0].spearman.value, -1);
  assert.equal(price.evidence[0].bands.length, 3);
  assert.match(price.interpretation, /高价商品销量偏低/);
  const top1 = result.findings.find(row => row.id === "target-top1-dependence");
  assert.equal(top1.evidence[0].residualSales, 1800);
  assert.equal(top1.evidence[0].activeIndependentShopCount, 10);
  assert.equal(top1.evidence[0].top3Share, 0.778);
  assert.equal(top1.evidence[0].hhi, 0.2288);
  assert.equal(top1.evidence[0].effectiveCompetitorCount, 4.37);
  assert.equal(top1.evidence[0].multiPointValidated, true);
  assert.match(top1.threshold, /独立活跃店铺≥3/);
  assert.equal(result.overallDecision.actions.some(row => row.trigger.includes("下一次同周期采集")), true);
  assert.equal(result.overallDecision.hardGates.find(row => row.id === "cost-and-profit").passed, false);
  assert.equal(result.overallDecision.formalGoEligible, false);
  assert.equal(result.overallDecision.evidenceScore, 100);
  assert.equal(result.mode, "statistical_rule_analysis");
});

test("样本不足时明确不可判断而不是生成相关结论", () => {
  const fixture = malaysiaFixture();
  fixture.candidates = fixture.candidates.slice(0, 3);
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  const price = result.findings.find(row => row.id === "price-sales-MYR");
  assert.equal(price.status, "sample_insufficient");
  assert.equal(price.evidence[0].spearman.value, null);
  assert.match(price.fact, /不可判断/);
  assert.equal(result.overallDecision.verdict, "只建议低预算验证");
  assert.equal(result.overallDecision.confidence, "低");
});

test("目标市场覆盖率只用目标行作分母与分子，不混入参考市场", () => {
  const fixture = malaysiaFixture();
  const references = Array.from({ length: 20 }, (_, index) => ({
    id: `us-${index}`,
    title: `US reference ${index}`,
    market: "美国",
    sales7d: index + 1,
    relatedCreators: index + 10,
    relatedVideos: index + 20,
    priceValue: index + 5,
    shop: `US Shop ${index}`,
  }));
  fixture.candidates = fixture.candidates.slice(0, 6).concat(references);
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  assert.equal(result.coverage.creators.collected, 6);
  assert.equal(result.coverage.creators.total, 6);
  assert.equal(result.targetCoverage.videos.collected, 6);
  assert.equal(result.coreCoverage.creators.collected, 26);
  assert.match(result.findings.find(row => row.id === "creator-sales").fact, /6\/6/);
  assert.doesNotMatch(result.findings.find(row => row.id === "creator-sales").fact, /26\/6/);
});

test("8到9个成对样本可以计算但不报告强关系，10个才允许报告", () => {
  const fixture = malaysiaFixture();
  fixture.candidates = fixture.candidates.slice(0, 9);
  fixture.classifications = classification(fixture.candidates);
  const nine = buildProductAnalysisInsights(fixture).findings.find(row => row.id === "price-sales-MYR");
  assert.equal(nine.status, "calculated");
  assert.equal(nine.evidence[0].spearman.strongEligible, false);
  assert.match(nine.fact, /不报告“强关系”/);
  assert.doesNotMatch(nine.interpretation, /高价商品销量偏低/);

  const ten = buildProductAnalysisInsights(malaysiaFixture()).findings.find(row => row.id === "price-sales-MYR");
  assert.equal(ten.evidence[0].spearman.strongEligible, true);
  assert.match(ten.fact, /较强负向/);
});

test("少于8个成对样本的年龄、达人、视频关系均不可判断", () => {
  const fixture = malaysiaFixture();
  fixture.candidates = fixture.candidates.slice(0, 7);
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  for (const id of ["listing-age-sales", "creator-sales", "video-sales"]) {
    const row = result.findings.find(item => item.id === id);
    assert.equal(row.status, "sample_insufficient");
    assert.match(row.fact, /至少需要 8 个/);
  }
});

test("多点验证同时要求3家活跃独立店铺和去TOP1至少30%", () => {
  const fixture = malaysiaFixture();
  fixture.candidates = fixture.candidates.map((row, index) => ({
    ...row,
    shop: index === 0 ? "Head Shop" : index < 5 ? "Second Shop" : "Third Shop",
    sales7d: index === 0 ? 950 : 5,
  }));
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  const target = result.findings.find(row => row.id === "target-top1-dependence");
  assert.equal(target.evidence[0].activeIndependentShopCount, 3);
  assert.equal(target.evidence[0].multiPointValidated, false);
  assert.ok(target.evidence[0].residualShare < .3);
  assert.match(target.interpretation, /不能称为多点验证/);
  assert.equal(result.overallDecision.hardGates.find(row => row.id === "multi-point-demand").passed, false);

  const onlyTwoShops = malaysiaFixture();
  onlyTwoShops.candidates = onlyTwoShops.candidates.map((row, index) => ({ ...row, shop: index % 2 ? "Shop A" : "Shop B", sales7d: 100 - index }));
  onlyTwoShops.classifications = classification(onlyTwoShops.candidates);
  const twoShopResult = buildProductAnalysisInsights(onlyTwoShops);
  assert.equal(twoShopResult.concentration.target.activeIndependentShopCount, 2);
  assert.ok(twoShopResult.concentration.target.residualShare >= .3);
  assert.equal(twoShopResult.findings.find(row => row.id === "target-top1-dependence").evidence[0].multiPointValidated, false);
});

test("A-only与A+B结论翻转时明确标记脆弱", () => {
  const fixture = malaysiaFixture();
  fixture.classifications = fixture.candidates.map((row, index) => ({ productId: row.id, classification: index === 0 ? "A" : "B", includedInCore: true }));
  const result = buildProductAnalysisInsights(fixture);
  const sensitivity = result.findings.find(row => row.id === "scope-and-top1-sensitivity");
  assert.equal(result.sensitivity.scopeConclusionFlipped, true);
  assert.equal(result.sensitivity.fragile, true);
  assert.match(sensitivity.interpretation, /结论翻转/);
  assert.match(sensitivity.interpretation, /脆弱/);
  assert.equal(result.overallDecision.hardGates.find(row => row.id === "sensitivity-stable").passed, false);
});

test("含TOP1与去TOP1结论翻转时明确标记脆弱", () => {
  const fixture = malaysiaFixture();
  fixture.candidates = fixture.candidates.map((row, index) => ({
    ...row,
    shop: index === 0 ? "Shop A" : index === 1 ? "Shop B" : index === 2 ? "Shop C" : `Inactive ${index}`,
    sales7d: index === 0 ? 40 : index === 1 || index === 2 ? 30 : 0,
  }));
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  assert.equal(result.sensitivity.aPlusBLevel, "multi_point");
  assert.equal(result.sensitivity.withoutTop1Level, "limited");
  assert.equal(result.sensitivity.top1ConclusionFlipped, true);
  assert.equal(result.sensitivity.fragile, true);
  assert.match(result.findings.find(row => row.id === "scope-and-top1-sensitivity").interpretation, /结论翻转/);
});

test("GLOBAL目标的所有洞察最高为低置信度且不能正式Go", () => {
  const fixture = malaysiaFixture();
  fixture.monitor.market = "GLOBAL";
  fixture.profile.definition.targetMarket = "GLOBAL";
  fixture.marketAnalysis.targetMarket = "GLOBAL";
  fixture.monitor.costModel = { contributionProfit: 5 };
  const result = buildProductAnalysisInsights(fixture);
  assert.equal(result.overallDecision.confidence, "低");
  assert.equal(result.overallDecision.formalGoEligible, false);
  assert.equal(result.overallDecision.hardGates.find(row => row.id === "target-market-specified").passed, false);
  assert.equal(result.findings.every(row => row.confidence === "低"), true);
  assert.match(result.overallDecision.verdict, /全球扫描/);
});

test("不同币种市场只比较数量效率和成熟度，不比较价格或GMV", () => {
  const fixture = malaysiaFixture();
  const references = [
    { id: "us-1", title: "Facial brush US 1", market: "美国", currency: "USD", priceValue: 9, gmv7dValue: 9000, sales7d: 100, shop: "US A", category: "美妆个护 > 面部护理工具" },
    { id: "us-2", title: "Facial brush US 2", market: "美国", currency: "USD", priceValue: 11, gmv7dValue: 5500, sales7d: 50, shop: "US B", category: "美妆个护 > 面部护理工具" },
    { id: "us-3", title: "Facial brush US 3", market: "美国", currency: "USD", priceValue: 15, gmv7dValue: 1500, sales7d: 10, shop: "US C", category: "美妆个护 > 面部护理工具" },
  ];
  fixture.candidates.push(...references);
  fixture.classifications = classification(fixture.candidates);
  const result = buildProductAnalysisInsights(fixture);
  const cross = result.findings.find(row => row.id === "cross-market-efficiency");
  assert.equal(cross.evidence[0].monetaryComparison, "disabled");
  assert.match(cross.threshold, /不跨币种比较价格或GMV/);
  assert.equal("gmv" in cross.evidence[0].target, false);
  assert.equal("price" in cross.evidence[0].reference, false);
});

test("缺失字段保持未采集并不给零值或伪相关", () => {
  const candidates = [
    { id: "a", title: "Unknown product A", market: "马来西亚" },
    { id: "b", title: "Unknown product B", market: "马来西亚" },
  ];
  const result = buildProductAnalysisInsights({ monitor: { market: "MY" }, profile: {}, marketAnalysis: {}, candidates, classifications: classification(candidates) });
  assert.equal(result.coverage.sales.collected, 0);
  assert.equal(result.coverage.price.collected, 0);
  assert.equal(result.coverage.listedAt.collected, 0);
  assert.equal(result.findings.find(row => row.id === "target-top1-dependence").status, "not_collected");
  assert.equal(result.findings.find(row => row.id === "price-sales-relationship").status, "not_collected");
  assert.match(result.findings.find(row => row.id === "listing-age-sales").fact, /collectedAt 未采集/);
  assert.doesNotMatch(JSON.stringify(result), /"periodSales":0/);
});
