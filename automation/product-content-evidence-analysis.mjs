const text = value => String(value ?? "").replace(/\s+/g, " ").trim();

const numberOrNull = value => {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const normalized = text(value).replace(/,/g, "").replace(/[%￥¥$€£₱₫฿₫₦₱]/g, "");
  const match = normalized.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const base = Number(match[0]);
  if (!Number.isFinite(base)) return null;
  const suffix = normalized.slice(match.index + match[0].length).trim().toLowerCase();
  if (/^(?:b|bn|十亿)/.test(suffix)) return base * 1_000_000_000;
  if (/^(?:m|mn|百万)/.test(suffix)) return base * 1_000_000;
  if (/^(?:k|千)/.test(suffix)) return base * 1_000;
  if (/^亿/.test(suffix)) return base * 100_000_000;
  if (/^万/.test(suffix)) return base * 10_000;
  return base;
};

const numberField = (row, keys) => {
  for (const key of keys) {
    const value = numberOrNull(row?.[key]);
    if (value !== null) return value;
  }
  return null;
};

const rowProductId = row => text(row?.productId || row?.product_id || row?.product?.id);
const productKey = row => text(row?.id || row?.productId || row?.product_id);
const round = (value, digits = 4) => value === null || value === undefined ? null : Number(Number(value).toFixed(digits));
const ratio = (part, total) => total > 0 ? round(part / total, 4) : null;
const sum = values => values.reduce((total, value) => total + value, 0);

function quantile(values, q) {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!ordered.length) return null;
  if (ordered.length === 1) return ordered[0];
  const position = (ordered.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return ordered[lower] + (ordered[upper] - ordered[lower]) * (position - lower);
}

function distribution(values) {
  const usable = values.filter(Number.isFinite);
  if (!usable.length) return null;
  return {
    count: usable.length,
    min: round(Math.min(...usable), 2),
    q25: round(quantile(usable, .25), 2),
    median: round(quantile(usable, .5), 2),
    q75: round(quantile(usable, .75), 2),
    max: round(Math.max(...usable), 2),
    mean: round(sum(usable) / usable.length, 2),
  };
}

function concentration(values, top = 1) {
  const usable = values.filter(value => Number.isFinite(value) && value >= 0);
  const total = sum(usable);
  if (!usable.length || total <= 0) return null;
  return round(sum([...usable].sort((a, b) => b - a).slice(0, top)) / total, 4);
}

function pearson(pairs) {
  const usable = pairs.filter(([left, right]) => Number.isFinite(left) && Number.isFinite(right));
  if (usable.length < 3) return null;
  const leftMean = sum(usable.map(row => row[0])) / usable.length;
  const rightMean = sum(usable.map(row => row[1])) / usable.length;
  const numerator = sum(usable.map(([left, right]) => (left - leftMean) * (right - rightMean)));
  const leftSquare = sum(usable.map(([left]) => (left - leftMean) ** 2));
  const rightSquare = sum(usable.map(([, right]) => (right - rightMean) ** 2));
  const denominator = Math.sqrt(leftSquare * rightSquare);
  return denominator > 0 ? round(numerator / denominator, 4) : null;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).filter(key => !key.startsWith("__")).sort().map(key => [key, canonical(value[key])]));
}

function identityFor(module, row) {
  const productId = rowProductId(row) || "unassigned";
  const direct = {
    videos: text(row.videoId || row.id) && `id:${text(row.videoId || row.id)}`,
    creators: text(row.creatorId || row.authorId || row.userId) && `id:${text(row.creatorId || row.authorId || row.userId)}`,
    lives: text(row.liveId || row.liveRoomId || row.roomId || row.id) && `id:${text(row.liveId || row.liveRoomId || row.roomId || row.id)}`,
    reviews: text(row.reviewId || row.commentId || row.id) && `id:${text(row.reviewId || row.commentId || row.id)}`,
  }[module];
  if (direct) return `${productId}|${module}|${direct}`;
  const url = {
    videos: text(row.videoUrl || row.url),
    creators: text(row.profileUrl || row.creatorUrl || row.authorUrl),
    lives: text(row.liveUrl || row.roomUrl || row.url),
    reviews: "",
  }[module];
  if (url) return `${productId}|${module}|url:${url}`;
  const compound = {
    videos: [row.creatorId || row.creator || row.nickname, row.publishedAt || row.createdAt, row.title],
    // A display name and country are not a reliable creator identity. Without an
    // ID/profile URL, only byte-equivalent creator rows are deduplicated below.
    creators: [],
    lives: [row.creatorId || row.creator || row.nickname, row.startedAt || row.liveAt || row.startTime, row.title],
    reviews: [row.user, row.reviewedAt || row.reviewTime || row.reviewDate, row.content, row.rating],
  }[module].map(text);
  if (compound.filter(Boolean).length >= (module === "reviews" ? 2 : 3)) return `${productId}|${module}|compound:${compound.join("\u241f")}`;
  return `${productId}|${module}|exact:${JSON.stringify(canonical(row))}`;
}

