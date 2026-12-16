/**
 * Decision 17 acceptance at the adapter boundary with the installed pi SDK,
 * a local model fixture and real MCP stdio. The earlier Academy wiring tests
 * also exercise the adapter's compatibility inputs at the SDK boundary.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";
import { createPiAdapter } from "../src/host/engine/pi/adapter.mjs";
import { readModelLibrary, saveModel, saveProvider, writePiModels } from "../src/host/models/library.mjs";
import { enginePaths } from "../src/host/engine/paths.mjs";
import { gitToolEnvironment, runGit } from "../src/host/git/runtime.mjs";
import { EMPLOYEE_TOOL_CATALOG } from "../src/shared/employee-tools.mjs";
import { answeredThisTurn, lastUserText, startMockModelServer } from "../scripts/e2e-mock-model-server.mjs";

/** @param {string} name */
function withDir(name) {
  const dir = mkdtempSync(path.join(tmpdir(), `cubicle-piadapter-${name}-`));
  return { dir, dispose: () => rmSync(dir, { recursive: true, force: true }) };
}

/** @param {string} dataDir @param {string} [baseUrl] */
function seedModels(dataDir, baseUrl = "http://127.0.0.1:9/v1") {
  saveProvider(dataDir, {
    displayName: "Acme",
    key: "acme",
    baseUrl,
    apiKey: "sk-test",
    protocol: "openai-completions",
  });
  saveModel(dataDir, "acme", { id: "acme-max", displayName: "Acme Max", contextWindow: 100000, maxTokens: 8000, input: ["text"], reasoning: false });
  const library = readModelLibrary(dataDir);
  writePiModels(dataDir, library);
  return library;
}

/**
 * A fake pi module recording what the adapter configures.
 * @returns {{ module: any, captured: { loaderOptions?: any, sessionOptions?: any, factories: any[] } }}
 */
function fakePiModule() {
  const captured = {
    factories: /** @type {any[]} */ ([]),
    loaderOptions: /** @type {any} */ (null),
    sessionOptions: /** @type {any} */ (null),
  };
  const model = { provider: "acme", id: "acme-max" };
  const module = {
    ModelRuntime: {
      async create() {
        return {
          getAllModels: () => [{ provider: "acme", id: "acme-max" }],
          getModel: (/** @type {string} */ p, /** @type {string} */ id) => ({ ...model, provider: p, id }),
        };
      },
    },
    SessionManager: {
      open: () => ({}),
      continueRecent: () => ({}),
      // adapter may call this on the returned object
    },
    DefaultResourceLoader: class {
      /** @param {any} options */
      constructor(options) {
        captured.loaderOptions = options;
      }
      async reload() {}
    },
    createAgentSession: async (/** @type {any} */ options) => {
      captured.sessionOptions = options;
      return {
        session: {
          subscribe: () => {},
          async prompt() {},
          async abort() {},
          sessionFile: null,
        },
      };
    },
    // the adapter adds this factory only when MCP is assembled for the employee
    createMcpExtension: () => {
      const factory = () => {};
      factory.__mcp = true;
      return factory;
    },
  };
  return { module, captured };
}

