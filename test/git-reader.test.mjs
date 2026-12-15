import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createGitReader } from "../src/host/git/reader.mjs";
import { EMPTY_GIT_BASE } from "../src/shared/git-baseline.mjs";

/**
 * Real-git tests: the reader speaks to an actual repository in a temp dir
 * (plain Node test process may spawn git; the allow-list is what gates the
 * app). Expected commit shas come from git's own commit output — an
 * independent source, not re-derived through the reader.
 *
 * @param {string} name
 */
async function withRepo(name) {
  const root = await mkdtemp(path.join(tmpdir(), `cubicle-git-${name}-`));
  const workspace = path.join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  const git = (/** @type {string[]} */ args) =>
    execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8" });
  if (name !== "plain" && name !== "empty") {
    git(["init", "-q", "-b", "main"]);
    git(["config", "user.name", "fixture"]);
    git(["config", "user.email", "fixture@example.test"]);
  }
  return { workspace, git, dispose: () => rm(root, { recursive: true, force: true }) };
}

/**
 * @param {(args: string[]) => string} git
 * @param {string} message
 */
function commitAll(git, message) {
  git(["add", "-A"]);
  const out = git(["commit", "-m", message]);
  const match = /\[.*?\s([0-9a-f]{7,})\]/.exec(out);
  assert.ok(match, `commit output unexpectedly had no sha: ${out}`);
  return /** @type {string} */ (match[1]);
}

test("head resolves the current commit of a real repository", async () => {
  const { workspace, git, dispose } = await withRepo("head");
  const reader = createGitReader();
  try {
    await writeFile(path.join(workspace, "a.txt"), "one\n", "utf8");
    const short = commitAll(git, "initial");
    const result = await reader.head(workspace);
    assert.equal(result.ok, true);
    assert.equal(/** @type {{ sha: string }} */ (result).sha.startsWith(short.slice(0, 7)), true);
    assert.equal(/** @type {{ sha: string }} */ (result).sha.length, 40);
  } finally {
    await dispose();
  }
});

test("head on a plain directory says it is not a git workspace", async () => {
  const { workspace, dispose } = await withRepo("plain");
  const reader = createGitReader();
  try {
    const result = await reader.head(workspace);
    assert.equal(result.ok, false);
    assert.equal(/** @type {{ code: string }} */ (result).code, "not_a_git_workspace");
  } finally {
    await dispose();
  }
});

test("a workspace directory that does not exist reads as not a git workspace too", async () => {
  const reader = createGitReader();
  const result = await reader.head(path.join(tmpdir(), `cubicle-git-missing-${Date.now()}`));
  assert.equal(result.ok, false);
  assert.equal(/** @type {{ code: string }} */ (result).code, "not_a_git_workspace");
});

test("head on a repository without commits is reported distinctly", async () => {
  const { workspace, git, dispose } = await withRepo("empty");
  const reader = createGitReader();
  try {
    git(["init", "-q", "-b", "main"]);
    const result = await reader.head(workspace);
    assert.equal(result.ok, false);
    assert.equal(/** @type {{ code: string }} */ (result).code, "no_head_commit");
  } finally {
    await dispose();
  }
});

for (const format of ["sha1", "sha256"]) {
  test(`empty tree baseline tracks uncommitted files and the first ${format} commit`, async () => {
    const { workspace, git, dispose } = await withRepo("empty");
    const reader = createGitReader();
    try {
      git(["init", "-q", "-b", "main", `--object-format=${format}`]);
      const nested = path.join(workspace, "nested");
      await mkdir(nested);
      const baseline = await reader.workspace(nested);
      assert.equal(baseline.ok, true);
      if (!baseline.ok) return;
      assert.equal(baseline.sha, EMPTY_GIT_BASE);
      assert.equal(baseline.workspaceRoot, await realpath(workspace));
      const blank = await reader.diffInfo(workspace, baseline.sha);
      assert.deepEqual(blank, { ok: true, headNow: EMPTY_GIT_BASE, stat: "", nameStatus: [], porcelain: "" });

      await writeFile(path.join(workspace, "tracked.txt"), "staged\n");
      git(["add", "tracked.txt"]);
      await writeFile(path.join(nested, "文件 with spaces.txt"), "untracked\n");
      await writeFile(path.join(workspace, ".gitignore"), "ignored.txt\n");
      await writeFile(path.join(workspace, "ignored.txt"), "ignored\n");
      const withChanges = await reader.diffInfo(workspace, baseline.sha);
      assert.equal(withChanges.ok, true);
      if (!withChanges.ok) return;
      assert.equal(withChanges.headNow, EMPTY_GIT_BASE);
      assert.deepEqual(withChanges.nameStatus, [
        { status: "A", path: "tracked.txt" },
        { status: "A", path: ".gitignore" },
        { status: "A", path: "nested/文件 with spaces.txt" },
      ]);
      assert.match(withChanges.stat, /2 个未跟踪文件/);
      assert.match(withChanges.porcelain, /\?\? "?nested\//);
      assert.equal((await reader.head(workspace)).ok, false);
      assert.equal(git(["ls-files", "--cached"]).trim(), "tracked.txt");

      git(["-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", "first"]);
      const committed = await reader.diffInfo(workspace, baseline.sha);
      assert.equal(committed.ok, true);
      if (!committed.ok) return;
      assert.equal(committed.headNow, git(["rev-parse", "HEAD"]).trim());
      assert.deepEqual(committed.nameStatus, withChanges.nameStatus);
    } finally {
      await dispose();
    }
  });
}

test("invalid HEAD and damaged refs are rejected as workspaces", async () => {
  const { workspace, git, dispose } = await withRepo("empty");
  const reader = createGitReader();
  try {
    git(["init", "-q", "-b", "main", "--object-format=sha1", "--ref-format=files"]);
    const ref = path.join(workspace, ".git", "refs", "heads", "main");
    for (const content of ["broken", "1".repeat(40), "ref: refs/heads/missing"]) {
      await writeFile(ref, `${content}\n`);
      const result = await reader.workspace(workspace);
      assert.equal(result.ok ? result.sha : result.code, "invalid_git_head");
    }
    await writeFile(path.join(workspace, ".git", "HEAD"), "ref: refs/heads/..\n");
    const malformed = await reader.workspace(workspace);
    assert.equal(malformed.ok ? malformed.sha : malformed.code, "invalid_git_head");
  } finally {
    await dispose();
  }
});

test("older Git fallback accepts a missing ref and rejects a dangling loose ref", async () => {
  const { workspace, git, dispose } = await withRepo("empty");
  const reader = createGitReader({
    runCommand(args, cwd) {
      if (args[0] === "show-ref" && args[1] === "--exists") {
        return { status: 129, stdout: "", stderr: "unknown option 'exists'", failedToStart: false };
      }
      const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
      return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr, failedToStart: result.error !== undefined };
    },
  });
  try {
    git(["init", "-q", "-b", "main", "--ref-format=files"]);
    const baseline = await reader.workspace(workspace);
    assert.equal(baseline.ok ? baseline.sha : baseline.code, EMPTY_GIT_BASE);
    await writeFile(path.join(workspace, ".git", "refs", "heads", "main"), "ref: refs/heads/missing\n");
    const damaged = await reader.workspace(workspace);
    assert.equal(damaged.ok ? damaged.sha : damaged.code, "invalid_git_head");
  } finally {
    await dispose();
  }
});

