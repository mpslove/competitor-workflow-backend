const text = value => String(value ?? "").trim();
const numberOrNull = value => value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const unique = values => [...new Set((values || []).filter(value => value !== null && value !== undefined && value !== ""))];
const round = (value, digits = 3) => value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(digits));
const ratio = (value, total) => Number.isFinite(value) && Number.isFinite(total) && total > 0 ? value / total : null;
const productKey = (product, index = 0) => text(product?.id || product?.productId || product?.productUrl) || `__missing_id_${index}`;
const numberField = (record, keys) => {
  for (const key of keys) {
    const value = numberOrNull(record?.[key]);
    if (value !== null) return value;
  }
  return null;
};
const salesOf = product => numberField(product, ["sales7d", "sales", "periodSales"]);
const priceOf = product => numberField(product, ["priceValue", "priceUsd", "price"]);
const creatorOf = product => numberField(product, ["relatedCreators", "relatedCreators7d", "creatorCount"]);
const videoOf = product => numberField(product, ["relatedVideos", "relatedVideos7d", "videoCount"]);
const liveOf = product => numberField(product, ["relatedLives", "relatedLives7d", "liveCount"]);
const structureOf = product => text(product?.productStructure || product?.structure || product?.format || product?.category || product?.categoryName) || "未采集";
const CORRELATION_MINIMUM = 8;
const STRONG_RELATION_MINIMUM = 10;

const MARKET_ALIASES = Object.freeze({
  GLOBAL: "GLOBAL", 全球: "GLOBAL", MY: "马来西亚", MALAYSIA: "马来西亚", 马来西亚: "马来西亚",
  ID: "印尼", IDN: "印尼", INDONESIA: "印尼", 印度尼西亚: "印尼", 印尼: "印尼",
  PH: "菲律宾", PHL: "菲律宾", PHILIPPINES: "菲律宾", 菲律宾: "菲律宾",
  TH: "泰国", THA: "泰国", THAILAND: "泰国", 泰国: "泰国",
  VN: "越南", VNM: "越南", VIETNAM: "越南", 越南: "越南",
  SG: "新加坡", SGP: "新加坡", SINGAPORE: "新加坡", 新加坡: "新加坡",
  US: "美国", USA: "美国", UNITEDSTATES: "美国", 美国: "美国",
  GB: "英国", UK: "英国", GBR: "英国", UNITEDKINGDOM: "英国", 英国: "英国",
  FR: "法国", FRA: "法国", FRANCE: "法国", 法国: "法国",
  DE: "德国", DEU: "德国", GERMANY: "德国", 德国: "德国",
  ES: "西班牙", ESP: "西班牙", SPAIN: "西班牙", 西班牙: "西班牙",
  IT: "意大利", ITA: "意大利", ITALY: "意大利", 意大利: "意大利",
  BR: "巴西", BRA: "巴西", BRAZIL: "巴西", 巴西: "巴西",
  MX: "墨西哥", MEX: "墨西哥", MEXICO: "墨西哥", 墨西哥: "墨西哥",
  JP: "日本", JPN: "日本", JAPAN: "日本", 日本: "日本",
});

const MARKET_CURRENCIES = Object.freeze({
  美国: "USD", 英国: "GBP", 法国: "EUR", 德国: "EUR", 西班牙: "EUR", 意大利: "EUR",
  印尼: "IDR", 马来西亚: "MYR", 菲律宾: "PHP", 泰国: "THB", 越南: "VND", 新加坡: "SGD",
  日本: "JPY", 巴西: "BRL", 墨西哥: "MXN",
});

function normalizeMarket(value) {
  const raw = text(value);
  const key = raw.toUpperCase().replace(/[\s_\-\/]+/g, "");
  return MARKET_ALIASES[key] || raw || "未知市场";
}

function currencyOf(product) {
  const explicit = text(product?.currency || product?.currencyCode).toUpperCase();
  if (explicit) return explicit;
  const raw = text(product?.priceRaw || product?.price);
  if (/\bRM\b/i.test(raw)) return "MYR";
  if (/\bRp\b/i.test(raw)) return "IDR";
  if (/₱/.test(raw)) return "PHP";
  if (/฿/.test(raw)) return "THB";
  if (/₫/.test(raw)) return "VND";
  if (/R\$/.test(raw)) return "BRL";
  if (/£/.test(raw)) return "GBP";
  if (/€/.test(raw)) return "EUR";
  if (/¥|￥/.test(raw)) return normalizeMarket(product?.market) === "日本" ? "JPY" : "CNY";
  return MARKET_CURRENCIES[normalizeMarket(product?.market)] || (raw.includes("$") ? "USD" : "未采集");
}

function quantile(values, q) {
  const rows = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!rows.length) return null;
  const index = (rows.length - 1) * q;
  const lower = Math.floor(index), upper = Math.ceil(index), weight = index - lower;
  return rows[lower] + (rows[upper] - rows[lower]) * weight;
}

function averageRanks(values) {
  const indexed = values.map((value, index) => ({ value, index })).sort((a, b) => a.value - b.value);
  const ranks = Array(values.length);
  for (let start = 0; start < indexed.length;) {
    let end = start + 1;
    while (end < indexed.length && indexed[end].value === indexed[start].value) end += 1;
    const rank = (start + 1 + end) / 2;
    for (let cursor = start; cursor < end; cursor += 1) ranks[indexed[cursor].index] = rank;
    start = end;
  }
  return ranks;
}

function pearson(left, right) {
  if (left.length !== right.length || left.length < 2) return null;
  const leftMean = left.reduce((sum, value) => sum + value, 0) / left.length;
  const rightMean = right.reduce((sum, value) => sum + value, 0) / right.length;
  let numerator = 0, leftSquare = 0, rightSquare = 0;
  for (let index = 0; index < left.length; index += 1) {
    const x = left[index] - leftMean, y = right[index] - rightMean;
    numerator += x * y; leftSquare += x * x; rightSquare += y * y;
  }
  return leftSquare && rightSquare ? numerator / Math.sqrt(leftSquare * rightSquare) : null;
}

