/** Real pi crash/restart acceptance. The only mocked process is the model endpoint. */
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { printChecks, readJson, waitFor } from "./e2e-harness.mjs";
import { startMockModelServer, lastUserText } from "./e2e-mock-model-server.mjs";
import { writeModelLibrary } from "./e2e-models.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const electron = String(createRequire(import.meta.url)("electron"));
const outDir = path.join(root, "tmp", "e2e-10");
const dataDir = path.join(outDir, "data");
const ledgerFile = path.join(dataDir, "agenthost.pid.json");
const readyFile = path.join(outDir, "crash-ready.json");
if (process.platform !== "win32") throw new Error("e2e:10 uses Windows CIM and taskkill");
if (!existsSync(path.join(root, "dist", "renderer", "index.html"))) throw new Error("Run npm run build:renderer first");

await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
let recovering = false;
const piMock = await startMockModelServer({
  completionPrefix: "chatcmpl-e2e-10",
  chunkPauseMs: 10,
  planReply(messages) {
    if (!lastUserText(messages).includes("慢")) {
      return { frames: [{ content: "收到。" }, { finish: "stop" }] };
    }
    const lastIndex = messages.map((message) => message?.role).lastIndexOf("user");
    const step = messages.slice(lastIndex + 1).filter((message) => message?.role === "tool").length;
    if (recovering) {
      return step > 0
        ? { frames: [{ content: "收尾报告：已读取恢复后的工单工作区。" }, { finish: "stop" }] }
        : { frames: [{ toolCall: { id: "call_10_recovered_read", name: "read", args: '{"path":"greet.txt"}' } }, { finish: "tool_calls" }] };
    }
    return {
      frames: [
        { content: `慢工节拍 ${step + 1}……`, pauseMs: 200 },
        { toolCall: { id: `call_10_beat_${step + 1}`, name: "powershell", args: '{"command":"Start-Sleep -Seconds 90; echo ticket-10-beat"}' } },
        { finish: "tool_calls" },
      ],
      slow: true,
    };
  },
});

/** @param {"crash" | "recover"} phase */
function launch(phase) {
  const env = {
    ...process.env,
    CUBICLE_E2E_PHASE: phase,
    CUBICLE_E2E_RUNNER: path.join("scripts", "e2e-10-runner.mjs"),
    CUBICLE_E2E_OUT_DIR: outDir,
    CUBICLE_DATA_DIR: dataDir,
  };
  delete /** @type {NodeJS.ProcessEnv} */ (env).ELECTRON_RUN_AS_NODE;
  const sandbox = process.env.CUBICLE_E2E_NO_SANDBOX === "0" ? [] : ["--no-sandbox"];
  const child = spawn(electron, [...sandbox, path.join(root, "src/main/index.mjs"), "--cubicle-e2e"], { cwd: root, env, stdio: "inherit" });
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code ?? 1));
  });
  return { child, exited };
}

