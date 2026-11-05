#!/usr/bin/env node
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { collectZhengheVideos } from "./zhenghe-script-runner.mjs";
import { zhengheBrowserAutomationLockDir, zhengheBrowserQueueTimeoutMs } from "./zhenghe-browser-lock.mjs";

const taskId = process.argv[process.argv.indexOf("--task") + 1] || "";
const collectionRunId = process.argv.includes("--run") ? process.argv[process.argv.indexOf("--run") + 1] || "" : "";
const apiRoot = String(process.env.COMPETITOR_WORKFLOW_API || `http://127.0.0.1:${process.env.COMPETITOR_WORKFLOW_PORT || 3108}/api`).replace(/\/$/, "");
const lockDir = zhengheBrowserAutomationLockDir;

const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const alive = pid => { try { if (!Number.isInteger(pid) || pid < 1) return false; process.kill(pid, 0); return true; } catch { return false; } };

async function post(action, payload) {
  const response = await fetch(`${apiRoot}/tasks/${encodeURIComponent(taskId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || `${action} 回调失败（${response.status}）`);
  return value;
}

async function progress(phase, message, extra = {}) {
  return post("script-progress", { phase, message, pid: process.pid, collectionRunId, ...extra });
}

async function acquireLock() {
  const deadline = Date.now() + zhengheBrowserQueueTimeoutMs(process.env.COMPETITOR_SCRIPT_QUEUE_TIMEOUT_MS);
  let announced = false;
  while (Date.now() < deadline) {
    try {
      await mkdir(lockDir);
      await writeJsonAtomic(path.join(lockDir, "owner.json"), { pid: process.pid, taskId, acquiredAt: new Date().toISOString() });
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = await readJson(path.join(lockDir, "owner.json"), {});
      if (!alive(Number(owner.pid))) {
        await rm(lockDir, { recursive: true, force: true });
        continue;
      }
      if (!announced) {
        announced = true;
        await progress("waiting_script_slot", `另一个郑和采集脚本正在执行，本任务已自动排队（${owner.taskId || "未知任务"}）。`);
      }
      await sleep(2_000);
    }
  }
  throw new Error("等待郑和采集脚本空闲超时");
}

async function releaseLock() {
  const owner = await readJson(path.join(lockDir, "owner.json"), {});
  if (Number(owner.pid) === process.pid) await rm(lockDir, { recursive: true, force: true });
}

async function fixtureResult(task) {
  const file = String(process.env.COMPETITOR_ZHENGHE_FIXTURE_PATH || "").trim();
  if (!file) return null;
  const fixture = JSON.parse(await readFile(path.resolve(file), "utf8"));
  const rows = Array.isArray(fixture) ? fixture : fixture.rows || [];
  await progress("script_collecting", `测试采集脚本已启动，正在回填 ${rows.length} 条榜单记录。`, { percent: 65 });
  return {
    provider: "zhenghe",
    account: fixture.account || { masked: "fixture", plan: "enterprise_pro" },
    collectedAt: new Date().toISOString(),
    sourceUrl: fixture.sourceUrl || "https://tk.zhenghedata.com/product/search",
    appliedFilters: fixture.appliedFilters || [task.filters.market, task.product.category, task.filters.sortBy, task.filters.searchPeriod].filter(Boolean),
    warnings: fixture.warnings || [],
    rows,
    execution: { mode: "script-fixture", pid: process.pid },
  };
}

async function main() {
  if (!/^cvw_[a-z0-9_-]+$/i.test(taskId)) throw new Error("缺少有效任务 ID");
  await acquireLock();
  await progress("script_starting", "郑和自动采集脚本已启动。", { percent: 5 });
  const task = await fetch(`${apiRoot}/tasks/${encodeURIComponent(taskId)}`).then(async response => {
    const value = await response.json();
    if (!response.ok) throw new Error(value.error || "读取采集任务失败");
    return value.task;
  });
  const result = await fixtureResult(task) || await collectZhengheVideos(task, progress);
  await post("script-result", { ...result, collectionRunId });
}

try {
  await main();
} catch (error) {
  await progress("script_failed", `郑和自动采集脚本失败：${error.message}`, { error: error.message }).catch(() => {});
  process.exitCode = 1;
} finally {
  await releaseLock().catch(() => {});
}
