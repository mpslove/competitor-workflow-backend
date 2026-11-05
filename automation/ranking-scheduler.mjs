import { spawn } from "node:child_process";
import path from "node:path";
import { rootDir } from "./config.mjs";
import { isoDate } from "./intelligence-core.mjs";
import { createCollectionRun, getSetting, listCollectionRuns, setSetting } from "./intelligence-store.mjs";

const DEFAULT_SCHEDULER_CONFIG = Object.freeze({
  enabled: true,
  hour: 3,
  minute: 10,
  backfillDays: 7,
  retryCooldownMinutes: 60,
  maxAutomaticAttemptsPerDate: 3,
});

function boundedNumber(value, fallback, minimum, maximum) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(minimum, Math.min(maximum, parsed)) : fallback;
}

function normalizeSchedulerConfig(value = {}) {
  return {
    enabled: value.enabled == null ? DEFAULT_SCHEDULER_CONFIG.enabled : Boolean(value.enabled),
    hour: boundedNumber(value.hour, DEFAULT_SCHEDULER_CONFIG.hour, 0, 23),
    minute: boundedNumber(value.minute, DEFAULT_SCHEDULER_CONFIG.minute, 0, 59),
    backfillDays: boundedNumber(value.backfillDays, DEFAULT_SCHEDULER_CONFIG.backfillDays, 1, 30),
    retryCooldownMinutes: boundedNumber(value.retryCooldownMinutes, DEFAULT_SCHEDULER_CONFIG.retryCooldownMinutes, 5, 1_440),
    maxAutomaticAttemptsPerDate: boundedNumber(value.maxAutomaticAttemptsPerDate, DEFAULT_SCHEDULER_CONFIG.maxAutomaticAttemptsPerDate, 1, 10),
  };
}

function shanghaiParts(value = new Date()) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(value).filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

export function rankingDates(days = 1, through = new Date(Date.now() - 86_400_000)) {
  const count = Math.max(1, Math.min(30, Number(days) || 1));
  return Array.from({ length: count }, (_, index) => isoDate(new Date(through.getTime() - (count - index - 1) * 86_400_000)));
}

export function launchRankingCollection({ dates, runType = "manual" } = {}) {
  const requestedDates = Array.isArray(dates) && dates.length ? [...new Set(dates)].sort() : rankingDates(1);
  const run = createCollectionRun({ dates: requestedDates, runType });
  const entry = path.join(rootDir, "automation", "zhenghe-ranking-script.mjs");
  const child = spawn(process.execPath, [entry, "--run", run.id], { cwd: rootDir, env: process.env, detached: true, stdio: "ignore" });
  child.unref();
  return { ...run, scriptPid: child.pid };
}

export function schedulerConfig() {
  return normalizeSchedulerConfig({ ...DEFAULT_SCHEDULER_CONFIG, ...getSetting("rankingScheduler", {}) });
}

export function updateSchedulerConfig(input = {}) {
  const current = schedulerConfig();
  return setSetting("rankingScheduler", normalizeSchedulerConfig({ ...current, ...input }));
}

let timer;

const ACTIVE_RUN_STATUSES = new Set(["queued", "starting", "collecting", "exporting", "reporting"]);

export function rankingSchedulerDecision({ now = new Date(), config = {}, runs = [] } = {}) {
  const normalizedConfig = normalizeSchedulerConfig(config);
  if (!normalizedConfig.enabled) return { shouldRun: false, reason: "disabled", targetDate: null, dates: [] };
  const parts = shanghaiParts(now);
  const currentMinute = Number(parts.hour) * 60 + Number(parts.minute);
  const scheduledMinute = normalizedConfig.hour * 60 + normalizedConfig.minute;
  const targetDates = rankingDates(normalizedConfig.backfillDays, new Date(now.getTime() - 86_400_000));
  const targetDate = targetDates.at(-1);
  if (currentMinute < scheduledMinute) return { shouldRun: false, reason: "before_schedule", targetDate };

  const knownRuns = Array.isArray(runs) ? runs : [];
  const completedDates = new Set();
  for (const run of knownRuns) {
    const dates = (run.completedDates || []).length ? run.completedDates : run.status === "completed" ? run.requestedDates || [] : [];
    for (const date of dates) completedDates.add(date);
  }
  const incompleteDates = targetDates.filter(date => !completedDates.has(date));
  if (!incompleteDates.length) return { shouldRun: false, reason: "already_completed", targetDate, dates: [] };
  if (knownRuns.some(run => ACTIVE_RUN_STATUSES.has(run?.status))) {
    return { shouldRun: false, reason: "collector_busy", targetDate };
  }

  const cooldownMs = normalizedConfig.retryCooldownMinutes * 60_000;
  const retryStates = incompleteDates.map(date => {
    const failures = knownRuns.filter(run => run?.status === "failed"
      && (run.requestedDates || []).includes(date)
      && !(run.completedDates || []).includes(date));
    const lastFailedAt = failures.map(run => Date.parse(run.completedAt || run.updatedAt || run.startedAt || ""))
      .filter(Number.isFinite).sort((a, b) => b - a)[0] || null;
    const failedAttempts = failures.length;
    const retryLimitReached = failedAttempts >= normalizedConfig.maxAutomaticAttemptsPerDate;
    const nextRetryAt = lastFailedAt == null ? null : new Date(lastFailedAt + cooldownMs);
    const coolingDown = !retryLimitReached && nextRetryAt && now.getTime() < nextRetryAt.getTime();
    return { date, failedAttempts, lastFailedAt: lastFailedAt == null ? null : new Date(lastFailedAt).toISOString(), nextRetryAt: nextRetryAt?.toISOString() || null, retryLimitReached, coolingDown: Boolean(coolingDown) };
  });
  const blockedDates = retryStates.filter(item => item.retryLimitReached);
  const cooldownDates = retryStates.filter(item => item.coolingDown);
  const eligibleStates = retryStates.filter(item => !item.retryLimitReached && !item.coolingDown);
  const dates = eligibleStates.map(item => item.date);
  if (!dates.length) {
    return {
      shouldRun: false,
      reason: blockedDates.length ? "retry_limit_reached" : "retry_cooldown",
      targetDate,
      dates: [],
      blockedDates,
      cooldownDates,
    };
  }
  const retryFailed = eligibleStates.some(item => item.failedAttempts > 0);
  return {
    shouldRun: true,
    reason: retryFailed ? "retry_failed" : dates.length > 1 ? "catch_up" : "due",
    targetDate,
    dates,
    blockedDates,
    cooldownDates,
  };
}

export function startRankingScheduler() {
  if (timer || process.env.COMPETITOR_DISABLE_SCHEDULER === "true") return;
  const tick = () => {
    try {
      const decision = rankingSchedulerDecision({ config: schedulerConfig(), runs: listCollectionRuns(200) });
      if (decision.shouldRun) launchRankingCollection({ runType: "daily", dates: decision.dates });
    } catch (error) {
      console.error("郑和四榜定时调度检查失败：", error.message);
    }
  };
  tick();
  timer = setInterval(tick, 60_000);
  timer.unref?.();
}
