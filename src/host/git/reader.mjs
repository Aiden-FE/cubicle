/**
 * Read-only Git access for project workspace and artifact inspection.
 * Initialization and managed task worktrees use their own write operations.
 *
 * One deep module stands between the app and the git binary:
 *
 *  - a subcommand allow-list gates every call (`git_write_forbidden` fires
 *    before anything spawns, so a write command is not "discouraged", it is
 *    impossible through this door);
 *  - every command it runs lands on a bounded audit log the host can surface
 *    (`task.gitAudit`) — acceptance evidence that the app never wrote;
 *  - failures come back as typed results (`not_a_git_workspace`,
 *    `no_head_commit`, `git_unavailable`, `git_output_overflow`, `git_timeout`),
 *    so callers show honest UI text instead of swallowing stack traces;
 *  - commands are ASYNC. `spawnSync` here used to freeze the single-writer host
 *    for up to 4 × 15s while artifacts were collected — every engine event and
 *    the 1s duty tick waited with it.
 *
 * `runCommand` is injectable so tests can probe policy (a runner that fails
 * to start) while the real runner spawns git through `git -C <workspace>`.
 */
import { createHash } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";

import { appError } from "../../shared/apperror.mjs";
import { EMPTY_GIT_BASE } from "../../shared/git-baseline.mjs";
import { runGit } from "./runtime.mjs";

/** Commands this door ever lets through. Everything else is refused. */
const READ_ONLY_SUBCOMMANDS = new Set(["rev-parse", "diff", "status", "log", "show", "ls-files", "show-ref", "check-ref-format", "for-each-ref"]);
const READ_SYMBOLIC_HEAD = ["symbolic-ref", "--quiet", "--no-recurse", "HEAD"];

/** Bound the audit trail: a long-lived host must not keep every command forever. */
const AUDIT_CAP = 200;

/**
 * @typedef {{ status: number, stdout: string, stderr: string, failedToStart: boolean, errorCode?: string | null }} GitResult
 * @typedef {{ ok: true, sha: string } | { ok: false, code: string, message: string }} HeadResult
 * @typedef {{ ok: true, sha: string, workspaceRoot: string } | { ok: false, code: string, message: string }} WorkspaceResult
 * @typedef {{ status: string, path: string }} NameStatusEntry
 * @typedef {{ ok: true, headNow: string, stat: string, nameStatus: NameStatusEntry[], porcelain: string } | { ok: false, code: string, message: string }} DiffInfoResult
 */

/**
 * @param {{ runCommand?: (args: string[], cwd: string) => GitResult | Promise<GitResult> }} [options]
 */
