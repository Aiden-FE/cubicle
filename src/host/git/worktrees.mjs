import { createHash } from "node:crypto";
import { lstat, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appError } from "../../shared/apperror.mjs";
import { runGit } from "./runtime.mjs";

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const TASK_BRANCH = /^cubicle\/(task-[a-f0-9]{24})$/;

/** @typedef {{ projectDir: string, baseSha: string, branch: string, workspaceDir: string }} WorktreePlan */
/** @typedef {{ state: 'ready'|'released', clean: boolean, head: string|null, porcelain: string }} WorktreeStatus */
/** @typedef {{ released: boolean, reason?: 'busy'|'dirty', porcelain?: string }} ReleaseResult */

/** @param {string} file */
async function entry(file) {
  try {
    return await lstat(file);
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return null;
    throw err;
  }
}

/** @param {string} lhs @param {string} rhs */
function samePath(lhs, rhs) {
  const normalized = [path.normalize(lhs), path.normalize(rhs)];
  return process.platform === "win32"
    ? normalized[0].toLowerCase() === normalized[1].toLowerCase()
    : normalized[0] === normalized[1];
}

/** @param {string} directory */
function conflict(directory) {
  return appError("worktree_conflict", `工单工作区路径或分支与 Git 记录不符：${directory}`);
}

/** Preserve spaces, Unicode, tabs and newlines in Git's worktree paths. @param {string} output */
function linkedWorktrees(output) {
  return output.split("\0\0").filter(Boolean).map((record) => {
    const fields = record.split("\0");
    return {
      directory: fields.find((field) => field.startsWith("worktree "))?.slice("worktree ".length),
      branch: fields.find((field) => field.startsWith("branch "))?.slice("branch ".length),
    };
  });
}

/**
 * Filesystem lifecycle for task-owned worktrees and refs. The caller excludes
 * live agent tasks while releasing or reopening a workspace. The Git worktree
 * registration identifies the repository. An unrelated directory at the planned
 * location is preserved.
 * @param {{ dataDir: string, runCommand?: typeof runGit }} options
 */
