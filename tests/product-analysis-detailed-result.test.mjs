import test from "node:test";
import assert from "node:assert/strict";
import {
  buildDetailedProductAnalysisResult,
  buildProductSpecificDecisionSupport,
  detectProductAnalysisFamily,
  renderDetailedProductAnalysisMarkdown,
} from "../automation/product-analysis-detailed-result.mjs";

const familyFixtures = [
  ["apparel", { productType: "女式运动两件套", productForm: ["短袖上衣＋高腰紧身裤"] }],
  ["beauty", { productType: "双头硅胶面膜刷", usageScenarios: ["面部护理"] }],
  ["home", { productType: "旋转拖把清洁桶", usageScenarios: ["地面清洁"] }],
  ["food", { productType: "冻干草莓零食", productForm: ["袋装食品"] }],
  ["fragrance", { productType: "女士香水", productForm: ["玻璃香水瓶"] }],
  ["tools", { productType: "六角套筒工具套装", usageScenarios: ["汽车维修"] }],
  ["pet", { productType: "宠物猫梳", usageScenarios: ["猫咪护理"] }],
];

test("品类路由至少区分七类商品，避免沿用其他商品的通用建议", () => {
  for (const [expected, definition] of familyFixtures) {
    assert.equal(detectProductAnalysisFamily(definition), expected, JSON.stringify(definition));
  }
});

