/**
 * AgentHost command/query bus.
 *
 * The host's only door: main forwards typed invoke envelopes in, this answers
 * with a reply envelope plus any domain events that the mutation produced.
 * Handlers never touch processes or transport — just the store.
 */
import { createReply, createErrorReply, createEvent, TOPICS } from "../shared/envelope.mjs";
import { appError } from "../shared/apperror.mjs";
import { readRolePackageFile, stageRolePackage } from "./academy/role-package-files.mjs";
import { readCapabilitySelection, readEmployeeTools, readSystemPrompt } from "./employee-config.mjs";
import { draftTask, rejectPrompt, resumePrompt, taskPrompt } from "./task/playbook.mjs";
import { randomUUID } from "node:crypto";
import { EMPTY_GIT_BASE } from "../shared/git-baseline.mjs";
import { gitToolEnvironment } from "./git/runtime.mjs";
import { emptyWorkspaceDirectory, initializeEmptyWorkspace } from "./git/init-workspace.mjs";
import { employeeWorkspaceDir } from "./engine/paths.mjs";
import { DEFAULT_SCHEDULE, validateSchedule } from "./duty/schedule.mjs";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import {
  deleteModel,
  deleteProvider,
  publicModelLibrary,
  readModelLibrary,
  resolveModelForManifest,
  saveModel,
  saveProvider,
  setDefaults,
  testStoredModel,
  writePiModels,
} from "./models/library.mjs";

/**
 * @typedef {import("../shared/envelope.mjs").InvokeEnvelope} InvokeEnvelope
 * @typedef {import("../shared/envelope.mjs").ReplyEnvelope} ReplyEnvelope
 * @typedef {import("../shared/envelope.mjs").EventEnvelope} EventEnvelope
 *
 * @typedef {{ reply: ReplyEnvelope, events: EventEnvelope[] }} HandleResult
 */

/**
 * 票 18: the employee's look is presentation, so the host only checks the
 * shape (a short lowercase id). Unknown ids are kept as-is; the renderer
 * falls back to the role's default face rather than rendering nobody.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function readAppearance(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw appError("invalid_payload", "appearance must be a look id");
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > 32) throw appError("invalid_payload", "appearance is too long");
  return trimmed;
}

/**
 * @param {unknown} payload
 * @param {string} field
 * @returns {string}
 */
function requireName(payload, field) {
  const record = /** @type {Record<string, unknown>} */ (payload ?? {});
  const value = record[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw appError("invalid_payload", `${field} must be a non-empty string`);
  }
  return value.trim();
}

/**
 * Strict positive-integer extraction: booleans, strings and floats are all
 * invalid — the bridge carries JSON numbers, so anything else is a bug.
 *
 * @param {unknown} payload
 * @param {string} field
 * @returns {number}
 */
function requirePositiveId(payload, field) {
  const record = /** @type {Record<string, unknown>} */ (payload ?? {});
  const value = record[field];
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw appError("invalid_payload", `${field} must be a positive integer`);
  }
  return value;
}

/**
 * @typedef {object} DutyDoor 票 09: duty runtime 暴露给 service 的三条门。
 * @property {(employeeId: number) => "on" | "grace" | "off"} phaseForEmployee
 * @property {(companyId: number, mode: "on" | "off") => { phase: "on" | "grace" | "off" }} applyOverride
 * @property {() => Promise<number>} pauseAll
 *
 * @param {{
 *   store: ReturnType<import("./store.mjs").openStore>,
 *   settings?: ReturnType<import("./scoped-settings.mjs").createScopedSettings>,
 *   hostInfo: { pid: number, startedAt: string },
 *   runManager?: ReturnType<import("./engine/run-manager.mjs").createRunManager>,
 *   git?: Pick<import("./git/reader.mjs").GitReader, "head" | "audit" | "workspace">,
 *   taskWorktrees?: ReturnType<import("./git/worktrees.mjs").createTaskWorktrees>,
 *   duty?: DutyDoor,
 *   academy?: ReturnType<import("./academy/native.mjs").createAcademy>,
 * }} deps
 */
