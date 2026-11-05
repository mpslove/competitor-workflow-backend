import { access, copyFile, mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { downloadOfficialModule } from "./official-export-download.mjs";
import { chromium } from "playwright-core";
import XLSX from "xlsx";
import { parseZhengheMetric, parseZhengheProductSearchRow } from "./zhenghe-script-runner.mjs";
import { buildProductMonitorReportPackage } from "./product-monitor-report-package.mjs";
import { detailRowIdentity, expectedRowsFromPagination, incrementalPaginationComplete, largestPageSize, mergeDetailRows, paginationPageBatches, paginationQuality } from "./zhenghe-detail-pagination.mjs";
import { classifyZhengheDetailPage, resolveZhengheDetailNavigationUrl, reusableCompletedModule, zhengheDetailId } from "./zhenghe-detail-readiness.mjs";
import { mergeRowsById as mergeRowsByIdPreservingModules } from "./product-monitor-result-merge.mjs";

const endpoint = process.env.COMPETITOR_ZHENGHE_ENDPOINT || "http://127.0.0.1:9413";
const query = String(process.env.PRODUCT_QUERY || "toilet bowl cleaner").trim();
const requestedMarket = String(process.env.PRODUCT_MARKET || "US").trim();
const reportDate = String(process.env.REPORT_DATE || new Date().toISOString().slice(0, 10));
const outputFile = process.env.REPORT_SOURCE_FILE || path.resolve("workflow-data/reports", reportDate, "toilet-cleaner-source.json");
const existingReportFile = String(process.env.PRODUCT_EXISTING_REPORT_FILE || "").trim();
const taskId = String(process.env.PRODUCT_MONITOR_ID || "").trim();
const batchId = String(process.env.PRODUCT_MONITOR_BATCH_ID || `${taskId || "product-report"}_${reportDate}_${Date.now()}`).trim();
let analysisContext = {};
try {
  const contextFile=String(process.env.PRODUCT_ANALYSIS_CONTEXT_FILE||"").trim();
  analysisContext=contextFile?JSON.parse(await readFile(contextFile,"utf8")):JSON.parse(process.env.PRODUCT_ANALYSIS_CONTEXT||"{}");
} catch {}
const skipRankingSearch = process.env.PRODUCT_SKIP_RANKING_SEARCH === "1";
const snapshotOnly = process.env.PRODUCT_SNAPSHOT_ONLY === "1";
if (snapshotOnly) throw new Error("PRODUCT_SNAPSHOT_ONLY 已停用：郑和只允许导入官网实际下载的官方导出文件");
// 郑和统一使用官网导出文件作为唯一业务数据源。页面只用于登录检查、切换模块和点击导出。
const officialExportOnly = true;
const detailMaxPages = Math.max(1, Math.min(5_000, Number(process.env.PRODUCT_DETAIL_MAX_PAGES || 5_000)));
const detailMaxRows = Math.max(100, Math.min(500_000, Number(process.env.PRODUCT_DETAIL_MAX_ROWS || 100_000)));
const detailApiConcurrency = Math.max(1, Math.min(6, Number(process.env.PRODUCT_DETAIL_API_CONCURRENCY || 4)));
const detailApiRetries = Math.max(1, Math.min(5, Number(process.env.PRODUCT_DETAIL_API_RETRIES || 3)));
const detailIncremental = process.env.PRODUCT_DETAIL_INCREMENTAL !== "0";
const detailResume = process.env.PRODUCT_DETAIL_RESUME !== "0";
const detailRetryMissingOnly = process.env.PRODUCT_DETAIL_RETRY_MISSING_ONLY === "1";
const detailReadyTimeoutMs = Math.max(2_000, Math.min(30_000, Number(process.env.PRODUCT_DETAIL_READY_TIMEOUT_MS || 12_000)));
const shopReadyTimeoutMs = Math.max(2_000, Math.min(20_000, Number(process.env.PRODUCT_SHOP_READY_TIMEOUT_MS || 8_000)));
const officialDownloadTimeoutMs = Math.max(10_000, Math.min(180_000, Number(process.env.PRODUCT_OFFICIAL_DOWNLOAD_TIMEOUT_MS || 20_000)));
const officialExportSettleMs = Math.max(500, Math.min(10_000, Number(process.env.PRODUCT_OFFICIAL_EXPORT_SETTLE_MS || 2_000)));
const detailCheckpointFile = `${outputFile}.checkpoint.json`;
const detailPeriod = ["recent7", "recent30", "recent90"].includes(String(process.env.PRODUCT_DETAIL_PERIOD || "recent30"))
  ? String(process.env.PRODUCT_DETAIL_PERIOD || "recent30")
  : "recent30";
const productSnapshotPeriod = ["recent7", "recent30", "recent90"].includes(String(process.env.PRODUCT_SNAPSHOT_PRODUCT_PERIOD || "recent7"))
  ? String(process.env.PRODUCT_SNAPSHOT_PRODUCT_PERIOD || "recent7")
  : "recent7";
const shopSnapshotPeriod = ["recent7", "recent30", "recent90"].includes(String(process.env.PRODUCT_SNAPSHOT_SHOP_PERIOD || "recent30"))
  ? String(process.env.PRODUCT_SNAPSHOT_SHOP_PERIOD || "recent30")
  : "recent30";
let requestedDetailProducts = [];
try {
  const parsed = JSON.parse(process.env.PRODUCT_DETAIL_PRODUCTS || "[]");
  requestedDetailProducts = Array.isArray(parsed) ? parsed.filter(item => item && (item.id || item.productId) && (item.detailUrl || item.productUrl || item.url)) : [];
} catch {}
let requestedDetailShops = [];
try {
  const parsed = JSON.parse(process.env.PRODUCT_DETAIL_SHOPS || "[]");
  requestedDetailShops = Array.isArray(parsed) ? parsed.filter(item => item && (item.id || item.shopId) && (item.detailUrl || item.shopUrl || item.sourceUrl)) : [];
} catch {}
const mergeExistingReport = process.env.PRODUCT_MERGE_EXISTING_REPORT === "1";
const skipDerivedShops = process.env.PRODUCT_SKIP_DERIVED_SHOPS === "1";
const marketLabels = { US: "美国", ID: "印尼", UK: "英国", PH: "菲律宾", TH: "泰国", MY: "马来西亚", VN: "越南", SG: "新加坡", MX: "墨西哥", ES: "西班牙", DE: "德国", IT: "意大利", FR: "法国", BR: "巴西", JP: "日本" };
const marketCodes = Object.fromEntries(Object.entries(marketLabels).map(([code, label]) => [label, code]));
const market = marketCodes[requestedMarket] || requestedMarket.toUpperCase();
const periodLabels = { recent7: "近7天", recent30: "近30天", recent90: "近90天" };
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const clean = value => String(value || "").replace(/\s+/g, " ").trim();
const exact = value => new RegExp(`^${String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const emitProgress = progress => console.log(`__PRODUCT_MONITOR_PROGRESS__${JSON.stringify(progress)}`);

async function waitForZhengheDetailPage(page, entity) {
  const startedAt=Date.now(),timeout=entity==="shop"?shopReadyTimeoutMs:detailReadyTimeoutMs;
  let lastState={status:"loading",pathname:""};
  while(Date.now()-startedAt<timeout){
    const bodyText=await page.locator("body").innerText().catch(()=>"");
    lastState=classifyZhengheDetailPage({url:page.url(),text:bodyText,entity});
    if(lastState.status==="ready")return bodyText;
    if(lastState.status==="auth_required"||lastState.status==="session_redirect"){
      const error=new Error("郑和专用采集浏览器登录已失效，请先在专用浏览器重新登录郑和数据后再采集");
      error.code="ZHENGHE_AUTH_REQUIRED";
      error.fatal=true;
      throw error;
    }
    await sleep(250);
  }
  const label=entity==="shop"?"小店/店铺概览":"商品概览";
  throw new Error(`郑和${entity==="shop"?"店铺":"商品"}详情页在 ${Math.round(timeout/1000)} 秒内未出现${label}（当前路径：${lastState.pathname||"未知"}）`);
}

function isZhengheDetailUrl(value, entity="product") {
  return Boolean(resolveZhengheDetailNavigationUrl(value,entity));
}

async function resolveProductShopNavigation(page, product) {
  const configuredUrl=resolveZhengheDetailNavigationUrl([product.shopUrl,product.shopDetailUrl],"shop");
  if(configuredUrl)return {id:zhengheDetailId(configuredUrl,"shop"),detailUrl:configuredUrl};
  // The official product workbook contains the shop name but not its ID. Read only the
  // official shop navigation href; no shop metrics or other business facts come from DOM.
  const links=await page.locator('a[href*="/shop/search/detail"]').evaluateAll(nodes=>nodes.map(node=>({
    href:node.getAttribute("href")||"",
    text:String(node.textContent||"").replace(/\s+/g," ").trim(),
  }))).catch(()=>[]);
  const expectedShop=clean(product.shop).toLocaleLowerCase();
  const matched=links.find(link=>clean(link.text).toLocaleLowerCase()===expectedShop);
  const validUrls=[...new Set(links.map(link=>resolveZhengheDetailNavigationUrl(link.href,"shop")).filter(Boolean))];
  // Never attach the first unrelated shop when the page contains several shop links.
  // Exact shop-name match wins; a single unambiguous official navigation target is the fallback.
  const detailUrl=resolveZhengheDetailNavigationUrl(matched?.href,"shop")||(validUrls.length===1?validUrls[0]:"");
  return detailUrl?{id:zhengheDetailId(detailUrl,"shop"),detailUrl}:{id:"",detailUrl:""};
}

function match(text, expression, index = 1) { return String(text || "").match(expression)?.[index]?.trim() || ""; }
function pair(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return match(text, new RegExp(`${escaped}[:：]\\s*([^\\n]+)`));
}
function metricOrNull(value) {
  if (!String(value || "").match(/-?\d/)) return null;
  return parseZhengheMetric(value);
}
export function parseDetail(text, period = "近30天") {
  const overview = text.split("商品概览").slice(-1)[0] || text;
  const periodRevenueMatch = overview.match(/销售额\s*\n([^\n]+)(?:\n(\([^)]+\)))?/);
  const summaryPair = (label) => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // 郑和会把大数字显示为 2.02万 / 1.3亿；单位属于原始证据，不能因只匹配纯数字而丢字段。
    const found = overview.match(new RegExp(`${escaped}\\s*\\n\\s*(--|[\\d,.万亿]+)\\s*\\/\\s*(--|[\\d,.万亿]+)`));
    return { newValue: found?.[1] || "", total: found?.[2] || "" };
  };
  const creators = summaryPair("关联达人");
  const videos = summaryPair("关联视频");
  const lives = summaryPair("关联直播");
  return {
    category: pair(text, "商品类目"), sourceUpdatedAt: pair(text, "更新时间"), price: pair(text, "售价"),
    stockSku: pair(text, "商品库存"), commission: pair(text, "佣金"), totalSales: pair(text, "总销量"),
    totalRevenue: pair(text, "总销售额"), listedAt: pair(text, "预估上架时间"), reviewCount: pair(text, "评价数量"),
    rating: match(text, /商品评分:\s*\n?([^\n]+)/), shopType: pair(text, "店铺类型"),
    period, dateRange: match(overview, /(20\d{2}-\d{2}-\d{2}\s*~\s*20\d{2}-\d{2}-\d{2})/),
    periodSales: match(overview, /销量\s*\n([^\n]+)/), periodRevenue: [periodRevenueMatch?.[1], periodRevenueMatch?.[2]].filter(Boolean).join(" "),
    minPrice: match(overview, /最低售价\s*\n([^\n]+)/), exposure: match(overview, /曝光量\s*\n([^\n]+)/),
    conversionRate: match(overview, /转化率\s*\n([^\n]+)/), creatorsNew: creators.newValue, creatorsTotal: creators.total,
    videosNew: videos.newValue, videosTotal: videos.total, livesNew: lives.newValue, livesTotal: lives.total,
  };
}

function productOverviewContentReady(overview = {}) {
  return ["creatorsTotal","videosTotal","livesTotal"].every(key=>metricOrNull(overview[key])!==null);
}

async function readProductOverviewWhenReady(page, period) {
  let bestText="",previousSignature="",stableRounds=0;
  for(let round=0;round<24;round+=1){
    await page.locator(".ant-spin-spinning").waitFor({state:"hidden",timeout:5_000}).catch(()=>{});
    const rawText=await page.locator("body").innerText().catch(()=>"");
    const overview=parseDetail(rawText,period);
    const signature=JSON.stringify([overview.periodSales,overview.periodRevenue,overview.price,overview.creatorsTotal,overview.videosTotal,overview.livesTotal]);
    if(rawText.length>500&&signature===previousSignature)stableRounds+=1;else stableRounds=0;
    if(rawText.length>bestText.length)bestText=rawText;
    const coreReady=Boolean(overview.periodSales||overview.periodRevenue||overview.price);
    // 有明确数字时两轮稳定即可；内容汇总仍为空时至少持续观察 3 秒，避免保存异步占位状态。
    if(coreReady&&stableRounds>=(productOverviewContentReady(overview)?2:6))return rawText;
    previousSignature=signature;
    await sleep(500);
  }
  return bestText;
}

function parseSummaryPair(section, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const found = String(section || "").match(new RegExp(`${escaped}\\s*\\n([\\d,.万亿]+)\\s*\\/\\s*([\\d,.万亿]+)`));
  return { newRaw: found?.[1] || "", totalRaw: found?.[2] || "", newValue: metricOrNull(found?.[1]), total: metricOrNull(found?.[2]) };
}

function parseShopOverview(text, shop = {}, period = "近30天") {
  const section = text.split("小店概览").slice(-1)[0] || text;
  const periodRevenueMatch = section.match(/销售额\s*\n([^\n]+)(?:\n(\([^)]+\)))?/);
  const creators = parseSummaryPair(section, "关联达人");
  const videos = parseSummaryPair(section, "关联视频");
  const lives = parseSummaryPair(section, "关联直播");
  return {
    name: shop.name || "", shopId: shop.id || "", logoUrl: shop.logoUrl || "", detailUrl: shop.detailUrl || "",
    market: pair(text, "主营国家") || shop.market || "", category: pair(text, "主营类目"), shopType: pair(text, "店铺类型"),
    sourceUpdatedAt: pair(text, "更新时间"), totalSalesRaw: pair(text, "总销量"), totalSales: metricOrNull(pair(text, "总销量")),
    totalRevenueRaw: pair(text, "总销售额"), totalRevenue: metricOrNull(pair(text, "总销售额")),
    productCountRaw: pair(text, "商品数"), productCount: metricOrNull(pair(text, "商品数")),
    rating: match(text, /店铺评分:\s*\n?([^\n]+)/), reviewCountRaw: pair(text, "评价数量"),
    accountId: match(text, /ID:\s*([^\s]+)/), followersRaw: match(text, /([\d,.万亿]+)\s*\n粉丝数/), likesRaw: match(text, /([\d,.万亿]+)\s*\n点赞数/), accountVideosRaw: match(text, /([\d,.万亿]+)\s*\n视频数/),
    period, dateRange: match(section, /(20\d{2}-\d{2}-\d{2}\s*~\s*20\d{2}-\d{2}-\d{2})/),
    periodSalesRaw: match(section, /销量\s*\n([^\n]+)/), periodSales: metricOrNull(match(section, /销量\s*\n([^\n]+)/)),
    periodRevenueRaw: [periodRevenueMatch?.[1], periodRevenueMatch?.[2]].filter(Boolean).join(" "), periodRevenue: metricOrNull(periodRevenueMatch?.[1]),
    averagePriceRaw: match(section, /平均售价\s*\n([^\n]+)/), activeProductCountRaw: match(section, /动销商品数\s*\n([^\n]+)/), activeProductCount: metricOrNull(match(section, /动销商品数\s*\n([^\n]+)/)),
    creatorsNewRaw: creators.newRaw, creatorsNew: creators.newValue, creatorsTotalRaw: creators.totalRaw, creatorsTotal: creators.total,
    videosNewRaw: videos.newRaw, videosNew: videos.newValue, videosTotalRaw: videos.totalRaw, videosTotal: videos.total,
    livesNewRaw: lives.newRaw, livesNew: lives.newValue, livesTotalRaw: lives.totalRaw, livesTotal: lives.total,
  };
}

async function waitReady(page) {
  await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {});
  await page.locator("tbody.ant-table-tbody tr.ant-table-row[data-row-key]").first().waitFor({ state: "visible", timeout: 30_000 });
  let previous="",stable=0;
  for(let attempt=0;attempt<20;attempt+=1){
    const current=clean(await page.locator("tbody.ant-table-tbody tr.ant-table-row[data-row-key]").first().innerText().catch(()=>""));
    if(current&&current===previous)stable+=1;else stable=0;
    if(stable>=2)return;
    previous=current;await sleep(350);
  }
  if(!previous)throw new Error("郑和商品列表尚未加载完成");
}

async function applySearch(page) {
  await page.goto("https://tk.zhenghedata.com/product/search", { waitUntil: "domcontentloaded", timeout: 30_000 });
  const body = await page.locator("body").innerText().catch(() => "");
  if (/注册 \/ 登录|手机号登录/.test(body) && !/商品搜索/.test(body)) throw new Error("郑和账号未登录");
  const searchInput = page.locator('input[placeholder*="建议输入当地语言"]').first();
  await searchInput.waitFor({ state: "visible", timeout: 20_000 });
  const marketLabel = marketLabels[market] || "全球";
  const marketItem = page.locator("table.custom-table:visible").first().locator("tr").nth(0).locator(".item").filter({ hasText: exact(marketLabel) }).first();
  if (await marketItem.isVisible().catch(() => false) && !clean(await marketItem.getAttribute("class")).includes("activte")) {
    await marketItem.click(); await sleep(900);
  }
  await searchInput.fill(query);
  const wrapper = searchInput.locator("xpath=..");
  const action = wrapper.locator("div.pointer").filter({ hasText: exact("翻译并搜索") }).first();
  if (await action.isVisible().catch(() => false)) await action.click(); else await searchInput.press("Enter");
  await waitReady(page);
  return { marketLabel, translatedQuery: await searchInput.inputValue().catch(() => query) };
}

async function selectPeriod(page, value) {
  const input = page.locator(`input.ant-radio-button-input[value="${value}"]`).first();
  const label = input.locator("xpath=ancestor::label[1]");
  await label.waitFor({ state: "visible", timeout: 15_000 });
  if (!clean(await label.getAttribute("class")).includes("checked")) {
    const before = await page.locator("tbody.ant-table-tbody tr.ant-table-row[data-row-key]").first().innerText().catch(() => "");
    await label.click();
    await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {});
    for (let i = 0; i < 30; i += 1) {
      const after = await page.locator("tbody.ant-table-tbody tr.ant-table-row[data-row-key]").first().innerText().catch(() => "");
      if (after && after !== before) break;
      await sleep(250);
    }
  }
  await waitReady(page);
}

async function collectSearchRows(page, limit = 20) {
  const rows = page.locator("tbody.ant-table-tbody tr.ant-table-row[data-row-key]");
  const output = new Map();
  for (let index = 0; index < await rows.count() && output.size < limit; index += 1) {
    const row = rows.nth(index);
    const key = String(await row.getAttribute("data-row-key") || "");
    const id = key.match(/^\d+/)?.[0];
    if (!id || output.has(id)) continue;
    const cells = await row.locator("td").allTextContents();
    const info = row.locator("td").first();
    const title = clean(await info.locator(".link").first().innerText().catch(() => ""));
    if (!title) continue;
    const parsed = parseZhengheProductSearchRow(cells);
    const shopCell = row.locator("td").nth(1);
    const shop = clean(await shopCell.locator(".link.pointer,.link").first().innerText().catch(() => "")) || clean(cells[1]).split(/本土店|跨境店/)[0];
    const category = clean((await info.locator(".ant-tag").allTextContents().catch(() => []))[0]);
    const imageUrl = String(await info.locator("img.ant-image-img").first().getAttribute("src").catch(() => "") || "");
    output.set(id, {
      id, rank: output.size + 1, title, category, shop, market: marketLabels[market] || market, marketCode: market,
      imageUrl, detailUrl: `https://tk.zhenghedata.com/product/search/detail?id=${id}`,
      sales: parsed.sales, salesRaw: parsed.salesRaw, growthRate: parsed.growthRate, gmv: parsed.gmv, gmvRaw: parsed.gmvRaw,
      price: parsed.price, priceRaw: parsed.priceRaw, exposure: parsed.exposure, exposureRaw: parsed.exposureRaw,
      conversionRate: parsed.conversionRate, relatedCreators: parsed.relatedCreators, relatedVideos: parsed.relatedVideos,
      relatedLives: parsed.relatedLives, commissionRate: parsed.commissionRate, commissionRaw: parsed.commissionRaw,
      totalSales: parsed.totalSales, totalSalesRaw: parsed.totalSalesRaw, listedAt: parsed.listedAt,
      shopType: parsed.shopType, shopTotalSales: parsed.shopTotalSales, shopTotalSalesRaw: parsed.shopTotalSalesRaw,
      sourceUrl: page.url(), sourceCells: cells.map(clean), capturedAt: new Date().toISOString(),
    });
  }
  return [...output.values()];
}

