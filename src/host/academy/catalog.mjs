import { createHash } from "node:crypto";
import { appError } from "../../shared/apperror.mjs";

const OFFICIAL_ROOT = "https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/";
const MIRROR_ROOT = "https://cdn.jsdelivr.net/gh/Aiden-FE/cubicle@main/academy/";
export const ACADEMY_CATALOG_URL = `${OFFICIAL_ROOT}catalog.json`;
export const CATALOG_LIMIT = 1024 * 1024;
export const ARTIFACT_LIMIT = 16 * 1024 * 1024;
const VERSION = "(?:0|[1-9][0-9]{0,7})\\.(?:0|[1-9][0-9]{0,7})\\.(?:0|[1-9][0-9]{0,7})";
const versionPattern = new RegExp(`^${VERSION}$`);
const comparatorPattern = new RegExp(`^(>=|<=|>|<|=|\\^|~)?(${VERSION})$`);
const resourceKinds = ["skill", "mcp", "plugin", "role"];
const windowsDevice = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const reserved = new Set(["constructor", "prototype", "__proto__"]);

/**
 * @typedef {"skill" | "mcp" | "plugin" | "role"} Kind
 * @typedef {{kind: Kind, id: string, version: string, sha256: string}} ResourceRef
 * @typedef {"cli" | "runtime" | "credential" | "service" | "host"} RequirementKind
 * @typedef {{kind: RequirementKind, name: string, detail?: string}} Requirement
 * @typedef {ResourceRef & {name: string, description: string, url: string, origin?: "github" | "local" | "manual" | "package", pi?: string, requirements?: Requirement[], categories?: string[], credentialScope?: string}} CatalogEntry
 * @typedef {import('./neo-mcp.mjs').McpServer} McpServer
 * @typedef {{kind: 'skill', files: Record<string, string | Buffer>}} SkillArtifact
 * @typedef {{kind: 'mcp', server: McpServer}} McpArtifact
 * @typedef {{kind: 'plugin', pi: string, entry: string, files: Record<string, string>}} PluginArtifact
 * @typedef {{kind: 'role', name: string, description: string, persona: string, tools?: string[], resources: ResourceRef[]}} RoleArtifact
 * @typedef {SkillArtifact | McpArtifact | PluginArtifact | RoleArtifact} Artifact
 */

/** @param {unknown} value */
export function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? /** @type {Record<string, unknown>} */ (value) : null;
}

/** @param {unknown} value */
export function identifier(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)
    && !windowsDevice.test(value) && !reserved.has(value) ? value : null;
}

/** @param {unknown} value @param {number} limit */
export function text(value, limit) {
  return typeof value === "string" && value.length <= limit && !value.includes("\0") ? value : null;
}

/** @param {Buffer | string} bytes */
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

/** @param {unknown} value */
export function readRef(value) {
  const raw = record(value);
  const id = identifier(raw?.id);
  if (!raw || !id || typeof raw.kind !== "string" || !resourceKinds.includes(raw.kind)
    || typeof raw.version !== "string" || !versionPattern.test(raw.version)
    || typeof raw.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(raw.sha256)) {
    throw appError("academy_invalid_reference", "学院资源需要有效的类型、名称、完整版本与 SHA-256");
  }
  return { kind: /** @type {Kind} */ (raw.kind), id, version: raw.version, sha256: raw.sha256 };
}

/** @param {ResourceRef} ref */
export const resourceKey = ({kind, id, version}) => `${kind}:${id}@${version}`;

/** @param {unknown} value */
export function readRefs(value) {
  if (!Array.isArray(value) || value.length > 128) throw appError("academy_invalid_reference", "角色资源清单无效");
  const refs = value.map(readRef);
  const names = new Set();
  for (const ref of refs) {
    const name = `${ref.kind}:${ref.id}`;
    if (ref.kind === "role" || names.has(name)) throw appError("academy_invalid_reference", `角色资源重复或不可引用：${name}`);
    names.add(name);
  }
  return refs.sort((a, b) => resourceKey(a).localeCompare(resourceKey(b)));
}

