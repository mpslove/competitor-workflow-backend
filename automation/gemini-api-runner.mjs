import { spawn } from "node:child_process";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, geminiApiKey, geminiAssetsDir, geminiModel } from "./config.mjs";
import {
  buildGeminiVideoSectionPrompt,
  extractGeminiAnalysisJson,
  geminiVideoCoreJsonSchema,
  geminiVideoCreativeJsonSchema,
  geminiVideoStrategyJsonSchema,
  normalizeGeminiAnalysis,
  videoIdOf,
} from "./gemini-analysis-core.mjs";

const mediaProfileDir = path.join(dataDir, "script-browser-profiles", "video-analysis-media");
const mediaBrowserPort = Math.max(1024, Number(process.env.COMPETITOR_MEDIA_BROWSER_PORT) || 9415);
const mediaBrowserEndpoint = `http://127.0.0.1:${mediaBrowserPort}`;
const zhengheProfileDir = path.join(dataDir, "script-browser-profiles", "zhenghe");
const zhengheBrowserPort = Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413);
const zhengheBrowserEndpoint = `http://127.0.0.1:${zhengheBrowserPort}`;
const browserExecutables = [
  process.env.COMPETITOR_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const geminiApiBase = String(process.env.COMPETITOR_GEMINI_API_BASE_URL || "https://generativelanguage.googleapis.com").replace(/\/$/, "");

export function sanitizeGeminiError(error, secret = geminiApiKey) {
  let message = String(error?.message || error || "Gemini API 请求失败");
  if (secret) message = message.replaceAll(secret, "[REDACTED]");
  message = message
    .replace(/([?&](?:key|api_key|x-goog-api-key)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/AIza[\w-]{20,}/g, "[REDACTED]");
  return new Error(message.slice(0, 1200));
}

async function geminiJson(response, action) {
  const value = await response.json().catch(() => ({}));
  if (response.ok) return value;
  const message = value?.error?.message || value?.message || `${action}失败（HTTP ${response.status}）`;
  const error = new Error(message);
  error.status = response.status;
  throw error;
}

export function createGeminiRestClient({ apiKey, timeout = 15 * 60_000, fetchImpl = fetch } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("Gemini REST 客户端缺少 API Key");
  const authHeaders = { "x-goog-api-key": key };
  const signal = () => AbortSignal.timeout(timeout);
  return {
    files: {
      async upload({ file, config = {} }) {
        const info = await stat(file);
        const mimeType = String(config.mimeType || "video/mp4");
        const started = await fetchImpl(`${geminiApiBase}/upload/v1beta/files`, {
          method: "POST",
          headers: {
            ...authHeaders,
            "Content-Type": "application/json",
            "X-Goog-Upload-Protocol": "resumable",
            "X-Goog-Upload-Command": "start",
            "X-Goog-Upload-Header-Content-Length": String(info.size),
            "X-Goog-Upload-Header-Content-Type": mimeType,
          },
          body: JSON.stringify({ file: { display_name: String(config.displayName || path.basename(file)) } }),
          signal: signal(),
        });
        if (!started.ok) await geminiJson(started, "创建 Gemini 文件上传会话");
        const uploadUrl = started.headers.get("x-goog-upload-url");
        if (!uploadUrl) throw new Error("Gemini Files API 没有返回上传地址");
        const bytes = await readFile(file);
        const uploaded = await fetchImpl(uploadUrl, {
          method: "POST",
          headers: {
            "Content-Length": String(bytes.length),
            "X-Goog-Upload-Offset": "0",
            "X-Goog-Upload-Command": "upload, finalize",
          },
          body: bytes,
          signal: signal(),
        });
        const value = await geminiJson(uploaded, "上传 Gemini 视频文件");
        return value.file || value;
      },
      async get({ name }) {
        const response = await fetchImpl(`${geminiApiBase}/v1beta/${String(name).replace(/^\//, "")}`, { headers: authHeaders, signal: signal() });
        return geminiJson(response, "读取 Gemini 文件状态");
      },
      async delete({ name }) {
        const response = await fetchImpl(`${geminiApiBase}/v1beta/${String(name).replace(/^\//, "")}`, { method: "DELETE", headers: authHeaders, signal: signal() });
        return geminiJson(response, "删除 Gemini 临时文件");
      },
    },
    models: {
      async generateContent({ model, contents, config = {} }) {
        const response = await fetchImpl(`${geminiApiBase}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
          method: "POST",
          headers: { ...authHeaders, "Content-Type": "application/json" },
          body: JSON.stringify({
            contents,
            generationConfig: {
              temperature: config.temperature,
              maxOutputTokens: config.maxOutputTokens,
              responseMimeType: config.responseMimeType,
              responseJsonSchema: config.responseJsonSchema,
            },
          }),
          signal: signal(),
        });
        const value = await geminiJson(response, "Gemini 视频分析");
        const text = (value.candidates?.[0]?.content?.parts || []).map(part => part.text || "").join("").trim();
        if (!text) throw new Error("Gemini API 没有返回分析文本");
        return { ...value, text };
      },
    },
  };
}

async function probeMediaBrowser() {
  try {
    const response = await fetch(`${mediaBrowserEndpoint}/json/version`, { signal: AbortSignal.timeout(1_500) });
    return response.ok ? response.json() : null;
  } catch { return null; }
}

async function browserExecutable() {
  for (const file of browserExecutables) {
    try { if ((await stat(file)).isFile()) return file; } catch { /* inspect the next candidate */ }
  }
  throw new Error("找不到 Google Chrome 或 Chromium，无法读取 TikTok 原视频媒体流");
}

async function ensureMediaBrowser() {
  await mkdir(mediaProfileDir, { recursive: true });
  let status = await probeMediaBrowser();
  if (!status) {
    const chrome = await browserExecutable();
    const args = [
      `--remote-debugging-port=${mediaBrowserPort}`,
      `--user-data-dir=${mediaProfileDir}`,
      "--remote-allow-origins=*",
      "--no-first-run",
      "--no-default-browser-check",
      "--autoplay-policy=no-user-gesture-required",
      "about:blank",
    ];
    if (process.env.COMPETITOR_MEDIA_BROWSER_VISIBLE !== "true") args.unshift("--headless=new", "--disable-gpu");
    const child = spawn(chrome, args, { detached: true, stdio: "ignore" });
    child.unref();
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline && !status) { await sleep(350); status = await probeMediaBrowser(); }
  }
  if (!status) throw new Error("TikTok 视频媒体读取器启动失败");
}

async function connectMediaBrowser() {
  await ensureMediaBrowser();
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(mediaBrowserEndpoint);
  const context = browser.contexts()[0];
  if (!context) throw new Error("TikTok 视频媒体读取器没有可用上下文");
  const page = context.pages()[0] || await context.newPage();
  page.setDefaultTimeout(15_000);
  return { browser, context, page };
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
  const first = await initial.body();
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
  const videoId = videoIdOf(video);
  const navigationTargets = [...new Set([
    videoUrl,
    `https://www.tiktok.com/player/v1/${videoId}?autoplay=1&loop=0`,
  ])];
  const candidates = [];
  const cdp = await context.newCDPSession(page).catch(() => null);
  if (cdp) {
    await cdp.send("Network.enable").catch(() => {});
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true }).catch(() => {});
  }
  const listener = async response => {
    try {
      const headers = await response.allHeaders();
      const contentType = String(headers["content-type"] || "");
      if (!/video\/|application\/octet-stream/i.test(contentType) && !/mime_type=video|\.mp4(?:\?|$)/i.test(response.url())) return;
      const requestHeaders = await response.request().allHeaders();
      candidates.push({ url: response.url(), requestHeaders, referer: page.url(), size: Number(headers["content-length"] || 0), response });
    } catch { /* ignore incomplete media probes */ }
  };
  page.on("response", listener);
  try {
    await progress("fetching_video", "正在读取 TikTok 原视频媒体流；文件仅用于本次 Gemini API 分析。", { percent: 22 });
    for (let targetIndex = 0; targetIndex < navigationTargets.length; targetIndex += 1) {
      const target = new URL(navigationTargets[targetIndex]);
      target.searchParams.set("growth_analysis", String(Date.now()));
      if (targetIndex) await progress("fetching_video", "原始分享页未取得视频，正在通过 TikTok 官方播放器按视频 ID 重试。", { percent: 24 });
      await page.goto(target.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 }).catch(() => null);
      const player = page.locator("video").first();
      const visible = await player.waitFor({ state: "visible", timeout: 25_000 }).then(() => true).catch(() => false);
      if (!visible) continue;
      await player.evaluate(element => element.play().catch(() => {})).catch(() => {});
      const mediaDeadline = Date.now() + 18_000;
      while (Date.now() < mediaDeadline && !candidates.some(item => item.size >= 500_000)) {
        await sleep(500);
        await player.evaluate(element => element.play().catch(() => {})).catch(() => {});
      }
      const uniqueNow = [...new Map(candidates.map(item => [item.url, item])).values()].sort((left, right) => right.size - left.size);
      for (const candidate of uniqueNow.slice(0, 8)) {
        const bytes = await downloadCandidate(context, candidate, file).catch(() => null);
        if (bytes && bytes >= 100_000) return bytes;
        const received = await candidate.response?.body().catch(() => null);
        if (received?.length >= 100_000) {
          await writeFile(file, received);
          return received.length;
        }
      }
    }
  } finally {
    page.off("response", listener);
    if (cdp) await cdp.detach().catch(() => {});
  }
  const unique = [...new Map(candidates.map(item => [item.url, item])).values()];
  throw new Error(`无法取得 TikTok 原视频媒体流（识别到 ${unique.length} 个媒体响应）；请确认主机网络可以正常播放该视频`);
}