async function tableRows(page, headerPattern, limit = 10) {
  const wrappers = page.locator(".ant-table-wrapper:visible");
  for (let i = 0; i < await wrappers.count(); i += 1) {
    const wrapper = wrappers.nth(i);
    const wrapperText = clean(await wrapper.innerText().catch(() => ""));
    if (!headerPattern.test(wrapperText)) continue;
    const rows = wrapper.locator("tbody tr.ant-table-row");
    const output = [];
    for (let j = 0; j < Math.min(limit, await rows.count()); j += 1) {
      const row = rows.nth(j);
      const cells = (await row.locator("td").allTextContents()).map(clean);
      if (!cells.some(Boolean)) continue;
      const links = await row.locator("a").evaluateAll(items => items.map(item => ({ text: item.innerText.trim(), href: item.href })));
      output.push({ cells, links, imageUrl: await row.locator("img").first().getAttribute("src").catch(() => "") });
    }
    return output;
  }
  return [];
}

async function waitTableStable(page, headerPattern) {
  let previous="",stable=0;
  for(let attempt=0;attempt<30;attempt+=1){
    const wrappers=page.locator(".ant-table-wrapper:visible");
    let current="";
    for(let index=0;index<await wrappers.count();index+=1){
      const wrapper=wrappers.nth(index),content=clean(await wrapper.innerText().catch(()=>""));
      if(headerPattern.test(content)){current=content;break;}
    }
    if(current&&current===previous)stable+=1;else stable=0;
    if(stable>=2)return;
    previous=current;await sleep(400);
  }
}

