import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appError } from "../../shared/apperror.mjs";
import { ROLE_PACKAGE_LIMIT } from "./role-package-format.mjs";

/** @param {string} dataDir @param {string} bytes */
export async function stageRolePackage(dataDir, bytes) {
  const folder = await mkdtemp(path.join(dataDir, ".role-package-"));
  try {
    const file = path.join(folder, "export.cubicle-role");
    await writeFile(file, bytes, { mode: 0o600, flag: "wx" });
    return { file, folder };
  } catch (error) {
    await rm(folder, { recursive: true, force: true, maxRetries: 4 });
    throw error;
  }
}

/** @param {unknown} selectedFile */
export async function readRolePackageFile(selectedFile) {
  if (typeof selectedFile !== "string" || !path.isAbsolute(selectedFile) || path.extname(selectedFile).toLowerCase() !== ".cubicle-role") {
    throw appError("academy_role_package_invalid", "请打开 .cubicle-role 文件。");
  }
  const handle = await open(selectedFile, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > ROLE_PACKAGE_LIMIT) throw appError("academy_role_package_invalid", "角色包文件无效或超过 64 MiB。");
    const bytes = Buffer.alloc(info.size);
    let total = 0;
    while (total < bytes.length) {
      const { bytesRead } = await handle.read(bytes, total, bytes.length - total, total);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total !== bytes.length) throw appError("academy_role_package_invalid", "角色包读取期间发生变化。");
    return bytes.toString("utf8");
  } finally { await handle.close(); }
}
