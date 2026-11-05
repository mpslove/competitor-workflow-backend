import path from "node:path";
import { dataDir } from "./config.mjs";

// 所有郑和自动化共享同一个持久化浏览器 Profile，必须串行使用。
export const zhengheBrowserAutomationLockDir = path.join(dataDir, "zhenghe-browser-automation.lock");

export function zhengheBrowserQueueTimeoutMs(override) {
  const configured = Number(override || process.env.ZHENGHE_BROWSER_QUEUE_TIMEOUT_MS);
  return Math.max(2 * 60_000, Number.isFinite(configured) && configured > 0 ? configured : 30 * 60_000);
}