async function activeTableState(page, headerPattern) {
  const wrappers = page.locator(".ant-table-wrapper:visible");
  for (let index = 0; index < await wrappers.count(); index += 1) {
    const wrapper = wrappers.nth(index);
    const content = clean(await wrapper.innerText().catch(() => ""));
    if (!headerPattern.test(content)) continue;
    return {
      content,
      rowCount:await wrapper.locator("tbody tr.ant-table-row").count(),
      empty:await wrapper.locator(".ant-empty, tbody tr.ant-table-placeholder").count() > 0 || /暂无数据/.test(content),
    };
  }
  return { content:"", rowCount:0, empty:false };
}

async function selectActiveDetailPeriod(page, headerPattern) {
  const input = page.locator(`label:visible input[type="radio"][value="${detailPeriod}"]`).last();
  if (!await input.count()) return false;
  if (!await input.isChecked().catch(() => false)) {
    await input.locator("xpath=ancestor::label[1]").click({ force:true });
    await page.locator(".ant-spin-spinning").waitFor({ state:"hidden", timeout:20_000 }).catch(() => {});
    await waitTableStable(page, headerPattern);
  }
  return true;
}

async function selectOverviewPeriod(page, period) {
  const selector=`label:visible input[type="radio"][value="${period}"]`;
  let selected=false;
  for(let attempt=0;attempt<3&&!selected;attempt+=1){
    const input=page.locator(selector).first();
    if(!await input.count()){
      await sleep(500);
      continue;
    }
    if(!await input.isChecked().catch(()=>false)){
      await input.locator("xpath=ancestor::label[1]").click({force:true}).catch(()=>{});
      await page.locator(".ant-spin-spinning").waitFor({state:"hidden",timeout:20_000}).catch(()=>{});
    }
    selected=await input.isChecked().catch(()=>false);
    if(!selected)await sleep(500);
  }
  if(!selected)return false;
  let previous="",stable=0;
  for(let round=0;round<20;round+=1){
    const current=clean(await page.locator("body").innerText().catch(()=>""));
    if(current.length>500&&current===previous)stable+=1;else stable=0;
    if(stable>=2)return await page.locator(selector).first().isChecked().catch(()=>false);
    previous=current;await sleep(400);
  }
  return await page.locator(selector).first().isChecked().catch(()=>false);
}

async function expectedModuleRows(page, moduleKey) {
  const text = await page.locator("body").innerText().catch(() => "");
  const patterns = {
    creators:/带货达人数[:：]\s*([\d,.万亿]+)/,
    videos:/带货视频数[:：]\s*([\d,.万亿]+)/,
    lives:/带货直播数[:：]\s*([\d,.万亿]+)/,
    reviews:/(?:评价数量|评论数)[:：]\s*([\d,.万亿]+)/,
  };
  const matched = text.match(patterns[moduleKey]);
  return matched ? metricOrNull(matched[1]) : null;
}

function responseArraySize(value, depth = 0) {
  if (depth > 7 || value === null || value === undefined) return 0;
  if (Array.isArray(value)) {
    const objectRows = value.filter(item => item && typeof item === "object");
    return Math.max(objectRows.length, ...value.map(item => responseArraySize(item, depth + 1)), 0);
  }
  if (typeof value !== "object") return 0;
  return Math.max(0, ...Object.values(value).map(item => responseArraySize(item, depth + 1)));
}

function startJsonEvidenceCapture(page) {
  const responses = [];
  const pending = new Set();
  const listener = response => {
    const request = response.request();
    if (!['xhr','fetch'].includes(request.resourceType())) return;
    // API pagination replays already return their parsed JSON body to Node through
    // page.evaluate. Reading that same body again through Playwright can leave a
    // CDP getResponseBody command pending on some Zhenghe endpoints (notably
    // reviews), which in turn prevents the detail page from closing.
    if (request.headers()['x-product-monitor-replay'] === '1') return;
    const contentType = String(response.headers()['content-type'] || '');
    if (!/json/i.test(contentType)) return;
    const job = response.json().then(body => {
      responses.push({
        url:response.url(), method:request.method(), status:response.status(),
        postData:request.postData() || "", capturedAt:new Date().toISOString(),
        candidateRowCount:responseArraySize(body), body,
      });
    }).catch(() => {}).finally(() => pending.delete(job));
    pending.add(job);
  };
  page.on('response', listener);
  const flush = async (timeoutMs = 5_000) => {
    if (!pending.size) return;
    await Promise.race([Promise.allSettled([...pending]), sleep(timeoutMs)]);
  };
  return {
    responses,
    flush,
    async stop() {
      page.off('response', listener);
      await flush();
    },
  };
}

function findRecordsPage(value, depth = 0) {
  if (!value || depth > 8 || typeof value !== 'object') return null;
  if (Array.isArray(value.records)) {
    return {
      records:value.records,
      total:Number.isFinite(Number(value.total)) ? Number(value.total) : value.records.length,
      current:Number(value.current || 1), size:Number(value.size || value.records.length || 20), pages:Number(value.pages || 0),
    };
  }
  for (const child of Object.values(value)) {
    const found=findRecordsPage(child,depth+1);
    if(found)return found;
  }
  return null;
}

function apiModuleUrlMatches(moduleKey, url) {
  const patterns={
    creators:/\/author\//i,
    videos:/\/video(?:\?|$)/i,
    lives:/\/(?:room|live)(?:\?|$|\/)/i,
    reviews:/\/review\/(?:page|list)/i,
    products:/\/product\//i,
  };
  return patterns[moduleKey]?.test(String(url||'')) ?? true;
}

async function replayApiPageBatch(page, template, postData, pageNumbers, pageSize) {
  return page.evaluate(async input => {
    const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
    const requestOne = async pageNum => {
      for (let attempt = 1; attempt <= input.retries; attempt += 1) {
        const timestamp = Date.now() + pageNum + attempt;
        const requestUrl = new URL(input.url);
        if (requestUrl.searchParams.has('t')) requestUrl.searchParams.set('t', String(timestamp));
        const payload = { ...input.postData, pageNum, pageSize:input.pageSize, t:timestamp };
        try {
          const response = await fetch(requestUrl.href, {
            method:input.method || 'POST', credentials:'include', headers:{ 'Content-Type':'application/json', 'X-Product-Monitor-Replay':'1' },
            body:input.method === 'GET' ? undefined : JSON.stringify(payload),
          });
          let body = null;
          try { body = await response.json(); } catch {}
          if (response.ok) return { pageNum, ok:true, status:response.status, body };
          if (attempt < input.retries && (response.status === 429 || response.status >= 500)) {
            await pause(250 * attempt);
            continue;
          }
          return { pageNum, ok:false, status:response.status, body };
        } catch (error) {
          if (attempt < input.retries) { await pause(250 * attempt); continue; }
          return { pageNum, ok:false, status:0, error:String(error?.message || error) };
        }
      }
    };
    return Promise.all(input.pageNumbers.map(requestOne));
  }, { url:template.url, method:template.method, postData, pageNumbers, pageSize, retries:detailApiRetries });
}

