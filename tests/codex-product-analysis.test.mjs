import test from "node:test";
import assert from "node:assert/strict";
import {
  CODEX_PRODUCT_ANALYSIS_PROMPT_ID,
  CODEX_PRODUCT_ANALYSIS_PROMPT_VERSION,
  CODEX_PRODUCT_ANALYSIS_SCHEMA,
  CODEX_PRODUCT_ANALYSIS_SECTIONS,
  buildCodexProductAnalysisInput,
  buildCodexProductAnalysisRequest,
  buildCodexProductAnalysisSeed,
  buildCodexTemplateAnalysis,
  codexProductAnalysisInputFingerprint,
  getCodexProductAnalysisPrompt,
  validateCodexProductAnalysis,
} from "../automation/codex-product-analysis.mjs";

const monitor = () => ({
  id: "pm_codex_analysis_test", market: "MY", scanMarket: "GLOBAL", scanPeriod: "recent7", productStatus: "pending_evaluation",
  product: {
    name: "双头硅胶面膜刷", imageUrl: "data:image/png;base64,current-product", imageFingerprint: "image-fingerprint-1",
    category: "美妆个护", description: "一端涂抹，一端清洁", plannedPrice: "9.90", currency: "MYR",
  },
  imageSearch: { inputFingerprint: "image-search-1" },
  imageRecognition: { status: "verified", imageFingerprint: "image-fingerprint-1", productType: "双头硅胶刷", coreFunction: "涂抹和清洁", confidence: "medium" },
  sourceMeta: { verifiedOfficialProductExport: {
    schemaVersion: "verified-official-product-export.v1", status: "verified", provider: "zhenghe",
    sourceType: "zhenghe_product_search_workbook", collectionMode: "zhenghe_workbook_export", fileHash: "a".repeat(64),
    sourceFile: "/tmp/products.xlsx", sourceFiles: ["/tmp/products.xlsx"],
    rowCount: 2, productCount: 2, collectedAt: "2026-09-02T08:00:00.000Z",
    files: [{ sourceFile: "/tmp/products.xlsx", fileName: "products.xlsx", fileHash: "a".repeat(64), rowCount: 2, productCount: 2 }],
  } },
  monitoredProductIds: ["p2", "p1"], monitoredShopIds: ["s1"],
  candidateProducts: [
    { id: "p1", title: "Silicone facial mask brush", market: "马来西亚", shop: "A", priceValue: 9.9, sales: 20 },
    { id: "p2", title: "2 in 1 facial brush", market: "菲律宾", shop: "B", priceValue: 12.9, sales: 10 },
  ],
});

const evidenceDraft = () => ({
  resultVersion: "product-analysis-detailed-result.v3", analysisMethod: "cross_field_evidence_analysis_with_content_row_alignment",
  productType: "双头硅胶面膜刷", targetMarket: "马来西亚",
  analysisInsights: { overallDecision: { verdict: "规则证据草稿，不是最终结论" }, metrics: { rawProducts: 2 } },
  sections: [{ id: "evidence", summary: "规则证据，不是最终分析" }],
});