export function createTaskWorktrees({ dataDir, runCommand = runGit }) {
  const root = path.resolve(dataDir, "worktrees");
  /** @type {Map<string, Promise<unknown>>} */
  const pending = new Map();

  /** @param {{ taskId: string|number, projectDir: string, baseSha: string }} task @returns {WorktreePlan} */
  function plan({ taskId, projectDir, baseSha }) {
    if (!((typeof taskId === "string" && taskId.length > 0) || (typeof taskId === "number" && Number.isSafeInteger(taskId))) ||
        typeof projectDir !== "string" || projectDir.includes("\0") || !path.isAbsolute(projectDir) ||
        typeof baseSha !== "string" || !OID.test(baseSha)) {
      throw appError("invalid_worktree_plan", "工单工作区需要项目绝对路径、工单 ID 和起点提交。");
    }
    const project = path.normalize(projectDir);
    const id = createHash("sha256").update(JSON.stringify([root, project, String(taskId)])).digest("hex").slice(0, 24);
    const stem = `task-${id}`;
    return { projectDir: project, baseSha, branch: `cubicle/${stem}`, workspaceDir: path.join(root, stem) };
  }

  /** @param {WorktreePlan} task */
  function validate(task) {
    const stem = TASK_BRANCH.exec(task.branch)?.[1];
    if (!stem || task.workspaceDir !== path.join(root, stem) || !path.isAbsolute(task.projectDir) ||
        task.projectDir.includes("\0") || !OID.test(task.baseSha)) throw conflict(task.workspaceDir);
  }

  /** @template T @param {WorktreePlan} task @param {() => Promise<T>} operation @returns {Promise<T>} */
  function ordered(task, operation) {
    validate(task);
    const key = task.workspaceDir;
    const promise = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(operation);
    pending.set(key, promise);
    return promise.finally(() => { if (pending.get(key) === promise) pending.delete(key); });
  }

  /** @param {string} cwd @param {string[]} args @param {boolean} [allowMissing] */
  async function command(cwd, args, allowMissing = false) {
    const result = await runCommand(args, cwd, { timeout: 60_000 });
    if (result.failedToStart) throw appError("git_unavailable", "无法启动 Cubicle 的 Git，请检查应用安装。");
    if (result.status === 0 || (allowMissing && result.status === 1)) return result;
    const output = [result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n");
    throw appError("worktree_git_failed", output || "Git 无法操作工单工作区。");
  }

  /** @param {WorktreePlan} task @returns {Promise<WorktreeStatus>} */
  async function inspect(task) {
    const rootEntry = await entry(root);
    if (rootEntry && (!rootEntry.isDirectory() || rootEntry.isSymbolicLink())) throw conflict(root);
    const checkout = await entry(task.workspaceDir);
    if (checkout && (!checkout.isDirectory() || checkout.isSymbolicLink())) throw conflict(task.workspaceDir);

    const gitRoot = (await command(task.projectDir, ["rev-parse", "--show-toplevel"])).stdout.replace(/\r?\n$/, "");
    const expectedProject = await realpath(task.projectDir);
    if (!samePath(await realpath(gitRoot), expectedProject)) throw conflict(task.projectDir);
    const ref = `refs/heads/${task.branch}`;
    const list = linkedWorktrees((await command(task.projectDir, ["worktree", "list", "--porcelain", "-z"])).stdout);
    const expectedPath = rootEntry ? path.join(await realpath(root), path.basename(task.workspaceDir)) : task.workspaceDir;
    const listed = list.find((item) => item.directory && (samePath(item.directory, task.workspaceDir) || samePath(item.directory, expectedPath)));
    if (!listed && checkout) throw conflict(task.workspaceDir);
    if (listed && !checkout) throw appError("worktree_missing", `Git 仍记录了不存在的工单工作区：${task.workspaceDir}`);
    if (list.some((item) => item !== listed && item.branch === ref)) throw conflict(task.workspaceDir);
    if (!listed) {
      const { stdout } = await command(task.projectDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], true);
      const head = stdout.trim();
      return { state: "released", clean: true, head: OID.test(head) ? head : null, porcelain: "" };
    }
    if (listed.branch !== ref) throw conflict(task.workspaceDir);
    const marker = await entry(path.join(task.workspaceDir, ".git"));
    if (!marker?.isFile() || marker.isSymbolicLink()) throw conflict(task.workspaceDir);
    const commonDirArgs = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    const [projectGit, checkoutGit] = await Promise.all([command(task.projectDir, commonDirArgs), command(task.workspaceDir, commonDirArgs)]);
    const canonicalCommonDir = async (/** @type {import('./runtime.mjs').GitResult} */ result) => realpath(result.stdout.replace(/\r?\n$/, ""));
    if (!samePath(await canonicalCommonDir(projectGit), await canonicalCommonDir(checkoutGit))) throw conflict(task.workspaceDir);
    const activeBranch = await command(task.workspaceDir, ["symbolic-ref", "--quiet", "HEAD"], true);
    if (activeBranch.stdout.trim() !== ref) throw conflict(task.workspaceDir);
    const head = (await command(task.workspaceDir, ["rev-parse", "--verify", "HEAD^{commit}"])).stdout.trim();
    if (!OID.test(head)) throw conflict(task.workspaceDir);
    // Git's default cleanliness omits ignored files and worktree remove can
    // delete them. Cubicle reports `!!` and retains those files as well.
    const porcelain = (await command(task.workspaceDir,
      ["status", "--porcelain=v1", "--untracked-files=all", "--ignored=matching", "--ignore-submodules=none"])).stdout.trimEnd();
    return { state: "ready", clean: porcelain === "", head, porcelain };
  }

  /** @param {WorktreePlan} task */
  function status(task) {
    return ordered(task, () => inspect(task));
  }

  /** @param {WorktreePlan} task @param {{ reopen?: boolean }} [options] */
  function ensure(task, { reopen = false } = {}) {
    return ordered(task, async () => {
      let current = await inspect(task);
      const pendingCheckout = `${task.workspaceDir}.checkout-pending`;
      const checkoutInProgress = await entry(pendingCheckout);
      if (checkoutInProgress && current.state === "ready") {
        if (!current.clean) {
          throw appError("worktree_checkout_incomplete", `上次检出未完成，已保留工作区改动。请处理下列文件后重试。\n${current.porcelain}`);
        }
        await command(task.projectDir, ["worktree", "remove", "--", task.workspaceDir]);
        current = await inspect(task);
      }
      if (current.state === "released") {
        if (reopen && !current.head) throw appError("worktree_branch_missing", `找不到要恢复的工单分支：${task.branch}`);
        await mkdir(root, { recursive: true });
        if ((await lstat(root)).isSymbolicLink()) throw conflict(root);
        const args = current.head
          ? ["worktree", "add", "--", task.workspaceDir, task.branch]
          : ["worktree", "add", "-b", task.branch, "--", task.workspaceDir, task.baseSha];
        // Git can register the worktree before a failing post-checkout hook exits.
        if (!checkoutInProgress) await writeFile(pendingCheckout, "", { flag: "wx" });
        await command(task.projectDir, args);
        current = await inspect(task);
        if (current.state === "ready") await rm(pendingCheckout, { force: true });
      }
      if (current.state !== "ready" || !current.head) throw conflict(task.workspaceDir);
      return { ...task, head: current.head };
    });
  }

  /** @param {WorktreePlan} task @param {{ busy?: boolean }} [options] @returns {Promise<ReleaseResult>} */
  function release(task, { busy = false } = {}) {
    return ordered(task, async () => {
      if (busy) return { released: false, reason: "busy" };
      const current = await inspect(task);
      if (!current.clean) return { released: false, reason: "dirty", porcelain: current.porcelain };
      // Let Git check again at removal time. Never force or delete the branch.
      if (current.state === "ready") await command(task.projectDir, ["worktree", "remove", "--", task.workspaceDir]);
      await rm(`${task.workspaceDir}.checkout-pending`, { force: true });
      return { released: true };
    });
  }

  return { plan, ensure, status, release };
}
