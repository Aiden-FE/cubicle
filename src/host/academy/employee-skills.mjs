import { readdir } from "node:fs/promises";

import { appError } from "../../shared/apperror.mjs";
import { dirContentSha } from "./neo-roles.mjs";
import { parseResourceKey, resolveResourcePath } from "./skill-files.mjs";

/** @param {string} neoHome @param {string} key */
export async function readDomainSkill(neoHome, key) {
  const { prefix, container, skill } = parseResourceKey({ resourceKey: key });
  if (prefix !== "d") throw appError("invalid_payload", "请选择有效的学院领域技能");
  const components = ["library", container, skill];
  const { path: target } = await resolveResourcePath(neoHome, components);
  await resolveResourcePath(neoHome, [...components, "SKILL.md"], true);
  const hash = await dirContentSha(target, { strict: true });
  return { name: skill, target, source: `domain:${container}`, hash };
}

/** @param {string} neoHome @param {string[]} components @param {{includeLinks?: boolean}} [options] */
export async function listResourceDirs(neoHome, components, { includeLinks = false } = {}) {
  try {
    const { path } = await resolveResourcePath(neoHome, components);
    const entries = await readdir(path, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory() || (includeLinks && entry.isSymbolicLink())).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

/** @param {string} key */
export function unavailableSkill(key) {
  return appError("academy_resource_unavailable", `技能「${key}」已不可用，请重新选择`);
}