function spearman(rows, xSelector, ySelector, minimum = CORRELATION_MINIMUM) {
  const pairs = rows.map(row => [numberOrNull(xSelector(row)), numberOrNull(ySelector(row))]).filter(([x, y]) => x !== null && y !== null);
  if (pairs.length < minimum) return { status: "sample_insufficient", n: pairs.length, value: null, minimum, strongMinimum: STRONG_RELATION_MINIMUM, strongEligible: false };
  const x = pairs.map(pair => pair[0]), y = pairs.map(pair => pair[1]);
  if (unique(x).length < 3 || unique(y).length < 3) return { status: "variation_insufficient", n: pairs.length, value: null, minimum, strongMinimum: STRONG_RELATION_MINIMUM, strongEligible: pairs.length >= STRONG_RELATION_MINIMUM };
  return { status: "calculated", n: pairs.length, value: round(pearson(averageRanks(x), averageRanks(y))), minimum, strongMinimum: STRONG_RELATION_MINIMUM, strongEligible: pairs.length >= STRONG_RELATION_MINIMUM };
}

function correlationInterpretation(name, result) {
  if (result.status === "sample_insufficient") return `${name}只有 ${result.n} 个成对样本（至少需要 ${result.minimum} 个），不可判断关联方向。`;
  if (result.status === "variation_insufficient") return `${name}虽有 ${result.n} 个成对样本，但数值变化不足，不可判断关联方向。`;
  const value = result.value;
  if (!result.strongEligible && Math.abs(value) >= 0.6) return `${name}在 ${result.n} 个样本中出现${value > 0 ? "正向" : "负向"}趋势（Spearman ρ=${value}），但未达到 ${result.strongMinimum} 个样本，不报告“强关系”。`;
  if (value >= 0.6) return `${name}呈较强正向单调关系（Spearman ρ=${value}，n=${result.n}），这是相关性，不代表因果。`;
  if (value <= -0.6) return `${name}呈较强负向单调关系（Spearman ρ=${value}，n=${result.n}），这是相关性，不代表因果。`;
  if (Math.abs(value) < 0.3) return `${name}未呈现稳定单调关系（Spearman ρ=${value}）。`;
  return `${name}呈${value > 0 ? "弱至中等正向" : "弱至中等负向"}关系（Spearman ρ=${value}），需扩大样本复核。`;
}

function parseCollectedAt(monitor, marketAnalysis) {
  const candidates = [marketAnalysis?.collectedAt, monitor?.sourceMeta?.verifiedOfficialProductExport?.collectedAt, monitor?.lastCollectedAt, monitor?.updatedAt];
  for (const value of candidates) {
    const timestamp = Date.parse(text(value));
    if (Number.isFinite(timestamp)) return { value: text(value), timestamp };
  }
  return { value: "未采集", timestamp: null };
}

function listedAtOf(product) {
  for (const key of ["listedAt", "listingTime", "firstListedAt", "estimatedListedAt", "productListedAt"]) {
    const timestamp = Date.parse(text(product?.[key]));
    if (Number.isFinite(timestamp)) return { value: text(product[key]), timestamp };
  }
  return null;
}

function ageDaysOf(product, collectedTimestamp) {
  if (!Number.isFinite(collectedTimestamp)) return null;
  const listed = listedAtOf(product);
  if (!listed) return null;
  return Math.max(0, Math.floor((collectedTimestamp - listed.timestamp) / 86400000));
}

function dedupeCandidates(candidates) {
  const seen = new Set(), rows = [], duplicates = [];
  for (const [index, product] of (candidates || []).entries()) {
    const key = productKey(product, index);
    if (!key.startsWith("__missing_id_") && seen.has(key)) { duplicates.push(key); continue; }
    seen.add(key); rows.push(product);
  }
  return { rows, duplicates: unique(duplicates) };
}

function classificationMap(classifications) {
  return new Map((classifications || []).map((item, index) => [text(item?.productId || item?.id) || `__classification_${index}`, item]));
}

function classificationOf(product, index, byId) {
  return text(byId.get(productKey(product, index))?.classification).toUpperCase();
}

function isCore(product, index, byId) {
  const classification = byId.get(productKey(product, index));
  if (!classification) return false;
  if (typeof classification.includedInCore === "boolean") return classification.includedInCore;
  return ["A", "B"].includes(text(classification.classification).toUpperCase());
}

function shopKey(product) {
  const direct = product?.shopId || product?.sellerId || product?.shop?.id || product?.shopName || product?.sellerName;
  if (direct) return text(direct);
  return typeof product?.shop === "string" || typeof product?.shop === "number" ? text(product.shop) : "";
}

function coverageFor(rows) {
  return {
    productId: fieldCoverage(rows, (row, index) => productKey(row, index).startsWith("__missing_id_") ? null : productKey(row, index)),
    market: fieldCoverage(rows, row => text(row.market) || null),
    shop: fieldCoverage(rows, row => shopKey(row) || null),
    sales: fieldCoverage(rows, salesOf),
    price: fieldCoverage(rows, priceOf),
    listedAt: fieldCoverage(rows, row => listedAtOf(row)?.value || null),
    creators: fieldCoverage(rows, creatorOf),
    videos: fieldCoverage(rows, videoOf),
    lives: fieldCoverage(rows, liveOf),
    structure: fieldCoverage(rows, row => structureOf(row) === "未采集" ? null : structureOf(row)),
  };
}

function concentrationMetrics(rows) {
  const ranked = rows
    .map((row, index) => ({ row, index, sales: salesOf(row) }))
    .filter(item => item.sales !== null && item.sales >= 0)
    .sort((left, right) => right.sales - left.sales);
  const totalSales = ranked.reduce((sum, item) => sum + item.sales, 0);
  const active = ranked.filter(item => item.sales > 0);
  const top = active[0] || null;
  const top1Sales = top?.sales ?? null;
  const top3Sales = active.slice(0, 3).reduce((sum, item) => sum + item.sales, 0);
  const top1Share = totalSales > 0 && top1Sales !== null ? top1Sales / totalSales : null;
  const top3Share = totalSales > 0 ? top3Sales / totalSales : null;
  const residualSales = totalSales > 0 && top1Sales !== null ? totalSales - top1Sales : null;
  const residualShare = totalSales > 0 && residualSales !== null ? residualSales / totalSales : null;
  const shares = totalSales > 0 ? active.map(item => item.sales / totalSales) : [];
  const hhi = shares.length ? shares.reduce((sum, share) => sum + share * share, 0) : null;
  const activeShopKeys = unique(active.map(item => shopKey(item.row)).filter(Boolean));
  const withoutTop1Rows = top ? rows.filter((row, index) => productKey(row, index) !== productKey(top.row, top.index)) : rows.slice();
  return {
    productCount: rows.length,
    salesCollectedCount: ranked.length,
    activeProductCount: active.length,
    activeIndependentShopCount: activeShopKeys.length,
    totalSales: ranked.length ? totalSales : null,
    topProductId: top ? productKey(top.row, top.index) : null,
    top1Sales,
    top1Share: round(top1Share),
    top3Sales: active.length ? top3Sales : null,
    top3Share: round(top3Share),
    hhi: round(hhi, 4),
    effectiveCompetitorCount: hhi ? round(1 / hhi, 2) : null,
    residualSales,
    residualShare: round(residualShare),
    withoutTop1Rows,
  };
}

