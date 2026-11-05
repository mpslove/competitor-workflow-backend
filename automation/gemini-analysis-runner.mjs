import { spawn } from "node:child_process";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, geminiAssetsDir } from "./config.mjs";
import { buildGeminiVideoPrompt, extractGeminiAnalysisJson, normalizeGeminiAnalysis, videoIdOf } from "./gemini-analysis-core.mjs";

const geminiUrl = "https://gemini.google.com/app";
const profileDir = path.join(dataDir, "script-browser-profiles", "gemini");
const port = Math.max(1024, Number(process.env.COMPETITOR_GEMINI_BROWSER_PORT) || 9414);
const endpoint = `http://127.0.0.1:${port}`;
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

async function executable() {
  for (const file of browserExecutables) {
    try { if ((await stat(file)).isFile()) return file; } catch { /* inspect the next candidate */ }
  }
  throw new Error("找不到 Google Chrome 或 Chromium，无法启动 Gemini 分析脚本");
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
      geminiUrl,
    ], { detached: true, stdio: "ignore" });
    child.unref();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && !status) { await sleep(350); status = await probe(); }
  }
  if (!status) throw new Error("Gemini 脚本浏览器启动失败");
}

async function connect() {
  await ensureBrowser();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error("Gemini 脚本浏览器没有可用上下文");
  let page = context.pages().find(candidate => candidate.url().includes("gemini.google.com"));
  if (!page) page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return { browser, context, page };
}

async function waitForGeminiLogin(page, progress) {
  await page.goto(geminiUrl, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch(() => {});
  await page.bringToFront();
  const deadline = Date.now() + Math.max(60_000, Number(process.env.COMPETITOR_GEMINI_LOGIN_TIMEOUT_MS) || 10 * 60_000);
  let announced = false;
  while (Date.now() < deadline) {
    const input = page.getByRole("textbox", { name: /为 Gemini 输入提示|Enter a prompt for Gemini/i }).first();
    const loginButton = page.getByRole("button", { name: /^\s*(?:登录|Sign in)\s*$/i }).first();
    const loginLink = page.getByRole("link", { name: /^\s*(?:登录|Sign in)\s*$/i }).first();
    const loggedOut = await loginButton.isVisible().catch(() => false) || await loginLink.isVisible().catch(() => false) || /accounts\.google\.com/.test(page.url());
    if (!loggedOut && await input.isVisible().catch(() => false)) return;
    if (!announced) {
      announced = true;
      await progress("waiting_login", "请在主机弹出的 Gemini 专用脚本浏览器中登录；登录一次后会复用该会话，不会读取或保存账号密码。", { percent: 12 });
    }
    await sleep(2_000);
  }
  throw new Error("等待 Gemini 登录超时，请登录后重新点击解析");
}

function cleanRequestHeaders(headers = {}) {
  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!["host", "connection", "content-length", "accept-encoding", "range"].includes(key.toLowerCase())) result[key] = value;
  }
  return result;
}

async function downloadCandidate(context, candidate, file) {
  const baseHeaders = cleanRequestHeaders(candidate.requestHeaders);
  if (!baseHeaders.referer && candidate.referer) baseHeaders.referer = candidate.referer;
  const initial = await context.request.get(candidate.url, { headers: { ...baseHeaders, Range: "bytes=0-" }, timeout: 60_000, failOnStatusCode: false });
  if (!initial.ok() && initial.status() !== 206) return null;
  const headers = initial.headers();
  const contentRange = String(headers["content-range"] || "");
  const total = Number(contentRange.match(/\/(\d+)$/)?.[1] || headers["content-length"] || 0);
  let first = await initial.body();
  if (!total || first.length >= total || initial.status() === 200) {
    if (first.length < 100_000) return null;
    await writeFile(file, first);
    return first.length;
  }
  const chunks = [first];
  let offset = first.length;
  const chunkSize = 4 * 1024 * 1024;
  while (offset < total) {
    const end = Math.min(total - 1, offset + chunkSize - 1);
    const response = await context.request.get(candidate.url, { headers: { ...baseHeaders, Range: `bytes=${offset}-${end}` }, timeout: 60_000, failOnStatusCode: false });
    if (!response.ok() && response.status() !== 206) return null;
    const buffer = await response.body();
    if (!buffer.length) return null;
    chunks.push(buffer);
    offset += buffer.length;
  }
  const complete = Buffer.concat(chunks).subarray(0, total);
  await writeFile(file, complete);
  return complete.length;
}

