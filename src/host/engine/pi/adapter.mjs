/**
 * pi engine adapter — the SDK host form of decision 14's dual-host protocol.
 *
 * Runs the pi coding-agent SDK inside the AgentHost (utilityProcess), with
 * every path pinned inside the application's private data directory:
 *
 *   Model connections are registered in memory per execution. Standalone
 *   adapters without scoped settings retain the legacy models.json reader.
 *   engines/pi/auth.json        optional BYOK auth store
 *   engines/pi/employee-<id>/   agent dir + session dir + workspace
 *
 * Capability injection: the employee's role persona goes into the system
 * prompt, the role's tool list becomes the session allowlist, and 票 a02's
 * academy assembly lands the role's skills (links in `<agentDir>/skills`,
 * noSkills + additionalSkillPaths) and MCP (the canonical academy-mcp.json
 * holds env:VAR references; at open this adapter resolves them and renders
 * `<agentDir>/mcp.json` + pulls the built-in MCP extension) — per employee,
 * roles never see each other.
 *
 * Runtime policy (ticket 07): an inline pi extension runs the host policy
 * gate at every tool_call — a denied call never executes, and the verdict
 * rides the normalized stream as `policy_blocked` so the工位 can show it.
 * `noExtensions: true` only blocks FILE-based extensions (the user's ~/.pi
 * stays out); inline factories always load — verified against pi 1.5.0's
 * resource loader.
 *
 * The live session is reused across conversations: the resume pointer (pi's
 * session file) is re-opened after a host restart, so a conversation can
 * continue (票 04: 可续).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { appError } from "../../../shared/apperror.mjs";
import { EMPLOYEE_TOOL_CATALOG } from "../../../shared/employee-tools.mjs";
import { derivePiModels, readModelLibrary, resolveModelForManifest } from "../../models/library.mjs";
import { readAcademyMcpDocSync, renderPiMcpJson, resolveMcpEnv } from "../../academy/neo-mcp.mjs";
import { withoutInheritedGitEnvironment } from "../../git/runtime.mjs";
import { employeeToolOverride } from "../employee-tools.mjs";
import { employeeInstructions } from "../instructions.mjs";
import { decideToolAccess } from "../policy.mjs";
import { normalizePiEvent } from "./normalize.mjs";
import { prepareMcp } from "./mcp-runtime.mjs";

/** The provider key the app's own models.json must declare (BYOK, decision 04). */
const PROVIDER_KEY = "cubicle";

// Academy extensions installed outside the application can read the employee
// data root during factory initialization. Concurrent session opens stay scoped.
const pluginContextKey = Symbol.for("cubicle.academy.plugin-context");
/** @type {AsyncLocalStorage<{employeeAgentDir: string, employeeSessionsDir: string}>} */
const pluginContext = new AsyncLocalStorage();
Object.defineProperty(globalThis, pluginContextKey, {
  value: Object.freeze({ getStore: () => pluginContext.getStore() }),
});

/**
 * @typedef {import("../events.mjs").NormalizedEvent} NormalizedEvent
 * @typedef {import("../../store.mjs").EmployeeSessionRow} EmployeeSessionRow
 */

/**
 * @param {object} options
 * @param {string} options.dataDir the app data root
 * @param {() => Promise<any>} [options.moduleImporter] pi module loader (tests swap this)
 * @param {import("./mcp-runtime.mjs").ResolveMcp} [options.resolveMcp]
 */
