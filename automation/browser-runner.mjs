import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import XLSX from "xlsx";
import { dataDir, providers, rootDir } from "./config.mjs";
import { readJson, taskPath, writeJsonAtomic } from "./store.mjs";
import { zhengheBrowserAutomationLockDir, zhengheBrowserQueueTimeoutMs } from "./zhenghe-browser-lock.mjs";
import { snapshotOperation } from './snapshot-operation-timeout.mjs';

const browserPorts = {
  fastmoss: Math.max(1024, Number(process.env.COMPETITOR_FASTMOSS_BROWSER_PORT) || 9413),
  kalodata: 9412,
  zhenghe: Math.max(1024, Number(process.env.COMPETITOR_ZHENGHE_BROWSER_PORT) || 9413),
};
const profilesDir = path.join(dataDir, "legacy-browser-profiles");
const browserExecutables = [
  process.env.COMPETITOR_BROWSER_EXECUTABLE,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
].filter(Boolean);

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const processAlive = pid => { try { if (!Number.isInteger(pid) || pid < 1) return false; process.kill(pid, 0); return true; } catch { return false; } };

export function officialExportImportDir(taskId) {
  const id = String(taskId || "").trim();
  if (/^cvw_[a-z0-9_-]+$/i.test(id)) return path.join(taskPath(id), "imports");
  if (/^pm_[a-z0-9_-]+$/i.test(id)) return path.join(dataDir, "product-monitor-official-downloads", id, "imports");
  throw Object.assign(new Error("任务 ID 无效"), { status:400 });
}

export function officialExportAssetDir(taskId) {
  return path.join(path.dirname(officialExportImportDir(taskId)), "assets");
}

async function acquireCollectionBrowser(taskId, providerKey) {
  if (providerKey !== "fastmoss") return false;
  const deadline = Date.now() + zhengheBrowserQueueTimeoutMs();
  while (Date.now() < deadline) {
    try {
      await mkdir(zhengheBrowserAutomationLockDir);
      await writeJsonAtomic(path.join(zhengheBrowserAutomationLockDir, "owner.json"), {
        pid: process.pid, taskId, provider: providerKey, kind: "official-platform-export", acquiredAt: new Date().toISOString(),
      });
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = await readJson(path.join(zhengheBrowserAutomationLockDir, "owner.json"), {});
      if (!processAlive(Number(owner.pid))) {
        await rm(zhengheBrowserAutomationLockDir, { recursive: true, force: true });
        continue;
      }
      await sleep(2_000);
    }
  }
  throw new Error("等待专用采集浏览器空闲超时");
}

async function releaseCollectionBrowser(acquired) {
  if (!acquired) return;
  const owner = await readJson(path.join(zhengheBrowserAutomationLockDir, "owner.json"), {});
  if (Number(owner.pid) === process.pid && owner.kind === "official-platform-export") {
    await rm(zhengheBrowserAutomationLockDir, { recursive: true, force: true });
  }
}

async function probe(endpoint) {
  try {
    const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(1500) });
    return response.ok ? response.json() : null;
  } catch { return null; }
}

async function executable() {
  const { stat } = await import("node:fs/promises");
  for (const file of browserExecutables) {
    try { if ((await stat(file)).isFile()) return file; } catch { /* continue with the next browser candidate */ }
  }
  throw new Error("找不到 Google Chrome 或 Chromium");
}

async function ensureBrowser(providerKey) {
  const provider = providers[providerKey];
  if (!provider) throw new Error("未知数据源");
  const port = browserPorts[providerKey];
  const endpoint = `http://127.0.0.1:${port}`;
  const profileDir = providerKey === "fastmoss"
    ? path.join(dataDir, "script-browser-profiles", "zhenghe")
    : path.join(profilesDir, providerKey);
  await mkdir(profileDir, { recursive: true });
  let status = await probe(endpoint);
  if (!status) {
    const chrome = await executable();
    const child = spawn(chrome, [`--remote-debugging-port=${port}`, `--user-data-dir=${profileDir}`, "--remote-allow-origins=*", "--no-first-run", "--no-default-browser-check", "--new-window", provider.startUrl], { detached: true, stdio: "ignore" });
    child.unref();
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline && !status) { await sleep(350); status = await probe(endpoint); }
  }
  if (!status) throw new Error(`${provider.name} 专属浏览器启动失败`);
  return { provider, endpoint, profileDir, port };
}

async function connect(providerKey) {
  const browserInfo = await ensureBrowser(providerKey);
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(browserInfo.endpoint,{timeout:30_000});
  const context = browser.contexts()[0];
  if (!context) throw new Error("专属浏览器没有可用上下文");
  let page = context.pages().find((candidate) => {
    try { return new URL(candidate.url()).hostname.includes(new URL(browserInfo.provider.startUrl).hostname.replace(/^www\./, "")); } catch { return false; }
  });
  if (!page) page = await context.newPage();
  page.setDefaultTimeout(8000);
  return { ...browserInfo, browser, context, page };
}

export async function openProvider(providerKey) {
  const session = await connect(providerKey);
  try {
    if (!session.page.url().startsWith("http")) await session.page.goto(session.provider.startUrl, { waitUntil: "domcontentloaded" });
    await session.page.bringToFront();
    const pageText = await session.page.locator("body").innerText({ timeout: 5000 }).catch(() => "");
    const loginLikely = session.provider.loginSignals.some((signal) => pageText.toLowerCase().includes(signal.toLowerCase()));
    return { status: loginLikely ? "waiting_login" : "browser_open", url: session.page.url(), profileDir: session.profileDir, message: loginLikely ? `已打开 ${session.provider.name}，请在专属浏览器中完成登录` : `${session.provider.name} 专属浏览器已打开` };
  } finally { await session.browser.close().catch(() => {}); }
}

async function firstVisible(locator) {
  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) if (await locator.nth(index).isVisible().catch(() => false)) return locator.nth(index);
  return null;
}

async function firstInteractive(locator) {
  const count = await locator.count().catch(() => 0);
  for (let index = 0; index < count; index += 1) {
    const candidate=locator.nth(index);
    if (await candidate.isVisible().catch(() => false) && await candidate.isEnabled().catch(() => true)) return candidate;
  }
  return null;
}

async function clickText(page, candidates) {
  for (const text of candidates) {
    const locator = page.getByText(text, { exact: false });
    const target = await firstVisible(locator);
    if (target) { await target.click().catch(() => {}); await sleep(700); return text; }
  }
  return "";
}

async function fillSearch(page, provider, task) {
  const inputs = page.locator("input");
  const count = await inputs.count().catch(() => 0);
  const searchValue = task.product.productUrl || task.product.keywords?.[0] || task.product.name;
  for (let index = 0; index < count; index += 1) {
    const input = inputs.nth(index);
    if (!await input.isVisible().catch(() => false)) continue;
    const placeholder = String(await input.getAttribute("placeholder").catch(() => "") || "");
    if (provider.searchPlaceholders.some((candidate) => placeholder.toLowerCase().includes(candidate.toLowerCase()))) {
      await input.fill(searchValue);
      await input.press("Enter").catch(() => {});
      await sleep(1200);
      return { filled: true, placeholder, searchValue };
    }
  }
  return { filled: false, searchValue };
}