function richness(row) {
  return Object.values(row || {}).filter(value => value !== null && value !== undefined && value !== "" && (!Array.isArray(value) || value.length)).length;
}

function dedupeRows(module, rows) {
  const unique = new Map();
  for (const row of rows) {
    const key = identityFor(module, row);
    const previous = unique.get(key);
    if (!previous || richness(row) >= richness(previous)) unique.set(key, row);
  }
  return { rows: [...unique.values()], duplicateCount: rows.length - unique.size };
}

function collectRows(monitor, targetProductIds) {
  const targetIds = new Set((targetProductIds || []).map(text).filter(Boolean));
  const scoped = Boolean(targetIds.size);
  const modules = { videos: [], creators: [], lives: [], reviews: [] };
  const scope = Object.fromEntries(Object.keys(modules).map(key => [key, { raw: 0, missingProductId: 0, outsideTarget: 0 }]));
  for (const detail of monitor?.research?.details || []) {
    const detailProductId = rowProductId(detail);
    for (const module of Object.keys(modules)) {
      for (const sourceRow of detail?.[module] || []) {
        scope[module].raw += 1;
        const productId = rowProductId(sourceRow) || detailProductId;
        if (!productId) {
          scope[module].missingProductId += 1;
          if (scoped) continue;
        }
        if (scoped && !targetIds.has(productId)) {
          scope[module].outsideTarget += 1;
          continue;
        }
        modules[module].push({ ...sourceRow, __productId: productId, productId: rowProductId(sourceRow) || productId });
      }
    }
  }
  const result = {};
  for (const [module, rows] of Object.entries(modules)) {
    const deduped = dedupeRows(module, rows);
    result[module] = deduped.rows;
    scope[module] = { ...scope[module], inScopeBeforeDedupe: rows.length, deduplicated: deduped.rows.length, duplicateCount: deduped.duplicateCount };
  }
  return { rows: result, scope, targetIds };
}

function fieldCoverage(rows, keys, { positive = false } = {}) {
  const available = rows.filter(row => {
    const value = numberField(row, keys);
    return value !== null && (!positive || value > 0);
  }).length;
  return { available, total: rows.length, rate: rows.length ? round(available / rows.length, 4) : null };
}