async function collectApiPaginatedRows(page, capture, moduleKey, { existingRows = [], normalizeRow = row => row, previousComplete = false, onProgress = () => {} } = {}) {
  await capture.flush();
  const candidates=capture.responses.map(response=>({...response,pageData:findRecordsPage(response.body?.extData??response.body)}))
    .filter(response=>response.status>=200&&response.status<300&&response.pageData&&apiModuleUrlMatches(moduleKey,response.url))
    .sort((a,b)=>Number(b.pageData.total)-Number(a.pageData.total)||Number(b.pageData.records.length)-Number(a.pageData.records.length));
  const template=candidates[0];
  if(!template)return null;
  let postData={};
  try{postData=JSON.parse(template.postData||'{}');}catch{return null;}
  const capturedFirstPage=template.pageData;
  const originalPageSize=Math.max(1,Number(capturedFirstPage.size)||Number(postData.pageSize)||20);
  const preferredPageSize=Math.max(originalPageSize,Math.min(200,Number(process.env.PRODUCT_DETAIL_API_PAGE_SIZE||100)));
  let expectedTotal=Math.max(0,Number(capturedFirstPage.total)||0);
  let effectivePageSize=originalPageSize;
  let firstPageData=capturedFirstPage;

  if (expectedTotal > capturedFirstPage.records.length && preferredPageSize !== originalPageSize) {
    const probeSizes=[...new Set([preferredPageSize,50,originalPageSize].filter(size=>size>=originalPageSize))].sort((a,b)=>b-a);
    for (const size of probeSizes) {
      if (size === originalPageSize) { effectivePageSize=originalPageSize;firstPageData=capturedFirstPage;break; }
      const [probe]=await replayApiPageBatch(page,template,postData,[1],size);
      const probePage=probe?.ok?findRecordsPage(probe.body?.extData??probe.body):null;
      const actualSize=Math.max(Number(probePage?.size)||0,probePage?.records?.length||0);
      if (probePage?.records?.length&&(actualSize>originalPageSize||probePage.records.length>=expectedTotal)) { effectivePageSize=actualSize;firstPageData=probePage;break; }
    }
  }

  expectedTotal=Math.max(0,Number(firstPageData.total)||expectedTotal);
  let targetPages=Math.max(1,Number(firstPageData.pages)||Math.ceil(expectedTotal/effectivePageSize)||1);
  const normalizedExisting=mergeDetailRows([],existingRows,moduleKey);
  const knownIdentities=new Set(normalizedExisting.map(row=>detailRowIdentity(row,moduleKey)));
  const canIncrement=detailIncremental&&previousComplete&&normalizedExisting.length>0&&normalizedExisting.length<=expectedTotal;
  // Keep the current API rows separate from historical rows. Starting with the
  // historical rows makes changed or unstable IDs inflate the row count above
  // Zhenghe's current total, forcing a slow DOM fallback even when every current
  // page has already been fetched.
  let fetchedRows=[],rows=[];
  let pageCount=0,paginationExhausted=false,incrementalComplete=false,error='',encounteredKnownPage=false;
  const acceptPage=(pageNum,pageData)=>{
    expectedTotal=Math.max(0,Number(pageData.total)||expectedTotal);
    targetPages=Math.max(pageNum,Number(pageData.pages)||Math.ceil(expectedTotal/effectivePageSize)||1);
    const normalized=pageData.records.map(normalizeRow);
    if(canIncrement&&normalized.length&&normalized.every(row=>knownIdentities.has(detailRowIdentity(row,moduleKey))))encounteredKnownPage=true;
    fetchedRows=mergeDetailRows(fetchedRows,normalized,moduleKey);
    rows=canIncrement&&encounteredKnownPage?mergeDetailRows(normalizedExisting,fetchedRows,moduleKey):fetchedRows;
    pageCount+=1;
  };
  acceptPage(1,firstPageData);
  incrementalComplete=incrementalPaginationComplete({previousComplete,previousRowCount:normalizedExisting.length,mergedRowCount:rows.length,expectedRowCount:expectedTotal,encounteredKnownPage});
  await onProgress({ page:1, pages:targetPages, rows:rows.length, expectedRows:expectedTotal, reusedRows:canIncrement?normalizedExisting.length:0, concurrency:detailApiConcurrency, incrementalComplete });

  if(expectedTotal===0)paginationExhausted=true;
  let nextPage=2;
  while(!paginationExhausted&&!incrementalComplete&&!error&&nextPage<=Math.min(detailMaxPages,targetPages)){
    const batches=paginationPageBatches(targetPages,{startPage:nextPage,concurrency:detailApiConcurrency,maxPages:detailMaxPages});
    const pageNumbers=batches[0]||[];
    if(!pageNumbers.length)break;
    const results=await replayApiPageBatch(page,template,postData,pageNumbers,effectivePageSize);
    for(const result of [...results].sort((a,b)=>a.pageNum-b.pageNum)){
      if(!result?.ok){error=`接口第 ${result?.pageNum||nextPage} 页请求失败（${result?.status||result?.error||'未知错误'}）`;break;}
      const pageData=findRecordsPage(result.body?.extData??result.body);
      if(!pageData){error=`接口第 ${result.pageNum} 页未返回 records`;break;}
      acceptPage(result.pageNum,pageData);
      if(rows.length>=detailMaxRows){error='达到安全行数上限';break;}
      incrementalComplete=incrementalPaginationComplete({previousComplete,previousRowCount:normalizedExisting.length,mergedRowCount:rows.length,expectedRowCount:expectedTotal,encounteredKnownPage});
    }
    nextPage=Math.max(...pageNumbers)+1;
    paginationExhausted=!error&&nextPage>targetPages&&fetchedRows.length===expectedTotal;
    if(paginationExhausted)rows=fetchedRows;
    await onProgress({ page:Math.min(targetPages,nextPage-1), pages:targetPages, rows:rows.length, expectedRows:expectedTotal, reusedRows:canIncrement?normalizedExisting.length:0, concurrency:detailApiConcurrency, incrementalComplete });
  }
  if(!paginationExhausted&&!incrementalComplete&&!error&&nextPage>targetPages){
    paginationExhausted=fetchedRows.length===expectedTotal;
    if(paginationExhausted)rows=fetchedRows;
  }
  return {
    rows,pageCount,pageSize:effectivePageSize,expectedRowCount:expectedTotal,paginationExhausted,incrementalComplete,
    reusedRowCount:canIncrement?normalizedExisting.length:0,newRowCount:Math.max(0,rows.length-(canIncrement?normalizedExisting.length:0)),concurrency:detailApiConcurrency,
    maxPagesReached:!paginationExhausted&&!incrementalComplete&&!error&&nextPage>detailMaxPages,maxRowsReached:rows.length>=detailMaxRows,error,sourceResponse:template,
  };
}

async function activeTableWrapper(page, headerPattern) {
  const wrappers = page.locator('.ant-table-wrapper:visible');
  for (let index = 0; index < await wrappers.count(); index += 1) {
    const wrapper = wrappers.nth(index);
    if (headerPattern.test(clean(await wrapper.innerText().catch(() => "")))) return wrapper;
  }
  return null;
}

async function selectLargestTablePageSize(page, wrapper) {
  const changer = wrapper.locator('.ant-pagination-options-size-changer:visible').first();
  if (!await changer.isVisible().catch(() => false)) return null;
  await changer.click({ force:true }).catch(() => {});
  const options = page.locator('.ant-select-dropdown:visible .ant-select-item-option');
  const labels = await options.allTextContents().catch(() => []);
  const selected = largestPageSize(labels);
  if (!selected) { await page.keyboard.press('Escape').catch(() => {}); return null; }
  const option = options.filter({ hasText:exact(selected.value) }).first();
  if (!await option.isVisible().catch(() => false)) { await page.keyboard.press('Escape').catch(() => {}); return null; }
  const current = clean(await changer.innerText().catch(() => ""));
  if (current !== selected.value) {
    await option.click({ force:true });
    await page.locator('.ant-spin-spinning').waitFor({ state:'hidden', timeout:20_000 }).catch(() => {});
    await sleep(500);
  } else await page.keyboard.press('Escape').catch(() => {});
  return selected.size;
}

async function readActivePageRows(wrapper) {
  const locators = wrapper.locator('tbody tr.ant-table-row');
  const rows = [];
  for (let index = 0; index < await locators.count(); index += 1) {
    const row = locators.nth(index);
    const cells = (await row.locator('td').allTextContents()).map(clean);
    if (!cells.some(Boolean)) continue;
    rows.push({
      rowKey:clean(await row.getAttribute('data-row-key').catch(() => "")),
      cells,
      links:await row.locator('a').evaluateAll(items => items.map(item => ({ text:item.innerText.trim(), href:item.href }))).catch(() => []),
      imageUrl:String(await row.locator('img').first().getAttribute('src').catch(() => "") || ""),
    });
  }
  return rows;
}

async function collectPaginatedTable(page, headerPattern, moduleKey, fallbackExpectedRows = null) {
  let wrapper = await activeTableWrapper(page, headerPattern);
  if (!wrapper) return { rows:[], pageCount:0, expectedRowCount:fallbackExpectedRows, paginationExhausted:false, error:'未找到明细表格' };
  const pageSize = await selectLargestTablePageSize(page, wrapper).catch(() => null);
  wrapper = await activeTableWrapper(page, headerPattern) || wrapper;
  const paginationText = clean(await wrapper.locator('.ant-pagination').innerText().catch(() => ""));
  const expectedRowCount = expectedRowsFromPagination(paginationText, fallbackExpectedRows);
  let rows = [], pageCount = 0, paginationExhausted = false, repeatedPage = false, maxPagesReached = false, maxRowsReached = false;
  let previousSignature = '';
  for (let pageIndex = 0; pageIndex < detailMaxPages; pageIndex += 1) {
    wrapper = await activeTableWrapper(page, headerPattern) || wrapper;
    const current = await readActivePageRows(wrapper);
    const signature = JSON.stringify(current.map(row => row.rowKey || row.links?.[0]?.href || row.cells.join('|')));
    if (pageIndex > 0 && signature && signature === previousSignature) { repeatedPage = true; break; }
    previousSignature = signature;
    rows = mergeDetailRows(rows, current, moduleKey);
    pageCount += 1;
    if (rows.length >= detailMaxRows) { maxRowsReached = true; break; }
    const next = wrapper.locator('li.ant-pagination-next').first();
    if (!await next.count()) { paginationExhausted = true; break; }
    const disabled = clean(await next.getAttribute('class').catch(() => "")).includes('ant-pagination-disabled')
      || await next.locator('button').isDisabled().catch(() => false);
    if (disabled) { paginationExhausted = true; break; }
    const activeBefore = clean(await wrapper.locator('li.ant-pagination-item-active').innerText().catch(() => ""));
    const firstBefore = clean(await wrapper.locator('tbody tr.ant-table-row').first().innerText().catch(() => ""));
    await next.locator('button').click({ force:true }).catch(() => next.click({ force:true }));
    await page.locator('.ant-spin-spinning').waitFor({ state:'hidden', timeout:20_000 }).catch(() => {});
    for (let round = 0; round < 40; round += 1) {
      const activeAfter = clean(await wrapper.locator('li.ant-pagination-item-active').innerText().catch(() => ""));
      const firstAfter = clean(await wrapper.locator('tbody tr.ant-table-row').first().innerText().catch(() => ""));
      if ((activeAfter && activeAfter !== activeBefore) || (firstAfter && firstAfter !== firstBefore)) break;
      await sleep(250);
    }
  }
  if (!paginationExhausted && !repeatedPage && !maxRowsReached && pageCount >= detailMaxPages) maxPagesReached = true;
  return { rows, pageCount, pageSize, expectedRowCount, paginationExhausted, repeatedPage, maxPagesReached, maxRowsReached };
}

async function saveJsonEvidence(entityType, entityId, moduleKey, responses) {
  if (!responses.length) return "";
  const directory = path.join(path.dirname(outputFile), 'detail-api-responses', `${entityType}-${String(entityId)}`);
  await mkdir(directory, { recursive:true });
  const file = path.join(directory, `${moduleKey}-${Date.now()}.json`);
  await writeFile(file, JSON.stringify({ taskId, batchId, entityType, entityId:String(entityId), module:moduleKey, capturedAt:new Date().toISOString(), responses }, null, 2));
  return file;
}

const officialModuleHeaderRules={
  products:[[/商品标题|商品链接/],[/销量|售价|销售额/]],
  creators:[[/达人昵称|达人ID|达人主页链接/],[/粉丝数|带货视频数|带货直播数/]],
  videos:[[/视频标题|视频链接/],[/播放量|互动率|视频发布时间/]],
  lives:[[/直播间标题|开播时间/],[/观看人次|达人昵称|带货商品数/]],
  reviews:[[/评论ID|评论人|评论内容/],[/评论星级|评论时间|评论国家/]],
};

function exportedRows(buffer,moduleKey="") {
  const workbook=XLSX.read(buffer,{type:"buffer",cellDates:true});
  const rows=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{defval:"",raw:false}));
  const rules=officialModuleHeaderRules[moduleKey];
  if(rules){
    const headerRows=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{header:1,defval:"",raw:false}).slice(0,10));
    const matched=headerRows.some(row=>{
      const headers=(row||[]).map(clean).filter(Boolean);
      return rules.every(group=>group.some(pattern=>headers.some(header=>pattern.test(header))));
    });
    if(!matched)throw new Error(`${moduleKey} 官方 XLSX 表头与当前模块不匹配，已拒绝入库`);
  }
  return rows;
}

function exportedValue(row,patterns) {
  for(const [key,value] of Object.entries(row||{})) {
    if(patterns.some(pattern=>pattern.test(clean(key)))) return clean(value);
  }
  return "";
}