async function existingAssetFor(video) {
  const videoId = videoIdOf(video);
  await mkdir(geminiAssetsDir, { recursive: true });
  const explicit = String(video.assetPath || process.env.COMPETITOR_GEMINI_ASSET_PATH || "").trim();
  const existing = explicit ? path.resolve(explicit) : path.join(geminiAssetsDir, `${videoId}.mp4`);
  try {
    const info = await stat(existing);
    if (info.isFile() && info.size >= 100_000) return { file: existing, sizeBytes: info.size, temporary: false };
  } catch { /* capture the remote video below */ }
  return null;
}

async function zhengheProductUrlFor(video) {
  if (/^https:\/\/tk\.zhenghedata\.com\/product\/search\/detail\?id=/i.test(String(video.productUrl || ""))) return String(video.productUrl);
  const taskId = String(video.taskId || "").trim();
  if (!/^cvw_[a-z0-9_-]+$/i.test(taskId)) return "";
  for (const name of ["result.json", "request.json", "task.json"]) {
    try {
      const value = JSON.parse(await readFile(path.join(dataDir, "tasks", taskId, name), "utf8"));
      const url = String(value.product?.productUrl || value.request?.product?.productUrl || "");
      if (/^https:\/\/tk\.zhenghedata\.com\/product\/search\/detail\?id=/i.test(url)) return url;
    } catch { /* inspect the next task artifact */ }
  }
  return "";
}

