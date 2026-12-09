import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createDutyRuntime } from "../src/host/duty/runtime.mjs";
import { taskPrompt } from "../src/host/task/playbook.mjs";
import { createRunManager } from "../src/host/engine/run-manager.mjs";
import { createGitReader } from "../src/host/git/reader.mjs";
import { createTaskWorktrees } from "../src/host/git/worktrees.mjs";
import { createService } from "../src/host/service.mjs";
import { openStore } from "../src/host/store.mjs";
import { createTaskRunHook } from "../src/host/task/artifacts.mjs";
import { createInvoke } from "../src/shared/envelope.mjs";

/** @param {string} cwd @param {string[]} args @param {NodeJS.ProcessEnv} [env] */
function git(cwd, args, env) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env }).trim();
}

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const tmp = await mkdtemp(path.join(tmpdir(), "cubicle-task-worktrees-"));
  const dataDir = path.join(tmp, "office");
  const store = openStore({ dataDir });
  t.after(async () => { store.close(); await rm(tmp, { recursive: true, force: true }); });
  const local = path.join(tmp, "project");
  await mkdir(local);
  const reader = createGitReader();
  const taskWorktrees = createTaskWorktrees({ dataDir });
  /** @type {{ cwd: string, text: string }[]} */
  const prompts = [];
  /** @type {() => void} */
  let waiting;
  const promptWaiting = new Promise((resolve) => { waiting = () => resolve(undefined); });
  let pausedFixture = false;
  const runManager = createRunManager({
    store, taskWorktrees, gitExecution: true, drainTimeoutMs: 50, emit() {},
    onTaskRunFinished: createTaskRunHook({ store, git: reader }),
    getAdapter: () => ({ async open({ session, onEvent, toolEnv }) {
      /** @type {(() => void) | undefined} */
      let finishPrompt;
      return {
        async prompt(text) {
          const cwd = session.workspaceDir;
          prompts.push({ cwd, text });
          const cleanup = text.includes("【Cubicle 自动收尾】");
          const shouldCommit = text.includes("fixture: clean") || text.includes("fixture: failed") ||
            (cleanup && text.includes("from-task.txt"));
          if (shouldCommit) {
            await writeFile(path.join(cwd, "from-task.txt"), "isolated output\n");
            git(cwd, ["add", "from-task.txt"], toolEnv);
            if (git(cwd, ["status", "--porcelain"])) git(cwd, ["-c", "commit.gpgSign=false", "commit", "-qm", "work done"], toolEnv);
          } else if (text.includes("fixture: needs cleanup")) {
            await writeFile(path.join(cwd, "from-task.txt"), "pending output\n");
          } else if (text.includes("fixture: stubborn")) {
            await writeFile(path.join(cwd, "keep-user.txt"), "preserve me\n");
          } else if (text.includes("fixture: pause") && !pausedFixture) {
            pausedFixture = true;
            await writeFile(path.join(cwd, "from-task.txt"), "pre-pause output\n");
            await new Promise((resolve) => {
              finishPrompt = () => resolve(undefined);
              waiting();
            });
          }
          onEvent({ type: "agent_end", status: text.includes("fixture: failed") ? "failed" : "ok" });
        },
        async abort() { finishPrompt?.(); },
        sessionFile: () => null,
      };
    } }),
  });
  const host = createService({ store, git: reader, runManager, taskWorktrees, hostInfo: { pid: 1, startedAt: "" } });
  const invoke = async (/** @type {string} */ action, /** @type {object} */ payload = {}) => (await host.handleEnvelope(createInvoke("git-test", action, payload))).reply;
  const call = async (/** @type {string} */ action, /** @type {object} */ payload = {}) => {
    const reply = await invoke(action, payload);
    assert.equal(reply.ok, true, JSON.stringify(reply.error));
    return /** @type {any} */ (reply.payload);
  };
  const companyId = store.officeSnapshot().activeCompanyId;
  const duty = createDutyRuntime({ store, runManager, taskPromptFor: taskPrompt });
  const root = await realpath(local);
  await call("settings.gitIdentity.set", { name: "Office Default", email: "office@example.test" });
  await call("projectGroup.initWorkspace", { workspaceRoot: root });
  const { desks } = await call("projectGroup.create", { companyId, name: "Development", workspaceRoot: root });
  const [{ id: roleId }] = store.listRoles();
  const { employee } = store.hireEmployee({ deskId: desks[0].id, roleId });
  const create = async (/** @type {string} */ goal) => (await call("task.create", { employeeId: employee.id, text: goal, goal })).task;
  return { root, invoke, call, create, runManager, prompts, promptWaiting, employee, companyId, duty };
}