const REVIEW_THEMES = Object.freeze({
  generic: [
    ["质量满意", "positive", ["质量好", "很好", "满意", "good quality", "great quality", "satisfied", "puas", "bagus", "qualidade boa", "buena calidad"]],
    ["质量问题", "pain", ["质量差", "坏了", "破损", "poor quality", "bad quality", "broken", "defect", "rusak", "patah", "cacat", "quebrado", "roto"]],
    ["尺寸问题", "pain", ["太小", "太大", "尺寸", "size", "too small", "too big", "kecil", "besar", "ukuran", "tamanho", "talla"]],
    ["物流与包装", "pain", ["包装", "物流", "慢", "package", "packaging", "delivery", "late", "kemasan", "pengiriman", "lambat", "entrega", "embalagem"]],
  ],
  beauty: [
    ["柔软与触感", "positive", ["柔软", "温和", "舒服", "soft", "gentle", "comfortable", "lembut", "halus", "suave", "macio", "mềm"]],
    ["太硬或刺激", "pain", ["太硬", "粗糙", "刺激", "疼", "hard", "rough", "harsh", "stiff", "irritat", "keras", "kasar", "sakit", "duro", "áspero", "cứng"]],
    ["清洗与卫生", "mixed", ["清洗", "清洁", "易洗", "wash", "clean", "rinse", "bersih", "mudah dibersihkan", "lavar", "limpar", "vệ sinh"]],
    ["握持与操作", "mixed", ["握持", "手柄", "好用", "handle", "grip", "easy to use", "pegangan", "mudah digunakan", "mango", "cabo"]],
  ],
  apparel: [
    ["尺码合身", "positive", ["合身", "尺码合适", "fits well", "true to size", "sesuai saiz", "pas", "talla correcta", "serve bem"]],
    ["尺码偏差", "pain", ["偏小", "偏大", "不合身", "too small", "too big", "size up", "size down", "terlalu kecil", "terlalu besar", "sempit", "grande", "pequeno"]],
    ["面料与舒适", "mixed", ["面料", "透气", "柔软", "fabric", "breathable", "soft", "material", "kain", "lembut", "tecido", "tela"]],
    ["做工与耐用", "mixed", ["线头", "开线", "做工", "seam", "stitch", "tear", "jahitan", "robek", "costura"]],
  ],
  home: [
    ["清洁效果", "mixed", ["清洁", "干净", "污渍", "clean", "stain", "bersih", "noda", "limpio", "mancha", "limpeza"]],
    ["操作便利", "mixed", ["好用", "省力", "方便", "easy", "convenient", "mudah", "praktis", "fácil"]],
    ["结构与耐用", "pain", ["漏水", "断裂", "松动", "leak", "break", "loose", "bocor", "patah", "quebrado", "solto"]],
  ],
  food: [
    ["口味满意", "positive", ["好吃", "美味", "喜欢味道", "delicious", "tasty", "sedap", "enak", "delicioso", "saboroso"]],
    ["口味问题", "pain", ["太甜", "太咸", "难吃", "too sweet", "too salty", "bad taste", "terlalu manis", "terlalu masin", "muito doce", "muy dulce"]],
    ["新鲜与日期", "mixed", ["新鲜", "过期", "临期", "fresh", "expired", "expiry", "segar", "kedaluwarsa", "fresco", "vencido"]],
  ],
  fragrance: [
    ["香味偏好", "mixed", ["好闻", "香味", "喜欢", "smell", "scent", "fragrance", "wangi", "bau", "aroma", "cheiro"]],
    ["留香表现", "mixed", ["持久", "不持久", "留香", "long lasting", "doesn't last", "tahan lama", "cepat hilang", "duração", "duradero"]],
    ["漏液与喷头", "pain", ["漏液", "喷头", "leak", "sprayer", "nozzle", "bocor", "semprotan", "vazou", "atomizador"]],
  ],
  tools: [
    ["规格适配", "mixed", ["适配", "尺寸", "规格", "fit", "size", "compatible", "cocok", "ukuran", "encaixe", "tamaño"]],
    ["强度与耐用", "mixed", ["耐用", "滑牙", "断裂", "durable", "strip", "break", "kuat", "patah", "resistente", "quebrado"]],
  ],
  pet: [
    ["宠物接受度", "mixed", ["喜欢", "害怕", "抗拒", "pet likes", "scared", "loves it", "suka", "takut", "gosta", "medo"]],
    ["梳理与掉毛", "mixed", ["掉毛", "梳毛", "毛发", "shedding", "fur", "hair", "bulu", "rambut", "pelo"]],
  ],
  electronics: [
    ["续航与充电", "mixed", ["续航", "充电", "电池", "battery", "charge", "bateri", "cas", "bateria", "carga"]],
    ["连接与稳定", "pain", ["连接", "断连", "稳定", "connect", "disconnect", "stable", "sambung", "putus", "conexión"]],
  ],
});

const VIDEO_ARCHETYPES = Object.freeze([
  ["实测演示", ["实测", "演示", "测试", "demo", "test", "try on", "uji", "coba", "teste", "prueba"]],
  ["教程步骤", ["教程", "步骤", "怎么用", "how to", "tutorial", "step", "cara guna", "cara pakai", "como usar", "passo a passo"]],
  ["前后对比", ["前后", "对比", "before after", "before & after", "versus", " vs ", "sebelum sesudah", "antes depois", "antes y después"]],
  ["开箱测评", ["开箱", "测评", "评价", "unboxing", "review", "honest review", "ulasan", "resenha", "reseña"]],
  ["问题解决", ["痛点", "解决", "妙招", "problem", "solution", "hack", "masalah", "solusi", "problema", "solução"]],
  ["规格选择", ["尺码", "规格", "颜色", "size", "fit", "color", "saiz", "ukuran", "warna", "tamanho", "talla"]],
]);

