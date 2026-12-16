import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve("tmp/e2e-academy-batch");
mkdirSync(root, { recursive: true });
const out = mkdtempSync(path.join(root, "run-"));
const env = {
  ...process.env,
  CUBICLE_DATA_DIR: path.join(out, "data"),
  CUBICLE_E2E_OUT_DIR: out,
  CUBICLE_E2E_RUNNER: "scripts/e2e-academy-batch-runner.mjs",
};
Reflect.deleteProperty(env, "ELECTRON_RUN_AS_NODE");
console.log(out);
const result = spawnSync(
  String(createRequire(import.meta.url)("electron")),
  [...(process.platform === "win32" ? ["--no-sandbox"] : []), path.resolve("src/main/index.mjs"), "--cubicle-e2e"],
  { env, windowsHide: true, timeout: 100_000, stdio: "inherit" },
);
if (result.error) throw result.error;
console.log(readFileSync(path.join(out, "batch.txt"), "utf8"));
process.exitCode = result.status ?? 1;
