import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

export const rootDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
try { process.loadEnvFile(path.join(rootDir, ".env")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const configuredDataDir=String(process.env.COMPETITOR_WORKFLOW_DATA_DIR||"").trim();
// Node's test runner may evaluate tests in parallel. If a test imports this module
// before it installs its own fixture directory, it must never fall back to live data.
const implicitTestDataDir=process.env.NODE_TEST_CONTEXT
  ? path.join(os.tmpdir(),`competitor-video-workflow-node-test-${process.pid}`)
  : "";
export const dataDir = configuredDataDir
  ? path.resolve(configuredDataDir)
  : implicitTestDataDir||path.join(rootDir, "workflow-data");
export const tasksDir = path.join(dataDir, "tasks");
export const browserJobsDir = path.join(dataDir, "codex-browser-jobs");
export const productMonitorJobsDir = path.join(dataDir, "codex-product-monitor-jobs");
export const exportDir = path.join(dataDir, "growth-exports");
export const geminiJobsDir = path.join(dataDir, "gemini-analysis-jobs");
export const geminiAssetsDir = path.join(dataDir, "video-analysis", "assets");
export const geminiResultsDir = path.join(dataDir, "video-analysis", "results");
export const port = Number(process.env.COMPETITOR_WORKFLOW_PORT || 3108);
export const growthWorkbenchApi = process.env.GROWTH_WORKBENCH_API || "http://127.0.0.1:3000/api/growth/competitor-videos/import";
export const growthVideoAnalysisApi = process.env.GROWTH_VIDEO_ANALYSIS_API || "http://127.0.0.1:3000/api/growth/video-analyses/import";
export const geminiApiKey = String(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
export const geminiModel = String(process.env.COMPETITOR_GEMINI_MODEL || "gemini-3-flash-preview").trim();
export const geminiBusinessAnalysisModel = String(process.env.GEMINI_BUSINESS_ANALYSIS_MODEL || "gemini-3.1-flash-lite").trim();
export const geminiApiConfigured = Boolean(geminiApiKey || process.env.COMPETITOR_GEMINI_FIXTURE_PATH);
export const chatGptWebAnalysisJobsDir = path.join(dataDir, "chatgpt-web-analysis-jobs");
export const contentCenterRoot = path.resolve(process.env.CONTENT_CENTER_ROOT || path.join(rootDir, "..", "ai-product-content-center-real 2"));
export const contentCenterPlatformDataDir = path.resolve(process.env.CONTENT_CENTER_PLATFORM_DATA_DIR || path.join(contentCenterRoot, "platform-data"));
export const chatGptWebWorkerCount = Math.max(1, Math.min(14, Number.parseInt(process.env.CHATGPT_WEB_SHARED_WORKER_COUNT || "14", 10) || 14));
export const chatGptWebWorkerBasePort = Math.max(1024, Number.parseInt(process.env.CHATGPT_WEB_SHARED_WORKER_BASE_PORT || "9331", 10) || 9331);
export const chatGptWebBusinessAnalysisConfigured = process.env.CHATGPT_WEB_BUSINESS_ANALYSIS_ENABLED !== "false";
export const providers = {
  fastmoss: {
    key: "fastmoss",
    name: "FastMoss",
    color: "#ef4d62",
    homepage: "https://www.fastmoss.com/",
    startUrl: "https://www.fastmoss.com/",
    moduleName: "产品搜索 → 商品详情 → 关联视频 / 视频搜索",
    workflow: ["复用已登录的专用采集浏览器", "仅进入人工已选竞品和店铺的 FastMoss 官方详情页", "读取当前页面明确展示的轻量指标并保存快照", "同一档案、对象和周期按内容哈希去重", "不执行 FastMoss 识图、不导出、不调用隐藏 API、不拦截网络请求"],
    collectionModes: ["selected-object-lightweight-snapshot"],
    loginSignals: ["login", "sign in", "登录", "注册"],
    searchPlaceholders: ["product", "keyword", "search", "商品", "关键词"],
    moduleTexts: ["Discover Videos", "Monitor Videos", "视频", "Product", "商品"],
  },
  kalodata: {
    key: "kalodata",
    name: "Kalodata",
    color: "#5377ef",
    homepage: "https://www.kalodata.com/",
    startUrl: "https://www.kalodata.com/",
    moduleName: "Product → 商品详情 → Video / Video Inspiration",
    workflow: ["搜索商品关键词或商品链接", "进入 Product 商品结果", "打开商品关联视频或 Video Inspiration", "筛选并导出"],
    loginSignals: ["login", "sign in", "登录", "free trial"],
    searchPlaceholders: ["product", "keyword", "search", "商品", "关键词"],
    moduleTexts: ["Video Inspiration", "Video", "Trending Product", "Product", "视频", "商品"],
  },
  zhenghe: {
    key: "zhenghe",
    name: "郑和数据",
    color: "#18a876",
    homepage: "https://tk.zhenghedata.com/",
    startUrl: "https://tk.zhenghedata.com/",
    moduleName: "商品分析 → 商品搜索 → 识图搜索 → 第一名商品 → 关联视频",
    workflow: ["上传商品图执行识图搜索", "选择国家/地区", "按周期和指标选择第一名", "进入商品详情采集关联视频"],
    loginSignals: ["注册 / 登录", "登录", "注册"],
    searchPlaceholders: [],
    moduleTexts: ["商品搜索", "识图搜索", "开始识图", "国家/地区", "筛选条件", "关联视频"],
  },
};

export function publicProviders() {
  return Object.values(providers).map((provider) => ({
    key: provider.key,
    name: provider.name,
    color: provider.color,
    homepage: provider.homepage,
    moduleName: provider.moduleName,
    workflow: provider.workflow,
    collectionModes: provider.collectionModes || [],
    apiConfigured: undefined,
  }));
}