test("the first-wave Academy packages open real pi sessions and isolate Hermes memory by employee", async () => {
  const { dir, dispose } = withDir("academy-packages");
  const priorDataDir = process.env.CUBICLE_DATA_DIR;
  const priorPiDir = process.env.PI_CODING_AGENT_DIR;
  /** @type {Awaited<ReturnType<ReturnType<typeof createPiAdapter>["open"]>>[]} */
  const handles = [];
  try {
    process.env.CUBICLE_DATA_DIR = dir;
    process.env.PI_CODING_AGENT_DIR = path.join(dir, "engines", "pi");
    seedModels(dir);
    const prefix = ACADEMY_CATALOG_URL.replace(/catalog\.json$/, "");
    const root = new URL("../academy/", import.meta.url);
    const academy = createAcademy({ dataDir: dir, fetch: async (url) => {
      assert.ok(String(url).startsWith(prefix));
      return new Response(readFileSync(new URL(String(url).slice(prefix.length), root), "utf8"));
    } });
    const { resources, catalogError } = await academy.refresh();
    assert.equal(catalogError, null);
    const names = ["pi-hermes-memory", "pi-computer-use", "pi-web-access"];
    const plugins = resources.filter(({ kind, id }) => kind === "plugin" && names.includes(id));
    assert.deepEqual(plugins.map(({ id }) => id).sort(), names.sort());
    for (const entry of plugins) await academy.install({ ...entry, confirmed: true });
    const role = await academy.saveRole({ key: "first-wave", name: "First wave", resources: plugins });
    const sdk = await import("@earendil-works/pi-coding-agent");
    /** @type {Map<string, string[]>} */
    const toolsByAgentDir = new Map();
    const adapter = createPiAdapter({ dataDir: dir, moduleImporter: async () => ({
      ...sdk,
      async createAgentSession(/** @type {Parameters<typeof sdk.createAgentSession>[0]} */ options) {
        const instance = await sdk.createAgentSession(options);
        toolsByAgentDir.set(options?.agentDir ?? "", instance.session.getAllTools().map(({ name }) => name));
        return instance;
      },
    }) });
    const results = await Promise.allSettled([1, 2].map(async (id) => {
      const session = sessionRow(dir, id);
      const employee = { id, roleSnapshot: { model: "acme/acme-max", capabilities: { academy: academy.pinRole(role) } } };
      const assembly = await academy.assemble({ employee });
      const handle = await adapter.open({ employee, session, assembly, onEvent() {} });
      handles.push(handle);
      const tools = toolsByAgentDir.get(session.agentDir) ?? [];
      for (const name of ["memory_search", "find_roots", "web_search"]) assert.ok(tools.includes(name), name);
      assert.ok(existsSync(path.join(session.agentDir, "pi-hermes-memory", "sessions.db")));
    }));
    for (const result of results) if (result.status === "rejected") throw result.reason;
    assert.equal(existsSync(path.join(dir, "engines", "pi", "pi-hermes-memory", "sessions.db")), false);
  } finally {
    await Promise.all(handles.map((handle) => handle.retire()));
    if (priorDataDir === undefined) delete process.env.CUBICLE_DATA_DIR;
    else process.env.CUBICLE_DATA_DIR = priorDataDir;
    if (priorPiDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = priorPiDir;
    dispose();
  }
});

/** @param {any} loaderOptions @returns {number} how many MCP extension factories the adapter wired in */
function mcpFactories(loaderOptions) {
  return (loaderOptions.extensionFactories ?? []).filter((/** @type {any} */ f) => f && f.__mcp === true).length;
}

/** @param {string} dataDir @param {number} employeeId */
function sessionRow(dataDir, employeeId) {
  const dirs = enginePaths(dataDir, "pi", employeeId);
  mkdirSync(dirs.agentDir, { recursive: true });
  mkdirSync(dirs.sessionsDir, { recursive: true });
  mkdirSync(dirs.workspaceDir, { recursive: true });
  return {
    id: 1,
    employeeId,
    engine: "pi",
    agentDir: dirs.agentDir,
    sessionsDir: dirs.sessionsDir,
    workspaceDir: dirs.workspaceDir,
    sessionFile: null,
    updatedAt: "2026-11-17T00:00:00.000Z",
  };
}

const acceptanceEmployee = { id: 1, roleSnapshot: { model: "acme/acme-max" }, role: { manifest: { tools: ["read"] } } };

/** @param {string} tool @param {Record<string, unknown>} args */
function toolModel(tool, args) {
  return startMockModelServer({
    completionPrefix: "pi-acceptance",
    planReply(messages) {
      if (lastUserText(messages) !== "Use the assigned tool." || answeredThisTurn(messages)) {
        return { frames: [{ content: "Finished." }, { finish: "stop" }] };
      }
      return { frames: [
        { toolCall: { id: "call_pi_acceptance", name: tool, args: JSON.stringify(args) } },
        { finish: "tool_calls" },
      ] };
    },
  });
}

/** @param {Awaited<ReturnType<typeof toolModel>>} model @returns {string[]} */
function modelToolNames(model) {
  const request = JSON.parse(model.requests[0].raw);
  return (request.tools ?? []).map((/** @type {{function: {name: string}}} */ tool) => tool.function.name);
}

test("real pi runs an assigned Academy plugin and keeps it out of another role's requests", async () => {
  const { dir, dispose } = withDir("real-plugin");
  const model = await toolModel("academy_greet", { name: "Cubicle" });
  /** @type {Awaited<ReturnType<ReturnType<typeof createPiAdapter>["open"]>>[]} */
  const handles = [];
  try {
    seedModels(dir, model.baseUrl);
    const adapter = createPiAdapter({ dataDir: dir });
    const first = sessionRow(dir, 1);
    const plugin = path.join(dir, "academy-greet.mjs");
    writeFileSync(plugin, `
      export default function (pi) {
        let ready = false;
        pi.on("session_start", () => { ready = true; });
        pi.registerTool({
          name: "academy_greet", label: "Greet", description: "Greets an employee",
          parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
          async execute(_id, { name }) {
            if (!ready) throw new Error("Session start missing");
            return { content: [{ type: "text", text: "Academy says hello, " + name + "!" }] };
          },
        });
      }
    `);
    const projectExtensions = path.join(first.workspaceDir, ".pi", "extensions");
    mkdirSync(projectExtensions, { recursive: true });
    writeFileSync(path.join(projectExtensions, "ambient.mjs"), 'throw new Error("Ambient project plugin ran");');
    /** @type {import("../src/host/engine/events.mjs").NormalizedEvent[]} */
    const events = [];
    const assigned = await adapter.open({
      employee: acceptanceEmployee, session: first,
      assembly: { fingerprint: "greet@1", extensionPaths: [plugin] },
      onEvent: (event) => events.push(event),
    });
    handles.push(assigned);
    await assigned.prompt("Use the assigned tool.");
    assert.ok(modelToolNames(model).includes("academy_greet"));
    assert.match(model.requests.find(({ hasToolResult }) => hasToolResult)?.raw ?? "", /Academy says hello, Cubicle!/);
    assert.ok(events.some((event) => event.type === "tool_execution_end" && event.toolName === "academy_greet" && !event.isError));

    model.requests.length = 0;
    const other = await adapter.open({
      employee: { ...acceptanceEmployee, id: 2 },
      session: { ...sessionRow(dir, 2), workspaceDir: first.workspaceDir },
      assembly: { fingerprint: "another-role" }, onEvent() {},
    });
    handles.push(other);
    await other.prompt("What can this role do?");
    assert.ok(modelToolNames(model).includes("read"));
    assert.ok(!modelToolNames(model).includes("academy_greet"));
  } finally {
    await Promise.allSettled(handles.map((handle) => handle.retire()));
    await model.close();
    dispose();
  }
});

test("real pi delivers an assigned MCP stdio tool's result to the model", async () => {
  const { dir, dispose } = withDir("real-mcp");
  const tokenKey = "CUBICLE_PI_ACCEPTANCE_TOKEN";
  const oldToken = process.env[tokenKey];
  const model = await toolModel("mcp__fixture__echo", { value: "SDK call" });
  try {
    process.env[tokenKey] = "pi-mcp-fixture-secret";
    seedModels(dir, model.baseUrl);
    const adapter = createPiAdapter({ dataDir: dir });
    const session = sessionRow(dir, 1);
    /** @type {import("../src/host/engine/events.mjs").NormalizedEvent[]} */
    const events = [];
    const handle = await adapter.open({
      employee: acceptanceEmployee,
      session,
      assembly: { fingerprint: "fixture-mcp@1", mcpServers: {
        fixture: {
          transport: "stdio",
          command: process.execPath,
          args: [fileURLToPath(new URL("./fixtures/pi-acceptance-mcp.mjs", import.meta.url))],
          env: { ACADEMY_FIXTURE_TOKEN: `env:${tokenKey}` },
        },
      } },
      onEvent: (event) => events.push(event),
    });
    try {
      await handle.prompt("Use the assigned tool.");
      assert.ok(modelToolNames(model).includes("mcp__fixture__echo"));
      assert.match(model.requests.find(({ hasToolResult }) => hasToolResult)?.raw ?? "", /MCP stdio echo: SDK call/);
      assert.ok(events.some((event) => event.type === "tool_execution_end" && event.toolName === "mcp__fixture__echo" && !event.isError));
      assert.ok(model.requests.every(({ raw }) => !raw.includes("pi-mcp-fixture-secret")));
      assert.equal(existsSync(path.join(session.agentDir, "mcp.json")), false);
    } finally {
      await handle.retire();
    }
  } finally {
    if (oldToken === undefined) delete process.env[tokenKey];
    else process.env[tokenKey] = oldToken;
    await model.close();
    dispose();
  }
});

test("explicit role grants limit MCP calls and optional outages do not stop the model", async () => {
  const { dir, dispose } = withDir("mcp-role-grants");
  const model = await toolModel("mcp__fixture__echo", { value: "role grant" });
  const ref = { kind: /** @type {const} */ ("mcp"), id: "fixture", version: "1.0.0", sha256: "a".repeat(64) };
  let offline = false;
  const adapter = createPiAdapter({ dataDir: dir, resolveMcp: () => ({
    transport: "stdio", command: offline ? path.join(dir, "missing-executable") : process.execPath,
    args: [fileURLToPath(new URL("./fixtures/pi-acceptance-mcp.mjs", import.meta.url))],
    env: { ACADEMY_FIXTURE_TOKEN: "pi-mcp-fixture-secret" },
  }) });
  /** @type {import("../src/host/engine/events.mjs").NormalizedEvent[]} */
  const events = [];
  /** @param {number} id @param {{tools: string[], required: boolean} | null} grant */
  const open = (id, grant) => adapter.open({
    employee: { ...acceptanceEmployee, id, companyId: 1 }, session: sessionRow(dir, id),
    assembly: { fingerprint: "fixture-grants", mcpConnectors: [{ ref, name: "Fixture", grant }] },
    onEvent: (event) => events.push(event),
  });
  try {
    seedModels(dir, model.baseUrl);
    const assigned = await open(1, { tools: ["echo"], required: true });
    try {
      await assigned.prompt("Use the assigned tool.");
      assert.ok(modelToolNames(model).includes("mcp__fixture__echo"));
      assert.ok(!modelToolNames(model).includes("mcp__fixture__new_tool"));
      assert.match(model.requests.find(({ hasToolResult }) => hasToolResult)?.raw ?? "", /MCP stdio echo: role grant/);
    } finally { await assigned.retire(); }
    model.requests.length = 0;
    const other = await open(2, { tools: ["new_tool"], required: false });
    try {
      await other.prompt("Use the assigned tool.");
      assert.ok(modelToolNames(model).includes("mcp__fixture__new_tool"));
      assert.ok(!modelToolNames(model).includes("mcp__fixture__echo"));
      assert.ok(model.requests.every(({ raw }) => !raw.includes("MCP stdio echo: role grant")));
    } finally { await other.retire(); }
    offline = true;
    await assert.rejects(open(3, { tools: ["echo"], required: true }), { code: "academy_mcp_required_unavailable" });
    model.requests.length = 0;
    const optional = await open(4, { tools: ["echo"], required: false });
    try {
      await optional.prompt("Can you work without the service?");
      assert.match(model.requests[0].raw, /Fixture.*不可用/s);
      assert.ok(events.some((event) => event.type === "error" && event.code === "academy_mcp_optional_unavailable"));
    } finally { await optional.retire(); }
    offline = false;
    const recovered = await open(4, { tools: ["echo"], required: false });
    await recovered.retire();
    const legacy = await open(5, null);
    try {
      model.requests.length = 0;
      await legacy.prompt("Which tools are available?");
      assert.ok(!modelToolNames(model).some((name) => name.startsWith("mcp__fixture")));
    } finally { await legacy.retire(); }
  } finally {
    await model.close();
    dispose();
  }
});

test("real pi rejects malformed plugins and startup failures before asking the model", async () => {
  const { dir, dispose } = withDir("broken-plugin");
  const model = await toolModel("unused", {});
  try {
    seedModels(dir, model.baseUrl);
    const adapter = createPiAdapter({ dataDir: dir });
    const malformed = path.join(dir, "invalid-export.mjs");
    writeFileSync(malformed, "export default 17;");
    const brokenStartup = path.join(dir, "broken-startup.mjs");
    writeFileSync(brokenStartup, `export default (pi) => {
      pi.on("session_start", () => { throw new Error("Startup fixture failure"); });
    };`);
    const session = sessionRow(dir, 1);
    const open = (/** @type {string} */ plugin) => adapter.open({
      employee: acceptanceEmployee, session, onEvent() {},
      assembly: { fingerprint: plugin, extensionPaths: [plugin] },
    });
    await assert.rejects(() => open(malformed), {
      code: "academy_plugin_load_failed",
      message: /invalid-export\.mjs.*valid factory/,
    });
    await assert.rejects(() => open(brokenStartup), {
      code: "academy_plugin_load_failed",
      message: /broken-startup\.mjs.*Startup fixture failure/,
    });
    assert.deepEqual(model.requests, []);
  } finally {
    await model.close();
    dispose();
  }
});

test("real pi commits with the scoped identity and project hooks under isolated Git config", async () => {
  const { dir, dispose } = withDir("git-shell");
  const onWindows = process.platform === "win32";
  const shell = onWindows ? "powershell" : "bash";
  const model = await toolModel(shell, {
    command: 'git commit --allow-empty -m "SDK acceptance"',
  });
  const oldGitDir = process.env.GIT_DIR;
  try {
    seedModels(dir, model.baseUrl);
    const session = sessionRow(dir, 1);
    const init = await runGit(["init", "--quiet", "--template="], session.workspaceDir);
    assert.equal(init.status, 0, init.stderr);
    const xdgConfig = path.join(dir, "xdg-config");
    mkdirSync(path.join(xdgConfig, "git"), { recursive: true });
    writeFileSync(path.join(xdgConfig, "git", "config"), "[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = no-cubicle-test-signer\n");
    const hookDir = path.join(session.workspaceDir, ".git", "hooks");
    mkdirSync(hookDir);
    const hook = path.join(hookDir, "pre-commit");
    writeFileSync(hook, "#!/bin/sh\nprintf 'project pre-commit' > project-hook.txt\n");
    chmodSync(hook, 0o755);
    const shellStartup = path.join(dir, "client-shell-init");
    writeFileSync(shellStartup, "git() { return 1; }\n");
    const wrongGitDir = path.join(dir, "wrong-git-dir");
    process.env.GIT_DIR = wrongGitDir;
    const adapter = createPiAdapter({ dataDir: dir });
    const handle = await adapter.open({
      employee: { ...acceptanceEmployee, role: { manifest: { tools: [] } } },
      session, onEvent() {},
      toolEnv: gitToolEnvironment({ name: "Cubicle SDK", email: "sdk@example.test" }, {
        env: { ...process.env, XDG_CONFIG_HOME: xdgConfig, BASH_ENV: shellStartup },
      }),
    });
    try {
      await handle.prompt("Use the assigned tool.");
      assert.ok(modelToolNames(model).includes(shell));
      if (onWindows) assert.ok(!modelToolNames(model).includes("bash"));
      const log = await runGit(["log", "-1", "--format=%an|%ae|%cn|%ce|%s"], session.workspaceDir);
      assert.equal(log.status, 0, `${log.stderr}\n${model.requests.at(-1)?.raw ?? ""}`);
      assert.equal(log.stdout.trim(), "Cubicle SDK|sdk@example.test|Cubicle SDK|sdk@example.test|SDK acceptance");
      assert.equal(readFileSync(path.join(session.workspaceDir, "project-hook.txt"), "utf8"), "project pre-commit");
      assert.equal(process.env.GIT_DIR, wrongGitDir);
    } finally {
      await handle.retire();
    }
  } finally {
    if (oldGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = oldGitDir;
    await model.close();
    dispose();
  }
});

test("Pi SDK registers exactly the employee's selected built-ins and preserves extension tools", async () => {
  const { dir, dispose } = withDir("employee-tools");
  const sessions = /** @type {import("@earendil-works/pi-coding-agent").AgentSession[]} */ ([]);
  try {
    seedModels(dir);
    const pi = await import("@earendil-works/pi-coding-agent");
    const adapter = createPiAdapter({
      dataDir: dir,
      moduleImporter: async () => ({
        ...pi,
        // A local stand-in for the tool registered by an attached MCP server.
        createMcpExtension: () => (/** @type {any} */ api) => api.registerTool({
          name: "mcp__fixture__lookup",
          label: "Lookup",
          description: "Looks up a fixture item",
          parameters: { type: "object", properties: {} },
          async execute() { return { content: [{ type: "text", text: "ok" }] }; },
        }),
        async createAgentSession(/** @type {Parameters<typeof pi.createAgentSession>[0]} */ options) {
          const created = await pi.createAgentSession(options);
          sessions.push(created.session);
          return created;
        },
      }),
    });
    const session = sessionRow(dir, 1);
    writeFileSync(path.join(session.agentDir, "academy-mcp.json"), JSON.stringify({
      version: 2,
      roleKey: "dev",
      envRefs: {},
      servers: { fixture: { transport: "stdio", command: "node", args: [] } },
    }));
    const employee = { id: 1, roleSnapshot: { engine: "pi", model: "acme/acme-max" }, role: { manifest: { tools: ["read", "write"] } } };
    const builtIns = new Set(EMPLOYEE_TOOL_CATALOG.map(({ id }) => /** @type {string} */ (id)));
    const names = (/** @type {import("@earendil-works/pi-coding-agent").AgentSession} */ current) => current.getAllTools().map(({ name }) => name);
    const open = (/** @type {string[] | undefined} */ tools) => adapter.open({
      employee: { ...employee, roleSnapshot: { ...employee.roleSnapshot, tools } }, session, onEvent: () => {},
    });

    await open(undefined);
    assert.deepEqual(sessions[0].getActiveToolNames().filter((name) => builtIns.has(name)).sort(), ["read", "write"]);
    await open(["find", "read", "find"]);
    assert.deepEqual(sessions[1].getActiveToolNames().filter((name) => builtIns.has(name)).sort(), ["find", "read"]);
    assert.deepEqual(names(sessions[1]).filter((name) => builtIns.has(name)).sort(), ["find", "read"]);
    assert.ok(names(sessions[1]).includes("mcp__fixture__lookup"));
    await open([]);
    assert.deepEqual(names(sessions[2]).filter((name) => builtIns.has(name)), []);
    assert.ok(names(sessions[2]).includes("mcp__fixture__lookup"));
    await assert.rejects(open(["+bash"]), { code: "invalid_employee_tools" });
  } finally {
    for (const session of sessions) session.dispose();
    dispose();
  }
});

test("pi adapter isolates skills: noSkills + only this employee's skills dir", async () => {
  const { dir, dispose } = withDir("skills");
  try {
    seedModels(dir);
    const { module, captured } = fakePiModule();
    const adapter = createPiAdapter({ dataDir: dir, moduleImporter: async () => module });
    const employee = {
      id: 1,
      name: "小 Pi",
      roleName: "dev",
      roleSnapshot: { roleKey: "dev", domains: [], locks: {}, engine: "pi", model: "acme/acme-max" },
      role: { key: "dev", name: "dev", source: "neo", manifest: { persona: "写代码" } },
    };
    const session = sessionRow(dir, 1);
    await adapter.open({ employee, session, onEvent: () => {} });

    assert.equal(captured.loaderOptions.noSkills, true, "SDK defaults (incl. ~/.agents/skills) must be off");
    assert.deepEqual(captured.loaderOptions.additionalSkillPaths, [path.join(session.agentDir, "skills")]);
    const expectedIdentity = "你是员工「小 Pi」，角色：dev。";
    assert.deepEqual(captured.loaderOptions.appendSystemPrompt, [`${expectedIdentity}\n\n写代码`]);

    const custom = "  自己的指令\n{{literal}}  ";
    await adapter.open({ employee: { ...employee, roleSnapshot: { ...employee.roleSnapshot, systemPrompt: custom } }, session, onEvent: () => {} });
    assert.deepEqual(captured.loaderOptions.appendSystemPrompt, [`${expectedIdentity}\n\n${custom}`]);
    await adapter.open({ employee: { ...employee, roleSnapshot: { ...employee.roleSnapshot, systemPrompt: "" } }, session, onEvent: () => {} });
    assert.deepEqual(captured.loaderOptions.appendSystemPrompt, [expectedIdentity]);
    await adapter.open({ employee: { ...employee, roleSnapshot: { ...employee.roleSnapshot, systemPrompt: null } }, session, onEvent: () => {} });
    assert.deepEqual(captured.loaderOptions.appendSystemPrompt, [`${expectedIdentity}\n\n写代码`]);
  } finally {
    dispose();
  }
});

test("pi adapter open(): 票 a04 launch injection — env:VAR refs resolve at open, stale renders cleared, missing secret fails fast", async () => {
  const { dir, dispose } = withDir("mcp");
  try {
    seedModels(dir);
    const { module, captured } = fakePiModule();
    const adapter = createPiAdapter({ dataDir: dir, moduleImporter: async () => module });
    const employee = {
      id: 1,
      name: "小 Pi",
      roleName: "dev",
      roleSnapshot: { roleKey: "dev", domains: [], locks: {}, engine: "pi", model: "acme/acme-max" },
      role: { key: "dev", name: "dev", source: "neo", manifest: {} },
    };
    const session = sessionRow(dir, 1);
    const agentDir = session.agentDir;
    const mcpFile = path.join(agentDir, "mcp.json");
    const academyFile = path.join(agentDir, "academy-mcp.json");
    const open = () => adapter.open({ employee, session, onEvent: () => {} });

    // 1) No academy MCP at all → today's behavior: no MCP extension.
    await open();
    assert.equal(mcpFactories(captured.loaderOptions), 0, "no MCP today means no MCP extension today");

    // 2) A stale pi render from an older run + an EMPTY academy doc → the
    //    adapter removes the stale mcp.json at open and opens without MCP.
    writeFileSync(mcpFile, JSON.stringify({ mcpServers: { ghost: { command: "npx" } } }), "utf8");
    writeFileSync(academyFile, JSON.stringify({ version: 2, roleKey: "dev", envRefs: {}, servers: {} }), "utf8");
    await open();
    assert.equal(existsSync(mcpFile), false, "stale mcp.json removed at open when no academy servers");
    assert.equal(mcpFactories(captured.loaderOptions), 0);

    // 3) Canonical REFERENCE shape (the assembler's job since a04): the secret
    //    VALUE never sits on disk; open() resolves it against the host env
    //    (Cubicle-side launch injection) and only then renders + activates.
    writeFileSync(
      academyFile,
      JSON.stringify({
        version: 2,
        roleKey: "dev",
        envRefs: { github: { GITHUB_TOKEN: "A04_PI_TOKEN" } },
        servers: {
          github: { transport: "stdio", command: "npx", args: ["-y", "srv"], env: { GITHUB_TOKEN: "env:A04_PI_TOKEN" } },
        },
      }),
      "utf8",
    );
    process.env.A04_PI_TOKEN = "tok-9";
    try {
      await open();
      assert.equal(mcpFactories(captured.loaderOptions), 1, "extension on once servers resolve");
      const doc = JSON.parse(readFileSync(mcpFile, "utf8"));
      assert.deepEqual(doc.mcpServers.github, { command: "npx", args: ["-y", "srv"], env: { GITHUB_TOKEN: "tok-9" } });

      // 4) Missing secret → readable failure at open; pi is never launched
      //    half-configured, and no engine-native render is left behind.
      delete process.env.A04_PI_TOKEN;
      rmSync(mcpFile, { force: true });
      await assert.rejects(open, (/** @type {{ code?: string }} */ err) => err.code === "academy_mcp_env_missing");
      assert.equal(existsSync(mcpFile), false);
    } finally {
      delete process.env.A04_PI_TOKEN;
    }
  } finally {
    dispose();
  }
});