function evidenceLevel(metrics) {
  if (!metrics || metrics.totalSales === null || metrics.totalSales <= 0) return "no_valid_sales";
  if (metrics.activeIndependentShopCount >= 3 && (metrics.residualShare ?? 0) >= .3) return "multi_point";
  if (metrics.activeIndependentShopCount >= 2 && metrics.activeProductCount >= 2) return "limited";
  return "single_point";
}

function serializableConcentration(metrics = {}) {
  const { withoutTop1Rows: _internalRows, ...result } = metrics;
  return result;
}

function evidenceLevelLabel(level) {
  return ({ multi_point: "达到多点验证门槛", limited: "有限跨店销量证据", single_point: "单点销量证据", no_valid_sales: "无有效销量证据" })[level] || "证据不足";
}

function costEvidenceOf(monitor, profile, marketAnalysis) {
  const sources = [monitor?.costModel, monitor?.costs, monitor?.product, profile?.costModel, profile?.definition, marketAnalysis?.costModel].filter(value => value && typeof value === "object");
  const valueFor = keys => {
    for (const source of sources) {
      for (const key of keys) {
        const value = numberOrNull(source?.[key]);
        if (value !== null) return value;
      }
    }
    return null;
  };
  const contributionProfit = valueFor(["contributionProfit", "unitContributionProfit", "单笔贡献利润"]);
  const productCost = valueFor(["productCost", "unitCost", "cost", "采购成本", "产品成本"]);
  const fulfillmentCost = valueFor(["fulfillmentCost", "shippingCost", "logisticsCost", "仓储履约", "物流费用"]);
  const sellingCost = valueFor(["platformFee", "creatorCommission", "adCost", "tax", "平台费用", "达人佣金", "广告费用", "税费"]);
  const complete = contributionProfit !== null || (productCost !== null && fulfillmentCost !== null && sellingCost !== null);
  return { complete, contributionProfit, productCost, fulfillmentCost, sellingCost };
}

function clampScore(value) {
  return Math.max(0, Math.min(100, round(value, 1)));
}

function fieldCoverage(rows, selector) {
  const collected = rows.filter(row => selector(row) !== null && selector(row) !== undefined && selector(row) !== "").length;
  return { collected, total: rows.length, rate: rows.length ? round(collected / rows.length) : null };
}

function finding({ id, section, fact, interpretation, confidence = "低", evidence = [], action, threshold, status = "calculated" }) {
  return { id, section, status, fact, interpretation, confidence, evidence, ...(action ? { action } : {}), ...(threshold ? { threshold } : {}) };
}

function sumKnown(rows, selector) {
  const values = rows.map(selector).filter(value => value !== null);
  return { value: values.length ? values.reduce((sum, value) => sum + value, 0) : null, count: values.length };
}

function targetMarketOf(monitor, profile, marketAnalysis) {
  return normalizeMarket(marketAnalysis?.targetMarket || monitor?.market || profile?.definition?.targetMarket || "GLOBAL");
}

function confidenceFor(sampleSize, coverage, { medium = 8, high = 20 } = {}) {
  if (sampleSize >= high && (coverage ?? 0) >= 0.8) return "高";
  if (sampleSize >= medium && (coverage ?? 0) >= 0.65) return "中";
  return "低";
}

function groupBy(rows, selector) {
  const groups = new Map();
  for (const row of rows) {
    const key = selector(row);
    const group = groups.get(key) || [];
    group.push(row); groups.set(key, group);
  }
  return groups;
}

function priceBandMetrics(rows) {
  const groups = [];
  for (const [, currencyRows] of groupBy(rows.filter(row => priceOf(row) !== null), row => `${normalizeMarket(row.market)}|${currencyOf(row)}`)) {
    const market = normalizeMarket(currencyRows[0]?.market), currency = currencyOf(currencyRows[0]);
    if (currency === "未采集") continue;
    const prices = currencyRows.map(priceOf), q33 = quantile(prices, 1 / 3), q67 = quantile(prices, 2 / 3);
    const buckets = [
      { label: "低价分位", rows: currencyRows.filter(row => priceOf(row) <= q33) },
      { label: "中价分位", rows: currencyRows.filter(row => priceOf(row) > q33 && priceOf(row) <= q67) },
      { label: "高价分位", rows: currencyRows.filter(row => priceOf(row) > q67) },
    ].filter(bucket => bucket.rows.length);
    groups.push({ market, currency, sampleSize: currencyRows.length, q33: round(q33, 2), q67: round(q67, 2), bands: buckets.map(bucket => {
      const sales = sumKnown(bucket.rows, salesOf);
      return { label: bucket.label, productCount: bucket.rows.length, salesCollectedCount: sales.count, periodSales: sales.value, salesPerProduct: sales.value === null ? null : round(sales.value / bucket.rows.length, 2), activeRate: sales.count ? round(bucket.rows.filter(row => (salesOf(row) || 0) > 0).length / sales.count) : null };
    }) });
  }
  return groups;
}

function ageBandMetrics(rows, collectedTimestamp) {
  const definitions = [["0–30天", 0, 30], ["31–90天", 31, 90], ["91–180天", 91, 180], ["181–365天", 181, 365], ["365天以上", 366, Infinity]];
  return definitions.map(([label, min, max]) => {
    const members = rows.filter(row => { const age = ageDaysOf(row, collectedTimestamp); return age !== null && age >= min && age <= max; });
    const sales = sumKnown(members, salesOf);
    return { label, productCount: members.length, salesCollectedCount: sales.count, periodSales: sales.value, salesPerProduct: members.length && sales.value !== null ? round(sales.value / members.length, 2) : null };
  }).filter(row => row.productCount);
}