function sportsFixture() {
  const monitor = {
    id: "pm-apparel-detail",
    market: "MY",
    scanPeriod: "recent7",
    productStatus: "pending_evaluation",
    monitoredProductIds: ["p1"],
    product: { name: "女式运动两件套", category: "运动服饰" },
    research: {
      details: [{
        productId: "p1",
        videos: [
          { productId: "p1", videoId: "v1", title: "运动套装上身实测", creator: "FitCreator", publishedAt: "2026-08-30", views: 125000, sales: 438, gmv: 8760, likes: 8200, comments: 312, shares: 205, videoUrl: "https://example.test/v1" },
          { productId: "p1", videoId: "v2", title: "尺码选择", creator: "SizeGuide", views: 22000, sales: 51, gmv: 1020, videoUrl: "https://example.test/v2" },
        ],
        creators: [{ productId: "p1", creatorId: "c1", nickname: "FitCreator", country: "MY", followers: 89000, sales: 620, gmv: 12400, videos: 12, lives: 3, profileUrl: "https://example.test/c1" }],
        lives: [
          { productId: "p1", creator: "FitCreator", startedAt: "2026-08-31 10:00:00", sales: 36, gmv: 720, viewers: 3100 },
          { productId: "p1", creator: "FitCreator", startedAt: "2026-08-30 10:00:00", sales: 22, gmv: 440, viewers: 1800 },
          { productId: "p1", creator: "AnotherCreator", startedAt: "2026-08-31 10:00:00", sales: 11, gmv: 220, viewers: 900 },
          { productId: "p1", title: "无稳定键直播A", sales: 2 },
          { productId: "p1", title: "无稳定键直播B", sales: 1 },
        ],
        reviews: [
          { productId: "p1", reviewedAt: "2026-08-31", rating: 5, content: "尺码合适" },
          { productId: "p1", reviewedAt: "2026-08-30", rating: 2, content: "尺码偏小" },
          { productId: "p1", reviewTime: "2026-08-29", user: "buyer-a", rating: 4, content: "面料柔软" },
          { productId: "p1", rating: 3, content: "无稳定账号与时间，但仍是独立评论" },
        ],
      }],
    },
  };
  const profile = { definition: {
    productType: "女式运动两件套",
    productForm: ["短袖运动上衣＋高腰紧身裤两件套"],
    coreFunction: "运动与健身训练穿着",
    usageScenarios: ["瑜伽", "健身训练"],
    targetUsers: ["女性"],
    specifications: ["2件套"],
    materials: [],
    problemsSolved: ["运动穿着与活动自由度"],
    essentialFeatures: ["短袖上衣", "高腰紧身裤"],
    misleadingKeywords: [],
    productStatus: "待评估",
    targetMarket: "马来西亚",
    currentPrice: "79",
    currency: "MYR",
    dataPeriod: "近7天",
    imageEvidence: { semanticVerified: false, searchBoundVerified: true },
  } };
  const marketAnalysis = {
    targetMarket: "马来西亚",
    collectedAt: "2026-09-01T00:00:00.000Z",
    targetCore: {
      productCount: 6, shopCount: 5, periodSales: 1240, cumulativeSales: 18300,
      activeProductCount: 5, activeProductRate: 5 / 6, productEfficiency: 206.67,
      shopEfficiency: 248, top1ProductConcentration: .38, top3ProductConcentration: .74,
      top1ShopConcentration: .42, relatedCreators: 311, relatedVideos: 744, relatedLives: 82,
      validation: { label: "单点强案例", evidenceLabel: "数据事实", summary: "马来西亚有6个A/B核心样本，其中5个在近7天有销量。" },
    },
    cleaning: {
      coreRule: "A/B进入正式分析，C/D/E仅作非核心参考。",
      classCounts: { A: 3, B: 8, C: 7, D: 2, E: 1 },
      targetClassCounts: { A: 2, B: 4, C: 2, D: 0, E: 0 },
      classificationPolicy: { A: "直接同款", B: "高度相似", C: "邻近替代", D: "弱相关", E: "无关" },
      excludedTopSellers: [],
    },
    structures: [{ structure: "运动服饰 > 运动套装", relationship: "同类结构", productCount: 6, shopCount: 5, targetProductCount: 6, targetPeriodSales: 1240, referenceProductCount: 5, referencePeriodSales: 2030 }],
    crossMarket: {
      formalMarkets: [
        { market: "马来西亚", productCount: 6, shopCount: 5, periodSales: 1240, cumulativeSales: 18300, productEfficiency: 25.30952380952381, top1ProductConcentration: .38 },
        { market: "菲律宾", productCount: 5, shopCount: 4, periodSales: 2030, cumulativeSales: 22900, productEfficiency: 406, top1ProductConcentration: .46 },
      ],
      strongestReferenceMarket: { market: "菲律宾", productCount: 5, shopCount: 4, periodSales: 2030 },
      rule: "不同币种不直接汇总金额。",
    },
    priceAnalysis: {
      targetPrices: [{ currency: "MYR", sampleSize: 6, min: 39, q25: 59.123456, median: 79, q75: 99, max: 129 }],
      referencePrices: [{ currency: "PHP", sampleSize: 5, min: 399, q25: 499, median: 599, q75: 699, max: 899 }],
      referenceMarket: "菲律宾",
      archivePriceComparison: { reason: "档案价格与马来西亚样本同为MYR，可作位置对照。" },
    },
    judgment: {
      worthDoing: "可进入低成本条件式验证，不建议直接重仓",
      opportunities: ["目标市场已有多店成交且非单一商品完全垄断"],
      risks: ["尚未补齐成本与退款数据"],
    },
  };
  const candidates = [
    { id: "p1", title: "女式运动两件套基础款", market: "马来西亚", currency: "MYR", priceValue: 79, sales7d: 620, shop: "Fit Shop A", category: "运动服饰 > 运动套装", listedAt: "2026-08-20", relatedCreators: 31, relatedVideos: 74, relatedLives: 8 },
    { id: "p2", title: "女式运动两件套修身款", market: "马来西亚", currency: "MYR", priceValue: 89, sales7d: 260, shop: "Fit Shop B", category: "运动服饰 > 运动套装", listedAt: "2026-07-12", relatedCreators: 18, relatedVideos: 48, relatedLives: 5 },
    { id: "p3", title: "女式瑜伽运动套装", market: "马来西亚", currency: "MYR", priceValue: 69, sales7d: 170, shop: "Fit Shop C", category: "运动服饰 > 瑜伽套装", listedAt: "2026-05-03", relatedCreators: 12, relatedVideos: 35, relatedLives: 3 },
    { id: "p4", title: "女式运动上衣长裤套装", market: "马来西亚", currency: "MYR", priceValue: 99, sales7d: 100, shop: "Fit Shop D", category: "运动服饰 > 运动套装", listedAt: "2026-03-18", relatedCreators: 8, relatedVideos: 21, relatedLives: 2 },
    { id: "p5", title: "女式健身训练两件套", market: "马来西亚", currency: "MYR", priceValue: 59, sales7d: 60, shop: "Fit Shop E", category: "运动服饰 > 健身套装", listedAt: "2025-11-01", relatedCreators: 5, relatedVideos: 14, relatedLives: 1 },
    { id: "p6", title: "女式基础运动套装", market: "马来西亚", currency: "MYR", priceValue: 49, sales7d: 30, shop: "Fit Shop F", category: "运动服饰 > 运动套装", listedAt: "2025-05-01", relatedCreators: 3, relatedVideos: 7, relatedLives: 0 },
  ];
  monitor.candidateProducts = candidates;
  const classifications = candidates.map((row, index) => ({ productId: row.id, classification: index < 2 ? "A" : "B", includedInCore: true }));
  const support = buildProductSpecificDecisionSupport({ monitor, profile, marketAnalysis });
  Object.assign(marketAnalysis, {
    productFamily: support.family,
    productFamilyLabel: support.playbookLabel,
    skuRecommendations: support.skuRecommendations,
    competitiveness: support.competitiveness,
    contentDirections: support.contentDirections,
    validationPlan: support.validationPlan,
  });
  return { monitor, profile, marketAnalysis, candidates, classifications };
}