async function applyCommonFilters(page, task) {
  const applied = [];
  const selectCount = await page.locator("select").count().catch(() => 0);
  for (let index = 0; index < selectCount; index += 1) {
    const select = page.locator("select").nth(index);
    if (!await select.isVisible().catch(() => false)) continue;
    const contextText = String(await select.evaluate((element) => element.parentElement?.innerText || "").catch(() => "")).toLowerCase();
    const options = await select.locator("option").evaluateAll((nodes) => nodes.map((node) => ({ value: node.value, label: node.textContent || "" }))).catch(() => []);
    if (/country|market|region|国家|地区/.test(contextText)) {
      const target = options.find((option) => option.label.toLowerCase().includes(String(task.filters.market).toLowerCase()) || option.value.toLowerCase() === String(task.filters.market).toLowerCase());
      if (target) { await select.selectOption(target.value).catch(() => {}); applied.push(`市场=${task.filters.market}`); }
    } else if (/date|period|range|周期|时间/.test(contextText)) {
      const target = options.find((option) => option.label.includes(String(task.filters.days)) || option.value === String(task.filters.days));
      if (target) { await select.selectOption(target.value).catch(() => {}); applied.push(`周期=${task.filters.days}天`); }
    }
  }
  const numericRules = [
    { names: ["views", "播放"], value: task.filters.minViews, label: "最低播放" },
    { names: ["orders", "sales", "订单", "销量"], value: task.filters.minOrders, label: "最低订单" },
    { names: ["gmv", "revenue", "销售额", "成交额"], value: task.filters.minGmv, label: "最低GMV" },
  ];
  const inputCount = await page.locator('input[type="number"], input[inputmode="numeric"]').count().catch(() => 0);
  for (let index = 0; index < inputCount; index += 1) {
    const input = page.locator('input[type="number"], input[inputmode="numeric"]').nth(index);
    if (!await input.isVisible().catch(() => false)) continue;
    const contextText = String(await input.evaluate((element) => `${element.getAttribute("placeholder") || ""} ${element.parentElement?.innerText || ""}`).catch(() => "")).toLowerCase();
    const rule = numericRules.find((candidate) => candidate.value > 0 && candidate.names.some((name) => contextText.includes(name)));
    if (rule) { await input.fill(String(rule.value)).catch(() => {}); applied.push(`${rule.label}=${rule.value}`); }
  }
  return [...new Set(applied)];
}

async function tryExport(page, task, providerKey) {
  const exportTexts = ["导出数据", "导出列表", "导出CSV", "Export data", "Export CSV", "Download CSV"];
  for (const label of exportTexts) {
    const target = await firstVisible(page.getByText(label, { exact: false }));
    if (!target) continue;
    const downloadPromise = page.waitForEvent("download", { timeout: 12_000 }).catch(() => null);
    await target.click().catch(() => {});
    let download = await downloadPromise;
    if (!download) {
      const confirm = await firstVisible(page.getByText(/确认导出|立即导出|Confirm export|Export now/i));
      if (confirm) {
        const confirmedDownload = page.waitForEvent("download", { timeout: 12_000 }).catch(() => null);
        await confirm.click().catch(() => {});
        download = await confirmedDownload;
      }
    }
    if (!download) continue;
    const fileName = path.basename(download.suggestedFilename() || `${providerKey}-export.csv`).replace(/[^\p{L}\p{N}._-]+/gu, "_");
    if (!/\.(xlsx|xls|csv|json)$/i.test(fileName)) throw new Error(`${providers[providerKey]?.name || providerKey} 官方导出返回了不支持的文件：${fileName}`);
    const destination = path.join(taskPath(task.id), "imports", `${Date.now()}_${providerKey}_${fileName}`);
    await download.saveAs(destination);
    return { downloadPath: destination, fileName, exportedAt: new Date().toISOString(), sourceUrl: page.url(), officialExportButton: label };
  }
  return null;
}

const fastmossMarketLabels = {
  GLOBAL: "全部",
  US: "美国",
  ID: "印度尼西亚",
  UK: "英国",
  PH: "菲律宾",
  TH: "泰国",
  MY: "马来西亚",
  VN: "越南",
  SG: "新加坡",
  MX: "墨西哥",
  BR: "巴西",
  JP: "日本",
  DE: "德国",
  FR: "法国",
  IT: "意大利",
  ES: "西班牙",
  AT: "奥地利",
  BE: "比利时",
  AU: "澳大利亚",
  GB: "英国",
  AE: "阿联酋",
  SA: "沙特阿拉伯",
};

const FASTMOSS_FILTER_POPUP_SELECTOR = [
  '[role="listbox"]:visible',
  '[role="menu"]:visible',
  '.ant-select-dropdown:visible',
  '.ant-dropdown:visible',
  '.ant-cascader-menus:visible',
  '.el-select-dropdown:visible',
  '[class*="popover"]:visible',
].join(",");
const compactFastmossText = value => String(value || "").replace(/\s+/g, "").replace(/[：:]/g, "").toLowerCase();
const uniqueFastmossLabels = values => [...new Set(values.map(value => String(value || "").trim()).filter(Boolean))];
const fastmossLabelMatches = (actual, labels, allowContains = false) => {
  const value = compactFastmossText(actual);
  return Boolean(value) && labels.some(label => {
    const wanted = compactFastmossText(label);
    return value === wanted || (allowContains && wanted && (value.includes(wanted) || wanted.includes(value)));
  });
};

export function fastmossProductFilterContract(task = {}) {
  const marketCode = String(task.filters?.market || "GLOBAL").trim().toUpperCase();
  const marketLabel = fastmossMarketLabels[marketCode] || String(task.filters?.market || "").trim();
  if (!marketLabel) throw new Error("FastMoss 目标市场为空，未执行导出");
  const rawCategory = String(task.filters?.category || "ALL").trim();
  const allCategories = !rawCategory || /^(?:all|全部|全部类目)$/i.test(rawCategory);
  const rawPeriod = String(task.filters?.searchPeriod || task.filters?.period || task.filters?.days || "recent7").trim().toLowerCase();
  if (!new Set(["recent7", "last7", "7", "7d", "近7天"]).has(rawPeriod)) throw new Error("FastMoss 商品监控只允许近7天官方商品表，未执行导出");
  const rawSort = String(task.filters?.sortBy || "orders").trim().toLowerCase();
  if (!new Set(["orders", "sales", "sales7d", "day7_sold_count_show", "销量"]).has(rawSort)) throw new Error("FastMoss 商品监控只允许按近7天销量降序，未执行导出");
  return {
    marketCode,
    marketLabel,
    marketAliases:marketCode === "GLOBAL" ? ["全球", "全部"] : [marketLabel, marketCode],
    categoryLabel:allCategories ? "全部类目" : rawCategory,
    categoryAliases:allCategories ? ["全部类目", "全部"] : [rawCategory],
    allCategories,
    periodLabel:"近7天",
    sortField:"day7_sold_count_show",
    sortOrder:"2,2",
  };
}

export function fastmossDay7SalesDescendingFromUrl(value) {
  try {
    const url = new URL(value);
    const field = String(url.searchParams.get("field") || "").trim();
    const order = String(url.searchParams.get("order") || "").replace(/\s+/g, "");
    return field === "day7_sold_count_show" && order === "2,2";
  } catch { return false; }
}

function imageExtension(mime = "", source = "") {
  if (mime === "image/png") return "png";
  if (mime === "image/webp") return "webp";
  try {
    const extension = path.extname(new URL(source).pathname).toLowerCase();
    if ([".jpg", ".jpeg", ".png", ".webp"].includes(extension)) return extension === ".jpeg" ? "jpg" : extension.slice(1);
  } catch { /* data URL */ }
  return "jpg";
}