function termMatches(content, term) {
  const haystack = content.toLocaleLowerCase();
  const needle = term.toLocaleLowerCase();
  if (!/^[a-z0-9 ]+$/.test(needle)) return haystack.includes(needle);
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(haystack);
}

function shortSample(value, max = 90) {
  const result = text(value);
  return result.length <= max ? result : `${result.slice(0, max - 1)}…`;
}

function analyzeReviewThemes(reviews, productFamily) {
  const definitions = [...(REVIEW_THEMES[productFamily] || []), ...REVIEW_THEMES.generic];
  return definitions.map(([theme, polarity, terms]) => {
    const matching = reviews.filter(row => text(row.content) && terms.some(term => termMatches(text(row.content), term)));
    if (!matching.length) return null;
    const matchedTerms = terms.filter(term => matching.some(row => termMatches(text(row.content), term)));
    const ratings = matching.map(row => numberField(row, ["rating"])).filter(value => value !== null && value >= 1 && value <= 5);
    return {
      theme,
      polarity,
      reviewCount: matching.length,
      shareOfTextReviews: ratio(matching.length, reviews.filter(row => text(row.content)).length),
      matchedTerms,
      averageRating: ratings.length ? round(sum(ratings) / ratings.length, 2) : null,
      samples: matching.slice(0, 3).map(row => ({ productId: rowProductId(row) || null, rating: numberField(row, ["rating"]), content: shortSample(row.content) })),
      evidenceLabel: "数据事实",
    };
  }).filter(Boolean).sort((left, right) => right.reviewCount - left.reviewCount || left.theme.localeCompare(right.theme, "zh-CN"));
}

function analyzeVideoArchetypes(videos) {
  const titled = videos.filter(row => text(row.title));
  if (!titled.length) return [];
  return VIDEO_ARCHETYPES.map(([name, terms]) => {
    const matching = titled.filter(row => terms.some(term => termMatches(text(row.title), term)));
    if (matching.length < 2) return null;
    return {
      name,
      videoCount: matching.length,
      shareOfTitledVideos: ratio(matching.length, titled.length),
      matchedTerms: terms.filter(term => matching.some(row => termMatches(text(row.title), term))),
      performance: {
        views: distribution(matching.map(row => numberField(row, ["views", "playCount"]))),
        sales: distribution(matching.map(row => numberField(row, ["sales", "orders"]))),
      },
      samples: matching.slice(0, 3).map(row => ({ videoId: text(row.videoId) || null, title: shortSample(row.title), views: numberField(row, ["views", "playCount"]), sales: numberField(row, ["sales", "orders"]) })),
      evidenceLabel: "标题可验证结构",
    };
  }).filter(Boolean).sort((left, right) => right.videoCount - left.videoCount || left.name.localeCompare(right.name, "zh-CN"));
}

function analyzeCreatorSegments(creators) {
  const complete = creators.map(row => ({
    row,
    followers: numberField(row, ["followers", "followerCount"]),
    sales: numberField(row, ["sales", "orders"]),
    gmv: numberField(row, ["gmv", "salesVolume"]),
  })).filter(item => item.followers !== null && (item.sales !== null || item.gmv !== null));
  if (complete.length < 2) return [];
  const bands = [
    ["<1万粉", 0, 10_000],
    ["1万–10万粉", 10_000, 100_000],
    ["10万–100万粉", 100_000, 1_000_000],
    ["100万粉以上", 1_000_000, Infinity],
  ];
  return bands.map(([segment, min, max]) => {
    const rows = complete.filter(item => item.followers >= min && item.followers < max);
    if (!rows.length) return null;
    const salesRows = rows.filter(item => item.sales !== null);
    const gmvRows = rows.filter(item => item.gmv !== null);
    return {
      segment,
      creatorCount: rows.length,
      followerMedian: round(quantile(rows.map(item => item.followers), .5), 0),
      salesTotal: salesRows.length ? round(sum(salesRows.map(item => item.sales)), 2) : null,
      gmvTotal: gmvRows.length ? round(sum(gmvRows.map(item => item.gmv)), 2) : null,
      medianSalesPerThousandFollowers: salesRows.filter(item => item.followers > 0).length ? round(quantile(salesRows.filter(item => item.followers > 0).map(item => item.sales * 1000 / item.followers), .5), 4) : null,
      evidenceLabel: "数据事实",
    };
  }).filter(Boolean);
}