async function exportActiveDetailModule(page,product,moduleKey) {
  const exportButtons=page.getByText("导出",{exact:true});
  const label=exportButtons.last();
  const button=label.locator("xpath=ancestor::button[1]");
  if(!await button.isVisible().catch(()=>false)) throw new Error(`${moduleKey} 导出按钮不可用`);
  await sleep(officialExportSettleMs);
  const download=await clickOfficialExport(page,button,moduleKey);
  const directory=path.join(path.dirname(outputFile),"detail-exports",String(product.id));
  await mkdir(directory,{recursive:true});
  const stamp=Date.now(),file=path.join(directory,`${moduleKey}-${stamp}.xlsx`),pendingFile=path.join(directory,`pending-${moduleKey}-${stamp}.xlsx`);
  await download.saveAs(pendingFile);
  const rows=exportedRows(await readFile(pendingFile),moduleKey);
  await rename(pendingFile,file);
  return {file,sourceFileName:download.suggestedFilename(),rows};
}

async function exportActiveShopModule(page, shop, moduleKey) {
  const label = page.getByText("导出", { exact:true }).last();
  const button = label.locator("xpath=ancestor::button[1]");
  if (!await button.isVisible().catch(() => false)) throw new Error(`${moduleKey} 导出按钮不可用`);
  await sleep(officialExportSettleMs);
  const download=await clickOfficialExport(page,button,moduleKey);
  const directory = path.join(path.dirname(outputFile), "shop-detail-exports", String(shop.id));
  await mkdir(directory, { recursive:true });
  const stamp=Date.now(),file=path.join(directory,`${moduleKey}-${stamp}.xlsx`),pendingFile=path.join(directory,`pending-${moduleKey}-${stamp}.xlsx`);
  await download.saveAs(pendingFile);
  const rows = exportedRows(await readFile(pendingFile),moduleKey);
  await rename(pendingFile,file);
  return { file, sourceFileName:download.suggestedFilename(), rowCount:rows.length, rows };
}

async function clickOfficialExport(page,button,moduleKey) {
  return downloadOfficialModule(page,button,moduleKey,{timeoutMs:officialDownloadTimeoutMs});
}

function creatorFromExport(row,product) {
  const nickname=exportedValue(row,[/达人昵称/,/达人名称/,/^达人$/,/nickname/i]);
  const creatorId=exportedValue(row,[/达人ID/,/账号ID/,/^ID$/,/creator.*id/i]);
  return {
    productId:product.id,productTitle:product.title,nickname,creatorId,
    profileUrl:exportedValue(row,[/达人链接/,/主页链接/,/profile.*url/i]),country:product.market,
    salesRaw:exportedValue(row,[/销量/,/带货销量/]),sales:metricOrNull(exportedValue(row,[/销量/,/带货销量/])),
    gmvRaw:exportedValue(row,[/GMV/,/销售额/]),gmv:metricOrNull(exportedValue(row,[/GMV/,/销售额/])),
    followersRaw:exportedValue(row,[/粉丝/]),followers:metricOrNull(exportedValue(row,[/粉丝/])),
    videosRaw:exportedValue(row,[/视频数/,/带货视频/]),videos:metricOrNull(exportedValue(row,[/视频数/,/带货视频/])),
    livesRaw:exportedValue(row,[/直播数/,/带货直播/]),lives:metricOrNull(exportedValue(row,[/直播数/,/带货直播/])),
    imageUrl:exportedValue(row,[/头像/,/图片/]),sourceUrl:product.detailUrl,
  };
}

function creatorFromApi(row,product){
  return {
    productId:product.id,productTitle:product.title,creatorId:clean(row.authorId||row.creatorId||row.id),nickname:clean(row.nickname||row.uniqueId),
    profileUrl:clean(row.url)||((row.uniqueId||row.authorId)?`https://www.tiktok.com/@${row.uniqueId||row.authorId}`:""),country:clean(row.region)||product.market,
    salesRaw:clean(row.sales),sales:metricOrNull(row.sales),gmvRaw:clean(row.salesVolume),gmv:metricOrNull(row.salesVolume),
    followersRaw:clean(row.followerCount),followers:metricOrNull(row.followerCount),videosRaw:clean(row.salesVideoCount),videos:metricOrNull(row.salesVideoCount),
    livesRaw:clean(row.salesRoomCount),lives:metricOrNull(row.salesRoomCount),imageUrl:clean(row.avatar||row.dataAvatar),sourceUrl:product.detailUrl,
  };
}

function videoFromExport(row,product) {
  const videoUrl=exportedValue(row,[/视频链接/,/视频地址/,/video.*url/i,/TikTok链接/i]);
  return {
    productId:product.id,productTitle:product.title,
    videoId:exportedValue(row,[/视频ID/,/video.*id/i])||videoUrl.match(/video\/(\d+)/)?.[1]||"",
    videoUrl,title:exportedValue(row,[/视频标题/,/^标题$/,/视频内容/]),
    creator:exportedValue(row,[/达人昵称/,/达人名称/,/^达人$/]),country:product.market,
    salesRaw:exportedValue(row,[/销量/,/带货销量/]),sales:metricOrNull(exportedValue(row,[/销量/,/带货销量/])),
    gmvRaw:exportedValue(row,[/GMV/,/销售额/]),gmv:metricOrNull(exportedValue(row,[/GMV/,/销售额/])),
    publishedAt:exportedValue(row,[/发布时间/,/发布日期/]),viewsRaw:exportedValue(row,[/播放量/,/浏览量/]),views:metricOrNull(exportedValue(row,[/播放量/,/浏览量/])),
    engagementRateRaw:exportedValue(row,[/互动率/]),likes:metricOrNull(exportedValue(row,[/点赞/])),
    comments:metricOrNull(exportedValue(row,[/评论/])),shares:metricOrNull(exportedValue(row,[/分享/])),
    imageUrl:exportedValue(row,[/封面/,/图片/]),sourceUrl:product.detailUrl,
  };
}

function videoFromApi(row,product){
  return {
    productId:product.id,productTitle:product.title,videoId:clean(row.videoId||row.id),videoUrl:clean(row.url),title:clean(row.videoDesc||row.title),
    creator:clean(row.nickname||row.uniqueId),creatorId:clean(row.authorId),country:clean(row.region)||product.market,durationSeconds:metricOrNull(row.duration),
    salesRaw:clean(row.sales),sales:metricOrNull(row.sales),gmvRaw:clean(row.salesVolume),gmv:metricOrNull(row.salesVolume),publishedAt:clean(row.releaseTime||row.createTime),
    viewsRaw:clean(row.playCount),views:metricOrNull(row.playCount),engagementRateRaw:clean(row.interactionRatio),likes:metricOrNull(row.diggCount),comments:metricOrNull(row.commentCount),shares:metricOrNull(row.shareCount),
    imageUrl:clean(row.cover||row.dataCover),sourceUrl:product.detailUrl,
  };
}

function liveFromExport(row, product) {
  return {
    productId: product.id, productTitle: product.title,
    title: exportedValue(row, [/直播标题/, /直播间标题/, /^标题$/]),
    creator: exportedValue(row, [/达人昵称/, /主播昵称/, /达人名称/, /^主播$/]),
    liveUrl: exportedValue(row, [/直播链接/, /直播间链接/, /live.*url/i]),
    startedAt: exportedValue(row, [/开播时间/, /直播时间/, /开始时间/]),
    salesRaw: exportedValue(row, [/销量/, /带货销量/]), sales: metricOrNull(exportedValue(row, [/销量/, /带货销量/])),
    gmvRaw: exportedValue(row, [/GMV/, /销售额/]), gmv: metricOrNull(exportedValue(row, [/GMV/, /销售额/])),
    viewersRaw: exportedValue(row, [/观看人数/, /观众数/, /场观/]), viewers: metricOrNull(exportedValue(row, [/观看人数/, /观众数/, /场观/])),
    country: product.market, sourceUrl: product.detailUrl,
  };
}

function liveFromApi(row,product){
  return {
    productId:product.id,productTitle:product.title,liveId:clean(row.roomId||row.liveId||row.id),title:clean(row.title||row.roomTitle),
    creator:clean(row.nickname||row.uniqueId||row.authorName),creatorId:clean(row.authorId),liveUrl:clean(row.url||row.roomUrl),startedAt:clean(row.startTime||row.liveTime||row.createTime),
    salesRaw:clean(row.sales),sales:metricOrNull(row.sales),gmvRaw:clean(row.salesVolume),gmv:metricOrNull(row.salesVolume),viewersRaw:clean(row.viewerCount||row.watchCount),viewers:metricOrNull(row.viewerCount||row.watchCount),
    imageUrl:clean(row.cover||row.avatar),country:clean(row.region)||product.market,sourceUrl:product.detailUrl,
  };
}

function reviewFromExport(row, product) {
  return {
    productId: product.id, productTitle: product.title,
    user: exportedValue(row, [/评论用户/, /用户昵称/, /^用户$/]),
    content: exportedValue(row, [/评论内容/, /^内容$/, /评价内容/]),
    rating: metricOrNull(exportedValue(row, [/评论星级/, /评分/, /星级/])),
    reviewedAt: exportedValue(row, [/评论时间/, /评价时间/, /发布时间/]),
    country: product.market, sourceUrl: product.detailUrl,
  };
}

function reviewFromApi(row,product){
  return {
    productId:product.id,productTitle:product.title,reviewId:clean(row.reviewId||row.id),user:clean(row.reviewerName||row.userName),content:clean(row.reviewText||row.content),
    rating:metricOrNull(row.reviewRating||row.rating),reviewedAt:clean(row.reviewTime||row.reviewDate||row.createTime),sku:clean(row.skuSpecification),emotion:clean(row.reviewEmotionName),
    country:clean(row.reviewCountry)||product.market,sourceUrl:product.detailUrl,
  };
}

function shopRowFromApi(row, shop) {
  return {
    ...row,
    shopId:clean(row.shopId || row.sellerId || shop.id),
    shopName:clean(row.shopName || row.sellerName || shop.name),
    sourceUrl:shop.detailUrl,
    capturedAt:new Date().toISOString(),
  };
}

function exportEvidence(moduleKey, exported, status, sourceType, rowCount, error = "", extra = {}) {
  const count = Number.isFinite(Number(rowCount)) ? Number(rowCount) : 0;
  const limitReached=/xlsx|export/i.test(String(sourceType))&&count>=2000;
  return {
    module:moduleKey,
    status,
    sourceType,
    rowCount:count,
    file:exported?.file || "",
    sourceFileName:exported?.sourceFileName || "",
    limitReached,
    // 仅记录官网实际返回的行数事实。官方 XLSX 成功下载即完成，
    // 不能因为恰好返回 2,000 行而改成 partial/capped 或再次导出。
    error:String(error || ""),
    collectedAt:new Date().toISOString(),
    period:periodLabels[detailPeriod],
    ...extra,
  };
}

async function officialModuleHasNoExportableRows(page) {
  // This UI state is used only to decide that the official site cannot produce an
  // XLSX for the active module. It is never imported as a business metric or as a
  // fabricated numeric zero.
  return page.locator('.ant-empty-description:visible').filter({hasText:/暂无数据|没有数据|无数据/}).first().isVisible().catch(()=>false);
}

