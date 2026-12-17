/**
 * Electron main process: windows, preferences, updates — never business logic.
 *
 * It spawns/supervises the AgentHost (utilityProcess), brokers typed envelopes
 * between the renderer and the host, and coalesces host events into ≤16ms
 * frames on their way to the view. Reloading the renderer is safe: the host
 * keeps running and the fresh view resubscribes.
 */
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { app, BrowserWindow, Menu, ipcMain, utilityProcess, dialog, session, shell } from "electron";
import { employeeWorkspaceDir } from "../host/engine/paths.mjs";

import { createHostSupervisor } from "./supervisor.mjs";
import { createEventCoalescer } from "./coalescer.mjs";
import { createExitCoordinator } from "./exit-coordinator.mjs";
import { createSingleInstanceGuard, focusMainWindow } from "./single-instance.mjs";
import { readPackageVersion, resolveAboutVersion } from "./app-version.mjs";
import { recordHostPid, sweepCrashResidue } from "./crash-residue.mjs";
import { registerAppUpdates } from "./update-ipc.mjs";
import { mcpVaultKey } from "./mcp-vault.mjs";
import { registerRolePackageIpc } from "./role-package-ipc.mjs";
import { openNetworkSettings } from "./network-settings.mjs";
import { RENDERER_METHODS } from "../shared/ipc-methods.mjs";
import { createInvoke, createEvent, createReply, createErrorReply, parseEnvelope, TOPICS } from "../shared/envelope.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(here, "..", "..");
const bootStartMs = Date.now();

// Set the data root before Electron starts Chromium or acquires its instance lock.
const dataRoot = process.env.CUBICLE_DATA_DIR || path.join(app.getPath("home"), ".cubicle");
app.setPath("userData", dataRoot);

if (process.env.CUBICLE_PROBE_USERDATA) {
  // Evidence for the acceptance run: exercise this exact resolution, then
  // quit before touching the filesystem.
  appendFileSyncProbe(process.env.CUBICLE_PROBE_USERDATA, {
    userData: app.getPath("userData"),
    sessionData: app.getPath("sessionData"),
  });
  app.exit(0);
}