test("host uses per-task worktrees at the creation HEAD and applies scoped Git identity", async (t) => {
  const { root, call, create, runManager } = await fixture(t);
  assert.equal(git(root, ["log", "-1", "--format=%an <%ae>"]), "Office Default <office@example.test>");
  const base = git(root, ["rev-parse", "HEAD"]);
  git(root, ["config", "--local", "user.name", "Project Person"]);
  git(root, ["config", "--local", "user.email", "project@example.test"]);
  const first = await create("fixture: clean");
  const second = await create("fixture: clean");
  git(root, ["-c", "commit.gpgSign=false", "commit", "--allow-empty", "-qm", "project advanced"]);
  const advanced = git(root, ["rev-parse", "HEAD"]);
  assert.notEqual(advanced, base);
  await writeFile(path.join(root, "local-edit.txt"), "uncommitted project work\n");
  assert.equal(first.baseHead, base);
  assert.equal(second.baseHead, base);
  assert.notEqual(first.workspaceDir, second.workspaceDir);
  const { session } = await call("task.dispatch", { taskId: first.id });
  await runManager.whenQuiet();
  assert.equal(session.workspaceDir, first.workspaceDir);
  assert.equal(git(root, ["rev-parse", "HEAD"]), advanced);
  assert.equal(git(first.workspaceDir, ["rev-parse", "HEAD^" ]), base);
  const detail = await call("task.detail", { taskId: first.id });
  assert.equal(detail.task.status, "review", JSON.stringify(detail.failure));
  assert.equal(git(first.workspaceDir, ["log", "-1", "--format=%an <%ae>"]), "Project Person <project@example.test>");
  await assert.rejects(readFile(path.join(first.workspaceDir, "local-edit.txt")), { code: "ENOENT" });
  await assert.rejects(readFile(path.join(root, "from-task.txt")), { code: "ENOENT" });
  assert.equal(detail.worktree.baseSha, base);
  assert.equal(detail.worktree.branch, git(first.workspaceDir, ["branch", "--show-current"]));
  const secondStart = await call("task.dispatch", { taskId: second.id });
  await runManager.whenQuiet();
  assert.equal(secondStart.session.workspaceDir, second.workspaceDir);
  assert.notEqual(secondStart.session.id, session.id);
  assert.notEqual(git(second.workspaceDir, ["branch", "--show-current"]), detail.worktree.branch);
  const rejected = await call("task.reject", { taskId: first.id, reason: "check the existing work" });
  await runManager.whenQuiet();
  assert.equal(rejected.session.id, session.id);
  assert.equal(rejected.session.workspaceDir, first.workspaceDir);
});

test("dirty completion gets one same-workspace cleanup pass and acceptance releases the checkout", async (t) => {
  const { root, call, create, runManager, prompts } = await fixture(t);
  const task = await create("fixture: needs cleanup");
  await call("task.dispatch", { taskId: task.id });
  await runManager.whenQuiet();
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every(({ cwd }) => cwd === task.workspaceDir));
  assert.match(prompts[1].text, /自动收尾/);
  const detail = await call("task.detail", { taskId: task.id });
  assert.equal(detail.task.status, "review", JSON.stringify(detail.failure));
  assert.equal(git(task.workspaceDir, ["status", "--porcelain"]), "");
  assert.ok(detail.artifacts.some((/** @type {{ kind: string, content: string }} */ entry) => entry.kind === "changed_files" && entry.content.includes("from-task.txt")));
  const { task: accepted } = await call("task.accept", { taskId: task.id });
  assert.equal(accepted.status, "done");
  assert.ok(accepted.worktree.releasedAt);
  await assert.rejects(readFile(path.join(task.workspaceDir, "from-task.txt")), { code: "ENOENT" });
  assert.equal(git(root, ["show", `${detail.worktree.branch}:from-task.txt`]), "isolated output");
});