function productSalesMap(monitor) {
  const rows = [
    ...(monitor?.candidateProducts || []),
    ...(monitor?.research?.selectedProducts || []),
    ...(monitor?.research?.analysisProducts || []),
    ...(monitor?.research?.periods?.recent7 || []),
  ];
  const result = new Map();
  for (const row of rows) {
    const id = productKey(row);
    const sales = numberField(row, ["sales7d", "sales", "orders"]);
    if (id && sales !== null) result.set(id, sales);
  }
  return result;
}

function alignedCoverage(rows, targetIds, salesByProduct) {
  const ids = targetIds.size ? [...targetIds] : [...new Set(Object.values(rows).flat().map(rowProductId).filter(Boolean))];
  const byProduct = ids.map(productId => ({
    productId,
    sales: salesByProduct.get(productId) ?? null,
    videos: rows.videos.filter(row => rowProductId(row) === productId).length,
    creators: rows.creators.filter(row => rowProductId(row) === productId).length,
    lives: rows.lives.filter(row => rowProductId(row) === productId).length,
    reviews: rows.reviews.filter(row => rowProductId(row) === productId).length,
  }));
  const correlations = {};
  for (const module of ["videos", "creators", "lives", "reviews"]) {
    const pairs = byProduct.filter(row => row.sales !== null).map(row => [row[module], row.sales]);
    correlations[module] = {
      coefficient: pearson(pairs),
      sampleSize: pairs.length,
      status: pairs.length < 3 ? "不可判断：至少需要3个商品同时具备商品销量与内容覆盖" : pearson(pairs) === null ? "不可判断：样本没有可计算方差" : "仅为同批次横截面相关线索，不代表因果或时间先后",
    };
  }
  return { products: byProduct, correlations };
}

function finding(id, label, summary, metrics = {}, evidenceLabel = "数据事实") {
  return { id, label, summary, metrics, evidenceLabel };
}

/**
 * Analyze existing, real product detail rows. This function never collects data,
 * never exports files, and never substitutes missing metrics with zero.
 */
