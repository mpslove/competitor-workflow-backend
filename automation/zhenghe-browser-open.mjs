import { spawn } from "node:child_process";
import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { dataDir } from "./config.mjs";
import { classifyZhengheDetailPage } from "./zhenghe-detail-readiness.mjs";

const port = Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413);
const endpoint = process.env.COMPETITOR_ZHENGHE_ENDPOINT || `http://127.0.0.1:${port}`;
const profileDir = path.join(dataDir, "script-browser-profiles", "zhenghe");
const browserExecutables = [
  process.env.COMPETITOR_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

export function buildZhengheDetailUrl({ type, id } = {}) {
  const normalizedType = String(type || "").trim();
  const normalizedId = String(id || "").trim();
  if (!['product', 'shop'].includes(normalizedType)) {
    throw Object.assign(new Error("仅支持打开郑和商品或店铺详情"), { status: 400 });
  }
  if (!/^\d{8,}$/.test(normalizedId)) {
    throw Object.assign(new Error(`${normalizedType === 'product' ? '商品' : '店铺'}链接未采集：缺少真实郑和 ID`), { status: 400 });
  }
  const pathname = normalizedType === "product" ? "/product/search/detail" : "/shop/search/detail";
  return `https://tk.zhenghedata.com${pathname}?id=${encodeURIComponent(normalizedId)}`;
}

async function probeBrowser() {
  try {
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function findBrowserExecutable() {
  for (const file of browserExecutables) {
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      // Try the next configured browser binary.
    }
  }
  throw Object.assign(new Error("找不到 Google Chrome 或 Chromium，无法启动郑和专用浏览器"), { status: 503 });
}

async function ensureZhengheBrowser() {
  if (await probeBrowser()) return;
  await mkdir(profileDir, { recursive: true });
  const executable = await findBrowserExecutable();
  const child = spawn(executable, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${profileDir}`,
    "--remote-allow-origins=*",
    "--no-first-run",
    "--no-default-browser-check",
    "https://tk.zhenghedata.com/product/sales",
  ], { detached: true, stdio: "ignore" });
  child.unref();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await probeBrowser()) return;
    await sleep(300);
  }
  throw Object.assign(new Error("郑和专用浏览器启动失败"), { status: 503 });
}

export async function openZhengheDetail(input = {}) {
  const url = buildZhengheDetailUrl(input);
  await ensureZhengheBrowser();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const context = browser.contexts()[0];
    if (!context) throw Object.assign(new Error("郑和专用浏览器没有可用会话"), { status: 503 });
    const pages = context.pages().filter(item => item.url().includes("zhenghedata.com"));
    let page = null;
    for (const candidate of pages) {
      const text = String(await candidate.locator("body").innerText({ timeout: 1500 }).catch(() => ""));
      if (!/注册\s*\/\s*登录|手机号登录|验证码登录/.test(text)) {
        page = candidate;
        if (candidate.url() === url) break;
      }
    }
    if (!page) {
      const loginPage = pages[0] || await context.newPage();
      if (!pages.length) await loginPage.goto("https://tk.zhenghedata.com/dashboard", { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
      await loginPage.bringToFront();
      throw Object.assign(new Error("郑和专用浏览器登录已失效，请在弹出的专用浏览器中重新登录后再试"), { status: 409 });
    }
    if (page.url() !== url) await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.bringToFront();
    const entity = String(input.type) === "shop" ? "shop" : "product";
    const deadline = Date.now() + 12_000;
    let state = { status: "loading" };
    while (Date.now() < deadline) {
      const pageText = String(await page.locator("body").innerText().catch(() => ""));
      state = classifyZhengheDetailPage({ url: page.url(), text: pageText, entity });
      if (state.status === "ready") break;
      if (state.status === "auth_required" || state.status === "session_redirect") {
        throw Object.assign(new Error("郑和专用浏览器登录已失效，请在弹出的专用浏览器中重新登录后再试"), { status: 409 });
      }
      await sleep(250);
    }
    if (state.status !== "ready") {
      throw Object.assign(new Error(`郑和${entity === "shop" ? "店铺" : "商品"}详情未加载完成，请检查专用浏览器页面后重试`), { status: 504 });
    }
    const finalUrl = page.url();
    return {
      ok: true,
      type: String(input.type),
      id: String(input.id),
      url,
      finalUrl,
      openedAt: new Date().toISOString(),
      browser: "zhenghe-dedicated-profile",
    };
  } finally {
    await browser.close().catch(() => {});
  }
}