async function materializeFastmossImage(task) {
  const source = String(task.product?.imageUrl || "").trim();
  if (!source) throw new Error("FastMoss 图搜同款需要商品图片");
  let bytes;
  let mime = "";
  if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(source)) {
    const match = source.match(/^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/i);
    mime = String(match?.[1] || "").toLowerCase();
    bytes = Buffer.from(match?.[2] || "", "base64");
  } else {
    const imageUrl = new URL(source);
    if (!/^https?:$/.test(imageUrl.protocol) || imageUrl.username || imageUrl.password) throw new Error("商品图片地址不合法");
    const response = await fetch(imageUrl, { redirect:"follow", signal:AbortSignal.timeout(25_000) });
    if (!response.ok) throw new Error(`下载商品图片失败（${response.status}）`);
    mime = String(response.headers.get("content-type") || "").split(";")[0].toLowerCase();
    bytes = Buffer.from(await response.arrayBuffer());
  }
  if (!bytes?.length) throw new Error("商品图片为空，无法执行 FastMoss 图搜同款");
  if (bytes.length > 12 * 1024 * 1024) throw new Error("商品图片超过 12MB，无法执行 FastMoss 图搜同款");
  const assetsDir = officialExportAssetDir(task.id);
  await mkdir(assetsDir, { recursive:true });
  const filePath = path.join(assetsDir, `fastmoss-image-search-input.${imageExtension(mime, source)}`);
  await writeFile(filePath, bytes);
  return filePath;
}

const FASTMOSS_UPLOAD_SCOPE_SELECTOR='[role="dialog"]:visible,.ant-modal:visible,.el-dialog:visible,[class*="image-search"]:visible,[class*="imageSearch"]:visible';

async function fastmossGlobalFileInputCounts(page){
  return {
    image:await page.locator('input[type="file"][accept*="image"]').count().catch(()=>0),
    any:await page.locator('input[type="file"]').count().catch(()=>0),
  };
}

async function fastmossScopeAroundInput(fileInput){
  const scope=fileInput.locator(`xpath=ancestor::*[
    not(self::html) and not(self::body) and
    .//button[normalize-space()="搜索" or normalize-space()="开始搜索" or normalize-space()="搜索同款" or normalize-space()="识图搜索" or normalize-space()="确认搜索" or normalize-space()="立即搜索"]
  ][1]`);
  return await firstVisible(scope);
}

async function fastmossUploadScope(page,{allowPageFallback=false,baselineGlobalInputs={image:0,any:0}}={}) {
  const containers=page.locator(FASTMOSS_UPLOAD_SCOPE_SELECTOR);
  const count=await containers.count().catch(()=>0);
  for(let index=0;index<count;index+=1){
    const scope=containers.nth(index);
    const fileInput=scope.locator('input[type="file"][accept*="image"],input[type="file"]').last();
    if(await fileInput.count().catch(()=>0))return {scope,fileInput};
  }
  if(!allowPageFallback)return null;
  const preferredList=page.locator('input[type="file"][accept*="image"]');
  const preferredCount=await preferredList.count().catch(()=>0);
  const preferred=preferredList.last();
  if(preferredCount>baselineGlobalInputs.image||preferredCount&&await preferred.isVisible().catch(()=>false)){
    const scope=await fastmossScopeAroundInput(preferred);
    if(scope)return {scope,fileInput:preferred};
  }
  const fallbackList=page.locator('input[type="file"]');
  const fallbackCount=await fallbackList.count().catch(()=>0);
  const fallback=fallbackList.last();
  if(fallbackCount>baselineGlobalInputs.any||fallbackCount&&await fallback.isVisible().catch(()=>false)){
    const scope=await fastmossScopeAroundInput(fallback);
    if(scope)return {scope,fileInput:fallback};
  }
  return null;
}

async function fastmossImageSearchTrigger(page){
  return await firstInteractive(page.getByRole("button",{name:"图搜同款",exact:true}))
    ||await firstInteractive(page.getByText("图搜同款",{exact:true}))
    ||await firstInteractive(page.locator('[aria-label*="图搜同款"],[title*="图搜同款"]'));
}

export async function openFastMossImageSearchPanel(page,{timeoutMs=10_000}={}){
  const openPanel=await fastmossUploadScope(page);
  if(openPanel)return {...openPanel,triggerClicked:false};
  // FastMoss 页面可能预置隐藏的 file input；记录点击前数量，避免把旧隐藏输入误判为已打开的识图面板。
  const baselineGlobalInputs=await fastmossGlobalFileInputCounts(page);
  const trigger=await fastmossImageSearchTrigger(page);
  if(!trigger)throw new Error("FastMoss 商品搜索页未找到可用的“图搜同款”入口");
  await trigger.click();
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    const panel=await fastmossUploadScope(page,{allowPageFallback:true,baselineGlobalInputs});
    if(panel)return {...panel,triggerClicked:true};
    await sleep(100);
  }
  throw new Error("已点击 FastMoss“图搜同款”，但识图上传面板未加载完成");
}

async function fastmossSearchSubmit(scope){
  return await firstInteractive(scope.getByRole("button",{name:"搜索",exact:true}))
    ||await firstInteractive(scope.getByRole("button",{name:/开始搜索|搜索同款|识图搜索|确认搜索|立即搜索/}))
    ||await firstInteractive(scope.locator('button[type="submit"]'))
    ||await firstInteractive(scope.getByText(/^(?:开始搜索|搜索同款|识图搜索|确认搜索|立即搜索)$/, {exact:false}));
}

export async function submitFastMossImageSearch(scope,{timeoutMs=12_000}={}){
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    const submit=await fastmossSearchSubmit(scope);
    if(submit){
      await submit.click();
      return {searchClicks:1};
    }
    await sleep(100);
  }
  throw new Error("FastMoss 图片已上传，但识图面板内的“搜索”按钮不可用");
}

async function fastmossResultState(page){
  return {url:page.url(),rows:await page.locator("table tbody tr").count().catch(()=>0)};
}

async function waitForFastmossResults(page,{baseline=null}={}) {
  const deadline = Date.now() + 60_000;
  let stableCount = 0;
  let previousRows = -1;
  let transitionObserved=!baseline;
  while (Date.now() < deadline) {
    const loading = await page.locator('.ant-spin-spinning,[class*="loading"]').evaluateAll(nodes=>nodes.filter(node=>{
      const style=getComputedStyle(node),rect=node.getBoundingClientRect();
      return style.visibility!=="hidden"&&style.display!=="none"&&rect.width>0&&rect.height>0;
    }).length).catch(() => 0);
    const rows = await page.locator("table tbody tr").count().catch(() => 0);
    const exportButton = await fastmossOfficialExportButton(page);
    if(baseline&&(loading>0||page.url()!==baseline.url||rows!==baseline.rows||baseline.rows===0&&rows>0))transitionObserved=true;
    stableCount = transitionObserved&&rows > 0 && rows === previousRows && !loading && exportButton ? stableCount + 1 : 0;
    if (stableCount >= 3) return rows;
    previousRows = rows;
    await sleep(500);
  }
  throw new Error("FastMoss 识图筛选结果未在 60 秒内稳定加载，未执行导出");
}