// Prepare the data directory before Electron creates its single-instance lock.
// Windows can report an unavailable directory as a second instance.
try {
  mkdirSync(dataRoot, { recursive: true });
} catch (error) {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Cubicle could not create its data directory: ${dataRoot}\n${detail}\n`);
  app.exit(1);
}

// 票 13 验收 2：单实例锁。拿不到锁 = 已经有一个 Cubicle 在跑：把既有窗口
// 带到前台的活儿归那个进程，这个副本立即退出（不开第二个窗口、不建数据
// 目录）。锁以 userData 为键，所以上面的路径解析必须先跑（锁文件住在
// userData，M1 安全策略拒工作区外写入）。票 10 补一层理由：一个数据目录
// 同时只该有一个 Cubicle——否则两个实例抢同一 SQLite WAL，更糟的是崩溃
// 清扫会把第一实例的活宿主当孤儿杀掉；锁让「账本里有活 pid = 应用死过」
// 这个推断成立。
const instanceGuard = createSingleInstanceGuard({
  requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
});
if (instanceGuard.role === "secondary") {
  app.exit(0);
}
app.on("second-instance", () => {
  focusMainWindow(mainWindow);
  if (e2eOutDirForEvidence) {
    appendFileSyncProbe(path.join(e2eOutDirForEvidence, "second-instance.json"), {
      at: Date.now(),
      windows: BrowserWindow.getAllWindows().length,
    });
  }
});

/**
 * @param {string} file
 * @param {Record<string, unknown>} payload
 */
function appendFileSyncProbe(file, payload) {
  mkdirSync(path.dirname(file), { recursive: true });
  // One JSON value per line: append-safe evidence stream.
  appendFileSync(file, JSON.stringify(payload) + "\n");
}

const e2eEnabled = process.argv.includes("--cubicle-e2e");
const e2ePhase = /** @type {"create" | "verify"} */ (process.env.CUBICLE_E2E_PHASE ?? "create");
/** Where the acceptance runner writes evidence; also where the
 *  second-instance hand-off drops its proof (ticket 13). */
const e2eOutDirForEvidence = e2eEnabled ? (process.env.CUBICLE_E2E_OUT_DIR ?? null) : null;

/** @type {BrowserWindow | null} */
let mainWindow = null;

/** Last host heartbeat payload (pid, startedAt, dataDir, dbPath). */
let lastHostInfo = /** @type {Record<string, unknown>} */ ({});

/**
 * @param {string} channel
 * @param {unknown} payload
 */
function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

const eventCoalescer = createEventCoalescer({
  send: (batch) => sendToRenderer("cubicle:events", batch),
});

/**
 * Merge the supervisor's own state with the latest heartbeat into one
 * host.status envelope for the view.
 *
 * @param {{ state: string, pid: number | null }} status
 */
function publishHostStatus(status) {
  eventCoalescer.push(
    createEvent(TOPICS.hostStatus, {
      ...lastHostInfo,
      state: status.state,
      pid: status.pid ?? lastHostInfo.pid ?? null,
    }),
  );
}

/** @type {Awaited<ReturnType<typeof openNetworkSettings>> | undefined} */
let networkSettings;

const supervisor = createHostSupervisor({
  fork: (entryPath, options) => {
    const dataDir = resolveDataDir();
    const child = utilityProcess.fork(entryPath, [], {
      ...options,
      session: session.defaultSession,
      stdio: "pipe",
      env: { ...process.env, CUBICLE_DATA_DIR: dataDir },
    });
    child.once("spawn", () => {
      void mcpVaultKey(dataDir).then((key) => { if (child.pid) child.postMessage({ type: "mcp-vault-key", key }); });
    });
    // Electron publishes the process ID on `spawn`. Record it before a crash
    // can leave this utility process or its tool commands running.
    if (child.pid) recordHostPid({ dataDir, pid: child.pid });
    else child.once("spawn", () => recordHostPid({ dataDir, pid: child.pid }));
    // Host stderr → <dataDir>/agenthost.log, so a silent crash leaves evidence.
    child.stderr?.on("data", (chunk) => {
      try {
        mkdirSync(dataDir, { recursive: true });
        appendFileSync(path.join(dataDir, "agenthost.log"), String(chunk));
      } catch {
        // logging must never take the app down
      }
    });
    return child;
  },
  onMessage: (raw) => {
    const envelope = parseEnvelope(raw);
    if (!envelope) return;
    if (envelope.kind === "event" && envelope.topic === TOPICS.hostStatus) {
      lastHostInfo = /** @type {Record<string, unknown>} */ (envelope.payload) ?? {};
      publishHostStatus({ state: "online", pid: supervisor.pid });
      return;
    }
    if (envelope.kind === "event") {
      eventCoalescer.push(envelope);
      return;
    }
    if (envelope.kind === "reply") {
      const pending = hostInvocations.get(envelope.id);
      if (pending) {
        clearTimeout(pending.timer);
        hostInvocations.delete(envelope.id);
        if (envelope.ok) pending.resolve(envelope.payload);
        else pending.reject(new Error(`${envelope.error?.code ?? "host_error"}: ${envelope.error?.message ?? ""}`));
        return;
      }
      sendToRenderer("cubicle:reply", envelope);
    }
  },
  onExit: () => rejectPendingHostInvocations(),
});
supervisor.subscribe(publishHostStatus);

/** The user data root also contains the AgentHost store. */
function resolveDataDir() {
  return app.getPath("userData");
}

function resolveWindowIcon() {
  const name = process.platform === "win32" ? "favicon.ico" : "icon.png";
  const development = path.join(rootDir, "renderer", "public", name);
  if (existsSync(development)) return development;
  const packaged = path.join(rootDir, "dist", "renderer", name);
  return existsSync(packaged) ? packaged : null;
}

function createMainWindow() {
  const windowIcon = resolveWindowIcon();
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: "Cubicle",
    backgroundColor: "#f6f1e7",
    ...(windowIcon ? { icon: windowIcon } : {}),
    webPreferences: {
      preload: path.join(rootDir, "src", "preload", "index.cjs"),
      contextIsolation: true,
      sandbox: true,
    },
  });
  // No File/Edit/View chrome — this is a product window. Ctrl+R still reloads
  // the view (the host keeps running), which the ticket's acceptance relies on.
  Menu.setApplicationMenu(null);
  mainWindow.webContents.on("before-input-event", (event, input) => {
    if (input.type === "keyDown" && input.control && !input.alt && input.code === "KeyR") {
      event.preventDefault();
      mainWindow?.webContents.reload();
    }
  });
  mainWindow.loadFile(path.join(rootDir, "dist", "renderer", "index.html"));
  // The preload bridge is webContents-level: it survives navigation. A dropped
  // link or a location change would hand the full bridge to a foreign document.
  // This app only ever renders its own office document.
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.webContents.on("will-frame-navigate", (event) => event.preventDefault());
  mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());
  // 票 09: 关窗先过三选（直接退 / 等完成 / 取消）。「直接退」在销毁窗口前
  // 等 AgentHost 把下班落盘（paused）写进库；「取消」窗口照开。
  mainWindow.on("close", (event) => {
    if (exitCoordinator.exiting) return;
    event.preventDefault();
    void exitCoordinator.requestClose().catch((err) => {
      try {
        appendFileSync(path.join(resolveDataDir(), "agenthost.log"), `exit flow failed: ${String(err)}\n`);
      } catch {
        // logging must never take the app down
      }
    });
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

ipcMain.on("cubicle:invoke", (event, raw) => {
  // Only the app window's main frame may use the bridge. A navigated document
  // or a future webview inherits the preload; these two checks keep the host
  // bus (including its lifecycle doors) out of reach.
  if (event.senderFrame !== mainWindow?.webContents.mainFrame) return;
  const envelope = parseEnvelope(raw);
  if (!envelope || envelope.kind !== "invoke") return;
  if (!RENDERER_METHODS.has(envelope.method)) {
    sendToRenderer(
      "cubicle:reply",
      createErrorReply(envelope, {
        code: "method_not_allowed",
        message: `${envelope.method} 不在渲染进程可用方法白名单里`,
      }),
    );
    return;
  }
  if (envelope.method === "settings.network.get" || envelope.method === "settings.network.set") {
    void (async () => {
      try {
        if (!networkSettings) throw new Error("无法读取网络设置。");
        const result = envelope.method === "settings.network.get"
          ? networkSettings.get()
          : await networkSettings.set(envelope.payload);
        sendToRenderer("cubicle:reply", createReply(envelope, result));
      } catch (error) {
        sendToRenderer("cubicle:reply", createErrorReply(envelope, {
          code: "network_settings_failed",
          message: error instanceof Error ? error.message : "无法保存网络设置。",
        }));
      }
    })();
    return;
  }
  if (supervisor.state === "offline" || supervisor.state === "stopped" || !supervisor.send(envelope)) {
    sendToRenderer(
      "cubicle:reply",
      createErrorReply(envelope, { code: "host_offline", message: "后台服务未运行，正在自动重启" }),
    );
  }
});

// 票 13 验收 5：关于页的版本号。app.getVersion() 是权威（打包后 = exe 的
// metadata），主进程顺手对表 asar/仓库里的 package.json —— 漂移要诚实上报
// （这是 main 的业务：窗口与偏好，不经过 AgentHost 信封总线）。
ipcMain.handle("cubicle:app-info", (event) => {
  if (event.senderFrame !== mainWindow?.webContents.mainFrame) return null;
  const pkgFile = path.join(rootDir, "package.json");
  const packageVersion = existsSync(pkgFile) ? readPackageVersion(readFileSync(pkgFile, "utf8")) : null;
  const about = resolveAboutVersion({ appVersion: app.getVersion(), packageVersion });
  return {
    productName: "Cubicle",
    ...about,
    packageVersion,
    electron: process.versions.electron ?? null,
    packaged: app.isPackaged,
    dataDir: resolveDataDir(),
  };
});

/**
 * Open an employee's workspace in Explorer. The renderer only sends the
 * employee id; the main process derives the path from dataDir, so a compromised
 * view cannot turn this into "open arbitrary path".
 */
ipcMain.handle("cubicle:open-workspace", (event, employeeId) => {
  if (event.senderFrame !== mainWindow?.webContents.mainFrame) return "forbidden";
  if (typeof employeeId !== "number" || !Number.isInteger(employeeId) || employeeId <= 0) return "invalid_employee";
  const dir = employeeWorkspaceDir(resolveDataDir(), employeeId);
  mkdirSync(dir, { recursive: true });
  return shell.openPath(dir);
});

ipcMain.handle("cubicle:pick-workspace-folder", async (event) => {
  const owner = mainWindow;
  if (!owner || event.senderFrame !== owner.webContents.mainFrame) throw new Error("无法在此窗口选择工作区");
  const result = await dialog.showOpenDialog(owner, {
    title: "选择 Git 工作区",
    buttonLabel: "选择目录",
    properties: ["openDirectory"],
  });
  return result.canceled ? null : result.filePaths[0] ?? null;
});

registerRolePackageIpc({ getWindow: () => mainWindow, invokeHost });

ipcMain.handle("cubicle:pick-skill-folder", async (event) => {
  const owner = mainWindow;
  const frame = event.senderFrame;
  if (!owner || frame !== owner.webContents.mainFrame) throw new Error("无法在此窗口选择技能目录");
  const result = await dialog.showOpenDialog(owner, {
    title: "选择包含 SKILL.md 的技能文件夹",
    buttonLabel: "预览技能",
    properties: ["openDirectory"],
  });
  if (result.canceled || !result.filePaths[0] || owner.isDestroyed() || frame !== owner.webContents.mainFrame) return null;
  return invokeHost("academy.skill.local", { directory: result.filePaths[0] }, 60_000);
});

let workspaceInitializationPending = false;

ipcMain.handle("cubicle:confirm-initialize-workspace", async (event, workspaceRoot, scope) => {
  const owner = mainWindow;
  const frame = event.senderFrame;
  if (!owner || owner.isDestroyed() || frame !== owner.webContents.mainFrame) {
    return { initialized: false, error: "无法在此窗口初始化工作区" };
  }
  if (typeof workspaceRoot !== "string" || !path.isAbsolute(workspaceRoot) || /[\u0000\r\n]/.test(workspaceRoot)) {
    return { initialized: false, error: "请选择有效的绝对目录路径" };
  }
  if (workspaceInitializationPending) {
    return { initialized: false, error: "已有工作区初始化正在确认，请稍后再试" };
  }
  workspaceInitializationPending = true;
  try {
    let directory;
    try {
      directory = await realpath(workspaceRoot);
      if (!path.isAbsolute(directory) || /[\u0000\r\n]/.test(directory) || !(await stat(directory)).isDirectory()) {
        return { initialized: false, error: "工作区路径必须指向有效目录" };
      }
    } catch {
      return { initialized: false, error: "无法读取工作区，请确认目录仍存在并可访问" };
    }
    if (mainWindow !== owner || owner.isDestroyed() || frame !== owner.webContents.mainFrame) return { initialized: false };
    const { response } = await dialog.showMessageBox(owner, {
      type: "question",
      title: "初始化 Git 工作区",
      message: "要在此空目录初始化 Git 仓库吗？",
      detail: `${directory}\n\n确认后会在这个目录创建 Git 仓库，并继续保存项目组。`,
      buttons: ["取消", "初始化并继续"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response !== 1 || mainWindow !== owner || owner.isDestroyed() || frame !== owner.webContents.mainFrame) {
      return { initialized: false };
    }
    const currentDirectory = await realpath(workspaceRoot).catch(() => null);
    if (currentDirectory === null || path.relative(directory, currentDirectory) !== "") {
      return { initialized: false, error: "工作区目录已变更，请重新选择目录" };
    }
    await invokeHost("projectGroup.initWorkspace", { workspaceRoot: directory, scope });
    return { initialized: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    const detail = message.startsWith("host_")
      ? "后台服务暂时无法完成初始化，请稍后重试"
      : message.replace(/^[a-z_]+:\s+/, "");
    return { initialized: false, error: detail || "无法初始化 Git 工作区" };
  } finally {
    workspaceInitializationPending = false;
  }
});

// Resolve the binding through AgentHost. The renderer supplies a group ID.
ipcMain.handle("cubicle:open-project-group-workspace", async (event, groupId) => {
  if (event.senderFrame !== mainWindow?.webContents.mainFrame) return "无法在此窗口打开工作区";
  if (!Number.isSafeInteger(groupId) || groupId <= 0) return "项目组无效";
  let snapshot;
  try {
    snapshot = /** @type {{ groups: { id: number, workspaceRoot: string | null }[] }} */ (await invokeHost("office.get"));
  } catch {
    return "无法读取项目组工作区，请稍后重试";
  }
  const workspaceRoot = snapshot.groups.find((group) => group.id === groupId)?.workspaceRoot;
  if (!workspaceRoot || !path.isAbsolute(workspaceRoot)) return "项目组尚未绑定 Git 工作区";
  try {
    const directory = await realpath(workspaceRoot);
    if (path.relative(workspaceRoot, directory) !== "" || !(await stat(directory)).isDirectory()) {
      return "工作区目录已变更，请重新绑定";
    }
    return await shell.openPath(directory);
  } catch {
    return "无法打开工作区，请确认目录仍存在";
  }
});

/** @type {Map<string, { resolve: (payload: unknown) => void, reject: (err: Error) => void, timer: NodeJS.Timeout }>} */
const hostInvocations = new Map();
let hostInvokeSeq = 0;

/**
 * The host process died: every main→host call that was still in flight can
 * never receive its reply. Reject them now instead of waiting for the 30-minute
 * 「等完成」 timeout while the exit dialog looks frozen.
 */
function rejectPendingHostInvocations() {
  for (const [, pending] of hostInvocations) {
    clearTimeout(pending.timer);
    pending.reject(new Error("host_exited"));
  }
  hostInvocations.clear();
}

/**
 * @param {string} method
 * @param {Record<string, unknown>} [payload]
 * @param {number} [timeoutMs]
 * @returns {Promise<unknown>}
 */
function invokeHost(method, payload = {}, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    hostInvokeSeq += 1;
    const id = `m${hostInvokeSeq}-${Date.now().toString(36)}`;
    const envelope = createInvoke(id, method, payload);
    const timer = setTimeout(() => {
      hostInvocations.delete(id);
      reject(new Error(`host_timeout (${method})`));
    }, timeoutMs);
    hostInvocations.set(id, {
      resolve,
      reject,
      timer,
    });
    if (!supervisor.send(envelope)) {
      clearTimeout(timer);
      hostInvocations.delete(id);
      reject(new Error("host_offline"));
    }
  });
}

/**
 * 退出决策：三选对话 + 「直接退先下班落盘」的顺序（exit-coordinator seam，
 * 单测钉死）。e2e 用 CUBICLE_E2E_EXIT_CHOICE 模拟人手点击：先把实际展示的
 * 三选记录到证据文件，再按指定序号选择 — 对话框本身是真的，只是手指是脚本。
 *
 * @param {{ buttons: string[], detail: string, message?: string }} spec
 */
async function askExitChoice(spec) {
  const scripted = e2eEnabled && process.env.CUBICLE_E2E_EXIT_CHOICE !== undefined;
  if (scripted) {
    try {
      const outDir = process.env.CUBICLE_E2E_OUT_DIR ?? path.join(rootDir, "tmp", "e2e");
      appendFileSyncProbe(path.join(outDir, "exit-dialog.json"), {
        buttons: spec.buttons,
        detail: spec.detail,
        choice: Number(process.env.CUBICLE_E2E_EXIT_CHOICE),
      });
    } catch {
      // 证据写不进去也不该卡退出
    }
    return Number(process.env.CUBICLE_E2E_EXIT_CHOICE);
  }
  /** @type {import("electron").MessageBoxOptions} */
  const options = {
    type: "question",
    buttons: spec.buttons,
    defaultId: 1,
    cancelId: 2,
    message: spec.message ?? "要退出 Cubicle 吗？",
    detail: spec.detail,
  };
  const result = mainWindow && !mainWindow.isDestroyed()
    ? await dialog.showMessageBox(mainWindow, options)
    : await dialog.showMessageBox(options);
  return result.response;
}

const exitCoordinator = createExitCoordinator({
  showMessageBox: askExitChoice,
  hasActiveRuns: async () => {
    if (supervisor.pid === null) return false;
    const status = /** @type {{ hasActiveRuns?: unknown } | null} */ (await invokeHost("host.exitStatus", {}, 2000));
    if (typeof status?.hasActiveRuns !== "boolean") throw new Error("invalid_exit_status");
    return status.hasActiveRuns;
  },
  pauseAll: () => invokeHost("host.pauseAll", {}, 15_000),
  awaitQuiet: () => supervisor.pid === null ? Promise.resolve() : invokeHost("host.awaitQuiet", {}, 30 * 60 * 1000),
  allowQuit: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy();
    // e2e：runner 自己决定何时以什么码下线（app.exit），窗口销毁本身已证明
    // 「pauseAll 落库在前」；真实退出才走 app.quit。
    if (!e2eEnabled) app.quit();
  },
  onNote: (note) => {
    try {
      appendFileSync(path.join(resolveDataDir(), "agenthost.log"), `exit flow: ${note}\n`);
    } catch {
      // 备注尽力而为
    }
  },
});

app.whenReady().then(async () => {
  if (instanceGuard.role !== "primary") return; // second instance: the holder owns the data dir — do NOT sweep, do NOT spawn
  try {
    networkSettings = await openNetworkSettings({ dataDir: resolveDataDir(), apply: (config) => session.defaultSession.setProxy(config) });
  } catch (error) {
    process.stderr.write(`Cubicle network settings: ${String(error)}\n`);
  }
  await registerAppUpdates({
    dataDir: resolveDataDir(),
    enabled: app.isPackaged && !e2eEnabled,
    getWindow: () => mainWindow,
    async requestInstall(install) {
      if (supervisor.state !== "online") throw new Error("暂时无法确认员工任务状态，请稍后重试。");
      const preparingHost = supervisor.pid;
      try {
        const launched = await exitCoordinator.requestUpdate(async () => {
          if (supervisor.state !== "online" || supervisor.pid !== preparingHost) {
            throw new Error("暂时无法确认员工任务已收尾，请稍后重试。");
          }
          try {
            await supervisor.stop({ requireExit: true });
            await install();
          } catch (error) {
            supervisor.start();
            throw error;
          }
        }, (pause) => invokeHost("host.prepareUpdate", { pause }, pause ? 120_000 : 30 * 60_000));
        // The host is already stopped. Exit directly so the installer can
        // proceed without re-entering the normal window-close coordinator.
        if (launched) setImmediate(() => app.exit(0));
        return launched;
      } catch (error) {
        if (supervisor.pid === preparingHost) await invokeHost("host.cancelUpdate", {}, 2_000).catch(() => {});
        throw error;
      }
    },
  }).catch((error) => {
    process.stderr.write(`Cubicle app updates: ${String(error)}\n`);
  });
  // Open the window first: the crash sweep spawns one PowerShell probe per
  // ledger entry and must never be what keeps the user staring at no window.
  createMainWindow();
  // 票 10: sweep crash residue BEFORE the first host spawns — an orphaned
  // AgentHost from a force-killed launch is a second SQLite writer, and its
  // engine children are the orphan processes the ticket forbids. (The single-
  // instance lock above guarantees any live host in the ledgers IS residue.)
  // Bounded: a hung probe must not defer the host forever; each probe also has
  // its own 3s timeout inside child-ledger.
  try {
    const swept = await Promise.race([
      sweepCrashResidue({
        dataDir: resolveDataDir(),
        log: (message) => {
          try {
            appendFileSync(path.join(resolveDataDir(), "agenthost.log"), `crash sweep: ${message}\n`);
          } catch {
            // evidence is best-effort
          }
        },
      }),
      new Promise((resolve) => setTimeout(() => resolve(null), 8000)),
    ]);
    if (swept && (swept.host.checked > 0 || Object.values(swept.engines).some((outcome) => outcome.checked > 0))) {
      console.log(`crash residue swept: host=${JSON.stringify(swept.host)} engines=${JSON.stringify(swept.engines)}`);
    }
  } catch {
    // residue sweep must never block boot; the ledgers stay for next launch
  }
  supervisor.start();

  if (e2eEnabled) {
    // The acceptance runner lives under scripts/ (main stays business-free);
    // the orchestrator picks which ticket's runner to drive.
    const runnerRelative = process.env.CUBICLE_E2E_RUNNER ?? path.join("scripts", "e2e-02-runner.mjs");
    const { runE2E } = await import(pathToFileURL(path.join(rootDir, runnerRelative)).href);
    let exitCode = 1;
    try {
      exitCode = await runE2E({
        app,
        getMainWindow: () => mainWindow,
        supervisor,
        dataDir: resolveDataDir(),
        bootStartMs,
        phase: e2ePhase,
        outDir: process.env.CUBICLE_E2E_OUT_DIR ?? path.join(rootDir, "tmp", "e2e-02"),
      });
    } catch (err) {
      // A thrown runner must fail the phase instead of leaving Electron alive
      // forever (the orchestrator has no IPC to notice a hung window).
      process.stderr.write(`e2e runner threw: ${err instanceof Error ? err.stack ?? err.message : err}\n`);
      exitCode = 1;
    }
    // app.exit() bypasses will-quit: reclaim the host explicitly or every e2e
    // run leaves one behind.
    await supervisor.stop();
    app.exit(exitCode);
  }
});

app.on("window-all-closed", () => {
  if (e2eEnabled) return; // e2e：退出时机与退出码由 runner 的结果统一决定（app.exit），
  // 这里抢先 quit 会和「落盘证据刚写完」赛跑。
  app.quit();
});

let quitting = false;
app.on("will-quit", (event) => {
  if (quitting) return;
  // Before-quit is synchronous: a stop() that merely schedules a 600ms kill
  // never gets to run. Hold the quit until the host is actually gone (graceful
  // ack or the kill timer), then let the second will-quit through.
  event.preventDefault();
  quitting = true;
  void supervisor.stop().finally(() => app.quit());
});
