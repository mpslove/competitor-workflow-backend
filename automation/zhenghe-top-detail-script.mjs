import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright-core";
import { dataDir } from "./config.mjs";

const databaseFile = path.join(dataDir, "growth-intelligence.sqlite");
const profileDir = path.join(dataDir, "script-browser-profiles", "zhenghe");
const port = Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413);
const endpoint = `http://127.0.0.1:${port}`;
const executable = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function probe() {
  try { const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1500) }); return response.ok; }
  catch { return false; }
}

async function connect() {
  await mkdir(profileDir, { recursive: true });
  if (!await probe()) {
    if (!(await stat(executable)).isFile()) throw new Error("找不到 Google Chrome");
    const child = spawn(executable, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, "--remote-allow-origins=*", "--no-first-run", "--new-window", "https://tk.zhenghedata.com/product/search"], { detached: true, stdio: "ignore" });
    child.unref();
    for (let i = 0; i < 60 && !await probe(); i += 1) await sleep(500);
  }
  if (!await probe()) throw new Error("郑和采集浏览器启动失败");
  return chromium.connectOverCDP(endpoint);
}

function match(text, expression, index = 1) { return String(text).match(expression)?.[index]?.trim() || ""; }
function pair(text, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return match(text, new RegExp(`${escaped}[:：]\\s*([^\\n]+)`));
}

function parseDetail(text) {
  const overview = text.split("商品概览").slice(-1)[0] || text;
  const periodRevenueMatch = overview.match(/销售额\s*\n([^\n]+)(?:\n(\([^)]+\)))?/);
  const creator = match(overview, /关联达人\s*\n([\d,.]+)\s*\/\s*([\d,.]+)/);
  const creatorTotal = match(overview, /关联达人\s*\n[\d,.]+\s*\/\s*([\d,.]+)/);
  const videoNew = match(overview, /关联视频\s*\n([\d,.]+)\s*\/\s*([\d,.]+)/);
  const videoTotal = match(overview, /关联视频\s*\n[\d,.]+\s*\/\s*([\d,.]+)/);
  const liveNew = match(overview, /关联直播\s*\n([\d,.]+)\s*\/\s*([\d,.]+)/);
  const liveTotal = match(overview, /关联直播\s*\n[\d,.]+\s*\/\s*([\d,.]+)/);
  return {
    category: pair(text, "商品类目"), sourceUpdatedAt: pair(text, "更新时间"), price: pair(text, "售价"),
    stockSku: pair(text, "商品库存"), commission: pair(text, "佣金"), totalSales: pair(text, "总销量"),
    totalRevenue: pair(text, "总销售额"), listedAt: pair(text, "预估上架时间"), reviewCount: pair(text, "评价数量"),
    rating: match(text, /商品评分:\s*\n?([^\n]+)/), shopType: pair(text, "店铺类型"),
    period: "近30天", dateRange: match(overview, /(20\d{2}-\d{2}-\d{2}\s*~\s*20\d{2}-\d{2}-\d{2})/),
    periodSales: match(overview, /销量\s*\n([^\n]+)/), periodRevenue: [periodRevenueMatch?.[1], periodRevenueMatch?.[2]].filter(Boolean).join(" "),
    minPrice: match(overview, /最低售价\s*\n([^\n]+)/), exposure: match(overview, /曝光量\s*\n([^\n]+)/),
    conversionRate: match(overview, /转化率\s*\n([^\n]+)/), creatorsNew: creator, creatorsTotal: creatorTotal,
    videosNew: videoNew, videosTotal: videoTotal, livesNew: liveNew, livesTotal: liveTotal,
  };
}

async function tablePageRows(table) {
  const rows = await table.locator("tr.ant-table-row").all();
  return Promise.all(rows.map(async row => ({
    cells: (await row.locator("td").allTextContents()).map(value => value.replace(/\s+/g, " ").trim()),
    links: await row.locator("a").evaluateAll(links => links.map(link => ({ text: link.innerText.trim(), href: link.href }))),
    imageUrl: await row.locator("img").first().getAttribute("src").catch(() => ""),
  })));
}