const fastmossFilterLabelPattern = names => new RegExp(`^(?:${names.map(name=>String(name).replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("|")})(?:\\s*[:：])?$`,"i");

async function fastmossLocatorText(locator) {
  return String(await locator.innerText().catch(async()=>await locator.textContent().catch(()=>""))||"").trim();
}

async function fastmossLocatorSelected(locator) {
  return locator.evaluate(element=>{
    for(let node=element,depth=0;node&&depth<4;node=node.parentElement,depth+=1){
      const aria=["aria-selected","aria-pressed","aria-checked","aria-current"].some(name=>["true","page"].includes(String(node.getAttribute(name)||"").toLowerCase()));
      const state=String(node.getAttribute("data-state")||"").toLowerCase();
      const classes=String(node.className||"");
      if(aria||["active","selected","checked"].includes(state)||/(?:^|[-_\s])(?:active|selected|checked|current)(?:$|[-_\s])/i.test(classes))return true;
    }
    return false;
  }).catch(()=>false);
}

async function fastmossLoadingCount(page) {
  return page.locator('.ant-spin-spinning,[class*="loading"]').evaluateAll(nodes=>nodes.filter(node=>{
    const style=getComputedStyle(node),rect=node.getBoundingClientRect();
    return style.visibility!=="hidden"&&style.display!=="none"&&rect.width>0&&rect.height>0;
  }).length).catch(()=>0);
}

async function fastmossNativeFilterSelect(page, controlNames) {
  const selects=page.locator("select"),count=await selects.count().catch(()=>0);
  for(let index=0;index<count;index+=1){
    const select=selects.nth(index);
    if(!await select.isVisible().catch(()=>false))continue;
    const context=String(await select.evaluate(element=>`${element.getAttribute("aria-label")||""} ${element.parentElement?.innerText||""}`).catch(()=>""));
    if(controlNames.some(name=>compactFastmossText(context).includes(compactFastmossText(name))))return select;
  }
  return null;
}

async function fastmossFilterControl(page, descriptor) {
  const nativeSelect=await fastmossNativeFilterSelect(page,descriptor.controlNames);
  if(nativeSelect)return nativeSelect;
  const accessiblePattern=fastmossFilterLabelPattern(descriptor.controlNames);
  const roleCandidates=[
    page.getByRole("combobox",{name:accessiblePattern}),
    page.getByRole("button",{name:accessiblePattern}),
  ];
  for(const locator of roleCandidates){
    const target=await firstInteractive(locator);
    if(target)return target;
  }
  const label=await firstVisible(page.getByText(accessiblePattern,{exact:true}));
  if(!label)return null;
  const ancestors=label.locator('xpath=ancestor-or-self::*[self::button or @role="combobox" or @aria-haspopup="listbox" or @aria-haspopup="menu"][1]');
  const ancestor=await firstInteractive(ancestors);
  if(ancestor)return ancestor;
  const nested=label.locator('xpath=parent::*//*[self::button or @role="combobox" or @aria-haspopup="listbox" or @aria-haspopup="menu"]');
  const nestedControl=await firstInteractive(nested);
  if(nestedControl)return nestedControl;
  const following=label.locator('xpath=following::*[self::button or @role="combobox" or @aria-haspopup="listbox" or @aria-haspopup="menu"][1]');
  return await firstInteractive(following)||label;
}

async function fastmossPopupScopes(page) {
  const scopes=[],popups=page.locator(FASTMOSS_FILTER_POPUP_SELECTOR),count=await popups.count().catch(()=>0);
  for(let index=count-1;index>=0;index-=1){
    const popup=popups.nth(index);
    if(await popup.isVisible().catch(()=>false))scopes.push(popup);
  }
  return scopes;
}

async function fastmossOptionInScope(scope, aliases, allowContains) {
  for(const label of aliases){
    for(const locator of [
      scope.getByRole("option",{name:label,exact:true}),
      scope.getByRole("menuitem",{name:label,exact:true}),
      scope.getByText(label,{exact:true}),
    ]){
      const option=await firstInteractive(locator);
      if(option)return option;
    }
  }
  if(allowContains){
    for(const label of aliases){
      const option=await firstInteractive(scope.getByText(label,{exact:false}));
      if(option)return option;
    }
  }
  return null;
}

async function fastmossFilterOption(page, aliases, allowContains=false,{timeoutMs=2_500}={}) {
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    for(const scope of await fastmossPopupScopes(page)){
      const option=await fastmossOptionInScope(scope,aliases,allowContains);
      if(option)return option;
    }
    for(const label of aliases){
      for(const role of ["option","menuitem","radio"]){
        const option=await firstInteractive(page.getByRole(role,{name:label,exact:true}));
        if(option)return option;
      }
    }
    await sleep(100);
  }
  return null;
}

function fastmossUrlFilterMatch(urlValue,descriptor,aliases) {
  try{
    const entries=[...new URL(urlValue).searchParams.entries()];
    const relevant=entries.filter(([key])=>descriptor.urlKeyPattern.test(key)).map(([,value])=>value);
    if(!relevant.length)return null;
    return relevant.some(value=>fastmossLabelMatches(value,[...aliases,...(descriptor.urlAliases||[])],true));
  }catch{return null;}
}

async function fastmossSelectionMatches(page,descriptor,aliases,{selectedOption=null,allowContains=false}={}) {
  if(selectedOption&&await fastmossLocatorSelected(selectedOption))return true;
  const select=await fastmossNativeFilterSelect(page,descriptor.controlNames);
  if(select){
    const selected=String(await select.locator("option:checked").textContent().catch(()=>""));
    if(fastmossLabelMatches(selected,aliases,allowContains))return true;
  }
  const control=await fastmossFilterControl(page,descriptor);
  if(control&&fastmossLabelMatches(await fastmossLocatorText(control),aliases,allowContains))return true;
  return fastmossUrlFilterMatch(page.url(),descriptor,aliases)===true;
}

async function waitForFastmossFilterVerification(page,descriptor,aliases,options={}) {
  const deadline=Date.now()+(options.timeoutMs||12_000);
  let previousRows=-1,stableCount=0;
  while(Date.now()<deadline){
    const rows=await page.locator("table tbody tr").count().catch(()=>0);
    const loading=await fastmossLoadingCount(page);
    stableCount=rows>0&&rows===previousRows&&!loading?stableCount+1:0;
    if(stableCount>=2&&await fastmossSelectionMatches(page,descriptor,aliases,options))return {rows};
    previousRows=rows;
    await sleep(250);
  }
  throw new Error(`FastMoss 未确认${descriptor.failureLabel}最终选中值，未执行导出`);
}

