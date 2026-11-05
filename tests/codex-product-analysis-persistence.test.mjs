import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { refreshProductAnalysis } from "../automation/product-analysis-standard.mjs";
import { buildCodexProductAnalysisRequest } from "../automation/codex-product-analysis.mjs";
import {
  discoverCodexProductAnalysisDrafts,
  currentCodexProductAnalysisEvidenceDraft,
  persistCodexProductAnalysisBatch,
} from "../automation/codex-product-analysis-persistence.mjs";
import { prepareCodexProductAnalysisRequests } from "../scripts/prepare-codex-product-analyses.mjs";

const sha256 = value => createHash("sha256").update(value).digest("hex");
const exists = async file => { try { await access(file); return true; } catch { return false; } };

async function fixtureMonitor(root, suffix, { official = true, corruptHash = false } = {}) {
  const id = `pm_batch_${suffix}`, sourceFile = path.join(root, `${suffix}.xlsx`);
  const bytes = Buffer.from(`official-xlsx-fixture-${suffix}`);
  await writeFile(sourceFile, bytes);
  const fileHash = corruptHash ? "f".repeat(64) : sha256(bytes);
  const productId = `product_${suffix}`, imageUrl = `data:image/png;base64,image-${suffix}`;
  const imageFingerprint = sha256(JSON.stringify(imageUrl)).slice(0, 16);
  const monitor = {
    id, market: "MY", scanMarket: "GLOBAL", scanPeriod: "recent7", status: "monitoring", stage: "monitoring", discoveryProvider: "zhenghe",
    productStatus: "pending_evaluation", monitoredProductIds: official ? [productId] : [], monitoredShopIds: [],
    product: {
      name: `测试商品 ${suffix}`, imageUrl, imageFingerprint,
      category: "测试类目", description: "用于验证安全批量回填", plannedPrice: "9.90", currency: "MYR",
    },
    imageRecognition: { status: "completed", imageFingerprint, productType: "测试商品", description: "测试结构", confidence: "medium" },
    imageSearch: official ? {
      exportFile: sourceFile, fileHash, generatedAt: "2026-09-02T08:00:00.000Z",
      collectionMode: "zhenghe_workbook_export", sourceType: "zhenghe_product_search_workbook",
    } : {},
    sourceMeta: official ? { verifiedOfficialProductExport: {
      schemaVersion: "verified-official-product-export.v1", status: "verified", provider: "zhenghe",
      sourceType: "zhenghe_product_search_workbook", collectionMode: "zhenghe_workbook_export",
      sourceFile, sourceFiles: [sourceFile], fileHash, rowCount: 1, productCount: 1, collectedAt: "2026-09-02T08:00:00.000Z",
      verifiedAt: "2026-09-02T08:01:00.000Z", provenance: "current_bound_export",
      candidateCoverage: { expected: 1, matched: 1 }, selectedCoverage: { expected: 1, matched: 1 },
      files: [{ fileName: path.basename(sourceFile), sourceFile, fileHash, rowCount: 1, productCount: 1 }],
    } } : {},
    candidateProducts: official ? [{
      id: productId, productId, title: `官网商品 ${suffix}`, market: "马来西亚", shop: `店铺 ${suffix}`,
      shopId: `shop_${suffix}`, priceValue: 9.9, sales7d: 20, sales: 20, imageUrl: `https://example.invalid/${suffix}.png`,
    }] : [],
    productSnapshots: { preserved: [{ value: suffix }] }, shopSnapshots: { preserved: [{ value: suffix }] },
    snapshots: [{ value: suffix }], events: [{ type: "preserved" }], auditLog: [{ action: "preserved" }],
    jobs: [{ status: "completed" }], collectionTask: { status: "completed" }, lastCollection: { status: "completed" },
    research: { status: "completed", details: [], shops: [] },
    codexAnalysis: {
      schemaVersion: "codex-product-analysis.v1", status: "completed", author: "codex", monitorId: id,
      inputFingerprint: "a".repeat(64), generatedAt: "2026-09-01T08:00:00.000Z", sections: [],
    },
  };
  return { monitor, sourceFile };
}

