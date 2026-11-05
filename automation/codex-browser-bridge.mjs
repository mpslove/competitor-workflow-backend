import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { browserJobsDir, providers, rootDir } from "./config.mjs";
import { writeJsonAtomic } from "./store.mjs";

function validJobId(value) {
  return /^cvb_[a-z0-9_-]+$/i.test(String(value || ""));
}

export function browserJobPath(jobId) {
  if (!validJobId(jobId)) throw Object.assign(new Error("Codex 浏览器任务 ID 无效"), { status: 400 });
  return path.join(browserJobsDir, jobId);
}

function providerInstructions(providerKey) {
  if (providerKey === "zhenghe") return [
    "先确认页面账号套餐文字；若出现企业版或企业版pro，记录为 enterprise_pro。",
    "进入 商品分析→商品搜索（/product/search），先选择国家/地区；当任务 product.imageUrl 存在时必须点击识图搜索、上传该商品图并点击开始识图，只有旧任务缺少图片时才用 product.name 执行翻译并搜索；不打开、不选择商品类目。",
    "搜索完成后只执行该页真实存在的周期以及销量/销售额/售价/佣金/总销量/曝光量/转化率/关联达人/关联视频/关联直播/预估上架时间排序，并选择结果第一名商品。",
    "打开第一名商品详情的关联视频页，再按相同周期采集视频；不得切换到视频商品榜或其他全站热榜。",
    "不要执行 SKU、商品链接、最低播放、最低订单或最低GMV筛选；这些不是当前商品搜索页字段。",
    "页面不支持某一任务条件时，在 warnings 中如实记录，不得换用无关条件代替。",
    "读取列表中的视频标题、达人、粉丝数、发布时间、带货商品、售价、店铺、销量、销售额、播放量、互动率和点赞数。",
    "分析链接含 TikTok 视频地址时，提取为 videoUrl；只读取当前套餐正常展示的数据，不点击购买、续费或消耗额度的导出按钮。",
  ];
  if (providerKey === "fastmoss") return [
    "进入视频搜索或商品详情的关联视频模块，按市场、周期、播放量和销量筛选。",
    "只点击 FastMoss 官网提供的数据导出按钮并使用下载文件；禁止逐行读取页面、调用 API、拦截网络请求或生成页面快照。",
    "遇到登录、验证码、会员权限或导出额度限制时立即停止并记录真实原因，不绕过限制。",
  ];
  return [
    "进入 Video 或 Product→关联视频模块，按市场、周期、播放量和销量筛选。",
    "读取可见竞品视频及达人、商品、播放、互动、销量和 GMV；不绕过套餐、验证码或导出限制。",
  ];
}

export function buildBrowserJobRequest(task, providerKey, jobId, createdAt = new Date().toISOString()) {
  const provider = providers[providerKey];
  if (!provider) throw Object.assign(new Error("未知数据源"), { status: 400 });
  const jobDir = browserJobPath(jobId);
  return {
    id: jobId,
    type: "collect_competitor_videos_with_codex_browser",
    status: "pending",
    createdAt,
    projectRoot: rootDir,
    taskId: task.id,
    provider: providerKey,
    executionMode: "codex-in-app-browser-shared-session",
    browserRequirement: {
      family: "iab",
      sessionPolicy: "reuse-signed-in-codex-browser-session",
      credentialPolicy: "never-read-or-store-auth-secrets-or-session-files",
    },
    target: { name: provider.name, homepage: provider.homepage, startUrl: provider.startUrl, moduleName: provider.moduleName },
    product: task.product,
    filters: task.filters,
    instructions: [
      "必须使用 Browser 插件控制 Codex 内置浏览器（iab），禁止切换到 Chrome、独立 Profile、CDP 或其他浏览器。",
      "复用用户已经登录的数据源会话。若仍需登录或遇到验证码，只写入 blocked.json 并停止，不得读取、索要或保存账号密码。",
      ...providerInstructions(providerKey),
      providerKey === "fastmoss"
        ? "必须以 FastMoss 官方下载文件作为唯一数据证据；没有下载文件时不得返回页面可见行。"
        : `导出或读取当前筛选后的完整榜单，按页面排名最多返回 ${task.filters.targetCount} 条真实可见记录；不得只返回一条。没有记录时返回空数组和原因，不得编造。`,
      "完成后把 result.json 写入指定目录；每个数字保留原页面含义，并同时保留 sourceRaw 便于审计。",
    ],
    resultContract: {
      file: path.join(jobDir, "result.json"),
      schema: {
        provider: providerKey,
        account: { masked: "string", plan: "string" },
        collectedAt: "ISO-8601 string",
        sourceUrl: "string",
        appliedFilters: ["string"],
        warnings: ["string"],
        rows: [{
          video_id: "string", title: "string", video_url: "string", product_name: "string", product_url: "string",
          creator: "string", market: "string", views: "number", likes: "number", comments: "number", shares: "number",
          orders: "number", gmv: "number", published_at: "string", source_raw: "object",
        }],
      },
    },
  };
}