async function reusableOfficialModule(existingDetail, key) {
  const rawEvidence=existingDetail?.moduleStatuses?.[key]||existingDetail?.exports?.[key];
  const capOnlyError=/2,?000|触及.*上限|达到.*上限|平台上限|不能视为完整全集/.test(String(rawEvidence?.error||""));
  const normalizedExisting=rawEvidence?.status==="capped"&&rawEvidence?.file
    ? {...existingDetail,moduleStatuses:{...(existingDetail.moduleStatuses||existingDetail.exports||{}),[key]:{...rawEvidence,status:"completed",isComplete:true,error:capOnlyError?"":rawEvidence.error}}}
    : existingDetail;
  const reusable=reusableCompletedModule(normalizedExisting,key);
  const source=String(reusable?.evidence?.sourceType||"");
  const collectedDate=String(reusable?.evidence?.collectedAt||"").slice(0,10);
  if(!reusable||!reusable.evidence?.file||!/xlsx|workbook|official_export/i.test(source))return null;
  if(!detailRetryMissingOnly&&collectedDate&&collectedDate!==reportDate)return null;
  try{await access(reusable.evidence.file);return reusable;}catch{return null;}
}

async function recoverSavedModuleExport(entityType, entityId, moduleKey) {
  const root=path.join(path.dirname(outputFile),entityType==="shop"?"shop-detail-exports":"detail-exports",String(entityId));
  let files=[];
  try{files=(await readdir(root)).filter(name=>name.startsWith(`${moduleKey}-`)&&/\.xlsx$/i.test(name)).sort().reverse();}catch{return null;}
  for(const name of files){
    const file=path.join(root,name);
    try{
      const rows=exportedRows(await readFile(file),moduleKey);
      return {file,sourceFileName:name,rows,rowCount:rows.length,recoveredFromDisk:true};
    }catch{}
  }
  return null;
}

async function collectProductModule(page, product, { key, label, headerPattern, fromExport, existingDetail = null, onProgress = () => {} }) {
  const reusable=await reusableOfficialModule(existingDetail,key);
  if(reusable){
    await onProgress({page:0,pages:0,rows:reusable.rows.length,expectedRows:reusable.rows.length,reusedRows:reusable.rows.length,skippedCompleted:true});
    return reusable;
  }
  const recovered=await recoverSavedModuleExport("product",product.id,key);
  if(recovered){
    const rows=recovered.rows.map(row=>fromExport(row,product));
    await onProgress({page:0,pages:0,rows:rows.length,expectedRows:rows.length,reusedRows:rows.length,skippedCompleted:true,recoveredFromDisk:true});
    return {rows,evidence:exportEvidence(key,recovered,"completed","zhenghe_detail_xlsx_official_export",rows.length,"",{isComplete:true,recoveredFromDisk:true})};
  }
  const tabVisible = await clickTab(page, label, headerPattern);
  if (!tabVisible) {
    return { rows:[], evidence:exportEvidence(key, null, "missing", "not_collected", 0, `郑和未显示${label}模块`) };
  }
  await selectActiveDetailPeriod(page, headerPattern);
  if(await officialModuleHasNoExportableRows(page)){
    return {rows:[],evidence:exportEvidence(key,null,"unavailable","zhenghe_official_export_unavailable",null,`郑和${label}页面明确无可导出数据，官网未生成 XLSX；保持为未采集，不填 0`,{rowCount:null,isComplete:false,terminal:true})};
  }
  await onProgress({page:0,pages:1,rows:0,expectedRows:0,collectionMode:"official-export-only"});
  try {
    const exported = await exportActiveDetailModule(page, product, key);
    const rows = (exported.rows || []).map(row => fromExport(row, product));
    await onProgress({page:1,pages:1,rows:rows.length,expectedRows:rows.length,collectionMode:"official-export-only"});
    return { rows, evidence:exportEvidence(key, exported, "completed", "zhenghe_detail_xlsx_official_export", rows.length, "", { isComplete:true }) };
  } catch (error) {
    return { rows:[], evidence:exportEvidence(key, null, "failed", "zhenghe_detail_xlsx_official_export", null, `郑和${label}官方导出失败：${error.message}`, { rowCount:null,isComplete:false,terminal:false }) };
  }
}

function parseCreator(row, product) {
  const info = row.cells[0] || "";
  const profile = row.links.find(link => /author\/search\/detail/.test(link.href));
  return {
    productId: product.id, productTitle: product.title, nickname: match(info, /预览\s*(.*?)\s*ID:/) || match(info, /^(.*?)\s*ID:/),
    creatorId: match(info, /ID:\s*([^\s]+)/), profileUrl: profile?.href || "", country: product.market,
    salesRaw: row.cells[1] || "", sales: metricOrNull(row.cells[1]), gmvRaw: row.cells[2] || "", gmv: metricOrNull(row.cells[2]),
    followersRaw: row.cells[3] || "", followers: metricOrNull(row.cells[3]), videosRaw: row.cells[4] || "", videos: metricOrNull(row.cells[4]),
    livesRaw: row.cells[5] || "", lives: metricOrNull(row.cells[5]), imageUrl: row.imageUrl || "", sourceUrl: product.detailUrl,
  };
}

function parseVideo(row, product) {
  const info = row.cells[1] || "";
  const analysis = row.links.find(link => /\/ai\/video\?url=/.test(link.href));
  const source = decodeURIComponent(analysis?.href?.match(/[?&]url=([^&]+)/)?.[1] || "");
  const videoId = source.match(/video\/(\d+)/)?.[1] || analysis?.href?.match(/video\/(\d+)/)?.[1] || "";
  return {
    productId: product.id, productTitle: product.title, videoId, videoUrl: source ? `https://${source.replace(/^https?:\/\//, "")}` : "",
    analysisUrl: analysis?.href || "", title: info.replace(/^.*?\d+s\s*/, "").replace(/\s*达人:\s*.*$/, "").trim(),
    creator: match(info, /达人:\s*(.+)$/), country: product.market, durationSeconds: metricOrNull(match(info, /(\d+)s/)),
    salesRaw: row.cells[2] || "", sales: metricOrNull(row.cells[2]), gmvRaw: row.cells[3] || "", gmv: metricOrNull(row.cells[3]),
    publishedAt: row.cells[4] || "", viewsRaw: row.cells[5] || "", views: metricOrNull(row.cells[5]),
    engagementRateRaw: row.cells[6] || "", likes: metricOrNull(row.cells[7]), comments: metricOrNull(row.cells[8]), shares: metricOrNull(row.cells[9]),
    imageUrl: row.imageUrl || "", sourceUrl: product.detailUrl,
  };
}

function parseLive(row, product) {
  const joined = row.cells.join(' ');
  const source = row.links.find(link => /live|room|author/i.test(link.href));
  return {
    productId:product.id, productTitle:product.title,
    liveId:row.rowKey || match(source?.href, /(?:live|room|id)[=/](\d+)/) || '',
    title:row.cells[1] || row.cells[0] || '', creator:match(joined, /(?:达人|主播)[:：]\s*([^\s]+)/),
    liveUrl:source?.href || '', startedAt:row.cells.find(cell => /20\d{2}[-/]\d{1,2}[-/]\d{1,2}/.test(cell)) || '',
    cells:row.cells, imageUrl:row.imageUrl || '', country:product.market, sourceUrl:product.detailUrl,
  };
}

function parseReview(row, product) {
  const joined = row.cells.join(' ');
  return {
    productId:product.id, productTitle:product.title,
    reviewId:row.rowKey || '', user:row.cells[0] || '', content:row.cells[1] || '',
    rating:metricOrNull(match(joined, /([1-5](?:\.\d+)?)\s*(?:星|分)/)),
    reviewedAt:row.cells.find(cell => /20\d{2}[-/]\d{1,2}[-/]\d{1,2}/.test(cell)) || '',
    cells:row.cells, imageUrl:row.imageUrl || '', country:product.market, sourceUrl:product.detailUrl,
  };
}

async function clickTab(page, label, headerPattern) {
  const tab = page.getByRole("tab", { name: label, exact: true }).first();
  if (!await tab.isVisible().catch(() => false)) return false;
  await tab.click({ force: true });
  await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 20_000 }).catch(() => {});
  await waitTableStable(page,headerPattern);
  return true;
}

async function collectDetail(context, product, { existingDetail = null, progressContext = {} } = {}) {
  if(snapshotOnly)throw new Error("郑和已切换为官网导出唯一模式，页面快照采集已停用");
  if(!isZhengheDetailUrl(product.detailUrl,"product")){
    return {status:"failed",productId:product.id,overview:{},creators:[],videos:[],lives:[],reviews:[],error:"已拒绝打开非郑和商品详情地址",capturedAt:new Date().toISOString(),sourceUrl:product.detailUrl||""};
  }
  const page = await context.newPage();
  try {
    let overviewText="",lastError=null;
    for(let attempt=1;attempt<=3;attempt+=1){
      try{
        await page.goto(product.detailUrl, { waitUntil: "domcontentloaded", timeout: 35_000 });
        await waitForZhengheDetailPage(page,"product");
        await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 25_000 }).catch(() => {});
        for(let stable=0,previous="",round=0;round<20;round+=1){
          const rawText=await page.locator("body").innerText().catch(()=>"");
          const current=clean(rawText);
          if(current.length>500&&current===previous)stable+=1;else stable=0;
          overviewText=rawText;previous=current;if(stable>=2)break;await sleep(400);
        }
        if(overviewText.length<500)throw new Error("商品详情内容尚未完整加载");
        break;
      }catch(error){
        if(error?.fatal||error?.code==="ZHENGHE_AUTH_REQUIRED")throw error;
        lastError=error;if(attempt<3)await sleep(attempt*1_500);
      }
    }
    if(overviewText.length<500)throw lastError||new Error("商品详情加载失败");
    if (/注册 \/ 登录|手机号登录/.test(overviewText) && !/商品概览/.test(overviewText)) throw new Error("郑和账号未登录");
    // 页面正文只用于确认登录和模块加载；不得转成业务字段。商品/店铺事实只来自官方导出文件或既有导出字段。
    const overview = {};
    const shopNavigation=await resolveProductShopNavigation(page,product);
    const shopId = shopNavigation.id || clean(product.shopId);
    const shopUrl = shopNavigation.detailUrl || resolveZhengheDetailNavigationUrl(product.shopUrl,"shop") || (shopId ? `https://tk.zhenghedata.com/shop/search/detail?id=${encodeURIComponent(shopId)}` : "");
    const shop = { id:shopId, shopId, name:clean(product.shop), logoUrl:clean(product.shopLogoUrl), detailUrl:shopUrl, market:product.market || "", shopType:clean(product.shopType), sourceProductId:product.id };
    const moduleProgress=moduleKey=>progress=>emitProgress({entityType:"product-module",productId:product.id,module:moduleKey,...progressContext,...progress});
    const creatorResult=await collectProductModule(page,product,{key:"creators",label:"关联达人",headerPattern:/达人信息/,fromExport:creatorFromExport,fromApi:creatorFromApi,fromDom:parseCreator,existingDetail,onProgress:moduleProgress("creators")});
    const videoResult=await collectProductModule(page,product,{key:"videos",label:"关联视频",headerPattern:/视频信息/,fromExport:videoFromExport,fromApi:videoFromApi,fromDom:parseVideo,existingDetail,onProgress:moduleProgress("videos")});
    const liveResult=await collectProductModule(page,product,{key:"lives",label:"关联直播",headerPattern:/直播间信息/,fromExport:liveFromExport,fromApi:liveFromApi,fromDom:parseLive,existingDetail,onProgress:moduleProgress("lives")});
    const reviewResult=await collectProductModule(page,product,{key:"reviews",label:"商品评论",headerPattern:/评论用户/,fromExport:reviewFromExport,fromApi:reviewFromApi,fromDom:parseReview,existingDetail,onProgress:moduleProgress("reviews")});
    const moduleStatuses={creators:creatorResult.evidence,videos:videoResult.evidence,lives:liveResult.evidence,reviews:reviewResult.evidence};
    const missingFields=Object.entries(moduleStatuses).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    const status=missingFields.length?"partial":"completed";
    return { status, productId: product.id, overview, shop, creators:creatorResult.rows, videos:videoResult.rows, exports:moduleStatuses, moduleStatuses, lives:liveResult.rows, reviews:reviewResult.rows, missingFields, collectionMode:status==="completed"?"zhenghe-detail-official-xlsx-export":"zhenghe-detail-official-xlsx-export-partial", capturedAt: new Date().toISOString(), sourceUrl: product.detailUrl };
  } catch (error) {
    if(error?.fatal||error?.code==="ZHENGHE_AUTH_REQUIRED")throw error;
    return { status: "failed", productId: product.id, overview: {}, creators: [], videos: [], lives: [], reviews: [], error: error.message, capturedAt: new Date().toISOString(), sourceUrl: product.detailUrl };
  } finally {
    // A shared CDP page can occasionally keep an outstanding response-body
    // command alive. Do not let one tab block checkpointing the whole batch.
    await Promise.race([page.close(), sleep(5_000)]).catch(() => {});
  }
}

