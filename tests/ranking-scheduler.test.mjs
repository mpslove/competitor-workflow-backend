import assert from "node:assert/strict";
import test from "node:test";
import { rankingSchedulerDecision } from "../automation/ranking-scheduler.mjs";

const config = { enabled: true, hour: 3, minute: 10, backfillDays: 1, retryCooldownMinutes: 60, maxAutomaticAttemptsPerDate: 3 };
const now = new Date("2026-08-27T03:30:00+08:00");

test("计划时间前不启动四榜采集", () => {
  const decision = rankingSchedulerDecision({ now: new Date("2026-08-27T03:09:00+08:00"), config, runs: [] });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "before_schedule");
});

test("服务在计划时间后重启会补跑昨天", () => {
  const decision = rankingSchedulerDecision({ now, config, runs: [] });
  assert.equal(decision.shouldRun, true);
  assert.equal(decision.targetDate, "2026-08-26");
});

test("按目标快照日期去重，不受 startedAt UTC 日期影响", () => {
  const runs = [{ runType: "daily", requestedDates: ["2026-08-26"], completedDates: ["2026-08-26"], status: "completed", startedAt: "2026-08-26T19:12:00.000Z" }];
  const decision = rankingSchedulerDecision({ now, config, runs });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "already_completed");
});

test("已有其他郑和四榜任务时等待，不重复并发启动", () => {
  const runs = [{ runType: "manual", requestedDates: ["2026-08-25"], completedDates: [], status: "collecting" }];
  const decision = rankingSchedulerDecision({ now, config, runs });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "collector_busy");
});

test("同一目标日期上次失败后允许重新采集", () => {
  const runs = [{ runType: "daily", requestedDates: ["2026-08-26"], completedDates: [], status: "failed" }];
  const decision = rankingSchedulerDecision({ now, config, runs });
  assert.equal(decision.shouldRun, true);
  assert.equal(decision.reason, "retry_failed");
});

test("同一目标日期刚失败时进入冷却，不会每分钟重启", () => {
  const runs = [{ runType: "daily", requestedDates: ["2026-08-26"], completedDates: [], status: "failed", completedAt: "2026-08-26T19:15:00.000Z" }];
  const decision = rankingSchedulerDecision({ now, config, runs });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "retry_cooldown");
  assert.deepEqual(decision.cooldownDates.map(item => item.date), ["2026-08-26"]);
});

test("同一目标日期达到自动尝试上限后停止重试", () => {
  const runs = Array.from({ length: 3 }, (_, index) => ({
    id: `failed-${index}`,
    runType: "daily",
    requestedDates: ["2026-08-26"],
    completedDates: [],
    status: "failed",
    completedAt: `2026-08-26T1${index}:00:00.000Z`,
  }));
  const decision = rankingSchedulerDecision({ now, config, runs });
  assert.equal(decision.shouldRun, false);
  assert.equal(decision.reason, "retry_limit_reached");
  assert.equal(decision.blockedDates[0].failedAttempts, 3);
});

test("失败日期达到上限时不阻塞其他缺失日期", () => {
  const runs = Array.from({ length: 3 }, (_, index) => ({
    id: `failed-${index}`,
    runType: "daily",
    requestedDates: ["2026-08-25"],
    completedDates: [],
    status: "failed",
    completedAt: `2026-08-26T1${index}:00:00.000Z`,
  }));
  const decision = rankingSchedulerDecision({ now, config: { ...config, backfillDays: 2 }, runs });
  assert.equal(decision.shouldRun, true);
  assert.deepEqual(decision.dates, ["2026-08-26"]);
  assert.deepEqual(decision.blockedDates.map(item => item.date), ["2026-08-25"]);
});

test("按 backfillDays 补齐缺失日期并跳过已完成快照", () => {
  const runs = [{ runType: "backfill", requestedDates: ["2026-08-24", "2026-08-25"], completedDates: ["2026-08-24", "2026-08-25"], status: "completed" }];
  const decision = rankingSchedulerDecision({ now, config: { ...config, backfillDays: 7 }, runs });
  assert.equal(decision.shouldRun, true);
  assert.equal(decision.reason, "catch_up");
  assert.deepEqual(decision.dates, ["2026-08-20", "2026-08-21", "2026-08-22", "2026-08-23", "2026-08-26"]);
});