function marketMetrics(rows, collectedTimestamp) {
  return [...groupBy(rows, row => normalizeMarket(row.market)).entries()].map(([market, products]) => {
    const shops = unique(products.map(shopKey).filter(Boolean));
    const sales = sumKnown(products, salesOf), ages = products.map(row => ageDaysOf(row, collectedTimestamp)).filter(value => value !== null);
    const concentration = concentrationMetrics(products);
    return {
      market, productCount: products.length, shopCount: shops.length, salesCollectedCount: sales.count,
      periodSales: sales.value, productEfficiency: sales.value === null ? null : round(sales.value / products.length, 2),
      shopEfficiency: sales.value === null || !shops.length ? null : round(sales.value / shops.length, 2),
      activeRate: sales.count ? round(products.filter(row => (salesOf(row) || 0) > 0).length / sales.count) : null,
      activeIndependentShopCount: concentration.activeIndependentShopCount,
      top1Share: concentration.top1Share,
      top3Share: concentration.top3Share,
      hhi: concentration.hhi,
      effectiveCompetitorCount: concentration.effectiveCompetitorCount,
      residualShare: concentration.residualShare,
      listedAgeCoverage: round(ages.length / products.length), medianAgeDays: ages.length ? round(quantile(ages, .5), 0) : null,
      currencies: unique(products.map(currencyOf).filter(value => value !== "未采集")),
      maturity: products.length >= 8 && concentration.activeIndependentShopCount >= 4 && sales.count / products.length >= .8 ? "样本相对成熟" : products.length >= 3 && concentration.activeIndependentShopCount >= 2 ? "有限样本" : "单点/稀疏样本",
    };
  }).sort((left, right) => (right.productEfficiency || 0) - (left.productEfficiency || 0));
}

function structureMetrics(rows) {
  return [...groupBy(rows, structureOf).entries()].map(([structure, products]) => {
    const sales = sumKnown(products, salesOf), shops = unique(products.map(row => text(row.shop)).filter(Boolean));
    return { structure, productCount: products.length, shopCount: shops.length, salesCollectedCount: sales.count, periodSales: sales.value, salesPerProduct: sales.value === null ? null : round(sales.value / products.length, 2), activeRate: sales.count ? round(products.filter(row => (salesOf(row) || 0) > 0).length / sales.count) : null };
  }).sort((left, right) => (right.salesPerProduct || 0) - (left.salesPerProduct || 0));
}

function anomalyRows(rows) {
  const results = [];
  for (const [groupKey, group] of groupBy(rows, row => `${normalizeMarket(row.market)}|${currencyOf(row)}`)) {
    const salesValues = group.map(salesOf).filter(value => value !== null);
    const priceValues = group.map(priceOf).filter(value => value !== null);
    const salesQ1 = quantile(salesValues, .25), salesQ3 = quantile(salesValues, .75), salesIqr = salesQ1 === null ? null : salesQ3 - salesQ1;
    const priceQ1 = quantile(priceValues, .25), priceQ3 = quantile(priceValues, .75), priceIqr = priceQ1 === null ? null : priceQ3 - priceQ1;
    for (const row of group) {
      const reasons = [], sales = salesOf(row), price = priceOf(row);
      if (group.length >= 4 && sales !== null && salesIqr !== null && sales > salesQ3 + 1.5 * salesIqr) reasons.push("销量高于同市场同币种IQR上界");
      if (group.length >= 4 && price !== null && priceIqr !== null && (price < Math.max(0, priceQ1 - 1.5 * priceIqr) || price > priceQ3 + 1.5 * priceIqr)) reasons.push("价格超出同市场同币种IQR范围");
      if (reasons.length) results.push({ productId: productKey(row), title: text(row.title || row.name) || "未命名商品", market: normalizeMarket(row.market), currency: currencyOf(row), price, sales, reasons });
    }
  }
  return results;
}

/**
 * 从当前商品的官方导出A/B候选中生成统计与规则洞察。
 * 该函数只消费传入事实，不访问浏览器、网络或文件，也不生成不存在的数据。
 */
