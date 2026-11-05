#!/usr/bin/env node
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { readCollectionRun, updateCollectionRun } from "./intelligence-store.mjs";
import { generateDailyIntelligenceReport } from "./intelligence-report.mjs";
import { collectRankingDates } from "./zhenghe-ranking-runner.mjs";
import { zhengheBrowserAutomationLockDir, zhengheBrowserQueueTimeoutMs } from "./zhenghe-browser-lock.mjs";

const runId = process.argv[process.argv.indexOf("--run") + 1] || "";
const lockDir = zhengheBrowserAutomationLockDir;
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
let stopping = false;

function processAlive(pid) {
  try { process.kill(Number(pid), 0); return true; } catch { return false; }
}

async function acquireLock() {
  const deadline = Date.now() + zhengheBrowserQueueTimeoutMs();
  while (Date.now() < deadline) {
    try {
      await mkdir(lockDir);
      await writeFile(path.join(lockDir, "owner.json"), JSON.stringify({ pid: process.pid, taskId: `ranking:${runId}`, runId, kind: "ranking", acquiredAt: new Date().toISOString() }));
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const owner = await readFile(path.join(lockDir, "owner.json"), "utf8").then(JSON.parse).catch(() => ({}));
      if (!processAlive(owner.pid)) { await rm(lockDir, { recursive: true, force: true }); continue; }
      updateCollectionRun(runId, { status: "queued", currentStep: `另一个郑和采集任务正在执行（${owner.taskId || owner.runId || "未知"}），已自动排队` });
      await sleep(2_000);
    }
  }
  throw new Error("等待郑和四榜采集脚本空闲超时");
}

async function releaseLock() {
  const owner = await readFile(path.join(lockDir, "owner.json"), "utf8").then(JSON.parse).catch(() => ({}));
  if (Number(owner.pid) === process.pid) await rm(lockDir, { recursive: true, force: true });
}

async function stopGracefully(signal) {
  if (stopping) return;
  stopping = true;
  if (runId) {
    updateCollectionRun(runId, {
      status: "cancelled",
      currentStep: "采集已停止",
      error: `收到 ${signal}，任务已安全停止；未写入空数据`,
      completedAt: new Date().toISOString(),
    });
  }
  await releaseLock().catch(() => {});
  process.exit(0);
}

process.once("SIGTERM", () => { void stopGracefully("SIGTERM"); });
process.once("SIGINT", () => { void stopGracefully("SIGINT"); });

async function main() {
  const run = readCollectionRun(runId);
  if (!run) throw new Error("缺少有效四榜采集批次");
  await acquireLock();
  updateCollectionRun(runId, { status: "starting", currentStep: "正在连接郑和企业版专用浏览器" });
  await collectRankingDates({ runId, dates: run.requestedDates });
  const reportDate = run.requestedDates.at(-1);
  updateCollectionRun(runId, { status: "reporting", currentStep: `${reportDate} 四榜已入库，正在生成每日 AI 情报报告` });
  const report = await generateDailyIntelligenceReport(reportDate);
  updateCollectionRun(runId, { status: "completed", currentStep: `四榜、生命周期、提醒与 ${report.generator.includes("gemini") ? "Gemini" : "规则"}日报均已完成`, completedAt: new Date().toISOString(), error: "" });
}

try {
  await main();
} catch (error) {
  if (runId && !stopping) updateCollectionRun(runId, { status: "failed", currentStep: "采集失败", error: error.message, completedAt: new Date().toISOString() });
  process.exitCode = 1;
} finally {
  await releaseLock().catch(() => {});
}