async function acquireFromZhenghe(video, progress) {
  const productUrl = await zhengheProductUrlFor(video);
  if (!productUrl) return null;
  await mkdir(zhengheProfileDir, { recursive: true });
  let ready = await fetch(`${zhengheBrowserEndpoint}/json/version`, { signal: AbortSignal.timeout(1_500) }).then(r => r.ok).catch(() => false);
  if (!ready) {
    const chrome = await browserExecutable();
    const child = spawn(chrome, [`--remote-debugging-port=${zhengheBrowserPort}`, `--user-data-dir=${zhengheProfileDir}`, "--remote-allow-origins=*", "--no-first-run", "--no-default-browser-check", "about:blank"], { detached: true, stdio: "ignore" });
    child.unref();
    for (let index = 0; index < 50 && !ready; index += 1) {
      await sleep(400);
      ready = await fetch(`${zhengheBrowserEndpoint}/json/version`, { signal: AbortSignal.timeout(1_500) }).then(r => r.ok).catch(() => false);
    }
  }
  if (!ready) return null;
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(zhengheBrowserEndpoint);
  const context = browser.contexts()[0];
  const page = context.pages()[0] || await context.newPage();
  const destination = path.join(geminiAssetsDir, `${videoIdOf(video)}.${Date.now()}.zhenghe-temp.mp4`);
  try {
    await progress("fetching_video", "正在优先通过郑和数据【下载视频】取得真实媒体文件。", { percent: 18 });
    await page.goto(productUrl, { waitUntil: "domcontentloaded", timeout: 45_000 });
    if (await page.getByText("注册 / 登录", { exact: false }).isVisible().catch(() => false)) return null;
    await page.getByText("关联视频", { exact: true }).first().click().catch(() => {});
    await page.waitForTimeout(1_500);
    const id = videoIdOf(video);
    let row = page.locator("tr.ant-table-row").filter({ has: page.locator(`a[href*="${id}"]`) }).first();
    if (!await row.count()) {
      const title = String(video.title || "").trim().slice(0, 36);
      if (title) row = page.locator("tr.ant-table-row").filter({ hasText: title }).first();
    }
    if (!await row.count()) return null;
    const trigger = row.locator('button:has-text("下载"), [title*="下载"], .anticon-download').last();
    if (!await trigger.count()) return null;
    const downloadPromise = page.waitForEvent("download", { timeout: 45_000 }).catch(() => null);
    await trigger.click();
    const download = await downloadPromise;
    if (!download) return null;
    await download.saveAs(destination);
    const info = await stat(destination);
    if (info.size < 100_000) { await unlink(destination).catch(() => {}); return null; }
    return { file: destination, sizeBytes: info.size, temporary: true, source: "zhenghe-download" };
  } catch {
    await unlink(destination).catch(() => {});
    return null;
  } finally {
    await browser.close().catch(() => {});
  }
}