function validAnalysis(current, draft, overrides = {}) {
  const prompt = getCodexProductAnalysisPrompt();
  const refs = buildCodexProductAnalysisInput(current, draft).evidenceIndex;
  assert.ok(refs["archive.product.name"]);
  assert.ok(refs["archive.market"]);
  assert.ok(refs["officialProduct.p1.title"]);
  const evidence = ["archive.product.name", "archive.market", "officialProduct.p1.title"];
  return {
    schemaVersion: CODEX_PRODUCT_ANALYSIS_SCHEMA,
    status: "completed",
    author: "chatgpt-web",
    monitorId: current.id,
    promptId: prompt.promptId,
    promptVersion: prompt.promptVersion,
    promptHash: prompt.promptHash,
    inputFingerprint: codexProductAnalysisInputFingerprint(current, draft),
    generatedAt: "2026-09-02T08:00:00.000Z",
    target_product: "双头硅胶面膜刷",
    target_market: "MY",
    my_price: "MYR 9.90",
    product_identification: {
      structure: "双头结构", core_function: "涂抹和清洁", usage_scenario: "面膜护理", uncertainty: "图片语义仅为中等置信度", evidence,
    },
    market_status: {
      status: "🟡 海外已验证，本地待验证", conclusion: "当前本地样本不足，海外存在同结构参考。", confidence: "medium", evidence,
    },
    current_decision: {
      status: "🟡 小规模测试", reason: "仅进入测试准备，不扩大投入。", confidence: "medium", evidence,
    },
    operation_stage: {
      current_stage: "测试准备", next_stage: "小规模测试", stage_reason: "先补齐经营数据和本地同款核验。",
      entry_requirements: ["确认采购成本", "确认本地直接同款"], evidence,
    },
    market_overview: {
      raw_products: 2, direct_competitors: 1, similar_competitors: 1, valid_competitors: 2, valid_stores: 2,
      sales: 30, top1_share: null, top3_share: null,
      decision_metrics: [
        { label: "目标市场直接同款", value: 1, scope: "当前官网 XLSX", evidence: ["officialProduct.p1.title"] },
        { label: "有效店铺", value: 2, scope: "当前官网 XLSX 去重", evidence },
      ],
    },
    competitor_cleaning: [
      { product_id: "p1", product: "Silicone facial mask brush", store: "A", market: "马来西亚", relevance: "A", reason: "结构和用途一致", evidence: ["officialProduct.p1.title"] },
      { product_id: "p2", product: "2 in 1 facial brush", store: "B", market: "菲律宾", relevance: "B", reason: "需求一致但结构待核查", evidence: ["officialProduct.p2.title"] },
    ],
    priority_competitors: [
      { product_id: "p1", product: "Silicone facial mask brush", store: "A", market: "马来西亚", relevance: "A", core_metrics: { sales: 20 }, reason_to_watch: "本地同结构参考", what_to_check: ["SKU", "售价", "商品页"], evidence: ["officialProduct.p1.title", "officialProduct.p1.sales"] },
    ],
    difference_question: { question: "", products_to_compare: [], dimensions_to_check: [], evidence: [] },
    price_analysis: {
      status: "🟡 仅可辅助参考", my_price: "MYR 9.90", direct_competitor_count: 1, price_min: "MYR 9.90",
      price_median: "MYR 9.90", price_max: "MYR 9.90", main_price_band: null, price_position: "样本不足",
      confidence: "low", conclusion: "只有一个直接同款，不能形成可靠价格带。", evidence: ["officialProduct.p1.priceValue"],
    },
    content_signal: {
      status: "数据不足，暂无法判断", conclusion: "当前只具有关联数量，不能证明成交来源。", evidence: ["officialProduct.p1.title"],
    },
    cross_country_signal: {
      leading_market: "菲律宾", direct_competitors: 1, stores: 1, sales: 10, top1_share: null, top3_share: null,
      creators: null, videos: null, lives: null, conclusion: "菲律宾仅有一个参考商品，属于单品验证。",
      limitations: ["样本只有一个商品"], what_to_learn: ["核查 SKU 和商品页"], evidence: ["officialProduct.p2.market", "officialProduct.p2.sales"],
    },
    opportunities: [{ conclusion: "已找到一个本地同结构参考。", evidence: ["officialProduct.p1.title"] }],
    risks: [{ conclusion: "本地直接同款样本不足，不能判断市场已验证。", evidence: ["officialProduct.p1.title"] }],
    data_gaps: [{ missing_data: "采购成本", impact: "无法进入正式测试", next_action: "补录采购成本" }],
    data_quality_warning: [],
    business_action: {
      priority: "P0", action: "建立小规模测试准备任务", current_stage: "测试准备", next_stage: "小规模测试",
      reason: "当前证据只支持准备，不能扩大投入。", required_inputs: ["采购成本"], entry_requirements: ["确认本地同款"],
      handoff_module: "测品策略", evidence,
    },
    intelligence_actions: [{
      priority: "P1", action: "核查本地直接同款", target: "马来西亚商品 p1", reason: "价格带和本地验证均依赖该结构确认。",
      check: ["结构", "SKU", "售价"], expected_output: "更新直接同款分类", next_decision: "重新判断本地验证和价格参考", evidence: ["officialProduct.p1.title"],
    }],
    ...overrides,
  };
}

