import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { appError } from "../../shared/apperror.mjs";
import { record, text } from "./catalog.mjs";

const stateFile = "mcp-credentials.json";
const stateLimit = 16 * 1024 * 1024;
const variable = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {import("./catalog.mjs").McpServer} McpServer */

/** @param {McpServer} server */
export function credentialNames(server) {
  return [...new Set(Object.values(server.transport === "http" ? server.headers ?? {} : server.env ?? {})
    .map((ref) => ref.slice(4)))].sort();
}

/** @param {LocalAcademy} local @param {Buffer | (() => Buffer | undefined) | undefined} keySource @param {NodeJS.ProcessEnv} env */
export function createMcpCredentials(local, keySource, env) {
  const getKey = () => typeof keySource === "function" ? keySource() : keySource;
  const read = () => record(local.stateFile(stateFile, stateLimit)) ?? {};
  /** @param {number|string} companyId @param {string} connectorId @param {string} name */
  const bindingKey = (companyId, connectorId, name) => JSON.stringify([companyId, connectorId, name]);

  /** @param {Record<string, unknown>} state @param {string} id */
  function binding(state, id) {
    const row = record(state[id]);
    if ((row?.mode === "env" || row?.mode === "local") && typeof row.value === "string") {
      return { mode: row.mode, value: row.value };
    }
    return null;
  }

  /** @param {Record<string, unknown>} state @param {string} id */
  function get(state, id, variables = env) {
    const stored = binding(state, id);
    if (stored?.mode === "env") return variables[stored.value];
    const key = getKey();
    if (stored?.mode === "local" && key?.length === 32) {
      try {
        const bytes = Buffer.from(stored.value, "base64");
        const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
        decipher.setAAD(Buffer.from(id));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  /** @param {number|string} companyId @param {{connectorId: string, name: string, mode: "env" | "local" | "clear", value?: unknown}[]} changes */
  function set(companyId, changes) {
    if (!changes.length) return;
    const state = read();
    for (const { connectorId, name, mode, value } of changes) {
      const id = bindingKey(companyId, connectorId, name);
      if (mode === "clear") {
        delete state[id];
      } else if (mode === "env" && typeof value === "string" && variable.test(value)) {
        state[id] = { mode, value };
      } else if (mode === "local" && typeof value === "string" && value && text(value, 8192)) {
        const key = getKey();
        if (key?.length !== 32) throw appError("academy_mcp_vault_unavailable", "系统密钥存储不可用，请使用环境变量或解锁系统密钥存储。");
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(id));
        const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
        state[id] = { mode, value: Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64") };
      } else {
        throw appError("academy_mcp_credential_invalid", "请输入有效的凭据值或环境变量名。");
      }
    }
    if (Buffer.byteLength(JSON.stringify(state)) >= stateLimit) throw appError("academy_mcp_credential_invalid", "已达到本机凭据存储上限。");
    local.writeState(stateFile, state);
  }

  /** @typedef {{ groupId?: number, env?: NodeJS.ProcessEnv, bindings?:Record<string, unknown> }} Context */
  /** @param {Record<string,unknown>} state @param {number} companyId @param {string} connectorId @param {string} name @param {Context} context */
  function effective(state, companyId, connectorId, name, context) {
    const keys = [...(context.groupId ? ["group:" + context.groupId] : []), companyId, 0];
    const source = keys.find(key => Object.hasOwn(state, bindingKey(key, connectorId, name))) ?? keys[0];
    const id = bindingKey(source, connectorId, name);
    return { id, source: typeof source === "string" ? source : source ? "company:" + source : "global" };
  }

  /** @param {number} companyId @param {string} connectorId @param {McpServer} server @param {Context} [context] */
  function inspect(companyId, connectorId, server, context = {}) {
    const state = read();
    return credentialNames(server).map((name) => {
      const { id, source } = effective(state, companyId, connectorId, name, context);
      const stored = binding(state, id);
      return { name, source, mode: stored?.mode ?? null, ready: Boolean(get(state, id, context.env)), variable: stored?.mode === "env" ? stored.value : null };
    });
  }

  /** @param {number} companyId @param {string} connectorId @param {McpServer} server @param {string} [label] @param {Context} [context] */
  function resolve(companyId, connectorId, server, label = connectorId, context = {}) {
    const state = context.bindings ?? read();
    /** @param {Record<string, string> | undefined} entries */
    function resolveMap(entries) {
      return Object.fromEntries(Object.entries(entries ?? {}).map(([field, ref]) => {
        const name = ref.slice(4);
        const value = get(state, effective(state, companyId, connectorId, name, context).id, context.env);
        if (!value) throw appError("academy_mcp_env_missing", `请为当前公司绑定 ${label} 所需的凭据 ${name}。`);
        return [field, value];
      }));
    }
    return server.transport === "http" ? { ...server, headers: resolveMap(server.headers) } : { ...server, env: resolveMap(server.env) };
  }

  function managedValues() {
    const state = read();
    return [...new Set(Object.keys(state).flatMap((id) => {
      const value = get(state, id);
      return value ? [value] : [];
    }))];
  }
  return { set, inspect, resolve, snapshotBindings: read, managedValues, get canEncrypt() { return getKey()?.length === 32; } };
}