async function captureTikTokVideo(context, page, video, file, progress) {
  const videoUrl = String(video.videoUrl || "");
  if (!/^https:\/\/(?:www\.)?tiktok\.com\//i.test(videoUrl)) throw new Error("视频链接不是可识别的 TikTok HTTPS 地址");
  const candidates = [];
  const cdp = await context.newCDPSession(page).catch(() => null);
  if (cdp) {
    await cdp.send("Network.enable").catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled:true }).catch(() => {});
  }
  const listener = async response => {
    try {
      const headers = await response.allHeaders();
      const contentType = String(headers["content-type"] || "");
      if (!/video\/|application\/octet-stream/i.test(contentType) && !/mime_type=video|\.mp4(?:\?|$)/i.test(response.url())) return;
      const requestHeaders = await response.request().allHeaders();
      candidates.push({ url: response.url(), headers, requestHeaders, referer: page.url(), size: Number(headers["content-length"] || 0) });
    } catch { /* ignore incomplete media probes */ }
  };
  page.on("response", listener);
  try {
    await progress("fetching_video", "正在读取 TikTok 原视频媒体流，文件仅用于本次 Gemini 上传。", { percent: 22 });
    const target = new URL(videoUrl);
    target.searchParams.set("growth_analysis", String(Date.now()));
    await page.goto(target.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });
    const player = page.locator("video").first();
    await player.waitFor({ state: "visible", timeout: 30_000 });
    await player.evaluate(element => element.play().catch(() => {}));
    const mediaDeadline = Date.now() + 20_000;
    while (Date.now() < mediaDeadline && !candidates.some(item => item.size >= 500_000)) {
      await sleep(500);
      if (!candidates.length) await player.evaluate(element => element.play().catch(() => {})).catch(() => {});
    }
  } finally {
    page.off("response", listener);
    if (cdp) await cdp.detach().catch(() => {});
  }
  const unique = [...new Map(candidates.map(item => [item.url, item])).values()].sort((left, right) => right.size - left.size);
  for (const candidate of unique.slice(0, 8)) {
    const bytes = await downloadCandidate(context, candidate, file).catch(() => null);
    if (bytes && bytes >= 100_000) return bytes;
  }
  throw new Error(`无法取得 TikTok 原视频媒体流（识别到 ${unique.length} 个媒体响应）；请确认主机网络可以正常播放该视频`);
}

async function assetFor(context, page, video, progress) {
  const videoId = videoIdOf(video);
  await mkdir(geminiAssetsDir, { recursive: true });
  const explicit = String(video.assetPath || process.env.COMPETITOR_GEMINI_ASSET_PATH || "").trim();
  const existing = explicit ? path.resolve(explicit) : path.join(geminiAssetsDir, `${videoId}.mp4`);
  try {
    const info = await stat(existing);
    if (info.isFile() && info.size >= 100_000) return { file: existing, sizeBytes: info.size, temporary: false };
  } catch { /* capture the remote video below */ }
  const file = path.join(geminiAssetsDir, `${videoId}.${Date.now()}.analysis-temp.mp4`);
  const sizeBytes = await captureTikTokVideo(context, page, video, file, progress);
  return { file, sizeBytes, temporary: true };
}

async function uploadAndAnalyze(page, asset, video, progress) {
  await page.goto(geminiUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
  const input = page.getByRole("textbox", { name: /为 Gemini 输入提示|Enter a prompt for Gemini/i }).first();
  await input.waitFor({ state: "visible", timeout: 30_000 });
  const codeCount = await page.locator("code").count();
  await progress("uploading_video", "正在把真实视频提交给 Gemini；视频不会进入增长工作台静态资源。", { percent: 42 });
  await page.getByRole("button", { name: /上传和工具|Upload files|Add files/i }).click();
  const chooserPromise = page.waitForEvent("filechooser", { timeout: 15_000 });
  await page.getByRole("menuitem", { name: /上传文件|Upload files/i }).first().click();
  const chooser = await chooserPromise;
  await chooser.setFiles(asset.file);
  await page.getByRole("button", { name: /以灯箱形式显示上传的视频|uploaded video|video preview/i }).first().waitFor({ state: "visible", timeout: 120_000 });
  await input.fill(buildGeminiVideoPrompt(video));
  await progress("waiting_gemini", "视频与分析指令已提交，正在等待 Gemini 返回结构化结果。", { percent: 58 });
  await page.getByRole("button", { name: /发送|Send/i }).click();
  const deadline = Date.now() + Math.max(120_000, Number(process.env.COMPETITOR_GEMINI_RESPONSE_TIMEOUT_MS) || 12 * 60_000);
  let lastError = null;
  while (Date.now() < deadline) {
    const codes = page.locator("code");
    const count = await codes.count();
    if (count > codeCount) {
      const raw = await codes.last().innerText().catch(() => "");
      try {
        const parsed = extractGeminiAnalysisJson(raw);
        const analysis = normalizeGeminiAnalysis(parsed, video, {
          geminiConversationUrl: page.url(),
          analyzedAt: new Date().toISOString(),
          sourceAsset: { fileName: path.basename(asset.file), sizeBytes: asset.sizeBytes, retained: !asset.temporary },
        });
        return analysis;
      } catch (error) { lastError = error; }
    }
    const body = await page.locator("body").innerText().catch(() => "");
    if (/出了点问题|Something went wrong|无法处理|couldn.t process/i.test(body.slice(-2000))) throw new Error("Gemini 页面报告视频或请求处理失败");
    await sleep(2_000);
  }
  throw lastError || new Error("等待 Gemini 结构化分析结果超时");
}

export async function analyzeVideoWithGemini(job, progress = async () => {}) {
  const fixture = String(process.env.COMPETITOR_GEMINI_FIXTURE_PATH || "").trim();
  if (fixture) {
    const parsed = JSON.parse(await readFile(path.resolve(fixture), "utf8"));
    return normalizeGeminiAnalysis(parsed, job.video, { geminiConversationUrl: "fixture://gemini", analyzedAt: new Date().toISOString() });
  }
  const session = await connect();
  let asset = null;
  try {
    await waitForGeminiLogin(session.page, progress);
    asset = await assetFor(session.context, session.page, job.video, progress);
    return await uploadAndAnalyze(session.page, asset, job.video, progress);
  } finally {
    await session.browser.close().catch(() => {});
    if (asset?.temporary && process.env.COMPETITOR_GEMINI_KEEP_TEMP !== "true") await unlink(asset.file).catch(() => {});
  }
}