/** @param {string} a @param {string} b */
function compare(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** @param {unknown} value */
function readRange(value) {
  if (typeof value !== "string" || value.length > 100 || !value.trim()
    || !value.trim().split(/\s+/).every((part) => comparatorPattern.test(part))) {
    throw appError("academy_plugin_range_invalid", "pi 兼容范围须用完整稳定版本及 ^、~ 或大小比较声明");
  }
  return value.trim();
}

/** @param {string} range @param {string} version */
export function requirePiVersion(range, version) {
  if (!versionPattern.test(version)) throw appError("academy_plugin_incompatible", `无法识别当前 pi 版本 ${version}`);
  const compatible = readRange(range).split(/\s+/).every((part) => {
    const [, operator, requirement] = /** @type {RegExpMatchArray} */ (part.match(comparatorPattern));
    const diff = compare(version, requirement);
    switch (operator) {
      case ">=": return diff >= 0;
      case "<=": return diff <= 0;
      case ">": return diff > 0;
      case "<": return diff < 0;
      case "~": return diff >= 0 && version.split(".").slice(0, 2).join(".") === requirement.split(".").slice(0, 2).join(".");
      case "^": {
        const [major, minor, patch] = requirement.split(".").map(Number);
        const next = major > 0 ? `${major + 1}.0.0` : minor > 0 ? `0.${minor + 1}.0` : `0.0.${patch + 1}`;
        return diff >= 0 && compare(version, next) < 0;
      }
      default: return diff === 0;
    }
  });
  if (!compatible) throw appError("academy_plugin_incompatible", `插件需要 pi ${range}，当前版本为 ${version}`);
}

/** @param {unknown} value @param {ResourceRef} ref @returns {Requirement[] | undefined} */
function readRequirements(value, ref) {
  if (value === undefined) return undefined;
  const invalid = () => appError("academy_catalog_invalid", `学院资源依赖说明无效：${resourceKey(ref)}`);
  if (!Array.isArray(value) || value.length > 16) throw invalid();
  /** @type {Requirement[]} */
  const requirements = [];
  for (const item of value) {
    const row = record(item);
    const kind = row?.kind;
    if (kind !== "cli" && kind !== "runtime" && kind !== "credential" && kind !== "service" && kind !== "host") {
      throw invalid();
    }
    const name = text(row?.name, 120);
    const detail = row?.detail === undefined ? undefined : text(row.detail, 256);
    if (!name?.trim() || detail === null) throw invalid();
    requirements.push({ kind, name, ...(detail === undefined ? {} : { detail }) });
  }
  return requirements;
}

/** @param {unknown} value @returns {CatalogEntry} */
export function readCatalogEntry(value) {
  const ref = readRef(value);
  const raw = /** @type {Record<string, unknown>} */ (value);
  const name = text(raw.name, 120);
  const description = text(raw.description ?? "", 2000);
  const expected = `${OFFICIAL_ROOT}resources/${ref.kind}/${ref.id}/${ref.version}.json`;
  if (!name?.trim() || description === null || raw.url !== expected || raw.origin !== undefined) {
    throw appError("academy_catalog_invalid", `学院资源条目无效：${resourceKey(ref)}`);
  }
  const requirements = readRequirements(raw.requirements, ref);
  /** @type {string[] | undefined} */
  let categories;
  if (raw.categories !== undefined) {
    if (!Array.isArray(raw.categories) || raw.categories.length > 16) {
      throw appError("academy_catalog_invalid", `学院资源用途分类无效：${resourceKey(ref)}`);
    }
    const labels = new Set();
    for (const value of raw.categories) {
      const label = text(value, 40)?.trim();
      if (!label || /[\r\n\t]/u.test(label)) {
        throw appError("academy_catalog_invalid", `学院资源用途分类无效：${resourceKey(ref)}`);
      }
      labels.add(label);
    }
    categories = [...labels];
  }
  return {
    ...ref, name, description, url: expected,
    ...(ref.kind === "plugin" ? { pi: readRange(raw.pi) } : {}),
    ...(requirements === undefined ? {} : { requirements }),
    ...(categories === undefined ? {} : { categories }),
  };
}

/** @param {unknown} value */
export function readCatalog(value) {
  const doc = record(value);
  if (doc?.schemaVersion !== 1 || !Array.isArray(doc.resources) || doc.resources.length > 1000) {
    throw appError("academy_catalog_invalid", "学院清单格式无效");
  }
  const entries = doc.resources.map(readCatalogEntry);
  if (new Set(entries.map(resourceKey)).size !== entries.length) throw appError("academy_catalog_invalid", "学院清单含重复版本");
  return entries;
}

/** @param {typeof globalThis.fetch} fetcher @param {string} url @param {number} limit */
export async function download(fetcher, url, limit) {
  const request = (/** @type {string} */ target) => fetcher(target, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  let source = url;
  let res;
  try {
    res = await request(source);
  } catch (error) {
    const failedToConnect = error instanceof Error && (
      /^(net::ERR_(?:CONNECTION_[A-Z_]+|TIMED_OUT|NAME_NOT_RESOLVED|TUNNEL_CONNECTION_FAILED|PROXY_CONNECTION_FAILED)|fetch failed)$/.test(error.message)
      || error.name === "TimeoutError"
    );
    if (!failedToConnect || !url.startsWith(OFFICIAL_ROOT)) throw error;
    source = `${MIRROR_ROOT}${url.slice(OFFICIAL_ROOT.length)}`;
    res = await request(source);
  }
  if (!res.ok || res.redirected || (res.url && res.url !== source) || !res.body) {
    throw appError("academy_download_failed", `学院下载失败（HTTP ${res.status}）`);
  }
  if (Number(res.headers.get("content-length")) > limit) {
    await res.body.cancel();
    throw appError("academy_download_too_large", "学院下载超过大小限制");
  }
  const reader = res.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) {
        await reader.cancel();
        throw appError("academy_download_too_large", "学院下载超过大小限制");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, length);
}

/** @param {Buffer | string} bytes @param {string} code */
export function parseJson(bytes, code) {
  try {
    const value = typeof bytes === "string" ? bytes : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return /** @type {unknown} */ (JSON.parse(value));
  } catch {
    throw appError(code, "学院文档不是有效的 UTF-8 JSON");
  }
}

/** @param {unknown} value @param {boolean} [imported] */
function artifactFiles(value, imported = false) {
  const files = record(value);
  if (!files || Object.keys(files).length > 2048) throw invalidArtifact("文件数量无效");
  const names = new Set();
  const directories = new Map();
  /** @type {[string, string][]} */
  const checked = [];
  const allowedSegment = imported ? /^[\p{L}\p{M}\p{N} _@.+()\-]{1,96}$/u : /^[A-Za-z0-9_@.+-]{1,96}$/;
  for (const [name, content] of Object.entries(files)) {
    const segments = name.split("/");
    if (name.length > 220 || segments.length > 20 || segments.some((segment) =>
      !allowedSegment.test(segment) || /[. ]$/.test(segment)
      || segment.toLowerCase() === ".git" || windowsDevice.test(segment))) {
      throw invalidArtifact(`文件路径无效：${name}`);
    }
    const folded = name.toLowerCase();
    if (names.has(folded) || typeof content !== "string" || /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(content)) {
      throw invalidArtifact(`文件重复或内容无效：${name}`);
    }
    names.add(folded);
    for (let n = 1; n < segments.length; n += 1) {
      const parent = segments.slice(0, n).join("/");
      const foldedParent = parent.toLowerCase();
      const prior = directories.get(foldedParent);
      if (prior !== undefined && prior !== parent) throw invalidArtifact(`目录大小写冲突：${name}`);
      directories.set(foldedParent, parent);
    }
    checked.push([name, content]);
  }
  for (const parent of directories.keys()) {
    if (names.has(parent)) throw invalidArtifact(`文件与目录重名：${parent}`);
  }
  return Object.fromEntries(checked);
}

/** @param {string} message */
function invalidArtifact(message) {
  return appError("academy_artifact_invalid", `学院资源包无效：${message}`);
}

/** @param {unknown} value @param {RegExp} keyPattern */
function envReferences(value, keyPattern) {
  if (value === undefined) return undefined;
  const map = record(value);
  if (!map) throw invalidArtifact("MCP 凭据须为键值对象");
  for (const [key, ref] of Object.entries(map)) {
    if (!keyPattern.test(key) || reserved.has(key.toLowerCase())) throw invalidArtifact(`MCP 凭据字段名无效：${key.slice(0, 120)}`);
    if (typeof ref !== "string" || !/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(ref)) throw invalidArtifact(`MCP 凭据字段 ${key} 须引用 env:VAR`);
  }
  return /** @type {Record<string, string>} */ (map);
}

/** @param {unknown} value @returns {McpServer} */
export function readMcpServer(value) {
  const server = record(value);
  if (server?.transport === "stdio") {
    const command = text(server.command, 512);
    const args = server.args ?? [];
    const env = envReferences(server.env, /^[A-Za-z_][A-Za-z0-9_]*$/);
    if (!command?.trim() || !Array.isArray(args) || args.length > 128 || args.some((arg) => text(arg, 4096) === null)) {
      throw invalidArtifact("MCP stdio 需要有效的命令和参数");
    }
    return { transport: "stdio", command, args, ...(env ? { env } : {}) };
  }
  if (server?.transport === "http") {
    const url = text(server.url, 2048);
    const parsed = url ? URL.parse(url) : null;
    const headers = envReferences(server.headers, /^[A-Za-z0-9-]+$/);
    if (!url || !parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw invalidArtifact("MCP HTTP 需要无内嵌凭据的 HTTP(S) URL");
    }
    return { transport: "http", url, ...(headers ? { headers } : {}) };
  }
  throw invalidArtifact("MCP 配置需要 stdio 或 http 传输");
}

/** @param {Buffer} bytes @param {CatalogEntry} entry @returns {Artifact} */
export function readArtifact(bytes, entry) {
  if (bytes.length > ARTIFACT_LIMIT || hash(bytes) !== entry.sha256) {
    throw appError("academy_hash_mismatch", `资源 SHA-256 校验失败：${resourceKey(entry)}`);
  }
  const raw = record(parseJson(bytes, "academy_artifact_invalid"));
  if (raw?.schemaVersion !== 1 || raw.kind !== entry.kind || raw.id !== entry.id || raw.version !== entry.version) {
    throw invalidArtifact(`资源类型、名称或版本与清单不符：${resourceKey(entry)}`);
  }
  switch (entry.kind) {
    case "skill": {
      const files = artifactFiles(raw.files, Boolean(entry.origin));
      if (!Object.hasOwn(files, "SKILL.md") || !files["SKILL.md"].trim()) throw invalidArtifact("技能需要 SKILL.md");
      if (entry.origin) {
        if (raw.url !== entry.url) throw invalidArtifact("导入来源与记录不符");
        /** @type {Record<string, string | Buffer>} */
        const decoded = files;
        for (const [name, value] of Object.entries(files)) {
          if (name === "SKILL.md") continue;
          const bytes = Buffer.from(value, "base64");
          if (bytes.toString("base64") !== value) throw invalidArtifact("附件编码无效：" + name);
          decoded[name] = bytes;
        }
        return { kind: "skill", files: decoded };
      }
      return { kind: "skill", files };
    }
    case "plugin": {
      const files = artifactFiles(raw.files);
      const pi = readRange(raw.pi);
      if (pi !== entry.pi || typeof raw.entry !== "string" || !raw.entry.endsWith(".mjs") || !Object.hasOwn(files, raw.entry)) {
        throw invalidArtifact("插件需要与清单一致的 pi 兼容范围和包内 .mjs 入口");
      }
      return { kind: "plugin", files, pi, entry: raw.entry };
    }
    case "mcp": return { kind: "mcp", server: readMcpServer(raw.server) };
    case "role": {
      const name = text(raw.name, 120);
      const description = text(raw.description ?? "", 2000);
      const persona = text(raw.persona, 32_000);
      const tools = raw.tools;
      if (!name?.trim() || description === null || persona === null || (tools !== undefined &&
        (!Array.isArray(tools) || tools.length > 32 || tools.some((tool) => !identifier(tool))))) {
        throw invalidArtifact("角色名称、说明、提示词或工具清单无效");
      }
      return { kind: "role", name, description, persona, resources: readRefs(raw.resources ?? []), ...(tools === undefined ? {} : { tools }) };
    }
  }
}
