import { spawn } from "node:child_process";
import path from "node:path";
import { rootDir, port } from "./config.mjs";

export function zhengheScriptLaunchSpec(taskId, options = {}) {
  const entry = options.entry || process.env.COMPETITOR_ZHENGHE_SCRIPT_ENTRY || path.join(rootDir, "automation", "zhenghe-collector-script.mjs");
  const args = [entry, "--task", String(taskId)];
  if (options.collectionRunId) args.push("--run", String(options.collectionRunId));
  return {
    command: options.command || process.execPath,
    args,
    cwd: rootDir,
    env: {
      ...process.env,
      COMPETITOR_WORKFLOW_PORT: String(options.workflowPort || port),
      COMPETITOR_WORKFLOW_API: options.apiRoot || `http://127.0.0.1:${options.workflowPort || port}/api`,
    },
  };
}

export async function launchZhengheScript(taskId, options = {}) {
  const spec = zhengheScriptLaunchSpec(taskId, options);
  const spawnProcess = options.spawnProcess || spawn;
  const child = spawnProcess(spec.command, spec.args, {
    cwd: spec.cwd,
    env: spec.env,
    detached: options.detached !== false,
    stdio: options.stdio || "ignore",
  });
  await new Promise((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
  child.unref?.();
  return { pid: child.pid, entry: spec.args[0], command: spec.command, collectionRunId: options.collectionRunId || "", startedAt: new Date().toISOString() };
}