test("13节结果直接输出商品专属事实、判断、动作和证据限制", () => {
  const fixture = sportsFixture();
  const result = buildDetailedProductAnalysisResult({
    ...fixture,
    dataGaps: [{ field: "成本与贡献利润", status: "未采集", impact: "不能形成正式Go/No-Go", priority: "P0", method: "补充成本表", frequency: "成本变化时" }],
  });
  assert.equal(result.mode, "final_analysis_result");
  assert.equal(result.resultVersion, "product-analysis-detailed-result.v3");
  assert.equal(result.productFamily, "apparel");
  assert.equal(result.sections.length, 13);
  assert.deepEqual(result.sections.map(section => section.number), Array.from({ length: 13 }, (_, index) => index + 1));
  assert.ok(result.sections.every(section => section.summary && Array.isArray(section.facts) && Array.isArray(section.judgments) && Array.isArray(section.actions) && typeof section.evidenceLimit === "string"));

  const skuText = JSON.stringify(result.sectionMap.sku);
  assert.match(skuText, /尺码|颜色|面料/);
  assert.doesNotMatch(skuText, /双件分色装|多件囤货|握持|安装|清洁维护/);

  const contentText = JSON.stringify(result.sectionMap.content);
  assert.match(contentText, /纳入 2 条去重视频明细/);
  assert.match(contentText, /直播销量合计 72/);
  assert.match(contentText, /平均 3\.5 分/);
  assert.match(contentText, /粉丝量与达人销量/);
  assert.match(contentText, /按productId对齐商品周期销量/);
  assert.doesNotMatch(contentText, /内容(?:直接)?导致销量|视频驱动销量/);
  assert.deepEqual(result.contentEvidenceAnalysis.targetProductIds, ["p1"]);
  assert.equal(result.contentEvidenceAnalysis.coverage.videos.rows, 2);
  assert.equal(result.contentEvidenceAnalysis.coverage.lives.rows, 5);

  assert.equal(result.sectionMap["conclusion-first"].summary, result.analysisInsights.overallDecision.verdict);
  assert.equal(result.sectionMap["worth-doing"].summary, result.analysisInsights.overallDecision.verdict);
  assert.match(JSON.stringify(result.sectionMap["core-market"]), /去TOP1后剩余销量/);
  assert.match(JSON.stringify(result.sectionMap.price), /价格与销量/);
  assert.match(JSON.stringify(result.sectionMap["product-structure"]), /上架年龄与销量/);
  assert.doesNotMatch(JSON.stringify(result.sectionMap["conclusion-first"]), /可进入低成本条件式验证，不建议直接重仓/);

  const recognitionText = JSON.stringify(result.sectionMap["product-recognition"]);
  assert.match(recognitionText, /商品状态：待评估；数据周期：近7天/);
  assert.doesNotMatch(recognitionText, /pending_evaluation|recent7/);

  const crossMarketRow = result.sectionMap["cross-market"].tables[0].rows.find(row => row.市场 === "马来西亚");
  const targetPriceRow = result.sectionMap.price.tables[0].rows.find(row => row.市场 === "马来西亚");
  assert.equal(crossMarketRow.商品效率, 25.31);
  assert.equal(targetPriceRow.Q25, 59.12);

  const markdown = renderDetailedProductAnalysisMarkdown(result, { source: "既有官方XLSX", batchId: "batch-1" });
  assert.match(markdown, /^# 马来西亚 TikTok Shop 市场分析｜女式运动两件套/m);
  assert.match(markdown, /## 1\. 本次商品识别/);
  assert.match(markdown, /## 13\. 当前缺失的数据与下一步/);
  assert.match(markdown, /复用已归档官方XLSX|same archived XLSX inputs rebuild analysis without export/);
});

test("内容分析只纳入已监控且属于A/B的商品，不把其他详情当作零值或正式证据", () => {
  const fixture = sportsFixture();
  fixture.monitor.monitoredProductIds = ["p1", "p2"];
  fixture.classifications = fixture.classifications.map(row => row.productId === "p2" ? { ...row, classification: "C", includedInCore: false } : row);
  fixture.monitor.research.details.push({ productId: "p2", videos: [{ productId: "p2", videoId: "outside", views: 999999, sales: 9999 }] });
  const result = buildDetailedProductAnalysisResult(fixture);
  assert.deepEqual(result.contentEvidenceAnalysis.targetProductIds, ["p1"]);
  assert.equal(result.contentEvidenceAnalysis.coverage.videos.rows, 2);
  assert.equal(result.contentEvidenceAnalysis.coverage.scope.videos.outsideTarget, 1);
  assert.match(result.contentEvidenceAnalysis.limitations.join(" "), /非目标商品明细/);
});