export function createGitReader({ runCommand } = {}) {
  /** @type {string[]} */
  const audit = [];

  /** @type {(args: string[], cwd: string) => Promise<GitResult>} */
  const run = async (args, cwd) => (runCommand ? await runCommand(args, cwd) : await runGit(args, cwd, {
    timeout: args[0] === "diff" ? 30_000 : 8_000,
  }));

  /**
   * The one door: allow-list first (synchronously, so a write command throws
   * before anything is spawned), audit always, spawn last.
   *
   * @param {string[]} args git subcommand + flags (no -C; cwd is the argument)
   * @param {string} cwd workspace directory (absolute)
   * @returns {Promise<GitResult>}
   */
  function exec(args, cwd) {
    const subcommand = String(args[0] ?? "");
    // symbolic-ref can also set or delete a ref. Allow only our exact HEAD read.
    const readsSymbolicHead = args.length === READ_SYMBOLIC_HEAD.length && args.every((arg, i) => arg === READ_SYMBOLIC_HEAD[i]);
    if (!READ_ONLY_SUBCOMMANDS.has(subcommand) && !readsSymbolicHead) {
      throw appError("git_write_forbidden", `应用对 git 只读：拒绝执行 git ${subcommand || "(空命令)"}`);
    }
    audit.push(`git -C ${cwd} ${args.join(" ")}`);
    while (audit.length > AUDIT_CAP) audit.shift();
    return Promise.resolve()
      .then(() => run(args, cwd))
      .catch((err) => ({
        status: -1,
        stdout: "",
        stderr: err instanceof Error ? err.message : String(err),
        failedToStart: false,
        errorCode: "runner_threw",
      }));
  }

  /**
   * @param {GitResult} result
   * @returns {{ code: string, message: string }}
   */
  function classifyFailure(result) {
    if (result.failedToStart) {
      return { code: "git_unavailable", message: "本机找不到 git 命令：工单需要 git 工作区才能记录起点。" };
    }
    if (result.errorCode === "ENOBUFS" || result.errorCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { code: "git_output_overflow", message: "git 输出超过 8 MiB：先清理工作区或缩小 diff 范围，再重试。" };
    }
    if (result.errorCode === "ETIMEDOUT") {
      return { code: "git_timeout", message: "Git 读取超时，工作区可能过大或磁盘被占用。" };
    }
    if (/not a git repository|cannot change to|No such file or directory/i.test(result.stderr)) {
      return { code: "not_a_git_workspace", message: "工作区不是 git 仓库：无法记录起点 HEAD，工单不可用。" };
    }
    return { code: "no_head_commit", message: "git 工作区还没有任何提交：先让第一次提交落地，再开工单。" };
  }

  /**
   * @param {string} workspaceDir
   * @returns {Promise<HeadResult>}
   */
  async function head(workspaceDir) {
    const result = await exec(["rev-parse", "--verify", "HEAD^{commit}"], workspaceDir);
    if (result.status !== 0) return { ok: false, ...classifyFailure(result) };
    const sha = result.stdout.trim();
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) return { ok: false, ...classifyFailure(result) };
    return { ok: true, sha };
  }

  /** @param {string} workspaceRoot @param {string} branch */
  async function hasNoLegacyBranchRef(workspaceRoot, branch) {
    // Older Git releases lack `show-ref --exists`. Inspect the ref listing
    // and the loose-ref path returned by Git. The latter detects dangling
    // symbolic refs that `for-each-ref` can omit without a warning.
    const [refs, refPath] = await Promise.all([
      exec(["for-each-ref", "--format=%(refname)", "--", branch], workspaceRoot),
      exec(["rev-parse", "--git-path", branch], workspaceRoot),
    ]);
    if (refs.status !== 0 || refs.stdout || refs.stderr || refPath.status !== 0) return false;
    const file = refPath.stdout.replace(/\r?\n$/, "");
    if (!file || file.includes("\0")) return false;
    try {
      await lstat(path.resolve(workspaceRoot, file));
      return false;
    } catch (err) {
      return /** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT";
    }
  }

  /** @param {string} workspaceRoot @returns {Promise<HeadResult>} */
  async function workspaceBaseline(workspaceRoot) {
    const current = await head(workspaceRoot);
    if (current.ok || current.code !== "no_head_commit") return current;

    // A broken or dangling ref can also make `rev-parse HEAD` fail. Only a
    // symbolic HEAD pointing directly at an absent branch is truly unborn.
    const invalidHead = { ok: /** @type {const} */ (false), code: "invalid_git_head", message: "Git 无法解析 HEAD，请检查工作树的分支引用。" };
    const symbolic = await exec(READ_SYMBOLIC_HEAD, workspaceRoot);
    if (symbolic.status !== 0) {
      const failure = classifyFailure(symbolic);
      return failure.code === "no_head_commit" ? invalidHead : { ok: false, ...failure };
    }
    const branch = symbolic.stdout.trim();
    if (!branch.startsWith("refs/heads/")) return invalidHead;
    const format = await exec(["check-ref-format", branch], workspaceRoot);
    if (format.status !== 0) return invalidHead;
    const found = await exec(["show-ref", "--exists", branch], workspaceRoot);
    if (found.status === 2) return { ok: true, sha: EMPTY_GIT_BASE }; // Git's distinct missing-ref exit code.
    if (found.status === 129 && await hasNoLegacyBranchRef(workspaceRoot, branch)) {
      return { ok: true, sha: EMPTY_GIT_BASE };
    }
    if (found.status === 0) {
      // The first commit can land between the HEAD read and the ref check.
      const refreshed = await head(workspaceRoot);
      return refreshed.ok ? refreshed : invalidHead;
    }
    const failure = classifyFailure(found);
    return failure.code === "no_head_commit" ? invalidHead : { ok: false, ...failure };
  }

  /** @param {unknown} directory @returns {Promise<WorkspaceResult>} */
  async function workspace(directory) {
    if (typeof directory !== "string" || directory.includes("\0") || !path.isAbsolute(directory) ||
        (process.platform === "win32" && !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(directory))) {
      return { ok: false, code: "invalid_workspace_path", message: "请选择 Git 工作树中的一个绝对文件夹路径。" };
    }
    const rootResult = await exec(["rev-parse", "--show-toplevel"], directory);
    const notAWorkingTree = { ok: /** @type {const} */ (false), code: "not_a_git_workspace", message: "这个目录不是 Git 工作树，请选择包含工作文件的仓库目录。" };
    if (rootResult.status !== 0) {
      const failure = classifyFailure(rootResult);
      return failure.code === "no_head_commit" || failure.code === "not_a_git_workspace"
        ? notAWorkingTree
        : { ok: false, ...failure };
    }
    const reportedRoot = rootResult.stdout.replace(/\r?\n$/, "");
    if (!path.isAbsolute(reportedRoot)) return notAWorkingTree;
    const workspaceRoot = await realpath(reportedRoot).catch(() => null);
    if (workspaceRoot === null) return notAWorkingTree;
    const headResult = await workspaceBaseline(workspaceRoot);
    if (!headResult.ok) return headResult;
    return { ...headResult, workspaceRoot };
  }

  /**
   * Parse `git diff --name-status` output: `M\tpath`, `A\tpath`, `D\tpath`,
   * renames `R100\told\tnew` (the new path is the one that exists now).
   *
   * @param {string} output
   * @returns {NameStatusEntry[]}
   */
  function parseNameStatus(output) {
    /** @type {NameStatusEntry[]} */
    const entries = [];
    for (const line of output.split(/\r?\n/)) {
      if (line.trim().length === 0) continue;
      const parts = line.split("\t");
      const status = String(parts[0] ?? "").charAt(0);
      const file = status === "R" || status === "C" ? parts[2] : parts[1];
      if (status && file) entries.push({ status, path: file });
    }
    return entries;
  }

  /** @param {string} workspaceDir @returns {Promise<DiffInfoResult>} */
  async function diffFromEmptyTree(workspaceDir) {
    const current = await workspace(workspaceDir);
    if (!current.ok) return current;
    if (current.workspaceRoot !== await realpath(workspaceDir).catch(() => null)) {
      return { ok: false, code: "not_a_git_workspace", message: "工单工作区已不再是 Git 工作树的根目录。" };
    }
    const format = await exec(["rev-parse", "--show-object-format"], workspaceDir);
    if (format.status !== 0) return { ok: false, ...classifyFailure(format) };
    const algorithm = format.stdout.trim();
    if (algorithm !== "sha1" && algorithm !== "sha256") {
      return { ok: false, code: "unsupported_git_object_format", message: "Git 工作树使用了无法识别的对象格式。" };
    }
    // Git recognizes this tree object in both formats, even before any commit.
    const tree = createHash(algorithm).update("tree 0\0").digest("hex");
    const diffArgs = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames"];
    const [names, stat, porcelain, others] = await Promise.all([
      exec([...diffArgs, "--name-status", "-z", tree, "--"], workspaceDir),
      exec([...diffArgs, "--stat", tree, "--"], workspaceDir),
      exec(["status", "--porcelain", "--untracked-files=all"], workspaceDir),
      exec(["ls-files", "--others", "--exclude-standard", "-z", "--"], workspaceDir),
    ]);
    for (const result of [names, stat, porcelain, others]) {
      if (result.status === 0) continue;
      const failure = classifyFailure(result);
      return failure.code === "no_head_commit"
        ? { ok: false, code: "git_diff_failed", message: "Git 无法读取相对空仓库的变更。" }
        : { ok: false, ...failure };
    }
    // NUL delimiters preserve literal tabs, newlines, spaces, and Unicode.
    /** @type {NameStatusEntry[]} */
    const changes = [];
    const fields = names.stdout.split("\0");
    for (let i = 0; i + 1 < fields.length && fields[i]; i += 2) {
      changes.push({ status: fields[i][0], path: fields[i + 1] });
    }
    const seen = new Set(changes.map((entry) => entry.path));
    const untracked = others.stdout.split("\0").filter((file) => file && !seen.has(file));
    for (const file of untracked) changes.push({ status: "A", path: file });
    const summary = [stat.stdout.trim()];
    if (untracked.length > 0) summary.push(`${untracked.length} 个未跟踪文件（未计入 diff 行数）`);
    return { ok: true, headNow: current.sha, stat: summary.filter(Boolean).join("\n"), nameStatus: changes, porcelain: porcelain.stdout.trim() };
  }

  /**
   * Everything that changed since the recorded start HEAD: committed and
   * uncommitted alike (`git diff <base>` compares the working tree).
   *
   * @param {string} workspaceDir
   * @param {string} baseSha
   * @returns {Promise<DiffInfoResult>}
   */
  async function diffInfo(workspaceDir, baseSha) {
    if (baseSha === EMPTY_GIT_BASE) return diffFromEmptyTree(workspaceDir);
    const headNow = await head(workspaceDir);
    if (!headNow.ok) return headNow;
    // Three independent reads run concurrently: async git keeps the host
    // responsive; parallel keeps the artifact latency low.
    const [nameStatus, stat, porcelain] = await Promise.all([
      exec(["diff", "--name-status", baseSha], workspaceDir),
      exec(["diff", "--stat", baseSha], workspaceDir),
      exec(["status", "--porcelain"], workspaceDir),
    ]);
    const failed = [nameStatus, stat, porcelain].find((result) => result.status !== 0);
    if (failed) {
      const failure = classifyFailure(failed);
      return failure.code === "no_head_commit"
        ? { ok: false, code: "unknown_base_head", message: `Git 无法读取相对于起点 ${baseSha.slice(0, 7)} 的差异。` }
        : { ok: false, ...failure };
    }
    return {
      ok: true,
      headNow: headNow.sha,
      stat: stat.stdout.trim(),
      nameStatus: parseNameStatus(nameStatus.stdout),
      porcelain: porcelain.stdout.trim(),
    };
  }

  return {
    exec,
    head,
    workspace,
    diffInfo,
    /** The commands this app process has run against git, in order (bounded). */
    audit() {
      return audit.slice();
    },
  };
}

/** @typedef {ReturnType<typeof createGitReader>} GitReader */
