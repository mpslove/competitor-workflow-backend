import { mkdir, readFile, readdir, rename, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tasksDir, dataDir, exportDir, browserJobsDir, geminiJobsDir, geminiAssetsDir, geminiResultsDir } from "./config.mjs";

export async function ensureDataDirs() {
  await Promise.all([dataDir, tasksDir, exportDir, browserJobsDir, geminiJobsDir, geminiAssetsDir, geminiResultsDir].map((dir) => mkdir(dir, { recursive: true })));
}

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (error) { if (error.code === "ENOENT") return fallback; throw error; }
}

const jsonWriteQueues = new Map();
export async function writeJsonAtomic(file, value) {
  const target = path.resolve(file);
  // Capture at submission time, not after waiting for earlier writers.
  const contents = `${JSON.stringify(value, null, 2)}\n`;
  const previous = jsonWriteQueues.get(target) || Promise.resolve();
  const operation = previous.catch(() => {}).then(async () => {
    await mkdir(path.dirname(target), { recursive: true });
    // Unique across calls and processes; keep rename on the same filesystem.
    const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, contents, { encoding: "utf8", flag: "wx" });
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  });
  jsonWriteQueues.set(target, operation);
  try { await operation; }
  finally { if (jsonWriteQueues.get(target) === operation) jsonWriteQueues.delete(target); }
}

export function taskPath(id) {
  if (!/^cvw_[a-z0-9_-]+$/i.test(String(id || ""))) throw Object.assign(new Error("任务 ID 无效"), { status: 400 });
  return path.join(tasksDir, id);
}

const rankingPeriodDays = { daily: 1, weekly: 7, monthly: 30 };
const searchPeriodDays = { recent7: 7, recent30: 30, recent90: 90, recent180: 180, week: 7, month: 30 };

function normalizedRankingPeriod(filters = {}) {
  if (["daily", "weekly", "monthly"].includes(filters.rankingPeriod)) return filters.rankingPeriod;
  const days = Number(filters.days || 0);
  return days <= 1 ? "daily" : days <= 7 ? "weekly" : "monthly";
}

function normalizedSearchPeriod(filters = {}) {
  if (Object.hasOwn(searchPeriodDays, filters.searchPeriod)) return filters.searchPeriod;
  if (filters.rankingPeriod === "weekly") return "week";
  if (filters.rankingPeriod === "monthly") return "month";
  return "recent30";
}

export async function createTask({ product, filters, sourceKeys, autoSyncGrowth = false, origin = "competitor-workflow", requestKey = "" }) {
  const id = `cvw_${Date.now()}_${randomUUID().slice(0, 6)}`;
  const now = new Date().toISOString();
  const rankingPeriod = normalizedRankingPeriod(filters);
  const searchPeriod = normalizedSearchPeriod(filters);
  const dataDate = /^\d{4}-\d{2}-\d{2}$/.test(String(filters.dataDate || "")) ? String(filters.dataDate) : "";
  const task = {
    id,
    name: product.name,
    status: "draft",
    phase: "draft",
    createdAt: now,
    updatedAt: now,
    origin: String(origin || "competitor-workflow"),
    requestKey: String(requestKey || "").slice(0, 120),
    autoSyncGrowth: autoSyncGrowth === true,
    collectionRevision: 0,
    collectionRunId: "",
    collectionRuns: [],
    product: {
      name: String(product.name || "").trim(),
      sku: String(product.sku || "").trim(),
      category: String(product.category || "").trim(),
      productUrl: String(product.productUrl || "").trim(),
      imageUrl: String(product.imageUrl || "").trim(),
      keywords: Array.isArray(product.keywords) ? product.keywords.map(String).filter(Boolean).slice(0, 30) : [],
    },
    filters: {
      sourceModule: String(filters.sourceModule || "product_search_first"),
      market: String(filters.market || "US"),
      rankingPeriod,
      searchPeriod,
      dataDate,
      days: Math.max(1, Math.min(365, Number(filters.days) || searchPeriodDays[searchPeriod] || rankingPeriodDays[rankingPeriod])),
      minViews: Math.max(0, Number(filters.minViews) || 0),
      minOrders: Math.max(0, Number(filters.minOrders) || 0),
      minGmv: Math.max(0, Number(filters.minGmv) || 0),
      sortBy: ["orders", "gmv", "price", "commission", "totalOrders", "exposure", "conversion", "relatedCreators", "relatedVideos", "relatedLives", "listedAt", "views", "growth"].includes(filters.sortBy) ? filters.sortBy : "orders",
      targetCount: Math.max(10, Math.min(1000, Number(filters.targetCount) || 100)),
    },
    sources: Object.fromEntries(sourceKeys.map((key) => [key, { status: "idle", phase: "idle", importedCount: 0 }])),
    candidates: [],
    events: [{ at: now, level: "info", message: `任务已创建，选择 ${sourceKeys.length} 个数据源` }],
  };
  const dir = taskPath(id);
  await mkdir(path.join(dir, "imports"), { recursive: true });
  await mkdir(path.join(dir, "source-results"), { recursive: true });
  await writeJsonAtomic(path.join(dir, "task.json"), task);
  await writeJsonAtomic(path.join(dir, "request.json"), {
    id, type: "competitor_video_collection", createdAt: now,
    executionMode: autoSyncGrowth && sourceKeys.length === 1 && sourceKeys[0] === "zhenghe" ? "node-script-dedicated-browser" : "codex-in-app-browser-shared-session",
    product: task.product, filters: task.filters, sourceKeys, autoSyncGrowth: task.autoSyncGrowth, origin: task.origin,
    resultContract: "增长工作台数据包包含 schemaVersion、product、filters、sources、videos、summary 和 provenance。",
  });
  return task;
}

