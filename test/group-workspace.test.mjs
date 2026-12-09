import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createGitReader } from "../src/host/git/reader.mjs";
import { createRunManager } from "../src/host/engine/run-manager.mjs";
import { createTaskRunHook } from "../src/host/task/artifacts.mjs";
import { createService } from "../src/host/service.mjs";
import { openStore } from "../src/host/store.mjs";
import { createInvoke } from "../src/shared/envelope.mjs";

/** @param {string} dir @param {...string} args */
function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

/** @param {string} dir @param {string} message */
function commit(dir, message) {
  git(dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.test", "-c", "commit.gpgSign=false", "commit", "-qm", message, "--allow-empty");
  return git(dir, "rev-parse", "HEAD");
}

test("binding a Git worktree snapshots task paths and keeps separate session pointers across reopen", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "cubicle-group-workspace-"));
  const dataDir = path.join(fixture, "data");
  const store = openStore({ dataDir });
  try {
    const primary = path.join(fixture, "primary repo");
    const nested = path.join(primary, "subdirectory");
    const linked = path.join(fixture, "linked worktree");
    await mkdir(nested, { recursive: true });
    git(primary, "init", "-q", "-b", "main");
    await writeFile(path.join(primary, "source.txt"), "initial\n");
    git(primary, "add", "source.txt");
    const primaryHead = commit(primary, "primary");
    git(primary, "worktree", "add", "-q", "--detach", linked);
    const linkedHead = commit(linked, "linked");
    const root = await realpath(primary);
    const linkedRoot = await realpath(linked);
    const reader = createGitReader();
    const service = createService({ store, git: reader, hostInfo: { pid: 1, startedAt: "" } });
    const invoke = (/** @type {string} */ method, /** @type {Record<string, unknown>} */ payload) =>
      service.handleEnvelope(createInvoke("workspace", method, payload));
    const companyId = store.officeSnapshot().activeCompanyId;
    const created = await invoke("projectGroup.create", { companyId, name: "Repo group", workspaceRoot: nested });
    assert.equal(created.reply.ok, true);
    const { group, desks } = /** @type {any} */ (created.reply.payload);
    assert.equal(group.workspaceRoot, root);
    const [{ id: roleId }] = store.listRoles();
    const { employee } = store.hireEmployee({ deskId: desks[0].id, roleId });
    const makeTask = async () => {
      const { reply } = await invoke("task.create", { employeeId: employee.id, text: "Implement task" });
      assert.equal(reply.ok, true);
      return /** @type {any} */ (reply.payload).task;
    };
    const firstTask = await makeTask();
    assert.equal(firstTask.workspaceDir, root);
    assert.equal(firstTask.baseHead, primaryHead);
    const rebound = await invoke("projectGroup.setWorkspace", { groupId: group.id, workspaceRoot: linked });
    assert.equal(rebound.reply.ok, true);
    assert.equal(/** @type {any} */ (rebound.reply.payload).group.workspaceRoot, linkedRoot);
    assert.equal(/** @type {any} */ (rebound.events[0].payload).reason, "projectGroup.setWorkspace");
    const secondTask = await makeTask();
    assert.equal(secondTask.workspaceDir, linkedRoot);
    assert.equal(secondTask.baseHead, linkedHead);

    const forWorkspace = (/** @type {string} */ workspaceDir, db = store) => db.getOrCreateEmployeeSession({
      employeeId: employee.id, engine: "pi", agentDir: "private", sessionsDir: "test", workspaceDir, workspaceScope: workspaceDir,
    });
    const oldSession = forWorkspace(root);
    const newSession = forWorkspace(linkedRoot);
    assert.notEqual(oldSession.id, newSession.id);
    store.setEmployeeSessionFile({ employeeSessionId: oldSession.id, sessionFile: "primary-pointer" });
    store.setEmployeeSessionFile({ employeeSessionId: newSession.id, sessionFile: "linked-pointer" });

    const movedAside = path.join(fixture, "moved linked workspace");
    await rename(linkedRoot, movedAside);
    const missing = await invoke("task.create", { employeeId: employee.id, text: "Cannot create task" });
    assert.equal(missing.reply.error?.code, "not_a_git_workspace");
    await rename(movedAside, linkedRoot);
    assert.ok(reader.audit().every((line) => line.includes(" rev-parse ")));

    let nextText = "";
    const runManager = createRunManager({
      store,
      getAdapter: () => ({
        open: async ({ session, onEvent }) => ({
          async prompt() {
            await writeFile(path.join(session.workspaceDir, "source.txt"), nextText);
            onEvent({ type: "agent_end", status: "ok" });
          },
          async abort() {},
          sessionFile: () => null,
        }),
      }),
      emit() {},
      onTaskRunFinished: createTaskRunHook({ store, git: reader }),
    });
    for (const [task, cwd, content] of [
      [firstTask, root, "original task checkout\n"],
      [secondTask, linkedRoot, "new task checkout\n"],
    ]) {
      nextText = content;
      const { session } = runManager.start({ employeeId: employee.id, text: "Edit source.txt", task: { id: task.id } });
      await runManager.whenQuiet();
      assert.equal(session.workspaceDir, cwd);
      assert.equal(await readFile(path.join(cwd, "source.txt"), "utf8"), content);
      assert.equal(store.taskById(task.id)?.status, "review");
      const artifacts = store.listArtifacts({ taskId: task.id });
      assert.equal(artifacts.length, 4);
      assert.match(artifacts.find((entry) => entry.kind === "changed_files")?.content ?? "", /M source\.txt/);
    }
    assert.equal(await readFile(path.join(root, "source.txt"), "utf8"), "original task checkout\n");

    // Reopen a previously closed connection, as the host does on restart.
    store.close();
    const reopened = openStore({ dataDir });
    try {
      assert.equal(reopened.groupById(group.id)?.workspaceRoot, linkedRoot);
      assert.equal(reopened.officeSnapshot().groups.find((row) => row.id === group.id)?.workspaceRoot, linkedRoot);
      assert.equal(reopened.taskById(firstTask.id)?.workspaceDir, root);
      assert.equal(reopened.taskById(secondTask.id)?.workspaceDir, linkedRoot);
      assert.equal(forWorkspace(root, reopened).sessionFile, "primary-pointer");
      assert.equal(forWorkspace(linkedRoot, reopened).sessionFile, "linked-pointer");
      assert.equal(await realpath(root), root);
      assert.equal(await realpath(linkedRoot), linkedRoot);
    } finally {
      reopened.close();
    }
  } finally {
    try { store.close(); } catch { /* closed before reopen */ }
    await rm(fixture, { recursive: true, force: true });
  }
});

