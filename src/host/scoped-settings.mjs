import { createCipheriv, createDecipheriv, randomBytes, createHash } from "node:crypto";
import { rmSync } from "node:fs";
import path from "node:path";
import { appError } from "../shared/apperror.mjs";
import { MODEL_PROTOCOLS } from "../shared/model-catalog.mjs";
import { gitToolEnvironment } from "./git/runtime.mjs";
import { normalizeModel, publicModelLibrary, readModelLibrary, testModelConnection,
  uniqueProviderKey, validateUrl, writeModelLibrary } from "./models/library.mjs";

/** @typedef {{companyId?:number, groupId?:number}} Scope
 * @typedef {import("./models/library.mjs").LibraryProvider} Provider
 * @typedef {import("./models/library.mjs").ModelLibrary} Library
 * @typedef {{name:string, value:string, secret:boolean}} Variable
 * @typedef {{identity?:import("./git/runtime.mjs").GitIdentity, variables?:Variable[], providers?:Provider[],
 * defaults?:{provider:string, model:string}, migrated?:boolean, cleanupPending?:boolean}} Layer
 */

/** @param {string} message */
function invalid(message) { return appError("invalid_payload", message); }
/** @param {string} name */
const variableId = name => process.platform === "win32" ? name.toUpperCase() : name;

