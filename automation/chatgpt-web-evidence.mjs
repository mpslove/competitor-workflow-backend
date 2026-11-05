// One transport representation for both analysis request builders.
export function selectedSnapshots(input = {}) {
  if (input.selectedFastMossSnapshots) return input.selectedFastMossSnapshots;
  const group = (rows, key) => Object.fromEntries((rows || []).map(row => [row[key], [row.previous, row.current].filter(Boolean)]));
  return {products: group(input.competitorProducts, "productId"), shops: group(input.competitorShops, "shopId")};
}

export function analysisEvidence(request = {}) {
  const input = structuredClone(request.input || {});
  // Image bytes are delivered as an image attachment, not duplicated as JSON.
  if (input.archive?.product) delete input.archive.product.imageUrl;
  if (input.productImageEvidence) delete input.productImageEvidence.imageUrl;
  return input;
}

export function sameDeliveredMessage(visible, expected) {
  const normalize = value => String(value || "").replace(/\n(?:展开|收起)\s*$/u, "").replace(/[`*_]/g, "").replace(/[\u00a0\u200b-\u200d\ufeff]/g, " ").replace(/\s+/g, " ").trim();
  const left = normalize(visible), right = normalize(expected);
  // Attachment labels may precede the text; a shared prefix is never proof.
  return Boolean(right) && (left === right || (right.length >= 32 && left.endsWith(right)));
}
