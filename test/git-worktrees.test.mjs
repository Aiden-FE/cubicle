import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { initializeEmptyWorkspace } from "../src/host/git/init-workspace.mjs";
import { createTaskWorktrees } from "../src/host/git/worktrees.mjs";

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "cubicle-worktrees-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = path.join(root, "project with spaces");
  const dataDir = path.join(root, "data");
  await mkdir(projectDir);
  await mkdir(dataDir);
  const { sha: baseSha } = await initializeEmptyWorkspace(projectDir);
  const worktrees = createTaskWorktrees({ dataDir });
  const plan = (/** @type {string | number} */ taskId) => worktrees.plan({ projectDir, baseSha, taskId });
  return { worktrees, projectDir, baseSha, plan };
}

/** @param {string} dir @param {...string} args */
function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

test("two task worktrees start at the recorded commit and isolate changes from each other and the project", async (t) => {
  const { worktrees, projectDir, baseSha, plan } = await fixture(t);
  const first = plan(1);
  const second = plan(2);
  assert.deepEqual(plan(1), first);
  assert.notEqual(first.branch, second.branch);
  assert.notEqual(first.workspaceDir, second.workspaceDir);
  git(projectDir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "--no-gpg-sign", "-m", "Project moved on");
  const [a, b] = await Promise.all([worktrees.ensure(first), worktrees.ensure(second)]);
  assert.equal(a.head, baseSha);
  assert.equal(b.head, baseSha);
  assert.notEqual(git(projectDir, "rev-parse", "HEAD"), baseSha);
  await writeFile(path.join(a.workspaceDir, "untracked.txt"), "first only");
  assert.equal((await worktrees.status(first)).clean, false);
  assert.equal((await worktrees.status(second)).clean, true);
  await assert.rejects(readFile(path.join(projectDir, "untracked.txt")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(b.workspaceDir, "untracked.txt")), { code: "ENOENT" });
});

test("busy or dirty worktrees are preserved; reopening after release uses the retained branch tip", async (t) => {
  const { worktrees, plan } = await fixture(t);
  const task = plan("ticket/with whitespace");
  await worktrees.ensure(task);
  assert.equal((await worktrees.release(task, { busy: true })).reason, "busy");
  const output = path.join(task.workspaceDir, "result.txt");
  await writeFile(output, "deliverable");
  assert.equal((await worktrees.release(task)).reason, "dirty");
  assert.equal(await readFile(output, "utf8"), "deliverable");
  git(task.workspaceDir, "add", "result.txt");
  git(task.workspaceDir, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--no-gpg-sign", "-m", "Deliver task");
  const head = git(task.workspaceDir, "rev-parse", "HEAD");
  assert.equal((await worktrees.release(task)).released, true);
  assert.equal((await worktrees.status(task)).state, "released");
  assert.equal((await worktrees.ensure(task)).head, head);
  assert.equal(await readFile(output, "utf8"), "deliverable");
});

test("post-checkout failures stay visible on retry and preserve project hook output", async (t) => {
  const { worktrees, projectDir, baseSha, plan } = await fixture(t);
  const task = plan("checkout hook retry");
  const hookDir = path.join(projectDir, ".git", "project-hooks");
  const hook = path.join(hookDir, "post-checkout");
  const output = path.join(task.workspaceDir, "hook-output.txt");
  await mkdir(hookDir);
  git(projectDir, "config", "--local", "core.hooksPath", hookDir.replaceAll("\\", "/"));
  await writeFile(hook, "#!/bin/sh\nprintf 'project checkout failed\\n'\nexit 1\n");
  await chmod(hook, 0o755);
  await assert.rejects(worktrees.ensure(task), /project checkout failed/);
  await assert.rejects(worktrees.ensure(task), /project checkout failed/);

  await writeFile(hook, "#!/bin/sh\nprintf 'keep me' > hook-output.txt\nexit 1\n");
  await assert.rejects(worktrees.ensure(task), { code: "worktree_git_failed" });
  assert.equal(await readFile(output, "utf8"), "keep me");
  await assert.rejects(worktrees.ensure(task), { code: "worktree_checkout_incomplete" });
  assert.equal((await worktrees.release(task)).reason, "dirty");
  assert.equal(await readFile(output, "utf8"), "keep me");

  await rm(output);
  await writeFile(hook, "#!/bin/sh\nprintf 'checkout completed' > hook-output.txt\n");
  assert.equal((await worktrees.ensure(task)).head, baseSha);
  assert.equal(await readFile(output, "utf8"), "checkout completed");
  assert.equal((await worktrees.ensure(task)).head, baseSha);
});

test("release preserves ignored files and reports branch changes distinctly from missing directories", async (t) => {
  const { worktrees, projectDir, plan } = await fixture(t);
  const task = plan("filesystem checks");
  await worktrees.ensure(task);
  await mkdir(path.join(projectDir, ".git", "info"), { recursive: true });
  await writeFile(path.join(projectDir, ".git", "info", "exclude"), "my-local-notes.txt\n");
  await writeFile(path.join(task.workspaceDir, "my-local-notes.txt"), "hidden notes");
  assert.match((await worktrees.status(task)).porcelain, /!! my-local-notes.txt/);
  assert.equal((await worktrees.release(task)).reason, "dirty");
  await rm(path.join(task.workspaceDir, "my-local-notes.txt"));
  git(task.workspaceDir, "switch", "-c", "another-branch");
  await assert.rejects(worktrees.release(task), { code: "worktree_conflict" });
  await rm(task.workspaceDir, { recursive: true });
  await assert.rejects(worktrees.ensure(task), { code: "worktree_missing" });
});