function wakeMessage(request) {
  return `处理竞品视频浏览器任务 ${request.id}。\n\n` +
    `读取 ${path.join(browserJobPath(request.id), "request.json")} 并严格执行。` +
    "必须使用 Browser 插件的 Codex 内置浏览器（iab）复用当前登录会话；不要使用 Chrome 或项目旧的独立浏览器脚本。" +
    `完成后把符合 resultContract 的 JSON 写到 ${request.resultContract.file}。` +
    `同时更新 ${path.join(browserJobPath(request.id), "progress.json")}。` +
    "若登录、验证码或权限阻塞，把原因写入同目录 blocked.json。不要修改 AI 商品内容中心项目。";
}

async function wakeCodex(request) {
  const threadId = String(process.env.COMPETITOR_CODEX_THREAD_ID || "").trim();
  const jobDir = browserJobPath(request.id);
  const handoff = {
    requestedAt: new Date().toISOString(), threadId: threadId || null, mode: "desktop-codex-foreground-handoff",
    message: wakeMessage(request),
    reason: "Codex 内置浏览器仅能由桌面应用的前台任务控制，后台 CLI 无法继承 iab 连接。",
  };
  await writeJsonAtomic(path.join(jobDir, "handoff.json"), handoff);
  return { requested: false, handoffRequired: true, threadId: threadId || null, reason: handoff.reason };
}

export async function enqueueBrowserJob(task, providerKey) {
  const jobId = `cvb_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const jobDir = browserJobPath(jobId);
  const request = buildBrowserJobRequest(task, providerKey, jobId);
  await mkdir(jobDir, { recursive: true });
  await writeJsonAtomic(path.join(jobDir, "request.json"), request);
  await writeJsonAtomic(path.join(jobDir, "progress.json"), {
    jobId, taskId: task.id, provider: providerKey, status: "queued", phase: "waiting_for_codex_browser", percent: 5,
    message: "已生成 Codex 浏览器任务，等待桌面 Codex 前台执行", updatedAt: new Date().toISOString(),
  });
  const wake = await wakeCodex(request);
  return { jobId, jobDir, request, wake };
}

export async function readBrowserJob(jobId) {
  const jobDir = browserJobPath(jobId);
  async function read(name) {
    try { return JSON.parse(await readFile(path.join(jobDir, name), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }
  return {
    jobId,
    request: await read("request.json"),
    progress: await read("progress.json"),
    result: await read("result.json"),
    blocked: await read("blocked.json"),
    error: await read("error.json"),
    wake: await read("wake.json"),
  };
}

export async function submitBrowserResult(jobId, payload) {
  const jobDir = browserJobPath(jobId);
  const request = JSON.parse(await readFile(path.join(jobDir, "request.json"), "utf8"));
  if (payload?.provider !== request.provider) throw Object.assign(new Error("数据源与任务不一致"), { status: 400 });
  if (!Array.isArray(payload?.rows)) throw Object.assign(new Error("result.rows 必须是数组"), { status: 400 });
  const result = { ...payload, jobId, taskId: request.taskId, collectedAt: payload.collectedAt || new Date().toISOString() };
  await writeJsonAtomic(path.join(jobDir, "result.json"), result);
  await writeJsonAtomic(path.join(jobDir, "progress.json"), {
    jobId, taskId: request.taskId, provider: request.provider, status: "completed", phase: "completed", percent: 100,
    message: `Codex 浏览器已回传 ${result.rows.length} 条记录`, updatedAt: new Date().toISOString(),
  });
  return result;
}

export function bridgeStatus() {
  return {
    mode: "codex-in-app-browser-shared-session",
    configured: true,
    threadId: String(process.env.COMPETITOR_CODEX_THREAD_ID || "").trim() || null,
    jobsDir: browserJobsDir,
    storesCredentials: false,
    automaticBackgroundWake: false,
    handoff: "desktop-codex-foreground",
  };
}
