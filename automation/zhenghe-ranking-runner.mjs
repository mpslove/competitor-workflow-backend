import { spawn } from "node:child_process";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "./config.mjs";
import { ingestRankingSnapshot, updateCollectionRun } from "./intelligence-store.mjs";
import { buildRankingPayload, parseZhengheRankingWorkbook, zhengheRankingDefinitions } from "./zhenghe-ranking-normalizer.mjs";

const profileDir = path.join(dataDir, "script-browser-profiles", "zhenghe");
const importRoot = path.join(dataDir, "ranking-imports");
const port = Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413);
const endpoint = `http://127.0.0.1:${port}`;
const baseUrl = "https://tk.zhenghedata.com";
const browserExecutables = [
  process.env.COMPETITOR_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function probe() {
  try {
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1_500) });
    return response.ok ? response.json() : null;
  } catch { return null; }
}

async function browserExecutable() {
  for (const file of browserExecutables) {
    try { if ((await stat(file)).isFile()) return file; } catch { /* inspect next */ }
  }
  throw new Error("找不到 Google Chrome 或 Chromium，无法启动四榜采集浏览器");
}

async function connect() {
  await mkdir(profileDir, { recursive: true });
  let status = await probe();
  if (!status) {
    const child = spawn(await browserExecutable(), [
      `--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, "--remote-allow-origins=*",
      "--no-first-run", "--no-default-browser-check", "--new-window", `${baseUrl}/product/sales`,
    ], { detached: true, stdio: "ignore" });
    child.unref();
    const deadline = Date.now() + 25_000;
    while (!status && Date.now() < deadline) { await sleep(350); status = await probe(); }
  }
  if (!status) throw new Error("郑和四榜采集浏览器启动失败");
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error("郑和采集浏览器没有可用上下文");
  const page = context.pages().find(item => item.url().includes("zhenghedata.com")) || await context.newPage();
  page.setDefaultTimeout(15_000);
  return { browser, page };
}

async function closeModals(page) {
  for (let index = 0; index < 4; index += 1) {
    const modal = page.locator(".ant-modal-wrap:visible").first();
    if (!await modal.isVisible().catch(() => false)) return;
    const text = await modal.innerText().catch(() => "");
    if (/扫码登录|手机号登录|注册/.test(text)) return;
    const close = modal.locator("button.ant-modal-close,.ant-modal-close,[aria-label='Close'],[aria-label='关闭']").first();
    if (await close.isVisible().catch(() => false)) await close.click({ force: true });
    else await page.keyboard.press("Escape").catch(() => {});
    await sleep(250);
  }
}

async function waitForLogin(page, progress) {
  const deadline = Date.now() + Math.max(60_000, Number(process.env.COMPETITOR_ZHENGHE_LOGIN_TIMEOUT_MS) || 10 * 60_000);
  let notified = false;
  while (Date.now() < deadline) {
    const loginButton = page.getByRole("button", { name: /注册 \/ 登录/ }).first();
    if (!await loginButton.isVisible().catch(() => false)) return;
    if (!notified) {
      notified = true;
      await page.bringToFront();
      await progress("waiting_login", "请在郑和专用采集窗口完成企业版登录；登录后四榜回补会自动继续。");
    }
    await sleep(2_000);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  }
  throw new Error("等待郑和企业版登录超时");
}

function monthIndex(value) {
  const [year, month] = String(value).split("-").map(Number);
  return year * 12 + month - 1;
}

async function selectHistoryDate(page, date) {
  const control = page.locator('[placeholder="请选择日期"]').first();
  await control.waitFor({ state: "visible", timeout: 30_000 });
  const currentText = String(await control.innerText()).trim();
  if (currentText.includes(date)) return;
  await control.click();
  const dropdown = page.locator(".ant-picker-dropdown:visible").last();
  await dropdown.waitFor({ state: "visible", timeout: 10_000 });
  for (let attempt = 0; attempt < 36; attempt += 1) {
    const target = dropdown.locator(`td[title="${date}"]:not(.ant-picker-cell-disabled)`).first();
    if (await target.isVisible().catch(() => false)) {
      await target.click();
      await page.locator(".ant-spin-spinning").waitFor({ state: "hidden", timeout: 30_000 }).catch(() => {});
      await control.getByText(date, { exact: false }).waitFor({ state: "visible", timeout: 20_000 }).catch(() => {});
      return;
    }
    const yearText = String(await dropdown.locator(".ant-picker-year-btn").first().innerText().catch(() => ""));
    const monthText = String(await dropdown.locator(".ant-picker-month-btn").first().innerText().catch(() => ""));
    const current = monthIndex(`${yearText.replace(/\D/g, "")}-${monthText.replace(/\D/g, "")}`);
    const desired = monthIndex(date.slice(0, 7));
    const selector = desired < current ? ".ant-picker-header-prev-btn" : ".ant-picker-header-next-btn";
    await dropdown.locator(selector).first().click();
    await sleep(200);
  }
  throw new Error(`郑和日期选择器无法定位 ${date}`);
}

async function exportRanking(page, source, date, progress) {
  const definition = zhengheRankingDefinitions[source];
  await progress("collecting", `${date} · ${definition.label}：正在打开榜单`);
  await page.goto(`${baseUrl}${definition.route}`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await waitForLogin(page, progress);
  await closeModals(page);
  const daily = page.locator('input.ant-radio-button-input[value="dateRank"]').first().locator("xpath=ancestor::label[1]");
  if (await daily.isVisible().catch(() => false) && !String(await daily.getAttribute("class") || "").includes("checked")) await daily.click();
  await selectHistoryDate(page, date);
  await page.locator("tbody.ant-table-tbody tr.ant-table-row").first().waitFor({ state: "visible", timeout: 30_000 });
  await progress("exporting", `${date} · ${definition.label}：正在导出完整榜单`);
  const exportButton = page.getByRole("button", { name: /导出/ }).first();
  const downloadPromise = page.waitForEvent("download", { timeout: 60_000 });
  await exportButton.click();
  await sleep(900);
  const confirm = page.getByRole("button", { name: /确认导出|立即导出/ }).last();
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  let download;
  try { download = await downloadPromise; }
  catch { throw new Error(`${definition.label} 未触发下载；请检查企业版导出额度或页面弹窗`); }
  const directory = path.join(importRoot, date);
  await mkdir(directory, { recursive: true });
  const target = path.join(directory, `${source}-${Date.now()}.xlsx`);
  await download.saveAs(target);
  return { source, target, rows: parseZhengheRankingWorkbook(await readFile(target), source) };
}

async function exportRankingWithRetry(page, source, date, progress, attempts = 3) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try { return await exportRanking(page, source, date, progress); }
    catch (error) {
      lastError = error;
      if (attempt >= attempts) break;
      await progress("retrying", `${date} · ${zhengheRankingDefinitions[source].label}：下载保存失败，正在第 ${attempt + 1} 次重试`);
      await sleep(1_000);
    }
  }
  throw lastError;
}

export async function collectRankingDates({ runId, dates, progress = async () => {} }) {
  if (!Array.isArray(dates) || !dates.length) throw new Error("四榜采集缺少日期");
  const session = await connect();
  const completedDates = [];
  try {
    for (const date of dates) {
      const datasets = {};
      const files = {};
      for (const source of Object.keys(zhengheRankingDefinitions)) {
        const result = await exportRankingWithRetry(session.page, source, date, async (phase, message) => {
          await progress(phase, message, { date, source });
          if (runId) updateCollectionRun(runId, { status: phase, currentStep: message, completedDates });
        });
        datasets[source] = result.rows;
        files[source] = result.target;
      }
      const payload = buildRankingPayload(datasets, { dataDate: date, updatedAt: new Date().toISOString(), market: "全球" });
      const batchId=`${runId||`manual-${Date.now()}`}-${date}`;
      payload.batchId=batchId;payload.taskId=runId||"";payload.exportFiles=files;
      const ingested = ingestRankingSnapshot(payload, { snapshotDate: date, batchId, taskId:runId||"" });
      completedDates.push(date);
      if (runId) updateCollectionRun(runId, { status: "collecting", currentStep: `${date} 四榜已入库 ${ingested.productCount} 个商品`, completedDates });
    }
    if (runId) updateCollectionRun(runId, { status: "completed", currentStep: "四榜采集与快照计算完成", completedDates, completedAt: new Date().toISOString(), error: "" });
    return { dates: completedDates };
  } finally {
    await session.browser.close().catch(() => {});
  }
}

// Opportunity research reuses the same authenticated, full-workbook export
// path as scheduled ranking collection. This deliberately avoids deriving an
// opportunity universe from the 20 rows currently rendered in the browser.
export async function collectRankingExports({ date, progress = async () => {} } = {}) {
  if (!date) throw new Error("机会榜单导出缺少数据日期");
  const session = await connect();
  const datasets = {};
  const files = {};
  try {
    for (const source of Object.keys(zhengheRankingDefinitions)) {
      const result = await exportRankingWithRetry(session.page, source, date, progress);
      datasets[source] = result.rows;
      files[source] = result.target;
    }
    return { date, datasets, files };
  } finally {
    await session.browser.close().catch(() => {});
  }
}
