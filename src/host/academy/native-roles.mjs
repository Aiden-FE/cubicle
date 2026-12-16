import path from "node:path";

import { appError } from "../../shared/apperror.mjs";
import { isEmployeeToolId } from "../../shared/employee-tools.mjs";
import { hash, identifier, readRef, readRefs, record, requirePiVersion, resourceKey, text } from "./catalog.mjs";
import { readMcpGrants, retainMcpGrants } from "./mcp-grants.mjs";

/**
 * @typedef {import('./catalog.mjs').ResourceRef} ResourceRef
 * @typedef {import('./catalog.mjs').RoleArtifact} RoleArtifact
 * @typedef {import('./neo-mcp.mjs').McpServers} McpServers
 * @typedef {ReturnType<import('./local-resources.mjs').createLocalAcademy>} LocalAcademy
 * @typedef {{resources: ResourceRef[], persona: string, tools: string[], role?: ResourceRef, mcpGrants?: import("./mcp-grants.mjs").McpGrants}} RolePin
 * @typedef {RolePin & {key: string, name: string, description: string}} RoleConfig
 * @typedef {{key: string, manifest?: {persona?: string, tools?: readonly string[]}}} RoleLike
 * @typedef {{skills?: string[], mcpServers?: string[], academy?: unknown}} Selection
 * @typedef {{ roleSnapshot?: { capabilities?: { academy?: unknown } } }} AssemblyEmployee
 * @typedef {{name: string, label: string, source: string, selected: boolean, unavailable: boolean, hash: string, ref: ResourceRef, setup?: string}} ResourceOption
 */

const ROLE_STATE_LIMIT = 16 * 1024 * 1024;

/** @param {unknown} value */
function readRoleRef(value) {
  const ref = readRef(value);
  if (ref.kind !== "role") throw appError("academy_invalid_reference", "角色模板必须引用学院角色资源");
  return ref;
}

/** @param {unknown} value */
function readTools(value) {
  if (!Array.isArray(value) || !value.every(isEmployeeToolId)) throw appError("academy_role_invalid", "角色内置工具清单无效");
  return [...new Set(value)].sort();
}

/** @param {unknown} value @returns {RolePin} */
export function readPin(value) {
  const raw = record(value);
  const persona = text(raw?.persona, 32_000);
  if (!raw || persona === null) throw appError("academy_role_invalid", "角色能力快照无效");
  const resources = readRefs(raw.resources);
  return {
    persona,
    resources,
    ...(raw.mcpGrants === undefined ? {} : { mcpGrants: readMcpGrants(raw.mcpGrants, resources) }),
    tools: readTools(raw.tools),
    ...(raw.role === undefined ? {} : { role: readRoleRef(raw.role) }),
  };
}

/** @param {unknown} value @returns {RoleConfig} */
function readRole(value) {
  const raw = record(value);
  const key = identifier(raw?.key);
  const name = text(raw?.name, 120);
  const description = text(raw?.description, 2000);
  if (!key || !name?.trim() || description === null) throw appError("academy_role_invalid", "角色名称或描述无效");
  return { key, name, description, ...readPin(value) };
}

