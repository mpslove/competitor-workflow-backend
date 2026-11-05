import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const CODEX_PRODUCT_ANALYSIS_SCHEMA = "codex-product-overview-analysis.v2";
export const CODEX_PRODUCT_ANALYSIS_INPUT_SCHEMA = "codex-product-overview-analysis-input.v2";
export const PRODUCT_ANALYSIS_EVIDENCE_DRAFT_SCHEMA = "product-analysis-evidence-draft.v1";
export const CODEX_PRODUCT_ANALYSIS_PROMPT_ID = "tiktok-shop-product-overview-ai-analysis";
export const CODEX_PRODUCT_ANALYSIS_PROMPT_VERSION = "2.4";
export const PRODUCT_ANALYSIS_AI_AUTHOR = "chatgpt-web";

export const CODEX_PRODUCT_ANALYSIS_SECTIONS = Object.freeze([
  ["decision-dashboard", 1, "当前判断"],
  ["key-metrics", 2, "核心数据"],
  ["priority-competitors", 3, "重点竞品"],
  ["price-reference", 4, "价格参考"],
  ["cross-country", 5, "跨国验证"],
  ["opportunity-risk", 6, "机会与风险"],
  ["action-loop", 7, "当前处理与今日行动"],
]);

const MARKET_STATUSES = new Set([
  "🟢 目标市场已验证", "🟡 海外已验证，本地待验证", "🟠 单品验证", "🔴 竞争强 / 进入谨慎", "⚪ 数据不足",
]);
const CURRENT_DECISIONS = new Set([
  "🟢 加入重点测试", "🟡 小规模测试", "🟠 继续观察", "🔴 暂不进入", "⚪ 先补数据",
]);
const OPERATION_STAGES = new Set(["待评估", "待补数据", "测试准备", "小规模测试", "重点测试", "放量观察", "暂停", "淘汰"]);
const PRICE_STATUSES = new Set(["🟢 可形成价格参考", "🟡 仅可辅助参考", "⚪ 数据不足，暂无法判断"]);
const CONFIDENCE_LEVELS = new Set(["high", "medium", "low", "insufficient"]);
const RELEVANCE_LEVELS = new Set(["A", "B", "C", "D", "E", "pending"]);
const OFFICIAL_PRODUCT_EXPORT_CONTRACTS = Object.freeze({
  fastmoss: [
    { sourceType: "fastmoss_product_search_workbook", collectionMode: "fastmoss_workbook_export" },
  ],
  zhenghe: [
    { sourceType: "zhenghe_product_search_workbook", collectionMode: "zhenghe_workbook_export" },
    { sourceType: "zhenghe_official_export_package", collectionMode: "zhenghe_workbook_export_package" },
  ],
});
const VOLATILE_KEYS = new Set(["generatedAt", "updatedAt", "evaluatedAt", "verifiedAt", "renderedAt"]);
const ARCHIVE_PRODUCT_FIELDS = [
  "name", "imageUrl", "imageFingerprint", "imageHash", "productUrl", "category", "brand", "keywords", "description",
  "coreFunction", "productForm", "materials", "specifications", "usageScenarios", "targetUsers", "problemsSolved",
  "substitutes", "misleadingKeywords", "currentPrice", "plannedPrice", "currency",
];
const CANDIDATE_FACT_FIELDS = [
  "id", "productId", "productUrl", "title", "name", "market", "marketCode", "category", "categoryName", "shop", "shopName", "shopId",
  "shopType", "operationMode", "price", "priceRaw", "priceValue", "priceUsd", "sales7d", "sales", "salesRaw", "totalSales", "totalSalesRaw",
  "gmv7d", "gmv", "gmvRaw", "gmv7dValue", "gmvValue", "gmv7dUsd", "gmvUsd", "relatedCreators", "creatorCount", "relatedVideos",
  "videoCount", "relatedLives", "liveCount", "listedAt", "imageUrl", "officialExportMissing",
];
const MONITORING_SNAPSHOT_FIELDS = [
  "productId", "shopId", "sourceShopId", "id", "title", "name", "imageUrl", "logoUrl", "productUrl", "shopUrl",
  "market", "marketCode", "shop", "shopName", "shopType", "operationMode", "category", "priceValue", "priceUsd", "priceRaw",
  "currency", "sales", "sales7d", "salesRaw", "gmvValue", "gmvUsd", "gmv7dValue", "gmv7dUsd", "gmvRaw", "categoryRank",
  "rank", "rankType", "rankScope", "productCount", "relatedCreators", "relatedVideos", "relatedLives", "newProducts",
  "newProductCount", "newCreators", "newVideos", "newLives", "rating", "reviewCount", "snapshotPeriod", "snapshotDateRange",
  "periodKey", "businessDate", "batchId", "taskId", "source", "sourceType", "sourceVersion", "collectionMode", "collectedAt",
  "capturedAt", "missingFields", "fieldReliability", "verifiedZeroFields", "evidence",
];

const text = value => String(value ?? "").trim();
const unique = values => [...new Set((values || []).map(text).filter(Boolean))];
const sha256 = value => createHash("sha256").update(String(value)).digest("hex");
const plainObject = value => Boolean(value && typeof value === "object" && !Array.isArray(value));

function stableValue(value, key = "") {
  if (VOLATILE_KEYS.has(key)) return undefined;
  if (Array.isArray(value)) return value.map(item => stableValue(item)).filter(item => item !== undefined);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().flatMap(childKey => {
    const child = stableValue(value[childKey], childKey);
    return child === undefined ? [] : [[childKey, child]];
  }));
  return value;
}

function stableHash(value) {
  return sha256(JSON.stringify(stableValue(value)));
}

function pick(record = {}, keys = []) {
  return Object.fromEntries(keys.flatMap(key => Object.hasOwn(record || {}, key) ? [[key, stableValue(record[key], key)]] : []));
}

function productId(product = {}) {
  return text(product.id || product.productId)
    || text(product.productUrl).match(/(?:\/view\/product\/|[?&](?:id|productId)=)(\d{6,})/i)?.[1]
    || text(product.title || product.name);
}

function promptContent(file) {
  return readFileSync(new URL(`./prompts/${file}`, import.meta.url), "utf8").trimEnd();
}

