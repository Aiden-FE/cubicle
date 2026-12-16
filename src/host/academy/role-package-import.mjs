import { randomUUID } from "node:crypto";
import { appError } from "../../shared/apperror.mjs";
import { hash, parseJson, readArtifact, readCatalogEntry, record, requirePiVersion, resourceKey, text } from "./catalog.mjs";
import { readInstalledEntry } from "./local-resources.mjs";
import { readRole } from "./native-roles.mjs";
import { mcpRuntimeProblem } from "./mcp-readiness.mjs";
import { portableResource, ROLE_PACKAGE_LIMIT } from "./role-package-format.mjs";

/** @typedef {import("./catalog.mjs").CatalogEntry} CatalogEntry */
/** @typedef {import("./catalog.mjs").ResourceRef} ResourceRef */
/** @typedef {import("./catalog.mjs").Artifact} Artifact */
/** @typedef {import("./role-package-format.mjs").PortableArtifact} PortableArtifact */
/** @typedef {import("./native-roles.mjs").RoleConfig} RoleConfig */
/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {ReturnType<import("./native-roles.mjs").createAcademyRoles>} AcademyRoles */
/** @typedef {ReturnType<import("./mcp-connectors.mjs").createMcpConnectors>} Connectors */
/** @typedef {import("./resource-lifecycle.mjs").AcademyStore} AcademyStore */

const invalid = () => appError("academy_role_package_invalid", "角色包格式、校验值或资源引用无效。");
/** @param {ResourceRef} ref */
const exactKey = (ref) => `${resourceKey(ref)}:${ref.sha256}`;

/** @param {string} input */
function readPackage(input) {
  if (typeof input !== "string" || Buffer.byteLength(input) > ROLE_PACKAGE_LIMIT) throw invalid();
  const raw = record(parseJson(Buffer.from(input), "academy_role_package_invalid"));
  if (raw?.schemaVersion !== 1 || raw.kind !== "cubicle-role" || !Array.isArray(raw.roles) || !raw.roles.length
    || raw.roles.length > 128 || !Array.isArray(raw.resources) || raw.resources.length > 8192) throw invalid();
  const { sha256, ...document } = raw;
  if (sha256 !== hash(JSON.stringify(document))) throw invalid();
  const roles = raw.roles.map(readRole);
  if (roles.some(({ role }) => role) || new Set(roles.map(({ key }) => key)).size !== roles.length) throw invalid();
  /** @type {Map<string, {entry: CatalogEntry, source: string, portable: PortableArtifact | null, artifact: Artifact | null}>} */
  const resources = new Map();
  for (const rawItem of raw.resources) {
    const item = record(rawItem);
    const entry = readInstalledEntry(item?.entry);
    const source = text(item?.source, 4096);
    if (source === null || entry.kind === "role") throw invalid();
    if (resources.has(exactKey(entry))) throw invalid();
    if (entry.kind === "plugin") {
      if (item?.artifact !== undefined || entry.origin) throw invalid();
      resources.set(exactKey(entry), { entry: readCatalogEntry(entry), source, artifact: null, portable: null });
      continue;
    }
    if (entry.origin !== "package" || !record(item?.artifact)) throw invalid();
    const portable = /** @type {PortableArtifact} */ (item?.artifact);
    resources.set(exactKey(entry), { entry, source, portable, artifact: readArtifact(Buffer.from(JSON.stringify(portable)), entry) });
  }
  if (roles.some((role) => role.resources.some((ref) => !resources.has(exactKey(ref))))) throw invalid();
  return { roles, resources };
}

/** @param {Artifact} artifact */
function comparable(artifact) {
  if (artifact.kind === "mcp") {
    const { server } = artifact;
    const fields = Object.entries(server.transport === "http" ? server.headers ?? {} : server.env ?? {}).sort();
    return JSON.stringify(server.transport === "http" ? ["http", server.url, fields] : ["stdio", server.command, server.args, fields]);
  }
  if (artifact.kind === "skill") return JSON.stringify(Object.entries(artifact.files).sort(([a], [b]) => a.localeCompare(b))
    .map(([name, content]) => [name, hash(content)]));
  return null;
}