async function acquireVideoAsset(video, progress) {
  const zhenghe = await acquireFromZhenghe(video, progress);
  if (zhenghe) return zhenghe;
  const existing = await existingAssetFor(video);
  if (existing) return existing;
  const videoId = videoIdOf(video);
  const file = path.join(geminiAssetsDir, `${videoId}.${Date.now()}.analysis-temp.mp4`);
  const session = await connectMediaBrowser();
  try {
    const sizeBytes = await captureTikTokVideo(session.context, session.page, video, file, progress);
    return { file, sizeBytes, temporary: true };
  } finally {
    await session.browser.close().catch(() => {});
  }
}

function fileState(file) {
  return String(file?.state?.name || file?.state || "").toUpperCase();
}

async function waitForUploadedFile(client, uploaded, progress) {
  const deadline = Date.now() + Math.max(120_000, Number(process.env.COMPETITOR_GEMINI_FILE_TIMEOUT_MS) || 10 * 60_000);
  let current = uploaded;
  while (Date.now() < deadline) {
    const state = fileState(current);
    if (!state || state === "ACTIVE") return current;
    if (state === "FAILED") throw new Error("Gemini API 视频文件处理失败");
    await progress("uploading_video", "视频已上传，Gemini API 正在处理媒体文件。", { percent: 50 });
    await sleep(3_000);
    current = await client.files.get({ name: uploaded.name });
  }
  throw new Error("等待 Gemini API 处理视频文件超时");
}

function retryableGeminiError(error) {
  const status = Number(error?.status || error?.code || error?.response?.status || 0);
  return [408, 409, 429, 500, 502, 503, 504].includes(status) || /timeout|temporar|rate.?limit|overloaded|unavailable|ECONNRESET/i.test(String(error?.message || ""));
}

async function generateWithRetry(client, request, progress) {
  const attempts = Math.max(1, Math.min(5, Number(process.env.COMPETITOR_GEMINI_API_ATTEMPTS) || 3));
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try { return await client.models.generateContent(request); }
    catch (error) {
      lastError = error;
      if (attempt >= attempts || !retryableGeminiError(error)) throw error;
      const delay = Math.min(20_000, 2_000 * (2 ** (attempt - 1)));
      await progress("waiting_gemini", `Gemini API 暂时繁忙，${Math.round(delay / 1000)} 秒后进行第 ${attempt + 1} 次请求。`, { percent: 66 });
      await sleep(delay);
    }
  }
  throw lastError;
}

async function generateWithModelFallback(client, request, progress) {
  const models = [...new Set([request.model, "gemini-3-flash-preview", "gemini-flash-latest", "gemini-3.1-flash-lite"].filter(Boolean))];
  let lastError;
  for (let index = 0; index < models.length; index += 1) {
    const model = models[index];
    try {
      const response = await generateWithRetry(client, { ...request, model }, progress);
      return { response, model };
    } catch (error) {
      lastError = error;
      const obsolete = /no longer available|not found|is not supported|unsupported model|update your code to use a newer model/i.test(String(error?.message || ""));
      if ((!obsolete && !retryableGeminiError(error)) || index === models.length - 1) throw error;
      await progress("waiting_gemini", `模型 ${model} 当前不可用，自动切换到 ${models[index + 1]}。`, { percent: 62 });
    }
  }
  throw lastError;
}

