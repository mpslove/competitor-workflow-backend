import { spawn } from "node:child_process";
import path from "node:path";
import { port, rootDir } from "./config.mjs";

export function geminiScriptLaunchSpec(jobId, options = {}) {
  const entry = options.entry || process.env.COMPETITOR_GEMINI_SCRIPT_ENTRY || path.join(rootDir, "automation", "gemini-analysis-script.mjs");
  return {
    command: options.command || process.execPath,
    args: [entry, "--job", String(jobId)],
    cwd: rootDir,
    env: {
      ...process.env,
      COMPETITOR_WORKFLOW_PORT: String(options.workflowPort || port),
      COMPETITOR_WORKFLOW_API: options.apiRoot || `http://127.0.0.1:${options.workflowPort || port}/api`,
    },
  };
}

export async function launchGeminiScript(jobId, options = {}) {
  const spec = geminiScriptLaunchSpec(jobId, options);
  const child = (options.spawnProcess || spawn)(spec.command, spec.args, {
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
  return { pid: child.pid, entry: spec.args[0], startedAt: new Date().toISOString() };
}
