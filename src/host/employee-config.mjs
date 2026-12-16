import { appError } from "../shared/apperror.mjs";
import { isEmployeeToolId, supportsEmployeeTools } from "../shared/employee-tools.mjs";

/** @param {unknown} value */
export function readEmployeeTools(value) {
  if (value === undefined || value === null) return value;
  if (!Array.isArray(value) || !value.every(isEmployeeToolId)) {
    throw appError("invalid_payload", "工具清单包含不支持的内置工具");
  }
  return [...new Set(value)].sort();
}

/** @param {string} engine @param {string[] | null | undefined} tools */
export function requireEmployeeToolsSupport(engine, tools) {
  if (Array.isArray(tools) && !supportsEmployeeTools(engine)) {
    throw appError("employee_tools_unsupported", "当前引擎不支持自定义内置工具，请恢复默认工具或选择支持的引擎");
  }
}

/**
 * @typedef {object} EmployeeCapabilities
 * @property {string[]} skills Selection keys; domain skills use d:<domain>/<name>.
 * @property {string[]} mcpServers
 * @property {string[]} [plugins]
 * @property {Record<string, string>} [skillHashes] Host-resolved version pins for selected domain skills.
 * @property {import("./academy/native-roles.mjs").RolePin} [academy] Frozen local Academy resources and role settings.
 *
 * @typedef {object} ResourceOption
 * @property {string} name
 * @property {string} [label]
 * @property {string} source
 * @property {boolean} selected
 * @property {boolean} [unavailable]
 * @property {boolean} [requiresConfirmation]
 * @property {string | null} [hash]
 *
 * @typedef {{skills: ResourceOption[], mcpServers: ResourceOption[], systemPrompt: string, tools: string[]}} EmployeeCatalog
 */

/** @param {unknown} value */
export function readSystemPrompt(value) {
  if (value === undefined || value === null) return value;
  if (typeof value !== "string" || value.length > 32_000 || value.includes("\0")) {
    throw appError("invalid_payload", "系统提示词须为不超过 32,000 字符的文本");
  }
  return value;
}

/** @param {unknown} value */
export function readTokenBudget(value) {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw appError("invalid_payload", "单工单预算必须是正整数 token 数");
  }
  return value;
}

/** @param {unknown} value @param {string} label */
function requireSelection(value, label) {
  if (!Array.isArray(value) || value.length > 256 || value.some((key) => typeof key !== "string" || key.length === 0 || key.length > 322)) {
    throw appError("invalid_payload", `${label}须为有效的学院资源列表`);
  }
  return [...new Set(/** @type {string[]} */ (value))].sort();
}

/** @param {unknown} value */
export function readCapabilitySelection(value) {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw appError("invalid_payload", "能力配置须包含技能与 MCP 列表");
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  return {
    skills: requireSelection(record.skills, "技能"),
    mcpServers: requireSelection(record.mcpServers, "MCP"),
    ...(record.plugins === undefined ? {} : { plugins: requireSelection(record.plugins, "pi 插件") }),
    confirmed: record.confirmed === true,
  };
}

/**
 * Validate against the host's catalog. The renderer supplies selection keys,
 * while paths, version hashes and service definitions stay with the host.
 * @param {NonNullable<ReturnType<typeof readCapabilitySelection>>} selection
 * @param {EmployeeCatalog} catalog
 * @returns {EmployeeCapabilities}
 */
export function pinCapabilitySelection({ skills, mcpServers, confirmed }, catalog) {
  const skillOptions = new Map(catalog.skills.map((option) => [option.name, option]));
  const mcpOptions = new Map(catalog.mcpServers.map((option) => [option.name, option]));
  const runtimeNames = new Set();
  /** @type {[string, string][]} */
  const hashes = [];
  for (const key of skills) {
    const entry = skillOptions.get(key);
    if (!entry || entry.unavailable) throw appError("academy_resource_unavailable", `技能「${key}」已不可用，请重新选择`);
    const runtimeName = (entry.label ?? key).toLowerCase();
    if (runtimeNames.has(runtimeName)) throw appError("academy_skill_conflict", `技能「${entry.label ?? key}」有多个来源，请保留其中一个`);
    runtimeNames.add(runtimeName);
    if (key.startsWith("d:")) {
      if (!entry.hash) throw appError("academy_resource_unavailable", `技能「${key}」的版本暂不可用`);
      hashes.push([key, entry.hash]);
    }
    if (entry.requiresConfirmation && !confirmed) throw confirmationRequired();
  }
  for (const key of mcpServers) {
    const entry = mcpOptions.get(key);
    if (!entry || entry.unavailable) throw appError("academy_resource_unavailable", `MCP「${key}」已不可用，请重新选择`);
    if (entry.requiresConfirmation && !confirmed) throw confirmationRequired();
  }
  return { skills, mcpServers, ...(hashes.length > 0 ? { skillHashes: Object.fromEntries(hashes) } : {}) };
}

function confirmationRequired() {
  return appError("academy_resource_unconfirmed", "请先确认所选外部学院资源的来源");
}