test("diffInfo lists everything changed since the recorded start HEAD, committed or not", async () => {
  const { workspace, git, dispose } = await withRepo("diff");
  const reader = createGitReader();
  try {
    git(["config", "user.name", "fixture"]);
    git(["config", "user.email", "fixture@example.test"]);
    await writeFile(path.join(workspace, "a.txt"), "one\n", "utf8");
    const base = commitAll(git, "base");

    // the employee's work: one committed edit, one committed add,
    // one still-uncommitted edit — the diff is relative to the base.
    await writeFile(path.join(workspace, "a.txt"), "one\ntwo\n", "utf8");
    commitAll(git, "edit a");
    await writeFile(path.join(workspace, "交付.txt"), "new\n", "utf8");
    commitAll(git, "add b");
    await writeFile(path.join(workspace, "a.txt"), "one\ntwo\nthree\n", "utf8");

    const info = await reader.diffInfo(workspace, base);
    assert.equal(info.ok, true);
    const result = /** @type {{ headNow: string, stat: string, nameStatus: { status: string, path: string }[], porcelain: string }} */ (info);
    assert.equal(result.headNow.length, 40);
    assert.notEqual(result.headNow, base);
    assert.deepEqual(result.nameStatus, [
      { status: "M", path: "a.txt" },
      { status: "A", path: "交付.txt" },
    ]);
    assert.match(result.stat, /2 files? changed/);
    // the uncommitted edit is visible in status even though a.txt is also
    // listed in the committed diff
    assert.match(result.porcelain, /M\s+a\.txt/);
  } finally {
    await dispose();
  }
});

test("the reader refuses every non-read-only git command without spawning it", async () => {
  const { workspace, git, dispose } = await withRepo("gate");
  const reader = createGitReader();
  try {
    await writeFile(path.join(workspace, "a.txt"), "one\n", "utf8");
    git(["add", "-A"]);
    git(["commit", "-m", "base"]);

    for (const args of [
      ["add", "-A"], ["commit", "-m", "app wrote this"], ["push"], ["reset", "--hard"],
      ["symbolic-ref", "HEAD", "refs/heads/other"], ["symbolic-ref", "--delete", "HEAD"],
    ]) {
      assert.throws(
        () => reader.exec(args, workspace),
        (/** @type {{ code?: string }} */ err) => err.code === "git_write_forbidden",
      );
    }
    // no phantom commit was produced — HEAD is where the fixture left it
    const log = spawnSync("git", ["-C", workspace, "log", "--oneline"], { encoding: "utf8" });
    assert.equal(log.stdout.trim().split(/\r?\n/).length, 1);
  } finally {
    await dispose();
  }
});

test("git missing on the machine surfaces as git_unavailable, not a crash", async () => {
  const reader = createGitReader({
    runCommand: () => ({ status: -1, stdout: "", stderr: "", failedToStart: true }),
  });
  const result = await reader.head("C:\\somewhere");
  assert.equal(result.ok, false);
  assert.equal(/** @type {{ code: string }} */ (result).code, "git_unavailable");
});

test("every command the app ran is on the audit log, and all are read-only", async () => {
  const { workspace, git, dispose } = await withRepo("audit");
  const reader = createGitReader();
  try {
    git(["config", "user.name", "fixture"]);
    git(["config", "user.email", "fixture@example.test"]);
    await writeFile(path.join(workspace, "a.txt"), "one\n", "utf8");
    const base = commitAll(git, "base");
    await writeFile(path.join(workspace, "a.txt"), "one\ntwo\n", "utf8");
    commitAll(git, "second");
    await reader.diffInfo(workspace, base);
    const commands = reader.audit();
    assert.ok(commands.length >= 3);
    assert.ok(commands.every((line) => line.startsWith(`git -C ${workspace} `)));
    assert.ok(
      commands.every((line) => /^git -C .+ (rev-parse|diff|status|log|show|ls-files)(\s|$)/.test(line)),
      commands.join(" | "),
    );
  } finally {
    await dispose();
  }
});