const PROMPT_SOURCE = promptContent("product-overview-analysis.v2.0.md");
const PROMPT_SOURCE_HASH = sha256(PROMPT_SOURCE);
const EXPECTED_PROMPT_SOURCE_HASH = "2efbf5dad1032a8fd8139d32e9ab8e640da3e742580dfcd72a8c26a941aef865";
if (PROMPT_SOURCE_HASH !== EXPECTED_PROMPT_SOURCE_HASH) {
  throw new Error("product-overview-analysis.v2.0.md 内容与 2.0 固定版本不一致；请提升版本后再修改");
}

const PRODUCT_PROMPT = Object.freeze({
  file: "product-overview-analysis.v2.0.md",
  promptId: CODEX_PRODUCT_ANALYSIS_PROMPT_ID,
  promptVersion: CODEX_PRODUCT_ANALYSIS_PROMPT_VERSION,
  sourceHash: PROMPT_SOURCE_HASH,
  promptHash: PROMPT_SOURCE_HASH,
  content: PROMPT_SOURCE,
  prompt: PROMPT_SOURCE,
});

export function getCodexProductAnalysisPrompt() {
  return PRODUCT_PROMPT;
}

function stableCandidates(monitor = {}, verified = null) {
  if (!verified) return [];
  return (monitor.candidateProducts || []).map(candidate => ({
    ...pick(candidate, CANDIDATE_FACT_FIELDS),
    productId: productId(candidate),
  })).filter(candidate => candidate.productId).sort((left, right) => left.productId.localeCompare(right.productId));
}

function stableOfficialExport(monitor = {}) {
  const source = monitor.sourceMeta?.verifiedOfficialProductExport || {};
  const provider = text(source.provider).toLowerCase();
  const contracts = OFFICIAL_PRODUCT_EXPORT_CONTRACTS[provider] || [];
  const contract = contracts.find(item => text(source.sourceType) === item.sourceType
    && text(source.collectionMode) === item.collectionMode);
  const fileHash = text(source.fileHash).toLowerCase();
  if (text(source.status) !== "verified" || !contract || !/^[a-f\d]{64}$/i.test(fileHash)) return null;
  return stableValue({
    schemaVersion: text(source.schemaVersion), status: "verified", provider, sourceType: source.sourceType,
    collectionMode: source.collectionMode, fileHash, rowCount: source.rowCount ?? null, productCount: source.productCount ?? null,
    collectedAt: text(source.collectedAt), candidateCoverage: source.candidateCoverage || null, selectedCoverage: source.selectedCoverage || null,
    files: (source.files || []).map(item => ({
      fileName: text(item.fileName), fileHash: text(item.fileHash), rowCount: item.rowCount ?? null, productCount: item.productCount ?? null,
    })).sort((left, right) => `${left.fileName}|${left.fileHash}`.localeCompare(`${right.fileName}|${right.fileHash}`)),
  });
}

function stableImageEvidence(monitor = {}, evidenceDraft = {}) {
  const definition = evidenceDraft.productDefinition || evidenceDraft.analysisInsights?.productDefinition || monitor.analysisProfile?.definition || {};
  const recognition = monitor.imageRecognition || monitor.productImageRecognition || {};
  return stableValue({
    imageUrl: text(monitor.product?.imageUrl),
    imageFingerprint: text(monitor.product?.imageFingerprint || monitor.product?.imageHash),
    searchInputFingerprint: text(monitor.imageSearch?.inputFingerprint || monitor.imageSearch?.imageFingerprint || monitor.imageSearch?.imageHash),
    recognition: {
      status: recognition.status || null,
      imageFingerprint: recognition.imageFingerprint || recognition.imageHash || null,
      sourceType: recognition.sourceType || null,
      description: recognition.description || null,
      productType: recognition.productType || null,
      productForm: recognition.productForm || null,
      coreFunction: recognition.coreFunction || null,
      usageScenarios: recognition.usageScenarios || null,
      archiveAlignmentReviewed: recognition.archiveAlignmentReviewed ?? null,
      archiveConflict: recognition.archiveConflict ?? null,
      confidence: recognition.confidence || null,
    },
    definitionImageEvidence: definition.imageEvidence || null,
  });
}

function stableRuleEvidence(evidenceDraft = {}) {
  return stableValue({
    resultVersion: text(evidenceDraft.resultVersion), analysisMethod: text(evidenceDraft.analysisMethod),
    productFamily: text(evidenceDraft.productFamily), productFamilyLabel: text(evidenceDraft.productFamilyLabel),
    targetMarket: text(evidenceDraft.targetMarket), productType: text(evidenceDraft.productType),
    analysisInsights: evidenceDraft.analysisInsights || null,
    contentEvidenceAnalysis: evidenceDraft.contentEvidenceAnalysis || null,
    deterministicSections: evidenceDraft.sections || [],
  });
}

function selectedSnapshotHistory(monitor = {}, type = "product") {
  const ids = unique(type === "product" ? monitor.monitoredProductIds : (monitor.monitoredShopIds || monitor.monitoredStoreIds)).sort();
  const histories = type === "product" ? (monitor.productSnapshots || {}) : (monitor.shopSnapshots || {});
  return Object.fromEntries(ids.map(id => {
    const rows = (histories[id] || []).filter(row => text(row.sourceType) === "fastmoss_selected_object_snapshot"
      && text(row.collectionMode) === "fastmoss_lightweight_snapshot")
      .map(row => pick(row, MONITORING_SNAPSHOT_FIELDS))
      .sort((left, right) => text(left.capturedAt || left.collectedAt).localeCompare(text(right.capturedAt || right.collectedAt)))
      .slice(-2);
    return [id, rows];
  }));
}

function stablePriorityDetailResearch(monitor = {}) {
  const input = monitor.fastmossTwoStage?.stageTwo?.analysisInput;
  if (!plainObject(input) || !Array.isArray(input.officialDetails) || !input.officialDetails.length) return null;
  return stableValue({
    schemaVersion: input.schemaVersion || null,
    status: input.status || monitor.fastmossTwoStage?.stageTwo?.status || null,
    acceptedDetailCount: input.acceptedDetailCount ?? input.officialDetails.length,
    officialDetails: input.officialDetails,
    missingFields: input.missingFields || [],
  });
}

