import path from "node:path";
import { appError } from "../../shared/apperror.mjs";
import { identifier, record } from "./catalog.mjs";
import { encodeRolePackage, portableResource, ROLE_PACKAGE_URI, UNCONFIGURED_MCP_URL, MCP_PATH_PLACEHOLDER } from "./role-package-format.mjs";

/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {ReturnType<import("./native-roles.mjs").createAcademyRoles>} AcademyRoles */
/** @typedef {import("./role-package-format.mjs").PortableResource} PortableResource */
/** @typedef {import("./role-package-format.mjs").RolePackage} RolePackage */
/** @typedef {{id: string, label: string, kind: "secret" | "path" | "internal"}} Finding */

const keyPattern = /(?:\b(?:api[_-]?key|access[_-]?token|token|secret|password|authorization)\s*[:=]\s*["']?[A-Za-z0-9_./+\-=]{8,}|\bBearer\s+[A-Za-z0-9_./+\-=]{8,}|\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;
const pathPattern = /(?:\b[a-z]:[\\/][^\s"'<>]+|\\\\[\w.-]+\\[^\s"'<>]+|(?:^|[\s"'(=])\/(?:Users|home|tmp|private|Volumes|opt|var|usr|etc|mnt|Applications|Library|root)\/[^\s"'<>]+)/i;
const internalHost = /(?:^|\.)(?:localhost|local|internal|intranet)$|^(?:127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.|\[::1\])/i;

/** @param {LocalAcademy} local @param {AcademyRoles} roles @param {() => string[]} managedValues */
export function createRolePackageExport(local, roles, managedValues) {
  /** @param {unknown} input */
  function prepare(input) {
    const body = record(input);
    if (!body || !Array.isArray(body.roleKeys) || body.roleKeys.length < 1 || body.roleKeys.length > 128
      || !body.roleKeys.every(identifier)) throw appError("academy_role_package_invalid", "请选择要导出的角色。");
    const chosen = new Set(body.roleKeys);
    const selected = roles.listConfigs().filter(({ key }) => chosen.has(key));
    if (selected.length !== chosen.size) throw appError("academy_role_package_invalid", "所选角色已经变化，请重新选择。");
    const exclusions = new Set(Array.isArray(body.exclusions) ? body.exclusions : []);
    const accepted = new Set(Array.isArray(body.accepted) ? body.accepted : []);
    const edits = record(body.edits) ?? {};
    const managed = managedValues();
    /** @type {Finding[]} */
    const findings = [];
    /** @type {Map<string, PortableResource>} */
    const resources = new Map();

    /** @param {string} id @param {string} label @param {string} value @param {{fallback: string, absolute?: boolean, url?: boolean}} options */
    function review(id, label, value, { fallback, absolute, url }) {
      if (exclusions.has(id)) return fallback;
      if (typeof edits[id] === "string" && edits[id].length <= 32_000) value = edits[id];
      const endpoint = url ? URL.parse(value) : null;
      const sensitiveQuery = endpoint && [...endpoint.searchParams.keys()].some((key) => /token|secret|key|credential|password|signature/i.test(key));
      const kind = keyPattern.test(value) || sensitiveQuery || managed.some((secret) => value === secret || (secret.length >= 8 && value.includes(secret)))
        ? "secret" : pathPattern.test(value) || (absolute && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value)))
          ? "path" : endpoint && value !== UNCONFIGURED_MCP_URL && internalHost.test(endpoint.hostname) ? "internal" : null;
      if (kind && (kind !== "internal" || !accepted.has(id))) findings.push({ id, label, kind });
      return value;
    }

    /** @param {import("./catalog.mjs").ResourceRef} ref */
    function exportResource(ref) {
      const key = local.refKey(ref);
      const existing = resources.get(key);
      if (existing) return existing.entry;
      const { entry, artifact } = local.read(ref, true);
      const source = entry.origin === "github" ? entry.url : entry.origin === "local" ? "本地技能" : entry.origin ? "本机配置或角色包" : entry.url;
      if (artifact.kind === "plugin") {
        const resource = { entry, source };
        resources.set(key, resource);
        return entry;
      }
      const metadata = {
        ...entry,
        name: review(`${key}:name`, `${ref.id} / 名称`, entry.name, { fallback: ref.id }),
        description: review(`${key}:description`, `${ref.id} / 描述`, entry.description, { fallback: "" }),
      };
      const common = /** @type {const} */ ({ schemaVersion: 1, id: ref.id, version: ref.version });
      /** @type {import("./role-package-format.mjs").PortableArtifact} */
      let content;
      if (artifact.kind === "skill") {
        /** @type {Record<string, string>} */
        const files = {};
        for (const [file, original] of Object.entries(artifact.files).sort(([a], [b]) => a.localeCompare(b))) {
          const field = `${key}:file:${file}`;
          const text = original.toString();
          const value = review(field, `${ref.id} / ${file}`, text, { fallback: file === "SKILL.md" ? "此技能正文已在分享时排除。" : "" });
          if (file === "SKILL.md") files[file] = value || "此技能正文已在分享时排除。";
          else if (!exclusions.has(field)) files[file] = (value === text && Buffer.isBuffer(original) ? original : Buffer.from(value)).toString("base64");
        }
        content = { ...common, kind: "skill", url: ROLE_PACKAGE_URI, files };
      } else if (artifact.kind === "mcp") {
        const server = artifact.server;
        content = { ...common, kind: "mcp", server: server.transport === "stdio" ? {
          ...server,
          command: MCP_PATH_PLACEHOLDER.test(server.command) ? server.command : review(`${key}:command`, `${ref.id} / 启动命令`, server.command,
            { fallback: "{{CUBICLE_LOCAL_PATH_COMMAND}}", absolute: true }),
          args: server.args.map((arg, index) => MCP_PATH_PLACEHOLDER.test(arg) ? arg : review(`${key}:arg:${index}`, `${ref.id} / 启动参数 ${index + 1}`, arg,
            { fallback: `{{CUBICLE_LOCAL_PATH_ARG_${index + 1}}}`, absolute: true })),
        } : { ...server, url: review(`${key}:url`, `${ref.id} / 服务地址`, server.url, { fallback: UNCONFIGURED_MCP_URL, url: true }) } };
      } else {
        throw appError("academy_role_package_invalid", "角色不能嵌套另一个角色包。");
      }
      const portable = portableResource(metadata, content);
      resources.set(key, { entry: portable.entry, artifact: content, source });
      return portable.entry;
    }

    const configs = selected.map(({ role: _template, ...role }) => ({
      ...role,
      name: review(`role:${role.key}:name`, `${role.name} / 名称`, role.name, { fallback: role.key }),
      description: review(`role:${role.key}:description`, `${role.name} / 描述`, role.description, { fallback: "" }),
      persona: review(`role:${role.key}:persona`, `${role.name} / 提示词`, role.persona, { fallback: "" }),
      resources: role.resources.map((ref) => {
        const { kind, id, version, sha256 } = exportResource(ref);
        return { kind, id, version, sha256 };
      }),
    }));
    const document = /** @type {RolePackage} */ ({ schemaVersion: 1, kind: "cubicle-role", roles: configs, resources: [...resources.values()] });
    return { document, findings };
  }

  /** @param {unknown} input */
  function previewExport(input) {
    const { document, findings } = prepare(input);
    return { roles: document.roles.map(({ key, name, resources }) => ({ key, name, count: resources.length })),
      resourceCount: document.resources.length, findings };
  }
  /** @param {unknown} input */
  function exportFile(input) {
    const { document, findings } = prepare(input);
    if (record(input)?.confirmed !== true || findings.length) throw appError("academy_role_export_review", "请完成预检并确认导出内容。");
    return { document, bytes: encodeRolePackage(document), name: document.roles.length === 1 ? document.roles[0].key : "cubicle-roles" };
  }
  return { previewExport, exportFile };
}