/** @param {ReturnType<import("./store.mjs").openStore>} store @param {()=>Buffer|undefined} keySource */
export function createScopedSettings(store, keySource) {
  /** @param {Scope} [scope] */
  function levels(scope = {}) {
    if (!scope || typeof scope !== "object" || Array.isArray(scope)) throw invalid("设置范围无效");
    const { companyId, groupId } = scope;
    const result = ["global"];
    if (companyId !== undefined) {
      if (!Number.isSafeInteger(companyId) || !store.companyExists(companyId)) throw invalid("公司不存在");
      result.push("company:" + companyId);
    }
    if (groupId !== undefined) {
      if (!companyId || !Number.isSafeInteger(groupId) || store.groupById(groupId)?.companyId !== companyId) throw invalid("项目组与公司不匹配");
      result.push("group:" + groupId);
    }
    return result;
  }

  /** @param {number|null} groupId @param {number} [companyId] */
  function forGroup(groupId, companyId) {
    if (groupId === null) return { companyId };
    const group = store.groupById(groupId);
    if (!group || (companyId && group.companyId !== companyId)) throw invalid("项目组与公司不匹配");
    return { companyId: group.companyId, groupId };
  }

  /** @param {string} id @param {string} value */
  function seal(id, value) {
    const key = keySource();
    if (key?.length !== 32) throw appError("vault_unavailable", "请解锁系统密钥存储后重试。");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(id));
    const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }
  /** @param {string} id @param {string} value */
  function open(id, value) {
    const key = keySource();
    if (!key) return null;
    try {
      const data = Buffer.from(value, "base64");
      const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
      cipher.setAAD(Buffer.from(id));
      cipher.setAuthTag(data.subarray(12, 28));
      return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString();
    } catch { return null; }
  }
  /** @param {string} id @returns {Layer} */
  const layer = id => store.settingsFor(id);

  // Commit the encrypted copy before scrubbing either legacy file. Retrying
  // cleanup after a crash must never replace newer edits with old plaintext.
  function migrate() {
    const data = layer("global");
    if (data.migrated && !data.cleanupPending) return;
    const old = readModelLibrary(store.dataDir);
    if (old.loadError) throw invalid("原模型配置无法读取，请先修复 settings/models.json。");
    if (!data.migrated) {
      data.providers = old.providers.map(p => ({ ...p, apiKey: seal("global:model:" + p.key, p.apiKey) }));
      if (old.defaultProvider && old.defaultModel) data.defaults = { provider: old.defaultProvider, model: old.defaultModel };
      data.migrated = true;
      data.cleanupPending = true;
      store.saveSettings("global", data);
    }
    if (old.providers.length) writeModelLibrary(store.dataDir, { ...old, providers: [] });
    rmSync(path.join(store.dataDir, "engines", "pi", "models.json"), { force: true });
    delete data.cleanupPending;
    store.saveSettings("global", data);
  }

  /** @param {Scope} scope */
  function read(scope) {
    const ids = levels(scope);
    const current = ids[ids.length - 1];
    let identity = store.getGitIdentity(), identitySource = "global", defaultSource = "global";
    /** @type {Layer["defaults"]} */
    let defaults;
    /** @type {Map<string, Variable & {source:string}>} */
    const vars = new Map();
    /** @type {Map<string, Provider & {source:string}>} */
    const providers = new Map();
    for (const id of ids) {
      const data = layer(id);
      if (data.identity) { identity = data.identity; identitySource = id; }
      if (data.defaults) { defaults = data.defaults; defaultSource = id; }
      for (const item of data.variables ?? []) vars.set(variableId(item.name), { ...item, source: id });
      for (const p of data.providers ?? []) providers.set(p.key, { ...p, source: id });
    }
    const variables = [...vars.values()].map(v => ({ ...v, value: v.secret ? open(v.source + ":env:" + v.name, v.value) : v.value }));
    /** @type {Library} */
    const library = { version: 1, defaultProvider: defaults?.provider ?? null, defaultModel: defaults?.model ?? null,
      providers: [...providers.values()].map(p => ({ ...p, apiKey: open(p.source + ":model:" + p.key, p.apiKey) ?? "" })) };
    const visible = publicModelLibrary(library);
    if (!defaults) {
      const first = library.providers.find(p => p.models.length);
      if (first) {
        visible.defaults.providerKey = first.key;
        visible.defaults.modelId = first.models[0].id;
        defaultSource = providers.get(first.key)?.source ?? current;
      }
    } else if (!library.providers.some(p => p.key === defaults?.provider && p.models.some(m => m.id === defaults?.model))) {
      visible.loadError = "原招聘默认模型已不可用，请重新选择。已聘员工的模型保持不变。";
    }
    return { current, library, variables, identity,
      view: { current, identity, identitySource, variables: variables.map(v => ({ ...v, ready: v.value !== null, value: v.secret ? "" : v.value })) },
      models: { ...visible, current, defaultSource, explicitDefault: Boolean(defaults),
        providers: visible.providers.map(p => ({ ...p, source: providers.get(p.key)?.source })) } };
  }

  /** @param {Scope} scope */
  function runtime(scope) {
    const { library, variables, identity } = read(scope);
    const env = { ...process.env };
    for (const v of variables) {
      if (v.value === null) throw invalid("请重新配置 Shell 密钥 " + v.name);
      for (const name of Object.keys(env)) if (variableId(name) === variableId(v.name)) delete env[name];
      env[v.name] = v.value;
    }
    const fingerprint = createHash("sha256").update(JSON.stringify([scope, library, variables])).digest("hex");
    return { scope, library, identity, env, fingerprint };
  }

  /** @param {Scope} scope @param {Record<string,any>} input */
  function save(scope, input) {
    const { current } = read(scope);
    const data = layer(current);
    if (input.kind === "git") {
      if (input.clear === true && current !== "global") delete data.identity;
      else {
        const identity = { name: String(input.name ?? "").trim(), email: String(input.email ?? "").trim() };
        gitToolEnvironment(identity, { env: {}, gitExecutable: "git" });
        if (current === "global") store.setGitIdentity(identity);
        else data.identity = identity;
      }
    } else if (input.kind === "variable") {
      const name = String(input.name ?? "").trim();
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(name) || /^(GIT_|BASH_FUNC_|BASH_ENV$|ENV$|CUBICLE_|ELECTRON_|NODE_OPTIONS$|__proto__$)/i.test(name)) throw invalid("变量名无效或由运行时管理。");
      data.variables = (data.variables ?? []).filter(v => variableId(v.name) !== variableId(name));
      if (input.clear !== true) {
        const secret = input.secret === true;
        const value = input.value;
        if (typeof value !== "string" || value.includes("\0") || value.length > 32768 || (secret && !value)) throw invalid("请输入有效的变量值。");
        data.variables.push({ name, secret, value: secret ? seal(current + ":env:" + name, value) : value });
      }
    } else throw invalid("未知设置项");
    store.saveSettings(current, data);
    return read(scope).view;
  }

  /** @param {string} method @param {Scope} scope @param {Record<string,any>} input */
  async function model(method, scope, input) {
    migrate();
    const { current, library, models } = read(scope);
    if (method === "model.library") return models;
    const data = layer(current);
    const own = data.providers ??= [];
    const key = String(input.providerKey ?? input.key ?? "").trim();
    const local = own.find(p => p.key === key);
    const provider = library.providers.find(p => p.key === key);
    const selected = provider?.models.find(m => m.id === input.modelId);
    if (method === "model.test") {
      if (!provider?.apiKey || !selected) throw invalid("请检查当前层级的供应商、模型和密钥。");
      return testModelConnection({ ...provider, model: selected });
    }
    if (method === "model.defaults.set") {
      if (input.clear === true) delete data.defaults;
      else if (selected) data.defaults = { provider: key, model: selected.id };
      else throw invalid("请选择有效的默认模型。");
    } else if (method === "model.provider.save") {
      const displayName = String(input.displayName ?? "").trim();
      const baseUrl = String(input.baseUrl ?? "").trim().replace(/\/+$/, "");
      const protocol = input.protocol ?? "openai-responses";
      validateUrl(baseUrl);
      const endpoint = new URL(baseUrl);
      if (endpoint.username || endpoint.password) throw invalid("请在 API Key 中填写凭据，地址中不能包含账号密码。");
      const id = key || uniqueProviderKey(library, displayName);
      if (!displayName || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(id) || !MODEL_PROTOCOLS.includes(protocol)) throw invalid("供应商名称、标识或协议无效。");
      const value = String(input.apiKey ?? "").trim();
      if (!value && (!local || !provider?.apiKey || baseUrl !== local.baseUrl || protocol !== local.protocol)) throw invalid("新增、覆盖供应商或更改连接时请重新输入 API Key。");
      const apiKey = value ? seal(current + ":model:" + id, value) : local?.apiKey;
      if (!apiKey) throw invalid("请输入 API Key。");
      const next = { key: id, displayName, baseUrl, protocol, apiKey, models: provider?.models ?? [] };
      if (local) Object.assign(local, next);
      else own.push(next);
    } else if (!local) throw invalid("请先在当前层级覆盖该供应商。");
    else if (method === "model.provider.delete") data.providers = own.filter(p => p !== local);
    else if (method === "model.model.save") {
      const item = normalizeModel(input);
      if (!item) throw invalid("请输入模型 ID。");
      const index = local.models.findIndex(m => m.id === item.id);
      if (index < 0) local.models.push(item);
      else local.models[index] = item;
    } else if (method === "model.model.delete" && selected) local.models = local.models.filter(m => m.id !== selected.id);
    else throw invalid("无效的模型操作。");
    if (data.defaults?.provider === key && (method === "model.provider.delete" ||
      (method === "model.model.delete" && input.modelId === data.defaults.model))) delete data.defaults;
    store.saveSettings(current, data);
    return read(scope).models;
  }
  return { migrate, levels, forGroup, read, runtime, save, model };
}
