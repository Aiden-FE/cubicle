import { appError } from "../../shared/apperror.mjs";
import { hash, readArtifact, readRef } from "./catalog.mjs";
import { readInstalledEntry } from "./local-resources.mjs";

export const ROLE_PACKAGE_LIMIT = 64 * 1024 * 1024;
export const ROLE_PACKAGE_URI = "cubicle:role-package";
export const UNCONFIGURED_MCP_URL = "https://cubicle.invalid/mcp";
export const MCP_PATH_PLACEHOLDER = /^\{\{CUBICLE_LOCAL_PATH_[A-Z0-9_]+\}\}$/;
/** @typedef {import("./catalog.mjs").CatalogEntry} CatalogEntry */
/** @typedef {import("./catalog.mjs").McpServer} McpServer */
/** @typedef {import("./native-roles.mjs").RoleConfig} RoleConfig */
/** @typedef {{schemaVersion: 1, kind: "skill", id: string, version: string, url: string, files: Record<string, string>}
 *   | {schemaVersion: 1, kind: "mcp", id: string, version: string, server: McpServer}} PortableArtifact */
/** @typedef {{entry: CatalogEntry, artifact?: PortableArtifact, source: string}} PortableResource */
/** @typedef {{schemaVersion: 1, kind: "cubicle-role", roles: RoleConfig[], resources: PortableResource[]}} RolePackage */

/** @param {CatalogEntry} source @param {PortableArtifact} artifact */
export function portableResource(source, artifact) {
  const bytes = Buffer.from(JSON.stringify(artifact));
  const ref = readRef({ ...artifact, sha256: hash(bytes) });
  const entry = readInstalledEntry({
    ...ref, name: source.name, description: source.description, origin: "package", url: ROLE_PACKAGE_URI,
  });
  readArtifact(bytes, entry);
  return { entry, bytes };
}

/** @param {RolePackage} document */
export function encodeRolePackage(document) {
  const bytes = JSON.stringify({ ...document, sha256: hash(JSON.stringify(document)) });
  if (Buffer.byteLength(bytes) > ROLE_PACKAGE_LIMIT) throw appError("academy_role_package_large", "角色包过大，请减少本次选择的角色或附件。");
  return bytes;
}
