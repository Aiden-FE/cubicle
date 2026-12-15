import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeEmptyWorkspace } from "../src/host/git/init-workspace.mjs";
import { gitToolEnvironment, resolveGitExecutable, resolveGitIdentity, runGit } from "../src/host/git/runtime.mjs";

const configured = { name: "Office Identity", email: "office@example.test" };
const project = { name: "Project Identity", email: "project@example.test" };

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "cubicle-git-runtime-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** @param {string} dir @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function git(dir, args, env) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

test("the packaged runtime always resolves its own platform Git", () => {
  assert.equal(resolveGitExecutable({ platform: "win32", arch: "x64", resourcesPath: "C:\\Cubicle\\resources", packaged: true }),
    "C:\\Cubicle\\resources\\git\\cmd\\git.exe");
  assert.equal(resolveGitExecutable({ platform: "darwin", arch: "x64", resourcesPath: "/opt/Cubicle.app/Contents/Resources", packaged: true }),
    "/opt/Cubicle.app/Contents/Resources/git/bin/git");
  assert.throws(() => resolveGitExecutable({ platform: "win32", arch: "arm64", resourcesPath: "C:\\Cubicle\\resources", packaged: true }),
    { code: "git_unavailable" });
});

test("host Git isolates client config scopes and keeps repository includes", async (t) => {
  const root = await fixture(t);
  const dir = path.join(root, "project");
  const xdgConfig = path.join(root, "config");
  const systemConfig = path.join(root, "system.gitconfig");
  await mkdir(dir);
  await mkdir(path.join(xdgConfig, "git"), { recursive: true });
  await writeFile(path.join(xdgConfig, "git", "config"), "[cubicleFixture]\n\tglobal = yes\n");
  await writeFile(systemConfig, "[cubicleFixture]\n\tsystem = yes\n");
  await initializeEmptyWorkspace(dir);
  await writeFile(path.join(root, "project-include.gitconfig"), "[cubicleFixture]\n\tproject = yes\n");
  git(dir, ["config", "--local", "include.path", "../../project-include.gitconfig"]);

  const env = { ...process.env, XDG_CONFIG_HOME: xdgConfig, GIT_CONFIG_SYSTEM: systemConfig };
  const inherited = Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key)));
  const clientConfig = git(dir, ["config", "--list", "--show-scope"], { ...inherited, GIT_CONFIG_SYSTEM: systemConfig });
  assert.match(clientConfig, /^global\s+cubiclefixture\.global=yes$/m);
  assert.match(clientConfig, /^system\s+cubiclefixture\.system=yes$/m);
  const { status, stdout, stderr } = await runGit(["config", "--list", "--show-scope"], dir, { env });
  assert.equal(status, 0, stderr);
  assert.doesNotMatch(stdout, /^(?:system|global|command)\s/m);
  assert.match(stdout, /^local\s+cubiclefixture\.project=yes$/m);
  const explicitSystemConfig = await runGit(["config", "--system", "--list"], dir, { env });
  assert.equal(explicitSystemConfig.status, 0, explicitSystemConfig.stderr);
  assert.equal(explicitSystemConfig.stdout, "");
});

test("initializing a confirmed empty directory creates an empty commit with the configured author and committer", async (t) => {
  const dir = await fixture(t);
  const { sha } = await initializeEmptyWorkspace(dir, configured);
  assert.equal(git(dir, ["rev-parse", "HEAD"]), sha);
  assert.equal(git(dir, ["ls-tree", "-r", "HEAD"]), "");
  assert.equal(git(dir, ["rev-list", "--count", "HEAD"]), "1");
  assert.equal(git(dir, ["log", "-1", "--format=%an|%ae|%cn|%ce"]),
    "Office Identity|office@example.test|Office Identity|office@example.test");
});

test("initializing a nonempty directory leaves its contents alone", async (t) => {
  const dir = await fixture(t);
  await writeFile(path.join(dir, "user-data.txt"), "keep me");
  await assert.rejects(initializeEmptyWorkspace(dir, configured), { code: "workspace_changed" });
  assert.throws(() => git(dir, ["rev-parse", "--show-toplevel"]), /not a git repository/i);
});

test("a complete project identity wins and a partial identity falls back as a pair", async (t) => {
  const dir = await fixture(t);
  await initializeEmptyWorkspace(dir, configured);
  git(dir, ["config", "--local", "user.name", project.name]);
  assert.deepEqual(await resolveGitIdentity(dir, configured), configured);
  git(dir, ["config", "--local", "user.email", project.email]);
  assert.deepEqual(await resolveGitIdentity(dir, configured), project);
  const env = gitToolEnvironment(project, { env: { ...process.env, GIT_AUTHOR_NAME: "inherited", GIT_COMMITTER_EMAIL: "inherited" } });
  git(dir, ["commit", "--allow-empty", "--no-gpg-sign", "-m", "Employee commit"], env);
  assert.equal(git(dir, ["log", "-1", "--format=%an|%ae|%cn|%ce"]),
    "Project Identity|project@example.test|Project Identity|project@example.test");
});

test("ordinary task worktrees share project identity and configured worktrees can override it", async (t) => {
  const root = await fixture(t);
  const dir = path.join(root, "project");
  const checkout = path.join(root, "linked task");
  await mkdir(dir);
  await initializeEmptyWorkspace(dir, configured);
  git(dir, ["config", "--local", "user.name", project.name]);
  git(dir, ["config", "--local", "user.email", project.email]);
  git(dir, ["worktree", "add", "-b", "task", checkout]);
  assert.deepEqual(await resolveGitIdentity(dir, configured), project);
  assert.deepEqual(await resolveGitIdentity(checkout, configured), project);

  git(dir, ["config", "--local", "extensions.worktreeConfig", "true"]);
  const scoped = { name: "Worktree Person", email: "worktree@example.test" };
  git(checkout, ["config", "--worktree", "user.name", scoped.name]);
  git(checkout, ["config", "--worktree", "user.email", scoped.email]);
  assert.deepEqual(await resolveGitIdentity(dir, configured), project);
  assert.deepEqual(await resolveGitIdentity(checkout, configured), scoped);
});
