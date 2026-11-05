import * as XLSX from "xlsx";

export const zhengheRankingDefinitions = {
  sales: { dataset: "products", route: "/product/sales", label: "畅销商品榜", fileLabel: "畅销商品榜" },
  new: { dataset: "productNew", route: "/product/new", label: "新品榜", fileLabel: "新品榜" },
  hot: { dataset: "productHot", route: "/product/hot", label: "热推榜", fileLabel: "热推榜" },
  video: { dataset: "productVideo", route: "/product/video", label: "视频商品榜", fileLabel: "视频商品榜" },
};

function value(row, ...keys) {
  for (const key of keys) if (row[key] !== undefined && row[key] !== null && row[key] !== "") return row[key];
  return null;
}

function metric(input) {
  if (typeof input === "number" && Number.isFinite(input)) return input;
  const text = String(input || "").replaceAll(",", "").trim();
  const match = text.match(/-?\d+(?:\.\d+)?/);
  if (!match) return null;
  const multiplier = /亿/.test(text) ? 100_000_000 : /万/.test(text) ? 10_000 : /(?:k|千)/i.test(text) ? 1_000 : /m/i.test(text) ? 1_000_000 : 1;
  return Number(match[0]) * multiplier;
}

function ratio(input) {
  const number = metric(input);
  if (number == null) return null;
  return String(input).includes("%") ? number / 100 : number;
}

function usd(nativeValue, cnyValue) {
  const native = String(nativeValue || "").replaceAll(",", "").trim();
  const match = native.match(/^\$([0-9.]+)(万|亿)?$/);
  if (match) return Number(match[1]) * ({ 万: 10_000, 亿: 100_000_000 }[match[2]] || 1);
  const cny = metric(cnyValue);
  return cny == null ? null : Math.round(cny / 7.2 * 100) / 100;
}

function productId(row, fallback) {
  const explicit = String(value(row, "商品ID", "商品Id", "Product ID") || "").trim();
  const url = String(value(row, "商品链接", "商品URL", "Product URL") || "");
  return url.match(/\/(?:view\/)?product\/(\d+)/)?.[1] || explicit || String(fallback);
}

function common(row, index, source) {
  return {
    id: productId(row, `${source}-${index + 1}`),
    rank: metric(value(row, "排名", "Rank")) || index + 1,
    title: String(value(row, "商品标题", "商品名称", "Product", "Title") || "未命名商品"),
    market: String(value(row, "地区", "国家/地区", "国家", "Market") || ""),
    productUrl: String(value(row, "商品链接", "商品URL", "Product URL") || ""),
    imageUrl: String(value(row, "图片链接", "商品图片", "Image URL") || ""),
    category: String(value(row, "商品类目", "商品类目全路径", "类目名", "Category") || ""),
    categoryName: String(value(row, "类目名", "末级类目") || ""),
    shop: String(value(row, "店铺名称", "店铺", "Shop") || ""),
    shopType: String(value(row, "店铺类型") || ""),
    operationMode: String(value(row, "运营模式") || ""),
    source: `zhenghe-product-${source}`,
  };
}

function normalizeRow(row, index, source) {
  const item = common(row, index, source);
  if (source === "sales") return {
    ...item,
    sales: metric(value(row, "销量")), growthRate: ratio(value(row, "环比涨幅")),
    gmv: value(row, "销售额"), gmvUsd: usd(value(row, "销售额"), value(row, "销售额(CNY)")), gmvCny: value(row, "销售额(CNY)"),
    price: value(row, "售价"), priceUsd: usd(value(row, "售价"), value(row, "售价(CNY)")), priceCny: value(row, "售价(CNY)"),
    originalPrice: value(row, "原价"), commissionRate: ratio(value(row, "佣金比例", "佣金")), totalSales: metric(value(row, "总销量")),
    relatedCreators: metric(value(row, "关联达人")), totalCreators: metric(value(row, "总关联达人", "总达人")),
  };
  if (source === "new") return {
    ...item,
    shopTotalSales: metric(value(row, "店铺销量")), price: value(row, "售价"),
    priceUsd: usd(value(row, "售价"), value(row, "售价(CNY)")), priceCny: value(row, "售价(CNY)"),
    launchSales3d: metric(value(row, "起始三日销量")), sales: metric(value(row, "近3日销量", "近三日销量", "销量")), totalSales: metric(value(row, "总销量")),
    launchGmv: value(row, "起始三日销售额"), launchGmvCny: value(row, "起始三日销售额(CNY)"),
    gmv: value(row, "近三日销售额", "近3日销售额", "销售额"),
    gmvUsd: usd(value(row, "近三日销售额", "近3日销售额", "销售额"), value(row, "近三日销售额(CNY)", "近3日销售额(CNY)", "销售额(CNY)")),
    totalGmv: value(row, "总销售额"), relatedCreators: metric(value(row, "关联达人数", "关联达人")),
  };
  if (source === "hot") return {
    ...item,
    id: String(value(row, "商品ID") || item.id), shopId: String(value(row, "店铺ID") || ""),
    shopTotalSales: metric(value(row, "店铺总销量")), sales: metric(value(row, "范围销量", "销量")),
    gmv: value(row, "范围销售额", "销售额"), gmvUsd: usd(value(row, "范围销售额", "销售额"), value(row, "范围销售额(CNY)", "销售额(CNY)")),
    commissionRate: ratio(value(row, "佣金比例", "佣金")), relatedCreators: metric(value(row, "关联达人数", "关联达人")),
    relatedVideos: metric(value(row, "关联视频数", "关联视频")), relatedVideoViews: metric(value(row, "总关联视频播放量", "总播放量")),
  };
  return {
    ...item,
    sales: metric(value(row, "销量")), gmv: value(row, "销售额"),
    gmvUsd: usd(value(row, "销售额"), value(row, "销售额(CNY)")),
    price: value(row, "售价"), priceUsd: usd(value(row, "售价"), value(row, "售价(CNY)")),
    commissionRate: ratio(value(row, "佣金比例", "佣金")), relatedVideos: metric(value(row, "关联视频数", "关联视频")),
    relatedVideoViews: metric(value(row, "总播放量", "总关联视频播放量")), relatedCreators: metric(value(row, "关联达人", "关联达人数")),
  };
}

export function parseZhengheRankingWorkbook(buffer, source) {
  if (!zhengheRankingDefinitions[source]) throw new Error(`未知郑和商品榜：${source}`);
  const workbook = XLSX.read(buffer, { type: "buffer", cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  return rows.map((row, index) => normalizeRow(row, index, source));
}

export function buildRankingPayload(datasets = {}, meta = {}) {
  const payload = {
    schemaVersion: "growth-zhenghe-real-data.v1",
    updatedAt: meta.updatedAt || new Date().toISOString(),
    dataDate: meta.dataDate,
    period: "日榜",
    rankingsMarket: meta.market || "全球",
    source: "郑和数据企业版pro",
    truthPolicy: { demoData: false, emptyUnsupportedModules: true },
    products: [], productNew: [], productHot: [], productVideo: [],
  };
  for (const [source, definition] of Object.entries(zhengheRankingDefinitions)) payload[definition.dataset] = datasets[source] || [];
  return payload;
}