function safeRef(value) {
  return encodeURIComponent(text(value) || "missing");
}

function addEvidence(index, ref, value, meta = {}) {
  if (value === undefined) return;
  index[ref] = stableValue({ ref, value, ...meta });
}

function indexEvidence(index, prefix, value, meta = {}) {
  if (Array.isArray(value)) {
    value.forEach((item, position) => indexEvidence(index, `${prefix}.${position}`, item, meta));
    return;
  }
  if (plainObject(value)) {
    for (const [key, item] of Object.entries(value)) indexEvidence(index, `${prefix}.${key}`, item, meta);
    return;
  }
  addEvidence(index, prefix, value, meta);
}

export function buildCodexProductAnalysisInput(monitor = {}, evidenceDraft = {}) {
  const spec = getCodexProductAnalysisPrompt();
  const verifiedOfficialXlsx = stableOfficialExport(monitor);
  const archiveProduct = pick(monitor.product || {}, ARCHIVE_PRODUCT_FIELDS);
  const archive = {
    product: archiveProduct,
    market: text(monitor.market),
    markets: unique(monitor.markets).sort(),
    scanMarket: text(monitor.scanMarket),
    scanPeriod: text(monitor.scanPeriod),
    productStatus: text(monitor.productStatus),
    analysisGoals: unique(monitor.analysisGoals).sort(),
    notes: text(monitor.notes),
  };
  const productImageEvidence = stableImageEvidence(monitor, evidenceDraft);
  const officialProductFacts = stableCandidates(monitor, verifiedOfficialXlsx);
  const programCalculations = stableRuleEvidence(evidenceDraft);
  const selectedFastMossSnapshots = {
    products: selectedSnapshotHistory(monitor, "product"),
    shops: selectedSnapshotHistory(monitor, "shop"),
  };
  const priorityDetailResearch = stablePriorityDetailResearch(monitor);
  const evidenceIndex = {};
  indexEvidence(evidenceIndex, "archive", archive, { sourceType: "user_archive_input" });
  indexEvidence(evidenceIndex, "productImage", productImageEvidence, { sourceType: "archive_product_image_evidence" });
  if (verifiedOfficialXlsx) {
    indexEvidence(evidenceIndex, "officialExport", verifiedOfficialXlsx, {
      sourceType: verifiedOfficialXlsx.sourceType, collectionMode: verifiedOfficialXlsx.collectionMode, fileHash: verifiedOfficialXlsx.fileHash,
    });
    for (const product of officialProductFacts) indexEvidence(evidenceIndex, `officialProduct.${safeRef(product.productId)}`, product, {
      sourceType: verifiedOfficialXlsx.sourceType, collectionMode: verifiedOfficialXlsx.collectionMode, fileHash: verifiedOfficialXlsx.fileHash,
    });
  }
  indexEvidence(evidenceIndex, "program", programCalculations, { sourceType: "deterministic_backend_calculation" });
  indexEvidence(evidenceIndex, "fastmossSnapshot", selectedFastMossSnapshots, { sourceType: "fastmoss_selected_object_snapshot", collectionMode: "fastmoss_lightweight_snapshot" });
  if (priorityDetailResearch) indexEvidence(evidenceIndex, "priorityDetail", priorityDetailResearch, { sourceType: "zhenghe_verified_priority_detail" });
  const snapshotCount = Object.values(selectedFastMossSnapshots.products).reduce((sum, rows) => sum + rows.length, 0)
    + Object.values(selectedFastMossSnapshots.shops).reduce((sum, rows) => sum + rows.length, 0);
  const dataGaps = unique([
    ...(!verifiedOfficialXlsx ? ["缺少已校验官网商品 XLSX"] : []),
    ...(!officialProductFacts.length ? ["官网商品 XLSX 未形成可分析商品明细"] : []),
    ...(!archive.market || archive.market === "GLOBAL" ? ["目标市场未明确到单一国家/地区"] : []),
    ...(!text(archiveProduct.currentPrice || archiveProduct.plannedPrice) ? ["我的售价未采集"] : []),
    ...(!text(archiveProduct.imageUrl) ? ["当前商品原图未采集"] : []),
    ...(!text(productImageEvidence.recognition?.productType || productImageEvidence.recognition?.description) ? ["商品原图尚无结构化语义识别"] : []),
    ...(!snapshotCount ? ["已选竞品和店铺尚无 FastMoss 快照"] : []),
  ]).sort();
  return stableValue({
    schemaVersion: CODEX_PRODUCT_ANALYSIS_INPUT_SCHEMA,
    monitorId: text(monitor.id),
    promptId: spec.promptId,
    promptVersion: spec.promptVersion,
    promptHash: spec.promptHash,
    analysisPhase: priorityDetailResearch ? "priority_detail_review" : "snapshot_screening",
    sourcePolicy: priorityDetailResearch
      ? "archive_plus_image_plus_zhenghe_discovery_xlsx_plus_selected_fastmoss_snapshots_plus_verified_priority_details"
      : "archive_plus_image_plus_zhenghe_discovery_xlsx_plus_selected_fastmoss_snapshots",
    archive,
    productImageEvidence,
    verifiedOfficialXlsx,
    monitoredObjects: {
      productIds: unique(monitor.monitoredProductIds).sort(),
      shopIds: unique(monitor.monitoredShopIds || monitor.monitoredStoreIds).sort(),
    },
    officialProductFacts,
    selectedFastMossSnapshots,
    priorityDetailResearch,
    programCalculations,
    evidenceIndex,
    dataGaps,
  });
}

export function codexProductAnalysisInputFingerprint(monitor = {}, evidenceDraft = {}) {
  return stableHash(buildCodexProductAnalysisInput(monitor, evidenceDraft));
}

function firstExistingRefs(index, candidates) {
  return unique(candidates).filter(ref => Object.hasOwn(index, ref));
}

