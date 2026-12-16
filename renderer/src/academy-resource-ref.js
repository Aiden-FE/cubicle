/** @typedef {import("./AcademyPanel.jsx").ResourceRef} ResourceRef */

export const KIND_LABELS = { skill: "技能", mcp: "MCP 连接器", plugin: "pi 插件", role: "角色模板" };

/** @param {import("./AcademyPanel.jsx").ResourceEntry} entry */
export function sourceLabel({ origin }) {
  return origin ? { github: "GitHub", local: "本地导入", manual: "本机配置", package: "角色包" }[origin] : "官方目录";
}

/** @param {ResourceRef} resource @returns {ResourceRef} */
export function resourceRef({ kind, id, version, sha256 }) {
  return { kind, id, version, sha256 };
}

/** @param {ResourceRef} ref */
export function resourceVersionId({ kind, id, version, sha256 }) {
  return `${kind}:${id}@${version}:${sha256}`;
}

/** @param {ResourceRef} ref */
export function resourceGroupId({ kind, id }) {
  return `${kind}:${id}`;
}