export function buildContentEvidenceAnalysis({ monitor = {}, productFamily = "generic", targetProductIds = [] } = {}) {
  const requestedIds = (targetProductIds || []).map(text).filter(Boolean);
  const { rows, scope, targetIds } = collectRows(monitor, requestedIds);
  const videos = rows.videos;
  const creators = rows.creators;
  const lives = rows.lives;
  const reviews = rows.reviews;

  const videoViews = videos.map(row => numberField(row, ["views", "playCount"])).filter(value => value !== null);
  const videoSales = videos.map(row => numberField(row, ["sales", "orders"])).filter(value => value !== null);
  const videoGmv = videos.map(row => numberField(row, ["gmv", "salesVolume"])).filter(value => value !== null);
  const videoEfficiencyRows = videos.map(row => ({
    productId: rowProductId(row) || null,
    videoId: text(row.videoId) || null,
    title: text(row.title) || null,
    views: numberField(row, ["views", "playCount"]),
    sales: numberField(row, ["sales", "orders"]),
  })).filter(row => row.views !== null && row.views > 0 && row.sales !== null);

  const creatorSales = creators.map(row => numberField(row, ["sales", "orders"])).filter(value => value !== null);
  const creatorGmv = creators.map(row => numberField(row, ["gmv", "salesVolume"])).filter(value => value !== null);
  const creatorFollowerSales = creators.map(row => [numberField(row, ["followers", "followerCount"]), numberField(row, ["sales", "orders"])]).filter(([followers, sales]) => followers !== null && sales !== null);
  const creatorFollowerGmv = creators.map(row => [numberField(row, ["followers", "followerCount"]), numberField(row, ["gmv", "salesVolume"])]).filter(([followers, gmv]) => followers !== null && gmv !== null);

  const liveCompleteSales = lives.map(row => numberField(row, ["sales", "orders"])).filter(value => value !== null);
  const liveCompleteGmv = lives.map(row => numberField(row, ["gmv", "salesVolume"])).filter(value => value !== null);
  const liveCompleteViewers = lives.map(row => numberField(row, ["viewers", "viewerCount", "watchCount"])).filter(value => value !== null);

  const validRatings = reviews.map(row => numberField(row, ["rating"])).filter(value => value !== null && value >= 1 && value <= 5);
  const ratingDistribution = validRatings.length ? Object.fromEntries([1, 2, 3, 4, 5].map(rating => [rating, validRatings.filter(value => Math.round(value) === rating).length])) : null;
  const reviewThemes = analyzeReviewThemes(reviews, productFamily);
  const videoArchetypes = analyzeVideoArchetypes(videos);
  const creatorSegments = analyzeCreatorSegments(creators);
  const salesByProduct = productSalesMap(monitor);
  const productAlignment = alignedCoverage(rows, targetIds, salesByProduct);

  const findings = [];
  if (videoViews.length || videoSales.length || videoGmv.length) {
    findings.push(finding("video-performance", "视频表现分布与头部集中", `基于去重后的真实逐行视频明细计算分布；头部占比只表示当前明细中的集中程度。`, {
      views: distribution(videoViews),
      sales: distribution(videoSales),
      gmv: distribution(videoGmv),
      top1ViewConcentration: concentration(videoViews, 1),
      top10ViewConcentration: concentration(videoViews, 10),
      top1SalesConcentration: concentration(videoSales, 1),
      top10SalesConcentration: concentration(videoSales, 10),
    }));
  } else {
    findings.push(finding("video-performance", "视频表现分布与头部集中", "视频播放、销量和GMV字段均未采集，不能计算表现分布或头部集中。", {}, "不可判断"));
  }
  if (videoEfficiencyRows.length) {
    const efficiency = videoEfficiencyRows.map(row => row.sales * 1000 / row.views);
    findings.push(finding("video-efficiency", "视频销量/播放效率", `仅使用同时具备播放量且播放量大于0、销量字段的视频；${videoEfficiencyRows.length}条可计算。`, {
      sampleSize: videoEfficiencyRows.length,
      salesPerThousandViews: distribution(efficiency),
      viewsSalesCorrelation: { coefficient: pearson(videoEfficiencyRows.map(row => [row.views, row.sales])), sampleSize: videoEfficiencyRows.length, status: videoEfficiencyRows.length >= 3 ? "相关线索，不代表视频播放带来销量或时间先后" : "不可判断：可计算视频少于3条" },
      examples: videoEfficiencyRows.sort((left, right) => right.sales / right.views - left.sales / left.views).slice(0, 5).map(row => ({ ...row, salesPerThousandViews: round(row.sales * 1000 / row.views, 4) })),
    }, "相关线索"));
  } else {
    findings.push(finding("video-efficiency", "视频销量/播放效率", "没有同时具备有效播放量和销量的逐行视频，效率保持未采集。", { sampleSize: 0, salesPerThousandViews: null }, "不可判断"));
  }
  if (creatorSales.length || creatorGmv.length) {
    findings.push(finding("creator-concentration", "达人销量与GMV集中度", "集中度仅基于达人逐行明细中已返回的销量或GMV字段。", {
      sales: distribution(creatorSales),
      gmv: distribution(creatorGmv),
      top1SalesConcentration: concentration(creatorSales, 1),
      top10SalesConcentration: concentration(creatorSales, 10),
      top1GmvConcentration: concentration(creatorGmv, 1),
      top10GmvConcentration: concentration(creatorGmv, 10),
    }));
  } else {
    findings.push(finding("creator-concentration", "达人销量与GMV集中度", "达人销量与GMV字段均未采集，不能计算集中度。", {}, "不可判断"));
  }
  const followerSalesCoefficient = pearson(creatorFollowerSales);
  const followerGmvCoefficient = pearson(creatorFollowerGmv);
  findings.push(finding("creator-followers-association", "粉丝量与带货表现关联", creatorFollowerSales.length >= 3 || creatorFollowerGmv.length >= 3 ? "仅报告同批次横截面相关系数；它不能证明粉丝量影响销量或GMV。" : "同时具备粉丝量与销量/GMV的达人少于3个，不能判断关联。", {
    followersVsSales: { coefficient: followerSalesCoefficient, sampleSize: creatorFollowerSales.length },
    followersVsGmv: { coefficient: followerGmvCoefficient, sampleSize: creatorFollowerGmv.length },
  }, followerSalesCoefficient !== null || followerGmvCoefficient !== null ? "相关线索" : "不可判断"));

  if (liveCompleteSales.length || liveCompleteGmv.length || liveCompleteViewers.length) {
    findings.push(finding("live-performance", "直播明细贡献", "只汇总直播逐行明细中已返回的指标；若直播明细与商品表周期不一致，不计算直播占商品总销量/GMV的比例。", {
      sales: distribution(liveCompleteSales),
      salesTotal: liveCompleteSales.length ? round(sum(liveCompleteSales), 2) : null,
      gmv: distribution(liveCompleteGmv),
      gmvTotal: liveCompleteGmv.length ? round(sum(liveCompleteGmv), 2) : null,
      viewers: distribution(liveCompleteViewers),
      top1SalesConcentration: concentration(liveCompleteSales, 1),
      top1GmvConcentration: concentration(liveCompleteGmv, 1),
      shareOfProductTotals: null,
    }));
  } else {
    findings.push(finding("live-performance", "直播明细贡献", "直播销量、GMV和观看字段均未采集，不能计算直播贡献。", { shareOfProductTotals: null }, "不可判断"));
  }

  if (validRatings.length) {
    findings.push(finding("review-ratings", "评论评分分布", `去重评论中有${validRatings.length}条有效1–5分评分；文本主题只引用真实评论原文短样本。`, {
      sampleSize: validRatings.length,
      averageRating: round(sum(validRatings) / validRatings.length, 2),
      distribution: ratingDistribution,
      lowRatingCount: validRatings.filter(value => value <= 3).length,
      lowRatingShare: ratio(validRatings.filter(value => value <= 3).length, validRatings.length),
    }));
  } else {
    findings.push(finding("review-ratings", "评论评分分布", "评论评分字段未采集，不能计算评分分布；评论文本仍可按命中词给出可验证主题。", {}, "不可判断"));
  }

  const computableCorrelations = Object.entries(productAlignment.correlations).filter(([, value]) => value.coefficient !== null);
  findings.push(finding("product-content-alignment", "内容覆盖与商品销量对齐", computableCorrelations.length ? `按productId对齐后有${computableCorrelations.length}项内容覆盖可计算横截面相关系数；仅作为排查线索，不代表内容覆盖影响商品销量。` : "当前productId、商品销量或样本量不足，内容覆盖与商品销量不可判断。", {
    products: productAlignment.products,
    correlations: productAlignment.correlations,
  }, computableCorrelations.length ? "相关线索" : "不可判断"));

  const limitations = [
    "本结果只使用 monitor.research.details 中已经存在的真实逐行明细，不触发页面采集、API请求或文件导出。",
    "缺失指标保留为 null/未采集；明细条数为0不等同于平台真实值为0。",
    "不同模块或商品表数据周期不一致时，不计算跨模块贡献率或时间先后关系。",
    "标题结构和评论主题来自可验证关键词命中，不等同于完整语义、情绪或脚本分析。",
    "相关系数和头部集中度只描述当前样本，不表示任何因果关系。",
  ];
  if (requestedIds.length && Object.values(scope).some(value => value.missingProductId)) limitations.push("存在缺少productId的明细；指定目标商品时这些行未纳入分析，避免串入其他商品。");
  if (Object.values(scope).some(value => value.outsideTarget)) limitations.push("存在非目标商品明细；已按targetProductIds排除。");

  return {
    version: "product-content-evidence-analysis.v1",
    generatedAt: new Date().toISOString(),
    sourcePolicy: "existing_real_detail_rows_only",
    productFamily,
    targetProductIds: requestedIds,
    coverage: {
      scope,
      videos: { rows: videos.length, views: fieldCoverage(videos, ["views", "playCount"]), sales: fieldCoverage(videos, ["sales", "orders"]), gmv: fieldCoverage(videos, ["gmv", "salesVolume"]) },
      creators: { rows: creators.length, followers: fieldCoverage(creators, ["followers", "followerCount"]), sales: fieldCoverage(creators, ["sales", "orders"]), gmv: fieldCoverage(creators, ["gmv", "salesVolume"]) },
      lives: { rows: lives.length, viewers: fieldCoverage(lives, ["viewers", "viewerCount", "watchCount"]), sales: fieldCoverage(lives, ["sales", "orders"]), gmv: fieldCoverage(lives, ["gmv", "salesVolume"]) },
      reviews: { rows: reviews.length, text: { available: reviews.filter(row => text(row.content)).length, total: reviews.length, rate: reviews.length ? round(reviews.filter(row => text(row.content)).length / reviews.length, 4) : null }, rating: fieldCoverage(reviews, ["rating"]) },
      productAlignment: { products: productAlignment.products.length, withSales: productAlignment.products.filter(row => row.sales !== null).length },
    },
    findings,
    reviewThemes,
    videoArchetypes,
    creatorSegments,
    limitations,
  };
}
