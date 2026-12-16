import { appError } from "../../shared/apperror.mjs";
import { hash, identifier, readMcpServer, readRef, record, resourceKey, text } from "./catalog.mjs";
import { connectMcp, mcpConnectionError } from "./mcp-client.mjs";
import { createMcpCredentials, credentialNames } from "./mcp-credentials.mjs";
import { MCP_PATH_PLACEHOLDER, UNCONFIGURED_MCP_URL } from "./role-package-format.mjs";

/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {import("./catalog.mjs").CatalogEntry} CatalogEntry */
/** @typedef {import("./catalog.mjs").McpServer} McpServer */
/** @typedef {import("./catalog.mjs").ResourceRef} ResourceRef */
/** @typedef {{name: string, description: string}} DiscoveredTool */

/** @typedef {{groupId?:number, env?:NodeJS.ProcessEnv, bindings?:Record<string, unknown>}} Context */
const toolsFile = "mcp-tools.json";
const envRef = /^env:([A-Za-z_][A-Za-z0-9_]{0,127})$/;
const variableInterpolation = /^\$\{([A-Za-z_][A-Za-z0-9_]{0,127})\}$/;

/** @param {{id: string, credentialScope?: string}} entry */
const credentialId = ({ id, credentialScope }) => credentialScope ? `${id}:${credentialScope}` : id;

/** @param {import("@earendil-works/pi-mcp").McpClient} client @param {AbortSignal} [signal] */
export async function listMcpTools(client, signal) {
  const tools = await client.listTools({ signal });
  return tools.filter((tool) => typeof tool.name === "string" && /^[^\u0000-\u001f\u007f]{1,128}$/.test(tool.name));
}