test("新提示词具有固定身份，request 同时提供提示词、输入和指纹", () => {
  const current = monitor(), draft = evidenceDraft();
  const prompt = getCodexProductAnalysisPrompt();
  assert.equal(prompt.promptId, CODEX_PRODUCT_ANALYSIS_PROMPT_ID);
  assert.equal(prompt.promptVersion, CODEX_PRODUCT_ANALYSIS_PROMPT_VERSION);
  assert.match(prompt.sourceHash, /^[a-f\d]{64}$/);
  assert.match(prompt.promptHash, /^[a-f\d]{64}$/);
  assert.match(prompt.content, /运营在30秒内回答/);
  assert.equal(prompt.prompt, prompt.content);
  assert.equal(prompt.promptHash, prompt.sourceHash);
  const request = buildCodexProductAnalysisRequest(current, draft);
  assert.equal(request.schemaVersion, "codex-product-overview-analysis-request.v2");
  assert.equal(request.promptHash, prompt.promptHash);
  assert.equal(request.inputFingerprint, codexProductAnalysisInputFingerprint(current, draft));
  assert.equal(request.input.promptHash, prompt.promptHash);
  assert.deepEqual(request.sourceFiles, ["/tmp/products.xlsx"]);
  assert.equal(request.outputSeed.competitor_cleaning.length, 2);
  assert.deepEqual(request.outputSeed.competitor_cleaning.map(row => row.product_id), ["p1", "p2"]);
  assert.ok(request.outputSeed.competitor_cleaning.every(row => row.relevance === "pending"));
  assert.ok(request.outputSeed.competitor_cleaning.flatMap(row => row.evidence).every(ref => request.input.evidenceIndex[ref]));
  assert.deepEqual(buildCodexProductAnalysisSeed(current, draft), request.outputSeed);
});

test("有效 v2 结果成为唯一最终结果，并派生7个前台模块", () => {
  const current = monitor(), draft = evidenceDraft();
  current.codexAnalysis = validAnalysis(current, draft);
  const template = buildCodexTemplateAnalysis({ monitor: current, evidenceDraft: draft, base: { schemaVersion: "product-analysis-template.v1" } });
  assert.equal(template.status, "completed");
  assert.equal(template.author, "chatgpt-web");
  assert.equal(template.mode, "chatgpt_web_final_analysis");
  assert.equal(template.current_decision.status, "🟡 小规模测试");
  assert.equal(template.operation_stage.current_stage, "测试准备");
  assert.equal(template.sections.length, CODEX_PRODUCT_ANALYSIS_SECTIONS.length);
  assert.equal(template.sectionMap["decision-dashboard"].title, "当前判断");
  assert.equal(template.sectionMap["conclusion-first"], template.sectionMap["decision-dashboard"]);
  assert.equal(template.evidenceDraft.notFinal, true);
  assert.notDeepEqual(template.sections, template.evidenceDraft.sections);
});

test("网页 GPT 按提示词示例直接输出时无需旧页面附加字段即可回填", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  delete analysis.product_identification.evidence;
  delete analysis.operation_stage.evidence;
  delete analysis.market_overview.decision_metrics;
  delete analysis.priority_competitors[0].product_id;
  delete analysis.priority_competitors[0].evidence;
  delete analysis.difference_question.evidence;
  delete analysis.price_analysis.evidence;
  delete analysis.cross_country_signal.evidence;
  delete analysis.business_action.evidence;
  delete analysis.intelligence_actions[0].evidence;
  analysis.opportunities = ["已找到一个本地同结构参考。"];
  analysis.risks = ["本地直接同款样本不足，不能判断市场已验证。"];
  const result = validateCodexProductAnalysis(current, analysis, draft);
  assert.equal(result.status, "completed", result.errors.join("；"));
  assert.equal(result.analysis.market_overview.decision_metrics.length, 0);
  assert.equal(result.analysis.priority_competitors[0].product_id, "");
  assert.equal(result.analysis.opportunities[0].conclusion, analysis.opportunities[0]);
  assert.equal(result.analysis.sections.length, 7);
});

test("输入只接纳已校验官网导出，并为事实建立可引用 evidenceIndex", () => {
  const current = monitor(), draft = evidenceDraft();
  let input = buildCodexProductAnalysisInput(current, draft);
  assert.equal(input.officialProductFacts.length, 2);
  assert.equal(input.verifiedOfficialXlsx.provider, "zhenghe");
  assert.equal(input.evidenceIndex["officialProduct.p1.sales"].value, 20);

  current.sourceMeta.verifiedOfficialProductExport.collectionMode = "dom_snapshot";
  input = buildCodexProductAnalysisInput(current, draft);
  assert.equal(input.verifiedOfficialXlsx, null);
  assert.deepEqual(input.officialProductFacts, []);
  assert.ok(input.dataGaps.includes("缺少已校验官网商品 XLSX"));
});