function analysisSeedFromInput(input) {
  const archiveProduct = input.archive?.product || {};
  const archiveEvidence = firstExistingRefs(input.evidenceIndex, [
    "archive.product.name", "archive.product.category", "archive.product.description", "archive.market", "productImage.imageUrl",
  ]);
  return {
    schemaVersion: CODEX_PRODUCT_ANALYSIS_SCHEMA,
    status: "draft",
    author: null,
    monitorId: input.monitorId,
    promptId: input.promptId,
    promptVersion: input.promptVersion,
    promptHash: input.promptHash,
    inputFingerprint: stableHash(input),
    target_product: text(archiveProduct.name) || "未采集",
    target_market: text(input.archive?.market) || "未采集",
    my_price: text(archiveProduct.currentPrice || archiveProduct.plannedPrice)
      ? { value: archiveProduct.currentPrice || archiveProduct.plannedPrice, currency: text(archiveProduct.currency) || "未采集" }
      : null,
    product_identification_seed: {
      archive_name: text(archiveProduct.name) || "未采集",
      archive_category: text(archiveProduct.category) || "未采集",
      archive_description: text(archiveProduct.description) || "未采集",
      evidence: archiveEvidence,
      instruction: "仅作为识别输入，不是最终商品结构、功能或场景结论。",
    },
    competitor_cleaning: (input.officialProductFacts || []).map(product => {
      const prefix = `officialProduct.${safeRef(product.productId)}`;
      return {
        product_id: product.productId,
        product: text(product.title || product.name) || "未采集",
        store: text(product.shop || product.shopName) || "未采集",
        market: text(product.market || product.marketCode) || "未采集",
        relevance: "pending",
        reason: "待 Codex 根据当前商品定义、商品原图证据、标题和类目逐行复核。",
        evidence: firstExistingRefs(input.evidenceIndex, [
          `${prefix}.title`, `${prefix}.name`, `${prefix}.category`, `${prefix}.categoryName`, `${prefix}.imageUrl`, `${prefix}.market`, `${prefix}.shop`, `${prefix}.shopName`, `${prefix}.productId`,
        ]),
      };
    }),
  };
}

export function buildCodexProductAnalysisSeed(monitor = {}, evidenceDraft = {}) {
  return analysisSeedFromInput(buildCodexProductAnalysisInput(monitor, evidenceDraft));
}

export function buildCodexProductAnalysisRequest(monitor = {}, evidenceDraft = {}) {
  const spec = getCodexProductAnalysisPrompt();
  const input = buildCodexProductAnalysisInput(monitor, evidenceDraft);
  const verifiedSource = monitor.sourceMeta?.verifiedOfficialProductExport || {};
  const sourceFiles = unique([
    verifiedSource.sourceFile,
    ...(Array.isArray(verifiedSource.sourceFiles) ? verifiedSource.sourceFiles : []),
    ...(Array.isArray(verifiedSource.files) ? verifiedSource.files.map(item => item?.sourceFile) : []),
  ]).filter(file => /\.xlsx?$/i.test(file));
  return {
    schemaVersion: "codex-product-overview-analysis-request.v2",
    monitorId: text(monitor.id),
    promptId: spec.promptId,
    promptVersion: spec.promptVersion,
    promptHash: spec.promptHash,
    inputFingerprint: stableHash(input),
    prompt: spec.prompt,
    input,
    outputSeed: analysisSeedFromInput(input),
    // Physical evidence is deliberately outside `input`: local paths are
    // transport metadata and must not change the analytical fingerprint.
    sourceFiles,
  };
}

function requiredObject(value, path, errors) {
  if (!plainObject(value)) {
    errors.push(`${path} 必须是对象`);
    return {};
  }
  return value;
}

function requiredText(value, path, errors) {
  const result = text(value);
  if (!result) errors.push(`${path} 不能为空`);
  return result || "未采集";
}

function requiredArray(value, path, errors) {
  if (!Array.isArray(value)) {
    errors.push(`${path} 必须是数组`);
    return [];
  }
  return value;
}

function enumText(value, allowed, path, errors) {
  const result = requiredText(value, path, errors);
  if (result !== "未采集" && !allowed.has(result)) errors.push(`${path} 枚举值无效：${result}`);
  return result;
}

function normalizeEvidence(value, path, errors, evidenceIndex, { required = true } = {}) {
  if (!Array.isArray(value)) {
    if (required) errors.push(`${path} 必须是数组`);
    return [];
  }
  const refs = unique(value);
  if (required && !refs.length) errors.push(`${path} 至少需要 1 条 evidence 引用`);
  for (const ref of refs) if (!Object.hasOwn(evidenceIndex, ref)) errors.push(`${path} 引用了不存在的证据：${ref}`);
  return refs;
}

