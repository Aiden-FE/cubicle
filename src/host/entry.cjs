/**
 * AgentHost entry — runs inside an Electron utilityProcess.
 *
 * A CJS entry by convention (utilityProcess loads it like Node's main module),
 * immediately dynamic-importing the ESM layers. This process is the single
 * SQLite writer and, later, the engine runtime; the main process only
 * supervises it and brokers its traffic.
 */
async function main() {
  const dataDir = process.env.CUBICLE_DATA_DIR;
  if (!dataDir) {
    throw new Error("CUBICLE_DATA_DIR is required");
  }

  /** @type {Buffer | undefined} */
  let vaultKey;
  /** @type {(() => void) | undefined} */
  let migrate;
  /** @param {{ data: { type?: string, key?: string | null } }} event */
  function receiveVaultKey(event) {
    if (event.data?.type !== "mcp-vault-key") return;
    process.parentPort.off("message", receiveVaultKey);
    if (event.data.key) vaultKey = Buffer.from(event.data.key, "hex");
    migrate?.();
  }
  process.parentPort.on("message", receiveVaultKey);

  // Install Chromium-backed fetch before loading request clients. The host
  // was forked with Cubicle's browser session, which owns proxy settings.
  const { net } = require("electron");
  globalThis.fetch = (input, init) => net.fetch(input instanceof URL ? input.href : input, init);

  // pi's SDK has global defaults for files such as MCP OAuth credentials.
  process.env.PI_CODING_AGENT_DIR = require("node:path").join(dataDir, "engines", "pi");

  const [
    { openStore },
    { createService },
    { createRunManager },
    { createPiAdapter },
    { createGitReader },
    { createTaskWorktrees },
    { createTaskRunHook },
    { createDutyRuntime },
    { taskPrompt },
    { createAcademy },
    { parseEnvelope, createEvent, TOPICS },
    { createScopedSettings },
  ] = await Promise.all([
    import("./store.mjs"),
    import("./service.mjs"),
    import("./engine/run-manager.mjs"),
    import("./engine/pi/adapter.mjs"),
    import("./git/reader.mjs"),
    import("./git/worktrees.mjs"),
    import("./task/artifacts.mjs"),
    import("./duty/runtime.mjs"),
    import("./task/playbook.mjs"),
    import("./academy/native.mjs"),
    import("../shared/envelope.mjs"),
    import("./scoped-settings.mjs"),
  ]);

  const store = openStore({ dataDir });
  const settings = createScopedSettings(store, () => vaultKey);
  migrate = () => {
    try { settings.migrate(); }
    catch { process.stderr.write("Model credential migration pending.\n"); }
  };
  migrate();
  const hostInfo = {
    pid: process.pid,
    startedAt: new Date().toISOString(),
    dataDir: store.dataDir,
    dbPath: store.dbPath,
  };

  // The app's git door: read-only commands only, everything audited.
  const git = createGitReader();
  const taskWorktrees = createTaskWorktrees({ dataDir: store.dataDir });
  const port = process.parentPort;
  /** @param {unknown} envelope */
  const send = (envelope) => port.postMessage(envelope);

  const academy = createAcademy({
    // Academy downloads use the browser session, including its proxy and protocol handlers.
    fetch: (request, options) => require("electron").net.fetch(request instanceof URL ? request.href : request, options),
    dataDir: store.dataDir,
    mcpKey: () => vaultKey,
    store: { syncRoleProjection: (roles) => store.syncRoleProjection(roles, "academy"),
      listAllEmployees: store.listAllEmployees, updateAcademyPins: store.updateAcademyPins, listRoles: store.listRoles },
  });
  const piAdapter = createPiAdapter({ dataDir: store.dataDir, resolveMcp: academy.connectors.resolve });
  store.syncRoleProjection(academy.listRoleProjections(), "academy");

  const runManager = createRunManager({
    store,
    taskWorktrees,
    settings,
    snapshotBindings: academy.connectors.snapshotBindings,
    gitExecution: true,
    getAdapter: (engine) => engine === "pi" ? piAdapter : null,
    assemble: ({ employee, engine }) => academy.assemble({
      employee: /** @type {Parameters<typeof academy.assemble>[0]["employee"]} */ (employee),
      engine,
    }),
    // Engine events ride the run.event topic; the main process coalesces and
    // the view subscribes per topic. (Payloads stay envelope-shaped.)
    emit: (payload) => send(createEvent(TOPICS.runEvent, payload)),
    // Work-order runs collect their 四件套 (ticket 05). The hook is async now
    // (git is async); when it settles the view gets a domain event so it
    // reloads the artifacts instead of showing the pre-git empty state.
    onTaskRunFinished: createTaskRunHook({ store, git }),
    onTaskArtifactsReady: (taskId) => send(createEvent(TOPICS.domainChanged, { reason: "task.artifacts", taskId })),
  });

  // 票 09: 上下班调度 — 到点自动上班（激活有未完成任务的员工自动续跑）、
  // 下班 90 秒宽限（可配）后落盘 paused；override 走 service 的立即通道。
  const duty = createDutyRuntime({
    store,
    runManager,
    taskPromptFor: (/** @type {any} */ task) => taskPrompt(task),
  });

  const service = createService({
    settings,
    store,
    hostInfo,
    runManager,
    git,
    taskWorktrees,
    duty,
    academy,
  });

  port.on("message", (event) => {
    const envelope = parseEnvelope(event.data);
    if (!envelope || envelope.kind !== "invoke") return;
    if (envelope.method === "host.shutdown") {
      academy.batches.pause();
      void runManager.closeSessions().finally(() => {
        send(createReplySafe(envelope, { ok: true }));
        setTimeout(() => process.exit(0), 50);
      });
      return;
    }
    // 同步方法立刻回；异步方法（host.pauseAll / host.awaitQuiet — 退出流程
    // 的两扇门）等引擎收尾 promise 落定再回，回包顺序不敏感（按 id 关联）。
    service.handleEnvelope(envelope).then(({ reply, events }) => {
      send(reply);
      for (const domainEvent of events) send(domainEvent);
    });
  });

  /** @param {{ id: string, v: number, ts: number }} invoke @param {unknown} payload */
  function createReplySafe(invoke, payload) {
    return { v: invoke.v, kind: "reply", id: invoke.id, ok: true, payload, ts: Date.now() };
  }

  const heartbeat = () => send(createEvent(TOPICS.hostStatus, { state: "online", ...hostInfo }));
  heartbeat();
  setInterval(heartbeat, 2000);

  // 上下班滴答循环（unref：不钉住宿主进程）
  duty.start();

  const releaseExpiredWorktrees = () => {
    void runManager.sweepTaskWorktrees().catch((error) => {
      process.stderr.write(`worktree sweep: ${String(error)}\n`);
    });
  };
  releaseExpiredWorktrees();
  setInterval(releaseExpiredWorktrees, 60_000).unref();

  // Pay pi's module-import cost while the office settles in, so the first
  // sentence an employee hears doesn't also wait for the engine's cold start.
  piAdapter.warm();
}

main().catch(async (err) => {
  // A GUI-subsystem process may have no console, so stderr alone can vanish:
  // the failure is also appended next to the data the host could not open
  // (<dataDir>/agenthost-error.log). Exit loudly so the supervisor restarts —
  // a silent half-start would hang the UI forever.
  const line = `AgentHost failed to start: ${err && err.stack ? err.stack : err}\n`;
  process.stderr.write(line);
  try {
    const dataDir = process.env.CUBICLE_DATA_DIR;
    if (dataDir) {
      const [{ appendFileSync }, path] = await Promise.all([import("node:fs"), import("node:path")]);
      appendFileSync(path.join(dataDir, "agenthost-error.log"), line, "utf8");
    }
  } catch {
    // a host that cannot even write its log still exits below
  }
  process.exit(1);
});