async function selectAndVerifyFastmossFilter(page,descriptor,aliases,{allowContains=false}={}) {
  const control=await fastmossFilterControl(page,descriptor);
  if(!control)throw new Error(`FastMoss 页面未找到${descriptor.failureLabel}筛选，未执行导出`);
  const tagName=String(await control.evaluate(element=>element.tagName||"").catch(()=>"")).toLowerCase();
  let selectedOption=null,resolvedLabel="";
  if(tagName==="select"){
    const options=await control.locator("option").evaluateAll(nodes=>nodes.map(node=>({label:String(node.textContent||"").trim(),value:node.value}))).catch(()=>[]);
    const selected=options.find(option=>fastmossLabelMatches(option.label,aliases,allowContains));
    if(!selected)throw new Error(`FastMoss 页面未找到${descriptor.failureLabel}“${aliases[0]}”，未执行导出`);
    await control.selectOption(selected.value);
    resolvedLabel=selected.label;
  }else{
    await control.click();
    selectedOption=await fastmossFilterOption(page,aliases,allowContains);
    if(selectedOption){
      resolvedLabel=await fastmossLocatorText(selectedOption);
      if(!fastmossLabelMatches(resolvedLabel,aliases,allowContains))throw new Error(`FastMoss ${descriptor.failureLabel}候选与请求值不一致，未执行导出`);
      await selectedOption.click();
    }else{
      // 单选按钮/标签本身就是目标值时，点击已经完成重置；仍必须通过最终选中态和结果稳定性校验。
      resolvedLabel=await fastmossLocatorText(control);
      if(!fastmossLabelMatches(resolvedLabel,aliases,allowContains))throw new Error(`FastMoss 页面未找到${descriptor.failureLabel}“${aliases[0]}”，未执行导出`);
      selectedOption=control;
    }
  }
  const verifiedAliases=uniqueFastmossLabels([resolvedLabel,...aliases]);
  await waitForFastmossFilterVerification(page,descriptor,verifiedAliases,{selectedOption,allowContains});
  return resolvedLabel||aliases[0];
}

async function ensureFastmossNear7Period(page) {
  const descriptor={
    controlNames:["时间范围","时间周期","数据周期","周期"],
    failureLabel:"周期",
    urlKeyPattern:/^(?:period|date|date_range|range|days)$/i,
    urlAliases:["recent7","last7","7","7d"],
  };
  const control=await fastmossFilterControl(page,descriptor);
  if(control){
    await selectAndVerifyFastmossFilter(page,descriptor,["近7天"]);
    return "近7天";
  }
  const direct=await firstInteractive(page.getByRole("tab",{name:"近7天",exact:true}))
    ||await firstInteractive(page.getByRole("button",{name:"近7天",exact:true}))
    ||await firstInteractive(page.getByRole("radio",{name:"近7天",exact:true}));
  if(direct){
    await direct.click();
    const header=await firstVisible(page.getByText("近7天销量",{exact:true}));
    if(!header)throw new Error("FastMoss 已设置近7天，但未出现对应销量结果列，未执行导出");
    await waitForFastmossFilterVerification(page,descriptor,["近7天"],{selectedOption:direct});
    return "近7天";
  }
  // 某些商品搜索结果没有独立周期控件；“近7天销量”是该页面唯一周期口径，必须由精确表头而不是日志确认。
  if(!await firstVisible(page.getByText("近7天销量",{exact:true})))throw new Error("FastMoss 页面未确认近7天数据口径，未执行导出");
  return "近7天";
}

async function ensureFastmossDay7SalesDescending(page) {
  const salesHeader=await firstVisible(page.getByText("近7天销量",{exact:true}));
  if(!salesHeader)throw new Error("FastMoss 页面未找到“近7天销量”排序列，未执行导出");
  // 即便持久浏览器遗留为降序，也重新点击并最多轮转三次，直至 URL 明确回到近7天销量降序。
  for(let attempt=0;attempt<3;attempt+=1){
    await salesHeader.click();
    await sleep(700);
    if(fastmossDay7SalesDescendingFromUrl(page.url()))return "近7天销量降序";
  }
  throw new Error("FastMoss 未确认进入近7天销量降序，未执行导出");
}

export async function applyFastmossProductFilters(page,task) {
  const expected=fastmossProductFilterContract(task),applied=[];
  const marketDescriptor={
    controlNames:["国家/地区","国家","市场"],
    failureLabel:"目标市场",
    urlKeyPattern:/^(?:country|country_code|region|region_code|market|market_code|area)$/i,
    urlAliases:[expected.marketCode,expected.marketLabel,expected.marketCode==="GLOBAL"?"all":""],
  };
  const categoryDescriptor={
    controlNames:["商品类目","类目"],
    failureLabel:"识图类目",
    urlKeyPattern:/^(?:category|category_id|category_name|product_category)$/i,
    urlAliases:expected.allCategories?["all","0"]:[],
  };
  const market=await selectAndVerifyFastmossFilter(page,marketDescriptor,expected.marketAliases);
  applied.push(`目标市场=${expected.marketCode==="GLOBAL"?"全球":market}`);
  const category=await selectAndVerifyFastmossFilter(page,categoryDescriptor,expected.categoryAliases,{allowContains:!expected.allCategories});
  applied.push(`识图类目=${expected.allCategories?"全部类目":category}`);
  await ensureFastmossNear7Period(page);
  applied.push("周期=近7天");
  await ensureFastmossDay7SalesDescending(page);
  applied.push("排序=近7天销量降序");
  return applied;
}

function isFastMossOfficialPage(url){
  try{
    const hostname=new URL(url).hostname.toLowerCase();
    return hostname==="fastmoss.com"||hostname.endsWith(".fastmoss.com");
  }catch{return false;}
}

async function fastmossOfficialExportButton(page){
  return await firstInteractive(page.getByRole("button",{name:"数据导出",exact:true}))
    ||await firstInteractive(page.getByText("数据导出",{exact:true}));
}

async function waitForFastmossExportConfirm(page,timeoutMs,shouldStop=()=>false){
  const deadline=Date.now()+timeoutMs;
  while(Date.now()<deadline){
    if(shouldStop())return null;
    const confirm=await firstInteractive(page.getByRole("button",{name:/^(?:确认导出|立即导出|导出全部|确认下载)$/}))
      ||await firstInteractive(page.getByText(/^(?:确认导出|立即导出|导出全部|确认下载)$/,{exact:false}));
    if(confirm)return confirm;
    await sleep(100);
  }
  return null;
}

export function assertFastMossOfficialWorkbookName(fileName){
  const safeName=path.basename(String(fileName||"")).replace(/[^\p{L}\p{N}._-]+/gu,"_");
  if(!safeName||!/\.xlsx?$/i.test(safeName))throw new Error(`FastMoss 官方商品总表只接受 XLSX/XLS 文件：${safeName||"文件名缺失"}`);
  return safeName;
}

export async function verifyFastMossOfficialWorkbook(filePath){
  const buffer=await readFile(filePath);
  if(!buffer.length)throw new Error("FastMoss 官方商品总表为空文件");
  const isZip=buffer.length>=4&&buffer[0]===0x50&&buffer[1]===0x4b&&[0x03,0x05,0x07].includes(buffer[2]);
  const oleHeader=[0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1];
  const isOle=buffer.length>=oleHeader.length&&oleHeader.every((value,index)=>buffer[index]===value);
  if(!isZip&&!isOle)throw new Error("FastMoss 官方商品总表不是 XLSX/XLS 二进制工作簿");
  try{
    const workbook=XLSX.read(buffer,{type:"buffer",cellDates:true});
    if(!workbook.SheetNames.length)throw new Error("没有工作表");
  }catch(error){
    throw new Error(`FastMoss 官方商品总表不是可解析的 XLSX/XLS：${error.message}`);
  }
  return {bytes:buffer.length};
}

