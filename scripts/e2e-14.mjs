/** Settings, model library, real pi Responses conversation and work order, and restart/resume. */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { printChecks, readJson } from "./e2e-harness.mjs";
import { startCodexResponsesMock as startResponsesFixture } from "./e2e-codex-responses-mock.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electronBinary = /** @type {string} */ (/** @type {unknown} */ (require("electron")));
const outDir = path.join(root, "tmp", "e2e-14");
const dataDir = path.join(outDir, "data");
const mainPath = path.join(root, "src", "main", "index.mjs");

const rendererIndex = path.join(root, "dist", "renderer", "index.html");
if (!existsSync(rendererIndex)) {
  console.error("renderer not built — run: npm run build:renderer");
  process.exit(1);
}

/** @param {{ phase: "settings" | "resume" }} options */
async function launch(options) {
  return new Promise((resolve) => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    env.CUBICLE_E2E_PHASE = options.phase;
    env.CUBICLE_E2E_RUNNER = path.join("scripts", "e2e-14-runner.mjs");
    env.CUBICLE_E2E_OUT_DIR = outDir;
    env.CUBICLE_DATA_DIR = dataDir;
    env.CUBICLE_E2E_MODEL_BASE_URL = mock.baseUrl;
    const extraFlags = process.env.CUBICLE_E2E_NO_SANDBOX === "0" ? [] : ["--no-sandbox"];
    const child = spawn(electronBinary, [...extraFlags, mainPath, "--cubicle-e2e"], {
      cwd: root,
      env,
      stdio: "inherit",
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
// A legacy per-engine file that must be ignored, not imported. It is invalid
// JSON on purpose: if the app read it, any pi path would fail loudly.
await mkdir(path.join(dataDir, "engines", "pi"), { recursive: true });
await writeFile(path.join(dataDir, "engines", "pi", "models.json"), "{not-json", "utf8");

/** @type {boolean[]} */
const projectRequests = [];
const mock = await startResponsesFixture({
  observeAuth: header => projectRequests.push(header === "Bearer e2e-project-key"),
  planner: () => ({ items: [{ type: "message", chunks: ["收到，模型连接正常。"] }] }),
});

console.log("ticket 14 e2e · phase settings（设置入口/模型库表单/测试连接/招聘选模型/真实 pi Responses）");
const firstCode = await launch({ phase: "settings" });
const first = await readJson(path.join(outDir, "e2e-14-settings.json"));
const firstOk = firstCode === 0 && printChecks("settings", first);

/** @type {any[]} */
const proof = [];
let sessionBefore = "";
let runsBefore = 0;
try {
  const db = new DatabaseSync(path.join(dataDir, "cubicle.db"), { readOnly: true });
  const session = /** @type {any} */ (db.prepare("SELECT * FROM employee_session WHERE id = (SELECT employee_session_id FROM run WHERE task_id IS NULL ORDER BY id LIMIT 1)").get());
  const runs = /** @type {any[]} */ (db.prepare("SELECT id, engine, status FROM run ORDER BY id").all());
  const employee = /** @type {any} */ (db.prepare("SELECT id, name, role_snapshot FROM employee ORDER BY id LIMIT 1").get());
  // 票 a01 后 role_snapshot v2：engine/provider/model/reasoningEffort 是顶层钉选。
  const snapshot = employee ? JSON.parse(employee.role_snapshot) : null;
  sessionBefore = String(session?.session_file ?? "");
  runsBefore = runs.length;
  proof.push({
    name: "pi 会话指针指向员工私有会话日志",
    ok: path.isAbsolute(sessionBefore) && path.relative(dataDir, sessionBefore).startsWith(`engines${path.sep}pi${path.sep}employee-`) && sessionBefore.endsWith(".jsonl") && existsSync(sessionBefore),
    detail: sessionBefore,
  });
  proof.push({
    name: "pi 第一轮真实运行落库 completed",
    ok: runs.some((run) => run.engine === "pi" && run.status === "completed"),
    detail: JSON.stringify(runs),
  });
  proof.push({
    name: "员工快照冻结了 engine/provider/model/reasoningEffort",
    ok:
      snapshot?.engine === "pi" &&
      snapshot?.provider === "e2e-pi-gateway" &&
      snapshot?.model === "cubicle-pi-model" &&
      snapshot?.reasoningEffort === "high",
    detail: JSON.stringify(snapshot),
  });
  const layer = String(db.prepare("SELECT value FROM meta WHERE key = 'settings:global'").get()?.value);
  const provider = JSON.parse(layer).providers[0];
  proof.push({
    name: "供应商连接已保存，密钥加密且未写入共享 pi 文件",
    ok: !existsSync(path.join(dataDir, "engines", "pi", "models.json")) && !layer.includes("e2e-pi-key") &&
      provider?.protocol === "openai-responses" && provider?.baseUrl === mock.baseUrl && provider?.models?.some((/** @type {{id: string}} */ model) => model.id === "cubicle-pi-model"),
  });
  db.close();
} catch (err) {
  proof.push({ name: "DB/proof read", ok: false, detail: String(err) });
}

if (firstOk) {
  console.log("ticket 14 e2e · phase resume（重启后同一 pi 会话续跑）");
  const secondCode = await launch({ phase: "resume" });
  const second = await readJson(path.join(outDir, "e2e-14-resume.json"));
  const secondOk = secondCode === 0 && printChecks("resume", second);

  try {
    const db = new DatabaseSync(path.join(dataDir, "cubicle.db"), { readOnly: true });
    const session = /** @type {any} */ (db.prepare("SELECT * FROM employee_session WHERE id = (SELECT employee_session_id FROM run WHERE task_id IS NULL ORDER BY id LIMIT 1)").get());
    const runs = /** @type {any[]} */ (db.prepare("SELECT id, engine, status FROM run ORDER BY id").all());
    proof.push({
      name: "重启后仍是同一个 pi 会话（session_file 未变）",
      ok: String(session?.session_file ?? "") === sessionBefore,
      detail: `${sessionBefore} → ${String(session?.session_file ?? "")}`,
    });
    proof.push({
      name: "重启后新增一轮 pi completed（runs +1）",
      ok: runs.length === runsBefore + 1 && runs.at(-1)?.engine === "pi" && runs.at(-1)?.status === "completed",
      detail: `${runsBefore} → ${runs.length}`,
    });
    db.close();
  } catch (err) {
    proof.push({ name: "resume proof read", ok: false, detail: String(err) });
  }

  proof.push({
    name: "编辑后的提示词进入 pi Responses 请求的系统指令，重启续聊后仍生效",
    ok: mock.requests.filter((entry) => entry.systemText.includes("CUBICLE-EMPLOYEE-PROMPT-14")).length >= 3,
  });
  proof.push({
    name: "全局测试后，项目组测试、对话、工单和重启续跑都使用项目组凭据",
    ok: projectRequests.length >= 5 && !projectRequests[0] && projectRequests.slice(1).every(Boolean),
    detail: JSON.stringify(projectRequests),
  });
  await writeFile(path.join(outDir, "proof.json"), `${JSON.stringify(proof, null, 2)}\n`, "utf8");
  for (const entry of proof) console.log(`  ${entry.ok ? "ok  " : "FAIL"}  ${entry.name}${entry.detail ? ` — ${entry.detail}` : ""}`);
  const allProof = proof.every((entry) => entry.ok);
  await mock.close();
  if (firstOk && secondOk && allProof) {
    console.log("\nPASS · ticket 14 acceptance");
    process.exit(0);
  }
  console.log("\nFAIL · read tmp/e2e-14/*.json");
  process.exit(1);
}

await writeFile(path.join(outDir, "proof.json"), `${JSON.stringify(proof, null, 2)}\n`, "utf8");
await mock.close();
console.log("\nFAIL · settings phase failed; read tmp/e2e-14/e2e-14-settings.json");
process.exit(1);
