import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { geminiJobsDir } from "./config.mjs";
import { readJson, writeJsonAtomic } from "./store.mjs";
import { videoIdOf } from "./gemini-analysis-core.mjs";

export function geminiJobPath(id) {
  if (!/^gvaj_[a-z0-9_-]+$/i.test(String(id || ""))) throw Object.assign(new Error("Gemini 任务 ID 无效"), { status: 400 });
  return path.join(geminiJobsDir, `${id}.json`);
}

export async function createGeminiJob({ request = {}, video = {}, requestKey = "" }) {
  const videoId = videoIdOf(video);
  const existing = requestKey ? (await listGeminiJobs()).find(job => job.requestKey === requestKey && !["failed", "cancelled"].includes(job.status)) : null;
  if (existing) return { job: existing, reused: true };
  const now = new Date().toISOString();
  const job = {
    id: `gvaj_${Date.now()}_${randomUUID().slice(0, 6)}`,
    requestId: String(request.id || ""),
    requestKey: String(requestKey || "").slice(0, 160),
    videoId,
    provider: "gemini-api",
    executionMode: "node-script-gemini-api",
    status: "queued",
    phase: "queued",
    percent: 5,
    message: "Gemini API 视频解析任务已排队",
    video: { ...video, videoId },
    createdAt: now,
    updatedAt: now,
    attempts: 0,
    events: [{ at: now, phase: "queued", message: "增长工作台已提交 Gemini API 视频解析任务" }],
  };
  await writeJsonAtomic(geminiJobPath(job.id), job);
  return { job, reused: false };
}

export async function readGeminiJob(id) {
  const job = await readJson(geminiJobPath(id));
  if (!job) throw Object.assign(new Error("Gemini 解析任务不存在"), { status: 404 });
  return job;
}

export async function saveGeminiJob(job) {
  job.updatedAt = new Date().toISOString();
  job.events = Array.isArray(job.events) ? job.events.slice(-100) : [];
  await writeJsonAtomic(geminiJobPath(job.id), job);
  return job;
}

export async function updateGeminiJob(id, input = {}) {
  const job = await readGeminiJob(id);
  const nextPhase = String(input.phase || job.phase);
  const nextMessage = String(input.message || job.message || "Gemini 解析脚本正在执行");
  const changed = nextPhase !== job.phase || nextMessage !== job.message;
  Object.assign(job, input, {
    phase: nextPhase,
    message: nextMessage,
    percent: Math.max(0, Math.min(100, Number(input.percent ?? job.percent) || 0)),
  });
  if (changed) job.events.push({ at: new Date().toISOString(), phase: nextPhase, message: nextMessage });
  return saveGeminiJob(job);
}

export async function listGeminiJobs() {
  const names = await readdir(geminiJobsDir).catch(() => []);
  const jobs = [];
  for (const name of names.filter(value => /^gvaj_.*\.json$/i.test(value))) {
    const value = await readJson(path.join(geminiJobsDir, name));
    if (value) jobs.push(value);
  }
  return jobs.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
}