export async function fastmossOfficialExportOnce(page, task,{importDir,nowFn=Date.now,downloadTimeoutMs=25_000,confirmTimeoutMs=4_000}={}) {
  const sourceUrl=page.url();
  if(!isFastMossOfficialPage(sourceUrl))throw new Error("当前页面不是 FastMoss 官网，已停止导出");
  const button = await fastmossOfficialExportButton(page);
  if (!button) throw new Error("FastMoss 页面未找到官方“数据导出”按钮");
  // 同一次调用只注册一个下载事件并只点击一次官网“数据导出”；确认弹窗不再次点击导出入口。
  let downloadSettled=false;
  const downloadPromise = page.waitForEvent("download", { timeout:downloadTimeoutMs }).catch(() => null).then(download=>{downloadSettled=true;return download;});
  await button.click();
  const firstOutcome=await Promise.race([
    downloadPromise.then(download=>({download})),
    waitForFastmossExportConfirm(page,confirmTimeoutMs,()=>downloadSettled).then(confirm=>({confirm})),
  ]);
  let download=firstOutcome.download||null;
  if(!download&&firstOutcome.confirm){
    const confirm=firstOutcome.confirm;
    await confirm.click();
    download=await downloadPromise;
  }else if(!download){
    download=await downloadPromise;
  }
  if (!download) throw new Error("FastMoss 官方导出没有返回下载文件；未使用页面数据补位");
  const downloadFailure=typeof download.failure==="function"?await download.failure():null;
  if(downloadFailure)throw new Error(`FastMoss 官方导出下载失败：${downloadFailure}`);
  const fileName=assertFastMossOfficialWorkbookName(download.suggestedFilename());
  const destination = path.join(importDir||officialExportImportDir(task.id), `${nowFn()}_fastmoss_${fileName}`);
  await mkdir(path.dirname(destination), { recursive:true });
  await download.saveAs(destination);
  try{await verifyFastMossOfficialWorkbook(destination);}catch(error){await rm(destination,{force:true});throw error;}
  return { downloadPath:destination, fileName, exportedAt:new Date().toISOString(), sourceUrl, officialExportButton:"数据导出", officialExportClicks:1 };
}

export async function runFastMossProductMonitorExport(task) {
  const acquired = await acquireCollectionBrowser(task.id, "fastmoss");
  let session;
  try {
    session = await connect("fastmoss");
    const { page, provider } = session;
    await page.bringToFront();
    // 每个任务都重新进入官方搜索页，清除上一个失败任务遗留的识图弹层、图片和筛选状态。
    await page.goto("https://www.fastmoss.com/zh/e-commerce/search", { waitUntil:"domcontentloaded" });
    const pageText = await page.locator("body").innerText({ timeout:6_000 }).catch(() => "");
    const hasPassword = await page.locator('input[type="password"]').isVisible().catch(() => false);
    if (hasPassword || /扫码登录|请输入密码|sign in to|log in to/i.test(pageText)) throw new Error(`请先在 ${provider.name} 专用浏览器完成登录`);
    const imagePath = await materializeFastmossImage(task);
    const {scope:uploadRoot,fileInput}=await openFastMossImageSearchPanel(page);
    await fileInput.waitFor({ state:"attached", timeout:10_000 });
    await fileInput.setInputFiles(imagePath);
    const searchBaseline=await fastmossResultState(page);
    await submitFastMossImageSearch(uploadRoot);
    await waitForFastmossResults(page,{baseline:searchBaseline});
    const appliedFilters = await applyFastmossProductFilters(page, task);
    // 筛选函数已经校验“近 7 天销量降序”的 URL 状态；这里只等待结果稳定，避免默认排序相同时误判为未发生跳转。
    await waitForFastmossResults(page);
    const exported = await fastmossOfficialExportOnce(page, task);
    return { status:"downloaded", phase:"importing", ...exported, appliedFilters, source:"FastMoss 官网", sourceType:"fastmoss_product_search_workbook", collectionMode:"fastmoss_workbook_export", isComplete:true, message:`FastMoss 识图筛选商品总表已通过官网单次导出：${exported.fileName}` };
  } finally {
    await releaseCollectionBrowser(acquired);
  }
}

const FASTMOSS_LIGHTWEIGHT_SNAPSHOT_SCHEMA="fastmoss-selected-object-snapshot.v1";
const FASTMOSS_LIGHTWEIGHT_SOURCE_TYPE="fastmoss_selected_object_snapshot";
const FASTMOSS_LIGHTWEIGHT_COLLECTION_MODE="fastmoss_lightweight_snapshot";

const FASTMOSS_VISIBLE_METRIC_SPECS=Object.freeze({
  shop:Object.freeze({
    sales:Object.freeze({aliases:["总销量"],position:"before"}),
    gmvValue:Object.freeze({aliases:["总销售额"],position:"before"}),
    productCount:Object.freeze({aliases:["在售商品数"],position:"before"}),
    relatedVideos:Object.freeze({aliases:["带货视频数"],position:"before"}),
    relatedCreators:Object.freeze({aliases:["带货达人数"],position:"before"}),
    relatedLives:Object.freeze({aliases:["带货直播数"],position:"before"}),
  }),
  product:Object.freeze({
    priceValue:Object.freeze({aliases:["价格：","价格"],position:"after"}),
    totalSales:Object.freeze({aliases:["总销量"],position:"before"}),
    gmvValue:Object.freeze({aliases:["总GMV"],position:"before"}),
    relatedVideos:Object.freeze({aliases:["视频数量"],position:"before"}),
    relatedCreators:Object.freeze({aliases:["带货达人数"],position:"before"}),
    relatedLives:Object.freeze({aliases:["带货直播数"],position:"before"}),
    reviewCount:Object.freeze({aliases:["评论数：","评论数"],position:"after"}),
  }),
});

const FASTMOSS_METRIC_TOKEN=/(?:MX\$|RM|Rp|R\$|S\$|US\$|[$€£₱₹฿₫¥₩])?\s*-?\d[\d,.]*(?:\.\d+)?\s*(?:亿|万|千|[kKmMwW])?/g;

function fastMossMetricToken(cardText,label,position){
  const value=String(cardText||"").replace(/\s+/g," ").trim(),needle=String(label||"").trim(),index=value.indexOf(needle);
  if(index<0||value.length>180)return "";
  const nearby=position==="after"?value.slice(index+needle.length,index+needle.length+64):value.slice(Math.max(0,index-64),index);
  const tokens=[...nearby.matchAll(FASTMOSS_METRIC_TOKEN)].map(match=>match[0].trim()).filter(Boolean);
  return position==="after"?(tokens[0]||""):(tokens.at(-1)||"");
}

export function extractFastMossVisibleMetricCards(cards=[],type="product"){
  const specs=FASTMOSS_VISIBLE_METRIC_SPECS[type]||FASTMOSS_VISIBLE_METRIC_SPECS.product;
  const metrics={},rawMetrics={},evidence=[];
  for(const [field,spec] of Object.entries(specs)){
    let match=null;
    for(const alias of spec.aliases){
      const candidates=(Array.isArray(cards)?cards:[]).filter(card=>String(card?.label||"").trim()===alias);
      for(const card of candidates){
        const raw=fastMossMetricToken(card.text,alias,spec.position),metric=compactMetric(raw);
        if(metric===null)continue;
        match={alias,raw,metric,text:String(card.text||"").replace(/\s+/g," ").trim()};break;
      }
      if(match)break;
    }
    if(!match)continue;
    metrics[field]=match.metric;rawMetrics[field]=match.raw;
    evidence.push({field,label:match.alias,value:match.raw,visibleText:match.text});
  }
  return {metrics,rawMetrics,evidence,missingFields:Object.keys(specs).filter(field=>metrics[field]===undefined)};
}