test("已校验的郑和历史官方导出包也可作为商品总览事实输入", () => {
  const current = monitor(), draft = evidenceDraft();
  current.sourceMeta.verifiedOfficialProductExport.sourceType = "zhenghe_official_export_package";
  current.sourceMeta.verifiedOfficialProductExport.collectionMode = "zhenghe_workbook_export_package";
  current.sourceMeta.verifiedOfficialProductExport.rowCount = 7993;
  current.sourceMeta.verifiedOfficialProductExport.productCount = 7993;
  const input = buildCodexProductAnalysisInput(current, draft);
  assert.equal(input.verifiedOfficialXlsx.sourceType, "zhenghe_official_export_package");
  assert.equal(input.verifiedOfficialXlsx.collectionMode, "zhenghe_workbook_export_package");
  assert.equal(input.verifiedOfficialXlsx.rowCount, 7993);
  assert.equal(input.officialProductFacts.length, 2);
});

test("建档、原图、官网XLSX、提示词身份或确定性计算变化后旧分析失效", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  current.product.description = "商品结构描述已变化";
  let result = validateCodexProductAnalysis(current, analysis, draft);
  assert.equal(result.status, "awaiting_ai");
  assert.match(result.errors.join("；"), /inputFingerprint 已失效/);

  const original = monitor(), changedDraft = evidenceDraft();
  changedDraft.analysisInsights.metrics.rawProducts = 3;
  result = validateCodexProductAnalysis(original, analysis, changedDraft);
  assert.equal(result.status, "awaiting_ai");
  assert.match(result.errors.join("；"), /inputFingerprint 已失效/);

  result = validateCodexProductAnalysis(original, { ...analysis, promptHash: "b".repeat(64) }, draft);
  assert.match(result.errors.join("；"), /promptHash 已失效/);
});

test("旧 v1、错作者、错商品和缺少固定字段均拒绝", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  delete analysis.current_decision;
  const result = validateCodexProductAnalysis(current, {
    ...analysis, schemaVersion: "codex-product-analysis.v1", author: "deterministic-rule-engine", monitorId: "pm_other",
  }, draft);
  assert.equal(result.status, "awaiting_ai");
  assert.equal(result.author, null);
  assert.match(result.errors.join("；"), /旧 v1 结果不再接受/);
  assert.match(result.errors.join("；"), /author 必须为 chatgpt-web/);
  assert.match(result.errors.join("；"), /monitorId 与商品档案不一致/);
  assert.match(result.errors.join("；"), /current_decision 必须是对象/);
});

test("竞品清洗必须覆盖全部官网商品且 evidence 必须真实存在", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  analysis.competitor_cleaning = analysis.competitor_cleaning.slice(0, 1);
  analysis.market_status.evidence = ["不存在的证据"];
  const result = validateCodexProductAnalysis(current, analysis, draft);
  assert.equal(result.status, "awaiting_ai");
  assert.match(result.errors.join("；"), /未覆盖全部官网 XLSX 商品/);
  assert.match(result.errors.join("；"), /不存在的证据/);
});

test("固定枚举、前台数量上限和 P0-P2 行动闭环由门禁强制执行", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  analysis.market_status.status = "蓝海";
  analysis.market_overview.decision_metrics = Array.from({ length: 7 }, (_, index) => ({
    label: `指标${index}`, value: index, scope: "当前官网 XLSX", evidence: ["archive.market"],
  }));
  analysis.priority_competitors = Array.from({ length: 4 }, () => analysis.priority_competitors[0]);
  analysis.business_action.priority = "P1";
  analysis.intelligence_actions[0].priority = "P0";
  const result = validateCodexProductAnalysis(current, analysis, draft);
  assert.equal(result.status, "awaiting_ai");
  assert.match(result.errors.join("；"), /market_status.status 枚举值无效/);
  assert.match(result.errors.join("；"), /decision_metrics 最多 6 项/);
  assert.match(result.errors.join("；"), /priority_competitors 最多 3 项/);
  assert.match(result.errors.join("；"), /business_action.priority 必须为 P0/);
  assert.match(result.errors.join("；"), /intelligence_actions\[0\].priority 必须为 P1/);
});

test("先补数据必须映射待补数据，禁用无依据经营表达", () => {
  const current = monitor(), draft = evidenceDraft(), analysis = validAnalysis(current, draft);
  analysis.current_decision.status = "⚪ 先补数据";
  analysis.market_status.conclusion = "这是蓝海，消费者喜欢。";
  const result = validateCodexProductAnalysis(current, analysis, draft);
  assert.equal(result.status, "awaiting_ai");
  assert.match(result.errors.join("；"), /“先补数据”必须映射到“待补数据”阶段/);
  assert.match(result.errors.join("；"), /无依据禁用表达：蓝海/);
  assert.match(result.errors.join("；"), /无依据禁用表达：消费者喜欢/);
});