async function collectTableTop10(page, header) {
  const table = page.locator(".ant-table-wrapper:visible").filter({ hasText: header }).last();
  const tableReady = await table.waitFor({ state: "visible", timeout: 12_000 }).then(() => true).catch(() => false);
  if (!tableReady) return [];
  await table.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 12_000 }).catch(() => {});
  await table.locator("tr.ant-table-row").first().waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  if (!await table.locator("tr.ant-table-row").count()) return [];
  const rows = await tablePageRows(table);
  const container = table.locator('xpath=ancestor::div[.//ul[contains(@class,"ant-pagination")]][1]');
  const page2 = container.locator(".ant-pagination-item-2").first();
  if (rows.length < 10 && await page2.isVisible().catch(() => false)) {
    const firstText = await table.locator("tr.ant-table-row").first().innerText();
    await page2.click();
    await page.waitForTimeout(350);
    await table.locator("tr.ant-table-row").first().waitFor({ state: "visible", timeout: 15_000 });
    for (let i = 0; i < 30 && await table.locator("tr.ant-table-row").first().innerText() === firstText; i += 1) await page.waitForTimeout(150);
    rows.push(...await tablePageRows(table));
  }
  return rows.slice(0, 10);
}

function parseCreatorRow(row) {
  const info = row.cells[0] || ""; const creatorLink = row.links.find(link => /author\/search\/detail/.test(link.href));
  return {
    nickname: match(info, /预览\s*(.*?)\s*ID:/) || match(info, /^(.*?)\s*ID:/), creatorId: match(info, /ID:\s*([^\s]+)/),
    profileUrl: creatorLink?.href || "", sales: row.cells[1] || "", revenue: row.cells[2] || "",
    followers: row.cells[3] || "", videos: row.cells[4] || "", lives: row.cells[5] || "", imageUrl: row.imageUrl || "",
  };
}

function parseVideoRow(row) {
  const info = row.cells[1] || ""; const videoLink = row.links.find(link => /\/ai\/video\?url=/.test(link.href));
  const sourceVideo = decodeURIComponent(videoLink?.href?.match(/[?&]url=([^&]+)/)?.[1] || "");
  const videoId = sourceVideo.match(/video\/(\d+)/)?.[1] || videoLink?.href?.match(/video\/(\d+)/)?.[1] || "";
  const duration = match(info, /(\d+)s/); const creator = match(info, /达人:\s*(.+)$/);
  const title = info.replace(/^.*?\d+s\s*/, "").replace(/\s*达人:\s*.*$/, "").trim();
  return {
    videoId, videoUrl: sourceVideo ? `https://${sourceVideo.replace(/^https?:\/\//, "")}` : "", analysisUrl: videoLink?.href || "",
    title, creator, duration, sales: row.cells[2] || "", revenue: row.cells[3] || "", publishedAt: row.cells[4] || "",
    views: row.cells[5] || "", engagementRate: row.cells[6] || "", likes: row.cells[7] || "", comments: row.cells[8] || "",
    shares: row.cells[9] || "", imageUrl: row.imageUrl || "",
  };
}

async function collectCreatorAndVideoDetails(page) {
  await page.getByRole("tab", { name: "关联达人", exact: true }).click({ force: true });
  const creatorsRaw = await collectTableTop10(page, "达人信息");
  await page.getByRole("tab", { name: "关联视频", exact: true }).click({ force: true });
  const videosRaw = await collectTableTop10(page, "视频信息");
  const text = await page.locator("body").innerText();
  const creatorSummary = text.match(/带货达人数：([^汇]+)汇总销量：([^汇]+)汇总销售额：([^平]+)平均视频数：([^平]+)平均直播数：([^\n]+)/);
  const videoSummary = text.match(/带货视频数：([^汇]+)汇总销量：([^汇]+)汇总销售额：([^平]+)平均点赞数：([^\n]+)/);
  return {
    creatorSummary: creatorSummary ? { count: creatorSummary[1].trim(), sales: creatorSummary[2].trim(), revenue: creatorSummary[3].trim(), averageVideos: creatorSummary[4].trim(), averageLives: creatorSummary[5].trim() } : null,
    videoSummary: videoSummary ? { count: videoSummary[1].trim(), sales: videoSummary[2].trim(), revenue: videoSummary[3].trim(), averageLikes: videoSummary[4].trim() } : null,
    topCreators: creatorsRaw.map(parseCreatorRow), topVideos: videosRaw.map(parseVideoRow),
  };
}

function ensureSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS product_detail_snapshots (
    product_id TEXT NOT NULL, snapshot_date TEXT NOT NULL, title TEXT NOT NULL, detail_url TEXT NOT NULL,
    ranking_memberships_json TEXT NOT NULL, detail_json TEXT NOT NULL, raw_text TEXT NOT NULL,
    image_url TEXT, status TEXT NOT NULL, error TEXT, captured_at TEXT NOT NULL,
    PRIMARY KEY(product_id,snapshot_date), FOREIGN KEY(product_id) REFERENCES products(product_id)
  ); CREATE INDEX IF NOT EXISTS idx_detail_date ON product_detail_snapshots(snapshot_date);`);
}

async function collectOne(context, row, snapshotDate, memberships) {
  const page = await context.newPage();
  const detailUrl = `https://tk.zhenghedata.com/product/search/detail?id=${row.product_id}`;
  try {
    await page.goto(detailUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.getByText(row.title.slice(0, 18), { exact: false }).first().waitFor({ state: "visible", timeout: 25_000 }).catch(() => page.waitForTimeout(4500));
    await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
    const rawText = await page.locator("body").innerText();
    if (/注册 \/ 登录|手机号登录/.test(rawText) && !/商品概览/.test(rawText)) throw new Error("郑和账号未登录");
    const imageUrl = await page.locator("img").evaluateAll(images => images.map(img => ({ src: img.currentSrc || img.src, area: (img.naturalWidth || 0) * (img.naturalHeight || 0) })).filter(x => /^https?:/.test(x.src)).sort((a,b) => b.area-a.area)[0]?.src || "");
    const detail = parseDetail(rawText);
    Object.assign(detail, await collectCreatorAndVideoDetails(page));
    return { status: "completed", detailUrl, rawText: await page.locator("body").innerText(), imageUrl, detail, memberships };
  } catch (error) { return { status: "failed", detailUrl, rawText: "", imageUrl: "", detail: {}, memberships, error: error.message }; }
  finally { await page.close(); }
}

async function main() {
  const db = new DatabaseSync(databaseFile); ensureSchema(db);
  const snapshotDate = process.argv[2] || db.prepare("SELECT MAX(snapshot_date) d FROM ranking_snapshots").get()?.d;
  if (!snapshotDate) throw new Error("没有榜单快照");
  let rows = db.prepare(`SELECT DISTINCT p.product_id,p.title FROM ranking_snapshots r JOIN products p USING(product_id)
    WHERE r.snapshot_date=? AND r.rank<=10 ORDER BY p.product_id`).all(snapshotDate);
  if (process.env.COMPETITOR_DETAIL_PRODUCT_ID) rows = rows.filter(row => row.product_id === String(process.env.COMPETITOR_DETAIL_PRODUCT_ID));
  const membershipsFor = db.prepare(`SELECT ranking_source source,rank FROM ranking_snapshots WHERE snapshot_date=? AND product_id=? AND rank<=10 ORDER BY ranking_source`);
  const upsert = db.prepare(`INSERT INTO product_detail_snapshots
    (product_id,snapshot_date,title,detail_url,ranking_memberships_json,detail_json,raw_text,image_url,status,error,captured_at)
    VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(product_id,snapshot_date) DO UPDATE SET
    title=excluded.title,detail_url=excluded.detail_url,ranking_memberships_json=excluded.ranking_memberships_json,
    detail_json=excluded.detail_json,raw_text=excluded.raw_text,image_url=excluded.image_url,status=excluded.status,
    error=excluded.error,captured_at=excluded.captured_at`);
  const browser = await connect(); const context = browser.contexts()[0];
  let cursor = 0, completed = 0, failed = 0;
  const worker = async () => {
    while (cursor < rows.length) {
      const index = cursor++; const row = rows[index]; const memberships = membershipsFor.all(snapshotDate, row.product_id);
      process.stdout.write(`[${index + 1}/${rows.length}] ${memberships.map(x => `${x.source}#${x.rank}`).join(",")} ${row.title.slice(0, 48)} ... `);
      const result = await collectOne(context, row, snapshotDate, memberships);
      upsert.run(row.product_id, snapshotDate, row.title, result.detailUrl, JSON.stringify(result.memberships), JSON.stringify(result.detail), result.rawText, result.imageUrl, result.status, result.error || "", new Date().toISOString());
      if (result.status === "completed") { completed += 1; console.log("完成"); } else { failed += 1; console.log(`失败：${result.error}`); }
    }
  };
  try { await Promise.all([worker(), worker()]); }
  finally { await browser.close().catch(() => {}); db.close(); }
  console.log(JSON.stringify({ snapshotDate, rankingSlots: 40, uniqueProducts: rows.length, completed, failed }));
  if (failed) process.exitCode = 1;
}

await main();
