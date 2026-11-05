import { spawn } from "node:child_process";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";
import { dataDir } from "./config.mjs";
import { taskPath } from "./store.mjs";

const productSearchUrl = "https://tk.zhenghedata.com/product/search";
const targetUrl = productSearchUrl;
const profileDir = path.join(dataDir, "script-browser-profiles", "zhenghe");
const port = Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413);
const endpoint = `http://127.0.0.1:${port}`;
const browserExecutables = [
  process.env.COMPETITOR_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const marketLabels = { GLOBAL: "全球", US: "美国", ID: "印尼", UK: "英国", PH: "菲律宾", TH: "泰国", MY: "马来西亚", VN: "越南", SG: "新加坡", MX: "墨西哥", ES: "西班牙", DE: "德国", IT: "意大利", FR: "法国", BR: "巴西", JP: "日本", PL: "波兰", NL: "荷兰", BE: "比利时", CZ: "捷克", AT: "奥地利", GR: "希腊", PT: "葡萄牙", HU: "匈牙利" };
const productSearchSortLabels = {
  orders: "销量",
  gmv: "销售额",
  price: "售价",
  commission: "佣金",
  totalOrders: "总销量",
  exposure: "曝光量",
  conversion: "转化率",
  relatedCreators: "关联达人",
  relatedVideos: "关联视频",
  relatedLives: "关联直播",
  listedAt: "预估上架时间",
};
const searchPeriodLabels = { recent7: "近7天", recent30: "近30天", recent90: "近90天", recent180: "近180天", week: "周", month: "月" };

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const exact = value => new RegExp(`^${String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
const imageMimeExtensions = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp" };

export function parseZhengheMetric(value) {
  const text = String(value ?? "").replace(/,/g, "").trim();
  const match = text.match(/-?\d+(?:\.\d+)?/);
  // “未采集/空白”不是 0。只有数据源文本中真实出现数字 0 时才返回 0。
  if (!match) return null;
  // 只解析紧跟数值后的量级单位。币种前缀 MX$、RM、Rp 等不能被
  // 误判为 M（百万），否则 MX$278 会被放大成 278,000,000。
  const suffix = text.slice(Number(match.index || 0) + match[0].length).trimStart();
  const multiplier = suffix.startsWith("亿") ? 100_000_000 : suffix.startsWith("万") ? 10_000 : /^(?:k|千)(?:\b|$)/i.test(suffix) ? 1_000 : /^m(?:\b|$)/i.test(suffix) ? 1_000_000 : 1;
  return Number(match[0]) * multiplier;
}
const metric = parseZhengheMetric;

export function parseZhengheProductSearchRow(texts = []) {
  const salesRaw = String(texts[2] || "").trim();
  const shopRaw = String(texts[1] || "").trim();
  const percentage = value => {
    const match = String(value || "").match(/(-?\d+(?:\.\d+)?)\s*%/);
    return match ? Number(match[1]) : null;
  };
  const shopTypeMatch = shopRaw.match(/(本土店|跨境店|品牌店|旗舰店)/);
  const shopTotalSalesMatch = shopRaw.match(/总销量\s*[:：]\s*([^\n]+)/);
  return {
    sales: metric(salesRaw),
    salesRaw,
    growthRate: percentage(salesRaw),
    gmv: metric(texts[3]),
    gmvRaw: String(texts[3] || "").trim(),
    price: metric(texts[4]),
    priceRaw: String(texts[4] || "").trim(),
    exposure: metric(texts[5]),
    exposureRaw: String(texts[5] || "").trim(),
    conversionRate: percentage(texts[6]),
    relatedCreators: metric(texts[7]),
    relatedVideos: metric(texts[8]),
    relatedLives: metric(texts[9]),
    commissionRate: percentage(texts[10]),
    commissionRaw: String(texts[10] || "").trim(),
    totalSales: metric(texts[11]),
    totalSalesRaw: String(texts[11] || "").trim(),
    listedAt: String(texts[12] || "").trim(),
    shopType: shopTypeMatch?.[1] || "",
    shopTotalSales: shopTotalSalesMatch ? metric(shopTotalSalesMatch[1]) : null,
    shopTotalSalesRaw: shopTotalSalesMatch ? shopTotalSalesMatch[1].trim() : "",
  };
}

const normalizeExportHeader = value => String(value || "").replace(/[\s\n\r　:：()（）/\\_-]+/g, "").toLowerCase();

function exportedValue(row, ...aliases) {
  const entries = Object.entries(row || {}).map(([key, value]) => [normalizeExportHeader(key), value]);
  for (const alias of aliases) {
    const target = normalizeExportHeader(alias);
    const exactEntry = entries.find(([key]) => key === target);
    if (exactEntry && String(exactEntry[1] ?? "").trim()) return String(exactEntry[1]).trim();
  }
  return "";
}

function exportProductId(row) {
  const direct = exportedValue(row, "商品ID", "产品ID", "product id", "product_id").match(/\d{8,}/)?.[0];
  if (direct) return direct;
  const link = exportedValue(row, "商品链接", "产品链接", "详情链接", "product url", "url");
  return link.match(/(?:[?&]id=|\/product\/)(\d{8,})/i)?.[1] || "";
}

/**
 * 按郑和导出文件的表头名称解析，绝不依赖网页表格当前可见列的位置。
 * 该函数保持原始文本口径，数值字段另行标准化，方便工作台同时展示证据与计算值。
 */
export function parseZhengheProductExportRows(rows = []) {
  return rows.map((row, index) => {
    const name = exportedValue(row, "商品名称", "商品标题", "产品名称", "产品标题", "商品信息");
    const shop = exportedValue(row, "店铺名称", "店铺", "商家名称", "店铺信息");
    const shopId = exportedValue(row, "店铺ID", "店铺 ID", "商家ID", "shop id", "shop_id");
    const salesRaw = exportedValue(row, "销量", "近7日销量", "周期销量");
    const gmvRaw = exportedValue(row, "销售额", "GMV", "近7日GMV", "周期GMV");
    const priceRaw = exportedValue(row, "售价", "价格", "商品售价");
    const exposureRaw = exportedValue(row, "曝光量", "商品曝光量");
    const commissionRaw = exportedValue(row, "佣金", "佣金比例", "佣金率");
    const totalSalesRaw = exportedValue(row, "总销量", "累计销量");
    const marketRaw = exportedValue(row, "国家/地区", "国家地区", "地区", "市场", "国家");
    const marketCode = Object.entries(marketLabels).find(([, label]) => label === marketRaw)?.[0] || marketRaw.toUpperCase();
    const percentage = value => {
      const match = String(value || "").match(/(-?\d+(?:\.\d+)?)\s*%/);
      return match ? Number(match[1]) : null;
    };
    const exportedRate = value => {
      const percentValue = percentage(value);
      if (percentValue !== null) return percentValue;
      const numeric = Number(String(value || "").trim());
      return Number.isFinite(numeric) ? (Math.abs(numeric) <= 1 ? numeric * 100 : numeric) : null;
    };
    return {
      id: exportProductId(row),
      exportRank: Number(exportedValue(row, "排名", "榜单排名", "序号")) || index + 1,
      name,
      category: exportedValue(row, "商品类目", "产品类目", "类目"),
      imageUrl: exportedValue(row, "商品图片", "商品主图", "图片链接", "图片", "主图"),
      marketCode,
      shop,
      shopId,
      shopType: exportedValue(row, "店铺类型", "商家类型"),
      operationMode: exportedValue(row, "运营模式", "经营模式"),
      sales: metric(salesRaw), salesRaw,
      growthRate: percentage(exportedValue(row, "销量增长", "增长率", "销量环比", "环比")),
      gmv: metric(gmvRaw), gmvRaw,
      price: metric(priceRaw), priceRaw,
      exposure: metric(exposureRaw), exposureRaw,
      conversionRate: percentage(exportedValue(row, "转化率", "商品转化率")),
      relatedCreators: metric(exportedValue(row, "关联达人", "达人数", "关联达人数")),
      relatedVideos: metric(exportedValue(row, "关联视频", "视频数", "关联视频数")),
      relatedLives: metric(exportedValue(row, "关联直播", "直播数", "关联直播数")),
      commissionRate: exportedRate(commissionRaw), commissionRaw,
      totalSales: metric(totalSalesRaw), totalSalesRaw,
      listedAt: exportedValue(row, "预估上架时间", "上架时间", "预计上架时间"),
      shopTotalSales: metric(exportedValue(row, "店铺总销量", "店铺累计销量")),
      shopTotalSalesRaw: exportedValue(row, "店铺总销量", "店铺累计销量"),
      sourceRaw: { exportRow: row, exportHeaders: Object.keys(row || {}) },
    };
  }).filter(item => item.id || item.name);
}

export function parseZhengheVideoExportRows(rows = [], product = {}, task = {}) {
  return rows.map((row, index) => {
    const videoUrl=exportedValue(row,"视频链接","视频地址","TikTok链接","video url","url");
    const directId=exportedValue(row,"视频ID","视频 id","video id","video_id").match(/\d{8,}/)?.[0];
    const videoId=directId||videoUrl.match(/(?:\/video\/|[?&](?:item_id|video_id)=)(\d{8,})/i)?.[1]||"";
    const ordersRaw=exportedValue(row,"销量","带货销量","订单量","预估销量");
    const gmvRaw=exportedValue(row,"GMV","销售额","成交额","预估GMV");
    const viewsRaw=exportedValue(row,"播放量","浏览量","观看量","视频播放量");
    const likesRaw=exportedValue(row,"点赞量","点赞");
    const commentsRaw=exportedValue(row,"评论量","评论");
    const sharesRaw=exportedValue(row,"分享量","分享");
    return {
      video_id:videoId,
      title:exportedValue(row,"视频标题","标题","视频内容","描述"),
      video_url:videoUrl,
      cover_url:exportedValue(row,"视频封面","封面","封面链接","图片"),
      product_name:exportedValue(row,"商品名称","产品名称","带货商品标题")||product.name||task.product?.name||"",
      product_url:exportedValue(row,"商品链接","产品链接","带货商品链接"),
      creator:exportedValue(row,"达人昵称","达人名称","达人","作者","账号"),
      creator_id:exportedValue(row,"达人ID","账号ID","creator id","creator_id"),
      market:exportedValue(row,"国家/地区","国家地区","市场","国家")||task.filters?.market||"",
      orders:metric(ordersRaw),gmv:metric(gmvRaw),views:metric(viewsRaw),likes:metric(likesRaw),comments:metric(commentsRaw),shares:metric(sharesRaw),
      published_at:exportedValue(row,"发布时间","视频发布时间","发布日期"),
      source_raw:{rank:index+1,productId:product.id||"",exportRow:row,exportHeaders:Object.keys(row||{}),metricsRaw:{ordersRaw,gmvRaw,viewsRaw,likesRaw,commentsRaw,sharesRaw}},
    };
  }).filter(item=>item.video_id||item.video_url||item.title);
}

async function downloadAssociatedVideoExport(page, component, product, task) {
  const buttons=component.locator('button, a, [role="button"], .ant-dropdown-trigger').filter({hasText:/^\s*导\s*出\s*$/});
  let exportButton=null;
  for(let index=0;index<await buttons.count();index+=1){
    const candidate=buttons.nth(index);
    if(await candidate.isVisible().catch(()=>false))exportButton=candidate;
  }
  if(!exportButton)throw new Error("关联视频模块没有可用的导出按钮");
  const downloadPromise=page.waitForEvent("download",{timeout:45_000}).catch(()=>null);
  await exportButton.click({force:true});
  let download=await Promise.race([downloadPromise,sleep(3_000).then(()=>null)]);
  if(!download){
    const confirmation=page.locator('button:visible, [role="menuitem"]:visible, .ant-dropdown-menu-item:visible').filter({hasText:/导出当前|导出全部|确认导出|立即导出|生成报表/}).last();
    if(await confirmation.isVisible().catch(()=>false))await confirmation.click({force:true});
    download=await downloadPromise;
  }
  if(!download)throw new Error("点击关联视频导出后 45 秒内没有收到 XLSX 文件");
  const day=new Date().toISOString().slice(0,10);
  const directory=path.join(dataDir,"video-ranking-exports",day,task.id,String(product.id||"unknown"));
  await mkdir(directory,{recursive:true});
  const suggested=path.basename(download.suggestedFilename()||"zhenghe-associated-videos.xlsx").replace(/[^\p{L}\p{N}._-]+/gu,"_");
  const file=path.join(directory,`${Date.now()}_${suggested}`);
  await download.saveAs(file);
  const workbook=XLSX.read(await readFile(file),{type:"buffer",cellDates:false});
  const rowObjects=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{defval:"",raw:false}));
  const exportCells=workbook.SheetNames.flatMap(sheetName=>XLSX.utils.sheet_to_json(workbook.Sheets[sheetName],{header:1,defval:"",raw:false}).flat());
  const hasVideoSchema=exportCells.some(value=>/^(视频信息|视频标题|视频ID|视频链接|达人昵称|发布时间)$/.test(String(value||"").replace(/\s+/g,"")));
  const rows=parseZhengheVideoExportRows(rowObjects,product,task);
  if(!rows.length&&!hasVideoSchema)throw new Error("关联视频导出文件为空且没有识别到视频表头");
  return {file,fileName:suggested,headers:Object.keys(rowObjects[0]||{}),rowCount:rowObjects.length,rows,verifiedEmpty:rows.length===0&&hasVideoSchema};
}

async function downloadCurrentProductSearchExport(page, task) {
  const day = new Date().toISOString().slice(0, 10);
  const directory = path.join(dataDir, "product-search-exports", day, task.id);
  await mkdir(directory, { recursive: true });
  const buttons = page.locator('button, a, [role="button"], .ant-dropdown-trigger').filter({ hasText: /导\s*出/ });
  let exportButton = null;
  for (let index = 0; index < await buttons.count(); index += 1) {
    const candidate = buttons.nth(index);
    if (await candidate.isVisible().catch(() => false)) exportButton = candidate;
  }
  if (!exportButton) {
    const buttonTexts = (await page.locator("button:visible").allTextContents().catch(() => [])).map(value => value.replace(/\s+/g, " ").trim()).filter(Boolean);
    throw new Error(`当前商品搜索结果没有找到导出按钮（可见按钮：${buttonTexts.slice(-12).join("、") || "无"}）`);
  }
  const downloadPromise = page.waitForEvent("download", { timeout: 45_000 }).catch(() => null);
  await exportButton.click();
  let download = await Promise.race([downloadPromise, sleep(3_000).then(() => null)]);
  if (!download) {
    // “导出数据”是首次点击的主按钮，不能再作为确认按钮匹配，否则等待下载时可能重复消耗导出次数。
    const confirmations = page.locator('button, a, [role="menuitem"], .ant-dropdown-menu-item').filter({ hasText: /导出当前|导出全部|确认导出|立即导出|生成报表/ });
    let confirm = null;
    for (let index = 0; index < await confirmations.count(); index += 1) {
      const candidate = confirmations.nth(index);
      if (await candidate.isVisible().catch(() => false)) confirm = candidate;
    }
    if (confirm) {
      await confirm.click();
      download = await downloadPromise;
    }
  }
  if (!download) download = await downloadPromise;
  if (!download) throw new Error("点击导出后 45 秒内没有收到郑和文件");
  const fileName = path.basename(download.suggestedFilename() || "zhenghe-product-search.xlsx").replace(/[^\p{L}\p{N}._-]+/gu, "_");
  const file = path.join(directory, `${Date.now()}_${fileName}`);
  await download.saveAs(file);
  const workbook = XLSX.read(await readFile(file), { type: "buffer", cellDates: false });
  const rowObjects = workbook.SheetNames.flatMap(sheetName => XLSX.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: "", raw: false }));
  const products = parseZhengheProductExportRows(rowObjects);
  if (!products.length) throw new Error("郑和导出文件为空或未识别到商品表头");
  return { file, fileName, headers: Object.keys(rowObjects[0] || {}), products, rowCount: rowObjects.length };
}

async function probe() {
  try {
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1_500) });
    return response.ok ? response.json() : null;
  } catch { return null; }
}

async function executable() {
  for (const file of browserExecutables) {
    try { if ((await stat(file)).isFile()) return file; } catch { /* inspect the next candidate */ }
  }
  throw new Error("找不到 Google Chrome 或 Chromium，无法启动郑和采集脚本浏览器");
}

export async function ensureZhengheIdentityBrowser() {
  await ensureBrowser();
  return endpoint;
}

async function ensureBrowser() {
  await mkdir(profileDir, { recursive: true });
  let status = await probe();
  if (!status) {
    const chrome = await executable();
    const child = spawn(chrome, [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--new-window",
      targetUrl,
    ], { detached: true, stdio: "ignore" });
    child.unref();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && !status) { await sleep(350); status = await probe(); }
  }
  if (!status) throw new Error("郑和脚本浏览器启动失败");
}

async function connect() {
  await ensureBrowser();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error("郑和脚本浏览器没有可用上下文");
  let page = context.pages().find(candidate => candidate.url().includes("zhenghedata.com"));
  if (!page) page = await context.newPage();
  page.setDefaultTimeout(12_000);
  return { browser, page };
}

async function waitForLogin(page, progress, timeoutMs = Math.max(60_000, Number(process.env.COMPETITOR_ZHENGHE_LOGIN_TIMEOUT_MS) || 10 * 60_000)) {
  await page.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  await page.bringToFront();
  const deadline = Date.now() + Math.max(15_000, Number(timeoutMs) || 0);
  let announced = false;
  while (Date.now() < deadline) {
    if (await page.locator("table.custom-table").isVisible().catch(() => false)) return;
    if (!announced) {
      announced = true;
      await progress("waiting_login", "请在已打开的郑和专用采集窗口完成登录；登录成功后脚本会自动继续，不需要输入账号密码到工作台。", { percent: 12 });
    }
    const text = await page.locator("body").innerText().catch(() => "");
    if (/企业版|企业版pro/.test(text) && !page.url().includes("/product/video")) await page.goto(targetUrl, { waitUntil: "domcontentloaded" }).catch(() => {});
    await sleep(2_000);
  }
  throw new Error("等待郑和登录超时，请登录后重新点击启动采集");
}

async function waitLoading(page) {
  await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {});
  await sleep(450);
}

// 识图服务会在弹窗关闭后继续计算，空表并不代表搜索完成。
// 等待可见结果，不刷新页面或重复提交识图，以免丢失本次搜索条件。
export async function waitForProductSearchResults(page, timeoutMs = 120_000) {
  try {
    await page.locator('tbody.ant-table-tbody tr.ant-table-row[data-row-key]:visible').first()
      .waitFor({ state: "visible", timeout: timeoutMs });
  } catch (error) {
    const empty = await page.locator('.ant-empty:visible').first().isVisible().catch(() => false);
    throw new Error(`郑和商品搜索等待 ${Math.round(timeoutMs / 1000)} 秒仍未出现结果${empty ? "（页面显示空结果）" : "（页面可能仍在加载或登录已失效）"}；未执行导出，请检查识图结果后重试。`, { cause: error });
  }
}

async function dismissBlockingModals(page, warnings = []) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const modal = page.locator(".ant-modal-wrap:visible").first();
    if (!await modal.isVisible().catch(() => false)) break;
    const modalText = String(await modal.innerText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 160);
    const closeButton = modal.locator("button.ant-modal-close, .ant-modal-close, [aria-label='Close'], [aria-label='关闭']").first();
    const neutralButton = modal.getByRole("button", { name: /暂不|稍后|取消|关闭|知道了|我知道了|下次再说/ }).first();
    if (await closeButton.isVisible().catch(() => false)) await closeButton.click({ force: true });
    else if (await neutralButton.isVisible().catch(() => false)) await neutralButton.click();
    else {
      await page.keyboard.press("Escape").catch(() => {});
      await sleep(250);
      if (await modal.isVisible().catch(() => false)) throw new Error(`郑和页面弹窗遮挡筛选控件，且没有安全关闭入口${modalText ? `：${modalText}` : ""}`);
    }
    warnings.push(`已关闭郑和页面提示弹窗${modalText ? `：${modalText}` : ""}`);
    await modal.waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
    await sleep(200);
  }
  await page.locator(".ant-modal-mask:visible").waitFor({ state: "hidden", timeout: 5_000 }).catch(() => {});
}

async function safeClick(page, locator, warnings, label) {
  await dismissBlockingModals(page, warnings);
  try {
    await locator.click({ timeout: 6_000 });
  } catch (error) {
    const message = String(error?.message || error);
    if (!/intercepts pointer events|modal-wrap|not attached|detached|not stable/i.test(message)) throw error;
    await dismissBlockingModals(page, warnings);
    await waitLoading(page);
    await locator.click({ timeout: 12_000 });
  }
  await waitLoading(page);
  return label;
}

async function clickFilterItem(page, rowIndex, label, warnings) {
  const row = page.locator("table.custom-table:visible").first().locator("tr").nth(rowIndex);
  const target = row.locator(".item").filter({ hasText: exact(label) }).first();
  if (!await target.isVisible().catch(() => false)) return false;
  if (!String(await target.getAttribute("class") || "").includes("activte")) {
    await safeClick(page, target, warnings, label);
  }
  const deadline = Date.now() + 6_000;
  while (Date.now() < deadline) {
    if (String(await target.getAttribute("class") || "").includes("activte")) return true;
    await sleep(200);
  }
  return false;
}

export function selectProductMatch(matches = [], { preciseThreshold = 0.6, fuzzyThreshold = 0.25 } = {}) {
  const ranked = [...matches].sort((left, right) => Number(right.relevance || 0) - Number(left.relevance || 0) || Number(left.rank || 0) - Number(right.rank || 0));
  const selected = ranked[0];
  if (!selected || Number(selected.relevance || 0) < fuzzyThreshold) return null;
  return { ...selected, matchMode: Number(selected.relevance || 0) >= preciseThreshold ? "precise_product" : "fuzzy_product" };
}

export function normalizeSearchPeriod(value) {
  const period = String(value || "");
  if (searchPeriodLabels[period]) return period;
  if (period === "weekly") return "week";
  if (period === "monthly") return "month";
  // 旧增长工作台把该字段叫“日榜”；迁移到商品搜索后按截图默认使用近30天。
  return "recent30";
}

export function selectFirstSearchProduct(products = [], { market = "GLOBAL" } = {}) {
  const marketCode = String(market || "GLOBAL").toUpperCase();
  return [...products]
    .filter(product => marketCode === "GLOBAL" || String(product.marketCode || "").toUpperCase() === marketCode)
    .sort((left, right) => Number(left.domRank || left.rank || 0) - Number(right.domRank || right.rank || 0))[0] || null;
}

export function preferredProductSearchMode(product = {}) {
  return /^data:image\/(?:png|jpe?g|webp);base64,/i.test(String(product.imageUrl || "")) || /^https?:\/\//i.test(String(product.imageUrl || ""))
    ? "image_search"
    : "text_search_fallback";
}

function imageExtension(mime, source) {
  if (imageMimeExtensions[mime]) return imageMimeExtensions[mime];
  const pathname = (() => { try { return new URL(source).pathname; } catch { return ""; } })();
  const extension = path.extname(pathname).toLowerCase().replace(".jpeg", ".jpg").slice(1);
  return ["jpg", "png", "webp"].includes(extension) ? extension : "jpg";
}

async function materializeProductSearchImage(task) {
  const source = String(task.product?.imageUrl || "").trim();
  if (!source) return null;
  let bytes;
  let mime = "";
  if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(source)) {
    const match = source.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
    mime = String(match?.[1] || "").toLowerCase();
    bytes = Buffer.from(match?.[2] || "", "base64");
  } else {
    const url = new URL(source);
    if (!/^https?:$/.test(url.protocol)) throw new Error("商品图片只支持 HTTPS/HTTP 地址或图片 Data URL");
    if (url.username || url.password) throw new Error("商品图片地址不能包含账号信息");
    const response = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(25_000) });
    if (!response.ok) throw new Error(`下载商品图片失败（${response.status}）`);
    mime = String(response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (mime && !imageMimeExtensions[mime]) throw new Error(`郑和识图不支持该图片格式：${mime}`);
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (contentLength > 12 * 1024 * 1024) throw new Error("商品图片超过 12MB，无法提交识图搜索");
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (!bytes?.length) throw new Error("商品图片为空，无法提交识图搜索");
  if (bytes.length > 12 * 1024 * 1024) throw new Error("商品图片超过 12MB，无法提交识图搜索");
  const assetDir = path.join(taskPath(task.id), "assets");
  await mkdir(assetDir, { recursive: true });
  const filePath = path.join(assetDir, `zhenghe-image-search-input.${imageExtension(mime, source)}`);
  await writeFile(filePath, bytes);
  return { filePath, source, mime: mime || "image/jpeg", bytes: bytes.length };
}

async function applyMarketFilter(page, task, warnings, applied) {
  const marketLabel = marketLabels[String(task.filters.market || "US").toUpperCase()] || String(task.filters.market || "US");
  if (await clickFilterItem(page, 0, marketLabel, warnings)) applied.push(`国家/地区=${marketLabel}`);
  else throw new Error(`郑和商品搜索没有成功应用国家/地区“${marketLabel}”`);
  return marketLabel;
}

async function applyPeriodAndSort(page, task, warnings, applied) {
  const searchPeriod = normalizeSearchPeriod(task.filters.searchPeriod || task.filters.rankingPeriod);
  const periodLabel = searchPeriodLabels[searchPeriod];
  const periodInput = page.locator(`input.ant-radio-button-input[value="${searchPeriod}"]`).first();
  const periodControl = periodInput.locator("xpath=ancestor::label[1]");
  if (!await periodControl.isVisible().catch(() => false)) throw new Error(`郑和商品搜索没有找到周期“${periodLabel}”`);
  if (!String(await periodControl.getAttribute("class") || "").includes("checked")) await safeClick(page, periodControl, warnings, periodLabel);
  applied.push(`商品周期=${periodLabel}`);

  const sortLabel = productSearchSortLabels[task.filters.sortBy] || "销量";
  const header = page.locator("thead.ant-table-thead").first().locator("th").filter({ hasText: exact(sortLabel) }).first();
  if (!await header.isVisible().catch(() => false)) throw new Error(`郑和商品搜索没有找到排序指标“${sortLabel}”`);
  for (let attempt = 0; attempt < 2 && !await header.locator(".ant-table-column-sorter-down.active").count(); attempt += 1) {
    await safeClick(page, header, warnings, sortLabel);
  }
  if (!await header.locator(".ant-table-column-sorter-down.active").count()) warnings.push(`未能确认“${sortLabel}”降序状态，按页面当前第一名继续`);
  applied.push(`排序指标=${sortLabel}（降序）`);
  return { searchPeriod, periodLabel, sortLabel };
}

async function applyProductCategoryFilter(page, task, warnings, applied) {
  const category = String(task.product?.searchCategory || task.product?.category || "").trim();
  // “全部类目”必须在郑和识图结果页真实点击，不能仅靠“不应用筛选”。
  // 浏览器会复用登录会话，页面可能残留上一次具体类目；若直接跳过，导出的
  // Excel 实际仍是旧类目口径。
  if (!category || category === "ALL" || category === "全部" || category === "全部类目") {
    const categoryLabel = page.getByText(/^\s*商品类目\s*[：:]?\s*$/).first();
    await categoryLabel.waitFor({ state: "visible", timeout: 15_000 });

    let allControl = null;
    let scope = categoryLabel;
    // 郑和不同版本的“商品类目”标签与选项可能相隔 1～4 层，优先取
    // 同一行内最小作用域的“全部”，避免误点店铺类型等其他“全部”。
    for (let depth = 1; depth <= 4 && !allControl; depth += 1) {
      scope = scope.locator("xpath=..");
      const candidates = scope.getByText("全部", { exact: true });
      for (let index = 0; index < await candidates.count(); index += 1) {
        const candidate = candidates.nth(index);
        if (await candidate.isVisible().catch(() => false)) {
          allControl = candidate;
          break;
        }
      }
    }
    if (!allControl) throw new Error("郑和识图结果页没有找到“商品类目 → 全部”控件");

    await safeClick(page, allControl, warnings, "商品类目“全部”");

    // 部分页面版本点击类目会打开二/三级类目面板；若出现面板，则在面板内
    // 再选择“全部”并点击“确定”，确保筛选真正提交。
    const categoryPanel = page.locator('.ant-dropdown-menu:visible').filter({ hasText: /确\s*定/ }).last();
    if (await categoryPanel.isVisible().catch(() => false)) {
      const panelAll = categoryPanel.getByText("全部", { exact: true }).first();
      if (await panelAll.isVisible().catch(() => false)) await safeClick(page, panelAll, warnings, "类目面板“全部”");
      const confirm = categoryPanel.locator("button").filter({ hasText: /^\s*确\s*定\s*$/ }).last();
      if (!await confirm.isVisible().catch(() => false)) throw new Error("郑和类目面板缺少“确定”按钮");
      await confirm.click({ timeout: 8_000 }).catch(() => confirm.click({ force: true, timeout: 4_000 }));
      await categoryPanel.waitFor({ state: "hidden", timeout: 10_000 });
    }

    await waitLoading(page);

    // “已选条件”中不应再保留具体商品类目；保留时中止任务，避免把错误
    // 类目的导出结果写进监控档案。
    const selectedCategoryTags = page.locator(".ant-tag").filter({ hasText: /商品类目\s*[：:]/ });
    for (let index = 0; index < await selectedCategoryTags.count(); index += 1) {
      const selectedCategory = selectedCategoryTags.nth(index);
      if (!await selectedCategory.isVisible().catch(() => false)) continue;
      const text = String(await selectedCategory.textContent() || "").replace(/\s+/g, "").trim();
      if (text && !/^商品类目[：:]全部(?:类目)?$/.test(text)) {
        throw new Error(`郑和商品类目未重置为全部：${text}`);
      }
    }
    applied.push("商品类目=全部类目");
    return "全部类目";
  }
  const matches = page.getByText(category, { exact:true });
  let target = null;
  for (let index = 0; index < await matches.count(); index += 1) {
    const candidate = matches.nth(index);
    if (await candidate.isVisible().catch(() => false)) { target = candidate; break; }
  }
  if (!target) throw new Error(`郑和商品搜索没有找到商品类目“${category}”`);
  await safeClick(page, target, warnings, `商品类目“${category}”`);

  // 郑和的商品类目不是点击即生效：点击一级类目后会展开类目选择面板，
  // 必须点击面板底部的“确定”才会真正提交筛选。旧流程在这里直接等待
  // 表格刷新，因此面板一直打开、任务最终超时。只在可见面板中找确认按钮，
  // 避免误点页面上其他同名控件，并在确认未生效时进行一次重试。
  // 控件 DOM 文本实际为“确 定”（中间含空格），页面视觉上显示为“确定”。
  const categoryPanel = page.locator('.ant-dropdown-menu:visible').filter({ hasText: /确\s*定/ }).last();
  const visibleConfirm = categoryPanel.locator('button').filter({ hasText: /^\s*确\s*定\s*$/ }).last();
  if (await visibleConfirm.isVisible().catch(() => false)) {
    let confirmed = false;
    for (let attempt = 0; attempt < 2 && !confirmed; attempt += 1) {
      await visibleConfirm.scrollIntoViewIfNeeded().catch(() => {});
      await visibleConfirm.click({ timeout: 8_000 }).catch(async () => {
        await visibleConfirm.click({ force: true, timeout: 4_000 });
      });
      await page.waitForTimeout(350);
      confirmed = !await visibleConfirm.isVisible().catch(() => false);
    }
    if (!confirmed) throw new Error(`已选择商品类目“${category}”，但郑和类目面板的“确定”未生效`);
  }

  await waitLoading(page);
  applied.push(`商品类目=${category}`);
  return category;
}

async function applyProductImageSearchFilters(page, task, warnings, image) {
  const applied = [];
  const imageSearchButton = page.getByText("识图搜索", { exact: true }).first();
  if (!await imageSearchButton.isVisible().catch(() => false)) throw new Error("郑和商品搜索没有找到“识图搜索”入口");
  await imageSearchButton.click();
  // 新版弹窗标题由 Portal 单独渲染，按标题过滤 ant-modal-wrap 会偶发得不到弹窗；
  // 图片上传 input 才是识图弹窗稳定且唯一的业务锚点。
  const fileInput = page.locator('.ant-modal-wrap:visible input[type="file"]').first();
  await fileInput.waitFor({ state: "attached", timeout: 15_000 });
  const modal = fileInput.locator('xpath=ancestor::div[contains(@class,"ant-modal-wrap")][1]');
  await modal.waitFor({ state: "visible", timeout: 10_000 });
  // 专用 Node 脚本直接为隐藏的 Ant Upload file input 设置文件，避免原生文件选择器阻塞后台进程。
  await fileInput.setInputFiles(image.filePath);
  await modal.locator(".ant-upload-list-item-done").first().waitFor({ state: "visible", timeout: 30_000 });
  const startButton = modal.getByRole("button", { name: "开始识图", exact: true });
  await startButton.waitFor({ state: "visible", timeout: 10_000 });
  await startButton.click();
  await modal.waitFor({ state: "hidden", timeout: 30_000 });
  await waitLoading(page);
  applied.push(`识图搜索=${path.basename(image.filePath)}`);
  applied.push(/^data:image\//i.test(String(task.product.imageUrl || "")) ? "识图图片=工作台上传图片" : `识图图片=${task.product.imageUrl}`);
  // 先清除上次遗留类目；旧类目可能让本次识图为空，不能先等商品行。
  // 设置采集类目，再设置市场、周期和排序。商品监控传入
  // searchCategory=ALL 时保留郑和识图返回的全部类目，不使用档案类目过滤。
  const categoryLabel = await applyProductCategoryFilter(page, task, warnings, applied);
  const marketLabel = await applyMarketFilter(page, task, warnings, applied);
  const common = await applyPeriodAndSort(page, task, warnings, applied);
  return { applied, marketLabel, categoryLabel, searchQuery: "", translatedQuery: "", searchMode: "image_search", imageSearch: { ...image, source: task.product.imageUrl }, ...common };
}

async function applyProductSearchFilters(page, task, warnings) {
  const applied = [];
  const searchQuery = String(task.product.name || "").replaceAll("[", " ").replaceAll("]", " ").replace(/\s+/g, " ").trim();
  if (!searchQuery) throw new Error("郑和商品搜索缺少商品名称，无法执行总搜索栏查询");
  const searchInput = page.locator('input[placeholder*="建议输入当地语言"]').first();
  await searchInput.waitFor({ state: "visible", timeout: 20_000 });
  await searchInput.fill(searchQuery);

  const marketLabel = await applyMarketFilter(page, task, warnings, applied);

  // 切换国家会刷新商品表格，刷新后重新填写一次，确保总搜索栏保留任务商品名。
  await searchInput.fill(searchQuery);
  const searchWrapper = searchInput.locator("xpath=..");
  const translateAndSearch = searchWrapper.locator("div.pointer").filter({ hasText: exact("翻译并搜索") }).first();
  if (await translateAndSearch.isVisible().catch(() => false)) {
    await safeClick(page, translateAndSearch, warnings, "翻译并搜索");
  } else {
    const searchIcon = searchWrapper.locator("span.anticon.primary-text.pointer").last();
    if (await searchIcon.isVisible().catch(() => false)) await safeClick(page, searchIcon, warnings, "商品搜索");
    else {
      await searchInput.press("Enter");
      await waitLoading(page);
    }
  }
  const translatedQuery = String(await searchInput.inputValue().catch(() => searchQuery) || searchQuery).trim();
  applied.push(`商品搜索=${searchQuery}`);
  if (translatedQuery && translatedQuery !== searchQuery) applied.push(`平台翻译=${translatedQuery}`);

  const common = await applyPeriodAndSort(page, task, warnings, applied);
  return { applied, marketLabel, searchQuery, translatedQuery, searchMode: "text_search_fallback", ...common };
}

async function resolveProductBySearch(page, task, warnings) {
  await page.goto(productSearchUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.locator("table.custom-table").waitFor({ state: "visible", timeout: 30_000 });
  await dismissBlockingModals(page, warnings);
  const image = await materializeProductSearchImage(task);
  const filters = image
    ? await applyProductImageSearchFilters(page, task, warnings, image)
    : await applyProductSearchFilters(page, task, warnings);
  // 只用页面行是否出现判断筛选结果已加载；业务字段只读取随后下载的官网导出文件。
  await waitForProductSearchResults(page);
  // 最终筛选结果一旦出现就立即触发“导出全部”。
  let earlyProductExport = null;
  let earlyExportError = null;
  try { earlyProductExport = await downloadCurrentProductSearchExport(page, task); }
  catch (error) { earlyExportError = error; }
  if (!earlyProductExport) throw earlyExportError || new Error("郑和商品榜单官方导出失败；已停止本批次，不读取网页表格补位");
  const productExport = earlyProductExport;
  const products = productExport.products.map((exported, index) => ({
    ...exported,
    id: exported.id || "",
    rank: exported.exportRank || index + 1,
    imageUrl: exported.imageUrl || "",
    category: exported.category || "",
    marketCode: exported.marketCode || "",
    shop: exported.shop || "",
    sourceRaw: { export: exported.sourceRaw, mapping: "official_export_only" },
  })).filter(item => item.id);
  if (!products.length) throw new Error("郑和商品榜单官方导出文件没有可用商品 ID；已停止本批次");
  const selected = selectFirstSearchProduct(products, { market: task.filters.market });
  const searchLabel = filters.searchMode === "image_search" ? "识图结果" : filters.searchQuery;
  if (!selected) throw new Error(`郑和商品搜索没有找到“${searchLabel} / ${filters.marketLabel}”的当前结果行，已停止以避免读取搜索前缓存数据`);
  return {
    ...selected,
    rank: selected.rank || 1,
    ...filters,
    products,
    matchMode: filters.searchMode === "image_search" ? "product_image_search_first" : "product_search_first",
    collectionMode: "zhenghe_workbook_export",
    exportFile: productExport.file || "",
    exportFileName: productExport.fileName || "",
    exportHeaders: productExport.headers || [],
    exportedCount: productExport.rowCount || 0,
    resultCount: products.length,
  };
}

/**
 * 商品监控和竞品视频工作流共用的郑和真实识图入口。
 * 这里只负责检索并返回郑和页面商品，不调用 Gemini，也不自动补入无关榜单商品。
 */
export async function searchZhengheProductCandidates({ product = {}, market = "GLOBAL", searchPeriod = "recent30", sortBy = "orders", limit = 2000, categoryFilter = "ALL" } = {}) {
  const resultLimit = Math.max(1, Math.min(2000, Number(limit) || 2000));
  const temporaryTaskId = `cvw_pm_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const task = {
    id: temporaryTaskId,
    product: {
      name: String(product.name || "").trim(),
      category: String(product.category || "").trim(),
      searchCategory: String(categoryFilter || "ALL").trim(),
      imageUrl: String(product.imageUrl || "").trim(),
    },
    filters: { market, searchPeriod, sortBy, rankingPeriod: "monthly", targetCount: resultLimit },
  };
  const { browser, page } = await connect();
  const warnings = [];
  try {
    await waitForLogin(page, async () => {}, 45_000);
    const result = await resolveProductBySearch(page, task, warnings);
    return {
      provider: "zhenghe",
      searchMode: result.searchMode,
      selectedProductId: result.id,
      selectedProductName: result.name,
      marketLabel: result.marketLabel,
      applied: result.applied,
      warnings,
      collectionMode: result.collectionMode,
      exportFile: result.exportFile,
      exportFileName: result.exportFileName,
      exportHeaders: result.exportHeaders,
      exportedCount: result.exportedCount,
      products: (result.products || []).slice(0, resultLimit),
      collectedAt: new Date().toISOString(),
    };
  } finally {
    await browser.close().catch(() => {});
    await rm(taskPath(temporaryTaskId), { recursive: true, force: true }).catch(() => {});
  }
}

async function openAssociatedVideos(page, product, task, warnings) {
  await page.goto(`https://tk.zhenghedata.com/product/search/detail?id=${product.id}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForURL(url=>url.hostname==="tk.zhenghedata.com"&&url.searchParams.get("id")===String(product.id),{timeout:30_000});
  await dismissBlockingModals(page, warnings);
  const tab = page.locator('[role="tab"][aria-controls$="panel-video"]').first();
  await tab.waitFor({ state: "visible", timeout: 30_000 });
  // 详情路由会先显示标签骨架；必须等商品概览真正加载后再切换模块，否则
  // Ant Table 会短暂显示“暂无数据”，但接口随后实际返回数百条记录。
  await page.locator('[role="tab"][aria-controls$="panel-overview"]').first().waitFor({state:"visible",timeout:30_000});
  await page.getByText(/更新时间\s*[:：]/).first().waitFor({state:"visible",timeout:30_000}).catch(()=>{});
  if(await tab.getAttribute("aria-selected")==="true"){
    await safeClick(page,page.locator('[role="tab"][aria-controls$="panel-overview"]').first(),warnings,"商品概览");
  }
  await safeClick(page, tab, warnings, "关联视频");
  await page.waitForFunction(element=>element?.getAttribute("aria-selected")==="true",await tab.elementHandle(),{timeout:15_000});
  // 郑和新版商品详情已把标签内容渲染到 tabpanel 外侧，不再包含旧版的
  // “关联视频”h3 标题。用视频表格表头定位真实模块，兼容 detail-old 与新版。
  const videoTable=page.locator("table:visible").filter({has:page.locator("thead th").filter({hasText:exact("视频信息")})}).first();
  await videoTable.waitFor({state:"visible",timeout:30_000});
  await videoTable.scrollIntoViewIfNeeded();
  const tabsBox=videoTable.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " tabs-box ")][1]');
  const component=await tabsBox.count()?tabsBox:videoTable.locator("xpath=ancestor::*[contains(@class,'d-table')][1]");
  const range = searchPeriodLabels[normalizeSearchPeriod(task.filters.searchPeriod || task.filters.rankingPeriod)] || "近30天";
  const rangeLabel = component.locator("label").filter({ hasText: exact(range) }).first();
  if (await rangeLabel.isVisible().catch(() => false) && !String(await rangeLabel.getAttribute("class") || "").includes("checked")) {
    await safeClick(page, rangeLabel, warnings, range);
    await waitLoading(page);
    await videoTable.waitFor({state:"visible",timeout:30_000});
  }
  const videoSort = ["views", "exposure"].includes(task.filters.sortBy) ? "播放量" : "销量";
  const header = component.locator("thead.ant-table-thead th").filter({ hasText: exact(videoSort) }).first();
  if (await header.isVisible().catch(() => false) && !await header.locator(".ant-table-column-sorter-down.active").count()) {
    await safeClick(page, header, warnings, videoSort);
    await waitLoading(page);
  }
  return { component, range, videoSort };
}

export async function collectZhengheVideos(task, progress) {
  const session = await connect();
  const { browser, page } = session;
  const warnings = [];
  try {
    await waitForLogin(page, progress);
    const knownProductId = task.filters.sourceModule === "verified_detail"
      ? String(task.product?.productUrl || "").match(/product\/search\/detail\?id=(\d+)/i)?.[1] || ""
      : "";
    let resolvedProductId = knownProductId;
    let filters;
    let products;
    let matchMode = knownProductId ? "verified_detail" : "";
    let productSearch = null;
    if (knownProductId) {
      filters = {
        applied: [`商品详情ID=${knownProductId}`, `商品项目=${task.product.name}`, `国家/地区=${marketLabels[String(task.filters.market || "US").toUpperCase()] || task.filters.market}`],
        warnings: ["本次复用同商品已核验的郑和商品详情，不从全站榜单猜测商品。"],
      };
      products = [{ id: knownProductId, rank: 1, name: task.product.name, category: task.product.category }];
      await progress("script_collecting", "已锁定同商品的郑和详情，开始采集该商品关联视频。", { percent: 25 });
    } else {
      const searchMode = preferredProductSearchMode(task.product);
      await progress("script_filtering", searchMode === "image_search"
        ? "已登录郑和数据，正在上传商品图执行识图搜索，并应用国家、周期和排序条件。"
        : "商品没有可用图片，已回退为商品名搜索，并应用国家、周期和排序条件。", { percent: 18 });
      productSearch = await resolveProductBySearch(page, task, warnings);
      resolvedProductId = productSearch.id;
      matchMode = productSearch.matchMode;
      filters = {
        applied: [`匹配模式=${productSearch.searchMode === "image_search" ? "识图搜索" : "商品名搜索回退"}后第一名`, ...productSearch.applied, `商品排名=第1名`, `选中商品=${productSearch.name}`, `商品详情ID=${productSearch.id}`, `商品项目=${task.product.name}`],
        warnings: [productSearch.searchMode === "image_search"
          ? `已按商品图与国家查询结果选择第 1 名；本流程不使用商品类目筛选。`
          : `商品项目未提供可用图片，本次回退为商品名搜索并选择第 1 名。`],
      };
      products = [productSearch];
      if (task.filters.sourceModule === "product_image_opportunity") {
        await progress("script_collecting", `已选择识图结果第 1 名“${productSearch.name}”，正在回填商品机会。`, { percent: 88 });
        const bodyText = await page.locator("body").innerText().catch(() => "");
        return {
          provider:"zhenghe",
          account:{ masked:"dedicated-script-profile", plan:/企业版pro/i.test(bodyText) ? "enterprise_pro" : /企业版/i.test(bodyText) ? "enterprise" : "signed_in" },
          collectedAt:new Date().toISOString(),
          sourceUrl:`https://tk.zhenghedata.com/product/search/detail?id=${resolvedProductId}`,
          appliedFilters:filters.applied,
          warnings,
          rows:[],
          execution:{ mode:"node-script-dedicated-browser", pid:process.pid, profile:"competitor-video-workflow/zhenghe", matchMode, productSearch, resolvedProductId, productOnly:true },
        };
      }
      await progress("script_collecting", `已选择筛选结果第 1 名“${productSearch.name}”，开始采集其关联视频。`, { percent: 25 });
    }
    warnings.push(...filters.warnings);
    const collected = new Map();
    const visitedProducts = [];
    const collectionEvidence=[];
    let collectionMode="zhenghe_associated_video_xlsx_export";
    let failedExports=0;
    for (const product of products) {
      if (collected.size >= Number(task.filters.targetCount || 100)) break;
      try {
        const detail = await openAssociatedVideos(page, product, task, warnings);
        try{
          await progress("script_collecting",`正在直接导出“${product.name}”的关联视频完整工作簿。`,{percent:40,collectedCount:collected.size});
          const exported=await downloadAssociatedVideoExport(page,detail.component,product,task);
          for(const [index,row] of exported.rows.entries()){
            const key=row.video_id||row.video_url||`${product.id}-export-${index+1}`;
            if(!collected.has(key))collected.set(key,row);
          }
          collectionEvidence.push({productId:product.id,sourceType:"zhenghe_associated_video_xlsx",status:"completed",rowCount:exported.rows.length,file:exported.file,fileName:exported.fileName,headers:exported.headers,collectedAt:new Date().toISOString()});
          visitedProducts.push({ ...product, range: detail.range, sort: detail.videoSort, status: "exported", exportedCount:exported.rows.length, exportFile:exported.file });
          await progress("script_collecting",`“${product.name}”关联视频工作簿已导出 ${exported.rows.length} 条。`,{percent:88,collectedCount:collected.size});
        }catch(exportError){
          failedExports+=1;
          collectionMode="zhenghe_associated_video_xlsx_export_partial";
          warnings.push(`“${product.name}”关联视频官方导出失败，未读取页面表格补位：${exportError.message}`);
          collectionEvidence.push({productId:product.id,sourceType:"zhenghe_associated_video_xlsx",status:"failed",rowCount:0,error:exportError.message,collectedAt:new Date().toISOString()});
          visitedProducts.push({ ...product, range: detail.range, sort: detail.videoSort, status: "export_failed", exportedCount:0, error:exportError.message });
        }
      } catch (error) {
        visitedProducts.push({ ...product, status: "skipped", error: error.message });
        warnings.push(`跳过榜内商品“${product.name || product.id}”：${error.message}`);
      }
    }
    if (!collected.size) {
      const completedEmpty=visitedProducts.length>0&&visitedProducts.every(item=>item.status==="exported");
      if(completedEmpty)warnings.push("郑和当前筛选口径明确返回 0 条关联视频；已保留为真实空批次，不沿用历史视频冒充本次结果");
      else {
      const reasons = visitedProducts.filter(item => ["skipped","export_failed"].includes(item.status)).map(item => `${item.name || item.id}：${item.error}`).join("；");
      throw new Error(`已进入识图结果商品，但关联视频没有可读取记录${reasons ? `（${reasons}）` : ""}`);
      }
    }
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const collectedAt=new Date().toISOString();
    const batchId=String(task.collectionRunId||`video_${task.id}_${collectedAt.replace(/\D/g,"").slice(0,17)}`);
    return {
      provider: "zhenghe",
      batchId,
      sourceType: "zhenghe_associated_video_xlsx",
      collectionMode,
      isComplete:failedExports===0,
      evidence:collectionEvidence,
      missingFields:failedExports===0?[]:["关联视频官方导出"],
      account: { masked: "dedicated-script-profile", plan: /企业版pro/i.test(bodyText) ? "enterprise_pro" : /企业版/i.test(bodyText) ? "enterprise" : "signed_in" },
      collectedAt,
      sourceUrl: resolvedProductId ? `https://tk.zhenghedata.com/product/search/detail?id=${resolvedProductId}` : targetUrl,
      appliedFilters: [...filters.applied, `关联视频范围=${searchPeriodLabels[normalizeSearchPeriod(task.filters.searchPeriod || task.filters.rankingPeriod)] || "近30天"}`, `官方导出工作簿=${collected.size}条`],
      warnings,
      rows: [...collected.values()],
      execution: { mode: "node-script-dedicated-browser", pid: process.pid, profile: "competitor-video-workflow/zhenghe", matchMode, productSearch, resolvedProductId, visitedProducts },
    };
  } finally {
    await browser.close().catch(() => {});
  }
}