export function buildProductAnalysisInsights({ monitor = {}, profile = {}, marketAnalysis = {}, classifications = [], candidates = [] } = {}) {
  const deduped = dedupeCandidates(candidates), byId = classificationMap(classifications);
  const core = deduped.rows.filter((product, index) => isCore(product, index, byId));
  const targetMarket = targetMarketOf(monitor, profile, marketAnalysis);
  const targetRows = targetMarket === "GLOBAL" ? core : core.filter(row => normalizeMarket(row.market) === targetMarket);
  const targetARows = targetRows.filter((product, index) => classificationOf(product, deduped.rows.indexOf(product), byId) === "A");
  const collected = parseCollectedAt(monitor, marketAnalysis);
  const findings = [];
  const add = input => findings.push(finding(input));

  const coreCoverage = coverageFor(core);
  const targetCoverage = coverageFor(targetRows);
  // 对外的 coverage 明确代表目标市场范围；全体 A/B 覆盖率单独放在 coreCoverage，防止出现“185/6”之类跨范围分子/分母。
  const coverage = targetCoverage;
  const rawSales = sumKnown(deduped.rows, salesOf), coreSales = sumKnown(core, salesOf);
  const excludedKnownSales = rawSales.value === null || coreSales.value === null ? null : rawSales.value - coreSales.value;
  add({ id: "cleaning-impact", section: "dataCleaning", fact: `官方候选 ${candidates.length} 行，按稳定商品键去重后 ${deduped.rows.length} 行，A/B正式样本 ${core.length} 行；排除 ${deduped.rows.length - core.length} 行。`, interpretation: rawSales.value === null ? "销量字段未采集完整，无法量化清洗前后销量影响。" : `已采集销量口径中，A/B保留 ${coreSales.value ?? "未采集"}，被排除样本对应 ${excludedKnownSales ?? "未采集"}；排除项不参与当前商品结论。`, confidence: confidenceFor(core.length, coreCoverage.sales.rate), evidence: [{ rawRows: candidates.length, deduplicatedRows: deduped.rows.length, duplicateIds: deduped.duplicates, coreRows: core.length, excludedRows: deduped.rows.length - core.length, fieldCoverage: coreCoverage, targetFieldCoverage: targetCoverage }] });

  if (!core.length) {
    add({ id: "core-sample-missing", section: "dataCleaning", status: "not_collected", fact: "当前没有可用的A/B正式样本。", interpretation: "不能计算目标市场、价格、结构、年龄或内容关联；C/D/E不可替代A/B进入正式结论。", confidence: "低", evidence: [], action: "复核当前商品定义与A/B分类，补充可验证的直接同款或高度相似商品。" });
  }

  const targetConcentration = concentrationMetrics(targetRows);
  const targetSales = { value: targetConcentration.totalSales, count: targetConcentration.salesCollectedCount };
  const targetEvidenceLevel = evidenceLevel(targetConcentration);
  const targetConfidence = targetMarket === "GLOBAL" ? "低" : confidenceFor(targetRows.length, coverage.sales.rate);
  if (targetSales.count && targetSales.value > 0) {
    const isMultiPoint = targetEvidenceLevel === "multi_point";
    add({
      id: "target-top1-dependence",
      section: "coreMarket",
      fact: `${targetMarket} A/B样本 ${targetRows.length} 个，${targetSales.count} 个周期销量已采集，其中 ${targetConcentration.activeProductCount} 个大于0；活跃独立店铺 ${targetConcentration.activeIndependentShopCount} 家。TOP1/TOP3销量占比分别为 ${round((targetConcentration.top1Share || 0) * 100, 1)}%/${round((targetConcentration.top3Share || 0) * 100, 1)}%，HHI ${targetConcentration.hhi ?? "未采集"}、有效竞争者数 ${targetConcentration.effectiveCompetitorCount ?? "未采集"}；去TOP1后剩余销量 ${targetConcentration.residualSales}，占 ${round((targetConcentration.residualShare || 0) * 100, 1)}%。`,
      interpretation: isMultiPoint
        ? "同时满足至少3家独立活跃店铺、且去TOP1后仍保留至少30%销量，达到多点验证门槛。"
        : `当前仅为${evidenceLevelLabel(targetEvidenceLevel)}；未同时满足“至少3家独立活跃店铺”和“去TOP1剩余销量≥30%”，不能称为多点验证。`,
      confidence: targetConfidence,
      evidence: [{ ...serializableConcentration(targetConcentration), evidenceLevel: targetEvidenceLevel, multiPointValidated: isMultiPoint }],
      action: isMultiPoint ? "在第二个相邻同周期复核跨店销量是否保持，再决定扩大测试。" : "先验证非头部、不同店铺商品能否获得成交，再决定是否扩大测试。",
      threshold: "多点验证必须同时满足：独立活跃店铺≥3、去TOP1剩余销量占比≥30%；TOP1销量占比≥70%视为高单点依赖。",
    });
  } else {
    add({ id: "target-top1-dependence", section: "coreMarket", status: "not_collected", fact: `${targetMarket} A/B样本没有大于0的可用周期销量。`, interpretation: "不可判断头部依赖或去TOP1后的真实承接能力，更不能称为多点验证。", confidence: "低", evidence: [{ ...serializableConcentration(targetConcentration), salesCoverage: coverage.sales, evidenceLevel: targetEvidenceLevel, multiPointValidated: false }], action: "补充同周期销量字段。" });
  }

  const shopGroups = groupBy(targetRows.filter(row => shopKey(row)), shopKey);
  const shopSales = [...shopGroups.entries()].map(([shop, rows]) => ({ shop, sales: sumKnown(rows, salesOf).value, productCount: rows.length })).filter(row => row.sales !== null).sort((a, b) => b.sales - a.sales);
  if (shopSales.length && targetSales.value) {
    const share = shopSales[0].sales / targetSales.value;
    add({ id: "target-shop-concentration", section: "coreMarket", fact: `${targetMarket}共识别 ${shopGroups.size} 家A/B店铺，其中 ${targetConcentration.activeIndependentShopCount} 家有销量；头部店铺“${shopSales[0].shop}”贡献 ${round(share * 100, 1)}% 的已采集销量。`, interpretation: share >= .7 ? "市场销量高度集中在单一店铺，可能受店铺势能或投放影响，不能只归因于商品结构。" : targetEvidenceLevel === "multi_point" ? "活跃店铺数量与去TOP1剩余销量同时达标，跨店需求通过当前批次的多点门槛。" : "店铺名义数量不等于活跃独立店铺；当前未达到多点验证门槛。", confidence: targetMarket === "GLOBAL" ? "低" : confidenceFor(targetConcentration.activeIndependentShopCount, coverage.shop.rate, { medium: 3, high: 6 }), evidence: [{ shopCount: shopGroups.size, activeIndependentShopCount: targetConcentration.activeIndependentShopCount, shops: shopSales.slice(0, 5), top1ShopShare: round(share), residualShare: targetConcentration.residualShare, multiPointValidated: targetEvidenceLevel === "multi_point" }], threshold: "TOP1店铺销量占比≥70%视为高度集中；跨店多点验证仍须满足活跃独立店铺≥3且去TOP1剩余销量≥30%。" });
  } else {
    add({ id: "target-shop-concentration", section: "coreMarket", status: "not_collected", fact: `${targetMarket}店铺或销量字段不足。`, interpretation: "不可判断销量是否由单一店铺驱动。", confidence: "低", evidence: [{ shopCoverage: coverage.shop, salesCoverage: coverage.sales }] });
  }

  const aOnlyConcentration = concentrationMetrics(targetARows);
  const withoutTop1Concentration = concentrationMetrics(targetConcentration.withoutTop1Rows);
  const aOnlyLevel = evidenceLevel(aOnlyConcentration);
  const withoutTop1Level = evidenceLevel(withoutTop1Concentration);
  const scopeConclusionFlipped = aOnlyLevel !== targetEvidenceLevel;
  const top1ConclusionFlipped = targetEvidenceLevel !== withoutTop1Level;
  const sensitivityFragile = scopeConclusionFlipped || top1ConclusionFlipped || (targetConcentration.top1Share ?? 0) >= .7;
  add({
    id: "scope-and-top1-sensitivity",
    section: "decision",
    status: targetSales.value > 0 ? "calculated" : "sample_insufficient",
    fact: `A-only：${targetARows.length} 个样本、${aOnlyConcentration.activeIndependentShopCount} 家活跃独立店铺、${evidenceLevelLabel(aOnlyLevel)}；A+B：${targetRows.length} 个样本、${targetConcentration.activeIndependentShopCount} 家活跃独立店铺、${evidenceLevelLabel(targetEvidenceLevel)}。含TOP1为${evidenceLevelLabel(targetEvidenceLevel)}，去TOP1后为${evidenceLevelLabel(withoutTop1Level)}。`,
    interpretation: sensitivityFragile
      ? `结论对${[scopeConclusionFlipped ? "A-only/A+B口径" : "", top1ConclusionFlipped ? "是否含TOP1" : "", (targetConcentration.top1Share ?? 0) >= .7 ? "头部集中" : ""].filter(Boolean).join("、")}敏感，${scopeConclusionFlipped || top1ConclusionFlipped ? "口径变化造成结论翻转，" : ""}应明确标记为“脆弱”，不能把当前结论外推为稳定市场规律。`
      : "A-only/A+B及去TOP1口径下的证据等级未翻转，当前结论对这两项口径相对稳定；仍需相邻周期复核。",
    confidence: targetMarket === "GLOBAL" ? "低" : confidenceFor(Math.min(targetRows.length, Math.max(targetARows.length, 1)), Math.min(coverage.sales.rate || 0, coverage.shop.rate || 0)),
    evidence: [{
      aOnly: { ...serializableConcentration(aOnlyConcentration), evidenceLevel: aOnlyLevel },
      aPlusB: { ...serializableConcentration(targetConcentration), evidenceLevel: targetEvidenceLevel },
      withoutTop1: { ...serializableConcentration(withoutTop1Concentration), evidenceLevel: withoutTop1Level },
      scopeConclusionFlipped,
      top1ConclusionFlipped,
      fragile: sensitivityFragile,
    }],
    action: sensitivityFragile ? "决策采用更保守口径：优先看A-only和去TOP1结果，并补充不同店铺的直接同款成交证据。" : "下一相邻周期按相同A/B规则重算敏感性。",
    threshold: "A-only与A+B、含TOP1与去TOP1任一证据等级翻转，或TOP1占比≥70%，均标记为脆弱。",
  });

  const priceGroups = priceBandMetrics(targetRows);
  if (!priceGroups.length) {
    add({ id: "price-sales-relationship", section: "priceAnalysis", status: "not_collected", fact: `${targetMarket}没有同币种价格×销量成对样本。`, interpretation: "不可判断提价、降价与销量之间的关系，也不能生成价格分位段效率。", confidence: "低", evidence: [{ priceCoverage: coverage.price, salesCoverage: coverage.sales }] });
  } else {
    for (const group of priceGroups) {
      const rows = targetRows.filter(row => normalizeMarket(row.market) === group.market && currencyOf(row) === group.currency && priceOf(row) !== null);
      const correlation = spearman(rows, priceOf, salesOf);
      const strongDirectional = correlation.strongEligible && correlation.value !== null && Math.abs(correlation.value) >= .6;
      add({ id: `price-sales-${group.currency}`, section: "priceAnalysis", status: correlation.status, fact: `${targetMarket} ${group.currency} 有 ${correlation.n} 个价格×销量成对样本；${correlationInterpretation("价格与销量", correlation)}`, interpretation: strongDirectional && correlation.value <= -.6 ? "样本内高价商品销量偏低，测试价应优先围绕主流/低价分位做小步验证；不能直接认定降价会带来销量。" : strongDirectional && correlation.value >= .6 ? "样本内高价商品销量也较高，可能存在产品、店铺或内容质量混杂；不能据此认定溢价已经成立。" : "当前证据不足以把价格作为销量差异的主要解释变量。", confidence: targetMarket === "GLOBAL" ? "低" : confidenceFor(correlation.n, Math.min(coverage.price.rate || 0, coverage.sales.rate || 0)), evidence: [{ currency: group.currency, spearman: correlation, bands: group.bands, q33: group.q33, q67: group.q67 }], action: "同一SKU、同一内容和相近流量条件下做单变量价格测试。", threshold: "至少8个成对样本且价格、销量各有3个以上不同值才计算Spearman；至少10个样本且|ρ|≥0.6才报告较强关系。" });
    }
  }

  const ageRows = targetRows.filter(row => ageDaysOf(row, collected.timestamp) !== null);
  const ageCorrelation = spearman(ageRows, row => ageDaysOf(row, collected.timestamp), salesOf);
  const ageStrongDirectional = ageCorrelation.strongEligible && ageCorrelation.value !== null && Math.abs(ageCorrelation.value) >= .6;
  add({ id: "listing-age-sales", section: "productAge", status: collected.timestamp === null ? "not_collected" : ageCorrelation.status, fact: collected.timestamp === null ? "官方导出的 collectedAt 未采集，不能计算商品年龄。" : `${targetMarket}以 ${collected.value} 为年龄基准，有 ${ageRows.length}/${targetRows.length} 个A/B样本可计算上架年龄；${correlationInterpretation("上架年龄与销量", ageCorrelation)}`, interpretation: ageStrongDirectional && ageCorrelation.value >= .6 ? "老链接在样本内更占优势，新品进入时需把评价、内容积累和店铺历史作为门槛。" : ageStrongDirectional && ageCorrelation.value <= -.6 ? "较新链接在样本内销量更高，可能存在新品窗口，但仍需相邻周期验证。" : "不能把商品年龄视为当前销量差异的主要解释。", confidence: targetMarket === "GLOBAL" ? "低" : confidenceFor(ageRows.length, coverage.listedAt.rate), evidence: [{ collectedAt: collected.value, listedAtCoverage: coverage.listedAt, spearman: ageCorrelation, ageBands: ageBandMetrics(targetRows, collected.timestamp) }], action: "比较同结构新品与老品的下一周期销量和内容增量。", threshold: "至少8个年龄×销量成对样本才计算；至少10个样本且|ρ|≥0.6才报告较强关系。" });

  for (const metric of [{ id: "creator-sales", label: "达人覆盖", selector: creatorOf }, { id: "video-sales", label: "视频覆盖", selector: videoOf }]) {
    const correlation = spearman(targetRows, metric.selector, salesOf);
    const strongDirectional = correlation.strongEligible && correlation.value !== null && Math.abs(correlation.value) >= .6;
    const metricCoverage = metric.selector === creatorOf ? coverage.creators : coverage.videos;
    add({ id: metric.id, section: "content", status: correlation.status, fact: `${targetMarket}${metric.label}字段覆盖 ${metricCoverage.collected}/${targetRows.length}；${correlationInterpretation(`${metric.label}与销量`, correlation)}`, interpretation: strongDirectional && correlation.value >= .6 ? `${metric.label}与销量同步较强，但无法证明内容数量导致销量；也可能是销量高的商品吸引更多内容。` : strongDirectional && correlation.value <= -.6 ? `${metric.label}多并未对应更高销量，需检查内容质量、发布时间和商品匹配。` : `当前不能把${metric.label}作为销量差异的稳定解释。`, confidence: targetMarket === "GLOBAL" ? "低" : confidenceFor(correlation.n, metricCoverage.rate), evidence: [{ spearman: correlation, coverage: metricCoverage }], action: "下一周期同时记录新增内容、发布时间和销量变化，再验证先后关系。", threshold: "至少8个成对样本且两项指标各有3个以上不同值；至少10个样本且|ρ|≥0.6才报告较强关系；相关不等于因果。" });
  }

  const structures = structureMetrics(targetRows);
  if (structures.length < 2 || structures.filter(row => row.productCount >= 2 && row.salesCollectedCount >= 2).length < 2) {
    add({ id: "structure-efficiency", section: "productStructure", status: "sample_insufficient", fact: `${targetMarket}识别到 ${structures.length} 种结构，但满足“至少2个商品且有销量”的可比结构不足2种。`, interpretation: "不可把某一结构的单个爆品视为结构效率更高。", confidence: "低", evidence: [{ structures }], action: "每个待比较结构至少补充2个有同周期销量的A/B商品。" });
  } else {
    const comparable = structures.filter(row => row.productCount >= 2 && row.salesCollectedCount >= 2);
    add({ id: "structure-efficiency", section: "productStructure", fact: `${targetMarket}可比较 ${comparable.length} 种结构；按单商品周期销量，最高为“${comparable[0].structure}”(${comparable[0].salesPerProduct})。`, interpretation: comparable[0].salesPerProduct >= (comparable[1].salesPerProduct || 0) * 1.5 ? "领先结构效率明显更高，但仍需排除店铺和内容资源差异。" : "结构间效率差异有限，暂不支持只押注单一结构。", confidence: confidenceFor(targetRows.length, coverage.structure.rate), evidence: [{ structures: comparable }], action: "用相近店铺、内容和价格条件对两种结构做单变量测试。", threshold: "每个结构至少2个有销量样本；领先效率≥第二名1.5倍才标记明显差异。" });
  }

  const markets = marketMetrics(core, collected.timestamp), targetMetrics = markets.find(row => row.market === targetMarket) || null;
  const references = markets.filter(row => row.market !== targetMarket && row.market !== "未知市场" && row.market !== "GLOBAL");
  const strongestReference = references[0] || null;
  if (targetMarket === "GLOBAL") {
    add({ id: "cross-market-efficiency", section: "crossMarket", status: "target_missing", fact: "档案目标市场为GLOBAL。", interpretation: "可展示各市场商品/店铺销量效率，但不能形成一个明确目标市场与参考市场的进入比较。", confidence: "低", evidence: [{ markets, monetaryComparison: "disabled" }], action: "指定一个目标国家/地区。" });
  } else if (!targetMetrics || !strongestReference) {
    add({ id: "cross-market-efficiency", section: "crossMarket", status: "sample_insufficient", fact: `目标市场或参考市场A/B样本不足；当前可识别市场 ${markets.length} 个。`, interpretation: "不可形成跨市场效率或成熟度结论。不同币种价格与GMV仍不做比较。", confidence: "低", evidence: [{ markets, monetaryComparison: "disabled" }] });
  } else {
    const relative = targetMetrics.productEfficiency !== null && strongestReference.productEfficiency ? targetMetrics.productEfficiency / strongestReference.productEfficiency : null;
    add({ id: "cross-market-efficiency", section: "crossMarket", fact: `${targetMarket}为${targetMetrics.maturity}，单商品销量效率 ${targetMetrics.productEfficiency ?? "未采集"}、单店销量效率 ${targetMetrics.shopEfficiency ?? "未采集"}；参考市场${strongestReference.market}为${strongestReference.maturity}，对应效率 ${strongestReference.productEfficiency ?? "未采集"}/${strongestReference.shopEfficiency ?? "未采集"}。`, interpretation: relative === null ? "销量字段不足，不能比较效率。" : relative >= 1.2 ? "目标市场样本内数量效率高于当前参考市场，但需同时检查样本量和头部依赖。" : relative <= .8 ? "目标市场样本内数量效率偏低，进入前应先验证产品、内容或店铺条件差异。" : "目标与参考市场数量效率接近，暂不支持明显市场优先级差异。", confidence: confidenceFor(Math.min(targetMetrics.productCount, strongestReference.productCount), Math.min(targetMetrics.salesCollectedCount / targetMetrics.productCount, strongestReference.salesCollectedCount / strongestReference.productCount), { medium: 3, high: 8 }), evidence: [{ target: targetMetrics, reference: strongestReference, targetToReferenceProductEfficiencyRatio: round(relative), monetaryComparison: "disabled", reason: "不同币种价格与GMV不直接比较或汇总" }], threshold: "只比较相同统计周期的销量/商品数、销量/店铺数和成熟度；不跨币种比较价格或GMV。" });
  }

  const anomalies = anomalyRows(core);
  add({ id: "anomalies", section: "anomalies", status: anomalies.length ? "calculated" : "none_detected", fact: anomalies.length ? `A/B样本识别到 ${anomalies.length} 个同市场同币种统计异常点。` : "未识别到满足IQR规则的价格或销量异常点。", interpretation: anomalies.length ? "异常点可能是爆品、规格差异、促销或数据口径问题，核验前不能用于外推。" : core.length < 4 ? "样本少于4个时IQR识别能力有限，“未发现”不等于没有异常。" : "当前未见明显统计异常，但仍需核查字段口径。", confidence: core.length >= 8 ? "中" : "低", evidence: [{ anomalies }], action: anomalies.length ? "逐条核验商品规格、促销、统计周期和商品链接。" : undefined, threshold: "同市场同币种至少4个样本；销量高于Q3+1.5×IQR或价格超出IQR边界。" });

  const counterEvidence = [];
  const topFinding = findings.find(item => item.id === "target-top1-dependence");
  if (topFinding?.evidence?.[0]?.top1Share >= .7) counterEvidence.push("目标市场销量被TOP1主导，市场需求可能不可复制。 ");
  if (targetMarket === "GLOBAL") counterEvidence.push("档案目标市场为GLOBAL，无法形成单一目标市场的进入判断，所有目标市场结论最高为低置信度。");
  if (targetRows.length < 5) counterEvidence.push(`目标市场A/B样本仅 ${targetRows.length} 个，所有进入结论都属于低置信度。`);
  if ((coverage.sales.rate || 0) < .8) counterEvidence.push(`销量覆盖率仅 ${round((coverage.sales.rate || 0) * 100, 1)}%，效率和集中度可能偏差。`);
  if ((coverage.price.rate || 0) < .8) counterEvidence.push(`价格覆盖率仅 ${round((coverage.price.rate || 0) * 100, 1)}%，价格关联不可稳定判断。`);
  if (targetEvidenceLevel !== "multi_point") counterEvidence.push(`当前为${evidenceLevelLabel(targetEvidenceLevel)}，未达到“3家活跃独立店铺且去TOP1剩余销量≥30%”的多点验证硬门槛。`);
  if (sensitivityFragile) counterEvidence.push("A-only/A+B或含/去TOP1敏感性显示结论脆弱，应采用更保守口径。");
  const priceFindings = findings.filter(item => item.id.startsWith("price-sales-"));
  if (priceFindings.length && priceFindings.every(item => item.status !== "calculated")) counterEvidence.push("价格×销量有效样本不足，没有证据支持具体价格策略。 ");
  const costEvidence = costEvidenceOf(monitor, profile, marketAnalysis);
  if (!costEvidence.complete) counterEvidence.push("成本与贡献利润未补齐，不能形成正式Go。");

  const aShare = targetRows.length ? targetARows.length / targetRows.length : 0;
  const essentialCoverage = [coverage.market.rate, coverage.shop.rate, coverage.sales.rate, coverage.price.rate].filter(value => value !== null);
  const meanEssentialCoverage = essentialCoverage.length ? essentialCoverage.reduce((sum, value) => sum + value, 0) / essentialCoverage.length : 0;
  const evidenceScoreComponents = {
    sampleSize: round(Math.min(targetRows.length / 10, 1) * 20, 1),
    activeIndependentShops: round(Math.min(targetConcentration.activeIndependentShopCount / 3, 1) * 15, 1),
    directMatchShare: round(aShare * 20, 1),
    essentialFieldCoverage: round(meanEssentialCoverage * 15, 1),
    residualDemand: round(Math.min((targetConcentration.residualShare || 0) / .3, 1) * 10, 1),
    targetMarketSpecified: targetMarket === "GLOBAL" ? 0 : 10,
    comparablePeriod: collected.timestamp !== null && targetSales.count > 0 ? 10 : 0,
  };
  const evidenceScore = clampScore(Object.values(evidenceScoreComponents).reduce((sum, value) => sum + value, 0));
  const hardGates = [
    { id: "target-market-specified", label: "明确目标国家/地区", passed: targetMarket !== "GLOBAL", evidence: targetMarket },
    { id: "valid-sales", label: "目标市场存在有效周期销量", passed: targetSales.value !== null && targetSales.value > 0, evidence: targetSales.value ?? "未采集" },
    { id: "multi-point-demand", label: "多点销量验证", passed: targetEvidenceLevel === "multi_point", evidence: `${targetConcentration.activeIndependentShopCount}家活跃店铺；去TOP1 ${round((targetConcentration.residualShare || 0) * 100, 1)}%` },
    { id: "sensitivity-stable", label: "A/B与TOP1敏感性稳定", passed: !sensitivityFragile, evidence: sensitivityFragile ? "脆弱" : "未翻转" },
    { id: "cost-and-profit", label: "成本与贡献利润完整", passed: costEvidence.complete, evidence: costEvidence.complete ? "已提供可计算成本证据" : "未采集" },
  ];
  const formalGoEligible = evidenceScore >= 80 && hardGates.every(gate => gate.passed);
  let verdict = "证据不足，暂不进入规模化决策";
  if (formalGoEligible) verdict = "达到规则层正式Go门槛，仍需业务审批";
  else if (targetMarket === "GLOBAL") verdict = "目标市场未指定，只能形成全球扫描洞察";
  else if (evidenceScore >= 50 && targetRows.length >= CORRELATION_MINIMUM && targetConcentration.activeIndependentShopCount >= 2 && targetSales.value > 0) verdict = sensitivityFragile ? "可做受控小测，但结论脆弱" : "可进入条件式低预算验证";
  else if (targetSales.value > 0) verdict = "只建议低预算验证";
  const overallConfidence = targetMarket === "GLOBAL" || evidenceScore < 50 || sensitivityFragile ? "低" : evidenceScore >= 75 ? "高" : "中";
  const overallDecision = {
    verdict, confidence: overallConfidence, evidenceScore, evidenceScoreMaximum: 100, evidenceScoreComponents, hardGates, formalGoEligible, costEvidence,
    rationale: targetSales.value === null ? `${targetMarket}销量未采集，无法形成市场强弱判断。` : `${targetMarket}有 ${targetRows.length} 个A/B样本、${targetSales.count} 个销量有效样本，已采集周期销量 ${targetSales.value}；${evidenceLevelLabel(targetEvidenceLevel)}。`,
    counterEvidence,
    actions: [
      { priority: "P0", action: targetRows.length < 8 ? "补足至少8个目标市场A/B有效样本后再判断变量关联。" : "选择非TOP1、不同店铺商品验证需求是否可复制。", trigger: targetRows.length < 8 ? "目标市场A/B样本<8" : "下一次同周期采集" },
      { priority: "P0", action: "补齐产品、履约、平台、佣金、广告、税费与退款损耗，计算单笔贡献利润。", trigger: costEvidence.complete ? "成本变化时复核" : "正式Go前" },
      { priority: "P1", action: "执行同SKU、同内容条件下的单变量价格测试。", trigger: "价格×销量成对样本≥8且当前售价/成本已补齐" },
      { priority: "P1", action: "记录新增视频/达人发生时间与下一周期销量，验证先后关系。", trigger: "存在逐行内容明细且可形成相邻同周期观察" },
    ],
    stopConditions: ["连续两个同周期观察窗口去TOP1后销量仍接近0", "贡献利润未达标", "退款/合规风险超过业务阈值"],
  };
  add({ id: "counter-evidence", section: "decision", fact: counterEvidence.length ? `识别到 ${counterEvidence.length} 条限制或反证。` : "当前规则未识别到新增反证，但不代表风险已排除。", interpretation: counterEvidence.join("；") || "仍需用成本、转化、退款与相邻周期数据验证。", confidence: overallConfidence, evidence: [{ counterEvidence }] });

  if (targetMarket === "GLOBAL") {
    for (const item of findings) item.confidence = "低";
  }
  const sectionInsights = Object.fromEntries([...new Set(findings.map(item => item.section))].map(section => [section, findings.filter(item => item.section === section)]));
  return {
    schemaVersion: "product-analysis-insights.v2",
    mode: "statistical_rule_analysis",
    generatedFrom: { targetMarket, collectedAt: collected.value, rawCandidateCount: candidates.length, deduplicatedCandidateCount: deduped.rows.length, coreCandidateCount: core.length, targetCandidateCount: targetRows.length },
    coverage,
    targetCoverage,
    coreCoverage,
    concentration: { target: serializableConcentration(targetConcentration), aOnly: serializableConcentration(aOnlyConcentration), withoutTop1: serializableConcentration(withoutTop1Concentration) },
    sensitivity: { scopeConclusionFlipped, top1ConclusionFlipped, fragile: sensitivityFragile, aOnlyLevel, aPlusBLevel: targetEvidenceLevel, withoutTop1Level },
    findings,
    sectionInsights,
    overallDecision,
  };
}
