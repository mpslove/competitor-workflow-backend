import assert from "node:assert/strict";
import test from "node:test";
import { geminiScriptLaunchSpec } from "../automation/gemini-script-launcher.mjs";

test("Gemini API 任务使用独立后端脚本启动且不携带浏览器凭据", () => {
  const spec = geminiScriptLaunchSpec("gvaj_123456_abcdef", { workflowPort: 39999 });
  assert.match(spec.args[0], /gemini-analysis-script\.mjs$/);
  assert.deepEqual(spec.args.slice(1), ["--job", "gvaj_123456_abcdef"]);
  assert.equal(spec.env.COMPETITOR_WORKFLOW_API, "http://127.0.0.1:39999/api");
  assert.doesNotMatch(JSON.stringify(spec), /password|cookie|localStorage/i);
});
