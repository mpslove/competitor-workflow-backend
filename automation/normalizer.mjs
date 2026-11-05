import { createHash } from "node:crypto";

const aliases = {
  title: ["title", "video_title", "视频标题", "标题", "video name", "description", "描述"],
  videoUrl: ["video_url", "video link", "视频链接", "链接", "url", "tiktok url"],
  coverUrl: ["cover_url", "cover", "thumbnail_url", "thumbnail", "poster_url", "视频封面", "封面链接"],
  videoId: ["video_id", "视频id", "视频 id", "id", "item_id", "aweme_id"],
  productName: ["product_name", "商品名称", "产品名称", "product", "商品", "带货商品标题"],
  productUrl: ["product_url", "商品链接", "带货商品链接", "product link"],
  creator: ["creator", "creator_name", "达人", "达人名称", "达人昵称", "author", "username", "账号"],
  creatorId: ["creator_id", "达人id", "author_id", "uid"],
  market: ["market", "country", "region", "国家", "国家/地区", "地区"],
  views: ["views", "view_count", "播放量", "播放", "video views"],
  likes: ["likes", "digg_count", "点赞量", "点赞"],
  comments: ["comments", "comment_count", "评论量", "评论"],
  shares: ["shares", "share_count", "分享量", "分享"],
  orders: ["orders", "sales", "units_sold", "销量", "订单量", "预估销量", "带货销量"],
  gmv: ["gmv", "revenue", "销售额", "成交额", "预估gmv", "预估销售额"],
  publishedAt: ["published_at", "publish_time", "发布时间", "视频发布时间", "发布日期", "date", "time"],
  growth: ["growth", "growth_rate", "增长率", "增速"],
};

const keyOf = (key) => String(key || "").trim().toLowerCase().replace(/[\s_\-()/（）]+/g, "");
const aliasMap = Object.fromEntries(Object.entries(aliases).flatMap(([field, names]) => names.map((name) => [keyOf(name), field])));

function metricOrNull(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const text = String(value || "").replace(/[$￥¥€£,%\s,]/g, "").toLowerCase();
  if (!text) return null;
  const multiplier = text.endsWith("k") || text.endsWith("千") ? 1_000 : text.endsWith("m") || text.endsWith("百万") ? 1_000_000 : text.endsWith("万") ? 10_000 : 1;
  const numeric = Number.parseFloat(text);
  return Number.isFinite(numeric) ? numeric * multiplier : null;
}

const scoreNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0;

function cleanUrl(value) {
  try {
    const url = new URL(String(value || "").trim());
    ["utm_source", "utm_medium", "utm_campaign", "source", "lang"].forEach((key) => url.searchParams.delete(key));
    return url.toString();
  } catch { return String(value || "").trim(); }
}

function inferVideoId(row) {
  if (row.videoId) return String(row.videoId);
  const fromUrl = String(row.videoUrl || "").match(/\/video\/(\d+)/)?.[1] || String(row.videoUrl || "").match(/[?&](?:item_id|video_id)=(\d+)/)?.[1];
  return fromUrl || "";
}

function dateValue(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString();
  return String(value || "").trim();
}

export function normalizeRows(rows, provider, task) {
  return rows.map((raw, index) => {
    const mapped = {};
    for (const [key, value] of Object.entries(raw || {})) {
      const field = aliasMap[keyOf(key)];
      if (field && (mapped[field] === undefined || mapped[field] === "")) mapped[field] = value;
    }
    mapped.videoUrl = cleanUrl(mapped.videoUrl);
    mapped.videoId = inferVideoId(mapped);
    const fallback = JSON.stringify([provider, mapped.title, mapped.creator, mapped.publishedAt, index]);
    const id = mapped.videoId || createHash("sha1").update(mapped.videoUrl || fallback).digest("hex").slice(0, 20);
    return {
      id, videoId: mapped.videoId || id, title: String(mapped.title || "").trim(), videoUrl: mapped.videoUrl, coverUrl: cleanUrl(mapped.coverUrl),
      productName: String(mapped.productName || task.product.name || "").trim(), productUrl: cleanUrl(mapped.productUrl),
      creator: String(mapped.creator || "").trim(), creatorId: String(mapped.creatorId || "").trim(),
      market: String(mapped.market || task.filters.market || "").trim(), views: metricOrNull(mapped.views), likes: metricOrNull(mapped.likes),
      comments: metricOrNull(mapped.comments), shares: metricOrNull(mapped.shares), orders: metricOrNull(mapped.orders), gmv: metricOrNull(mapped.gmv),
      growth: metricOrNull(mapped.growth), publishedAt: dateValue(mapped.publishedAt), selected: true,
      sourceNames: [provider], sources: [{ provider, importedAt: new Date().toISOString(), raw }], score: 0,
    };
  }).filter((row) => row.title || row.videoUrl || row.orders || row.views);
}

