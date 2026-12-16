import { appError } from "../../shared/apperror.mjs";
import { identifier, record } from "./catalog.mjs";

/** @typedef {{tools: string[], required: boolean}} McpGrant */
/** @typedef {Record<string, McpGrant>} McpGrants */
/** @typedef {{ref: import("./catalog.mjs").ResourceRef, name: string, grant: McpGrant | null}} PinnedConnector */

/** @param {unknown} name */
export const validMcpToolName = (name) => typeof name === "string" && /^[^\u0000-\u001f\u007f]{1,128}$/.test(name);

/** @param {unknown} value @param {import("./catalog.mjs").ResourceRef[]} resources @returns {McpGrants} */
export function readMcpGrants(value, resources) {
  const document = record(value);
  if (!document) throw appError("academy_mcp_grants_invalid", "MCP 工具授权无效。");
  const ids = new Set(resources.filter(({ kind }) => kind === "mcp").map(({ id }) => id));
  /** @type {[string, McpGrant][]} */
  const entries = [];
  for (const [id, raw] of Object.entries(document)) {
    const grant = record(raw);
    if (!identifier(id) || !ids.has(id) || !grant || typeof grant.required !== "boolean"
      || !Array.isArray(grant.tools) || grant.tools.length > 512 || !grant.tools.every(validMcpToolName)) {
      throw appError("academy_mcp_grants_invalid", `MCP 工具授权无效：${id}`);
    }
    entries.push([id, { required: grant.required, tools: [...new Set(grant.tools)].sort() }]);
  }
  return Object.fromEntries(entries);
}

/** @param {McpGrants | undefined} grants @param {import("./catalog.mjs").ResourceRef[]} resources */
export function retainMcpGrants(grants, resources) {
  if (!grants) return undefined;
  return Object.fromEntries(resources.filter(({ kind, id }) => kind === "mcp" && Object.hasOwn(grants, id))
    .map(({ id }) => [id, grants[id]]));
}