export function createService({ store, settings, hostInfo, runManager, git, duty, academy, taskWorktrees }) {
  /** @param {import("./store.mjs").RoleRow} role @param {import("./employee-config.mjs").EmployeeCapabilities} [current] @param {number} [companyId] @param {number|null} [groupId] */
  async function employeeCatalog(role, current, companyId, groupId) {
    if (academy) return academy.employeeCatalog(role, current, companyId, groupId ? { groupId, env: settings?.runtime({ companyId, groupId }).env } : undefined);
    return { skills: [], mcpServers: [], systemPrompt: role.manifest.persona, tools: role.manifest.tools };
  }

  /** @param {import("./store.mjs").RoleRow} role @param {ReturnType<typeof readCapabilitySelection>} [selection] @param {import("./employee-config.mjs").EmployeeCapabilities} [current] */
  function pinAcademy(role, selection, current) {
    const pin = requireAcademy().pinRole(role, selection, current);
    const keys = (/** @type {string} */ kind) => pin.resources.filter((ref) => ref.kind === kind)
      .map((ref) => `${ref.kind}:${ref.id}@${ref.version}`);
    return { skills: keys("skill"), mcpServers: keys("mcp"), plugins: keys("plugin"), academy: pin };
  }

  /** 引擎运行方法共用同一道闸门：没有 run manager 就没有 run.*。 */
  function requireRunManager() {
    if (!runManager) throw appError("engine_unavailable", "引擎运行时未启动");
    return runManager;
  }

  /** 工单方法共用同一道闸门：没有 git 门就没有 task.*。 */
  function requireGit() {
    if (!git) throw appError("git_unavailable", "git 访问未配置：工单需要 git 工作区才能记录起点。");
    return git;
  }

  /** @param {unknown} directory @param {boolean} [offerInitialization] */
  async function readGitWorkspace(directory, offerInitialization = false) {
    const result = await requireGit().workspace(directory);
    if (result.ok) return result;
    if (offerInitialization && result.code === "not_a_git_workspace" && await emptyWorkspaceDirectory(directory)) {
      throw appError("workspace_initialization_required", "可以在所选空目录初始化 Git，确认后继续。");
    }
    throw appError(result.code, result.message);
  }

  /** 学院资源安装与角色装配由宿主管理。 */
  function requireAcademy() {
    if (!academy) throw appError("academy_unavailable", "学院未启动");
    return academy;
  }

  /**
   * 下班闸门（票 09）：下班中的公司不开新的引擎运行 — 「暂停期间不再产生
   * 新的工具调用」的另一半（前一半是引擎 abort）。宽限相位允许：那是给
   * 收尾的窗口。没有接 duty（老测试/降级宿主）时闸门不存在。
   *
   * @param {number} employeeId
   */
  function gateOffDuty(employeeId) {
    if (duty && duty.phaseForEmployee(employeeId) === "off") {
      throw appError("off_duty", "公司正在下班中：先在「上下班」面板点「立即上班」，或等时间表到点自动上班。");
    }
  }

  /** @param {number} companyId */
  function requireCompany(companyId) {
    if (!store.companyExists(companyId)) {
      throw appError("unknown_company", `no company with id ${companyId}`);
    }
  }

  /**
   * 票 10 的中断形状门：任务存在、最近一轮 task_session 是 interrupted、任务
   * 还停在 open（开库自愈落回待办）或 running（09 自愈豁免的形状）。三选
   * （续跑/重跑/放弃）都从这道门进；别的形状诚实报 not_interrupted。
   *
   * @param {number} taskId
   */
  function requireInterruptedShape(taskId) {
    const task = store.taskById(taskId);
    if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
    const latest = store.latestTaskSessionForTask(taskId);
    const shaped = latest?.status === "interrupted" && (task.status === "open" || task.status === "running");
    if (!shaped) {
      throw appError("not_interrupted", "这张工单不在「中断」形状：只有崩溃/强杀留下的 interrupted 任务可以三选。");
    }
    return { task, latest };
  }

  /**
   * Interrupted pi runs are resumable while their session file exists.
   *
   * @param {string} engine
   * @param {string | null | undefined} pointer
   * @returns {{ canResume: boolean, hint: string | null }}
   */
  function resumableVerdict(engine, pointer) {
    if (engine !== "pi") {
      return { canResume: false, hint: `会话来自旧版引擎 ${engine}，请使用内置 pi 重跑。` };
    }
    if (pointer === null || pointer === undefined || String(pointer).length === 0) {
      return { canResume: false, hint: "引擎会话的恢复指针不在（这一轮从没跑完过）：只能重跑。" };
    }
    if (!existsSync(pointer)) {
      return { canResume: false, hint: "引擎的会话文件已经不在了：只能重跑。" };
    }
    return { canResume: true, hint: null };
  }

  /**
   * The resume pointer as the run manager will use it: the interrupted
   * round's employee-session row (same engine ⇒ same row — resume continues
   * exactly that engine session).
   *
   * @param {number} employeeSessionId
   * @returns {string | null}
   */
  function pointerOfEmployeeSession(employeeSessionId) {
    return store.employeeSessionById(employeeSessionId)?.sessionFile ?? null;
  }

  /** Re-derive engine configs after any model-library mutation. */
  function syncDerivedModels() {
    const library = readModelLibrary(store.dataDir);
    try {
      writePiModels(store.dataDir, library);
    } catch {
      // A bad provider entry must not block saving the rest of the library.
    }
  }

  /** @param {Record<string, unknown>} record */
  function requirePiEngine(record) {
    if (record.engine !== undefined && record.engine !== "pi") {
      throw appError("unsupported_engine", "Cubicle 只支持内置 pi 引擎。");
    }
  }

  /**
   * @param {Record<string, unknown>} manifest
   */
  function resolveChoice(manifest, groupId = /** @type {number|null} */ (null)) {
    return resolveModelForManifest(settings ? settings.read(settings.forGroup(groupId)).library : readModelLibrary(store.dataDir), "pi", manifest);
  }

  /**
   * @param {unknown} payload
   * @returns {{ provider: string, model: string, reasoningEffort: string | null } | null}
   */
  function readModelChoice(payload) {
    const record = /** @type {Record<string, unknown>} */ (payload ?? {});
    if (typeof record.provider !== "string" || record.provider.trim().length === 0) return null;
    if (typeof record.model !== "string" || record.model.trim().length === 0) return null;
    const reasoning =
      typeof record.reasoningEffort === "string" && record.reasoningEffort.length > 0 ? record.reasoningEffort : null;
    return {
      provider: record.provider.trim(),
      model: record.model.trim(),
      reasoningEffort: reasoning,
    };
  }

  /**
   * A preflight view of the library with one provider/model removed, used to
   * pick each affected employee's fallback before the delete is committed.
   * @param {string} providerKey
   * @param {string} [modelId]
   */
  function libraryAfterRemoval(providerKey, modelId) {
    const library = readModelLibrary(store.dataDir);
    const providers = library.providers
      .filter((provider) => provider.key !== providerKey)
      .map((provider) => ({ ...provider, models: provider.models.map((model) => ({ ...model })) }));
    if (modelId) {
      for (const provider of library.providers) {
        if (provider.key !== providerKey) continue;
        const kept = provider.models.filter((model) => model.id !== modelId).map((model) => ({ ...model }));
        providers.push({ ...provider, models: kept });
      }
    }
    return { ...library, providers };
  }

  /**
   * Auto-reassign employees that would be orphaned by a delete (Q33 B).
   * Blocks the delete when pi has no compatible fallback.
   * @param {{ id: number, name: string }[]} affected
   * @param {{ providerKey: string, modelId?: string }} removal
   */
  function reassignEmployees(affected, removal) {
    if (affected.length === 0) return [];
    const library = libraryAfterRemoval(removal.providerKey, removal.modelId);
    /** @type {{ employeeId: number, name: string, engine: string, ref: string }[]} */
    const reassigned = [];
    for (const employee of affected) {
      let resolved;
      try {
        resolved = resolveModelForManifest(library, "pi", { provider: "", model: "default" });
      } catch (err) {
        throw appError(
          "model_in_use",
          `${employee.name} 正在使用这个模型。请先为 pi 配置兼容模型再删除。`,
        );
      }
      store.updateEmployee({
        employeeId: employee.id,
        provider: resolved.provider.key,
        model: resolved.model.id,
        reasoningEffort: resolved.reasoningEffort,
      });
      reassigned.push({ employeeId: employee.id, name: employee.name, engine: "pi", ref: resolved.ref });
    }
    return reassigned;
  }

  /** @param {any} body */
  function credentialScope(body) {
    if (settings && body.scope) {
      const { companyId = 0, groupId } = body.scope;
      const { env } = settings.runtime(body.scope);
      return { companyId, context: { groupId, env } };
    }
    const companyId = requirePositiveId(body, "companyId");
    requireCompany(companyId);
    return { companyId, context: { env: settings?.runtime({ companyId }).env } };
  }

  /**
   * @type {Record<string, (payload: unknown) => { payload: unknown, event?: Record<string, unknown> } | Promise<{ payload: unknown, event?: Record<string, unknown> }>>}
   */
  const methods = {
    "settings.scoped.get"(payload) {
      if (!settings) throw appError("settings_unavailable", "设置暂不可用");
      return { payload: settings.read(/** @type {any} */ (payload).scope).view };
    },
    "settings.scoped.set"(payload) {
      if (!settings) throw appError("settings_unavailable", "设置暂不可用");
      const data = /** @type {any} */ (payload);
      return { payload: settings.save(data.scope, data), event: { reason: "settings.scoped.set" } };
    },
    "office.get"(payload) {
      return { payload: { ...store.officeSnapshot(), host: hostInfo } };
    },

    "settings.gitIdentity.get"() {
      return { payload: { identity: store.getGitIdentity() } };
    },

    "settings.gitIdentity.set"(payload) {
      const identity = { name: requireName(payload, "name"), email: requireName(payload, "email") };
      gitToolEnvironment(identity, { env: {}, gitExecutable: "git" });
      return { payload: { identity: store.setGitIdentity(identity) } };
    },

    "company.create"(payload) {
      const name = requireName(payload, "name");
      const company = store.createCompany({ name });
      // Creating is intending: the office follows what the user just made.
      store.setActive({ companyId: company.id });
      return { payload: company, event: { reason: "company.create", companyId: company.id } };
    },

    "projectGroup.create"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      const name = requireName(payload, "name");
      const directory = /** @type {{workspaceRoot?: unknown}} */ (payload ?? {}).workspaceRoot;
      if (!store.companyExists(companyId)) throw appError("unknown_company", `no company with id ${companyId}`);
      const create = (/** @type {string | null} */ workspaceRoot) => {
        const group = store.createProjectGroup({ companyId, name, workspaceRoot });
        store.setActive({ companyId, groupId: group.id });
        const desks = store.listDesks({ groupId: group.id });
        return {
          payload: { group, desks },
          event: { reason: "projectGroup.create", groupId: group.id },
        };
      };
      return directory === undefined || directory === null
        ? create(null)
        : readGitWorkspace(directory, true).then(({ workspaceRoot }) => create(workspaceRoot));
    },

    async "projectGroup.setWorkspace"(payload) {
      const groupId = requirePositiveId(payload, "groupId");
      if (store.groupById(groupId) === null) throw appError("unknown_group", `no project group with id ${groupId}`);
      const directory = /** @type {{workspaceRoot?: unknown}} */ (payload ?? {}).workspaceRoot;
      const { workspaceRoot } = await readGitWorkspace(directory, true);
      const group = store.setProjectGroupWorkspace({ groupId, workspaceRoot });
      return { payload: { group }, event: { reason: "projectGroup.setWorkspace", groupId } };
    },

    /** Called only by main after the native directory confirmation. */
    async "projectGroup.initWorkspace"(payload) {
      const directory = /** @type {{workspaceRoot?: unknown}} */ (payload ?? {}).workspaceRoot;
      const reader = requireGit();
      const current = await reader.workspace(directory);
      if (current.ok && current.workspaceRoot === directory) return { payload: { workspaceRoot: current.workspaceRoot } };
      if (current.ok) throw appError("workspace_changed", "选中的目录已属于其他 Git 工作树，请重新选择。");
      if (current.code !== "not_a_git_workspace") throw appError(current.code, current.message);
      if (typeof directory !== "string") throw appError("invalid_workspace_path", "请选择有效的目录。");
      const scope = /** @type {any} */ (payload).scope ?? {};
      await initializeEmptyWorkspace(directory, settings?.read(scope).identity ?? store.getGitIdentity());
      const { workspaceRoot } = await readGitWorkspace(directory);
      return { payload: { workspaceRoot } };
    },

    "role.list"() {
      return { payload: { roles: store.listRoles() } };
    },

    "employee.list"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      return { payload: { employees: store.listEmployeesForCompany({ companyId }) } };
    },

    async "employee.capabilities"(payload) {
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      if (record.employeeId !== undefined) {
        const employee = store.employeeById(requirePositiveId(payload, "employeeId"));
        if (!employee) throw appError("unknown_employee", "找不到该员工");
        if (!employee.role) throw appError("unknown_role", "找不到该员工的角色");
        const current = record.latest === true ? undefined : employee.roleSnapshot.capabilities;
        return { payload: await employeeCatalog(employee.role, current, employee.companyId, store.groupOfEmployee(employee.id)) };
      }
      const role = store.listRoles().find((entry) => entry.id === requirePositiveId(payload, "roleId"));
      if (!role) throw appError("unknown_role", "找不到该招聘角色");
      return { payload: await employeeCatalog(role, undefined, store.officeSnapshot().activeCompanyId, store.activeGroupId()) };
    },

    "employee.hire"(payload) {
      const deskId = requirePositiveId(payload, "deskId");
      const roleId = requirePositiveId(payload, "roleId");
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      const rawName = record.name;
      if (rawName !== undefined && rawName !== null && typeof rawName !== "string") {
        throw appError("invalid_payload", "name must be a string");
      }
      // 票 18: the look chosen in the wizard. The catalog lives in the
      // renderer (it is presentation), so the host only enforces shape;
      // an unknown id falls back to the role's default face on screen.
      const appearance = readAppearance(record.appearance);
      const role = store.listRoles().find((entry) => entry.id === roleId);
      if (!role) throw appError("unknown_role", `no role with id ${roleId}`);
      const systemPrompt = readSystemPrompt(record.systemPrompt);
      const selection = readCapabilitySelection(record.capabilities);
      requirePiEngine(record);
      const tools = readEmployeeTools(record.tools);
      const explicit = readModelChoice(payload);
      const resolved = resolveChoice({
        provider: explicit?.provider ?? "",
        model: explicit?.model ?? "default",
        reasoningEffort: explicit?.reasoningEffort ?? null,
      }, store.groupOfDesk(deskId));
      /** @param {import("./employee-config.mjs").EmployeeCapabilities} [capabilities] */
      function commit(capabilities) {
        const { employee, desk } = store.hireEmployee({
          deskId,
          roleId,
          name: /** @type {string | undefined} */ (rawName ?? undefined),
          appearance,
          engine: "pi",
          provider: resolved.provider.key,
          model: resolved.model.id,
          reasoningEffort: resolved.reasoningEffort,
          systemPrompt,
          tools,
          capabilities,
        });
        return {
          payload: { employee, desk },
          event: { reason: "employee.hire", employeeId: employee.id, deskId },
        };
      }
      return commit(academy || selection ? pinAcademy(role, selection) : undefined);
    },

    "employee.update"(payload) {
      const employeeId = requirePositiveId(payload, "employeeId");
      const existing = store.employeeById(employeeId);
      if (!existing) throw appError("unknown_employee", `no employee with id ${employeeId}`);
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      if (record.name !== undefined && typeof record.name !== "string") {
        throw appError("invalid_payload", "name must be a string");
      }
      const appearance = readAppearance(record.appearance);
      const systemPrompt = readSystemPrompt(record.systemPrompt);
      const selection = readCapabilitySelection(record.capabilities);
      requirePiEngine(record);
      const tools = readEmployeeTools(record.tools);
      const modelTouched =
        typeof record.provider === "string" ||
        typeof record.model === "string" ||
        typeof record.reasoningEffort === "string" ||
        record.reasoningEffort === null;
      const commit = (/** @type {import("./employee-config.mjs").EmployeeCapabilities | undefined} */ capabilities) => {
        // Personal instructions and resources are independent of model validity.
        const base = { employeeId, name: typeof record.name === "string" ? record.name : undefined, appearance, systemPrompt, capabilities, tools };
        let employee;
        if (modelTouched) {
          const explicit = readModelChoice(record);
          const resolved = resolveChoice({
            provider: explicit?.provider ?? (typeof record.provider === "string" ? record.provider : existing.roleSnapshot.provider ?? ""),
            model: explicit?.model ?? (typeof record.model === "string" ? record.model : existing.roleSnapshot.model ?? "default"),
            reasoningEffort:
              record.reasoningEffort === null
                ? null
                : (explicit?.reasoningEffort ?? existing.roleSnapshot.reasoningEffort ?? null),
          }, store.groupOfEmployee(employeeId));
          employee = store.updateEmployee({
            ...base,
            engine: "pi",
            provider: resolved.provider.key,
            model: resolved.model.id,
            reasoningEffort: resolved.reasoningEffort,
          });
        } else {
          employee = store.updateEmployee(base);
        }
        return { payload: { employee }, event: { reason: "employee.update", employeeId, ...(modelTouched ? { engine: "pi" } : {}) } };
      };
      if (record.refreshAcademy !== true) return commit(undefined);
      if (!existing.role) throw appError("unknown_role", "找不到该员工的角色");
      return commit(pinAcademy(existing.role, selection, record.keepAcademyVersions === true ? existing.roleSnapshot.capabilities : undefined));
    },

    // — model library for the built-in pi runtime —

    "model.library"() {
      return { payload: publicModelLibrary(readModelLibrary(store.dataDir)) };
    },

    "model.provider.save"(payload) {
      const library = saveProvider(store.dataDir, /** @type {Record<string, unknown>} */ (payload ?? {}));
      syncDerivedModels();
      return { payload: library, event: { reason: "model.provider.save" } };
    },

    "model.provider.delete"(payload) {
      const providerKey = requireName(payload, "providerKey");
      const affected = store
        .listAllEmployees()
        .filter((employee) => employee.roleSnapshot.provider === providerKey);
      const reassigned = reassignEmployees(affected, { providerKey });
      const library = deleteProvider(store.dataDir, providerKey);
      syncDerivedModels();
      return { payload: { ...library, reassigned }, event: { reason: "model.provider.delete", providerKey } };
    },

    "model.model.save"(payload) {
      const providerKey = requireName(payload, "providerKey");
      const library = saveModel(store.dataDir, providerKey, /** @type {Record<string, unknown>} */ (payload ?? {}));
      syncDerivedModels();
      return { payload: library, event: { reason: "model.model.save", providerKey } };
    },

    "model.model.delete"(payload) {
      const providerKey = requireName(payload, "providerKey");
      const modelId = requireName(payload, "modelId");
      const affected = store
        .listAllEmployees()
        .filter(
          (employee) =>
            employee.roleSnapshot.provider === providerKey &&
            employee.roleSnapshot.model === modelId,
        );
      const reassigned = reassignEmployees(affected, { providerKey, modelId });
      const library = deleteModel(store.dataDir, providerKey, modelId);
      syncDerivedModels();
      return { payload: { ...library, reassigned }, event: { reason: "model.model.delete", providerKey, modelId } };
    },

    "model.defaults.set"(payload) {
      const providerKey = requireName(payload, "providerKey");
      const modelId = requireName(payload, "modelId");
      const library = setDefaults(store.dataDir, { providerKey, modelId });
      syncDerivedModels();
      return { payload: library, event: { reason: "model.defaults.set", providerKey, modelId } };
    },

    async "model.test"(payload) {
      const providerKey = requireName(payload, "providerKey");
      const modelId = requireName(payload, "modelId");
      const result = await testStoredModel(store.dataDir, providerKey, modelId);
      return { payload: result };
    },

    // — engine runs (ticket 04) — the reply only starts/answers; engine
    //   events arrive on the run.event topic, streamed by the run manager.

    "run.start"(payload) {
      requirePiEngine(/** @type {Record<string, unknown>} */ (payload ?? {}));
      const employeeId = requirePositiveId(payload, "employeeId");
      const text = requireName(payload, "text");
      gateOffDuty(employeeId);
      const { run, session } = requireRunManager().start({ employeeId, text });
      return { payload: { run, session } };
    },

    "run.abort"(payload) {
      const employeeId = requirePositiveId(payload, "employeeId");
      // validation is synchronous; the engine cancel handshake settles later
      void requireRunManager().abort({ employeeId });
      return { payload: { ok: true, employeeId } };
    },

    "run.history"(payload) {
      const employeeId = requirePositiveId(payload, "employeeId");
      return { payload: requireRunManager().history({ employeeId }) };
    },

    // — work orders (ticket 05: 工单与产出) —

    /**
     * One sentence in, an editable contract out: which playbook, what the
     * goal is, which acceptance criteria — the 工单台 prefills its form
     * from this and the boss edits anything before dispatch.
     */
    "task.draft"(payload) {
      const text = requireName(payload, "text");
      return { payload: draftTask(text) };
    },

    async "task.create"(payload) {
      const employeeId = requirePositiveId(payload, "employeeId");
      const text = requireName(payload, "text");
      const employee = store.employeeById(employeeId);
      if (!employee) throw appError("unknown_employee", `no employee with id ${employeeId}`);
      const groupId = store.groupOfEmployee(employeeId);
      if (groupId === null) throw appError("no_desk", `employee ${employeeId} has no desk — seat them first`);

      const draft = draftTask(text);
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      const goal = typeof record.goal === "string" && record.goal.trim().length > 0 ? record.goal.trim() : draft.goal;
      const playbook =
        typeof record.playbook === "string" && ["feature", "bugfix", "docs", "free"].includes(record.playbook)
          ? record.playbook
          : draft.playbook;
      const acceptance = Array.isArray(record.acceptance)
        ? record.acceptance.map((line) => String(line).trim()).filter((line) => line.length > 0)
        : draft.acceptance;

      // Snapshot the binding before probing HEAD. A later rebind applies only
      // to newly created tasks, including across renderer/host restarts.
      const workspaceRoot = store.groupById(groupId)?.workspaceRoot ?? null;
      const workspaceDir = workspaceRoot ?? employeeWorkspaceDir(store.dataDir, employeeId);
      const workspace = workspaceRoot !== null || taskWorktrees ? await readGitWorkspace(workspaceDir) : null;
      const head = workspace ?? await requireGit().head(workspaceDir);
      if (!head.ok) throw appError(head.code, head.message);
      if (workspace) {
        const expectedRoot = workspaceRoot ?? await realpath(workspaceDir);
        if (workspace.workspaceRoot !== expectedRoot) {
          throw appError("not_a_git_workspace", "请选择 Git 工作树的根目录作为项目工作区。");
        }
      }
      if (taskWorktrees && head.sha === EMPTY_GIT_BASE) {
        throw appError("worktree_no_base", "项目尚无起点提交，请使用 Cubicle 初始化仓库后再派单。");
      }
      const worktree = taskWorktrees && workspace
        ? taskWorktrees.plan({ taskId: randomUUID(), projectDir: workspace.workspaceRoot, baseSha: head.sha })
        : undefined;
      const task = store.createTask({
        groupId,
        employeeId,
        workspaceDir: worktree?.workspaceDir ?? workspaceDir,
        worktree,
        title: text,
        goal,
        playbook,
        acceptance,
        baseHead: head.sha,
      });
      return { payload: { task }, event: { reason: "task.create", taskId: task.id } };
    },

    "task.dispatch"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const task = store.taskById(taskId);
      if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
      if (task.status === "running") throw appError("task_running", `task ${taskId} is already being worked on`);
      // 待验收/完成 are not dispatch entry points (票 06: 不可跳过): a review
      // task goes through task.reject, a done task is closed for good.
      if (task.status === "review" || task.status === "done") {
        throw appError("invalid_transition", `这张工单当前是「${task.status === "review" ? "待验收" : "完成"}」：${task.status === "review" ? "请点通过或打回。" : "已完成的工单不再开工。"}`);
      }
      gateOffDuty(task.employeeId);
      // open may be dispatched; failed may retry (retry = a fresh task session)
      const { run, session } = requireRunManager().start({
        employeeId: task.employeeId,
        text: taskPrompt(task),
        task: { id: task.id },
      });
      return { payload: { run, session }, event: { reason: "task.dispatch", taskId } };
    },

    /**
     * 验收通过: the only way a task reaches 完成 (票 06 验收 2). Legality is
     * the store's transition map — review → done, nothing else.
     */
    "task.accept"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const current = store.taskById(taskId);
      if (!current) throw appError("unknown_task", `no task with id ${taskId}`);
      const reply = (/** @type {import("./store.mjs").TaskRow} */ task) => ({
        payload: { task }, event: { reason: "task.accept", taskId },
      });
      return current.worktree
        ? requireRunManager().releaseTaskWorktree(taskId, { accepting: true }).then(({ task }) => reply(task))
        : reply(store.setTaskStatus(taskId, "done"));
    },

    async "task.releaseWorktree"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const outcome = await requireRunManager().releaseTaskWorktree(taskId);
      return { payload: outcome, event: { reason: "task.releaseWorktree", taskId } };
    },

    /**
     * 打回: NOT a new task — the same task gets one more iteration session,
     * on the same employee session (history stays continuous), and the
     * boss's 打回意见 rides into the engine prompt (票 06 验收 3).
     */
    "task.reject"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const task = store.taskById(taskId);
      if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
      // Check before opening anything: a refused 打回 must not leave a
      // dangling task_session row behind.
      if (task.status !== "review") {
        throw appError("invalid_transition", "只有「待验收」的工单能打回。");
      }
      gateOffDuty(task.employeeId);
      const rawReason = /** @type {Record<string, unknown>} */ (payload ?? {}).reason;
      if (rawReason !== undefined && rawReason !== null && typeof rawReason !== "string") {
        throw appError("invalid_payload", "reason must be a string");
      }
      const { run, session } = requireRunManager().start({
        employeeId: task.employeeId,
        text: rejectPrompt(task, /** @type {string | undefined} */ (rawReason ?? undefined)),
        task: { id: task.id },
      });
      return { payload: { run, session }, event: { reason: "task.reject", taskId } };
    },

    /**
     * 取消: terminate the live engine run; the run settles as 'aborted',
     * its task session follows, and the task lands at 失败 (票 06 验收 4).
     */
    "task.cancel"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const task = store.taskById(taskId);
      if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
      if (task.status !== "running") {
        throw appError("invalid_transition", "只有「进行中」的工单能取消。");
      }
      const manager = requireRunManager();
      if (manager.activeRuns().some((run) => run.taskId === taskId)) {
        void manager.abort({ employeeId: task.employeeId });
      } else {
        const latest = store.latestTaskSessionForTask(taskId)?.status;
        if (latest !== "paused" && latest !== "interrupted") {
          throw appError("no_active_run", "这张工单当前没有可取消的执行。");
        }
        store.setTaskStatus(taskId, "failed");
      }
      return { payload: { ok: true, taskId }, event: { reason: "task.cancel", taskId } };
    },

    "task.list"(payload) {
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      // 票 08: 右把手按公司看全量（跨组）；工单台仍按组。两个都走同一扇门。
      if (typeof record.companyId === "number") {
        const companyId = requirePositiveId(payload, "companyId");
        requireCompany(companyId);
        return { payload: { tasks: store.listTasksForCompany({ companyId }) } };
      }
      const groupId =
        typeof record.groupId === "number" ? requirePositiveId(payload, "groupId") : store.activeGroupId();
      if (groupId === null) return { payload: { tasks: [] } };
      return { payload: { tasks: store.listTasks({ groupId }) } };
    },

    "task.detail"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const task = store.taskById(taskId);
      if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
      // iteration = position in the task's session history (票 06 验收 3:
      // 历史连续且迭代次数可见); tokens = every run's usage, summed (验收 2).
      const sessions = store.listTaskSessions(taskId).map((session, index) => ({
        ...session,
        iteration: index + 1,
      }));
      // 票 10: the 工单台 detail renders the 三选 from this verdict — same
      // conservative canResume rule as task.interrupted.list (capability +
      // pointer), so bench and handle never disagree about what is offered.
      const latest = sessions.at(-1) ?? null;
      const shaped =
        latest?.status === "interrupted" && (task.status === "open" || task.status === "running");
      const verdict = shaped
        ? resumableVerdict(latest.engine, pointerOfEmployeeSession(latest.employeeSessionId))
        : null;
      return {
        payload: {
          task,
          worktree: task.worktree && { ...task.worktree, canRelease: task.worktree.releasedAt === null && (task.status === "failed" || task.status === "done") },
          sessions,
          artifacts: store.listArtifacts({ taskId }),
          // 票 06/12: the decision surface reads the latest closed round by
          // default; older rounds stay available for history, never silently
          // flattened above the newest diff.
          latestArtifacts: store.listArtifacts({ taskId, latestRunOnly: true }),
          tokens: store.taskTokenSummary(taskId),
          iterations: sessions.length,
          failure: { reason: store.latestFailReasonForTask(taskId) },
          ...(verdict ? { interrupted: { canResume: verdict.canResume, resumeHint: verdict.hint } } : {}),
        },
      };
    },

    /**
     * Evidence for "应用全程未执行 git 写操作": every git command this host
     * process ran, in order — the git door only ever executes its read-only
     * allow-list (test/git-reader.test.mjs).
     */
    "task.gitAudit"() {
      return { payload: { commands: requireGit().audit() } };
    },

    // — 崩溃恢复 (ticket 10: 强杀后重启 → 中断的任务三选；不静默自动续跑) —

    /**
     * The 中断的任务 list: tasks whose LATEST task_session ended 'interrupted'
     * by a crash (the store's open-store heal creates this shape; 票 09's
     * paused story never does). Each row carries the resume verdict so the UI
     * can offer 续跑 only when the engine declares it can resume AND the
     * session pointer still exists — when either fails, the honest door is
     * 重跑 (票面: 「不支持恢复的引擎给出重跑选项」). 放弃 is always offered;
     * it just lands the task at 失败 with its history intact.
     */
    "task.interrupted.list"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const tasks = store.listInterruptedTasks({ companyId }).map((row) => {
        const verdict = resumableVerdict(row.engine, row.sessionFile);
        return { ...row, canResume: verdict.canResume, resumeHint: verdict.hint };
      });
      return { payload: { tasks } };
    },

    /**
     * 续跑: the 09 resume channel (追加 task_session, same employee session,
     * engine continues from its own pointer). Legality: the task must be in
     * the interrupted shape; the engine must declare it can resume and its
     * pointer must exist; 下班中 refused like any new engine work. The five-
     * state map is untouched — the run manager performs the legal open→running
     * transition (or skips it for the 09 heal-exempt 进行中 shape).
     */
    "task.resume"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const { task, latest } = requireInterruptedShape(taskId);
      gateOffDuty(task.employeeId);
      const verdict = resumableVerdict(latest.engine, pointerOfEmployeeSession(latest.employeeSessionId));
      if (!verdict.canResume) throw appError("engine_not_resumable", verdict.hint ?? "这个引擎不能续跑");
      const { run, session } = requireRunManager().start({
        employeeId: task.employeeId,
        text: resumePrompt(task),
        task: { id: task.id },
        resume: true,
      });
      return { payload: { run, session }, event: { reason: "task.resume", taskId } };
    },

    /**
     * 重跑: a fresh task_session on the original contract (06's retry semantics,
     * no resume pointer). For the shape the 09 heal keeps 进行中 (crash after
     * 上班续跑), the interrupted attempt first lands at 失败 (running→failed,
     * the same edge 取消 uses) and the rerun goes through the 06 failed→running
     * exit — the transition map stays the single door.
     */
    "task.rerun"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      const task = store.taskById(taskId);
      if (!task) throw appError("unknown_task", `no task with id ${taskId}`);
      if (!(task.status === "failed" && task.worktree)) requireInterruptedShape(taskId);
      gateOffDuty(task.employeeId);
      if (task.status === "running") store.setTaskStatus(taskId, "failed");
      const { run, session } = requireRunManager().start({
        employeeId: task.employeeId,
        text: taskPrompt(task),
        task: { id: task.id },
      });
      return { payload: { run, session }, event: { reason: "task.rerun", taskId } };
    },

    /**
     * 放弃: the boss explicitly gives up on an interrupted ticket → 失败归档.
     * History is never touched (task_session / artifact rows stay as they are).
     * This is the ONLY edge ticket 10 added to the transition map (open→failed)
     * — and this door is what keeps it honest: only the interrupted shape may
     * take it. No off-duty gate: abandoning spawns no tool calls.
     */
    "task.abandon"(payload) {
      const taskId = requirePositiveId(payload, "taskId");
      requireInterruptedShape(taskId);
      const task = store.setTaskStatus(taskId, "failed");
      return { payload: { task }, event: { reason: "task.abandon", taskId } };
    },

    "office.setActive"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      const rawGroup = record.groupId;
      // Validate against real rows so the UI can't wedge the selection.
      const companyExists = store.companyExists(companyId);
      if (!companyExists) throw appError("unknown_company", `no company with id ${companyId}`);
      if (rawGroup !== undefined && rawGroup !== null) {
        const groupId = requirePositiveId(payload, "groupId");
        const groupExists = store
          .listGroups({ companyId })
          .some((/** @type {{ id: number }} */ g) => g.id === groupId);
        if (!groupExists) throw appError("unknown_group", `no group ${groupId} in company ${companyId}`);
        store.setActive({ companyId, groupId });
      } else {
        store.setActive({ companyId });
      }
      return { payload: { ok: true }, event: { reason: "office.setActive", companyId } };
    },

    // — 上下班 (ticket 09) — 配置行 vs override 记录 vs 相位，三条独立状态。

    /**
     * The company's timetable (defaulted when never configured), its manual
     * override record, and the current duty phase — everything 上下班面板
     * shows, from the store (single writer).
     */
    "schedule.get"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const row = store.getCompanySchedule(companyId);
      const status = store.getDutyStatus(companyId);
      return {
        payload: {
          schedule: row
            ? { workStart: row.workStart, workEnd: row.workEnd, graceSeconds: row.graceSeconds }
            : { workStart: DEFAULT_SCHEDULE.workStart, workEnd: DEFAULT_SCHEDULE.workEnd, graceSeconds: DEFAULT_SCHEDULE.graceSeconds },
          configured: row !== null,
          override: store.getDutyOverride(companyId),
          status: status ?? { phase: "on", phaseSince: null, graceUntil: null },
        },
      };
    },

    /**
     * 可配上下班时刻（验收 1）：每公司一份配置行，落库可改。合法性由
     * duty/schedule 的 validateSchedule 定；被拒不动已存配置。
     */
    "schedule.set"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      const stored = store.getCompanySchedule(companyId);
      const graceSeconds =
        record.graceSeconds === undefined ? (stored?.graceSeconds ?? DEFAULT_SCHEDULE.graceSeconds) : record.graceSeconds;
      const checked = validateSchedule({ workStart: record.workStart, workEnd: record.workEnd, graceSeconds });
      if (!checked.ok) throw appError("invalid_payload", checked.reason);
      const row = store.upsertCompanySchedule({ companyId, ...checked.schedule });
      return { payload: { schedule: row }, event: { reason: "schedule.set", companyId } };
    },

    /**
     * 手动上下班（验收 2）：写 override 记录 + 立即生效（duty runtime 的
     * 立即通道），时间表一个字节不动。
     */
    "duty.override"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      const record = /** @type {Record<string, unknown>} */ (payload ?? {});
      const mode = record.mode;
      if (mode !== "on" && mode !== "off") throw appError("invalid_payload", "mode must be on/off");
      if (!duty) throw appError("duty_unavailable", "上下班调度未启动");
      const { phase } = duty.applyOverride(companyId, mode);
      return { payload: { phase }, event: { reason: "duty.override", companyId } };
    },

    async "academy.snapshot"() {
      return { payload: await requireAcademy().snapshot() };
    },

    async "academy.refresh"() {
      return { payload: await requireAcademy().refresh() };
    },

    async "academy.role.save"(payload) {
      const role = await requireAcademy().saveRole(payload);
      return { payload: { role }, event: { reason: "academy.role.save", roleKey: role.key } };
    },

    async "academy.skill.choice"(payload) {
      return { payload: await requireAcademy().previewChoice(payload) };
    },
    async "academy.skill.github"(payload) {
      return { payload: await requireAcademy().previewSkill("github", payload) };
    },

    async "academy.skill.local"(payload) {
      return { payload: await requireAcademy().previewSkill("local", /** @type {{ directory?: unknown }} */ (payload)?.directory) };
    },

    "academy.skill.install"(payload) {
      const result = requireAcademy().installSkill(payload);
      return { payload: result, event: { reason: "academy.install" } };
    },

    "academy.mcp.preview"(payload) {
      return { payload: requireAcademy().connectors.preview(payload) };
    },

    async "academy.mcp.save"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const academy = requireAcademy();
      const entries = academy.connectors.save(payload);
      return { payload: { entries, snapshot: await academy.snapshot() }, event: { reason: "academy.install" } };
    },

    "academy.mcp.inspect"(payload) {
      const { companyId, context } = credentialScope(payload);
      return { payload: requireAcademy().connectors.inspect(/** @type {{ref?: unknown}} */ (payload).ref, companyId, context) };
    },

    "academy.mcp.bind"(payload) {
      const { companyId, context } = credentialScope(payload);
      const body = /** @type {{ref?: unknown}} */ (payload);
      return { payload: requireAcademy().connectors.bind(body.ref, companyId, body, context) };
    },

    async "academy.mcp.test"(payload) {
      const { companyId, context } = credentialScope(payload);
      return { payload: { tools: await requireAcademy().connectors.test(/** @type {{ref?: unknown}} */ (payload).ref, companyId, context) } };
    },

    "academy.batch.undoInfo"() {
      return { payload: requireAcademy().batches.undoInfo() };
    },
    "academy.batch.undo"(payload) {
      const targets = requireAcademy().batches.undo(payload);
      const restored = targets.flatMap(t=>t.changes.filter(c=>c.status==="done")).length;
      const issues = targets.flatMap(t=>t.changes.filter(c=>c.status!=="done").map(c=>t.key+" / "+c.slot+" "+c.message));
      return { payload: {restored,issues}, event: {reason:"academy.batch.undo"} };
    },
    "academy.batch.list"() {
      return { payload: requireAcademy().batches.list() };
    },
    "academy.batch.cancel"(payload) {
      return { payload: requireAcademy().batches.cancel(payload) };
    },
    "academy.batch.resume"(payload) {
      return { payload: requireAcademy().batches.resume(payload) };
    },
    "academy.batch.submit"(payload) {
      return { payload: requireAcademy().batches.submit(payload) };
    },
    "academy.batch.detail"(payload) {
      return { payload: requireAcademy().batches.page(payload) };
    },
    "academy.batch.retry"(payload) {
      return { payload: requireAcademy().batches.retry(payload) };
    },
    async "academy.install"(payload) {
      const result = await requireAcademy().install(payload);
      return { payload: result, event: { reason: "academy.install" } };
    },

    "academy.resource.usage"(payload) {
      return { payload: requireAcademy().lifecycle.usage(payload, runManager?.activeAcademyPins()) };
    },

    "academy.rolePackage.previewExport"(payload) {
      return { payload: requireAcademy().rolePackages.previewExport(payload) };
    },

    async "academy.rolePackage.exportFile"(payload) {
      const { bytes, name } = requireAcademy().rolePackages.exportFile(payload);
      return { payload: { ...await stageRolePackage(store.dataDir, bytes), name } };
    },

    async "academy.rolePackage.previewImport"(payload) {
      const file = /** @type {{file?: unknown}} */ (payload)?.file;
      return { payload: requireAcademy().rolePackages.previewImport(await readRolePackageFile(file)) };
    },

    async "academy.rolePackage.import"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const academy = requireAcademy();
      const imported = academy.rolePackages.importRoles(payload);
      return { payload: { imported, snapshot: await academy.snapshot() },
        event: { reason: "academy.rolePackage.import" } };
    },

    "academy.rolePackage.readiness"(payload) {
      const companyId = requirePositiveId(payload, "companyId");
      requireCompany(companyId);
      const academy = requireAcademy();
      const keys = /** @type {{keys?: unknown}} */ (payload)?.keys;
      if (!Array.isArray(keys) || keys.length > 128 || keys.some((key) => typeof key !== "string")) throw appError("academy_role_invalid", "角色清单无效。");
      return { payload: Object.fromEntries(keys.map((key) => [key, academy.rolePackages.readiness(key, companyId)])) };
    },

    async "academy.resource.change"(payload) {
      const academy = requireAcademy();
      academy.lifecycle.apply(payload, runManager?.activeAcademyPins());
      return { payload: await academy.snapshot(), event: { reason: "academy.resource.change" } };
    },

    /**
     * 退出「直接退」的地基：把全部在跑的 run 下班落盘（paused），等每一
     * 个引擎收尾 promise 回来才回答 — main 据此才 kill host，重启后这些
     * paused 行还在（store seam 钉死）。
     */
    async "host.pauseAll"() {
      if (!duty) throw appError("duty_unavailable", "上下班调度未启动");
      const paused = await duty.pauseAll();
      return { payload: { paused } };
    },

    /** Query the live run pool across every company, independently of task status. */
    "host.exitStatus"() {
      return { payload: { hasActiveRuns: requireRunManager().activeRuns().length > 0 } };
    },

    /** 退出「等完成」的地基：等 run 池安静再回答。 */
    async "host.awaitQuiet"() {
      await requireRunManager().whenQuiet();
      return { payload: { ok: true } };
    },

    async "host.prepareUpdate"(payload) {
      const manager = requireRunManager();
      manager.setAcceptingRuns(false);
      try {
        if (/** @type {{pause?: boolean}} */ (payload)?.pause === true) {
          if (!duty) throw appError("duty_unavailable", "上下班调度未启动");
          await duty.pauseAll();
          if (manager.activeRuns().length > 0) throw appError("update_pause_failed", "部分任务未能暂停，请稍后重试。");
        }
        await manager.whenQuiet();
        return { payload: { ok: true } };
      } catch (error) {
        manager.setAcceptingRuns(true);
        throw error;
      }
    },

    "host.cancelUpdate"() {
      requireRunManager().setAcceptingRuns(true);
      return { payload: { ok: true } };
    },
  };

  /**
   * 内部：跑一个 handler；同步方法给结果对象，异步方法（host.pauseAll /
   * host.awaitQuiet — 退出流程的两扇门）给结果 promise。
   *
   * @param {InvokeEnvelope} invoke
   * @returns {HandleResult | Promise<HandleResult>}
   */
  function run(invoke) {
    const method = Object.hasOwn(methods, invoke.method) ? methods[invoke.method] : null;
    if (!method) {
      return {
        reply: createErrorReply(invoke, {
          code: "unknown_method",
          message: `AgentHost has no handler for ${invoke.method}`,
        }),
        events: [],
      };
    }
    const toResult = (/** @type {{ payload: unknown, event?: Record<string, unknown> }} */ outcome) => {
      const events = outcome.event ? [createEvent(TOPICS.domainChanged, outcome.event)] : [];
      return { reply: createReply(invoke, outcome.payload), events };
    };
    const failure = (/** @type {unknown} */ err) => {
      const code = /** @type {{ code?: string }} */ (err ?? {}).code ?? "internal";
      const message = err instanceof Error ? err.message : String(err);
      return { reply: createErrorReply(invoke, { code, message }), events: [] };
    };
    let outcome;
    try {
      if (settings && invoke.method.startsWith("model.")) {
        const body = /** @type {any} */ (invoke.payload ?? {});
        const scope = body.deskId !== undefined ? settings.forGroup(store.groupOfDesk(requirePositiveId(body, "deskId")))
          : body.employeeId !== undefined ? settings.forGroup(store.groupOfEmployee(requirePositiveId(body, "employeeId")))
          : body.scope ?? {};
        return settings.model(invoke.method, scope, body).then(payload => toResult({ payload,
          event: ["model.library", "model.test"].includes(invoke.method) ? undefined : { reason: invoke.method } }), failure);
      }
      outcome = method(invoke.payload);
    } catch (err) {
      return failure(err);
    }
    if (outcome && typeof /** @type {unknown} */ (/** @type {Promise<unknown>} */ (outcome).then) === "function") {
      return Promise.resolve(/** @type {Promise<{ payload: unknown, event?: Record<string, unknown> }>} */ (outcome)).then(toResult, failure);
    }
    return toResult(/** @type {{ payload: unknown, event?: Record<string, unknown> }} */ (outcome));
  }

  return {
    /**
     * 同步门面（测试与所有同步方法的正门）：如果撞上异步 handler，
     * 诚实报 async_required — 宿主入口走 handleEnvelope，不会撞。
     *
     * @param {InvokeEnvelope} invoke
     * @returns {HandleResult}
     */
    handle(invoke) {
      const result = run(invoke);
      if (typeof /** @type {unknown} */ (/** @type {Promise<HandleResult>} */ (result).then) === "function") {
        return {
          reply: createErrorReply(invoke, {
            code: "async_required",
            message: `${invoke.method} 是异步方法，请走 handleEnvelope`,
          }),
          events: [],
        };
      }
      return /** @type {HandleResult} */ (result);
    },

    /**
     * 异步门面（entry.cjs 的唯一门）：无论同步异步都包成 promise，
     * 错误照样装进错误信封（contextBridge 纯对象规矩）。
     *
     * @param {InvokeEnvelope} invoke
     * @returns {Promise<HandleResult>}
     */
    handleEnvelope(invoke) {
      return Promise.resolve(run(invoke));
    },
  };
}