/** @param {LocalAcademy} local @param {{key?: Buffer | (() => Buffer | undefined), env?: NodeJS.ProcessEnv}} [options] */
export function createMcpConnectors(local, { key, env = process.env } = {}) {
  const credentials = createMcpCredentials(local, key, env);

  /** @param {unknown} input */
  function readConnector(input) {
    const ref = readRef(input);
    if (ref.kind !== "mcp") throw appError("academy_mcp_invalid", "请选择一个 MCP 连接器。");
    const { entry, artifact } = local.read(ref, true);
    if (artifact.kind !== "mcp") throw appError("academy_mcp_invalid", "连接器配置格式无效。");
    return { entry, server: artifact.server, ref };
  }

  /** @param {string} file @param {number} limit */
  const readState = (file, limit) => record(local.stateFile(file, limit)) ?? {};

  /** @param {ResourceRef} ref @param {number|string} companyId @returns {DiscoveredTool[]} */
  function discovered(ref, companyId) {
    const saved = readState(toolsFile, 16 * 1024 * 1024)[`${companyId}:${resourceKey(ref)}:${ref.sha256}`];
    return Array.isArray(saved) ? saved : [];
  }

  /** @param {unknown} input */
  function prepare(input) {
    const body = record(input) ?? {};
    const base = body.base === undefined ? null : readConnector(body.base);
    /** @type {[string, unknown][]} */
    let values;
    if (body.json !== undefined) {
      const source = text(body.json, 512 * 1024);
      let document;
      try { document = record(JSON.parse(source ?? "")); }
      catch { throw appError("academy_mcp_invalid", "请输入有效的 MCP JSON。"); }
      const servers = record(document?.mcpServers);
      if (!servers || base) throw appError("academy_mcp_invalid", "批量导入需要带 mcpServers 对象的 JSON。");
      values = Object.entries(servers);
    } else {
      values = [[String(body.id ?? ""), body.server]];
    }
    if (values.length < 1 || values.length > 64) throw appError("academy_mcp_invalid", "每次可处理 1 至 64 个连接器。");
    const ids = new Set();
    const installed = local.list().filter((entry) => entry.kind === "mcp");
    return values.map(([label, raw]) => {
      try {
        const id = identifier(label.trim().toLowerCase().replace(/[ .]+/g, "-"));
        const name = body.json === undefined ? text(body.name ?? id, 120)?.trim() : text(label, 120)?.trim();
        const description = text(body.description ?? "", 2000);
        if (!id || !name || description === null || ids.has(id) || (base && base.ref.id !== id)) {
          throw appError("academy_mcp_invalid", "连接器标识、名称或描述无效，标识需唯一。");
        }
        ids.add(id);
        const versions = installed.filter((entry) => entry.id === id).map((entry) => entry.version);
        if (!base && versions.length) throw appError("academy_mcp_invalid", "连接器标识已存在，请从已有连接器编辑。");
        const latest = versions.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
        const [major, minor, patch] = latest?.split(".").map(Number) ?? [1, 0, -1];
        const version = patch === 99_999_999 ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
        const config = record(raw);
        const type = config?.transport ?? config?.type ?? (config?.command ? "stdio" : "http");
        const transport = type === "streamable-http" ? "http" : type;
        const field = transport === "stdio" ? "env" : "headers";
        const entries = config?.[field] === undefined ? {} : record(config[field]);
        if (!config || !entries || Object.keys(entries).length > 64) {
          throw appError("academy_mcp_invalid", `${field} 需要键值对象，最多 64 项。`);
        }
        /** @type {{connectorId: string, name: string, mode: "local", value: string}[]} */
        const secrets = [];
        const refs = Object.fromEntries(Object.entries(entries).map(([key, value]) => {
          if (typeof value !== "string" || !value.trim() || !text(value, 8192)) {
            throw appError("academy_mcp_invalid", `${field}.${key} 需要非空文本或环境变量引用。`);
          }
          const reference = value.match(envRef) ?? value.match(variableInterpolation);
          if (reference) return [key, `env:${reference[1]}`];
          // Stable per field so a new connector version can reuse the company's binding.
          const refName = `MCP_${key.replace(/[^a-z0-9_]/gi, "_").slice(0, 72).toUpperCase()}_${hash(key).slice(0, 8)}`;
          secrets.push({ connectorId: credentialId({ id, credentialScope: base?.entry.credentialScope }), name: refName, mode: "local", value });
          return [key, `env:${refName}`];
        }));
        const server = readMcpServer({ ...config, transport, [field]: refs });
        const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: "mcp", id, version, server }));
        const entry = /** @type {const} */ ({ kind: "mcp", id, version, sha256: hash(bytes), name, description, origin: "manual", url: "cubicle:mcp",
          ...(base?.entry.credentialScope ? { credentialScope: base.entry.credentialScope } : {}) });
        readRef(entry);
        return { label, entry, server, secrets, bytes };
      } catch (error) {
        return { label, error: error instanceof Error ? error.message : "连接器配置无效。" };
      }
    });
  }

  /** @param {unknown} input */
  function preview(input) {
    const items = prepare(input).map((item) => item.error !== undefined ? item : {
      label: item.label, entry: item.entry, server: item.server,
      credentialNames: credentialNames(item.server),
      localSecrets: item.secrets.map(({ name }) => name),
    });
    return { items, canEncrypt: credentials.canEncrypt };
  }

  /** @param {unknown} input */
  function save(input) {
    const body = record(input);
    const companyId = Number(body?.companyId);
    if (body?.confirmed !== true || !Number.isSafeInteger(companyId) || companyId < 1) {
      throw appError("academy_mcp_unconfirmed", "请确认连接器来源并选择当前公司。");
    }
    const selection = Array.isArray(body?.selection) ? new Set(body.selection) : null;
    const items = prepare(input).filter((item) => !selection || selection.has(item.label));
    if (!items.length) throw appError("academy_mcp_invalid", "请选择要保存的连接器。");
    const valid = items.map((item) => {
      if (item.error !== undefined) throw appError("academy_mcp_invalid", `${item.label} · ${item.error}`);
      return item;
    });
    if (!credentials.canEncrypt && valid.some(({ secrets }) => secrets.length)) {
      throw appError("academy_mcp_vault_unavailable", "系统密钥存储不可用，请将明文值改为环境变量引用。");
    }
    /** @type {CatalogEntry[]} */
    const entries = [];
    try {
      for (const { entry, bytes, server } of valid) entries.push(local.publish(entry, bytes, { kind: "mcp", server }));
      credentials.set(companyId, valid.flatMap(({ secrets }) => secrets));
    } catch (error) {
      const rollbackErrors = [];
      for (const entry of entries) {
        try { local.remove(entry); } catch (cause) { rollbackErrors.push(cause); }
      }
      if (rollbackErrors.length) throw appError("academy_mcp_save_failed", "连接器未能全部保存或撤回，请重新打开学院检查已安装的版本。");
      throw error;
    }
    return entries;
  }

  /** @param {unknown} input @param {number} companyId @param {Context} [context] */
  function inspect(input, companyId, context = {}) {
    const { entry, server, ref } = readConnector(input);
    return {
      entry, server, tools: discovered(ref, context.groupId ? "group:" + context.groupId : companyId), canEncrypt: credentials.canEncrypt,
      bindings: credentials.inspect(companyId, credentialId(entry), server, context),
    };
  }

  /** @param {unknown} input @param {number} companyId @param {unknown} patch @param {Context} [context] */
  function bind(input, companyId, patch, context = {}) {
    const { entry, ref, server } = readConnector(input);
    const change = record(patch);
    const { mode, name, value } = change ?? {};
    if ((mode !== "env" && mode !== "local" && mode !== "clear") || typeof name !== "string" || !credentialNames(server).includes(name)) {
      throw appError("academy_mcp_credential_invalid", "请选择连接器所需的凭据。");
    }
    credentials.set(context.groupId ? "group:" + context.groupId : companyId, [{ connectorId: credentialId(entry), name, mode, value }]);
    return inspect(ref, companyId, context);
  }

  /** @param {unknown} input @param {number} companyId @param {Context} [context] */
  function resolve(input, companyId, context = {}) {
    const { entry, server } = readConnector(input);
    if (server.transport === "http" ? server.url === UNCONFIGURED_MCP_URL
      : [server.command, ...server.args].some((value) => MCP_PATH_PLACEHOLDER.test(value))) {
      throw appError("academy_mcp_setup_required", "请在学院编辑连接器，补齐本机路径或地址。");
    }
    return credentials.resolve(companyId, credentialId(entry), server, entry.name, context);
  }

  /** @param {unknown} input @param {number} companyId @param {Context} [context] */
  async function test(input, companyId, context = {}) {
    const { ref } = readConnector(input);
    const server = resolve(ref, companyId, context);
    const secretValues = Object.values(server.transport === "http" ? server.headers ?? {} : server.env ?? {}).filter(Boolean);
    const client = await connectMcp(server);
    try {
      const tools = (await listMcpTools(client, AbortSignal.timeout(8500))).slice(0, 512)
        .filter(({ name }) => !secretValues.some((value) => name.includes(value)))
        .map(({ name, description }) => ({
          name, description: secretValues.reduce((result, secret) => result.replaceAll(secret, "•••"), typeof description === "string" ? description : "").slice(0, 512),
        }));
      const state = readState(toolsFile, 16 * 1024 * 1024);
      const key = `${context.groupId ? "group:" + context.groupId : companyId}:${resourceKey(ref)}:${ref.sha256}`;
      delete state[key];
      state[key] = tools;
      const keys = Object.keys(state);
      while (keys.length > 32) delete state[/** @type {string} */ (keys.shift())];
      local.writeState(toolsFile, state);
      return tools;
    } catch (error) {
      throw mcpConnectionError(error, server.transport);
    } finally {
      await client.close().catch(() => {});
    }
  }

  return { preview, save, inspect, bind, test, resolve, discovered, snapshotBindings: credentials.snapshotBindings, managedValues: credentials.managedValues };
}