export function createPiAdapter({ dataDir, moduleImporter, resolveMcp }) {
  /** @type {Promise<any> | null} */
  let piModule = null;

  function loadPi() {
    if (!piModule) {
      piModule = (moduleImporter ?? (() => import("@earendil-works/pi-coding-agent")))();
    }
    return piModule;
  }

  /**
   * Resolve the model for an employee: "default" picks the app-configured
   * provider's first model; "provider/id" (manifest.model) picks exactly.
   *
   * @param {any} modelRuntime
   * @param {string} requested
   */
  function pickModel(modelRuntime, requested) {
    if (requested && requested !== "default" && requested.includes("/")) {
      const [provider, ...rest] = requested.split("/");
      const model = modelRuntime.getModel(provider, rest.join("/"));
      if (!model) {
        throw appError("engine_model_missing", `model ${requested} is not configured in engines/pi/models.json`);
      }
      return model;
    }
    const mine = modelRuntime
      .getAllModels()
      .find((/** @type {{ provider: string }} */ m) => m.provider === PROVIDER_KEY);
    if (!mine) {
      throw appError(
        "engine_model_missing",
        `no models configured under provider "${PROVIDER_KEY}" in engines/pi/models.json`,
      );
    }
    return modelRuntime.getModel(mine.provider, mine.id);
  }

  /**
   * Inline extension: the policy gate bolted onto pi's tool_call hook.
   * Deny → the call never runs AND the refusal is announced on the
   * normalized stream (票 07: 被策略拒绝时工位有可见提示，不静默).
   *
   * @param {(event: import("../events.mjs").NormalizedEvent) => void} onEvent
   * @param {string} workspaceDir the employee workspace this session is pinned to
   * @returns {(piRuntime: any) => void}
   */
  function policyExtension(onEvent, workspaceDir) {
    return (piRuntime) => {
      piRuntime.on("tool_call", (/** @type {any} */ event) => {
        const verdict = decideToolAccess({ toolName: event.toolName, args: event.input, workspaceDir });
        if (verdict.verdict === "deny") {
          onEvent({
            type: "policy_blocked",
            toolCallId: String(event.toolCallId ?? "unknown"),
            toolName: String(event.toolName ?? "unknown"),
            rule: verdict.rule,
            reason: verdict.reason,
          });
          return { block: true, reason: `策略拦截（${verdict.rule}）：${verdict.reason}` };
        }
        return undefined;
      });
    };
  }

  /**
   * @param {{ employee: any, session: EmployeeSessionRow, instructions?: string, assembly?: import("../run-manager.mjs").AcademyAssembly | null, toolEnv?: NodeJS.ProcessEnv, bindings?: Record<string,unknown>, config?: ReturnType<ReturnType<import("../../scoped-settings.mjs").createScopedSettings>["runtime"]>, onEvent: (event: NormalizedEvent) => void }} input
   * @returns {Promise<{ prompt(text: string): Promise<void>, abort(): Promise<void>, retire(): Promise<void>, sessionFile(): string | null }>}
   */
  async function open({ employee, session, instructions = employeeInstructions(employee), assembly, toolEnv, config, bindings, onEvent }) {
    const pins = /** @type {Record<string, any>} */ (employee?.roleSnapshot ?? {});
    const roleManifest = /** @type {Record<string, any>} */ (employee?.role?.manifest ?? {});
    const override = employeeToolOverride(employee, "pi");

    const engineRoot = path.join(dataDir, "engines", "pi");
    const modelsPath = path.join(engineRoot, "models.json");
    const library = config?.library ?? readModelLibrary(dataDir);
    const resolved = resolveModelForManifest(library, "pi", pins);
    if (!config && !existsSync(modelsPath)) {
      throw appError(
        "engine_not_configured",
        "pi 的派生模型配置还没生成：去「设置 → 模型」保存一次模型。",
      );
    }
    const authPath = path.join(engineRoot, "auth.json");

    const pi = await loadPi();

    // Created per open so a model-library edit lands on the next conversation.
    const modelRuntime = await pi.ModelRuntime.create({
      modelsPath: config ? null : modelsPath,
      authPath,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    if (config) {
      const provider = resolved.provider;
      if (!provider.apiKey) throw appError("model_key_missing", "请在设置中修复供应商密钥 " + provider.displayName);
      const definition = /** @type {any} */ (derivePiModels({ ...library, providers: [provider] })?.providers[provider.key]);
      delete definition.apiKey;
      modelRuntime.registerProvider(provider.key, definition);
      await modelRuntime.setRuntimeApiKey(provider.key, provider.apiKey);
    }
    const model = pickModel(modelRuntime, resolved.ref);

    // Resume story (decision 14 lifecycle): re-open the stored session file;
    // otherwise continue the newest one in the employee's private dir; a
    // brand-new conversation file comes out of continueRecent when empty.
    const sessionManager =
      session.sessionFile && existsSync(session.sessionFile)
        ? pi.SessionManager.open(session.sessionFile, session.sessionsDir, session.workspaceDir)
        : pi.SessionManager.continueRecent(session.workspaceDir, session.sessionsDir);

    // 票 a02 角色隔离: pi's SDK otherwise folds in the machine's global skill
    // roots (~/.agents/skills & friends — 串味). `noSkills: true` turns every
    // default off; `additionalSkillPaths` re-enables exactly this employee's
    // skills dir — the junction links the academy assembler put there.
    const skillsDir = path.join(session.agentDir, "skills");
    mkdirSync(skillsDir, { recursive: true });
    // 票 a04 MCP (launch injection): the academy assembler leaves an
    // env:VAR-REFERENCE file (academy-mcp.json). At engine open we resolve
    // the references against this process' env (missing secret = readable
    // academy_mcp_env_missing — the run fails before the model is asked)
    // and render the pi-native <agentDir>/mcp.json; the built-in MCP
    // extension is only pulled in when servers exist. No academy file →
    // stale renders are removed and the employee behaves exactly as before.
    const defaultShell = process.platform === "win32" ? "powershell" : "bash";
    const settingsManager = pi.SettingsManager?.inMemory({
      defaultTools: ["read", defaultShell, "edit", "write"],
    }, { projectTrusted: false });
    const academyServers = resolveMcp || assembly?.mcpConnectors ? null : assembly
      ? assembly.mcpServers ?? null
      : readAcademyMcpDocSync(path.join(session.agentDir, "academy-mcp.json"));
    const extensionFactories = [policyExtension(onEvent, session.workspaceDir)];
    const mcpFile = path.join(session.agentDir, "mcp.json");
    if (academyServers && Object.keys(academyServers).length > 0) {
      if (typeof pi.createMcpExtension !== "function") throw appError("academy_mcp_unavailable", "当前内置 pi 无法加载 MCP");
      const resolvedServers = resolveMcpEnv(academyServers, process.env);
      if (!assembly) {
        writeFileSync(mcpFile, renderPiMcpJson(resolvedServers), "utf8");
        if (process.platform !== "win32") chmodSync(mcpFile, 0o600);
      }
      const servers = Object.entries(resolvedServers).map(([name, { transport, ...config }]) => ({
        name,
        config: { ...config, type: transport, exposure: "direct" },
        source: mcpFile,
        scope: "global",
      }));
      extensionFactories.push(pi.createMcpExtension({
        loadConfig: () => ({ servers, errors: [], autoEnableCodemode: false }),
        logPath: path.join(session.agentDir, "mcp.log"),
      }));
    } else {
      rmSync(mcpFile, { force: true });
    }

    /** @type {ReturnType<typeof appError> | null} */
    let lostRequired = null;
    /** @type {(() => void) | undefined} */
    let stopPrompt;
    const mcp = await prepareMcp({ connectors: assembly?.mcpConnectors ?? [], cwd: session.workspaceDir,
      companyId: employee.companyId, resolve: resolveMcp && ((ref, id) => resolveMcp(ref, id, { groupId: config?.scope.groupId, env: config?.env, bindings })), onDisconnect(name, required) {
        const message = `${name} 已断开。${required ? "请修复连接后继续执行。" : "其余能力仍可使用。"}`;
        const code = required ? "academy_mcp_required_unavailable" : "academy_mcp_optional_unavailable";
        onEvent({ type: "error", code, message });
        if (required) {
          lostRequired = appError(code, message);
          stopPrompt?.();
        }
      } });
    try {
      const extensionPaths = assembly?.extensionPaths ?? [];
      const resourceLoader = new pi.DefaultResourceLoader({
        cwd: session.workspaceDir,
        agentDir: session.agentDir,
        settingsManager,
        appendSystemPrompt: [instructions, ...mcp.warnings],
        noExtensions: true,
        noSkills: true,
        noPromptTemplates: true,
        noThemes: true,
        additionalSkillPaths: assembly?.skillPaths ?? [skillsDir],
        additionalExtensionPaths: extensionPaths,
        extensionFactories,
      });
      const scope = Object.freeze({ employeeAgentDir: session.agentDir, employeeSessionsDir: session.sessionsDir });
      await pluginContext.run(scope, () => resourceLoader.reload());
      const loadErrors = resourceLoader.getExtensions?.().errors ?? [];
      if (loadErrors.length > 0) {
        const detail = loadErrors.map((/** @type {{path:string,error:string}} */ entry) => `${entry.path}: ${entry.error}`).join("\n");
        throw appError("academy_plugin_load_failed", `无法加载 pi 扩展\n${detail}`);
      }

      const inheritedTools = Array.isArray(roleManifest.tools) ? /** @type {string[]} */ (roleManifest.tools) : [];
      // Pi replays tool changes from the transcript when resuming. Its modifiers
      // apply our selection to that replay, and exclusions prevent old built-ins
      // from being registered again. MCP keeps its own registration behavior.
      const toolSelection = override ?? (inheritedTools.length > 0 ? inheritedTools : undefined);
      const toolOptions = toolSelection === undefined ? {} : {
        noTools: "builtin",
        tools: EMPLOYEE_TOOL_CATALOG.map(({ id }) => `${toolSelection.includes(id) ? "+" : "-"}${id}`),
        excludeTools: EMPLOYEE_TOOL_CATALOG.map(({ id }) => id).filter((id) => !toolSelection.includes(id)),
      };

      const selectedShells = toolSelection ?? [defaultShell];
      const toolNames = new Set(Object.keys(toolEnv ?? {}).map(name => name.toUpperCase()));
      /** @param {import("@earendil-works/pi-coding-agent").BashSpawnContext} context */
      const spawnHook = (context) => ({
        ...context,
        env: {
          ...Object.fromEntries(Object.entries(withoutInheritedGitEnvironment(context.env))
            .filter(([key]) => process.platform !== "win32" || !toolNames.has(key.toUpperCase()))),
          ...toolEnv,
        },
      });
      const customTools = toolEnv ? [
        ...(selectedShells.includes("bash") ? [pi.createBashToolDefinition(session.workspaceDir, { spawnHook })] : []),
        ...(selectedShells.includes("powershell") ? [pi.createPowerShellToolDefinition(session.workspaceDir, { spawnHook })] : []),
      ] : [];

      const created = await pi.createAgentSession({
        cwd: session.workspaceDir,
        agentDir: session.agentDir,
        modelRuntime,
        model,
        sessionManager,
        settingsManager,
        resourceLoader,
        customTools: [...customTools, ...mcp.tools],
        ...toolOptions,
        ...(resolved.reasoningEffort ? { thinkingLevel: /** @type {any} */ (resolved.reasoningEffort) } : {}),
      });
      const agentSession = created.session;
      /** @type {string[]} */
      const startupErrors = [];
      let binding = true;
      try {
        await agentSession.bindExtensions?.({
          mode: "rpc",
          onError(/** @type {{ extensionPath: string, error: string }} */ failure) {
            const message = `${failure.extensionPath}: ${failure.error}`;
            if (binding) startupErrors.push(message);
            else onEvent({ type: "error", code: "academy_plugin_error", message });
          },
        });
        if (startupErrors.length > 0) {
          throw appError("academy_plugin_load_failed", startupErrors.join("\n"));
        }
      } catch (error) {
        try {
          await agentSession.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
        } finally {
          agentSession.dispose();
        }
        throw error;
      } finally {
        binding = false;
      }

      agentSession.subscribe((/** @type {unknown} */ rawEvent) => {
        for (const event of normalizePiEvent(rawEvent)) onEvent(lostRequired && event.type === "agent_end"
          ? { ...event, status: "failed" } : event);
      });
      for (const message of mcp.warnings) onEvent({ type: "error", code: "academy_mcp_optional_unavailable", message });

      return {
        async prompt(text) {
          if (lostRequired) throw lostRequired;
          stopPrompt = () => { void Promise.resolve(agentSession.abort()).catch(() => {}); };
          try { await agentSession.prompt(text); }
          finally { stopPrompt = undefined; }
          if (lostRequired) throw lostRequired;
        },
        async abort() {
          await agentSession.abort();
        },
        async retire() {
          try {
            await agentSession.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
          } finally {
            agentSession.dispose();
            await mcp.close();
          }
        },
        sessionFile() {
          return agentSession.sessionFile ?? sessionManager.getSessionFile() ?? null;
        },
      };
    } catch (error) {
      await mcp.close();
      throw error;
    }
  }

  return {
    open,
    /**
     * models.json 指纹：run-manager 用它判断已打开的 SDK 会话是否还代表
     * 当前 BYOK 配置（否则改模型后要到重启才生效）。
     *
     * @returns {string | null}
     */
    configFingerprint() {
      try {
        const stat = statSync(path.join(dataDir, "engines", "pi", "models.json"));
        return `${stat.mtimeMs}:${stat.size}`;
      } catch {
        return null;
      }
    },
    /**
     * 票 10 capability: pi persists its conversation as a session file and
     * re-opens it (SessionManager.open / continueRecent — proven across host
     * restarts since ticket 04), so a recorded pointer means 续跑 is real.
     */
    resumes: true,
    /** Load the pi module (and pay its import cost) before the first run. */
    warm() {
      void loadPi().catch(() => {
        piModule = null; // let the next open retry a failed load
      });
    },
  };
}
