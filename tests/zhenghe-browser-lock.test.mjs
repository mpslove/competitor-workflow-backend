import assert from "node:assert/strict";
import test from "node:test";
import { zhengheBrowserQueueTimeoutMs } from "../automation/zhenghe-browser-lock.mjs";

test("郑和共享浏览器任务默认至少排队三十分钟", () => {
  assert.equal(zhengheBrowserQueueTimeoutMs(), 30 * 60_000);
  assert.equal(zhengheBrowserQueueTimeoutMs(1_000), 2 * 60_000);
  assert.equal(zhengheBrowserQueueTimeoutMs(45 * 60_000), 45 * 60_000);
});