function compactMetric(value) {
  const source=String(value??"").trim();
  const numericToken=source.match(/-?\d[\d,.]*/)?.[0]||"";
  const decimalComma=/,\d{2}$/.test(numericToken)&&!numericToken.includes(".");
  const normalizedNumber=decimalComma?numericToken.replace(/\./g,"").replace(",","."):numericToken.replace(/,/g,"");
  const raw=source.replace(numericToken,normalizedNumber);
  if(!raw||/^(?:--?|未采集|暂无|n\/a)$/i.test(raw))return null;
  const match=raw.match(/-?\d+(?:\.\d+)?/);
  if(!match)return null;
  let parsed=Number(match[0]);
  if(!Number.isFinite(parsed))return null;
  if(/亿/.test(raw))parsed*=100_000_000;
  else if(/万|w\b/i.test(raw))parsed*=10_000;
  else if(/千|k\b/i.test(raw))parsed*=1_000;
  else if(/m\b/i.test(raw))parsed*=1_000_000;
  return Number(parsed.toFixed(6));
}

function fastMossDirectUrl(type,id) {
  const safe=encodeURIComponent(String(id||"").trim());
  return type==="shop"?`https://www.fastmoss.com/zh/shop-marketing/detail/${safe}`:`https://www.fastmoss.com/zh/e-commerce/detail/${safe}`;
}