async function collectShopDetail(context, shop, { existingDetail = null, progressContext = {} } = {}) {
  if(snapshotOnly)throw new Error("郑和已切换为官网导出唯一模式，竞品店页面快照采集已停用");
  if(!isZhengheDetailUrl(shop.detailUrl,"shop")){
    return {status:"failed",shopId:shop.id,name:shop.name,logoUrl:shop.logoUrl||"",detailUrl:shop.detailUrl,overview:{},exports:{},error:"已拒绝打开非郑和店铺详情地址",capturedAt:new Date().toISOString(),sourceUrl:shop.detailUrl||""};
  }
  const page = await context.newPage();
  try {
    await page.goto(shop.detailUrl, { waitUntil:"domcontentloaded", timeout:35_000 });
    await waitForZhengheDetailPage(page,"shop");
    await page.locator(".ant-spin-spinning").waitFor({ state:"hidden", timeout:25_000 }).catch(() => {});
    let pageText = "", previous = "", stable = 0;
    for (let round = 0; round < 25; round += 1) {
      pageText = await page.locator("body").innerText().catch(() => "");
      const current = clean(pageText);
      if (current.length > 700 && current === previous) stable += 1; else stable = 0;
      if (stable >= 2) break;
      previous = current;
      await sleep(400);
    }
    if (/注册 \/ 登录|手机号登录/.test(pageText) && !/小店概览/.test(pageText)) throw new Error("郑和账号未登录");
    if (pageText.length < 700) throw new Error("竞品店详情内容尚未完整加载");
    // 页面正文只用于认证和就绪判断；店铺图及业务字段不得从 DOM 补位。
    const logoUrl = String(shop.logoUrl || "");
    const overview = {};
    const modules = [
      ["products", "商品列表", /商品信息/],
      ["creators", "关联达人", /达人信息/],
      ["videos", "关联视频", /视频信息/],
      ["lives", "关联直播", /直播间信息/],
    ];
    const exports = {}, rowsByModule = {};
    for (const [key, label, pattern] of modules) {
      const reusable=await reusableOfficialModule(existingDetail,key);
      if(reusable){
        rowsByModule[key]=reusable.rows;
        exports[key]=reusable.evidence;
        emitProgress({entityType:"shop-module",shopId:shop.id,module:key,...progressContext,page:0,pages:0,rows:reusable.rows.length,expectedRows:reusable.rows.length,reusedRows:reusable.rows.length,skippedCompleted:true});
        continue;
      }
      const recovered=await recoverSavedModuleExport("shop",shop.id,key);
      if(recovered){
        rowsByModule[key]=recovered.rows;
        exports[key]=exportEvidence(key,recovered,"completed","zhenghe_shop_xlsx_official_export",recovered.rows.length,"",{isComplete:true,recoveredFromDisk:true});
        emitProgress({entityType:"shop-module",shopId:shop.id,module:key,...progressContext,page:0,pages:0,rows:recovered.rows.length,expectedRows:recovered.rows.length,reusedRows:recovered.rows.length,skippedCompleted:true,recoveredFromDisk:true});
        continue;
      }
      if (!await clickTab(page, label, pattern)) {
        exports[key] = exportEvidence(key,null,"missing","not_collected",0,`郑和未显示${label}模块`);
        rowsByModule[key] = [];
        continue;
      }
      await selectActiveDetailPeriod(page, pattern);
      if(await officialModuleHasNoExportableRows(page)){
        exports[key]=exportEvidence(key,null,"unavailable","zhenghe_official_export_unavailable",null,`郑和${label}页面明确无可导出数据，官网未生成 XLSX；保持为未采集，不填 0`,{rowCount:null,isComplete:false,terminal:true});
        rowsByModule[key]=[];
        continue;
      }
      emitProgress({entityType:"shop-module",shopId:shop.id,module:key,...progressContext,page:0,pages:1,rows:0,expectedRows:0,collectionMode:"official-export-only"});
      try{
        const exported=await exportActiveShopModule(page,shop,key);
        rowsByModule[key]=exported.rows||[];
        exports[key]=exportEvidence(key,exported,"completed","zhenghe_shop_xlsx_official_export",rowsByModule[key].length,"",{isComplete:true});
        emitProgress({entityType:"shop-module",shopId:shop.id,module:key,...progressContext,page:1,pages:1,rows:rowsByModule[key].length,expectedRows:rowsByModule[key].length,collectionMode:"official-export-only"});
      }catch(error){
        rowsByModule[key]=[];
        exports[key]=exportEvidence(key,null,"failed","zhenghe_shop_xlsx_official_export",null,`郑和${label}官方导出失败：${error.message}`,{rowCount:null,isComplete:false,terminal:false});
      }
    }
    const missingFields=Object.entries(exports).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    return { status:missingFields.length?"partial":"completed", shopId:shop.id, name:shop.name, logoUrl, detailUrl:shop.detailUrl, overview, exports, moduleStatuses:exports, ...rowsByModule, missingFields, collectionMode:missingFields.length?"zhenghe-shop-official-xlsx-export-partial":"zhenghe-shop-official-xlsx-export", capturedAt:new Date().toISOString(), sourceUrl:shop.detailUrl };
  } catch (error) {
    if(error?.fatal||error?.code==="ZHENGHE_AUTH_REQUIRED")throw error;
    return { status:"failed", shopId:shop.id, name:shop.name, logoUrl:shop.logoUrl || "", detailUrl:shop.detailUrl, overview:{}, exports:{}, error:error.message, capturedAt:new Date().toISOString(), sourceUrl:shop.detailUrl };
  } finally {
    await Promise.race([page.close(), sleep(5_000)]).catch(() => {});
  }
}