test("automatic cleanup stops after one attempt, and release retains the dirty checkout", async (t) => {
  const { call, create, runManager, prompts } = await fixture(t);
  const task = await create("fixture: stubborn");
  await call("task.dispatch", { taskId: task.id });
  await runManager.whenQuiet();
  const detail = await call("task.detail", { taskId: task.id });
  assert.equal(detail.task.status, "failed");
  assert.match(detail.failure.reason, /keep-user\.txt/);
  assert.equal(prompts.length, 2);
  const manual = await call("task.releaseWorktree", { taskId: task.id });
  assert.equal(manual.released, false);
  assert.equal(manual.reason, "dirty");
  assert.match(manual.porcelain, /keep-user\.txt/);
  assert.equal(await runManager.sweepTaskWorktrees(Date.now() + 8 * 86400_000), 0);
  assert.equal(await readFile(path.join(task.workspaceDir, "keep-user.txt"), "utf8"), "preserve me\n");
});

test("clean failed worktrees support manual release, timed release, and retry from the retained branch", async (t) => {
  const { root, call, invoke, create, runManager } = await fixture(t);
  const first = await create("fixture: failed");
  await call("task.dispatch", { taskId: first.id });
  await runManager.whenQuiet();
  const before = await call("task.detail", { taskId: first.id });
  assert.equal(before.task.status, "failed");
  const head = git(first.workspaceDir, ["rev-parse", "HEAD"]);
  const removing = call("task.releaseWorktree", { taskId: first.id });
  const racingStart = await invoke("task.dispatch", { taskId: first.id });
  assert.equal(racingStart.error?.code, "worktree_busy");
  assert.equal((await removing).released, true);
  await assert.rejects(readFile(path.join(first.workspaceDir, "from-task.txt")), { code: "ENOENT" });
  assert.equal(git(root, ["rev-parse", before.worktree.branch]), head);
  await call("task.dispatch", { taskId: first.id });
  await runManager.whenQuiet();
  assert.equal(git(first.workspaceDir, ["rev-parse", "HEAD"]), head);
  assert.equal((await call("task.detail", { taskId: first.id })).worktree.releasedAt, null);
  const now = Date.now();
  assert.equal(await runManager.sweepTaskWorktrees(now + 6 * 86400_000), 0);
  assert.equal(await runManager.sweepTaskWorktrees(now + 8 * 86400_000), 1);
  assert.equal(git(root, ["rev-parse", before.worktree.branch]), head);
  assert.ok((await call("task.detail", { taskId: first.id })).worktree.releasedAt);
});

test("acceptance rechecks cleanliness and preserves edits made after review", async (t) => {
  const { call, create, runManager } = await fixture(t);
  const task = await create("fixture: clean");
  await call("task.dispatch", { taskId: task.id });
  await runManager.whenQuiet();
  const untracked = path.join(task.workspaceDir, "after-review.txt");
  await writeFile(untracked, "keep during acceptance\n");
  const { task: accepted } = await call("task.accept", { taskId: task.id });
  assert.equal(accepted.status, "done");
  assert.equal(accepted.worktree.releaseReason, "dirty");
  assert.equal(await readFile(untracked, "utf8"), "keep during acceptance\n");
});

test("duty resume uses the task checkout and finishes its paused edits", { timeout: 10000 }, async (t) => {
  const { call, create, runManager, prompts, promptWaiting, employee, companyId, duty } = await fixture(t);
  const task = await create("fixture: pause");
  await call("task.dispatch", { taskId: task.id });
  await promptWaiting;
  await runManager.pause({ employeeId: employee.id });
  await runManager.whenQuiet();
  assert.equal(await readFile(path.join(task.workspaceDir, "from-task.txt"), "utf8"), "pre-pause output\n");
  assert.equal((await call("task.detail", { taskId: task.id })).sessions.at(-1).status, "paused");
  duty.applyOverride(companyId, "on");
  await runManager.whenQuiet();
  const detail = await call("task.detail", { taskId: task.id });
  assert.equal(detail.task.status, "review", JSON.stringify(detail.failure));
  assert.ok(prompts.every(({ cwd }) => cwd === task.workspaceDir));
  assert.equal(git(task.workspaceDir, ["status", "--porcelain"]), "");
});
