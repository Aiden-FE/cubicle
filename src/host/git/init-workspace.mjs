import { readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { appError } from "../../shared/apperror.mjs";
import { DEFAULT_GIT_IDENTITY, gitToolEnvironment, runGit } from "./runtime.mjs";

/** @param {unknown} directory @returns {Promise<string | null>} */
export async function emptyWorkspaceDirectory(directory) {
  if (typeof directory !== "string" || !path.isAbsolute(directory) || directory.includes("\0")) return null;
  try {
    const canonical = await realpath(directory);
    return (await readdir(canonical)).length === 0 ? canonical : null;
  } catch {
    return null;
  }
}

/**
 * Narrow write operation for a user-confirmed empty directory.
 * @param {string} confirmedDirectory Canonical directory shown in the native confirmation.
 * @param {import('./runtime.mjs').GitIdentity} [identity]
 */
export async function initializeEmptyWorkspace(confirmedDirectory, identity = DEFAULT_GIT_IDENTITY) {
  if (await emptyWorkspaceDirectory(confirmedDirectory) !== confirmedDirectory) {
    throw appError("workspace_changed", "目录已变化或已包含文件，请重新选择项目组目录。");
  }
  // Validate before creating .git. Do not read the staging index when creating
  // the baseline. If another process makes a first commit, the compare-and-set
  // in update-ref leaves its HEAD in place.
  gitToolEnvironment(identity);
  const run = async (/** @type {string[]} */ argv) => {
    const result = await runGit(argv, confirmedDirectory, { identity });
    if (result.failedToStart) throw appError("git_unavailable", "找不到 Git 或选中的目录已不可用。");
    if (result.status !== 0) throw appError("workspace_init_failed", "无法初始化 Git 和首个提交，请检查所选目录。");
    return result.stdout.trim();
  };
  await run(["init", "--quiet", "--template=", "--initial-branch=main", "."]);
  const tree = await run(["mktree"]);
  const sha = await run(["commit-tree", tree, "--no-gpg-sign", "-m", "Initialize Cubicle workspace"]);
  await run(["update-ref", "HEAD", sha, "0".repeat(sha.length)]);
  return { sha };
}