/** @param {number} pid @param {"ParentProcessId" | "ProcessId"} column */
async function processRows(pid, column) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error(`Invalid fixture PID ${pid}`);
  const { stdout } = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process -Filter "${column}=${pid}" | ForEach-Object { '{0}|{1}' -f $_.Name, $_.ProcessId }`,
  ], { windowsHide: true, timeout: 10_000 });
  return stdout.trim().split(/\r?\n/).filter(Boolean).map((row) => {
    const [name, processId] = row.split("|");
    return { name, pid: Number(processId) };
  });
}

/** @param {number} pid @param {boolean} [tree] */
async function forceStop(pid, tree = false) {
  if (!Number.isSafeInteger(pid) || pid < 1) throw new Error(`Invalid fixture PID ${pid}`);
  await exec("taskkill.exe", ["/pid", String(pid), "/F", ...(tree ? ["/T"] : [])], { windowsHide: true, timeout: 10_000 });
}

/** @type {{name:string, ok:boolean, detail:string}[]} */
const checks = [];
/** @param {string} name @param {unknown} ok @param {string} [detail] */
function check(name, ok, detail = "") { checks.push({ name, ok: Boolean(ok), detail }); }
/** @type {ReturnType<typeof launch> | undefined} */
let stage;
let recoveryOk = false;
try {
  writeModelLibrary(dataDir, {
    providers: { cubicle: {
      name: "Cubicle E2E", baseUrl: piMock.baseUrl, api: "openai-completions", apiKey: "e2e-local-key",
      models: [{ id: "cubicle-e2e-model", name: "E2E Model", input: ["text"], contextWindow: 128000, maxTokens: 8192 }],
    } },
  });

  console.log("ticket 10 e2e · phase crash（4 张 pi 工单在飞）");
  stage = launch("crash");
  const appeared = await Promise.race([waitFor(async () => existsSync(readyFile), { timeoutMs: 55_000 }), stage.exited.then(() => false)]);
  const ready = appeared ? await readJson(readyFile) : await readJson(path.join(outDir, "crash.json"));
  const readyOk = ready?.allOk === true && printChecks("crash", ready);
  if (!readyOk) {
    if (ready) printChecks("crash", ready);
    throw new Error("Crash fixture did not reach the in-flight state");
  }
  const hostPid = Number(ready?.pids?.host);
  const mainPid = Number(ready?.pids?.main);
  if (!hostPid || mainPid !== stage.child.pid) throw new Error("Invalid crash fixture process evidence");
  const tasks = /** @type {{taskId:number, employeeId:number}[]} */ (ready?.tasks ?? []);
  const ledgerBefore = await readJson(ledgerFile);
  const hostKids = await processRows(hostPid, "ParentProcessId");
  const shells = hostKids.filter(({ name }) => /^(?:powershell|pwsh)\.exe$/i.test(name));
  check("崩溃前记录宿主 PID，pi 的 PowerShell 工具确实在飞", Array.isArray(ledgerBefore) && ledgerBefore.some((entry) => entry.pid === hostPid) && shells.length > 0, `host=${hostPid} shells=${JSON.stringify(shells)}`);

  // Stop the host without /T so that startup hygiene has real shell residue to reap.
  await forceStop(hostPid);
  await forceStop(mainPid);
  await stage.exited;
  const afterKill = await processRows(hostPid, "ParentProcessId");
  const shellPids = new Set(shells.map(({ pid }) => pid));
  const orphanShells = afterKill.filter(({ pid }) => shellPids.has(pid));
  check("强杀后保留真实的 pi 工具孤儿进程", orphanShells.length > 0, JSON.stringify(orphanShells));
  await writeFile(path.join(outDir, "crash-samples.json"), JSON.stringify({ mainPid, hostPid, hostKids, orphanShells }, null, 2));
  if (tasks.length !== 4) throw new Error("Expected four crash fixture tasks");
  const [t1, t2, t3, t4] = tasks;

  const fixtureDb = new DatabaseSync(path.join(dataDir, "cubicle.db"));
  try {
    fixtureDb.exec("PRAGMA busy_timeout = 8000");
    const changed = fixtureDb.prepare("UPDATE employee_session SET session_file = NULL WHERE employee_id = ?").run(t3.employeeId).changes;
    check("模拟 T3 会话指针缺失", changed === 1, `employee=${t3.employeeId}`);
  } finally {
    fixtureDb.close();
  }

  recovering = true;
  console.log("ticket 10 e2e · phase recover（扫账与中断工单处置）");
  stage = launch("recover");
  const code = await stage.exited;
  const result = await readJson(path.join(outDir, "recover.json"));
  const recoverChecks = printChecks("recover", result);
  recoveryOk = code === 0 && recoverChecks;
  const kidsAfterRecovery = await processRows(hostPid, "ParentProcessId");
  const hostLog = await readFile(path.join(dataDir, "agenthost.log"), "utf8").catch(() => "");
  const sweepLines = hostLog.split(/\r?\n/).filter((line) => line.includes("swept orphan") && line.includes(`dead ledger pid=${hostPid}`));
  const ledgerAfter = await readJson(ledgerFile);
  check("启动扫账清除旧宿主的工具进程和账本项", kidsAfterRecovery.length === 0 && Array.isArray(ledgerAfter) && !ledgerAfter.some((entry) => entry.pid === hostPid), JSON.stringify({ kidsAfterRecovery, ledgerAfter }));
  check("日志记录按旧宿主账本回收真实进程", sweepLines.length > 0, sweepLines.join(" | "));
  await writeFile(path.join(outDir, "recover-samples.json"), JSON.stringify({ hostPid, kidsAfterRecovery, sweepLines, ledgerAfter }, null, 2));

  const db = new DatabaseSync(path.join(dataDir, "cubicle.db"), { readOnly: true });
  try {
    const task = db.prepare("SELECT status FROM task WHERE id = ?");
    const sessions = db.prepare("SELECT status FROM task_session WHERE task_id = ? ORDER BY id");
    for (const [label, fixture] of [["T1 续跑", t1], ["T2 重跑", t2], ["T3 指针缺失后重跑", t3]]) {
      const id = /** @type {{taskId:number}} */ (fixture).taskId;
      const states = sessions.all(id).map(({ status }) => status);
      check(`${label}保留中断记录，完成新迭代并进入待验收`, task.get(id)?.status === "review" && states.length === 2 && states[0] === "interrupted" && states[1] === "completed", JSON.stringify(states));
    }
    const abandoned = sessions.all(t4.taskId);
    check("T4 放弃后归档并保留中断会话", task.get(t4.taskId)?.status === "failed" && abandoned.length === 1 && abandoned[0]?.status === "interrupted");
    const interrupted = db.prepare("SELECT COUNT(*) AS n FROM run WHERE engine = 'pi' AND status = 'interrupted'").get();
    check("开库把 4 条遗留 pi 执行标为 interrupted", Number(interrupted?.n) === 4);
  } finally {
    db.close();
  }
} catch (error) {
  check("崩溃恢复验收", false, error instanceof Error ? error.stack : String(error));
} finally {
  if (stage?.child.pid && stage.child.exitCode === null && stage.child.signalCode === null) {
    await forceStop(stage.child.pid, true).catch(() => {});
    await stage.exited.catch(() => {});
  }
  await piMock.close();
}
await writeFile(path.join(outDir, "db-proof.json"), JSON.stringify({ checks }, null, 2));
const ok = printChecks("crash evidence", { checks }) && recoveryOk;
console.log(ok ? "PASS · ticket 10 acceptance" : "FAIL · read tmp/e2e-10/*.json");
process.exitCode = ok ? 0 : 1;