export async function readTask(id) {
  const task = await readJson(path.join(taskPath(id), "task.json"));
  if (!task) throw Object.assign(new Error("任务不存在"), { status: 404 });
  return task;
}

export async function saveTask(task) {
  task.updatedAt = new Date().toISOString();
  await writeJsonAtomic(path.join(taskPath(task.id), "task.json"), task);
  await writeJsonAtomic(path.join(taskPath(task.id), "progress.json"), {
    taskId: task.id, status: task.status, phase: task.phase, updatedAt: task.updatedAt,
    sources: task.sources, candidateCount: task.candidates.length,
  });
  return task;
}

export async function updateTask(id, mutator) {
  const task = await readTask(id);
  const next = await mutator(task) || task;
  return saveTask(next);
}

export function addEvent(task, message, level = "info") {
  task.events ||= [];
  task.events.push({ at: new Date().toISOString(), level, message });
  task.events = task.events.slice(-300);
}

export function recoverInterruptedVideoTask(task,recoveredAt=new Date().toISOString(),isProcessAlive=()=>false){
  const activeStates=new Set(["queued","running","collecting","script_starting","waiting_script_slot","waiting_login","script_filtering","script_collecting","waiting_for_codex_browser"]);
  const sourceEntries=Object.entries(task?.sources||{});
  const active=activeStates.has(String(task?.status||""))||activeStates.has(String(task?.phase||""))||sourceEntries.some(([,source])=>activeStates.has(String(source?.status||""))||activeStates.has(String(source?.phase||"")));
  if(!active)return false;
  const livePid=sourceEntries.some(([,source])=>Number(source?.scriptPid)>0&&isProcessAlive(Number(source.scriptPid)));
  if(livePid)return false;
  const error="采集服务重启后发现上次任务没有存活执行进程；已停止旧状态，可重新采集并生成新批次";
  task.status="failed";
  task.phase="script_failed";
  task.error=error;
  task.sources=Object.fromEntries(sourceEntries.map(([provider,source])=>[
    provider,
    activeStates.has(String(source?.status||""))||activeStates.has(String(source?.phase||""))
      ? {...source,status:"failed",phase:"script_failed",lastError:error,failedAt:recoveredAt}
      : source,
  ]));
  task.collectionRuns=(Array.isArray(task.collectionRuns)?task.collectionRuns:[]).map(run=>activeStates.has(String(run?.status||""))
    ? {...run,status:"failed",completedAt:recoveredAt,error}
    : run);
  task.events=[...(Array.isArray(task.events)?task.events:[]),{at:recoveredAt,level:"warn",message:error}].slice(-300);
  task.updatedAt=recoveredAt;
  return true;
}

export async function listTasks() {
  await ensureDataDirs();
  const names = await readdir(tasksDir).catch(() => []);
  const tasks = [];
  for (const name of names.filter((value) => /^cvw_/.test(value))) {
    const task = await readJson(path.join(tasksDir, name, "task.json"));
    if (task) tasks.push(task);
  }
  return tasks.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