test("invalid, missing and bare repositories fail before binding", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "cubicle-invalid-workspace-"));
  const store = openStore({ dataDir: path.join(fixture, "data") });
  try {
    const [{ id: groupId }] = store.officeSnapshot().groups;
    const service = createService({ store, git: createGitReader(), hostInfo: { pid: 1, startedAt: "" } });
    const bare = path.join(fixture, "bare.git");
    git(fixture, "init", "-q", "--bare", bare);
    for (const [workspaceRoot, code] of [
      ["a-relative-folder", "invalid_workspace_path"],
      [path.join(fixture, "unavailable"), "not_a_git_workspace"],
      [bare, "not_a_git_workspace"],
    ]) {
      const { reply, events } = await service.handleEnvelope(createInvoke("invalid", "projectGroup.setWorkspace", { groupId, workspaceRoot }));
      assert.equal(reply.error?.code, code);
      assert.equal(events.length, 0);
      assert.equal(store.groupById(groupId)?.workspaceRoot, null);
    }
  } finally {
    store.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test("workspace setup confirms before writing and an unborn repository can run its first work order", async () => {
  const fixture = await mkdtemp(path.join(tmpdir(), "cubicle-init-workspace-"));
  const store = openStore({ dataDir: path.join(fixture, "data") });
  try {
    const emptyDirectory = path.join(fixture, "空目录");
    await mkdir(emptyDirectory);
    const workspaceRoot = await realpath(emptyDirectory);
    const preinitialized = path.join(fixture, "already initialized");
    git(fixture, "init", "-q", "-b", "main", preinitialized);
    const reader = createGitReader();
    const runManager = createRunManager({
      store,
      getAdapter: () => ({
        open: async ({ session, onEvent }) => ({
          async prompt() {
            await writeFile(path.join(session.workspaceDir, "first.txt"), "first output\n");
            git(session.workspaceDir, "add", "--", "first.txt");
            commit(session.workspaceDir, "First work order");
            onEvent({ type: "agent_end", status: "ok" });
          },
          async abort() {},
          sessionFile: () => null,
        }),
      }),
      emit() {},
      onTaskRunFinished: createTaskRunHook({ store, git: reader }),
    });
    const service = createService({ store, git: reader, runManager, hostInfo: { pid: 1, startedAt: "" } });
    const invoke = async (/** @type {string} */ method, /** @type {Record<string, unknown>} */ payload) =>
      (await service.handleEnvelope(createInvoke("init", method, payload))).reply;
    const { activeCompanyId: companyId, activeGroupId: groupId } = store.officeSnapshot();
    assert.ok(groupId !== null);
    const create = { companyId, name: "新仓库", workspaceRoot };
    assert.equal((await invoke("projectGroup.create", create)).error?.code, "workspace_initialization_required");
    assert.equal((await invoke("projectGroup.setWorkspace", { groupId, workspaceRoot })).error?.code, "workspace_initialization_required");
    assert.deepEqual(await readdir(workspaceRoot), []);
    assert.equal(store.officeSnapshot().groups.length, 1);
    assert.equal(store.groupById(groupId)?.workspaceRoot, null);

    const changedDirectory = path.join(fixture, "changed during confirmation");
    await mkdir(changedDirectory);
    const changedRoot = await realpath(changedDirectory);
    assert.equal((await invoke("projectGroup.create", { ...create, workspaceRoot: changedRoot })).error?.code, "workspace_initialization_required");
    await writeFile(path.join(changedRoot, "keep.txt"), "preserve me");
    assert.equal((await invoke("projectGroup.initWorkspace", { workspaceRoot: changedRoot })).error?.code, "workspace_changed");
    assert.deepEqual(await readdir(changedRoot), ["keep.txt"]);

    const initialized = await invoke("projectGroup.initWorkspace", { workspaceRoot });
    assert.equal(initialized.ok, true);
    assert.deepEqual(await readdir(workspaceRoot), [".git"]);
    const group = await invoke("projectGroup.create", create);
    assert.equal(group.ok, true);
    const rebound = await invoke("projectGroup.setWorkspace", { groupId, workspaceRoot: preinitialized });
    assert.equal(rebound.ok, true);

    const { desks } = /** @type {any} */ (group.payload);
    const [{ id: roleId }] = store.listRoles();
    const { employee } = store.hireEmployee({ deskId: desks[0].id, roleId });
    const created = await invoke("task.create", { employeeId: employee.id, text: "写入首个文件" });
    assert.equal(created.ok, true);
    const { task } = /** @type {any} */ (created.payload);
    assert.equal(task.workspaceDir, workspaceRoot);
    assert.equal(task.baseHead, git(workspaceRoot, "rev-parse", "HEAD"));
    assert.equal(git(workspaceRoot, "ls-tree", "HEAD"), "");
    assert.equal((await invoke("task.dispatch", { taskId: task.id })).ok, true);
    await runManager.whenQuiet();
    assert.equal(await readFile(path.join(workspaceRoot, "first.txt"), "utf8"), "first output\n");
    assert.equal(store.taskById(task.id)?.status, "review");
    assert.match(store.listArtifacts({ taskId: task.id }).find(({ kind }) => kind === "changed_files")?.content ?? "", /first\.txt/);
    assert.equal((await reader.head(workspaceRoot)).ok, true);
  } finally {
    store.close();
    await rm(fixture, { recursive: true, force: true });
  }
});
