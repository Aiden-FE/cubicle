import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { appError } from "../../shared/apperror.mjs";

const execFileAsync = promisify(execFile);
const packagedModule = /\/app\.asar\//.test(import.meta.url);
const resourceDirectory = process.resourcesPath ?? (packagedModule ? fileURLToPath(new URL("../../../../", import.meta.url)) : undefined);
const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";

/** @typedef {{ name: string, email: string }} GitIdentity */
/** @typedef {{ resourcesPath?: string, packaged?: boolean, platform?: NodeJS.Platform, arch?: string }} GitLocation */
/** @typedef {{ status: number, stdout: string, stderr: string, failedToStart: boolean, errorCode: string | null }} GitResult */
export const DEFAULT_GIT_IDENTITY = Object.freeze({ name: "Cubicle", email: "cubicle@localhost" });

/** @param {GitLocation} [options] */
export function resolveGitExecutable({ resourcesPath = resourceDirectory, packaged = packagedModule, platform = process.platform, arch = process.arch } = {}) {
  if (!packaged) return "git";
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (arch !== "x64" || !resourcesPath || !paths.isAbsolute(resourcesPath) || (platform !== "win32" && platform !== "darwin")) {
    throw appError("git_unavailable", `没有适用于 ${platform}/${arch} 的内置 Git。`);
  }
  const executable = platform === "win32" ? ["cmd", "git.exe"] : ["bin", "git"];
  return paths.join(resourcesPath, "git", ...executable);
}

/** Test that the same command the host will use can actually run. @param {GitLocation} [options] */
export async function validateBundledGitExecutable(options) {
  const gitExecutable = resolveGitExecutable(options);
  const result = await runGit(["--version"], process.cwd(), { gitExecutable });
  if (result.status !== 0 || !result.stdout.startsWith("git version ")) {
    throw appError("git_unavailable", "无法启动 Cubicle 的 Git，请检查应用安装。" );
  }
  return gitExecutable;
}

/** @param {unknown} value @returns {GitIdentity | null} */
function validIdentity(value) {
  if (!value || typeof value !== "object") return null;
  const { name, email } = /** @type {Partial<GitIdentity>} */ (value);
  const safe = (/** @type {unknown} */ part) => typeof part === "string" && part.trim().length > 0 && !/[\0\r\n<>]/.test(part);
  if (!safe(name) || !safe(email) || typeof name !== "string" || typeof email !== "string") return null;
  return { name: name.trim(), email: email.trim() };
}

/** Remove inherited Git overrides and shell startup settings that can replace Git commands.
 * @param {NodeJS.ProcessEnv} env
 */
export function withoutInheritedGitEnvironment(env) {
  return Object.fromEntries(Object.entries(env).filter(([key]) =>
    !/^(?:GIT_|BASH_FUNC_|BASH_ENV$|ENV$)/i.test(key)));
}

/** @param {NodeJS.ProcessEnv} env @param {string} gitExecutable */
function gitEnvironment(env, gitExecutable) {
  const scoped = withoutInheritedGitEnvironment(env);
  if (path.isAbsolute(gitExecutable)) {
    const key = Object.keys(scoped).find((entry) => process.platform === "win32" ? entry.toUpperCase() === "PATH" : entry === "PATH") ?? "PATH";
    scoped[key] = [path.dirname(gitExecutable), scoped[key]].filter(Boolean).join(path.delimiter);
  }
  return {
    ...scoped,
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_CONFIG_SYSTEM: nullDevice,
    GIT_CONFIG_NOSYSTEM: "1",
  };
}

/** Build the environment for a single employee execution. Never mutate process.env.
 * @param {GitIdentity} identity
 * @param {{ env?: NodeJS.ProcessEnv, gitExecutable?: string }} [options]
 * @returns {NodeJS.ProcessEnv}
 */
export function gitToolEnvironment(identity, { env = process.env, gitExecutable = resolveGitExecutable() } = {}) {
  const selected = validIdentity(identity);
  if (!selected) throw appError("git_identity_invalid", "Git 提交需要有效的姓名和邮箱。" );
  return {
    ...gitEnvironment(env, gitExecutable),
    GIT_AUTHOR_NAME: selected.name,
    GIT_AUTHOR_EMAIL: selected.email,
    GIT_COMMITTER_NAME: selected.name,
    GIT_COMMITTER_EMAIL: selected.email,
  };
}

/**
 * Execute a host-managed Git command with bounded output and no inherited Git
 * overrides. Only fixed, domain-specific call sites should use this runner.
 * @param {string[]} args
 * @param {string} cwd Absolute path used with Git's -C.
 * @param {{gitExecutable?: string, identity?: GitIdentity, env?: NodeJS.ProcessEnv, timeout?: number}} [options]
 * @returns {Promise<GitResult>}
 */
export async function runGit(args, cwd, { gitExecutable, identity, env = process.env, timeout = 8000 } = {}) {
  try {
    const executable = gitExecutable ?? resolveGitExecutable();
    const scoped = identity ? gitToolEnvironment(identity, { gitExecutable: executable, env }) : gitEnvironment(env, executable);
    const command = execFileAsync(executable, ["-C", cwd, ...args], {
      encoding: "utf8", windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024,
      env: { ...scoped, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    });
    command.child.stdin?.end();
    const { stdout, stderr } = await command;
    return { status: 0, stdout, stderr, failedToStart: false, errorCode: null };
  } catch (err) {
    const failure = /** @type {NodeJS.ErrnoException & { stdout?: string, stderr?: string, killed?: boolean }} */ (err);
    const failedToStart = ["ENOENT", "EACCES", "EPERM", "git_unavailable"].includes(failure.code ?? "");
    return {
      status: typeof failure.code === "number" ? failure.code : -1,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? failure.message,
      failedToStart,
      errorCode: failure.killed && !failure.code ? "ETIMEDOUT" : typeof failure.code === "string" ? failure.code : null,
    };
  }
}

/** Resolve the project pair from its Git scopes. An ordinary chat directory may not be a repository.
 * @param {string} workspaceDir
 * @param {GitIdentity} [configuredIdentity]
 * @returns {Promise<GitIdentity>}
 */
export async function resolveGitIdentity(workspaceDir, configuredIdentity = DEFAULT_GIT_IDENTITY) {
  const fallback = validIdentity(configuredIdentity);
  if (!fallback) throw appError("git_identity_invalid", "Git 提交需要有效的姓名和邮箱。" );
  const gitConfig = async (/** @type {string} */ scope, /** @type {string} */ key, /** @type {string[]} */ flags = []) => {
    const result = await runGit(["config", scope, "--includes", "--null", ...flags, "--get", key], workspaceDir);
    if (result.failedToStart) throw appError("git_unavailable", "无法启动 Cubicle 的 Git，请检查应用安装。");
    if (result.status === 0) return result.stdout.replace(/\0$/, "");
    if (result.status === 1 || /only be used inside a git repository|not a git repository/i.test(result.stderr)) return "";
    throw appError("git_identity_read_failed", "无法读取项目的 Git 提交身份。");
  };
  // Git refuses --worktree in a repository with linked checkouts unless this
  // extension is enabled. Such checkouts share the repository-local config.
  const scoped = await gitConfig("--local", "extensions.worktreeConfig", ["--type=bool"]) === "true";
  const field = async (/** @type {string} */ key) => {
    if (scoped) {
      const worktreeValue = await gitConfig("--worktree", key);
      if (worktreeValue) return worktreeValue;
    }
    return gitConfig("--local", key);
  };
  const [name, email] = await Promise.all([field("user.name"), field("user.email")]);
  return validIdentity({ name, email }) ?? fallback;
}