export async function analyzeAssetWithGeminiApi(asset, video, progress = async () => {}, options = {}) {
  const apiKey = String(options.apiKey || geminiApiKey || "").trim();
  const model = String(options.model || geminiModel).trim();
  if (!apiKey) throw new Error("服务器未配置 GEMINI_API_KEY，不能启动 Gemini API 视频分析");
  const client = options.client || createGeminiRestClient({
    apiKey,
    timeout: Math.max(120_000, Number(process.env.COMPETITOR_GEMINI_API_TIMEOUT_MS) || 15 * 60_000),
  });
  let uploaded = null;
  try {
    await progress("uploading_video", "正在通过官方 Files API 上传真实视频，不再打开 Gemini 网页。", { percent: 42 });
    uploaded = await client.files.upload({
      file: asset.file,
      config: { mimeType: "video/mp4", displayName: `growth-video-${videoIdOf(video)}.mp4` },
    });
    const activeFile = await waitForUploadedFile(client, uploaded, progress);
    if (!activeFile?.uri || !activeFile?.mimeType) throw new Error("Gemini API 没有返回可分析的视频文件引用");
    const sections = [
      { key: "core", label: "镜头证据、节奏与脚本", schema: geminiVideoCoreJsonSchema, percent: 60 },
      { key: "strategy", label: "卖点、受众与爆款策略", schema: geminiVideoStrategyJsonSchema, percent: 72 },
      { key: "creative", label: "复刻方向与 Seedance 载荷", schema: geminiVideoCreativeJsonSchema, percent: 82 },
    ];
    let usedModel = model;
    let lastResponse = null;
    const combined = {};
    for (const section of sections) {
      await progress("waiting_gemini", `正在调用 ${usedModel} 分析${section.label}。`, { percent: section.percent });
      const generated = await generateWithModelFallback(client, {
        model: usedModel,
        contents: [{
          role: "user",
          parts: [
            { fileData: { fileUri: activeFile.uri, mimeType: activeFile.mimeType } },
            { text: buildGeminiVideoSectionPrompt(video, section.key) },
          ],
        }],
        config: {
          temperature: 0.2,
          maxOutputTokens: Math.max(8_192, Number(process.env.COMPETITOR_GEMINI_MAX_OUTPUT_TOKENS) || 24_576),
          responseMimeType: "application/json",
          responseJsonSchema: section.schema,
        },
      }, progress);
      usedModel = generated.model;
      lastResponse = generated.response;
      Object.assign(combined, extractGeminiAnalysisJson(generated.response.text));
    }
    return normalizeGeminiAnalysis(combined, video, {
      modelLabel: String(lastResponse?.modelVersion || usedModel),
      analyzedAt: new Date().toISOString(),
      sourceAsset: { fileName: path.basename(asset.file), sizeBytes: asset.sizeBytes, retained: !asset.temporary },
    });
  } catch (error) {
    throw sanitizeGeminiError(error, apiKey);
  } finally {
    if (uploaded?.name) await client.files.delete({ name: uploaded.name }).catch(() => {});
  }
}

export async function analyzeVideoWithGemini(job, progress = async () => {}) {
  const fixture = String(process.env.COMPETITOR_GEMINI_FIXTURE_PATH || "").trim();
  if (fixture) {
    const parsed = JSON.parse(await readFile(path.resolve(fixture), "utf8"));
    return normalizeGeminiAnalysis(parsed, job.video, { modelLabel: "Gemini API Fixture", analyzedAt: new Date().toISOString() });
  }
  if (!geminiApiKey) throw new Error("服务器未配置 GEMINI_API_KEY；请在竞品视频采集项目 .env 中添加后重启服务");
  let asset = null;
  try {
    asset = await acquireVideoAsset(job.video, progress);
    return await analyzeAssetWithGeminiApi(asset, job.video, progress);
  } finally {
    if (asset?.temporary && process.env.COMPETITOR_GEMINI_KEEP_TEMP !== "true") await unlink(asset.file).catch(() => {});
  }
}