function finalAnalysis(monitor) {
  const current = structuredClone(monitor);
  delete current.codexAnalysis;
  refreshProductAnalysis(current);
  const evidenceDraft = currentCodexProductAnalysisEvidenceDraft(current);
  const request = buildCodexProductAnalysisRequest(current, evidenceDraft);
  const baseEvidence = Object.hasOwn(request.input.evidenceIndex, "archive.product.name")
    ? ["archive.product.name"] : [Object.keys(request.input.evidenceIndex)[0]];
  const cleaning = request.outputSeed.competitor_cleaning.map(row => ({ ...row, relevance: "pending", reason: "待人工复核商品结构与用途" }));
  return {
    schemaVersion: "codex-product-overview-analysis.v2", status: "completed", author: "chatgpt-web", monitorId: monitor.id,
    promptId: request.promptId, promptVersion: request.promptVersion, promptHash: request.promptHash,
    inputFingerprint: request.inputFingerprint, generatedAt: "2026-09-02T09:00:00.000Z",
    target_product: monitor.product.name, target_market: monitor.market, my_price: { value: "9.90", currency: "MYR" },
    product_identification: { structure: "测试结构", core_function: "待验证", usage_scenario: "待验证", uncertainty: "仅用于测试安全写回", evidence: baseEvidence },
    market_status: { status: "⚪ 数据不足", conclusion: "数据不足，暂无法判断", confidence: "insufficient", evidence: baseEvidence },
    current_decision: { status: "⚪ 先补数据", reason: "先完成证据核验", confidence: "insufficient", evidence: baseEvidence },
    operation_stage: { current_stage: "待补数据", next_stage: "测试准备", stage_reason: "等待证据核验", entry_requirements: ["完成数据核验"], evidence: baseEvidence },
    market_overview: { raw_products: cleaning.length, direct_competitors: null, similar_competitors: null, valid_competitors: null, valid_stores: null, sales: null, top1_share: null, top3_share: null, decision_metrics: [{ label: "官网商品行", value: cleaning.length, scope: "当前已校验官网 XLSX", evidence: baseEvidence }] },
    competitor_cleaning: cleaning, priority_competitors: [], difference_question: { question: "", products_to_compare: [], dimensions_to_check: [], evidence: [] },
    price_analysis: { status: "⚪ 数据不足，暂无法判断", my_price: "MYR 9.90", direct_competitor_count: null, price_min: null, price_median: null, price_max: null, main_price_band: null, price_position: "数据不足", confidence: "insufficient", conclusion: "数据不足，暂无法判断", evidence: baseEvidence },
    content_signal: { status: "数据不足，暂无法判断", conclusion: "数据不足，暂无法判断", evidence: baseEvidence },
    cross_country_signal: { leading_market: "未采集", direct_competitors: null, stores: null, sales: null, top1_share: null, top3_share: null, creators: null, videos: null, lives: null, conclusion: "数据不足，暂无法判断", limitations: ["证据不足"], what_to_learn: ["核验商品结构"], evidence: baseEvidence },
    opportunities: [], risks: [], data_gaps: [{ missing_data: "完整经营证据", impact: "无法形成经营判断", next_action: "补齐并核验" }], data_quality_warning: [],
    business_action: { priority: "P0", action: "补齐证据", current_stage: "待补数据", next_stage: "测试准备", reason: "当前证据不足", required_inputs: ["官网数据"], entry_requirements: ["完成核验"], handoff_module: "商品总览", evidence: baseEvidence },
    intelligence_actions: [{ priority: "P1", action: "核验候选商品", target: monitor.product.name, reason: "确认相关性", check: ["结构", "用途"], expected_output: "完成相关性分类", next_decision: "重新生成经营判断", evidence: baseEvidence }],
  };
}

test("prepare 只读生成请求，缺 XLSX 仍生成 data-gap 请求，伪造哈希则阻断", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-analysis-prepare-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await fixtureMonitor(root, "first"), missing = await fixtureMonitor(root, "missing", { official: false });
  const corrupt = await fixtureMonitor(root, "corrupt", { corruptHash: true });
  const storeFile = path.join(root, "product-monitors.json");
  await writeFile(storeFile, `${JSON.stringify([first.monitor, missing.monitor, corrupt.monitor], null, 2)}\n`);
  const before = await readFile(storeFile, "utf8");
  const dry = await prepareCodexProductAnalysisRequests({ dataDirectory: root });
  assert.equal(dry.collectionOrExportTriggered, false);
  assert.equal(dry.results.find(row => row.monitorId === first.monitor.id).status, "ready_with_gaps");
  assert.match(dry.results.find(row => row.monitorId === first.monitor.id).gaps.join("；"), /尚无 FastMoss 快照/);
  assert.equal(dry.results.find(row => row.monitorId === missing.monitor.id).status, "ready_with_gaps");
  assert.match(dry.results.find(row => row.monitorId === missing.monitor.id).gaps.join("；"), /缺少已校验官网商品 XLSX/);
  assert.equal(dry.results.find(row => row.monitorId === corrupt.monitor.id).status, "blocked");
  assert.match(dry.results.find(row => row.monitorId === corrupt.monitor.id).blockers.join("；"), /哈希不一致/);
  assert.equal(await readFile(storeFile, "utf8"), before);

  const output = path.join(root, "requests");
  const written = await prepareCodexProductAnalysisRequests({ dataDirectory: root, outputDirectory: output, write: true });
  assert.equal(written.readyCount, 2);
  assert.equal(written.blockedCount, 1);
  for (const row of written.results.filter(item => item.status !== "blocked")) {
    const request = JSON.parse(await readFile(row.requestFile, "utf8"));
    assert.equal(request.inputFingerprint, row.inputFingerprint);
    assert.equal(request.promptId, "tiktok-shop-product-overview-ai-analysis");
    assert.equal(request.promptVersion, "2.4");
    assert.ok(request.promptHash);
    assert.ok(request.input.archive.product.imageUrl);
  }
  const repeated = await prepareCodexProductAnalysisRequests({ dataDirectory: root, outputDirectory: output, write: true });
  assert.ok(repeated.results.filter(item => item.status !== "blocked").every(item => item.disposition === "reused"));
  assert.equal(await readFile(storeFile, "utf8"), before);
});