function normalizeProductIdentification(value, errors, evidenceIndex) {
  const source = requiredObject(value, "product_identification", errors);
  return {
    structure: requiredText(source.structure, "product_identification.structure", errors),
    core_function: requiredText(source.core_function, "product_identification.core_function", errors),
    usage_scenario: requiredText(source.usage_scenario, "product_identification.usage_scenario", errors),
    uncertainty: requiredText(source.uncertainty, "product_identification.uncertainty", errors),
    evidence: normalizeEvidence(source.evidence, "product_identification.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizeDecisionBlock(value, path, statusSet, errors, evidenceIndex, reasonKey = "conclusion") {
  const source = requiredObject(value, path, errors);
  return {
    status: enumText(source.status, statusSet, `${path}.status`, errors),
    [reasonKey]: requiredText(source[reasonKey], `${path}.${reasonKey}`, errors),
    confidence: enumText(source.confidence, CONFIDENCE_LEVELS, `${path}.confidence`, errors),
    evidence: normalizeEvidence(source.evidence, `${path}.evidence`, errors, evidenceIndex),
  };
}

function normalizeOperationStage(value, errors, evidenceIndex) {
  const source = requiredObject(value, "operation_stage", errors);
  return {
    current_stage: enumText(source.current_stage, OPERATION_STAGES, "operation_stage.current_stage", errors),
    next_stage: enumText(source.next_stage, OPERATION_STAGES, "operation_stage.next_stage", errors),
    stage_reason: text(source.stage_reason) || `当前阶段：${text(source.current_stage) || "待评估"}；下一阶段：${text(source.next_stage) || "待评估"}`,
    entry_requirements: unique(requiredArray(source.entry_requirements, "operation_stage.entry_requirements", errors)),
    evidence: normalizeEvidence(source.evidence, "operation_stage.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizeMetric(value, index, errors, evidenceIndex) {
  const source = requiredObject(value, `market_overview.decision_metrics[${index}]`, errors);
  const metricValue = source.value === undefined ? null : source.value;
  if (metricValue === null) errors.push(`market_overview.decision_metrics[${index}].value 不能为空；缺失指标不要前台展示`);
  return {
    label: requiredText(source.label, `market_overview.decision_metrics[${index}].label`, errors),
    value: metricValue,
    scope: requiredText(source.scope, `market_overview.decision_metrics[${index}].scope`, errors),
    evidence: normalizeEvidence(source.evidence, `market_overview.decision_metrics[${index}].evidence`, errors, evidenceIndex),
  };
}

function normalizeMarketOverview(value, errors, evidenceIndex) {
  const source = requiredObject(value, "market_overview", errors);
  const metrics = Array.isArray(source.decision_metrics) ? source.decision_metrics : [];
  if (metrics.length > 6) errors.push("market_overview.decision_metrics 最多 6 项");
  return {
    raw_products: source.raw_products ?? null,
    direct_competitors: source.direct_competitors ?? null,
    similar_competitors: source.similar_competitors ?? null,
    valid_competitors: source.valid_competitors ?? null,
    valid_stores: source.valid_stores ?? null,
    sales: source.sales ?? null,
    top1_share: source.top1_share ?? null,
    top3_share: source.top3_share ?? null,
    decision_metrics: metrics.map((item, index) => normalizeMetric(item, index, errors, evidenceIndex)),
  };
}

function normalizeCleaning(value, errors, evidenceIndex, officialProductFacts) {
  const rows = requiredArray(value, "competitor_cleaning", errors);
  const normalized = rows.map((row, index) => {
    const source = requiredObject(row, `competitor_cleaning[${index}]`, errors);
    return {
      product_id: requiredText(source.product_id, `competitor_cleaning[${index}].product_id`, errors),
      product: requiredText(source.product, `competitor_cleaning[${index}].product`, errors),
      store: requiredText(source.store, `competitor_cleaning[${index}].store`, errors),
      market: requiredText(source.market, `competitor_cleaning[${index}].market`, errors),
      relevance: enumText(source.relevance, RELEVANCE_LEVELS, `competitor_cleaning[${index}].relevance`, errors),
      reason: requiredText(source.reason, `competitor_cleaning[${index}].reason`, errors),
      evidence: normalizeEvidence(source.evidence, `competitor_cleaning[${index}].evidence`, errors, evidenceIndex),
    };
  });
  const actualIds = normalized.map(row => row.product_id);
  if (new Set(actualIds).size !== actualIds.length) errors.push("competitor_cleaning.product_id 不得重复");
  const expectedIds = officialProductFacts.map(row => row.productId);
  const missing = expectedIds.filter(id => !actualIds.includes(id));
  if (missing.length) errors.push(`competitor_cleaning 未覆盖全部官网 XLSX 商品：缺少 ${missing.length} 个（${missing.slice(0, 5).join("、")}）`);
  return normalized;
}

function normalizePriorityCompetitors(value, errors, evidenceIndex) {
  const rows = requiredArray(value, "priority_competitors", errors);
  if (rows.length > 3) errors.push("priority_competitors 最多 3 项");
  return rows.map((row, index) => {
    const source = requiredObject(row, `priority_competitors[${index}]`, errors);
    return {
      product_id: text(source.product_id),
      product: requiredText(source.product, `priority_competitors[${index}].product`, errors),
      store: requiredText(source.store, `priority_competitors[${index}].store`, errors),
      market: requiredText(source.market, `priority_competitors[${index}].market`, errors),
      relevance: enumText(source.relevance, RELEVANCE_LEVELS, `priority_competitors[${index}].relevance`, errors),
      core_metrics: plainObject(source.core_metrics) ? stableValue(source.core_metrics) : {},
      reason_to_watch: requiredText(source.reason_to_watch, `priority_competitors[${index}].reason_to_watch`, errors),
      what_to_check: unique(requiredArray(source.what_to_check, `priority_competitors[${index}].what_to_check`, errors)),
      evidence: normalizeEvidence(source.evidence, `priority_competitors[${index}].evidence`, errors, evidenceIndex, { required: false }),
    };
  });
}

function normalizeDifferenceQuestion(value, errors, evidenceIndex) {
  const source = requiredObject(value, "difference_question", errors);
  const question = text(source.question);
  const products = unique(requiredArray(source.products_to_compare, "difference_question.products_to_compare", errors));
  const dimensions = unique(requiredArray(source.dimensions_to_check, "difference_question.dimensions_to_check", errors));
  return {
    question,
    products_to_compare: products,
    dimensions_to_check: dimensions,
    evidence: normalizeEvidence(source.evidence, "difference_question.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizePriceAnalysis(value, errors, evidenceIndex) {
  const source = requiredObject(value, "price_analysis", errors);
  return {
    status: enumText(source.status, PRICE_STATUSES, "price_analysis.status", errors),
    my_price: source.my_price ?? null,
    direct_competitor_count: source.direct_competitor_count ?? null,
    price_min: source.price_min ?? null,
    price_median: source.price_median ?? null,
    price_max: source.price_max ?? null,
    main_price_band: source.main_price_band ?? null,
    price_position: text(source.price_position) || "数据不足，暂无法判断",
    confidence: enumText(source.confidence, CONFIDENCE_LEVELS, "price_analysis.confidence", errors),
    conclusion: requiredText(source.conclusion, "price_analysis.conclusion", errors),
    evidence: normalizeEvidence(source.evidence, "price_analysis.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizeContentSignal(value, errors, evidenceIndex) {
  const source = requiredObject(value, "content_signal", errors);
  return {
    status: requiredText(source.status, "content_signal.status", errors),
    conclusion: requiredText(source.conclusion, "content_signal.conclusion", errors),
    evidence: normalizeEvidence(source.evidence, "content_signal.evidence", errors, evidenceIndex),
  };
}

function normalizeCrossCountry(value, errors, evidenceIndex) {
  const source = requiredObject(value, "cross_country_signal", errors);
  return {
    leading_market: text(source.leading_market) || "未采集",
    direct_competitors: source.direct_competitors ?? null,
    stores: source.stores ?? null,
    sales: source.sales ?? null,
    top1_share: source.top1_share ?? null,
    top3_share: source.top3_share ?? null,
    creators: source.creators ?? null,
    videos: source.videos ?? null,
    lives: source.lives ?? null,
    conclusion: requiredText(source.conclusion, "cross_country_signal.conclusion", errors),
    limitations: unique(requiredArray(source.limitations, "cross_country_signal.limitations", errors)),
    what_to_learn: unique(requiredArray(source.what_to_learn, "cross_country_signal.what_to_learn", errors)),
    evidence: normalizeEvidence(source.evidence, "cross_country_signal.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizeJudgmentList(value, path, errors, evidenceIndex) {
  const rows = requiredArray(value, path, errors);
  if (rows.length > 3) errors.push(`${path} 最多 3 项`);
  return rows.map((row, index) => {
    if (!plainObject(row)) return { conclusion: requiredText(row, `${path}[${index}]`, errors), evidence: [] };
    const source = requiredObject(row, `${path}[${index}]`, errors);
    return {
      conclusion: requiredText(source.conclusion, `${path}[${index}].conclusion`, errors),
      evidence: normalizeEvidence(source.evidence, `${path}[${index}].evidence`, errors, evidenceIndex),
    };
  });
}

function normalizeDataGaps(value, errors) {
  return requiredArray(value, "data_gaps", errors).map((row, index) => {
    const source = requiredObject(row, `data_gaps[${index}]`, errors);
    return {
      missing_data: requiredText(source.missing_data, `data_gaps[${index}].missing_data`, errors),
      impact: requiredText(source.impact, `data_gaps[${index}].impact`, errors),
      next_action: requiredText(source.next_action, `data_gaps[${index}].next_action`, errors),
    };
  });
}

function normalizeBusinessAction(value, errors, evidenceIndex) {
  const source = requiredObject(value, "business_action", errors);
  if (text(source.priority) !== "P0") errors.push("business_action.priority 必须为 P0");
  return {
    priority: "P0",
    action: requiredText(source.action, "business_action.action", errors),
    current_stage: enumText(source.current_stage, OPERATION_STAGES, "business_action.current_stage", errors),
    next_stage: enumText(source.next_stage, OPERATION_STAGES, "business_action.next_stage", errors),
    reason: requiredText(source.reason, "business_action.reason", errors),
    required_inputs: unique(requiredArray(source.required_inputs, "business_action.required_inputs", errors)),
    entry_requirements: unique(requiredArray(source.entry_requirements, "business_action.entry_requirements", errors)),
    handoff_module: text(source.handoff_module) || "待人工确认",
    evidence: normalizeEvidence(source.evidence, "business_action.evidence", errors, evidenceIndex, { required: false }),
  };
}

function normalizeIntelligenceActions(value, errors, evidenceIndex) {
  const rows = requiredArray(value, "intelligence_actions", errors);
  if (rows.length > 2) errors.push("intelligence_actions 最多 2 项");
  return rows.map((row, index) => {
    const source = requiredObject(row, `intelligence_actions[${index}]`, errors);
    const expectedPriority = index === 0 ? "P1" : "P2";
    if (text(source.priority) !== expectedPriority) errors.push(`intelligence_actions[${index}].priority 必须为 ${expectedPriority}`);
    return {
      priority: expectedPriority,
      action: requiredText(source.action, `intelligence_actions[${index}].action`, errors),
      target: requiredText(source.target, `intelligence_actions[${index}].target`, errors),
      reason: requiredText(source.reason, `intelligence_actions[${index}].reason`, errors),
      check: unique(requiredArray(source.check, `intelligence_actions[${index}].check`, errors)),
      expected_output: requiredText(source.expected_output, `intelligence_actions[${index}].expected_output`, errors),
      next_decision: requiredText(source.next_decision, `intelligence_actions[${index}].next_decision`, errors),
      evidence: normalizeEvidence(source.evidence, `intelligence_actions[${index}].evidence`, errors, evidenceIndex, { required: false }),
    };
  });
}

function section({ id, number, title, summary, paragraphs = [], tables = [], evidenceLimit = "完整 evidence 保存在后台，前台默认不展示。" }) {
  const normalizedParagraphs = paragraphs.filter(row => text(row.content));
  return {
    id, number, title, summary: text(summary) || "数据不足，暂无法判断", paragraphs: normalizedParagraphs, tables,
    facts: normalizedParagraphs.filter(row => /数据事实|核心数据/.test(row.label)).map(row => ({ label: row.label, text: row.content })),
    judgments: normalizedParagraphs.filter(row => /状态|判断|结论|机会|风险|限制/.test(row.label)).map(row => ({ label: row.label, text: row.content })),
    actions: normalizedParagraphs.filter(row => /P0|P1|P2|当前处理|完成后|行动/.test(row.label)).map(row => ({ label: row.label, text: row.content })),
    evidenceLimit,
  };
}

function asSentence(value) {
  if (value === null || value === undefined || value === "") return "未采集";
  if (Array.isArray(value)) return value.map(asSentence).join("；") || "未采集";
  if (plainObject(value)) return Object.values(value).map(asSentence).filter(item => item !== "未采集").join("；") || "未采集";
  return text(value);
}

function deriveSections(analysis) {
  const metrics = analysis.market_overview.decision_metrics.map(item => ({ 指标: item.label, 数值: item.value, 口径: item.scope }));
  const competitors = analysis.priority_competitors.map(item => ({
    "竞品名称｜市场": `${item.product}｜${item.market}`, 店铺: item.store, 为什么看: item.reason_to_watch, 重点看: item.what_to_check.join("、"),
  }));
  const actions = [analysis.business_action, ...analysis.intelligence_actions];
  return [
    section({ id: "decision-dashboard", number: 1, title: "当前判断", summary: `${analysis.market_status.status}｜${analysis.current_decision.status}`, paragraphs: [
      { label: "商品", content: analysis.target_product }, { label: "市场", content: analysis.target_market },
      { label: "我的售价", content: asSentence(analysis.my_price) }, { label: "市场状态", content: analysis.market_status.conclusion },
      { label: "当前决策", content: analysis.current_decision.reason }, { label: "当前处理", content: `${analysis.operation_stage.current_stage}：${analysis.operation_stage.stage_reason}` },
    ] }),
    section({ id: "key-metrics", number: 2, title: "核心数据", summary: metrics.length ? `展示 ${metrics.length} 个决策指标` : "没有足够的决策指标", tables: [{ title: "影响当前决策的数字", columns: ["指标", "数值", "口径"], rows: metrics }] }),
    section({ id: "priority-competitors", number: 3, title: "重点竞品", summary: competitors.length ? `当前重点查看 ${competitors.length} 个竞品` : "当前没有足够证据选出重点竞品", paragraphs: analysis.difference_question.question ? [{ label: "运营需要进一步拆解的问题", content: analysis.difference_question.question }, { label: "重点比较", content: analysis.difference_question.dimensions_to_check.join("、") }] : [], tables: [{ title: "重点竞品", columns: ["竞品名称｜市场", "店铺", "为什么看", "重点看"], rows: competitors }] }),
    section({ id: "price-reference", number: 4, title: "价格参考", summary: analysis.price_analysis.status, paragraphs: [{ label: "当前判断", content: analysis.price_analysis.conclusion }, { label: "我的价格位置", content: analysis.price_analysis.price_position }] }),
    section({ id: "cross-country", number: 5, title: "跨国验证", summary: analysis.cross_country_signal.conclusion, paragraphs: [{ label: "领先市场", content: analysis.cross_country_signal.leading_market }, { label: "为什么值得看", content: analysis.cross_country_signal.conclusion }, { label: "当前限制", content: analysis.cross_country_signal.limitations.join("；") || "未采集" }, { label: "运营最应该学", content: analysis.cross_country_signal.what_to_learn.join("；") || "未采集" }, { label: "内容关联结构", content: analysis.content_signal.conclusion }] }),
    section({ id: "opportunity-risk", number: 6, title: "机会与风险", summary: `机会 ${analysis.opportunities.length} 条｜风险 ${analysis.risks.length} 条`, paragraphs: [{ label: "机会", content: analysis.opportunities.map(item => item.conclusion).join("；") || "数据不足，暂无法判断" }, { label: "风险", content: analysis.risks.map(item => item.conclusion).join("；") || "数据不足，暂无法判断" }] }),
    section({ id: "action-loop", number: 7, title: "当前处理与今日行动", summary: `${analysis.operation_stage.current_stage}｜${analysis.business_action.action}`, paragraphs: [
      { label: "当前处理", content: analysis.operation_stage.stage_reason },
      ...actions.map(item => ({ label: `${item.priority}｜${item.action}`, content: item.reason })),
      { label: "进入下一阶段前", content: analysis.operation_stage.entry_requirements.join("；") || "未采集" },
      { label: "完成后", content: `进入 ${analysis.operation_stage.next_stage}；${analysis.business_action.handoff_module}` },
    ] }),
  ];
}

function invalidPhrases(analysis) {
  const decisionText = JSON.stringify({
    market_status: analysis.market_status, current_decision: analysis.current_decision, operation_stage: analysis.operation_stage,
    price_analysis: analysis.price_analysis, content_signal: analysis.content_signal, cross_country_signal: analysis.cross_country_signal,
    opportunities: analysis.opportunities, risks: analysis.risks, business_action: analysis.business_action, intelligence_actions: analysis.intelligence_actions,
  });
  return ["蓝海", "红利期", "平台正在推", "平台扶持", "消费者喜欢", "用户偏爱", "需求巨大", "自然流量爆发", "广告打爆", "达人带爆", "直播带爆", "转化率高", "复购率高", "利润空间大"]
    .filter(phrase => decisionText.includes(phrase));
}

export function validateCodexProductAnalysis(monitor = {}, analysis = {}, evidenceDraft = {}) {
  const spec = getCodexProductAnalysisPrompt();
  const input = buildCodexProductAnalysisInput(monitor, evidenceDraft);
  const expectedInputFingerprint = stableHash(input);
  const errors = [];
  if (!plainObject(analysis)) errors.push("codexAnalysis 不存在");
  if (text(analysis?.schemaVersion) !== CODEX_PRODUCT_ANALYSIS_SCHEMA) errors.push(`schemaVersion 必须为 ${CODEX_PRODUCT_ANALYSIS_SCHEMA}；旧 v1 结果不再接受`);
  if (text(analysis?.status) !== "completed") errors.push("status 必须为 completed");
  if (text(analysis?.author).toLowerCase() !== PRODUCT_ANALYSIS_AI_AUTHOR) errors.push(`author 必须为 ${PRODUCT_ANALYSIS_AI_AUTHOR}`);
  if (text(analysis?.monitorId) !== text(monitor.id)) errors.push("monitorId 与商品档案不一致");
  if (text(analysis?.promptId) !== spec.promptId) errors.push("promptId 不是当前商品总览正式提示词");
  if (text(analysis?.promptVersion) !== spec.promptVersion) errors.push("promptVersion 已失效");
  if (text(analysis?.promptHash) !== spec.promptHash) errors.push("promptHash 已失效");
  if (!/^[a-f\d]{64}$/i.test(text(analysis?.inputFingerprint))) errors.push("inputFingerprint 格式无效");
  else if (text(analysis.inputFingerprint) !== expectedInputFingerprint) errors.push("inputFingerprint 已失效，商品建档、原图、官网 XLSX、提示词或确定性计算已经变化");
  if (!text(analysis?.generatedAt) || Number.isNaN(Date.parse(analysis.generatedAt))) errors.push("generatedAt 必须是有效时间");

  const evidenceIndex = input.evidenceIndex || {};
  const normalized = {
    target_product: requiredText(analysis?.target_product, "target_product", errors),
    target_market: requiredText(analysis?.target_market, "target_market", errors),
    my_price: analysis?.my_price ?? null,
    product_identification: normalizeProductIdentification(analysis?.product_identification, errors, evidenceIndex),
    market_status: normalizeDecisionBlock(analysis?.market_status, "market_status", MARKET_STATUSES, errors, evidenceIndex),
    current_decision: normalizeDecisionBlock(analysis?.current_decision, "current_decision", CURRENT_DECISIONS, errors, evidenceIndex, "reason"),
    operation_stage: normalizeOperationStage(analysis?.operation_stage, errors, evidenceIndex),
    market_overview: normalizeMarketOverview(analysis?.market_overview, errors, evidenceIndex),
    competitor_cleaning: normalizeCleaning(analysis?.competitor_cleaning, errors, evidenceIndex, input.officialProductFacts || []),
    priority_competitors: normalizePriorityCompetitors(analysis?.priority_competitors, errors, evidenceIndex),
    difference_question: normalizeDifferenceQuestion(analysis?.difference_question, errors, evidenceIndex),
    price_analysis: normalizePriceAnalysis(analysis?.price_analysis, errors, evidenceIndex),
    content_signal: normalizeContentSignal(analysis?.content_signal, errors, evidenceIndex),
    cross_country_signal: normalizeCrossCountry(analysis?.cross_country_signal, errors, evidenceIndex),
    opportunities: normalizeJudgmentList(analysis?.opportunities, "opportunities", errors, evidenceIndex),
    risks: normalizeJudgmentList(analysis?.risks, "risks", errors, evidenceIndex),
    data_gaps: normalizeDataGaps(analysis?.data_gaps, errors),
    data_quality_warning: unique(requiredArray(analysis?.data_quality_warning, "data_quality_warning", errors).map(item => plainObject(item) ? JSON.stringify(stableValue(item)) : item)),
    business_action: normalizeBusinessAction(analysis?.business_action, errors, evidenceIndex),
    intelligence_actions: normalizeIntelligenceActions(analysis?.intelligence_actions, errors, evidenceIndex),
  };
  for (const phrase of invalidPhrases(normalized)) errors.push(`分析包含无依据禁用表达：${phrase}`);
  if (normalized.business_action.current_stage !== normalized.operation_stage.current_stage) errors.push("business_action.current_stage 必须与 operation_stage.current_stage 一致");
  if (normalized.business_action.next_stage !== normalized.operation_stage.next_stage) errors.push("business_action.next_stage 必须与 operation_stage.next_stage 一致");
  if (normalized.current_decision.status === "⚪ 先补数据" && normalized.operation_stage.current_stage !== "待补数据") errors.push("“先补数据”必须映射到“待补数据”阶段");
  if (normalized.current_decision.status === "🟡 小规模测试" && !["测试准备", "小规模测试"].includes(normalized.operation_stage.current_stage)) errors.push("“小规模测试”必须映射到“测试准备”或“小规模测试”阶段");
  if (normalized.current_decision.status === "🟢 加入重点测试" && !["重点测试", "测试准备"].includes(normalized.operation_stage.current_stage)) errors.push("“加入重点测试”必须映射到“重点测试”或“测试准备”阶段");

  if (errors.length) return {
    status: "awaiting_ai", author: null, promptId: spec.promptId, promptVersion: spec.promptVersion,
    promptHash: spec.promptHash, expectedInputFingerprint, input, errors, analysis: null,
  };
  const sections = deriveSections(normalized);
  const sectionMap = Object.fromEntries(sections.map(item => [item.id, item]));
  sectionMap["conclusion-first"] = sectionMap["decision-dashboard"];
  sectionMap["worth-doing"] = sectionMap["decision-dashboard"];
  sectionMap.validation = sectionMap["action-loop"];
  sectionMap.gaps = sectionMap["action-loop"];
  return {
    status: "completed", author: PRODUCT_ANALYSIS_AI_AUTHOR, promptId: spec.promptId, promptVersion: spec.promptVersion,
    promptHash: spec.promptHash, expectedInputFingerprint, input, errors: [],
    analysis: {
      schemaVersion: CODEX_PRODUCT_ANALYSIS_SCHEMA, status: "completed", author: PRODUCT_ANALYSIS_AI_AUTHOR, monitorId: text(monitor.id),
      promptId: spec.promptId, promptVersion: spec.promptVersion, promptHash: spec.promptHash,
      inputFingerprint: expectedInputFingerprint, generatedAt: text(analysis.generatedAt), analysisProvider:"chatgpt-web", modelLabel:text(analysis.modelLabel), ...normalized, sections, sectionMap,
    },
  };
}

export function buildCodexTemplateAnalysis({ monitor = {}, evidenceDraft = {}, base = {} } = {}) {
  const spec = getCodexProductAnalysisPrompt();
  const validation = validateCodexProductAnalysis(monitor, monitor.codexAnalysis, evidenceDraft);
  const completed = validation.status === "completed";
  const draft = {
    schemaVersion: PRODUCT_ANALYSIS_EVIDENCE_DRAFT_SCHEMA, generatedBy: "deterministic-rule-engine", notFinal: true,
    description: "该内容仅为供网页 GPT 推理使用的证据草稿，不是最终商品分析。",
    resultVersion: text(evidenceDraft.resultVersion), analysisMethod: text(evidenceDraft.analysisMethod),
    analysisInsights: evidenceDraft.analysisInsights || null, contentEvidenceAnalysis: evidenceDraft.contentEvidenceAnalysis || null,
    sections: evidenceDraft.sections || [], sectionMap: evidenceDraft.sectionMap || {},
  };
  const finalAnalysis = completed ? validation.analysis : null;
  return {
    ...base,
    ...(finalAnalysis || {}),
    resultVersion: completed ? CODEX_PRODUCT_ANALYSIS_SCHEMA : text(evidenceDraft.resultVersion) || "product-analysis-evidence-draft.v1",
    mode: completed ? "chatgpt_web_final_analysis" : "awaiting_ai",
    status: validation.status,
    author: validation.author,
    promptId: spec.promptId,
    promptVersion: spec.promptVersion,
    promptHash: spec.promptHash,
    inputFingerprint: completed ? validation.expectedInputFingerprint : null,
    expectedInputFingerprint: validation.expectedInputFingerprint,
    validationErrors: completed ? [] : validation.errors,
    conclusion: completed ? `${finalAnalysis.market_status.status}｜${finalAnalysis.current_decision.status}：${finalAnalysis.current_decision.reason}` : null,
    sections: completed ? finalAnalysis.sections : [],
    sectionMap: completed ? finalAnalysis.sectionMap : {},
    evidenceDraft: draft,
  };
}
