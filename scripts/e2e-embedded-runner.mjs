import assert from "node:assert/strict";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { app } from "electron";
import { initializeEmptyWorkspace } from "../src/host/git/init-workspace.mjs";
import { resolveGitExecutable, runGit } from "../src/host/git/runtime.mjs";
import { bootAndShowOffice, ensureAllDaySchedule, evalIn, waitFor } from "./e2e-harness.mjs";

const identity = { name: "Cubicle fixture", email: "cubicle-fixture@example.test" };

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx */
export async function runE2E(ctx) {
  /** @type {{name: string, ok: boolean, detail: string}[]} */
  const checks = [];
  /** @param {string} name @param {unknown} ok @param {string} [detail] */
  function add(name, ok, detail = "") {
    checks.push({ name, ok: Boolean(ok), detail });
  }
  try {
    const { win } = await bootAndShowOffice(ctx, add);
    assert.ok(win);
    const contents = win.webContents;
    /** @param {string} method @param {Record<string, unknown>} [body] */
    const invoke = (method, body = {}) => evalIn(contents, `window.cubicle.invoke(${JSON.stringify(method)}, ${JSON.stringify(body)})`);
    const resumeCheck = ctx.phase === "verify";
    const sessionMarker = process.env.CUBICLE_TEST_SESSION_MARKER;
    assert.ok(sessionMarker, "Fixture session marker missing");
    /** @param {number} employeeId @param {string} text */
    async function completeConversation(employeeId, text) {
      const { run, session } = await invoke("run.start", { employeeId, text });
      const completed = await waitFor(async () => {
        const { lastRun } = await invoke("run.history", { employeeId });
        return lastRun?.id === run.id && lastRun.status === "completed";
      }, { timeoutMs: 15_000 });
      assert.ok(completed, "The conversation did not settle");
      return session.id;
    }
    if (resumeCheck) {
      const first = JSON.parse(await readFile(path.join(ctx.outDir, "conversation.json"), "utf8"));
      const sessionId = await completeConversation(first.employeeId, `${sessionMarker} resume`);
      add("A fresh app process resumed the same pi conversation", sessionId === first.sessionId, `session ${sessionId}`);
      return await report(ctx, checks);
    }
    const workspaceRoot = path.join(ctx.outDir, "project");
    const gitExecutable = resolveGitExecutable({ resourcesPath: process.resourcesPath, packaged: app.isPackaged });
    const git = async (/** @type {string[]} */ args) => {
      const result = await runGit(args, workspaceRoot, { gitExecutable });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    const version = await gitVersion();
    add("Electron loads from the requested installation", app.isPackaged === (process.env.CUBICLE_TEST_PACKAGED === "1"), `${process.versions.electron} / Node ${process.versions.node}`);
    add("Application Git runs from the expected binary", version.startsWith("git version ") && (!app.isPackaged || path.isAbsolute(gitExecutable)), `${version} (${gitExecutable})`);
    assert.equal(await ensureAllDaySchedule(contents), true);
    const saved = await invoke("settings.gitIdentity.set", identity);
    assert.deepEqual(saved.identity, identity);
    await mkdir(workspaceRoot);
    await initializeEmptyWorkspace(workspaceRoot, identity);
    const base = await git(["rev-parse", "HEAD"]);
    add("Cubicle created an empty initial commit", await git(["ls-tree", "HEAD"]) === "" && /^[a-f0-9]{40,64}$/.test(base), base);
    const before = await invoke("office.get");
    await invoke("projectGroup.setWorkspace", { groupId: before.activeGroupId, workspaceRoot });
    const tools = ["read", "write", process.platform === "win32" ? "powershell" : "bash"];
    const { installed } = await invoke("academy.snapshot");
    const roleTemplate = installed.find((/** @type {{kind:string,id:string}} */ entry) => entry.kind === "role" && entry.id === "worktree-reviewer");
    assert.ok(roleTemplate, "Academy fixture role missing");
    await invoke("academy.role.save", { key: "fixture-reviewer", role: roleTemplate, tools });
    const { roles } = await invoke("role.list");
    const role = roles.find((/** @type {{key:string}} */ entry) => entry.key === "fixture-reviewer");
    add("The installed Academy role is available for hiring", Boolean(role));
    const { employee } = await invoke("employee.hire", { deskId: before.desks[0].id, roleId: role.id, tools });
    const { task } = await invoke("task.create", { employeeId: employee.id, text: "Create and commit the release fixture" });
    await invoke("task.dispatch", { taskId: task.id });
    /** @type {any} */
    let detail;
    const review = await waitFor(async () => {
      detail = await invoke("task.detail", { taskId: task.id });
      return detail.task.status === "review" || detail.task.status === "failed";
    }, { timeoutMs: 150_000, intervalMs: 300 });
    if (!review || detail?.task.status !== "review") {
      const history = await invoke("run.history", { employeeId: employee.id });
      assert.fail(JSON.stringify({ status: detail?.task.status, failure: detail?.failure, artifacts: detail?.artifacts, history }));
    }
    const { branch, workspaceDir } = detail.worktree;
    add("Task worktree starts at the recorded project HEAD", workspaceDir !== workspaceRoot && detail.task.baseHead === base && detail.worktree.head !== base, branch);
    add("pi wrote the deliverable inside the worktree", (await readFile(path.join(workspaceDir, "deliverable.md"), "utf8")) === "Embedded Cubicle\n");
    add("pi shell committed with the saved Git identity", (await git(["log", "-1", "--format=%an|%ae|%cn|%ce", branch])) === `${identity.name}|${identity.email}|${identity.name}|${identity.email}`);
    add("The original checkout stayed on its initial commit", (await git(["rev-parse", "HEAD"])) === base && (await git(["status", "--porcelain"])) === "");
    const changedFiles = detail.artifacts.find((/** @type {{kind:string,content:string}} */ row) => row.kind === "changed_files");
    add("The work-order output records the file diff", changedFiles?.content.includes("deliverable.md"), changedFiles?.content ?? "Missing changed files artifact");
    await invoke("task.accept", { taskId: task.id });
    const accepted = await invoke("task.detail", { taskId: task.id });
    const removed = await stat(workspaceDir).then(() => false, (error) => error.code === "ENOENT");
    add("Acceptance released the worktree and kept its branch", accepted.task.status === "done" && Boolean(accepted.worktree.releasedAt) && removed && (await git(["show", `${branch}:deliverable.md`])) === "Embedded Cubicle");
    const sessionId = await completeConversation(employee.id, `${sessionMarker} first`);
    await writeFile(path.join(ctx.outDir, "conversation.json"), JSON.stringify({ employeeId: employee.id, sessionId }));

    async function gitVersion() {
      const result = await runGit(["--version"], ctx.outDir, { gitExecutable });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    }
  } catch (error) {
    add("Embedded runtime acceptance", false, error instanceof Error ? error.stack : JSON.stringify(error));
  }
  return report(ctx, checks);
}

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx @param {{name: string, ok: boolean, detail: string}[]} checks */
async function report(ctx, checks) {
  const ok = checks.length > 0 && checks.every((check) => check.ok);
  const filename = ctx.phase === "verify" ? "restart.json" : "embedded.json";
  await writeFile(path.join(ctx.outDir, filename), JSON.stringify({ checks, ok }, null, 2));
  return ok ? 0 : 1;
}