function score(row, task) {
  const filters = task.filters;
  const views=scoreNumber(row.views),orders=scoreNumber(row.orders),gmv=scoreNumber(row.gmv);
  const likes=scoreNumber(row.likes),comments=scoreNumber(row.comments),shares=scoreNumber(row.shares);
  const viewScore = Math.min(25, Math.log10(Math.max(1, views)) / 6 * 25);
  const orderScore = Math.min(30, Math.log10(Math.max(1, orders)) / 4 * 30);
  const gmvScore = Math.min(20, Math.log10(Math.max(1, gmv)) / 6 * 20);
  const engagement = views ? (likes + comments * 2 + shares * 3) / views : 0;
  const engagementScore = Math.min(15, engagement * 180);
  const relevanceTerms = [task.product.name, ...(task.product.keywords || [])].flatMap((value) => String(value).toLowerCase().split(/[\s,，/]+/)).filter((value) => value.length > 1);
  const haystack = `${row.title} ${row.productName}`.toLowerCase();
  const relevanceScore = relevanceTerms.some((term) => haystack.includes(term)) ? 10 : 4;
  const minViews = Number(filters.minViews || 0);
  const minOrders = Number(filters.minOrders || 0);
  const minGmv = Number(filters.minGmv || 0);
  const thresholdBonus = (minViews > 0 && views >= minViews ? 2 : 0)
    + (minOrders > 0 && orders >= minOrders ? 2 : 0)
    + (minGmv > 0 && gmv >= minGmv ? 1 : 0);
  return Math.max(0, Math.min(100, Math.round(viewScore + orderScore + gmvScore + engagementScore + relevanceScore + thresholdBonus)));
}

function relevant(row, task) {
  const keywords = (task.product.keywords || []).map((value) => String(value).toLowerCase().trim()).filter(Boolean);
  if (!keywords.length) return true;
  const haystack = `${row.title} ${row.productName}`.toLowerCase();
  if (keywords.some((phrase) => phrase.length > 2 && haystack.includes(phrase))) return true;
  const keywordTokenGroups = keywords.map((value) => [...new Set(value.split(/[^a-z0-9\p{L}]+/u).filter((token) => token.length >= 3))]).filter((tokens) => tokens.length);
  if (!keywordTokenGroups.length) return true;
  return keywordTokenGroups.some((tokens) => tokens.filter((token) => haystack.includes(token)).length >= Math.min(2, tokens.length));
}

export function mergeCandidates(existing, incoming, task) {
  const records = new Map();
  for (const row of [...existing, ...incoming]) {
    const key = row.videoId || row.videoUrl || row.id;
    const current = records.get(key);
    if (!current) records.set(key, structuredClone(row));
    else {
      current.sourceNames = [...new Set([...(current.sourceNames || []), ...(row.sourceNames || [])])];
      current.sources = [...(current.sources || []), ...(row.sources || [])];
      for (const field of ["views", "likes", "comments", "shares", "orders", "gmv", "growth"]) {
        const values=[current[field],row[field]].filter(value=>value!==null&&value!==undefined&&Number.isFinite(Number(value))).map(Number);
        current[field]=values.length?Math.max(...values):null;
      }
      for (const field of ["title", "videoUrl", "coverUrl", "productName", "productUrl", "creator", "creatorId", "market", "publishedAt"]) if (!current[field] && row[field]) current[field] = row[field];
    }
  }
  const minViews = Number(task.filters.minViews || 0);
  const minOrders = Number(task.filters.minOrders || 0);
  const minGmv = Number(task.filters.minGmv || 0);
  const hasExplicitThreshold = minViews > 0 || minOrders > 0 || minGmv > 0;
  const preservesSourceRanking = ["commission", "relatedVideos"].includes(task.filters.sortBy);
  const scored = [...records.values()].filter((row) => relevant(row, task));
  for (const row of scored) row.score = score(row, task);
  const filtered = scored.filter((row) => hasExplicitThreshold
    ? row.views >= minViews && row.orders >= minOrders && row.gmv >= minGmv
    : preservesSourceRanking
      ? row.views > 0 || row.orders > 0 || row.gmv > 0
      : row.score >= 30 && (row.views >= 10_000 || row.orders > 0 || row.gmv > 0));
  for (const row of filtered) row.selected = true;
  if (["commission", "relatedVideos"].includes(task.filters.sortBy)) {
    const sourceRank = row => Number(row.sources?.[0]?.raw?.source_raw?.rank || row.sources?.[0]?.raw?.rank || Number.MAX_SAFE_INTEGER);
    return filtered.sort((a, b) => sourceRank(a) - sourceRank(b)).slice(0, task.filters.targetCount * Math.max(1, Object.keys(task.sources).length));
  }
  const sortField = task.filters.sortBy === "views" ? "views" : task.filters.sortBy === "gmv" ? "gmv" : task.filters.sortBy === "growth" ? "growth" : "orders";
  return filtered.sort((a, b) => (b[sortField] - a[sortField]) || b.score - a.score).slice(0, task.filters.targetCount * Math.max(1, Object.keys(task.sources).length));
}