/** @param {LocalAcademy} local @param {AcademyRoles} roles @param {Connectors} connectors @param {string} piVersion @param {AcademyStore} [store] */
export function createRolePackageImport(local, roles, connectors, piVersion, store) {
  /** @type {{ token: string, pkg: ReturnType<typeof readPackage>, previous: string } | null} */
  let preview = null;

  /** @param {RoleConfig} incoming @param {RoleConfig[]} existing */
  function conflicts(incoming, existing) {
    return existing.filter((role) => role.key === incoming.key || role.name.trim().toLowerCase() === incoming.name.trim().toLowerCase());
  }

  /** @param {unknown} data */
  function previewImport(data) {
    preview = null;
    if (typeof data !== "string") throw invalid();
    const pkg = readPackage(data);
    const token = randomUUID();
    const existing = roles.listAllConfigs();
    preview = { token, pkg, previous: hash(JSON.stringify(existing)) };
    const dependencies = Object.fromEntries([...pkg.resources].map(([key, item]) => {
      const files = item.artifact?.kind === "skill" ? Object.keys(item.artifact.files) : [];
      return [key, { entry: item.entry, source: item.source, files,
          scripts: files.filter((file) => /\.(?:py|sh|bash|js|mjs|cjs|ts|ps1|rb|pl|exe|dll|cmd|bat|bin|app)$/i.test(file)),
          server: item.artifact?.kind === "mcp" ? item.artifact.server : null,
      }];
    }));
    return { token, dependencies, roles: pkg.roles.map((role) => ({
      ...role, conflicts: conflicts(role, existing),
    })) };
  }

  /** @param {unknown} input */
  function importRoles(input) {
    const body = record(input);
    if (body?.confirmed !== true || !preview || body.token !== preview.token || !Array.isArray(body.selections) || !body.selections.length
      || body.selections.length > 128) throw appError("academy_role_import_unconfirmed", "请预览角色包，选择角色并确认导入。");
    const { pkg, previous } = preview;
    const existing = roles.listAllConfigs();
    const stored = roles.listConfigs();
    if (hash(JSON.stringify(existing)) !== previous) throw appError("academy_role_import_conflict", "本机角色已有改动，请重新打开角色包预览。");
    const plan = new Map(stored.map((role) => [role.key, role]));
    const localKeys = new Set(existing.map(({ key }) => key));
    const selected = new Set();
    const updated = new Set();
    const imports = body.selections.map((value) => {
      const selection = record(value);
      const incoming = pkg.roles.find(({ key }) => key === selection?.key);
      if (!incoming || selected.has(incoming.key)) throw invalid();
      selected.add(incoming.key);
      let key = incoming.key;
      let name = incoming.name;
      if (selection?.action === "update") {
        const target = conflicts(incoming, existing).find(({ key }) => key === selection.targetKey);
        if (!target || updated.has(target.key)) throw appError("academy_role_import_conflict", "请选择各自独立的更新目标。");
        key = target.key;
      } else if (selection?.action === undefined || selection.action === "copy") {
        if (conflicts(incoming, existing).length || conflicts(incoming, [...plan.values()]).length || updated.has(key)) {
          const suffix = (/** @type {number} */ index) => `-imported${index > 1 ? `-${index}` : ""}`;
          let index = 1;
          do { key = incoming.key.slice(0, 64 - suffix(index).length) + suffix(index++); }
          while (localKeys.has(key) || plan.has(key) || updated.has(key));
          name = `${incoming.name.slice(0, 107)}（导入${index > 2 ? index - 1 : ""}）`;
        }
      } else { throw invalid(); }
      updated.add(key);
      const config = { ...incoming, key, name };
      plan.set(key, config);
      return config;
    });
    const installed = local.list().filter((entry) => !local.isArchived(entry));
    /** @type {Map<string, ResourceRef>} */
    const mapped = new Map();
    /** @type {CatalogEntry[]} */
    const published = [];
    let rolesChanged = false;
    try {
      for (const config of imports) {
        config.resources = config.resources.map((ref) => {
          const key = exactKey(ref);
          const resolved = mapped.get(key);
          if (resolved) return resolved;
          const item = pkg.resources.get(key);
          if (!item) throw invalid();
          if (!item.portable || !item.artifact) return ref; // Official plugin retains a pinned reference until installed.
          const candidates = installed.filter((entry) => entry.kind === ref.kind && entry.id === ref.id);
          const signature = comparable(item.artifact);
          const versionExists = local.entryAt(ref);
          const same = candidates.filter(({ version }) => version === ref.version || versionExists).find((entry) => {
            try { return comparable(local.read(entry, true).artifact) === signature; } catch { return false; }
          });
          if (same) {
            const { kind, id, version, sha256 } = same;
            const existingRef = { kind, id, version, sha256 };
            mapped.set(key, existingRef);
            return existingRef;
          }
          const [major, minor, patch] = ref.version.split(".").map(Number);
          let version = ref.version;
          for (let n = 1; local.entryAt({ ...ref, version }); n++) version = `${major}.${minor}.${patch + n}`;
          const portable = portableResource(item.entry, { ...item.portable, version });
          const localEntry = ref.kind === "mcp" ? { ...portable.entry, credentialScope: randomUUID().replaceAll("-", "") } : portable.entry;
          const entry = local.publish(localEntry, portable.bytes, readArtifact(portable.bytes, localEntry));
          published.push(entry);
          installed.push(entry);
          const { kind, id, sha256 } = entry;
          const newRef = { kind, id, version, sha256 };
          mapped.set(key, newRef);
          return newRef;
        });
      }
      roles.replaceConfigs([...plan.values()]);
      rolesChanged = true;
      store?.syncRoleProjection(roles.listRoleProjections());
    } catch (error) {
      let restored = !rolesChanged;
      if (rolesChanged) {
        try {
          roles.replaceConfigs(stored);
          restored = true;
          store?.syncRoleProjection(roles.listRoleProjections());
        } catch {
          // Keep files if restoring the roles failed, so their references remain valid.
        }
      }
      let cleanupFailed = false;
      if (restored) for (const entry of published) {
        try { local.remove(entry); } catch { cleanupFailed = true; }
      }
      if (!restored || cleanupFailed) throw appError("academy_role_import_incomplete", "角色导入未能完整撤回，请重新打开学院检查导入结果。");
      throw error;
    }
    preview = null;
    return imports.map(({ key, name }) => ({ key, name }));
  }

  /** @param {string} key @param {number} companyId */
  function readiness(key, companyId) {
    const role = roles.listConfigs().find((role) => role.key === key);
    if (!role) return [];
    return role.resources.flatMap((ref) => {
      /** @type {{ref: ResourceRef, name: string, problem: string}[]} */
      const issues = [];
      try {
        const { entry } = local.read(ref);
        if (entry.pi) requirePiVersion(entry.pi, piVersion);
        if (ref.kind === "mcp") {
          const details = connectors.inspect(ref, companyId);
          const runtime = mcpRuntimeProblem(details.server);
          if (runtime) issues.push({ ref, name: entry.name, problem: runtime });
          for (const item of details.bindings.filter(({ ready }) => !ready)) {
            issues.push({ ref, name: entry.name, problem: `请为当前公司绑定凭据 ${item.name}` });
          }
          if (!role.mcpGrants?.[ref.id]?.tools.length) issues.push({ ref, name: entry.name, problem: "请为角色授权 MCP 工具" });
        }
      } catch {
        issues.push({ ref, name: ref.id, problem: ref.kind === "plugin" ? `请安装兼容的官方插件 ${ref.version}` : "请重新安装所需资源" });
      }
      return issues;
    });
  }

  return { previewImport, importRoles, readiness };
}
