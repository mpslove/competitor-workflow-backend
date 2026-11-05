import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
try { process.loadEnvFile(path.join(root, ".env")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const env = { ...process.env, PATH: `/Users/yourname/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin:${process.env.PATH || ""}` };
const automation = spawn(process.execPath, [path.join(root, "automation", "server.mjs")], { cwd: root, stdio: "inherit", env });
const packageRunner = process.env.npm_execpath;
const ui = packageRunner
  ? spawn(process.execPath, [packageRunner, "run", "dev:ui"], { cwd: root, stdio: "inherit", env })
  : spawn(process.env.PNPM_PATH || "pnpm", ["run", "dev:ui"], { cwd: root, stdio: "inherit", env });
const stop = () => { automation.kill("SIGTERM"); ui.kill("SIGTERM"); };
process.on("SIGTERM", stop);
process.on("SIGINT", () => { stop(); process.exit(0); });
ui.on("exit", (code) => { automation.kill("SIGTERM"); process.exit(code || 0); });
