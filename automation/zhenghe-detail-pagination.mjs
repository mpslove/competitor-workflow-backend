const text = value => String(value ?? "").replace(/\s+/g, " ").trim();

function metric(value) {
  const normalized = text(value).replace(/,/g, "");
  const matched = normalized.match(/(-?\d+(?:\.\d+)?)\s*(万|亿)?/);
  if (!matched) return null;
  const multiplier = matched[2] === "亿" ? 100_000_000 : matched[2] === "万" ? 10_000 : 1;
  return Math.round(Number(matched[1]) * multiplier);
}

export function expectedRowsFromPagination(textContent, fallback = null) {
  const content = text(textContent);
  const patterns = [
    /共\s*([\d,.万亿]+)\s*条/,
    /总计\s*([\d,.万亿]+)\s*条/,
    /([\d,.万亿]+)\s*条记录/,
  ];
  for (const pattern of patterns) {
    const value = metric(content.match(pattern)?.[1]);
    if (value !== null) return value;
  }
  return fallback !== null && fallback !== undefined && fallback !== "" && Number.isFinite(Number(fallback)) ? Number(fallback) : null;
}

export function detailRowIdentity(row = {}, moduleKey = "rows") {
  const moduleIds = {
    products:[row.productId],
    creators:[row.creatorId,row.authorId,row.uniqueId],
    videos:[row.videoId],
    lives:[row.liveId,row.roomId],
    reviews:[row.reviewId],
  };
  const specific=(moduleIds[moduleKey]||[]).find(value=>text(value));
  const explicit = specific || row.rowKey || row.id || row.productId || row.shopId || row.sellerId
    || row.videoId || row.liveId || row.roomId || row.reviewId
    || row.creatorId || row.authorId || row.uniqueId;
  if (text(explicit)) return `${moduleKey}:id:${text(explicit)}`;
  const links = Array.isArray(row.links) ? row.links.map(link => text(link?.href)).filter(Boolean) : [];
  if (links.length) return `${moduleKey}:link:${links.sort().join("|")}`;
  const cells = Array.isArray(row.cells) ? row.cells.map(text) : [];
  return `${moduleKey}:cells:${cells.join("\u241f")}`;
}

export function mergeDetailRows(previous = [], current = [], moduleKey = "rows") {
  const output = new Map();
  for (const row of [...previous, ...current]) {
    const identity = detailRowIdentity(row, moduleKey);
    if (!identity.endsWith(":cells:")) output.set(identity, row);
  }
  return [...output.values()];
}

export function paginationQuality({
  rowCount = 0,
  expectedRowCount = null,
  paginationExhausted = false,
  incrementalComplete = false,
  repeatedPage = false,
  maxPagesReached = false,
  maxRowsReached = false,
} = {}) {
  const count = Math.max(0, Number(rowCount) || 0);
  const expected = expectedRowCount !== null && expectedRowCount !== undefined && expectedRowCount !== "" && Number.isFinite(Number(expectedRowCount)) ? Math.max(0, Number(expectedRowCount)) : null;
  const countMatches = expected === null ? null : count === expected;
  if (repeatedPage) return { status:"partial", isComplete:false, countMatches, error:"分页内容重复，已停止采集，不能证明明细完整" };
  if (maxPagesReached) return { status:"partial", isComplete:false, countMatches, error:"达到安全页数上限，明细尚未遍历完成" };
  if (maxRowsReached) return { status:"partial", isComplete:false, countMatches, error:"达到安全行数上限，明细尚未遍历完成" };
  if (incrementalComplete && (expected === null || count === expected)) return { status:"completed", isComplete:true, countMatches, error:"" };
  if (!paginationExhausted) return { status:"partial", isComplete:false, countMatches, error:"尚未遍历到最后一页，不能证明明细完整" };
  if (expected !== null && count !== expected) {
    return { status:"partial", isComplete:false, countMatches:false, error:`页面总数 ${expected} 条，实际去重采集 ${count} 条` };
  }
  return { status:"completed", isComplete:true, countMatches, error:"" };
}

export function paginationPageBatches(totalPages, { startPage = 1, concurrency = 4, maxPages = 5_000 } = {}) {
  const lastPage = Math.max(0, Math.min(Number(totalPages) || 0, Number(maxPages) || 0));
  const firstPage = Math.max(1, Number(startPage) || 1);
  const width = Math.max(1, Math.min(8, Number(concurrency) || 1));
  const output = [];
  for (let page = firstPage; page <= lastPage; page += width) {
    output.push(Array.from({ length:Math.min(width, lastPage - page + 1) }, (_, offset) => page + offset));
  }
  return output;
}

export function incrementalPaginationComplete({
  previousComplete = false,
  previousRowCount = 0,
  mergedRowCount = 0,
  expectedRowCount = null,
  encounteredKnownPage = false,
} = {}) {
  const expected = Number(expectedRowCount);
  if (!previousComplete || !encounteredKnownPage || !Number.isFinite(expected) || expected < 0) return false;
  if ((Number(previousRowCount) || 0) > expected) return false;
  return (Number(mergedRowCount) || 0) === expected;
}

export function largestPageSize(values = []) {
  return values.map(value => ({ value:text(value), size:metric(value) }))
    .filter(item => Number.isFinite(item.size) && item.size > 0)
    .sort((a, b) => b.size - a.size)[0] || null;
}