export function selectFastMossLinkedShop(links=[]){
  const candidates=(Array.isArray(links)?links:[]).filter(link=>/\/shop-marketing\/detail\/[^/?#]+/.test(String(link?.url||link?.href||"")));
  const preferred=candidates.filter(link=>/店铺详情/i.test(String(link?.text||""))&&String(link?.imageAlt||"").trim());
  for(const link of preferred.length?preferred:candidates){
    const url=String(link?.url||link?.href||"").trim();
    const id=url.match(/\/shop-marketing\/detail\/([^/?#]+)/)?.[1];
    if(!id)continue;
    const imageAlt=String(link?.imageAlt||"").replace(/\s+/g," ").trim();
    const text=String(link?.text||"").replace(/\s+/g," ").trim();
    const name=imageAlt||text.replace(/^店铺详情\s*/,"").trim();
    return {id:decodeURIComponent(id),name,url};
  }
  return null;
}

async function captureFastMossVisibleMetrics(page,type,target) {
  const navigationId=String(target.sourceId||target.id||"").trim();
  const sourceUrl=fastMossDirectUrl(type,navigationId);
  await page.goto(sourceUrl,{waitUntil:"domcontentloaded",timeout:30_000});
  let pageText=await page.locator("body").innerText({timeout:10_000}).catch(()=>"");
  const hasPassword=await page.locator('input[type="password"]').isVisible().catch(()=>false);
  if(hasPassword||/扫码登录|请输入密码|sign in to|log in to/i.test(pageText))throw new Error("FastMoss 登录已失效，请在专用采集浏览器重新登录");
  if(/404|页面不存在|not found/i.test(pageText.slice(0,1500)))throw new Error(`${type==="shop"?"店铺":"商品"}详情页不存在`);
  const metricLabels=[...new Set(Object.values(FASTMOSS_VISIBLE_METRIC_SPECS[type]||FASTMOSS_VISIBLE_METRIC_SPECS.product).flatMap(spec=>spec.aliases))];
  await page.waitForFunction(({labels,requireShopLink})=>{
    const visible=node=>{const style=getComputedStyle(node),box=node.getBoundingClientRect();return style.display!=="none"&&style.visibility!=="hidden"&&box.width>0&&box.height>0;};
    const readyLabels=new Set();
    [...document.querySelectorAll("*")].forEach(node=>{
      if(!visible(node))return false;
      const label=(node.textContent||"").replace(/\s+/g," ").trim();
      if(!labels.includes(label))return false;
      let parent=node.parentElement;
      for(let depth=0;parent&&depth<4;depth+=1,parent=parent.parentElement){
        const candidate=(parent.innerText||parent.textContent||"").replace(/\s+/g," ").trim();
        const index=candidate.indexOf(label),nearby=/价格|评论数/.test(label)?candidate.slice(index+label.length):candidate.slice(0,index);
        if(candidate!==label&&candidate.length<=180&&/\d/.test(nearby)){readyLabels.add(label);return;}
      }
      return false;
    });
    const hasShopLink=!requireShopLink||[...document.querySelectorAll('a[href*="/shop-marketing/detail/"]')].some(visible);
    return document.readyState!=="loading"&&readyLabels.size>=2&&hasShopLink;
  },{labels:metricLabels,requireShopLink:type==="product"},{timeout:30_000}).catch(()=>{throw new Error("FastMoss 页面指标或店铺链接尚未加载完成，未保存空快照，请稍后重试");});
  pageText=await page.locator("body").innerText({timeout:5_000}).catch(()=>pageText);
  if(/加载中|loading/i.test(pageText)&&pageText.length<500)throw new Error("FastMoss 详情页数据在等待窗口内未加载完成");
  const observed=await page.evaluate(metricLabels=>{
    const visible=node=>{const style=getComputedStyle(node),box=node.getBoundingClientRect();return style.display!=="none"&&style.visibility!=="hidden"&&box.width>0&&box.height>0;};
    const cards=[];
    for(const node of document.querySelectorAll("*")){
      if(!visible(node))continue;
      const label=(node.textContent||"").replace(/\s+/g," ").trim();
      if(!metricLabels.includes(label))continue;
      let parent=node.parentElement,best="";
      for(let depth=0;parent&&depth<4;depth+=1,parent=parent.parentElement){
        const candidate=(parent.innerText||parent.textContent||"").replace(/\s+/g," ").trim();
        if(candidate!==label&&candidate.length<=180&&/\d/.test(candidate)&&(!best||candidate.length<best.length))best=candidate;
      }
      if(best)cards.push({label,text:best});
    }
    const title=(document.querySelector("h1")?.textContent||document.title||"").trim();
    const imageUrl=[...document.images].map(img=>img.currentSrc||img.src).find(src=>/^https?:/i.test(src)&&!/logo|avatar-default/i.test(src))||"";
    const shopLinks=[...document.querySelectorAll('a[href*="/shop-marketing/detail/"]')].filter(visible).map(anchor=>({url:anchor.href,text:anchor.innerText||anchor.textContent||"",imageAlt:anchor.querySelector("img[alt]")?.getAttribute("alt")||""}));
    return {title,imageUrl,cards,shopLinks};
  },metricLabels);
  const extracted=extractFastMossVisibleMetricCards(observed.cards,type);
  const {metrics,rawMetrics,missingFields}=extracted;
  if(!Object.keys(metrics).length)throw new Error(`FastMoss ${type==="shop"?"店铺":"商品"}详情页已打开，但未找到任何可验证的页面指标`);
  const evidence=extracted.evidence.map(item=>({...item,sourceUrl}));
  return {id:String(target.id),name:String(target.name||observed.title||target.id),market:String(target.market||""),imageUrl:String(target.imageUrl||observed.imageUrl||""),sourceUrl,sourceIdentity:navigationId,linkedShop:selectFastMossLinkedShop(observed.shopLinks),requestedShopName:String(target.shopName||""),metrics,rawMetrics,missingFields,evidence};
}

export async function runFastMossMonitoringSnapshot(task) {
  const selected=task.selected||{},products=Array.isArray(selected.products)?selected.products:[],shops=Array.isArray(selected.shops)?selected.shops:[];
  if(!products.length&&!shops.length)throw new Error("FastMoss 轻量快照没有已选监控商品或店铺");
  await task.onProgress?.({progress:5,stage:'等待专用采集浏览器空闲'});
  const acquired=await acquireCollectionBrowser(task.id,"fastmoss");
  let session;
  try{
    session=await connect("fastmoss");
    const collectedAt=new Date().toISOString(),periodKey=String(task.periodKey||task.businessDate||collectedAt.slice(0,10)),records=[],failures=[];
    const deadline=Date.now()+15*60_000;let processed=0;
    const report=async(type,target)=>{
      if(Date.now()>deadline)throw new Error('FastMoss 本批快照超过15分钟，已停止，未触发分析');
      await task.onProgress?.({progress:10+Math.floor(75*processed++/(products.length+shops.length)),stage:`正在采集${type==='product'?'商品':'店铺'} ${processed}/${products.length+shops.length}：${target.name||target.id}`});
    };
    for(const target of products){
      await report('product',target);
      if(!String(target.id||"").trim()){failures.push({type:"product",id:"",reason:"缺少稳定 ID，未访问 FastMoss"});continue;}
      try{records.push({type:"product",...await snapshotOperation(()=>captureFastMossVisibleMetrics(session.page,"product",target))});}catch(error){if(error.code==='SNAPSHOT_OPERATION_TIMEOUT')throw error;failures.push({type:"product",id:String(target.id),reason:error.message});}
    }
    const identity=value=>String(value||"").replace(/\s+/g," ").trim().toLowerCase();
    for(const target of shops){
      await report('shop',target);
      const targetKeys=new Set([identity(target.id),identity(target.name)].filter(Boolean));
      const matches=records.filter(record=>record.type==="product"&&record.linkedShop?.id&&
        (!target.market||!record.market||identity(target.market)===identity(record.market))&&
        (targetKeys.has(identity(record.requestedShopName))||targetKeys.has(identity(record.linkedShop?.name))));
      const linkedIds=new Set(matches.map(record=>record.linkedShop.id));
      if(linkedIds.size>1){failures.push({type:"shop",id:String(target.id),reason:"同名店铺对应多个 FastMoss ID，未自动猜测关联"});continue;}
      const linked=matches[0]?.linkedShop;
      const explicitSourceId=String(target.sourceId||"").trim();
      const selectedId=String(target.id||"").trim();
      // 商品详情页上的店铺链接来自当前 FastMoss 页面，优先级高于郑和侧或历史候选 ID。
      const sourceId=String(linked?.id||"").trim()||explicitSourceId||(/^\d{8,}$/.test(selectedId)?selectedId:"");
      if(!selectedId){failures.push({type:"shop",id:"",reason:"缺少稳定监控对象 ID，未访问 FastMoss"});continue;}
      if(!sourceId){failures.push({type:"shop",id:selectedId,reason:"郑和总表未提供稳定店铺 ID，且未能从已选竞品的 FastMoss 商品页匹配店铺链接"});continue;}
      for(let attempt=1;attempt<=2;attempt++){
        try{records.push({type:"shop",...await snapshotOperation(()=>captureFastMossVisibleMetrics(session.page,"shop",{...target,sourceId}))});break;}
        catch(error){
          if(error.code==='SNAPSHOT_OPERATION_TIMEOUT')throw error;
          const transient=/加载|未找到任何可验证|timeout|timed out/i.test(error.message);
          if(attempt===1&&transient)continue;
          failures.push({type:"shop",id:selectedId,sourceId,sourceUrl:session.page.url(),attempts:attempt,reason:error.message});break;
        }
      }
    }
    if(!records.length)throw new Error(`FastMoss 轻量快照未采集到任何已选对象：${failures.map(item=>`${item.type}:${item.id||"未识别"} ${item.reason}`).join("；")}`);
    const canonicalRecords=records.map(record=>({type:record.type,id:record.id,market:record.market,sourceUrl:record.sourceUrl,metrics:record.metrics,rawMetrics:record.rawMetrics,missingFields:record.missingFields})).sort((left,right)=>`${left.type}:${left.id}`.localeCompare(`${right.type}:${right.id}`));
    // A later observation with unchanged values is still a distinct snapshot.
    // Re-importing the exact same observation remains idempotent.
    const snapshotHash=createHash("sha256").update(JSON.stringify({collectedAt,periodKey,records:canonicalRecords})).digest("hex");
    return {schemaVersion:FASTMOSS_LIGHTWEIGHT_SNAPSHOT_SCHEMA,source:"FastMoss 官网",sourceType:FASTMOSS_LIGHTWEIGHT_SOURCE_TYPE,collectionMode:FASTMOSS_LIGHTWEIGHT_COLLECTION_MODE,collectedAt,periodKey,snapshotHash,records,failures,isComplete:failures.length===0};
  }finally{
    // For a CDP attachment close() disconnects this client, not the user's Chrome.
    if(session)await snapshotOperation(()=>session.browser.close(),5000).catch(()=>{});
    await releaseCollectionBrowser(acquired);
  }
}

export async function runProvider(providerKey, task) {
  const acquired = await acquireCollectionBrowser(task.id, providerKey);
  let session;
  try {
    session = await connect(providerKey);
    const { page, provider } = session;
    await page.bringToFront();
    if (!page.url().startsWith("http")) await page.goto(provider.startUrl, { waitUntil: "domcontentloaded" });
    const pageText = await page.locator("body").innerText({ timeout: 6000 }).catch(() => "");
    const hasPassword = await page.locator('input[type="password"]').isVisible().catch(() => false);
    if (hasPassword || /扫码登录|请输入密码|sign in to|log in to/i.test(pageText)) return { status: "waiting_login", phase: "waiting_login", url: page.url(), message: `请先在 ${provider.name} 专属浏览器完成登录，然后重新执行筛选` };
    const search = await fillSearch(page, provider, task);
    if (search.filled) await clickText(page, [task.product.name]);
    const moduleClicked = await clickText(page, provider.moduleTexts);
    const appliedFilters = await applyCommonFilters(page, task);
    const exported = await tryExport(page, task, providerKey);
    await page.bringToFront();
    if (exported) return { status: "downloaded", phase: "importing", url: page.url(), appliedFilters, ...exported, sourceType:"fastmoss_official_export", collectionMode:"official-platform-export", message: `${provider.name} 已通过官网导出 ${exported.fileName}，正在写入候选池` };
    return {
      status: "waiting_export",
      phase: "waiting_manual_export",
      url: page.url(),
      profileDir: session.profileDir,
      appliedFilters,
      message: search.filled
        ? `脚本已进入 ${provider.name}${moduleClicked ? ` 的“${moduleClicked}”模块` : ""}并填入“${search.searchValue}”。请核对市场、周期与数据阈值，在平台点击导出后回到工作台上传文件。`
        : `已打开 ${provider.name}。当前页面未识别到搜索框，请人工进入“${provider.moduleName}”，设置筛选并导出文件。`,
    };
  } finally {
    // connectOverCDP 的 browser.close() 会关闭用户的专用浏览器；这里只释放互斥锁，保留登录窗口。
    await releaseCollectionBrowser(acquired);
  }
}

export function browserProfile(providerKey) {
  return path.join(rootDir, "workflow-data", "browser-profiles", providerKey);
}