const browser = await chromium.connectOverCDP(endpoint);
const context = browser.contexts()[0];
if (!context) throw new Error("郑和浏览器没有可用上下文");
const hasDirectTargets=requestedDetailProducts.length>0||requestedDetailShops.length>0;
if(skipRankingSearch&&!hasDirectTargets)throw new Error("详情任务缺少明确对象，禁止退回搜索榜单采集");
const searchPage = skipRankingSearch && hasDirectTargets ? null : context.pages().find(page => page.url().includes("/product/search") && !page.url().includes("detail")) || await context.newPage();
const search = searchPage ? await applySearch(searchPage) : { marketLabel:marketLabels[market] || market || "全球", translatedQuery:query };
const periods = {};
if (searchPage) {
  for (const value of ["recent7", "recent30", "recent90"]) {
    await selectPeriod(searchPage, value);
    periods[value] = await collectSearchRows(searchPage, 20);
    if (!periods[value].length) throw new Error(`${periodLabels[value]}没有读取到商品结果`);
  }
}
const thirty = periods.recent30 || [];
const queryTokens=clean(query).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(token=>token.length>2);
const scored=thirty.map(item=>({item,score:queryTokens.reduce((sum,token)=>sum+(clean(`${item.title} ${item.category}`).toLowerCase().includes(token)?1:0),0)}));
const detailLimit=Math.max(1,Math.min(100,Number(process.env.PRODUCT_DETAIL_LIMIT||5)));
const selected=(requestedDetailProducts.length
  ? requestedDetailProducts.map(item=>({
      ...item,
      id:String(item.id||item.productId),
      title:clean(item.title||item.name),
      detailUrl:item.detailUrl||item.productUrl||item.url,
      market:item.market||search.marketLabel,
    }))
  : [...scored].sort((a,b)=>b.score-a.score||metricOrNull(b.item.sales)-metricOrNull(a.item.sales)).map(row=>row.item)
).slice(0,detailLimit);
const readJsonFile=async file=>{try{return JSON.parse(await readFile(file,"utf8"));}catch{return null;}};
const priorReports=[];
for(const file of [...new Set([existingReportFile,outputFile].filter(Boolean))]){
  const value=await readJsonFile(file);if(value)priorReports.push(value);
}
const savedCheckpoint=detailResume&&!snapshotOnly?await readJsonFile(detailCheckpointFile):null;
const activeCheckpoint=Boolean(savedCheckpoint&&savedCheckpoint.status==="running"&&savedCheckpoint.taskId===taskId);
const previousDetails=new Map(),previousShops=new Map();
for(const source of [...priorReports,...(activeCheckpoint?[savedCheckpoint]:[])]){
  for(const detail of source.details||[])if(detail?.productId)previousDetails.set(String(detail.productId),detail);
  for(const shop of source.shops||[])if(shop?.shopId)previousShops.set(String(shop.shopId),shop);
}
const resumedProductIds=new Set(activeCheckpoint?(savedCheckpoint.details||[]).filter(item=>item?.status==="completed").map(item=>String(item.productId)):[]);
const resumedShopIds=new Set(activeCheckpoint?(savedCheckpoint.shops||[]).filter(item=>item?.status==="completed").map(item=>String(item.shopId)):[]);
const details = [],shops=[];
const writeCheckpoint=async(status="running")=>{
  if(snapshotOnly||!detailResume)return;
  await mkdir(path.dirname(detailCheckpointFile),{recursive:true});
  await writeFile(detailCheckpointFile,JSON.stringify({schemaVersion:"zhenghe-detail-checkpoint.v1",status,taskId,batchId,updatedAt:new Date().toISOString(),selectedProductIds:selected.map(item=>item.id),details,shops},null,2));
};
for (let index = 0; index < selected.length; index += 1) {
  process.stdout.write(`[${index + 1}/${selected.length}] ${selected[index].title.slice(0, 70)} ... `);
  const previousDetail=previousDetails.get(String(selected[index].id))||null;
  const detail=resumedProductIds.has(String(selected[index].id))&&previousDetail
    ? previousDetail
    : await collectDetail(context,selected[index],{existingDetail:previousDetail,progressContext:{productIndex:index+1,productTotal:selected.length}});
  details.push(detail);
  await writeCheckpoint();
  console.log(detail.status === "completed" ? `官方导出完成（达人${detail.creators.length}，视频${detail.videos.length}）` : detail.status === "partial" ? `部分完成（缺少 ${detail.missingFields.join("、")}）` : `失败：${detail.error}`);
  emitProgress({entityType:"product",completed:index+1,total:selected.length,productId:selected[index].id,status:detail.status,resumed:resumedProductIds.has(String(selected[index].id))});
}
const shopTargets = [...new Map([
  ...(skipDerivedShops?[]:details.filter(item => item.status !== "failed" && item.shop?.id && item.shop?.detailUrl).map(item => [item.shop.id, item.shop])),
  ...requestedDetailShops.map(item=>{
    const id=String(item.id||item.shopId);
    return [id,{...item,id,shopId:id,name:clean(item.name),detailUrl:item.detailUrl||item.shopUrl||item.sourceUrl,logoUrl:item.logoUrl||""}];
  }),
]).values()];
for (let index = 0; index < shopTargets.length; index += 1) {
  process.stdout.write(`[店铺 ${index + 1}/${shopTargets.length}] ${shopTargets[index].name.slice(0, 70)} ... `);
  const previousDetail=previousShops.get(String(shopTargets[index].id))||null;
  const detail=resumedShopIds.has(String(shopTargets[index].id))&&previousDetail
    ? previousDetail
    : await collectShopDetail(context,shopTargets[index],{existingDetail:previousDetail,progressContext:{shopIndex:index+1,shopTotal:shopTargets.length}});
  shops.push(detail);
  await writeCheckpoint();
  console.log(detail.status === "completed" ? `官方导出完成（商品${detail.exports?.products?.rowCount ?? "未采集"}，达人${detail.exports?.creators?.rowCount ?? "未采集"}）` : detail.status === "partial" ? `部分完成（缺少 ${detail.missingFields.join("、")}）` : `失败：${detail.error}`);
  emitProgress({entityType:"shop",completed:index+1,total:shopTargets.length,shopId:shopTargets[index].id,status:detail.status,resumed:resumedShopIds.has(String(shopTargets[index].id))});
}
const currentResult = {
  schemaVersion: "zhenghe-browser-product-report.v3", reportDate, query, marketCode: market, market: search.marketLabel,
  translatedQuery: search.translatedQuery, collectionMode: "zhenghe-official-export-only", source: "郑和数据企业版pro",
  capturedAt: new Date().toISOString(), sourceUrl: "https://tk.zhenghedata.com/product/search", taskId, batchId,
  periods, selectedProductIds: selected.map(item => item.id), selectedProducts:selected, details, shops,
  analysisProfile:analysisContext.profile||null,analysisSummary:analysisContext.summary||null,
};
const mergeRowsById=(previous,current,key,moduleKeys=[])=>mergeRowsByIdPreservingModules(previous,current,key,moduleKeys);
let result=currentResult;
if(mergeExistingReport){
  try{
    const previous=JSON.parse(await readFile(outputFile,"utf8"));
    result={
      ...previous,...currentResult,
      periods:Object.keys(currentResult.periods||{}).length?currentResult.periods:(previous.periods||{}),
      selectedProductIds:[...new Set([...(previous.selectedProductIds||[]),...(currentResult.selectedProductIds||[])])],
      selectedProducts:mergeRowsById(previous.selectedProducts,currentResult.selectedProducts,"id"),
      details:mergeRowsById(previous.details,currentResult.details,"productId",["creators","videos","lives","reviews"]),
      shops:mergeRowsById(previous.shops,currentResult.shops,"shopId",["products","creators","videos","lives"]),
    };
  }catch{}
}
const compactModule=(key,value,rowCount,sourceType)=>{
  const currentSource=String(value?.sourceType||"");
  if(value?.status==="failed")return {...value,module:key,rowCount:null,file:"",rows:undefined,isComplete:false,terminal:false};
  if(value?.status==="unavailable"&&value?.terminal)return {...value,module:key,rowCount:null,isComplete:false};
  if(value?.status&&value?.file&&/xlsx|workbook|official_export/i.test(currentSource)){
    const accepted=["completed","capped"].includes(value.status),capOnlyError=/2,?000|触及.*上限|达到.*上限|平台上限|不能视为完整全集/.test(String(value.error||""));
    return {...value,module:key,status:accepted?"completed":value.status,isComplete:accepted?true:value.isComplete,error:accepted&&capOnlyError?"":value.error,rowCount:value.rowCount??value.rows?.length??rowCount??0,rows:undefined,sampleRows:undefined};
  }
  if(value?.file)return exportEvidence(key,value,"completed",sourceType,value.rowCount??value.rows?.length??rowCount??0);
  return exportEvidence(key,null,"missing","not_collected",0,`${key} 未取得郑和官方导出文件；旧 API、DOM 或快照数据不再使用`);
};
if(officialExportOnly){
  result.details=(result.details||[]).map(detail=>{
    const rowCounts={creators:(detail.creators||[]).length,videos:(detail.videos||[]).length,lives:(detail.lives||[]).length,reviews:(detail.reviews||[]).length};
    const moduleStatuses=Object.fromEntries(Object.keys(rowCounts).map(key=>[key,compactModule(key,detail.moduleStatuses?.[key]||detail.exports?.[key],rowCounts[key],"zhenghe_detail_xlsx")]));
    const missingFields=Object.entries(moduleStatuses).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    const stripRaw=rows=>(rows||[]).map(({raw,...row})=>row);
    const officialRows=key=>moduleStatuses[key]?.status==="completed"?stripRaw(detail[key]):[];
    return {...detail,status:detail.status==="failed"?"failed":missingFields.length?"partial":"completed",creators:officialRows("creators"),videos:officialRows("videos"),lives:officialRows("lives"),reviews:officialRows("reviews"),exports:moduleStatuses,moduleStatuses,missingFields};
  });
  result.shops=(result.shops||[]).map(shop=>{
    const keys=["products","creators","videos","lives"],moduleStatuses=Object.fromEntries(keys.map(key=>[key,compactModule(key,shop.moduleStatuses?.[key]||shop.exports?.[key],shop.exports?.[key]?.rowCount,"zhenghe_shop_xlsx")]));
    const missingFields=Object.entries(moduleStatuses).filter(([,value])=>value.status!=="completed").map(([key])=>key);
    const officialRows=Object.fromEntries(keys.map(key=>[key,moduleStatuses[key]?.status==="completed"?(shop[key]||[]):[]]));
    return {...shop,...officialRows,status:shop.status==="failed"?"failed":missingFields.length?"partial":"completed",exports:moduleStatuses,moduleStatuses,missingFields};
  });
}
const shopByProduct=new Map((result.details||[]).filter(item=>item.shop?.id).map(item=>[String(item.productId),item.shop]));
result.selectedProducts=(result.selectedProducts||[]).map(product=>{
  const linked=shopByProduct.get(String(product.id||product.productId));
  return linked?{...product,shopId:linked.id,shop:linked.name||product.shop,shopType:linked.shopType||product.shopType,shopUrl:linked.detailUrl,shopLogoUrl:linked.logoUrl}:product;
});
result.evidenceIndex={
  products:(result.details||[]).map(item=>({productId:item.productId,status:item.status,sourceUrl:item.sourceUrl,capturedAt:item.capturedAt,sourceType:"zhenghe_detail_xlsx_official_export",modules:item.moduleStatuses||item.exports||{},missingFields:item.missingFields||[]})),
  shops:(result.shops||[]).map(item=>({shopId:item.shopId,status:item.status,sourceUrl:item.sourceUrl,capturedAt:item.capturedAt,sourceType:"zhenghe_shop_xlsx_official_export",modules:item.moduleStatuses||item.exports||{},missingFields:item.missingFields||[]})),
};
result.missingFields=[
  ...(result.details||[]).flatMap(item=>(item.missingFields||[]).map(field=>`product:${item.productId}:${field}`)),
  ...(result.shops||[]).flatMap(item=>(item.missingFields||[]).map(field=>`shop:${item.shopId}:${field}`)),
];
await mkdir(path.dirname(outputFile), { recursive: true });
await writeFile(outputFile, JSON.stringify(result, null, 2));
const safeBatchId=batchId.replace(/[^\w.-]+/g,"_")||`batch_${Date.now()}`;
const batchDirectory=path.join(path.dirname(outputFile),"batches",safeBatchId);
await mkdir(batchDirectory,{recursive:true});
let reportPackage=null;
if(officialExportOnly){
  reportPackage=await buildProductMonitorReportPackage(result,outputFile);
  await Promise.all([
    copyFile(outputFile,path.join(batchDirectory,"source.json")),
    copyFile(reportPackage.workbookFile,path.join(batchDirectory,"AI分析数据包.xlsx")),
    copyFile(reportPackage.summaryFile,path.join(batchDirectory,"今日变化摘要.md")),
    copyFile(reportPackage.analysisWorkbookFile,path.join(batchDirectory,"analysis_detail.xlsx")),
    copyFile(reportPackage.monitoringWorkbookFile,path.join(batchDirectory,"monitoring_list.xlsx")),
    copyFile(reportPackage.analysisReportFile,path.join(batchDirectory,"analysis_report.md")),
    copyFile(reportPackage.analysisSummaryFile,path.join(batchDirectory,"analysis_summary.json")),
  ]);
  reportPackage.batchDirectory=batchDirectory;
}
if (searchPage) await searchPage.bringToFront();
await writeCheckpoint("completed");
// connectOverCDP 连接的是共享郑和专用浏览器；任务结束只让 Node 进程断开，不能关闭持久化登录浏览器。
if (process.env.PRODUCT_CLOSE_SHARED_BROWSER === "1") await browser.close();
console.log(JSON.stringify({ outputFile, reportPackage, market: result.market, periods: Object.fromEntries(Object.entries(periods).map(([key, rows]) => [key, rows.length])), selected: selected.length, detailsCompleted: details.filter(item => item.status === "completed").length, shopsCompleted:shops.filter(item => item.status === "completed").length, creators: details.flatMap(item => item.creators).length, videos: details.flatMap(item => item.videos).length }, null, 2));
// Playwright 的共享 CDP 连接会保持事件循环；短延迟退出只断开当前脚本，不向浏览器发送关闭命令。
if (process.env.PRODUCT_KEEP_PROCESS_ALIVE !== "1") setTimeout(() => process.exit(0), 50);
