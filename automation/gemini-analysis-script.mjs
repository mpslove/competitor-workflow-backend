#!/usr/bin/env node
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { dataDir, growthVideoAnalysisApi } from "./config.mjs";
import { analyzeVideoWithGemini } from "./gemini-api-runner.mjs";
import { productTimeline } from "./intelligence-store.mjs";
import { readJson, writeJsonAtomic } from "./store.mjs";

const jobId = process.argv[process.argv.indexOf("--job") + 1] || "";
const apiRoot = String(process.env.COMPETITOR_WORKFLOW_API || `http://127.0.0.1:${process.env.COMPETITOR_WORKFLOW_PORT || 3108}/api`).replace(/\/$/, "");
const lockDir = path.join(dataDir, "gemini-analysis-script.lock");
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const alive = pid => { try { if (!Number.isInteger(pid) || pid < 1) return false; process.kill(pid, 0); return true; } catch { return false; } };

async function callback(action, payload) {
  const response = await fetch(`${apiRoot}/gemini-jobs/${encodeURIComponent(jobId)}/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error || `Gemini ${action} 回调失败（${response.status}）`);
  return value;
}

async function progress(phase, message, extra = {}) {
  return callback("progress", { phase, message, pid: process.pid, ...extra });
}

async function acquireLock() {
  const deadline = Date.now() + Math.max(60_000, Number(process.env.COMPETITOR_GEMINI_QUEUE_TIMEOUT_MS) || 20 * 60_000);
  let announced = false;
  while (Date.now() < deadline) {
    try {
      await mkdir(lockDir);
      await writeJsonAtomic(path.join(lockDir, "owner.json"), { pid: process.pid, jobId, acquiredAt: new Date().toISOString() });
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = await readJson(path.join(lockDir, "owner.json"), {});
      if (!alive(Number(owner.pid))) { await rm(lockDir, { recursive: true, force: true }); continue; }
      if (!announced) {
        announced = true;
        await progress("waiting_script_slot", `另一个 Gemini 视频解析正在执行，本任务已排队（${owner.jobId || "未知任务"}）。`, { percent: 8 });
      }
      await sleep(2_000);
    }
  }
  throw new Error("等待 Gemini 解析脚本空闲超时");
}

async function releaseLock() {
  const owner = await readJson(path.join(lockDir, "owner.json"), {});
  if (Number(owner.pid) === process.pid) await rm(lockDir, { recursive: true, force: true });
}

async function main() {
  if (!/^gvaj_[a-z0-9_-]+$/i.test(jobId)) throw new Error("缺少有效 Gemini 任务 ID");
  await acquireLock();
  await progress("script_starting", "Gemini API 视频分析脚本已启动。", { percent: 10 });
  const jobResponse = await fetch(`${apiRoot}/gemini-jobs/${encodeURIComponent(jobId)}`);
  const jobValue = await jobResponse.json().catch(() => ({}));
  if (!jobResponse.ok) throw new Error(jobValue.error || "读取 Gemini 任务失败");
  const sourceVideo = jobValue.job.video || {};
  const productId = String(sourceVideo.productUrl || "").match(/\/product\/(\d+)/)?.[1] || "";
  const timeline = productId ? productTimeline(productId) : null;
  const enrichedJob = timeline ? { ...jobValue.job, video: { ...sourceVideo, growthContext: {
    productId,
    productTitle: timeline.product.title,
    dailySnapshots: timeline.history.slice(-7),
    lifecycleScores: timeline.scores.slice(-7),
    instruction: "只能用这些真实日快照判断内容扩散、自然需求或证据不足；不得补造缺失日期。",
  } } } : jobValue.job;
  const analysis = await analyzeVideoWithGemini(enrichedJob, progress);
  await progress("validating_result", "Gemini JSON 已生成，正在校验并回填增长工作台。", { percent: 88 });
  const importResponse = await fetch(growthVideoAnalysisApi, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(analysis),
  });
  const imported = await importResponse.json().catch(() => ({}));
  if (!importResponse.ok) throw new Error(imported.error || `增长工作台回填失败（${importResponse.status}）`);
  const intelligenceResponse = await fetch(`${apiRoot}/intelligence/video-analyses/import`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...analysis, analysisId: imported.analysis?.analysisId || analysis.analysisId || "" }),
  });
  const intelligence = await intelligenceResponse.json().catch(() => ({}));
  if (!intelligenceResponse.ok) throw new Error(intelligence.error || `视频智能资产入库失败（${intelligenceResponse.status}）`);
  await callback("result", { analysisId: imported.analysis?.analysisId || analysis.analysisId || "", videoId: jobValue.job.videoId, geminiConversationUrl: analysis.geminiConversationUrl, analyzedAt: analysis.analyzedAt });
}

try {
  await main();
} catch (error) {
  await progress("failed", `Gemini 视频解析失败：${error.message}`, { status: "failed", error: error.message }).catch(() => {});
  process.exitCode = 1;
} finally {
  await releaseLock().catch(() => {});
}
