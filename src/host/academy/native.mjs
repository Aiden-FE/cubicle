import { createBatches } from "./batches.mjs";
import { isDeepStrictEqual } from "node:util";
import { appError } from "../../shared/apperror.mjs";
import {
  ACADEMY_CATALOG_URL, ARTIFACT_LIMIT, CATALOG_LIMIT, download, parseJson, readArtifact,
  readCatalog, readRef, record, requirePiVersion, resourceKey,
} from "./catalog.mjs";
import { createLocalAcademy } from "./local-resources.mjs";
import { createAcademyRoles } from "./native-roles.mjs";
import { createSkillImporter } from "./skill-import.mjs";
import { createMcpConnectors } from "./mcp-connectors.mjs";
import { createResourceLifecycle } from "./resource-lifecycle.mjs";
import { createRolePackageExport } from "./role-package-export.mjs";
import { createRolePackageImport } from "./role-package-import.mjs";

export { ACADEMY_CATALOG_URL };

/** @typedef {import('./catalog.mjs').CatalogEntry} CatalogEntry */
/** @typedef {ReturnType<ReturnType<typeof createAcademyRoles>['listRoleProjections']>} RoleProjections */

/** @param {{dataDir: string, store?: import("./resource-lifecycle.mjs").AcademyStore, piVersion?: string, fetch?: typeof globalThis.fetch, mcpKey?: Buffer | (() => Buffer | undefined), mcpEnv?: NodeJS.ProcessEnv}} options */
export function createAcademy({ dataDir, store, piVersion = "1.8.0", fetch: fetcher = globalThis.fetch, mcpKey, mcpEnv }) {
  const local = createLocalAcademy(dataDir);
  const importer = createSkillImporter(local, fetcher);
  const connectors = createMcpConnectors(local, { key: mcpKey, env: mcpEnv });
  const roles = createAcademyRoles(local, piVersion, connectors, store?.listRoles);
  const lifecycle = createResourceLifecycle(local, roles, store);
  const rolePackages = {
    ...createRolePackageExport(local, roles, connectors.managedValues),
    ...createRolePackageImport(local, roles, connectors, piVersion, store),
  };
  /** @type {CatalogEntry[]} */
  let catalog = [];
  /** @type {string | null} */
  let catalogError = null;
  try {
    const cached = local.stateFile("catalog.json", CATALOG_LIMIT);
    if (cached !== null) catalog = readCatalog(cached);
  } catch (error) {
    catalogError = error instanceof Error ? error.message : String(error);
  }
  /** @type {Map<string, Promise<CatalogEntry>>} */
  const installing = new Map();

  /** @param {CatalogEntry} entry */
  function compatibility(entry) {
    try {
      if (entry.pi) requirePiVersion(entry.pi, piVersion);
      return { compatible: true, incompatibility: null };
    } catch (error) {
      return { compatible: false, incompatibility: error instanceof Error ? error.message : String(error) };
    }
  }

  /** @param {CatalogEntry} entry @param {CatalogEntry | undefined} listed */
  function withCatalogMetadata(entry, listed) {
    if (listed?.sha256 !== entry.sha256) return entry;
    return {
      ...entry,
      ...(entry.requirements === undefined && listed.requirements !== undefined ? { requirements: listed.requirements } : {}),
      ...(listed.categories === undefined ? {} : { categories: listed.categories }),
    };
  }

  function view() {
    const catalogByKey = new Map(catalog.map((entry) => [resourceKey(entry), entry]));
    const archived = local.archivedKeys();
    const installed = local.list().map((entry) => {
      const key = resourceKey(entry);
      return { ...withCatalogMetadata(entry, catalogByKey.get(key)), key, ...compatibility(entry),
        ...(archived.has(local.refKey(entry)) ? { archived: true } : {}) };
    });
    const installedVersions = new Map(installed.map((entry) => [entry.key, entry.sha256]));
    return {
      source: ACADEMY_CATALOG_URL,
      roles: roles.listRoleProjections(),
      catalogError,
      installed,
      resources: catalog.map((entry) => ({
        ...entry, key: resourceKey(entry), installed: installedVersions.get(resourceKey(entry)) === entry.sha256,
        ...compatibility(entry),
      })),
      cli: { available: true, version: null, reason: null },
    };
  }

  /** @type {Promise<ReturnType<typeof view>> | null} */
  let refreshing = null;
  function refresh() {
    if (!refreshing) {
      refreshing = (async () => {
        try {
          const response = await download(fetcher, ACADEMY_CATALOG_URL, CATALOG_LIMIT);
          const entries = readCatalog(parseJson(response, "academy_catalog_invalid"));
          local.writeState("catalog.json", { schemaVersion: 1, resources: entries });
          catalog = entries;
          catalogError = null;
        } catch (error) {
          catalogError = error instanceof Error ? error.message : String(error);
        }
        return view();
      })().finally(() => { refreshing = null; });
    }
    return refreshing;
  }

  async function snapshot() {
    return view();
  }

  /** @param {unknown} payload */
  async function installEntry(payload) {
    const body = record(payload);
    if (body?.confirmed !== true) {
      throw appError("academy_resource_unconfirmed", "请确认学院资源的来源与版本后再安装");
    }
    const ref = readRef(body);
    const key = resourceKey(ref);
    /** @type {CatalogEntry} */
    let entry;
    if (local.entryAt(ref)) {
      entry = withCatalogMetadata(local.read(ref, true).entry, catalog.find((item) => resourceKey(item) === key));
      if (entry.pi) requirePiVersion(entry.pi, piVersion);
    } else {
      const catalogEntry = catalog.find((item) => resourceKey(item) === key && item.sha256 === ref.sha256);
      if (!catalogEntry) throw appError("academy_resource_unavailable", `当前官方清单不含已确认的版本：${key}`);
      if (catalogEntry.pi) requirePiVersion(catalogEntry.pi, piVersion);
      const installKey = `${key}:${ref.sha256}`;
      let operation = installing.get(installKey);
      if (!operation) {
        operation = (async () => {
          const bytes = await download(fetcher, catalogEntry.url, ARTIFACT_LIMIT);
          const artifact = readArtifact(bytes, catalogEntry);
          return local.publish(catalogEntry, bytes, artifact);
        })().finally(() => installing.delete(installKey));
        installing.set(installKey, operation);
      }
      entry = await operation;
    }
    return { ...entry, key };
  }

  /** @param {unknown} payload */
  async function install(payload) {
    const entry = await installEntry(payload);
    return { ...entry, ok: /** @type {const} */ (true), echo: `已安装 ${entry.name} ${entry.version}`, snapshot: view() };
  }

  /** @param {unknown} payload */
  async function saveRole(payload) {
    const body=record(payload);
    const expected=record(body?.expected);
    if(expected) {
      const latest=roles.listAllConfigs().find(r=>r.key===body?.key);
      if (!latest || !isDeepStrictEqual(expected.resources,latest.resources) || !isDeepStrictEqual(expected.tools,latest.tools) ||
        !isDeepStrictEqual(expected.mcpGrants??{},latest.mcpGrants??{})) {
        throw appError("academy_role_changed","该角色能力已变更，请重新打开角色编辑器核对后保存。");
      }
    }
    const role = roles.saveRole(payload);
    store?.syncRoleProjection(roles.listRoleProjections());
    return role;
  }

  /** @param {unknown} payload */
  function installSkill(payload) {
    const entry = importer.installSkill(payload);
    return { ...entry, key: resourceKey(entry), ok: true, echo: `已安装 ${entry.name} ${entry.version}`, snapshot: view() };
  }

  /** @param {unknown} payload */
  async function installBatchItem(payload) {
    const ref = readRef(payload);
    if(!local.entryAt(ref)){
      const staged=importer.publishStaged(ref);
      if(staged)return staged;
    }
    return installEntry(payload);
  }
  return { previewChoice: importer.previewChoice, batches: createBatches(local, installBatchItem, importer.stage, roles, ()=>store?.syncRoleProjection(roles.listRoleProjections())), snapshot, refresh, install, previewSkill: importer.previewSkill, installSkill, connectors, lifecycle, rolePackages, ...roles, saveRole };
}