export function buildGrowthPackage(task) {
  const videos = task.candidates.filter((item) => item.selected !== false);
  const rankingVideos = Array.isArray(task.rankingVideos) ? task.rankingVideos : videos;
  const totals = videos.reduce((sum, video) => ({ views: sum.views + video.views, orders: sum.orders + video.orders, gmv: sum.gmv + video.gmv }), { views: 0, orders: 0, gmv: 0 });
  const collectionRunId = String(task.collectionRunId || "").replace(/[^a-z0-9_-]+/gi, "_");
  const exportedFilters = task.filters.searchPeriod
    ? Object.fromEntries(Object.entries(task.filters).filter(([key]) => key !== "rankingPeriod" && key !== "dataDate"))
    : task.filters;
  return {
    schemaVersion: "growth-workbench.competitor-videos.v1",
    exportId: `growth_${task.id}${collectionRunId ? `_${collectionRunId}` : ""}`,
    exportedAt: new Date().toISOString(),
    taskId: task.id,
    collectionRunId: task.collectionRunId || "",
    collectionRevision: Number(task.collectionRevision) || 0,
    product: task.product,
    filters: exportedFilters,
    sources: Object.entries(task.sources).map(([provider, source]) => ({
      provider,
      status: source.status,
      importedCount: source.importedCount,
      exportedCount: source.exportedCount || source.importedCount,
      matchMode: source.matchMode || source.execution?.matchMode || "",
      sourceUrl: source.sourceUrl || "",
      batchId:source.batchId||"",
      sourceType:source.sourceType||"",
      collectionMode:source.collectionMode||source.importMode||"",
      isComplete:source.isComplete===true,
      evidence:source.evidence||[],
      missingFields:source.missingFields||[],
      appliedFilters: source.appliedFilters || [],
      warnings: source.warnings || [],
    })),
    summary: {
      rankingCount: rankingVideos.length,
      videoCount: videos.length,
      sourceCount: new Set(videos.flatMap((video) => video.sourceNames)).size,
      totals,
      averageScore: videos.length ? Math.round(videos.reduce((sum, video) => sum + video.score, 0) / videos.length) : 0,
      candidatePolicy: Number(task.filters.minViews || 0) || Number(task.filters.minOrders || 0) || Number(task.filters.minGmv || 0)
        ? "explicit-thresholds"
        : ["commission", "relatedVideos"].includes(task.filters.sortBy)
          ? "source-ranking-with-performance"
          : "adaptive-breakout-score-30",
    },
    rankingVideos,
    videos: videos.map(({ sources, ...video }) => ({ ...video, provenance: sources.map((source) => ({
      provider:source.provider,importedAt:source.importedAt,collectedAt:source.collectedAt||source.importedAt,
      batchId:source.batchId||"",taskId:source.taskId||task.id,sourceType:source.sourceType||"",
      collectionMode:source.collectionMode||"",sourceUrl:source.sourceUrl||"",isComplete:source.isComplete===true,
    })) })),
    provenance: { collector: "competitor-video-workflow", mode: "third-party-export", note: "数值来自第三方数据平台，工作台未对平台估算值进行真实性背书。" },
  };
}
