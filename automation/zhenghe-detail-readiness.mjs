const clean = value => String(value || "").replace(/\s+/g, " ").trim();

function detailPath(entity) {
  return entity === "shop" ? /^\/shop\/search\/detail(?:-old)?$/ : /^\/product\/search\/detail(?:-old)?$/;
}

export function resolveZhengheDetailNavigationUrl(values = [], entity = "product") {
  const candidates = Array.isArray(values) ? values : [values];
  for (const value of candidates) {
    try {
      const url = new URL(String(value || "").trim(), "https://tk.zhenghedata.com");
      const id = String(url.searchParams.get("id") || "").trim();
      if (url.hostname !== "tk.zhenghedata.com" || !detailPath(entity).test(url.pathname) || !/^\d{8,}$/.test(id)) continue;
      return `https://tk.zhenghedata.com${url.pathname}?id=${encodeURIComponent(id)}`;
    } catch {
      // Ignore malformed candidates and continue with the next official navigation href.
    }
  }
  return "";
}

export function zhengheDetailId(value, entity = "product") {
  const resolved = resolveZhengheDetailNavigationUrl(value, entity);
  return resolved ? new URL(resolved).searchParams.get("id") || "" : "";
}

function overviewPattern(entity) {
  return entity === "shop" ? /(?:^|\s)(?:小店|店铺)概览(?:\s|$)/ : /(?:^|\s)商品概览(?:\s|$)/;
}

export function classifyZhengheDetailPage({ url = "", text = "", entity = "product" } = {}) {
  const normalizedText = clean(text);
  const hasOverview = overviewPattern(entity).test(normalizedText);
  const authRequired = /注册\s*\/\s*登录|手机号登录|验证码登录/.test(normalizedText) && !hasOverview;
  let pathname = "";
  try { pathname = new URL(url).pathname; } catch {}
  const onDetailPath = detailPath(entity).test(pathname);
  if (authRequired) return { status:"auth_required", hasOverview, onDetailPath, pathname };
  if (!onDetailPath && /\/(?:dashboard|login)(?:\/|$)/.test(pathname)) {
    return { status:"session_redirect", hasOverview, onDetailPath, pathname };
  }
  if (hasOverview && onDetailPath) return { status:"ready", hasOverview, onDetailPath, pathname };
  return { status:"loading", hasOverview, onDetailPath, pathname };
}

export function reusableCompletedModule(existingDetail = null, key = "") {
  const evidence = existingDetail?.moduleStatuses?.[key] || existingDetail?.exports?.[key] || null;
  const rows = Array.isArray(existingDetail?.[key]) ? existingDetail[key] : [];
  if (evidence?.status !== "completed" || evidence?.isComplete === false) return null;
  const hasExpected=evidence.expectedRowCount!==null&&evidence.expectedRowCount!==undefined&&evidence.expectedRowCount!=="";
  const expected = hasExpected ? Number(evidence.expectedRowCount) : null;
  if (hasExpected && Number.isFinite(expected) && expected >= 0 && rows.length !== expected) return null;
  return {
    rows,
    evidence:{
      ...evidence,
      rowCount:rows.length,
      reusedFromPrevious:true,
      reusedRowCount:rows.length,
      newRowCount:0,
    },
  };
}