/** @param {LocalAcademy} local @param {string} piVersion @param {ReturnType<import("./mcp-connectors.mjs").createMcpConnectors>} [connectors] */
export function createAcademyRoles(local, piVersion, connectors) {
  /** @type {Map<string, RoleConfig>} */
  let roles = new Map();
  const saved = local.stateFile("roles.json", ROLE_STATE_LIMIT);
  if (saved !== null) {
    const doc = record(saved);
    if (doc?.schemaVersion !== 1 || !Array.isArray(doc.roles) || doc.roles.length > 128) {
      throw appError("academy_storage_invalid", "本地学院角色清单无效");
    }
    roles = new Map(doc.roles.map((raw) => { const role = readRole(raw); return [role.key, role]; }));
    if (roles.size !== doc.roles.length) throw appError("academy_storage_invalid", "本地学院存在重复角色");
  }

  /** @param {RoleConfig} config */
  function projection(config) {
    const skills = config.resources.filter((ref) => ref.kind === "skill").map((ref) => ({ name: ref.id, hash: ref.sha256 }));
    const mcp = config.resources.filter((ref) => ref.kind === "mcp").map((ref) => {
      try {
        const { artifact } = local.read(ref);
        if (artifact.kind === "mcp") return { name: ref.id, transport: artifact.server.transport };
      } catch { /* This employee receives a specific error when the pinned resource opens. */ }
      return { name: ref.id, transport: "unknown" };
    });
    return {
      key: config.key, name: config.name, tagline: config.description, persona: config.persona, tools: [...config.tools],
      skills, mcp, domains: [], resources: config.resources.map((ref) => ({ ...ref })),
      ...(config.mcpGrants ? { mcpGrants: structuredClone(config.mcpGrants) } : {}),
      ...(config.role ? { role: { ...config.role } } : {}),
      source: /** @type {const} */ ("academy"),
    };
  }

  function listRoleProjections() {
    return [...roles.values()].sort((a, b) => a.key.localeCompare(b.key)).map(projection);
  }

  const listConfigs = () => structuredClone([...roles.values()]);

  /** @param {RoleConfig[]} configs */
  function replaceConfigs(configs) {
    const next = new Map(configs.map((config) => [config.key, readRole(config)]));
    const state = { schemaVersion: 1, roles: [...next.values()] };
    if (next.size !== configs.length || next.size > 128 || Buffer.byteLength(JSON.stringify(state)) >= ROLE_STATE_LIMIT) {
      throw appError("academy_role_invalid", "本地学院角色超出存储限制或有重复标识");
    }
    local.writeState("roles.json", state);
    roles = next;
  }

  /** @param {unknown} payload */
  function saveRole(payload) {
    const body = record(payload);
    const key = identifier(body?.key);
    if (!body || !key) throw appError("academy_role_invalid", "角色需要有效的名称键");
    const previous = roles.get(key);
    const role = body.role === null ? undefined : body.role === undefined ? previous?.role : readRoleRef(body.role);
    /** @type {RoleArtifact | undefined} */
    let template;
    if (role) {
      const { artifact } = local.read(role);
      if (artifact.kind !== "role") throw appError("academy_role_invalid", "角色模板类型不匹配");
      if (body.role !== undefined) template = artifact;
    }
    const resources = readRefs(body.resources ?? template?.resources ?? previous?.resources ?? []);
    const config = readRole({
      key,
      name: body.name ?? template?.name ?? previous?.name,
      description: body.description ?? template?.description ?? previous?.description ?? "",
      persona: body.persona ?? template?.persona ?? previous?.persona ?? "",
      tools: body.tools ?? template?.tools ?? previous?.tools ?? [],
      resources,
      mcpGrants: body.mcpGrants ?? retainMcpGrants(previous?.mcpGrants, resources),
      ...(role ? { role } : {}),
    });
    for (const ref of config.resources) {
      if (local.isArchived(ref) && !previous?.resources.some((old) => local.refKey(old) === local.refKey(ref))) {
        throw appError("academy_resource_archived", `请先恢复归档的资源：${resourceKey(ref)}`);
      }
      const { artifact } = local.read(ref);
      if (artifact.kind === "plugin") requirePiVersion(artifact.pi, piVersion);
    }
    replaceConfigs([...new Map(roles).set(key, config).values()]);
    return projection(config);
  }

  /** @param {RoleLike} role @returns {RolePin} */
  function defaults(role) {
    const configured = roles.get(role.key);
    if (configured) return readPin(configured);
    return { persona: role.manifest?.persona ?? "", tools: [...(role.manifest?.tools ?? [])], resources: [] };
  }

  /** @param {RoleLike} role @param {Selection} [selection] */
  function pinRole(role, selection) {
    const pin = defaults(role);
    if (!selection) return pin;
    /** @param {'skill'|'mcp'} kind @param {string[] | undefined} selected */
    const choose = (kind, selected) => {
      const options = pin.resources.filter((ref) => ref.kind === kind);
      if (selected === undefined) return options;
      const byKey = new Map(options.map((ref) => [resourceKey(ref), ref]));
      return [...new Set(selected)].sort().map((key) => {
        const ref = byKey.get(key);
        if (!ref) throw appError("academy_resource_unavailable", `当前角色未装配：${key}`);
        return ref;
      });
    };
    const resources = readRefs([...choose("skill", selection.skills), ...choose("mcp", selection.mcpServers),
      ...pin.resources.filter(({ kind }) => kind === "plugin")]);
    return { ...pin, resources, ...(pin.mcpGrants ? { mcpGrants: retainMcpGrants(pin.mcpGrants, resources) } : {}) };
  }

  /** @param {RoleLike} role @param {Selection} [current] @param {number} [companyId] */
  async function employeeCatalog(role, current, companyId) {
    const { persona: systemPrompt, tools, resources, mcpGrants } = defaults(role);
    /** @param {ResourceRef} ref @param {string[] | undefined} selection @returns {ResourceOption} */
    function option(ref, selection) {
      const name = resourceKey(ref);
      const base = { name, source: `Cubicle 学院 · ${ref.version}`, selected: selection?.includes(name) ?? true, hash: ref.sha256, ref };
      try {
        const { entry } = local.read(ref);
        if (entry.pi) requirePiVersion(entry.pi, piVersion);
        let setup;
        if (ref.kind === "mcp") {
          if (!mcpGrants?.[ref.id]?.tools.length) setup = "请在学院为角色选择 MCP 工具";
          else if (connectors && companyId && connectors.inspect(ref, companyId).bindings.some(({ ready }) => !ready)) {
            setup = "请在学院为当前公司配置凭据";
          }
        }
        return { ...base, label: entry.name, unavailable: false, ...(setup ? { setup } : {}) };
      } catch {
        return { ...base, label: ref.id, unavailable: true };
      }
    }
    return {
      skills: resources.filter((ref) => ref.kind === "skill").map((ref) => option(ref, current?.skills)),
      mcpServers: resources.filter((ref) => ref.kind === "mcp").map((ref) => option(ref, current?.mcpServers)),
      plugins: resources.filter((ref) => ref.kind === "plugin").map((ref) => option(ref, undefined)),
      academyResources: resources,
      systemPrompt,
      tools,
    };
  }

  /** @param {{employee: AssemblyEmployee, engine?: string}} ctx */
  async function assemble({ employee, engine = "pi" }) {
    const value = employee.roleSnapshot?.capabilities?.academy;
    if (value === undefined) return null;
    if (engine !== "pi") throw appError("academy_engine_unsupported", "本地学院资源需要内置 pi");
    const pin = readPin(value);
    if (pin.role) local.read(pin.role);
    /** @type {string[]} */
    const skillPaths = [];
    /** @type {string[]} */
    const extensionPaths = [];
    /** @type {McpServers} */
    const mcpServers = {};
    /** @type {import("./mcp-grants.mjs").PinnedConnector[]} */
    const mcpConnectors = [];
    for (const ref of pin.resources) {
      const { artifact, filesDir, entry } = local.read(ref, true);
      if (artifact.kind === "skill") skillPaths.push(path.join(filesDir, "SKILL.md"));
      if (artifact.kind === "mcp") {
        mcpServers[ref.id] = artifact.server;
        mcpConnectors.push({ ref, name: entry.name, grant: pin.mcpGrants?.[ref.id] ?? null });
      }
      if (artifact.kind === "plugin") {
        requirePiVersion(artifact.pi, piVersion);
        extensionPaths.push(path.join(filesDir, ...artifact.entry.split("/")));
      }
    }
    return { fingerprint: hash(JSON.stringify([piVersion, pin])), rolePersona: pin.persona, skillPaths, extensionPaths, mcpServers,
      ...(mcpConnectors.length ? { mcpConnectors } : {}) };
  }

  return { saveRole, listRoleProjections, listConfigs, replaceConfigs, pinRole, employeeCatalog, assemble };
}
