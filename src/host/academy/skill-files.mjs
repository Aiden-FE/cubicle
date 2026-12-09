import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";

import { appError } from "../../shared/apperror.mjs";

/** Neo's role/domain and skill name patterns. */
export const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
export const SKILL_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
export const MAX_SKILL_DETAIL_BYTES = 256 * 1024;

/** @param {unknown} payload */
export function parseResourceKey(payload) {
  const resourceKey = /** @type {{resourceKey?: unknown} | null | undefined} */ (payload)?.resourceKey;
  const match = typeof resourceKey === "string" && resourceKey.length <= 322
    ? /^([dr]):([^/]+)\/([^/]+)$/.exec(resourceKey)
    : null;
  const [, prefix, container, skill] = match ?? [];
  const validContainer = container && NAME_PATTERN.test(container) && !WINDOWS_DEVICE_NAME.test(container);
  const validSkill = skill && skill.length <= 255 && SKILL_NAME_PATTERN.test(skill) && !/[.\s]$/.test(skill) && !WINDOWS_DEVICE_NAME.test(skill);
  if (!validContainer || !validSkill) {
    throw appError("invalid_payload", "resourceKey 必须是 d:<领域>/<技能> 或 r:<角色>/<技能>，且使用有效的 Neo 名称");
  }
  return { prefix, container, skill };
}

/**
 * Check every descendant of the configured home. realpath also detects Windows
 * junctions that lstat may report as normal directories in Electron.
 * @param {string} neoHome
 * @param {string[]} components
 * @param {boolean} [file] expected kind of the final component
 */
export async function resolveResourcePath(neoHome, components, file = false) {
  try {
    let current = await fs.realpath(neoHome);
    for (const [index, component] of components.entries()) {
      const candidate = path.join(current, component);
      const stat = await fs.lstat(candidate);
      if (stat.isSymbolicLink()) throw unsafePath();
      const expectFile = file && index === components.length - 1;
      if (expectFile ? !stat.isFile() : !stat.isDirectory()) throw missingResource();
      const real = await fs.realpath(candidate);
      if (path.relative(candidate, real) !== "" || (expectFile && stat.nlink !== 1)) throw unsafePath();
      if (index === components.length - 1) return { path: real, stat };
      current = real;
    }
    throw missingResource();
  } catch (err) {
    throw normalizeResourceError(err);
  }
}

function unsafePath() {
  return appError("academy_resource_unsafe_path", "学院资源路径指向链接，无法安全读取");
}

function missingResource() {
  return appError("academy_resource_not_found", "学院资源或 SKILL.md 不存在");
}

/** @param {unknown} err */
function normalizeResourceError(err) {
  const code = /** @type {NodeJS.ErrnoException | null | undefined} */ (err)?.code;
  if (code?.startsWith("academy_")) return err;
  if (code === "ENOENT" || code === "ENOTDIR") return missingResource();
  if (code === "ELOOP") return unsafePath();
  return appError("academy_resource_read_failed", "无法读取学院资源");
}

/** @param {string} neoHome @param {string[]} components */
export async function readSkillDetail(neoHome, components) {
  const target = await resolveResourcePath(neoHome, [...components, "SKILL.md"], true);
  const tooLarge = () => appError("academy_skill_too_large", `SKILL.md 超过 ${MAX_SKILL_DETAIL_BYTES / 1024} KiB，无法预览`);
  try {
    // Bound the actual read as well as the initial size. Editors may grow the file after stat.
    if (target.stat.size > MAX_SKILL_DETAIL_BYTES) throw tooLarge();
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const handle = await fs.open(target.path, flags);
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== target.stat.ino || stat.dev !== target.stat.dev) {
        throw appError("academy_resource_unsafe_path", "学院资源预览文件在读取前发生变化");
      }
      const bytes = Buffer.alloc(MAX_SKILL_DETAIL_BYTES + 1);
      let size = 0;
      while (size < bytes.length) {
        const { bytesRead } = await handle.read(bytes, size, bytes.length - size);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size > MAX_SKILL_DETAIL_BYTES) throw tooLarge();
      return { content: bytes.toString("utf8", 0, size) };
    } finally {
      await handle.close();
    }
  } catch (err) {
    throw normalizeResourceError(err);
  }
}
