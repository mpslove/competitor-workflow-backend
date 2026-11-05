const DAY_MS = 86_400_000;

export const rankingSources = {
  products: "sales",
  productNew: "new",
  productHot: "hot",
  productVideo: "video",
};

export const lifecycleLabels = {
  first_seen: "首次发现",
  rising: "刚起量",
  rapid_growth: "快速增长",
  exploding: "爆发中",
  stable_hit: "稳定爆款",
  revival: "老品翻红",
  decline: "衰退",
  observing: "持续观察",
};

export function finite(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

export function isoDate(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error("日期无效");
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

export function normalizeProductId(product = {}, fallback = "") {
  const explicit = String(product.id || product.productId || product.product_id || "").trim();
  const urlId = String(product.productUrl || product.product_url || "").match(/\/(?:view\/)?product\/(\d+)/)?.[1];
  const identity = [product.title, product.shop, product.market, product.productUrl || product.product_url]
    .map(value => String(value || "").trim().toLowerCase()).filter(Boolean).join("|");
  let hash = 2166136261;
  for (const character of identity) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  const stableFallback = identity ? `fallback_${(hash >>> 0).toString(16).padStart(8, "0")}` : fallback;
  const value = urlId || explicit || stableFallback;
  return String(value || "").trim();
}

function bestValue(items, key, mode = "max") {
  const values = items.map(item => finite(item[key], Number.NaN)).filter(Number.isFinite);
  if (!values.length) return null;
  return mode === "min" ? Math.min(...values) : Math.max(...values);
}

export function mergeRankingProducts(payload = {}) {
  const grouped = new Map();
  for (const [dataset, source] of Object.entries(rankingSources)) {
    for (const [index, raw] of (Array.isArray(payload[dataset]) ? payload[dataset] : []).entries()) {
      const productId = normalizeProductId(raw, `${source}-${index + 1}`);
      if (!productId) continue;
      const item = { ...raw, productId, source, rank: finite(raw.rank, index + 1) };
      const current = grouped.get(productId) || [];
      current.push(item);
      grouped.set(productId, current);
    }
  }
  return [...grouped.entries()].map(([productId, items]) => {
    const primary = items.find(item => item.source === "sales") || items[0];
    const sources = [...new Set(items.map(item => item.source))];
    return {
      productId,
      title: String(primary.title || items.find(item => item.title)?.title || "未命名商品"),
      market: String(primary.market || items.find(item => item.market)?.market || payload.rankingsMarket || payload.market || ""),
      productUrl: String(primary.productUrl || items.find(item => item.productUrl)?.productUrl || ""),
      imageUrl: String(primary.imageUrl || items.find(item => item.imageUrl)?.imageUrl || ""),
      category: String(primary.category || primary.categoryName || items.find(item => item.category || item.categoryName)?.category || ""),
      shop: String(primary.shop || items.find(item => item.shop)?.shop || ""),
      priceUsd: bestValue(items, "priceUsd", "min"),
      sales: bestValue(items, "sales"),
      totalSales: bestValue(items, "totalSales"),
      gmvUsd: bestValue(items, "gmvUsd"),
      relatedVideos: bestValue(items, "relatedVideos"),
      relatedCreators: bestValue(items, "relatedCreators"),
      videoViews: bestValue(items, "relatedVideoViews"),
      growthRate: bestValue(items, "growthRate"),
      bestRank: Math.min(...items.map(item => finite(item.rank, 999_999))),
      sources,
      sourceRows: items,
    };
  });
}

function ratio(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null;
  return (current - previous) / previous;
}

function historyMetric(history, key) {
  return history.map(item => ({ date: item.date, value: finite(item[key], Number.NaN) })).filter(item => Number.isFinite(item.value));
}

export function classifyLifecycle(history = []) {
  const ordered = [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  if (ordered.length <= 1) return "first_seen";
  const sales = historyMetric(ordered, "sales");
  const videos = historyMetric(ordered, "relatedVideos");
  const latest = sales.at(-1)?.value ?? 0;
  const previous = sales.at(-2)?.value ?? latest;
  const first = sales[0]?.value ?? latest;
  const growth1d = ratio(latest, previous);
  const growthWindow = ratio(latest, first);
  const recentThree = sales.slice(-3).map(item => item.value);
  const declining = recentThree.length === 3 && recentThree[0] > recentThree[1] && recentThree[1] > recentThree[2];
  if (declining || (growth1d != null && growth1d <= -0.18)) return "decline";
  const priorPeak = Math.max(0, ...sales.slice(0, -1).map(item => item.value));
  const priorTrough = Math.min(priorPeak, ...sales.slice(Math.max(0, sales.length - 6), -1).map(item => item.value));
  if (sales.length >= 5 && priorPeak > 0 && priorTrough <= priorPeak * 0.65 && latest >= priorPeak * 0.9 && (growth1d || 0) > 0.2) return "revival";
  const videoGrowth = videos.length >= 2 ? ratio(videos.at(-1).value, videos[0].value) : null;
  if ((growthWindow || 0) >= 1.5 && ((videoGrowth || 0) >= 0.4 || latest >= 1_000)) return "exploding";
  if ((growthWindow || 0) >= 0.55 || (growth1d || 0) >= 0.35) return "rapid_growth";
  if (sales.length >= 7 && latest >= 1_000) {
    const mean = sales.slice(-7).reduce((sum, item) => sum + item.value, 0) / Math.min(7, sales.length);
    if (mean > 0 && Math.abs(latest - mean) / mean <= 0.35) return "stable_hit";
  }
  if ((growthWindow || 0) >= 0.2 || (growth1d || 0) >= 0.15) return "rising";
  return "observing";
}

export function scoreOpportunity(history = [], current = {}) {
  const ordered = [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const latest = { ...(ordered.at(-1) || {}), ...current };
  const earliest = ordered[0] || latest;
  const previous = ordered.at(-2) || earliest;
  const salesNow = finite(latest.sales);
  const growth1d = ratio(salesNow, finite(previous.sales));
  const growthWindow = ratio(salesNow, finite(earliest.sales));
  const videoGrowth = ratio(finite(latest.relatedVideos), finite(earliest.relatedVideos));
  const creatorGrowth = ratio(finite(latest.relatedCreators), finite(earliest.relatedCreators));
  const viewGrowth = ratio(finite(latest.videoViews), finite(earliest.videoViews));
  const sourceCount = new Set(latest.sources || []).size;
  const price = finite(latest.priceUsd, Number.NaN);
  const freshnessDays = ordered.length ? Math.max(0, Math.round((new Date(`${latest.date}T00:00:00+08:00`) - new Date(`${ordered[0].date}T00:00:00+08:00`)) / DAY_MS)) : 0;

  const components = {
    salesMomentum: Math.max(0, Math.min(28, ((growthWindow ?? growth1d ?? 0) + 0.1) * 20)),
    recentAcceleration: Math.max(0, Math.min(18, ((growth1d ?? 0) + 0.05) * 24)),
    contentExpansion: Math.max(0, Math.min(20, Math.max(videoGrowth || 0, creatorGrowth || 0, viewGrowth || 0) * 18)),
    rankingSignal: Math.max(0, Math.min(14, (101 - finite(latest.bestRank, 101)) / 7.2)),
    crossRanking: Math.min(12, sourceCount * 3),
    priceFit: Number.isFinite(price) && price >= 20 && price <= 30 ? 8 : Number.isFinite(price) && price >= 10 && price <= 50 ? 4 : 0,
    freshness: freshnessDays <= 3 ? 6 : freshnessDays <= 7 ? 3 : 0,
  };
  let score = Object.values(components).reduce((sum, value) => sum + value, 0);
  const dataCompleteness = Math.min(1, ordered.length / 7);
  if (ordered.length < 2) score = Math.min(score, 58);
  score = Math.round(Math.max(0, Math.min(100, score)));
  const reasons = [];
  if ((growthWindow || 0) >= 0.5) reasons.push(`窗口销量增长 ${Math.round(growthWindow * 100)}%`);
  else if ((growth1d || 0) >= 0.15) reasons.push(`较前一日增长 ${Math.round(growth1d * 100)}%`);
  if ((videoGrowth || 0) >= 0.25) reasons.push(`关联视频增长 ${Math.round(videoGrowth * 100)}%`);
  if ((creatorGrowth || 0) >= 0.25) reasons.push(`关联达人增长 ${Math.round(creatorGrowth * 100)}%`);
  if (sourceCount >= 2) reasons.push(`同时进入 ${sourceCount} 个郑和榜单`);
  if (Number.isFinite(price) && price >= 20 && price <= 30) reasons.push("价格位于 $20–$30 测品区间");
  if (!reasons.length) reasons.push(ordered.length < 2 ? "首日快照，等待次日趋势确认" : "指标平稳，继续观察");
  return {
    score,
    dataCompleteness,
    components,
    metrics: { growth1d, growthWindow, videoGrowth, creatorGrowth, viewGrowth, sourceCount, freshnessDays },
    reasons,
  };
}

export function detectOpportunityAlerts(history = []) {
  const ordered = [...history].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  const latest = ordered.at(-1);
  if (!latest) return [];
  const alerts = [];
  const sales = ordered.slice(-4).map(item => finite(item.sales));
  if (sales.length >= 4 && sales[0] > sales[1] && sales[1] > sales[2] && sales[2] > sales[3]) {
    alerts.push({ type: "three_day_decline", severity: "high", message: "销量已连续 3 天下降，不建议在未复核内容增量前继续追品。" });
  }
  const creators = ordered.slice(-2).map(item => finite(item.relatedCreators));
  if (creators.length === 2 && creators[0] > 0 && creators[1] / creators[0] >= 3) {
    alerts.push({ type: "creator_crowding", severity: "medium", message: `竞争达人从 ${creators[0]} 增至 ${creators[1]}，拥挤度快速上升。` });
  }
  const prices = ordered.slice(-2).map(item => finite(item.priceUsd, Number.NaN));
  if (prices.every(Number.isFinite) && prices[0] > 0 && prices[1] / prices[0] <= 0.82) {
    alerts.push({ type: "price_drop", severity: "medium", message: `价格较前一日下降 ${Math.round((1 - prices[1] / prices[0]) * 100)}%，关注价格战。` });
  }
  return alerts;
}

export function replicationScore(intelligence = {}) {
  const source = intelligence.replicability || intelligence.replicationValue || {};
  const dimensions = {
    structureSimplicity: finite(source.structureSimplicity),
    creatorIndependence: finite(source.creatorIndependence),
    productTransferability: finite(source.productTransferability || source.catalogTransferability),
    shootingEase: finite(source.shootingEase),
    proofReproducibility: finite(source.proofReproducibility),
  };
  const values = Object.values(dimensions).map(value => Math.max(0, Math.min(100, value)));
  return { score: Math.round(values.reduce((sum, value) => sum + value, 0) / values.length), dimensions };
}

export function structureSignature(analysis = {}) {
  const reusable = analysis.reusableStructure || {};
  const script = analysis.scriptAnalysis || {};
  const plain = (value, fallback) => {
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value)) return value.map(item => plain(item, "")).filter(Boolean).join(" → ") || fallback;
    if (value && typeof value === "object") return value.label || value.name || value.type || value.summary || fallback;
    return fallback;
  };
  const hook = plain(analysis.structurePattern?.hook || analysis.hookAnalysis?.hookType || reusable.hook || script.hook, "未知Hook");
  const body = plain(analysis.structurePattern?.body || reusable.structure || reusable.framework || script.structure, "演示");
  const proof = plain(analysis.structurePattern?.proof || reusable.proof || script.proof, "结果证明");
  const cta = plain(analysis.structurePattern?.cta || reusable.cta || script.cta, "行动引导");
  const textValue = [analysis.structurePattern?.label, hook, body, proof, cta].join(" ").toLowerCase();
  const buckets = [
    ["前后对比型", /前后|对比|before\s*\/?\s*after|transformation/],
    ["痛点解决型", /痛点|问题|problem|solution|解决/],
    ["教程步骤型", /教程|步骤|how\s*to|tutorial|step/],
    ["开箱初体验型", /开箱|unbox|first\s*look|初体验/],
    ["礼品推荐型", /礼品|送礼|gift/],
    ["测评验证型", /评测|测评|review|test|测试/],
    ["功能演示型", /演示|demo|功能|即放即用/],
  ];
  const bucket = buckets.find(([, pattern]) => pattern.test(textValue))?.[0]
    || plain(analysis.structurePattern?.label, "其他结构").slice(0, 40);
  return `pattern:${bucket.toLowerCase()}`;
}