test("batch apply 全量预检后原子写回、追加历史，重复执行不覆盖也不重写", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-analysis-apply-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await fixtureMonitor(root, "one"), second = await fixtureMonitor(root, "two");
  const originals = [first.monitor, second.monitor], storeFile = path.join(root, "product-monitors.json");
  await writeFile(storeFile, `${JSON.stringify(originals, null, 2)}\n`);
  const drafts = originals.map(monitor => ({ monitorId: monitor.id, analysis: finalAnalysis(monitor) }));
  const roundTripped = JSON.parse(await readFile(storeFile, "utf8"));
  assert.deepEqual(roundTripped.map(monitor => finalAnalysis(monitor).inputFingerprint), drafts.map(draft => draft.analysis.inputFingerprint));
  const before = await readFile(storeFile, "utf8");
  const dry = await persistCodexProductAnalysisBatch({ drafts, dataDirectory: root });
  assert.equal(dry.storeWriteCount, 0);
  assert.equal(dry.storeDisposition, "would_update");
  assert.equal(await exists(path.join(root, "product-analysis-history")), false);
  assert.equal(await readFile(storeFile, "utf8"), before);

  const applied = await persistCodexProductAnalysisBatch({ drafts, dataDirectory: root, apply: true });
  assert.equal(applied.storeWriteCount, 1);
  assert.equal(applied.historyCreatedCount, 4);
  const after = await readFile(storeFile, "utf8"), stored = JSON.parse(after);
  for (const [index, monitor] of stored.entries()) {
    assert.equal(monitor.codexAnalysis.schemaVersion, "codex-product-overview-analysis.v2");
    assert.equal(monitor.codexAnalysisHistoryRefs.length, 2);
    assert.deepEqual(monitor.productSnapshots, originals[index].productSnapshots);
    assert.deepEqual(monitor.shopSnapshots, originals[index].shopSnapshots);
    assert.deepEqual(monitor.events, originals[index].events);
    for (const ref of monitor.codexAnalysisHistoryRefs) assert.equal(await exists(path.join(root, ...ref.relativePath.split("/"))), true);
  }
  const repeated = await persistCodexProductAnalysisBatch({ drafts, dataDirectory: root, apply: true });
  assert.equal(repeated.storeWriteCount, 0);
  assert.equal(repeated.historyCreatedCount, 0);
  assert.equal(repeated.historyReusedCount, 2);
  assert.equal(await readFile(storeFile, "utf8"), after);
});

test("一个无效草稿使整批失败且不留下历史，发现器只读取 analysis.json", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-analysis-invalid-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = await fixtureMonitor(root, "valid"), second = await fixtureMonitor(root, "invalid");
  const originals = [first.monitor, second.monitor], storeFile = path.join(root, "product-monitors.json");
  await writeFile(storeFile, `${JSON.stringify(originals, null, 2)}\n`);
  const valid = finalAnalysis(first.monitor), invalid = { ...finalAnalysis(second.monitor), inputFingerprint: "f".repeat(64) };
  const before = await readFile(storeFile, "utf8");
  await assert.rejects(
    persistCodexProductAnalysisBatch({ drafts: [valid, invalid], dataDirectory: root, apply: true }),
    error => error.code === "invalid_codex_analysis",
  );
  assert.equal(await readFile(storeFile, "utf8"), before);
  assert.equal(await exists(path.join(root, "product-analysis-history")), false);

  const draftsRoot = path.join(root, "drafts", first.monitor.id);
  await mkdir(draftsRoot, { recursive: true });
  await writeFile(path.join(draftsRoot, "analysis.json"), JSON.stringify(valid));
  await writeFile(path.join(draftsRoot, "request.json"), JSON.stringify({ monitorId: "must_be_ignored" }));
  const discovered = await discoverCodexProductAnalysisDrafts(path.join(root, "drafts"));
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].monitorId, first.monitor.id);
});
