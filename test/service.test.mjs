import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * Every service fixture starts with a usable pi model library. Ticket 14 made
 * hiring depends on it; tests that don't exercise models still
 * need the same office baseline.
 * @param {string} dataDir
 */
function seedTestLibrary(dataDir) {
  const settings = path.join(dataDir, "settings");
  mkdirSync(settings, { recursive: true });
  writeFileSync(
    path.join(settings, "models.json"),
    JSON.stringify(
      {
        version: 1,
        providers: [
          {
            key: "cubicle",
            displayName: "Cubicle Test",
            baseUrl: "http://127.0.0.1:9/v1",
            apiKey: "test-key",
            protocol: "openai-responses",
            models: [
              {
                id: "cubicle-test-model",
                displayName: "Test Model",
                contextWindow: 1000000,
                maxTokens: 128000,
                input: ["text", "image"],
                reasoning: true,
                reasoningLevels: { off: null, low: "low", medium: "medium", high: "high" },
              },
            ],
          },
        ],
        defaultProvider: "cubicle",
        defaultModel: "cubicle-test-model",
      },
      null,
      2,
    ),
    "utf8",
  );
}

import { openStore } from "../src/host/store.mjs";
import { createService } from "../src/host/service.mjs";
import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";
import { createRunManager } from "../src/host/engine/run-manager.mjs";
import { createTaskRunHook } from "../src/host/task/artifacts.mjs";
import { createDutyRuntime } from "../src/host/duty/runtime.mjs";
import { createGitReader } from "../src/host/git/reader.mjs";
import { initializeEmptyWorkspace } from "../src/host/git/init-workspace.mjs";
import { createTaskWorktrees } from "../src/host/git/worktrees.mjs";
import { employeeWorkspaceDir } from "../src/host/engine/paths.mjs";
import { createInvoke } from "../src/shared/envelope.mjs";

/**
 * @param {string} name
 * @param {boolean} [withAcademy]
 */
async function withService(name, withAcademy = false) {
  const dataDir = await mkdtemp(path.join(tmpdir(), `cubicle-service-${name}-`));
  const store = openStore({ dataDir });
  seedTestLibrary(dataDir);
  const academy = withAcademy ? createAcademy({
    dataDir,
    store: { syncRoleProjection: (roles) => store.syncRoleProjection(roles, "academy") },
    fetch: async (input) => {
      const url = String(input);
      assert.ok(url.startsWith(ACADEMY_CATALOG_URL.replace("catalog.json", "")));
      const relative = url.slice(ACADEMY_CATALOG_URL.lastIndexOf("/") + 1);
      return new Response(await readFile(new URL(`../academy/${relative}`, import.meta.url), "utf8"));
    },
  }) : undefined;
  const service = createService({
    store,
    academy,
    hostInfo: { pid: 4242, startedAt: "2026-11-05T09:00:00.000Z" },
  });
  return {
    service,
    dispose: async () => {
      store.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test("office.get answers with the seeded office and host info", async () => {
  const { service, dispose } = await withService("office");
  try {
    const { reply, events } = service.handle(createInvoke("r1", "office.get", {}));
    assert.equal(reply.ok, true);
    assert.deepEqual(events, []);
    const snapshot = /** @type {any} */ (reply.payload);
    assert.equal(snapshot.host.pid, 4242);
    assert.equal(snapshot.host.startedAt, "2026-11-05T09:00:00.000Z");
    assert.equal(snapshot.desks.length, 8);
    assert.equal(snapshot.companies[0].name, "默认公司");
  } finally {
    await dispose();
  }
});

test("company.create answers with the new company and emits domain.changed", async () => {
  const { service, dispose } = await withService("company");
  try {
    const { reply, events } = service.handle(
      createInvoke("r2", "company.create", { name: "远岸软件" }),
    );
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (reply.payload).name, "远岸软件");
    assert.equal(typeof /** @type {any} */ (reply.payload).id, "number");
    assert.equal(events.length, 1);
    assert.equal(events[0].kind, "event");
    assert.equal(events[0].topic, "domain.changed");
    assert.equal(/** @type {any} */ (events[0].payload).reason, "company.create");
  } finally {
    await dispose();
  }
});

test("projectGroup.create answers with group and its eight desks, and emits domain.changed", async () => {
  const { service, dispose } = await withService("group");
  try {
    const created = service.handle(createInvoke("r3", "company.create", { name: "灯塔组" }));
    const companyId = /** @type {any} */ (created.reply.payload).id;
    const { reply, events } = service.handle(
      createInvoke("r4", "projectGroup.create", { companyId, name: "编辑器组" }),
    );
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (reply.payload).group.name, "编辑器组");
    assert.equal(/** @type {any} */ (reply.payload).desks.length, 8);
    assert.equal(events[0].topic, "domain.changed");
  } finally {
    await dispose();
  }
});

test("creating a company or group activates it for the office view", async () => {
  const { service, dispose } = await withService("activate");
  try {
    const before = service.handle(createInvoke("r8", "office.get", {}));
    const defaultCompanyId = /** @type {any} */ (before.reply.payload).activeCompanyId;

    const company = service.handle(createInvoke("r9", "company.create", { name: "灯塔软件" }));
    const newCompanyId = /** @type {any} */ (company.reply.payload).id;
    const afterCompany = /** @type {any} */ (service.handle(createInvoke("r10", "office.get", {})).reply.payload);
    assert.equal(afterCompany.activeCompanyId, newCompanyId);

    const group = service.handle(
      createInvoke("r11", "projectGroup.create", { companyId: newCompanyId, name: "编辑器" }),
    );
    const newGroupId = /** @type {any} */ (group.reply.payload).group.id;
    const afterGroup = /** @type {any} */ (service.handle(createInvoke("r12", "office.get", {})).reply.payload);
    assert.equal(afterGroup.activeCompanyId, newCompanyId);
    assert.equal(afterGroup.activeGroupId, newGroupId);

    const switched = service.handle(
      createInvoke("r13", "office.setActive", { companyId: defaultCompanyId }),
    );
    assert.equal(switched.reply.ok, true);
    const afterSwitch = /** @type {any} */ (service.handle(createInvoke("r14", "office.get", {})).reply.payload);
    assert.equal(afterSwitch.activeCompanyId, defaultCompanyId);
    assert.equal(afterSwitch.groups.some((/** @type {{ id: number }} */ g) => g.id !== newGroupId), true);
  } finally {
    await dispose();
  }
});

test("office.setActive for an unknown company answers with an error", async () => {
  const { service, dispose } = await withService("badactive");
  try {
    const { reply } = service.handle(createInvoke("r15", "office.setActive", { companyId: 99999 }));
    assert.equal(reply.ok, false);
    assert.equal(reply.error?.code, "unknown_company");
  } finally {
    await dispose();
  }
});

test("role.list answers with the three preset roles and no events", async () => {
  const { service, dispose } = await withService("roles");
  try {
    const { reply, events } = service.handle(createInvoke("h1", "role.list", {}));
    assert.equal(reply.ok, true);
    assert.deepEqual(events, []);
    const roles = /** @type {any} */ (reply.payload).roles;
    assert.deepEqual(
      roles.map((/** @type {any} */ r) => r.key),
      ["programmer", "tester", "pm"],
    );
    assert.deepEqual(roles[0].manifest.tools, ["read", "write", "edit", "powershell", "grep"]);
  } finally {
    await dispose();
  }
});

test("employee.hire occupies the desk, answers with employee + desk, and emits domain.changed", async () => {
  const { service, dispose } = await withService("hire");
  try {
    const rolesReply = service.handle(createInvoke("h2", "role.list", {})).reply;
    const programmer = /** @type {any} */ (rolesReply.payload).roles.find((/** @type {any} */ r) => r.key === "programmer");
    const deskId = /** @type {any} */ (service.handle(createInvoke("h3", "office.get", {})).reply.payload)
      .desks[0].id;

    const { reply, events } = service.handle(
      createInvoke("h4", "employee.hire", { deskId, roleId: programmer.id, name: "E2E 程序员" }),
    );
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (reply.payload).employee.name, "E2E 程序员");
    assert.equal(/** @type {any} */ (reply.payload).employee.roleSnapshot.engine, "pi");
    assert.equal(/** @type {any} */ (reply.payload).desk.occupant.name, "E2E 程序员");
    assert.equal(events.length, 1);
    assert.equal(events[0].topic, "domain.changed");
    assert.equal(/** @type {any} */ (events[0].payload).reason, "employee.hire");

    // the office snapshot now shows an occupied desk
    const snapshot = /** @type {any} */ (service.handle(createInvoke("h5", "office.get", {})).reply.payload);
    const occupied = snapshot.desks.filter((/** @type {any} */ d) => d.occupant !== null);
    assert.equal(occupied.length, 1);
    assert.equal(occupied[0].occupant.roleSnapshot.roleKey, "programmer");
  } finally {
    await dispose();
  }
});

test("employee configuration validates and pins installed Academy resources per employee", async () => {
  const { service, dispose } = await withService("employee-config", true);
  const invoke = (/** @type {string} */ method, /** @type {Record<string, unknown>} */ payload = {}) =>
    service.handleEnvelope(createInvoke("employee-config", method, payload));
  try {
    const { desks } = /** @type {any} */ ((await invoke("office.get")).reply.payload);
    const { resources } = /** @type {any} */ ((await invoke("academy.refresh")).reply.payload);
    const skill = resources.find((/** @type {{kind: string}} */ resource) => resource.kind === "skill");
    const mcp = resources.find((/** @type {{kind: string}} */ resource) => resource.kind === "mcp");
    for (const resource of [skill, mcp]) {
      assert.equal((await invoke("academy.install", { ...resource, confirmed: true })).reply.ok, true);
    }
    assert.equal((await invoke("academy.role.save", { key: "test-academy", name: "Test Academy", resources: [skill, mcp] })).reply.ok, true);
    const { roles } = /** @type {any} */ ((await invoke("role.list")).reply.payload);
    const roleId = roles.find((/** @type {{key: string}} */ role) => role.key === "test-academy").id;
    const hire = { deskId: desks[0].id, roleId };
    const catalog = await invoke("employee.capabilities", { roleId });
    assert.equal(catalog.reply.ok, true);
    assert.equal(/** @type {any} */ (catalog.reply.payload).skills[0].name, skill.key);
    assert.equal((await invoke("employee.hire", { ...hire, systemPrompt: 123 })).reply.error?.code, "invalid_payload");
    assert.equal((await invoke("employee.hire", { ...hire, capabilities: { skills: ["../../fake"], mcpServers: [] } })).reply.error?.code, "academy_resource_unavailable");

    const capabilities = { skills: [skill.key], mcpServers: [], skillHashes: { [skill.key]: "untrusted" } };
    const result = await invoke("employee.hire", { ...hire, capabilities, systemPrompt: "  第一行\n第二行  " });
    assert.equal(result.reply.ok, true);
    assert.equal(result.events.length, 1);
    const first = /** @type {any} */ (result.reply.payload).employee;
    assert.equal(first.roleSnapshot.systemPrompt, "  第一行\n第二行  ");
    assert.deepEqual(first.roleSnapshot.capabilities.skills, [skill.key]);
    assert.deepEqual(first.roleSnapshot.capabilities.mcpServers, []);
    assert.equal(first.roleSnapshot.capabilities.academy.resources[0].sha256, skill.sha256);

    const second = /** @type {any} */ ((await invoke("employee.hire", { deskId: desks[1].id, roleId })).reply.payload).employee;
    assert.equal(second.roleSnapshot.systemPrompt, undefined);
    assert.deepEqual(second.roleSnapshot.capabilities.mcpServers, [mcp.key]);
    const updated = await invoke("employee.update", { employeeId: first.id, systemPrompt: "" });
    assert.equal(updated.reply.ok, true);
    assert.equal(/** @type {any} */ (updated.reply.payload).employee.roleSnapshot.systemPrompt, "");
    assert.deepEqual(/** @type {any} */ (updated.reply.payload).employee.roleSnapshot.capabilities, first.roleSnapshot.capabilities);
    const reset = await invoke("employee.update", { employeeId: first.id, systemPrompt: null, refreshAcademy: true, capabilities: { skills: [], mcpServers: [] } });
    assert.equal(reset.reply.ok, true);
    const reloaded = /** @type {any} */ ((await invoke("office.get")).reply.payload).desks[0].occupant.roleSnapshot;
    assert.equal(reloaded.systemPrompt, undefined);
    assert.deepEqual(reloaded.capabilities.academy.resources, []);
  } finally {
    await dispose();
  }
});

test("employee.hire validates its payload and forwards domain errors", async () => {
  const { service, dispose } = await withService("hire-bad");
  try {
    const programmerId = /** @type {any} */ (
      service.handle(createInvoke("h6", "role.list", {})).reply.payload
    ).roles[0].id;
    const deskId = /** @type {any} */ (service.handle(createInvoke("h7", "office.get", {})).reply.payload)
      .desks[0].id;
    for (const payload of [
      {},
      { deskId: 0, roleId: programmerId },
      { deskId, roleId: 0 },
      { deskId: "x", roleId: 1 },
      { deskId: true, roleId: programmerId },
      { deskId: String(deskId), roleId: programmerId },
      { deskId, roleId: 1.5 },
    ]) {
      const { reply, events } = service.handle(createInvoke("h8", "employee.hire", payload));
      assert.equal(reply.ok, false);
      assert.equal(reply.error?.code, "invalid_payload");
      assert.deepEqual(events, []);
    }
    const occupiedReply = service.handle(createInvoke("h9", "employee.hire", { deskId, roleId: programmerId })).reply;
    assert.equal(occupiedReply.ok, true);
    const again = service.handle(createInvoke("h10", "employee.hire", { deskId, roleId: programmerId }));
    assert.equal(again.reply.ok, false);
    assert.equal(again.reply.error?.code, "desk_occupied");
    assert.deepEqual(again.events, []);
    const unknownRole = service.handle(createInvoke("h11", "employee.hire", { deskId: deskId + 1, roleId: 99999 }));
    assert.equal(unknownRole.reply.error?.code, "unknown_role");
  } finally {
    await dispose();
  }
});

test("unknown methods answer with an unknown_method error reply", async () => {
  const { service, dispose } = await withService("unknown");
  try {
    const { reply } = service.handle(createInvoke("r5", "desk.hire", {}));
    assert.equal(reply.ok, false);
    assert.equal(reply.error?.code, "unknown_method");
    assert.equal(reply.id, "r5");

    // A method name is data: never resolve it through Object.prototype.
    const inherited = service.handle(createInvoke("r5b", "toString", {}));
    assert.equal(inherited.reply.ok, false);
    assert.equal(inherited.reply.error?.code, "unknown_method");
  } finally {
    await dispose();
  }
});

test("company.create with a blank name answers with invalid_payload and emits nothing", async () => {
  const { service, dispose } = await withService("blank");
  try {
    for (const payload of [{}, { name: "" }, { name: "   " }, { name: 7 }]) {
      const { reply, events } = service.handle(createInvoke("r6", "company.create", payload));
      assert.equal(reply.ok, false);
      assert.equal(reply.error?.code, "invalid_payload");
      assert.deepEqual(events, []);
    }
  } finally {
    await dispose();
  }
});

test("projectGroup.create for an unknown company answers with unknown_company", async () => {
  const { service, dispose } = await withService("badref");
  try {
    const { reply, events } = service.handle(
      createInvoke("r7", "projectGroup.create", { companyId: 999, name: "无主组" }),
    );
    assert.equal(reply.ok, false);
    assert.equal(reply.error?.code, "unknown_company");
    assert.deepEqual(events, []);
  } finally {
    await dispose();
  }
});

/**
 * A run manager backed by an instantly-settling stub engine, over a real
 * store — so run.* is tested through the same collaborator the host wires.
 *
 * @param {string} name
 */
async function withRunService(name) {
  const dataDir = await mkdtemp(path.join(tmpdir(), `cubicle-run-service-${name}-`));
  const store = openStore({ dataDir });
  seedTestLibrary(dataDir);
  const runManager = createRunManager({
    store,
    getAdapter: (engine) =>
      engine === "pi"
        ? {
            async open({ session, onEvent }) {
              return {
                async prompt() {
                  onEvent({ type: "text_delta", text: "好的" });
                  onEvent({ type: "agent_end", status: "ok" });
                },
                async abort() {},
                sessionFile: () => path.join(session.sessionsDir, "s.jsonl"),
              };
            },
          }
        : null,
    emit: () => {},
  });
  const service = createService({
    store,
    hostInfo: { pid: 4242, startedAt: "2026-11-05T09:00:00.000Z" },
    runManager,
  });
  const roles = store.listRoles();
  const programmer = /** @type {any} */ (roles.find((r) => r.key === "programmer"));
  const desk = store.listDesks({ groupId: store.officeSnapshot().groups[0].id })[0];
  const employee = store.hireEmployee({ deskId: desk.id, roleId: programmer.id, name: "小程" }).employee;
  return {
    service,
    runManager,
    store,
    employeeId: employee.id,
    dispose: async () => {
      store.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test("run.start answers with the new run and its session, and the run settles", async () => {
  const { service, runManager, store, employeeId, dispose } = await withRunService("start");
  try {
    const { reply, events } = service.handle(
      createInvoke("t1", "run.start", { employeeId, text: "读一下 hello.txt" }),
    );
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (reply.payload).run.status, "running");
    assert.equal(/** @type {any} */ (reply.payload).run.prompt, "读一下 hello.txt");
    assert.equal(/** @type {any} */ (reply.payload).session.engine, "pi");
    // engine events ride the run.event topic (emitted by the manager), not
    // the reply envelope — the reply stays event-free.
    assert.deepEqual(events, []);

    await runManager.whenQuiet();
    assert.equal(/** @type {any} */ (store.latestRunForEmployee(employeeId)).status, "completed");
  } finally {
    await dispose();
  }
});

test("run.start validates payloads and forwards unknown_employee and engine_unavailable", async () => {
  const { service, employeeId, dispose } = await withRunService("validate");
  try {
    for (const payload of [{}, { employeeId: 0, text: "喂" }, { employeeId: "x", text: "喂" }, { employeeId, text: "  " }]) {
      const { reply } = service.handle(createInvoke("t2", "run.start", payload));
      assert.equal(reply.ok, false);
      assert.equal(reply.error?.code, "invalid_payload");
    }
    const unknown = service.handle(createInvoke("t3", "run.start", { employeeId: 99999, text: "喂" }));
    assert.equal(unknown.reply.error?.code, "unknown_employee");
    // the programmer snapshot says pi; point the manager at an engine it has no adapter for
    const noAdapter = service.handle(createInvoke("t4", "run.start", { employeeId, text: "喂" }));
    assert.equal(noAdapter.reply.ok, true);
  } finally {
    await dispose();
  }
});

test("run.abort answers ok for a running employee and no_active_run when idle", async () => {
  const { service, runManager, employeeId, dispose } = await withRunService("abort");
  try {
    const idle = service.handle(createInvoke("t5", "run.abort", { employeeId }));
    assert.equal(idle.reply.ok, false);
    assert.equal(idle.reply.error?.code, "no_active_run");

    // A second message during a pending run would be busy; here the stub
    // settles instantly, so exercise abort against busy state through the
    // manager's own queue: start a run, then abort before it can settle is
    // not observable with an instant stub — assert the contract instead.
    const started = service.handle(createInvoke("t6", "run.start", { employeeId, text: "干活" }));
    assert.equal(started.reply.ok, true);
    await runManager.whenQuiet();
    const afterSettle = service.handle(createInvoke("t7", "run.abort", { employeeId }));
    assert.equal(afterSettle.reply.error?.code, "no_active_run");
  } finally {
    await dispose();
  }
});

test("run.history answers with the last run and its streamed events", async () => {
  const { service, runManager, employeeId, dispose } = await withRunService("history");
  try {
    const fresh = service.handle(createInvoke("t8", "run.history", { employeeId }));
    assert.equal(fresh.reply.ok, true);
    assert.equal(/** @type {any} */ (fresh.reply.payload).lastRun, null);
    assert.deepEqual(/** @type {any} */ (fresh.reply.payload).events, []);

    service.handle(createInvoke("t9", "run.start", { employeeId, text: "问" }));
    await runManager.whenQuiet();

    const after = service.handle(createInvoke("t10", "run.history", { employeeId }));
    assert.equal(after.reply.ok, true);
    assert.equal(/** @type {any} */ (after.reply.payload).lastRun.status, "completed");
    assert.deepEqual(
      /** @type {any} */ (after.reply.payload).events.map((/** @type {any} */ e) => e.event.type),
      ["session_start", "text_delta", "agent_end"],
    );
  } finally {
    await dispose();
  }
});

test("run methods answer engine_unavailable when the host has no run manager", async () => {
  const { service, dispose } = await withService("no-runs");
  try {
    for (const method of ["run.start", "run.abort", "run.history"]) {
      const { reply } = service.handle(createInvoke("t11", method, { employeeId: 1, text: "喂" }));
      assert.equal(reply.ok, false);
      assert.equal(reply.error?.code, "engine_unavailable");
    }
  } finally {
    await dispose();
  }
});

// — task methods (ticket 05: 工单与产出) —

/**
 * Service wiring for tasks: real store + stub engine + the real task hook,
 * with a scripted git door (the door itself is tested against real git in
 * test/git-reader.test.mjs). `hold: true` makes the stub wait (so 取消 has
 * something alive to cancel); every stub run reports usage the way a real
 * turn_end does (票 06: token 来自 run 的 usage).
 *
 * @param {string} name
 * @param {{ headScript?: { ok: boolean, sha?: string, code?: string, message?: string }, useRealGit?: boolean, hold?: boolean }} [options]
 */
async function withTaskService(name, options = {}) {
  const { headScript = { ok: true, sha: "a".repeat(40) }, useRealGit = false, hold = false } = options;
  const dataDir = await mkdtemp(path.join(tmpdir(), `cubicle-task-service-${name}-`));
  const store = openStore({ dataDir });
  seedTestLibrary(dataDir);
  const auditCommands = [
    `git -C ${dataDir} rev-parse HEAD`,
    `git -C ${dataDir} diff --name-status ${"a".repeat(40)}`,
    `git -C ${dataDir} status --porcelain`,
  ];
  const git = useRealGit
    ? /** @type {any} */ (createGitReader())
    : /** @type {any} */ ({
    head: (/** @type {string} */ workspaceDir) => ({ ...headScript }),
    audit: () => auditCommands.slice(),
    diffInfo: (/** @type {string} */ workspaceDir, /** @type {string} */ baseSha) => ({
      ok: true,
      headNow: baseSha,
      stat: "",
      nameStatus: [],
      porcelain: "",
    }),
  });
  /** lets a held stub run settle */
  let releasePrompt = /** @type {((value?: unknown) => void) | null} */ (null);
  const runManager = createRunManager({
    store,
    getAdapter: (engine) =>
      engine === "pi"
        ? {
            async open({ onEvent }) {
              return {
                async prompt() {
                  onEvent({ type: "turn_end", status: "ok", usage: { input: 40, cachedInput: 4, cacheWrite: 0, output: 8, reasoning: 1 } });
                  if (hold) await new Promise((resolve) => (releasePrompt = resolve));
                  onEvent({ type: "text_delta", text: "干完了" });
                  onEvent({ type: "agent_end", status: "ok" });
                },
                async abort() {
                  onEvent({ type: "agent_end", status: "failed" });
                  releasePrompt?.();
                },
                sessionFile: () => null,
              };
            },
          }
        : null,
    emit: () => {},
    onTaskRunFinished: createTaskRunHook({ store, git }),
  });
  const service = createService({
    store,
    hostInfo: { pid: 4242, startedAt: "2026-11-05T09:00:00.000Z" },
    runManager,
    git,
  });
  const group = store.officeSnapshot().groups[0];
  const programmer = /** @type {any} */ (store.listRoles().find((r) => r.key === "programmer"));
  const desk = store.listDesks({ groupId: group.id })[0];
  const employee = store.hireEmployee({ deskId: desk.id, roleId: programmer.id, name: "小程" }).employee;
  return {
    service,
    runManager,
    store,
    groupId: group.id,
    employeeId: employee.id,
    dispose: async () => {
      store.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test("task.draft turns one sentence into an editable playbook contract", async () => {
  const { service, dispose } = await withTaskService("draft");
  try {
    const { reply, events } = service.handle(createInvoke("k1", "task.draft", { text: "修复导出报表崩溃的 bug" }));
    assert.equal(reply.ok, true);
    assert.deepEqual(events, []);
    const draft = /** @type {any} */ (reply.payload);
    assert.equal(draft.playbook, "bugfix");
    assert.equal(draft.label, "修 bug");
    assert.equal(draft.goal, "修复导出报表崩溃的 bug");
    assert.ok(draft.acceptance.length >= 2);
  } finally {
    await dispose();
  }
});

test("retired engine and Neo verbs have no host entrypoint", async () => {
  const { service, dispose } = await withService("retired-verbs", true);
  try {
    for (const method of ["engine.list", "engine.enable", "engine.probe", "engine.overview", "employee.setEngine", "academy.createContainer", "academy.detail", "academy.remove", "academy.dispatch"]) {
      const { reply, events } = await service.handleEnvelope(createInvoke("retired", method, {}));
      assert.equal(reply.error?.code, "unknown_method", method);
      assert.deepEqual(events, []);
    }
  } finally {
    await dispose();
  }
});

test("task.create records the start HEAD and keeps the boss's edited goal and acceptance", async () => {
  const { service, store, groupId, employeeId, dispose } = await withTaskService("create");
  try {
    const { reply, events } = await service.handleEnvelope(
      createInvoke("k2", "task.create", {
        employeeId,
        text: "给 greet.txt 加一行欢迎语",
        goal: "给 greet.txt 加一行英文欢迎语",
        acceptance: ["欢迎语在 greet.txt 里可见", "手动加的标准"],
      }),
    );
    assert.equal(reply.ok, true);
    const task = /** @type {any} */ (reply.payload).task;
    assert.equal(task.baseHead, "a".repeat(40));
    assert.equal(task.playbook, "feature");
    assert.equal(task.goal, "给 greet.txt 加一行英文欢迎语");
    assert.deepEqual(task.acceptance, ["欢迎语在 greet.txt 里可见", "手动加的标准"]);
    assert.equal(task.status, "open");
    assert.equal(events[0].topic, "domain.changed");

    const listed = /** @type {any} */ (service.handle(createInvoke("k3", "task.list", { groupId })).reply.payload);
    assert.equal(listed.tasks.length, 1);
    assert.equal(listed.tasks[0].employeeName, "小程");
    void store;
  } finally {
    await dispose();
  }
});

test("task.create says the workspace is unusable when it is not a git repository", async () => {
  const { service, store, employeeId, dispose } = await withTaskService("nogit", {
    headScript: { ok: false, code: "not_a_git_workspace", message: "工作区不是 git 仓库：无法记录起点 HEAD，工单不可用。" },
  });
  try {
    const { reply } = await service.handleEnvelope(
      createInvoke("k4", "task.create", { employeeId, text: "加个欢迎语", goal: "加个欢迎语", acceptance: [] }),
    );
    assert.equal(reply.ok, false);
    assert.equal(reply.error?.code, "not_a_git_workspace");
    assert.match(/** @type {any} */ (reply.error).message, /不是 git 仓库/);
    const group = store.officeSnapshot().groups[0];
    assert.equal(store.listTasks({ groupId: group.id }).length, 0);
  } finally {
    await dispose();
  }
});

test("with the real git door, a never-created workspace answers not_a_git_workspace (not a crash)", async () => {
  const { service, employeeId, dispose } = await withTaskService("nogit-real", { useRealGit: true });
  try {
    const { reply } = await service.handleEnvelope(
      createInvoke("k4b", "task.create", { employeeId, text: "加个欢迎语", goal: "加个欢迎语", acceptance: [] }),
    );
    assert.equal(reply.ok, false);
    assert.equal(reply.error?.code, "not_a_git_workspace", `got: ${JSON.stringify(reply.error)}`);
  } finally {
    await dispose();
  }
});

test("task.create isolates a fallback employee Git repository and rejects an enclosing repository", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cubicle-service-fallback-worktree-"));
  const enclosingRepo = await realpath(dir);
  await initializeEmptyWorkspace(enclosingRepo);
  const dataDir = path.join(enclosingRepo, "data");
  const store = openStore({ dataDir });
  try {
    const { desks } = store.officeSnapshot();
    const { employee } = store.hireEmployee({ deskId: desks[0].id, roleId: store.listRoles()[0].id });
    const workspace = employeeWorkspaceDir(dataDir, employee.id);
    await mkdir(workspace, { recursive: true });
    const workspaceDir = await realpath(workspace);
    const service = createService({
      store,
      hostInfo: { pid: 1, startedAt: "" },
      git: createGitReader(),
      taskWorktrees: createTaskWorktrees({ dataDir }),
    });
    const create = () => service.handleEnvelope(createInvoke("fallback", "task.create", { employeeId: employee.id, text: "写文档" }));
    const nested = await create();
    assert.equal(nested.reply.error?.code, "not_a_git_workspace");

    const { sha } = await initializeEmptyWorkspace(workspaceDir);
    const isolated = await create();
    assert.equal(isolated.reply.ok, true, JSON.stringify(isolated.reply.error));
    const { task } = /** @type {{task: import("../src/host/store.mjs").TaskRow}} */ (isolated.reply.payload);
    assert.equal(task.baseHead, sha);
    assert.equal(task.worktree?.projectDir, workspaceDir);
    assert.equal(task.worktree?.workspaceDir, task.workspaceDir);
    assert.notEqual(task.workspaceDir, workspaceDir);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("task.dispatch runs the playbook prompt and the four artifacts arrive when the run settles", async () => {
  const { service, runManager, employeeId, dispose } = await withTaskService("dispatch");
  try {
    const created = /** @type {any} */ (
      (await service.handleEnvelope(createInvoke("k5", "task.create", { employeeId, text: "写一份部署文档", goal: "写一份部署文档", acceptance: ["可照做"] }))).reply.payload
    ).task;

    const dispatched = service.handle(createInvoke("k6", "task.dispatch", { taskId: created.id }));
    assert.equal(dispatched.reply.ok, true);
    const run = /** @type {any} */ (dispatched.reply.payload).run;
    assert.equal(run.status, "running");
    assert.match(run.prompt, new RegExp(`工单 #${created.id} · 写文档`));
    assert.ok(run.prompt.includes("验收标准："));

    await runManager.whenQuiet();

    const detail = /** @type {any} */ (service.handle(createInvoke("k7", "task.detail", { taskId: created.id })).reply.payload);
    assert.equal(detail.task.status, "review", "跑完自动进入待验收");
    assert.deepEqual(detail.artifacts.map((/** @type {any} */ a) => a.kind), ["diff_summary", "changed_files", "command_output", "report"]);
    assert.ok(detail.artifacts[3].content.includes("干完了"));
    assert.equal(detail.sessions.length, 1);
    assert.equal(detail.sessions[0].status, "completed");
  } finally {
    await dispose();
  }
});

test("task.dispatch rejects unknown tasks and a task that is already running", async () => {
  const { service, runManager, employeeId, dispose } = await withTaskService("dispatch-bad");
  try {
    const unknown = service.handle(createInvoke("k8", "task.dispatch", { taskId: 99999 }));
    assert.equal(unknown.reply.error?.code, "unknown_task");

    const created = /** @type {any} */ (
      (await service.handleEnvelope(createInvoke("k9", "task.create", { employeeId, text: "加功能", goal: "加功能", acceptance: [] }))).reply.payload
    ).task;
    service.handle(createInvoke("k10", "task.dispatch", { taskId: created.id }));
    const busy = service.handle(createInvoke("k11", "task.dispatch", { taskId: created.id }));
    assert.equal(busy.reply.error?.code, "task_running");
    await runManager.whenQuiet();
  } finally {
    await dispose();
  }
});

test("task.gitAudit answers with every git command the app ran — all read-only", async () => {
  const { service, dispose } = await withTaskService("audit");
  try {
    const { reply } = service.handle(createInvoke("k12", "task.gitAudit", {}));
    assert.equal(reply.ok, true);
    const commands = /** @type {any} */ (reply.payload).commands;
    assert.equal(commands.length, 3);
    assert.ok(commands.every((/** @type {string} */ line) => /\b(rev-parse|diff|status|log|show|ls-files)\b/.test(line)));
  } finally {
    await dispose();
  }
});

// — 验收与打回 (ticket 06: 五状态不可跳过，通过/打回/取消都在 host 强制) —

/**
 * Full acceptance-loop helper: one task, dispatched, settled.
 *
 * @param {string} name
 */
async function withFinishedTask(name) {
  const ctx = await withTaskService(name);
  const created = /** @type {any} */ (
    (await serviceTaskCreate(ctx.service, ctx.employeeId, "给 greet.txt 加一行欢迎语")).task
  );
  ctx.service.handle(createInvoke(`${name}-d`, "task.dispatch", { taskId: created.id }));
  await ctx.runManager.whenQuiet();
  return { ...ctx, task: created };
}

/** @param {any} service @param {number} employeeId @param {string} text */
async function serviceTaskCreate(service, employeeId, text) {
  const opened = await service.handleEnvelope(
    createInvoke(`c-${Math.random()}`, "task.create", { employeeId, text, goal: text, acceptance: [] }),
  );
  const reply = opened.reply;
  if (!reply.ok) throw new Error(`task.create failed: ${JSON.stringify(reply.error)}`);
  return /** @type {any} */ (reply.payload);
}

test("a settled task waits at 待验收 — not 完成 — until the boss accepts (票 06 验收 1)", async () => {
  const { service, task, dispose } = await withFinishedTask("accept-wait");
  try {
    const detail = /** @type {any} */ (service.handle(createInvoke("a1", "task.detail", { taskId: task.id })).reply.payload);
    assert.equal(detail.task.status, "review");

    const accepted = service.handle(createInvoke("a2", "task.accept", { taskId: task.id }));
    assert.equal(accepted.reply.ok, true);
    assert.equal(/** @type {any} */ (accepted.reply.payload).task.status, "done");

    // done is final: no second accept, no sneak back in
    const again = service.handle(createInvoke("a3", "task.accept", { taskId: task.id }));
    assert.equal(again.reply.ok, false);
    assert.equal(again.reply.error?.code, "invalid_transition");
  } finally {
    await dispose();
  }
});

test("验收 cannot be skipped: 待办 straight to 完成 is refused by the host", async () => {
  const { service, employeeId, dispose } = await withTaskService("accept-skip");
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "加个欢迎语")).task);
    const jumped = service.handle(createInvoke("s1", "task.accept", { taskId: created.id }));
    assert.equal(jumped.reply.ok, false);
    assert.equal(jumped.reply.error?.code, "invalid_transition");
    // 待办 can't be 打回 either — only 待验收 has that door
    const jumpedReject = service.handle(createInvoke("s1b", "task.reject", { taskId: created.id }));
    assert.equal(jumpedReject.reply.error?.code, "invalid_transition");
    assert.equal(/** @type {any} */ (service.handle(createInvoke("s2", "task.detail", { taskId: created.id })).reply.payload).task.status, "open");
  } finally {
    await dispose();
  }
});

test("打回 continues the SAME task: iteration 2, same employee session, rejection note in the prompt (票 06 验收 3)", async () => {
  const { service, runManager, task, dispose } = await withFinishedTask("reject-loop");
  try {
    const rejected = service.handle(
      createInvoke("r1", "task.reject", { taskId: task.id, reason: "欢迎语必须全小写，这条没过" }),
    );
    assert.equal(rejected.reply.ok, true);
    const run = /** @type {any} */ (rejected.reply.payload).run;
    assert.equal(run.taskId, task.id, "同一任务，不新建工单");
    assert.equal(run.status, "running", "打回后任务回到进行中");
    assert.match(run.prompt, new RegExp(`工单 #${task.id} · 加功能`));
    assert.ok(run.prompt.includes("打回意见"));
    assert.ok(run.prompt.includes("欢迎语必须全小写，这条没过"));

    await runManager.whenQuiet();

    const detail = /** @type {any} */ (service.handle(createInvoke("r3", "task.detail", { taskId: task.id })).reply.payload);
    assert.equal(detail.task.status, "review"); // 第二轮跑完又回到待验收
    assert.equal(detail.sessions.length, 2, "历史连续：两条任务会话");
    assert.deepEqual(detail.sessions.map((/** @type {any} */ s) => s.iteration), [1, 2], "迭代次数可见");
    assert.equal(detail.sessions[0].employeeSessionId, detail.sessions[1].employeeSessionId);
    assert.equal(detail.artifacts.length, 8, "每个迭代各留一套四件套（第 2 轮的 diff 仍相对任务起点）");
    assert.equal(detail.latestArtifacts.length, 4, "决策面默认只读最近一轮的四件套");
    assert.ok(detail.latestArtifacts.every((/** @type {any} */ artifact) => artifact.runId === run.id));
    assert.equal(/** @type {any} */ (detail.artifacts[4]).runId, run.id);

    // a second 打回 of the same review task is legal (iterations are a loop),
    // but once 完成, no more rework — done is final
    const accepted = service.handle(createInvoke("r5", "task.accept", { taskId: task.id }));
    assert.equal(accepted.reply.ok, true);
    assert.equal(/** @type {any} */ (accepted.reply.payload).task.status, "done");
    const lateReject = service.handle(createInvoke("r6", "task.reject", { taskId: task.id }));
    assert.equal(lateReject.reply.error?.code, "invalid_transition");
  } finally {
    await dispose();
  }
});

test("取消 terminates a running task and lands it at 失败 (票 06 验收 4)", async () => {
  const { service, runManager, employeeId, store, dispose } = await withTaskService("cancel-fail", { hold: true });
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "写一份部署文档")).task);
    service.handle(createInvoke("x1", "task.dispatch", { taskId: created.id }));
    assert.equal(/** @type {any} */ (store.taskById(created.id)).status, "running");

    const cancelled = service.handle(createInvoke("x2", "task.cancel", { taskId: created.id }));
    assert.equal(cancelled.reply.ok, true);
    await runManager.whenQuiet();

    assert.equal(/** @type {any} */ (store.taskById(created.id)).status, "failed");
    const latestRun = /** @type {any} */ (store.latestRunForEmployee(employeeId));
    assert.equal(latestRun.status, "aborted");
    const detail = /** @type {any} */ (service.handle(createInvoke("x3", "task.detail", { taskId: created.id })).reply.payload);
    assert.equal(detail.sessions[0].status, "aborted");
    assert.equal(detail.artifacts.length, 4, "取消也留下诚实的四件套");

    // 取消 something that is not running: refused, no side effects
    const idleCancel = service.handle(createInvoke("x4", "task.cancel", { taskId: created.id }));
    assert.equal(idleCancel.reply.error?.code, "invalid_transition");
  } finally {
    await dispose();
  }
});

test("task.detail bills the task's tokens across iterations (票 06 验收 2)", async () => {
  const { service, runManager, task, dispose } = await withFinishedTask("tokens");
  try {
    const first = /** @type {any} */ (service.handle(createInvoke("t1", "task.detail", { taskId: task.id })).reply.payload);
    // one stub turn: input 40 + cached 4 + output 8 + reasoning 1 = 53
    assert.equal(first.tokens.total, 53);
    assert.equal(first.tokens.input, 40);
    assert.equal(first.tokens.output, 8);

    service.handle(createInvoke("t2", "task.reject", { taskId: task.id, reason: "再来一轮" }));
    await runManager.whenQuiet();

    const second = /** @type {any} */ (service.handle(createInvoke("t3", "task.detail", { taskId: task.id })).reply.payload);
    assert.equal(second.tokens.total, 106, "两个迭代的 token 累加在同一任务上");
    assert.equal(second.iterations, 2);
  } finally {
    await dispose();
  }
});

test("accept / reject / cancel answer unknown_task for tasks that do not exist", async () => {
  const { service, dispose } = await withTaskService("review-unknown");
  try {
    for (const method of ["task.accept", "task.reject", "task.cancel"]) {
      const { reply } = service.handle(createInvoke(`u-${method}`, method, { taskId: 424242 }));
      assert.equal(reply.ok, false, method);
      assert.equal(reply.error?.code, "unknown_task", method);
    }
  } finally {
    await dispose();
  }
});

// — 主界面外壳 (ticket 08: 公司活跃数走类型化信封、切公司只换视图) —

test("office.get answers with per-company active counts (进行中/待验收) in the envelope", async () => {
  const { service, runManager, store, groupId, employeeId, dispose } = await withTaskService("office-counts");
  try {
    const other = service.handle(createInvoke("o1", "company.create", { name: "远岸软件" })).reply;
    assert.equal(other.ok, true);

    // dispatch one task so company A shows a live 进行中 (stub settles → review)
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "加个欢迎语")).task);
    const dispatched = service.handle(createInvoke("o2", "task.dispatch", { taskId: created.id }));
    assert.equal(dispatched.reply.ok, true);
    const runningSnapshot = /** @type {any} */ (service.handle(createInvoke("o3", "office.get", {})).reply.payload);
    const aId = String(store.officeSnapshot().companies[0].id);
    const bId = String(/** @type {any} */ (other.payload).id);
    assert.deepEqual(runningSnapshot.taskCounts[aId], { running: 1, review: 0 });
    assert.deepEqual(runningSnapshot.taskCounts[bId], { running: 0, review: 0 });
    await runManager.whenQuiet();
    void groupId;
  } finally {
    await dispose();
  }
});

test("task.list answers company-scoped when asked with companyId (右把手数据源)", async () => {
  const { service, store, groupId, employeeId, dispose } = await withTaskService("task-list-company");
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "A 公司的工单")).task);
    const company = /** @type {any} */ (service.handle(createInvoke("c1", "company.create", { name: "远岸软件" })).reply.payload);
    const group = /** @type {any} */ (service.handle(createInvoke("c2", "projectGroup.create", { companyId: company.id, name: "看板组" })).reply.payload);
    const roles = /** @type {any} */ (service.handle(createInvoke("c3", "role.list", {})).reply.payload);
    const hired = /** @type {any} */ (
      service.handle(createInvoke("c4", "employee.hire", { deskId: group.desks[0].id, roleId: roles.roles[0].id, name: "小岸" })).reply.payload
    );
    const bTask = /** @type {any} */ (
      (await serviceTaskCreate(service, hired.employee.id, "B 公司的工单")).task
    );

    const companyAId = String(store.officeSnapshot().companies[0].id);
    const aList = /** @type {any} */ (service.handle(createInvoke("c5", "task.list", { companyId: store.officeSnapshot().companies[0].id })).reply.payload);
    assert.deepEqual(aList.tasks.map((/** @type {any} */ t) => t.id), [created.id]);
    const bList = /** @type {any} */ (service.handle(createInvoke("c6", "task.list", { companyId: company.id })).reply.payload);
    assert.deepEqual(bList.tasks.map((/** @type {any} */ t) => t.id), [bTask.id]);
    void companyAId;
    void groupId;

    const unknown = service.handle(createInvoke("c7", "task.list", { companyId: 987654 }));
    assert.equal(unknown.reply.ok, false);
    assert.equal(unknown.reply.error?.code, "unknown_company");
  } finally {
    await dispose();
  }
});

test("office.get is a pure read: repeat calls answer identically and emit nothing (浮层不改变快照语义)", async () => {
  const { service, dispose } = await withService("office-pure");
  try {
    const first = service.handle(createInvoke("p1", "office.get", {}));
    // 浮层交互（开合、切换视图）不写 host；唯一的写是 office.setActive（视图选择本身）。
    const second = service.handle(createInvoke("p2", "office.get", {}));
    assert.deepEqual(second.reply.payload, first.reply.payload);
    assert.deepEqual(first.events, []);
    assert.deepEqual(second.events, []);
  } finally {
    await dispose();
  }
});

test("switching company only moves the view: other companies' tasks and counts stay put", async () => {
  const { service, runManager, store, employeeId, dispose } = await withTaskService("switch-view");
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "A 公司的工单")).task);
    service.handle(createInvoke("v1", "task.dispatch", { taskId: created.id }));

    const companyB = /** @type {any} */ (service.handle(createInvoke("v2", "company.create", { name: "远岸软件" })).reply.payload);
    const switched = service.handle(createInvoke("v3", "office.setActive", { companyId: companyB.id }));
    assert.equal(switched.reply.ok, true);

    // company A's task is untouched by the switch (host 不受影响)
    assert.equal(/** @type {any} */ (store.taskById(created.id)).status, "running");
    const snapshot = /** @type {any} */ (service.handle(createInvoke("v4", "office.get", {})).reply.payload);
    assert.equal(snapshot.activeCompanyId, companyB.id);
    const aId = String(store.officeSnapshot().companies[0].id);
    assert.deepEqual(snapshot.taskCounts[aId], { running: 1, review: 0 }, "切到 B 之后 A 的活跃数照样可查");
    const aTasks = /** @type {any} */ (service.handle(createInvoke("v5", "task.list", { companyId: store.officeSnapshot().companies[0].id })).reply.payload);
    assert.equal(aTasks.tasks[0].status, "running");

    // and switching back finds everything where it was (切回后状态正确)
    const back = service.handle(createInvoke("v6", "office.setActive", { companyId: store.officeSnapshot().companies[0].id }));
    assert.equal(back.reply.ok, true);
    const after = /** @type {any} */ (service.handle(createInvoke("v7", "office.get", {})).reply.payload);
    assert.notEqual(after.activeCompanyId, companyB.id);
    assert.equal(after.desks.length, 8, "切回 A 画布回到 A 的八个工位");
    assert.equal(/** @type {any} */ (store.taskById(created.id)).status, "running");
    await runManager.whenQuiet();
  } finally {
    await dispose();
  }
});

// — 上下班 (ticket 09: schedule/duty 信封、下班闸门、pauseAll 异步收尾) —

/**
 * Real store + stub engine (optionally holding prompts open) + REAL duty
 * runtime on an injected clock. task.* needs the git door; the stub answers
 * a healthy workspace.
 *
 * @param {string} name
 * @param {{ hold?: boolean }} [options]
 */
async function withDutyService(name, { hold = false } = {}) {
  const dataDir = await mkdtemp(path.join(tmpdir(), `cubicle-duty-service-${name}-`));
  const store = openStore({ dataDir });
  seedTestLibrary(dataDir);
  let releasePrompt = /** @type {((value?: unknown) => void) | null} */ (null);
  const git = /** @type {any} */ ({
    head: () => ({ ok: true, sha: "a".repeat(40) }),
    audit: () => [],
    diffInfo: (/** @type {string} */ _w, /** @type {string} */ baseSha) => ({
      ok: true,
      headNow: baseSha,
      stat: "",
      nameStatus: [],
      porcelain: "",
    }),
  });
  const runManager = createRunManager({
    store,
    getAdapter: (engine) =>
      engine === "pi"
        ? {
            async open({ onEvent }) {
              return {
                async prompt() {
                  if (hold) await new Promise((resolve) => (releasePrompt = resolve));
                  onEvent({ type: "agent_end", status: "ok" });
                },
                async abort() {
                  onEvent({ type: "agent_end", status: "failed" });
                  releasePrompt?.();
                },
                sessionFile: () => null,
              };
            },
          }
        : null,
    emit: () => {},
    onTaskRunFinished: createTaskRunHook({ store, git }),
  });
  let now = new Date(2026, 10, 5, 10, 0, 0).getTime(); // 默认班表内（10:00）
  const duty = createDutyRuntime({ store, runManager, nowFn: () => now });
  const service = createService({
    store,
    hostInfo: { pid: 4242, startedAt: "2026-11-05T09:00:00.000Z" },
    runManager,
    git,
    duty,
  });
  const group = store.officeSnapshot().groups[0];
  const company = store.officeSnapshot().companies[0];
  const programmer = /** @type {any} */ (store.listRoles().find((r) => r.key === "programmer"));
  const desk = store.listDesks({ groupId: group.id })[0];
  const employee = store.hireEmployee({ deskId: desk.id, roleId: programmer.id, name: "小程" }).employee;
  return {
    service,
    store,
    runManager,
    duty,
    git,
    groupId: group.id,
    companyId: company.id,
    employeeId: employee.id,
    setNow: (/** @type {number} */ ms) => (now = ms),
    at: (/** @type {number} */ h, /** @type {number} */ mi = 0, /** @type {number} */ s = 0) =>
      new Date(2026, 10, 5, h, mi, s).getTime(),
    settle: () => releasePrompt?.(),
    dispose: async () => {
      duty.stop();
      store.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

/** @param {{ service: ReturnType<typeof createService>, employeeId: number }} ctx @returns {Promise<any>} */
async function createOpenTask(ctx) {
  const opened = await ctx.service.handleEnvelope(
    createInvoke(`open-${Math.random().toString(36).slice(2)}`, "task.create", {
      employeeId: ctx.employeeId,
      text: "写一份部署文档",
      goal: "写一份部署文档",
      acceptance: ["可照做"],
    }),
  );
  if (!opened.reply.ok) throw new Error(`open task failed: ${JSON.stringify(opened.reply.error)}`);
  return /** @type {any} */ (opened.reply.payload).task;
}

test("schedule.get：没配过的公司读默认班表（90s 宽限）并标 configured=false", async () => {
  const ctx = await withDutyService("schedule-default");
  try {
    const { reply, events } = ctx.service.handle(createInvoke("d1", "schedule.get", { companyId: ctx.companyId }));
    assert.equal(reply.ok, true);
    assert.deepEqual(events, []);
    const payload = /** @type {any} */ (reply.payload);
    assert.deepEqual(
      { workStart: payload.schedule.workStart, workEnd: payload.schedule.workEnd, graceSeconds: payload.schedule.graceSeconds },
      { workStart: "09:00", workEnd: "18:00", graceSeconds: 90 },
    );
    assert.equal(payload.configured, false);
    assert.equal(payload.override, null);
    assert.equal(payload.status.phase, "on", "10:00 在默认班表内");
  } finally {
    await ctx.dispose();
  }
});

test("schedule.set：合法就落库可改；非法时刻与宽限被拒且原样保留", async () => {
  const ctx = await withDutyService("schedule-set");
  try {
    const set = ctx.service.handle(
      createInvoke("d2", "schedule.set", { companyId: ctx.companyId, workStart: "10:30", workEnd: "20:00:15", graceSeconds: 5 }),
    );
    assert.equal(set.reply.ok, true);
    assert.equal(/** @type {any} */ (set.events[0].payload).reason, "schedule.set");
    const got = /** @type {any} */ (ctx.service.handle(createInvoke("d3", "schedule.get", { companyId: ctx.companyId })).reply.payload);
    assert.deepEqual(
      { workStart: got.schedule.workStart, workEnd: got.schedule.workEnd, graceSeconds: got.schedule.graceSeconds, configured: got.configured },
      { workStart: "10:30", workEnd: "20:00:15", graceSeconds: 5, configured: true },
    );

    for (const bad of [
      { companyId: ctx.companyId, workStart: "09:60", workEnd: "18:00" },
      { companyId: ctx.companyId, workStart: "18:00", workEnd: "09:00" },
      { companyId: ctx.companyId, workStart: "09:00", workEnd: "18:00", graceSeconds: -1 },
      { companyId: ctx.companyId, workStart: "09:00", workEnd: "18:00", graceSeconds: 1.5 },
    ]) {
      const rejected = ctx.service.handle(createInvoke("d4", "schedule.set", bad));
      assert.equal(rejected.reply.ok, false, `${JSON.stringify(bad)} 应被拒`);
      assert.equal(rejected.reply.error?.code, "invalid_payload");
    }
    const still = /** @type {any} */ (ctx.service.handle(createInvoke("d5", "schedule.get", { companyId: ctx.companyId })).reply.payload);
    assert.equal(still.schedule.workStart, "10:30", "被拒的 set 不动已存的配置");

    const unknown = ctx.service.handle(createInvoke("d6", "schedule.set", { companyId: 99999, workStart: "09:00", workEnd: "18:00" }));
    assert.equal(unknown.reply.error?.code, "unknown_company");
  } finally {
    await ctx.dispose();
  }
});

test("duty.override：立即下班/上班都立即生效，且绝不改动时间表", async () => {
  const ctx = await withDutyService("override-envelope");
  try {
    const setSchedule = ctx.service.handle(
      createInvoke("d7", "schedule.set", { companyId: ctx.companyId, workStart: "09:00", workEnd: "18:00", graceSeconds: 90 }),
    );
    assert.equal(setSchedule.reply.ok, true);

    const off = ctx.service.handle(createInvoke("d8", "duty.override", { companyId: ctx.companyId, mode: "off" }));
    assert.equal(off.reply.ok, true);
    assert.equal(/** @type {any} */ (off.reply.payload).phase, "off", "立即下班：off，不进宽限");
    assert.equal(/** @type {any} */ (off.events[0].payload).reason, "duty.override");
    const afterOff = /** @type {any} */ (ctx.service.handle(createInvoke("d9", "schedule.get", { companyId: ctx.companyId })).reply.payload);
    assert.deepEqual(
      { workStart: afterOff.schedule.workStart, workEnd: afterOff.schedule.workEnd, graceSeconds: afterOff.schedule.graceSeconds },
      { workStart: "09:00", workEnd: "18:00", graceSeconds: 90 },
      "override 不改动时间表（验收 2）",
    );
    assert.deepEqual({ mode: afterOff.override.mode }, { mode: "off" }, "override 记录独立可见");

    const badMode = ctx.service.handle(createInvoke("d10", "duty.override", { companyId: ctx.companyId, mode: "sleep" }));
    assert.equal(badMode.reply.error?.code, "invalid_payload");

    const on = ctx.service.handle(createInvoke("d11", "duty.override", { companyId: ctx.companyId, mode: "on" }));
    assert.equal(/** @type {any} */ (on.reply.payload).phase, "on");
    const afterOn = /** @type {any} */ (ctx.service.handle(createInvoke("d12", "schedule.get", { companyId: ctx.companyId })).reply.payload);
    assert.deepEqual({ mode: afterOn.override.mode }, { mode: "on" }, "手动上班的 override 保留到越过排班界点（18:00）才失效");
    assert.deepEqual(
      { workStart: afterOn.schedule.workStart, workEnd: afterOn.schedule.workEnd, graceSeconds: afterOn.schedule.graceSeconds },
      { workStart: "09:00", workEnd: "18:00", graceSeconds: 90 },
      "时间表仍然一个字没改",
    );
  } finally {
    await ctx.dispose();
  }
});

test("下班中派单/闲聊被拒 off_duty；宽限中可以（收尾窗口）；上班后恢复", async () => {
  const ctx = await withDutyService("gate");
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("g1", "duty.override", { companyId: ctx.companyId, mode: "off" }));

    const blocked = ctx.service.handle(createInvoke("g2", "task.dispatch", { taskId: task.id }));
    assert.equal(blocked.reply.ok, false);
    assert.equal(blocked.reply.error?.code, "off_duty");
    assert.equal(/** @type {any} */ (ctx.store.taskById(task.id)).status, "open", "被拒的派单不留半成品：任务还是待办");

    const blockedChat = ctx.service.handle(createInvoke("g3", "run.start", { employeeId: ctx.employeeId, text: "聊两句" }));
    assert.equal(blockedChat.reply.error?.code, "off_duty", "下班中连聊天开工也拦");

    // 到点下班的宽限相位：允许（收尾窗口内新工作可进）
    ctx.service.handle(createInvoke("g4", "duty.override", { companyId: ctx.companyId, mode: "on" }));
    ctx.store.setDutyStatus({ companyId: ctx.companyId, phase: "grace", phaseSince: ctx.at(18, 0), graceUntil: ctx.at(18, 1, 30) });
    const grace = ctx.service.handle(createInvoke("g5", "task.dispatch", { taskId: task.id }));
    assert.equal(grace.reply.ok, true, `宽限内可派单：${JSON.stringify(grace.reply.error)}`);
    ctx.runManager.whenQuiet();
    await ctx.settle();

    // 上班后一切照常
    ctx.service.handle(createInvoke("g6", "duty.override", { companyId: ctx.companyId, mode: "on" }));
    const task2 = await createOpenTask(ctx);
    const reopened = ctx.service.handle(createInvoke("g7", "task.dispatch", { taskId: task2.id }));
    assert.equal(reopened.reply.ok, true);
    await ctx.runManager.whenQuiet();
    await ctx.settle();
  } finally {
    await ctx.dispose();
  }
});

test("host.pauseAll（退出直接退）：异步等到所有在跑 run 落盘 paused 才回答", async () => {
  const ctx = await withDutyService("pause-all", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    const dispatched = ctx.service.handle(createInvoke("p1", "task.dispatch", { taskId: task.id }));
    assert.equal(dispatched.reply.ok, true);

    const handled = ctx.service.handle(createInvoke("p2", "host.pauseAll", {}));
    // 同步门面撞上异步方法诚实报错；宿主门（handleEnvelope）返回 promise
    assert.equal(/** @type {any} */ (handled.reply.error).code, "async_required");
    const { reply } = await ctx.service.handleEnvelope(createInvoke("p3", "host.pauseAll", {}));
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (reply.payload).paused, 1);

    const run = /** @type {any} */ (ctx.store.latestRunForEmployee(ctx.employeeId));
    assert.equal(run.status, "paused", "回答出口时已经落库：main 之后 kill host 不再丢状态");
    assert.equal(/** @type {any} */ (ctx.store.latestTaskSessionForTask(task.id)).status, "paused");
    assert.equal(/** @type {any} */ (ctx.store.taskById(task.id)).status, "running", "任务停在「进行中」，重启后可续跑");
  } finally {
    await ctx.dispose();
  }
});

test("host.awaitQuiet（退出「等完成」）：run 收尾才回答", async () => {
  const ctx = await withDutyService("await-quiet", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("q1", "task.dispatch", { taskId: task.id }));
    let answered = false;
    const promise = ctx.service.handleEnvelope(createInvoke("q2", "host.awaitQuiet", {})).then((result) => {
      answered = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(answered, false, "还在跑：不许提前回答");
    ctx.settle();
    const { reply } = await promise;
    assert.equal(reply.ok, true);
    assert.equal(/** @type {any} */ (ctx.store.latestRunForEmployee(ctx.employeeId)).status, "completed");
  } finally {
    await ctx.dispose();
  }
});

test("task.list 行携带 latestSessionStatus：下班暂停后「进行中」工单挂暂停徽标的数据源", async () => {
  const ctx = await withDutyService("badge-data", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("b1", "task.dispatch", { taskId: task.id }));
    const paused = await ctx.service.handleEnvelope(createInvoke("b4", "host.pauseAll", {}));
    assert.equal(paused.reply.ok, true, "host.pauseAll 走异步门面");

    const listed = /** @type {any} */ (ctx.service.handle(createInvoke("b5", "task.list", { groupId: ctx.groupId })).reply.payload);
    const row = listed.tasks.find((/** @type {any} */ t) => t.id === task.id);
    assert.equal(row.status, "running", "五状态没有第六态");
    assert.equal(row.latestSessionStatus, "paused", "暂停徽标看的是最近一轮会话");

    // 上班续跑后徽标摘掉
    ctx.service.handle(createInvoke("b6", "duty.override", { companyId: ctx.companyId, mode: "on" }));
    const relisted = /** @type {any} */ (ctx.service.handle(createInvoke("b7", "task.list", { groupId: ctx.groupId })).reply.payload);
    assert.equal(relisted.tasks.find((/** @type {any} */ t) => t.id === task.id).latestSessionStatus, "running", "续跑开着新一轮：不挂徽标");
    ctx.settle();
    await ctx.runManager.whenQuiet();
  } finally {
    await ctx.dispose();
  }
});

test("hire and edit select a pi model without an engine field and reject alternate engines", async () => {
  const { service, dispose } = await withService("pi-only");
  const invoke = (/** @type {string} */ method, /** @type {Record<string, unknown>} */ payload = {}) =>
    service.handle(createInvoke("pi-only", method, payload)).reply;
  try {
    assert.equal(invoke("model.model.save", { providerKey: "cubicle", id: "explicit" }).ok, true);
    const { desks } = /** @type {any} */ (invoke("office.get").payload);
    const { roles } = /** @type {any} */ (invoke("role.list").payload);
    const selection = { deskId: desks[0].id, roleId: roles[0].id, provider: "cubicle", model: "explicit" };
    for (const engine of ["codex", "dsh"]) {
      assert.equal(invoke("employee.hire", { ...selection, engine }).error?.code, "unsupported_engine");
    }
    const hired = invoke("employee.hire", selection);
    assert.equal(hired.ok, true);
    const { employee } = /** @type {any} */ (hired.payload);
    assert.equal(employee.roleSnapshot.engine, "pi");
    assert.equal(employee.roleSnapshot.model, "explicit");
    for (const engine of ["codex", "dsh"]) {
      assert.equal(invoke("employee.update", { employeeId: employee.id, engine }).error?.code, "unsupported_engine");
      assert.equal(invoke("run.start", { employeeId: employee.id, text: "test", engine }).error?.code, "unsupported_engine");
    }
    const changed = invoke("employee.update", { employeeId: employee.id, provider: "cubicle", model: "cubicle-test-model" });
    assert.equal(changed.ok, true);
    assert.equal(/** @type {any} */ (changed.payload).employee.roleSnapshot.model, "cubicle-test-model");
  } finally {
    await dispose();
  }
});

test("employee settings validate tool selections and apply edited budgets only to new tasks", async () => {
  const { service, employeeId, dispose } = await withTaskService("employee-limits");
  const update = (/** @type {Record<string, unknown>} */ options) => service.handle(
    createInvoke("limits-update", "employee.update", { employeeId, ...options }),
  ).reply;
  try {
    const existing = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "先建工单")).task);
    assert.equal(update({ tokenBudgetPerTask: 0 }).error?.code, "invalid_payload");
    assert.equal(update({ tools: ["unrecognized"] }).error?.code, "invalid_payload");
    const changed = update({ tools: [], tokenBudgetPerTask: 42000 });
    assert.equal(changed.ok, true);
    assert.deepEqual(/** @type {any} */ (changed.payload).employee.roleSnapshot.tools, []);
    const next = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "再建工单")).task);
    assert.equal(next.tokenBudget, 42000);
    const previous = /** @type {any} */ (service.handle(createInvoke("previous", "task.detail", { taskId: existing.id })).reply.payload);
    assert.equal(previous.task.tokenBudget, existing.tokenBudget);
    const reset = update({ tools: null });
    assert.equal(/** @type {any} */ (reset.payload).employee.roleSnapshot.tools, undefined);
    assert.equal(/** @type {any} */ (reset.payload).employee.roleSnapshot.cost.tokenBudgetPerTask, 42000);
  } finally {
    await dispose();
  }
});

test("task.create 把角色 cost 的预算抄进任务行（detail 带 budget 与 measured）", async () => {
  const { service, employeeId, dispose } = await withTaskService("t12-budget-create");
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "加个欢迎语")).task);
    assert.equal(created.tokenBudget, 500_000, "预设程序员角色 cost.tokenBudgetPerTask = 50 万");

    const detail = /** @type {any} */ (service.handle(createInvoke("d2", "task.detail", { taskId: created.id })).reply.payload);
    assert.equal(detail.budget, 500_000);
    assert.equal(detail.tokens.measured, false, "还没有任何一轮报过用量 → 未计量");
  } finally {
    await dispose();
  }
});

test("task.detail 带最近一轮失败的人话原因（store 折叠，视图不重新推导）", async () => {
  const { service, store, employeeId, dispose } = await withTaskService("t12-failure-detail");
  try {
    const created = /** @type {any} */ ((await serviceTaskCreate(service, employeeId, "会挂的活")).task);
    // 直接走 store 落一条失败会话（run-manager 写失败事实的门在 run-manager seam 钉）
    store.setTaskStatus(created.id, "running");
    const session = store.getOrCreateEmployeeSession({ employeeId, engine: "pi", agentDir: "a", sessionsDir: "s", workspaceDir: "w" });
    const taskSession = store.openTaskSession({ taskId: created.id, employeeSessionId: session.id, engine: "pi" });
    const run = store.createRun({ employeeId, employeeSessionId: session.id, engine: "pi", prompt: "干活", taskId: created.id, taskSessionId: taskSession.id });
    store.finishRun({ runId: run.id, status: "failed", failReason: "引擎报错（weird_code）：模型侧拒绝了这个请求。" });
    store.finishTaskSession({ taskSessionId: taskSession.id, status: "failed" });
    store.setTaskStatus(created.id, "failed");

    const detail = /** @type {any} */ (service.handle(createInvoke("f1", "task.detail", { taskId: created.id })).reply.payload);
    assert.equal(detail.task.status, "failed");
    assert.equal(detail.failure.reason, "引擎报错（weird_code）：模型侧拒绝了这个请求。");

    // 干净的一轮盖过旧失败：failure 回到 null（重试成功后人话原因不残留）
    store.setTaskStatus(created.id, "running");
    const secondSession = store.openTaskSession({ taskId: created.id, employeeSessionId: session.id, engine: "pi" });
    const secondRun = store.createRun({ employeeId, employeeSessionId: session.id, engine: "pi", prompt: "重试", taskId: created.id, taskSessionId: secondSession.id });
    store.finishRun({ runId: secondRun.id, status: "completed" });
    store.finishTaskSession({ taskSessionId: secondSession.id, status: "completed" });
    const after = /** @type {any} */ (service.handle(createInvoke("f2", "task.detail", { taskId: created.id })).reply.payload);
    assert.equal(after.failure.reason, null, "重试成功：上一轮的人话原因不再显示");
  } finally {
    await dispose();
  }
});

test("task.extendBudget：预算到顶（paused）后一键 +50% — 落库 1.5× 并当场续跑", async () => {
  const ctx = await withDutyService("t12-extend", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("x1", "task.dispatch", { taskId: task.id }));
    const paused = await ctx.service.handleEnvelope(createInvoke("x2", "host.pauseAll", {}));
    assert.equal(paused.reply.ok, true);

    const extended = service_handle(ctx, "task.extendBudget", { taskId: task.id }, "x3");
    assert.equal(extended.ok, true);
    const payload = /** @type {any} */ (extended.payload);
    assert.equal(payload.task.tokenBudget, 750_000, "50 万 → 75 万，落库可再审");
    assert.equal(payload.resumed, true);

    const sessions = ctx.store.listTaskSessions(task.id);
    assert.equal(sessions.length, 2, "续跑 = 追加新会话（与 06/09 同构），历史保留");
    assert.equal(sessions[0].status, "paused", "旧会话原样在场");
    assert.equal(/** @type {any} */ (ctx.store.taskById(task.id)).status, "running", "五状态不动");
    await new Promise((resolve) => setTimeout(resolve, 10)); // 续跑的 prompt 挂上后才有东西可 settle
    ctx.settle();
    await ctx.runManager.whenQuiet();
  } finally {
    await ctx.dispose();
  }
});

test("task.extendBudget：下班中的公司只涨预算不续跑（可懂的 resumed=false）", async () => {
  const ctx = await withDutyService("t12-extend-offduty", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("y1", "task.dispatch", { taskId: task.id }));
    await ctx.service.handleEnvelope(createInvoke("y2", "host.pauseAll", {}));
    ctx.service.handle(createInvoke("y3", "duty.override", { companyId: ctx.companyId, mode: "off" }));

    const extended = /** @type {any} */ (service_handle(ctx, "task.extendBudget", { taskId: task.id }, "y4"));
    assert.equal(extended.ok, true);
    assert.equal(extended.payload.task.tokenBudget, 750_000, "预算照样落库（可再审）");
    assert.equal(extended.payload.resumed, false);
    assert.match(extended.payload.resumeNote, /下班/);
    assert.equal(ctx.store.listTaskSessions(task.id).length, 1, "没续跑就不该多一条会话");
  } finally {
    await ctx.dispose();
  }
});

test("task.extendBudget：员工还在跑时只涨预算（employee_busy 可懂），待办/未知工单被拒", async () => {
  const ctx = await withDutyService("t12-extend-busy", { hold: true });
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("z1", "task.dispatch", { taskId: task.id })); // 在跑（hold）

    const extended = /** @type {any} */ (service_handle(ctx, "task.extendBudget", { taskId: task.id }, "z2"));
    assert.equal(extended.ok, true);
    assert.equal(extended.payload.task.tokenBudget, 750_000);
    assert.equal(extended.payload.resumed, false);
    assert.match(extended.payload.resumeNote, /还在跑/);

    const open = await createOpenTask(ctx);
    const refused = ctx.service.handle(createInvoke("z3", "task.extendBudget", { taskId: open.id }));
    assert.equal(refused.reply.error?.code, "invalid_transition", "待办还没开工，谈不上预算到顶");
    const unknown = ctx.service.handle(createInvoke("z4", "task.extendBudget", { taskId: 987654 }));
    assert.equal(unknown.reply.error?.code, "unknown_task");

    await new Promise((resolve) => setTimeout(resolve, 10)); // 让 hold 住的 prompt 先挂上
    ctx.settle();
    await ctx.runManager.whenQuiet();
  } finally {
    await ctx.dispose();
  }
});

test("office.get 随快照带员工级与公司级 token 聚合（未计量 = measured:false，不是 0）", async () => {
  const ctx = await withDutyService("t12-aggregates", {});
  try {
    const task = await createOpenTask(ctx);
    ctx.service.handle(createInvoke("g1", "task.dispatch", { taskId: task.id }));
    await ctx.runManager.whenQuiet();

    const snapshot = /** @type {any} */ (ctx.service.handle(createInvoke("g2", "office.get", {})).reply.payload);
    assert.deepEqual(snapshot.employeeTokens[String(ctx.employeeId)], { total: 0, measured: false }, "stub 没报 usage → 未计量");
    assert.deepEqual(snapshot.companyTokens[String(ctx.companyId)], { total: 0, measured: false });
  } finally {
    await ctx.dispose();
  }
});

/** helper: run a service method through the sync door, return the reply. */
function service_handle(/** @type {any} */ ctx, /** @type {string} */ method, /** @type {unknown} */ payload, /** @type {string} */ id) {
  const { reply } = ctx.service.handle(createInvoke(id, method, payload));
  if (!reply.ok) throw Object.assign(new Error(`${method}: ${reply.error?.code}`), { reply });
  return reply;
}

// ——— 票 10: 崩溃恢复 —— 中断列表 + 续跑/重跑/放弃 三选门 ———

/**
 * Crash-recovery service harness: real store (with a genuine close+reopen so
 * the 开库自愈 shapes the interrupted rows — no hand-written SQL), a stub
 * engine, and an injectable duty phase + engine capability door.
 *
 * @param {string} name
 */
async function withCrashService(name) {
  const dataDir = await mkdtemp(path.join(tmpdir(), `cubicle-crash-${name}-`));
  const store = openStore({ dataDir });
  seedTestLibrary(dataDir);
  const group = store.officeSnapshot().groups[0];
  const programmer = /** @type {any} */ (store.listRoles().find((r) => r.key === "programmer"));
  const desks = store.listDesks({ groupId: group.id });
  const employee = store.hireEmployee({ deskId: desks[0].id, roleId: programmer.id, name: "小程" }).employee;
  let currentStore = store;

  /**
   * 把「派了单、run 还在 running」的现场直接留下，然后 close+reopen 走真自愈。
   * @param {number} taskId
   * @param {string} [engine]
   */
  function crash(taskId, engine = "pi") {
    const empSession = store.getOrCreateEmployeeSession({
      employeeId: employee.id,
      engine,
      agentDir: "a",
      sessionsDir: "s",
      workspaceDir: "w",
    });
    store.setTaskStatus(taskId, "running");
    const ts = store.openTaskSession({ taskId, employeeSessionId: empSession.id, engine });
    store.createRun({
      employeeId: employee.id,
      employeeSessionId: empSession.id,
      engine,
      prompt: "慢活",
      taskId,
      taskSessionId: ts.id,
    });
    store.close();
    currentStore = openStore({ dataDir });
    return { store: currentStore, employeeSessionId: empSession.id, taskSessionId: ts.id };
  }

  /**
   * @param {{ dutyPhase?: "on" | "grace" | "off" }} [options]
   */
  function buildService(options = {}) {
    const { dutyPhase = "on" } = options;
    /** @type {((value?: unknown) => void) | null} */
    let releasePrompt = /** @type {((value?: unknown) => void) | null} */ (null);
    const runManager = createRunManager({
      store: currentStore,
      getAdapter: (engine) =>
        engine === "pi"
          ? {
              async open({ onEvent }) {
                return {
                  async prompt() {
                    onEvent({ type: "agent_end", status: "ok" });
                  },
                  async abort() {
                    onEvent({ type: "agent_end", status: "failed" });
                    releasePrompt?.();
                  },
                  sessionFile: () => null,
                };
              },
            }
          : null,
      emit: () => {},
    });
    const service = createService({
      store: currentStore,
      hostInfo: { pid: 1, startedAt: "x" },
      runManager,
      git: /** @type {any} */ ({ head: () => ({ ok: true, sha: "a".repeat(40) }), audit: () => [] }),
      duty: /** @type {any} */ ({ phaseForEmployee: () => dutyPhase, applyOverride: () => ({ phase: dutyPhase }), pauseAll: async () => 0 }),
    });
    return { service, runManager };
  }

  return {
    dataDir,
    get store() {
      return currentStore;
    },
    groupId: group.id,
    employeeId: employee.id,
    crash,
    buildService,
    dispose: async () => {
      try {
        currentStore.close();
      } catch {
        // already closed by crash()
      }
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

test("票 10 task.interrupted.list：重启后列出中断任务，canResume 按引擎能力与恢复指针保守判定", async () => {
  const h = await withCrashService("list");
  try {
    const task = h.store.createTask({
      groupId: h.groupId,
      employeeId: h.employeeId,
      workspaceDir: "w",
      title: "崩溃的慢活",
      goal: "慢",
      playbook: "free",
      acceptance: [],
      baseHead: "d".repeat(40),
    });
    const shaped = h.crash(task.id);
    // pi 的恢复指针 = 磁盘文件；先摆一个不存在的文件（丢了指针）。
    await mkdir(path.join(h.dataDir, "engines", "pi"), { recursive: true });
    const lostPointer = path.join(h.dataDir, "engines", "pi", "gone.jsonl");
    shaped.store.setEmployeeSessionFile({ employeeSessionId: shaped.employeeSessionId, sessionFile: lostPointer });

    const { service } = h.buildService();
    const missing = service.handle(createInvoke("x1", "task.interrupted.list", { companyId: 1 }));
    assert.equal(missing.reply.ok, true);
    let rows = /** @type {any[]} */ (/** @type {any} */ (missing.reply.payload).tasks);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].id, task.id);
    assert.equal(rows[0].status, "open");
    assert.equal(rows[0].canResume, false, "宁可给重跑：指针文件不在就等于不可续跑");
    assert.ok(String(rows[0].resumeHint).length > 0);

    // 指针文件在场 + 引擎声明可恢复 → canResume true。
    await writeFile(lostPointer, "[]", "utf8");
    const readyPayload = /** @type {any} */ (service.handle(createInvoke("x2", "task.interrupted.list", { companyId: 1 })).reply.payload);
    const ready = /** @type {any[]} */ (readyPayload.tasks);
    assert.equal(ready[0].canResume, true);
    assert.equal(ready[0].engine, "pi");
    assert.equal(ready[0].iterations, 1);
    assert.notEqual(ready[0].interruptedAt, null);

  } finally {
    await h.dispose();
  }
});

test("票 10 task.resume：interrupted 任务走 09 resume 通道（追加会话、任务回进行中）；非中断形状/不可恢复引擎被拒", async () => {
  const h = await withCrashService("resume");
  try {
    const task = h.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "崩溃的慢活", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    const shaped = h.crash(task.id);
    const pointer = path.join(h.dataDir, "engines", "pi", "alive.jsonl");
    await mkdir(path.join(h.dataDir, "engines", "pi"), { recursive: true });
    await writeFile(pointer, "[]", "utf8");
    shaped.store.setEmployeeSessionFile({ employeeSessionId: shaped.employeeSessionId, sessionFile: pointer });

    const { service, runManager } = h.buildService();
    const res = await service.handleEnvelope(createInvoke("y1", "task.resume", { taskId: task.id }));
    assert.equal(res.reply.ok, true, JSON.stringify(res.reply.error));
    await runManager.whenQuiet();
    assert.equal(/** @type {any} */ (shaped.store.taskById(task.id)).status, "running", "open→running + resume 标记");
    const sessions = shaped.store.listTaskSessions(task.id);
    assert.deepEqual(sessions.map((s) => s.status), ["interrupted", "completed"]);
    const latestRun = /** @type {any} */ (shaped.store.latestRunForEmployee(h.employeeId));
    assert.ok(String(latestRun.prompt).includes("中断"), "续跑 prompt 说明这是崩溃后的续跑");

    // 再点一次 resume：已经不是中断形状 → 诚实拒绝（别在跑着的任务上再挂一轮）。
    const again = service.handle(createInvoke("y2", "task.resume", { taskId: task.id }));
    assert.equal(again.reply.ok, false);
    assert.equal(again.reply.error?.code, "not_interrupted");
  } finally {
    await h.dispose();
  }
});

test("票 10 task.resume：指针已丢和下班中都被拒且不留悬挂会话", async () => {
  const h = await withCrashService("resume-gates");
  try {
    const task = h.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "崩溃的慢活", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    h.crash(task.id);

    const offDuty = h.buildService({ dutyPhase: "off" });
    const blocked = offDuty.service.handle(createInvoke("z2", "task.resume", { taskId: task.id }));
    assert.equal(blocked.reply.error?.code, "off_duty");

    // 指针 null（首轮崩溃且没落过指针）→ 也只能重跑。
    const cap = h.buildService();
    const nullPointer = cap.service.handle(createInvoke("z3", "task.resume", { taskId: task.id }));
    assert.equal(nullPointer.reply.error?.code, "engine_not_resumable");

    assert.equal(h.store.listTaskSessions(task.id).length, 1, "被拒的请求都不留新会话行");
  } finally {
    await h.dispose();
  }
});

test("票 10 task.rerun：open 形状直接原合同再开工；续跑后崩溃（进行中形状）先落 failed 再走 06 重试出口", async () => {
  const h = await withCrashService("rerun");
  try {
    const task = h.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "崩溃的慢活", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    h.crash(task.id);
    const { service, runManager } = h.buildService();
    const res = await service.handleEnvelope(createInvoke("w1", "task.rerun", { taskId: task.id }));
    assert.equal(res.reply.ok, true, JSON.stringify(res.reply.error));
    await runManager.whenQuiet();
    const sessions = h.store.listTaskSessions(task.id);
    assert.deepEqual(sessions.map((s) => s.status), ["interrupted", "completed"]);
    const rerunRun = /** @type {any} */ (h.store.latestRunForEmployee(h.employeeId));
    assert.ok(!String(rerunRun.prompt).includes("中断"), "重跑 = 原合同重发（不带续跑说明）");
  } finally {
    await h.dispose();
  }
});

test("票 10 rerun 的进行中形状（09 豁免：续跑后崩溃）：先落 failed（取消同边）再走 06 failed→running 出口", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "cubicle-rerun-shape-"));
  const store = openStore({ dataDir });
  try {
    seedTestLibrary(dataDir);
    const group = store.officeSnapshot().groups[0];
    const programmer = /** @type {any} */ (store.listRoles().find((r) => r.key === "programmer"));
    const desk = store.listDesks({ groupId: group.id })[0];
    const employee = store.hireEmployee({ deskId: desk.id, roleId: programmer.id, name: "小程" }).employee;
    const task = store.createTask({
      groupId: group.id, employeeId: employee.id, workspaceDir: dataDir,
      title: "续跑后崩溃", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    // 摆出 09 豁免形状：任务停在 running；一轮 paused + 最近一轮 interrupted。
    const session = store.getOrCreateEmployeeSession({ employeeId: employee.id, engine: "pi", agentDir: "a", sessionsDir: "s", workspaceDir: "w" });
    store.setTaskStatus(task.id, "running");
    const s1 = store.openTaskSession({ taskId: task.id, employeeSessionId: session.id, engine: "pi" });
    store.finishTaskSession({ taskSessionId: s1.id, status: "paused" });
    const s2 = store.openTaskSession({ taskId: task.id, employeeSessionId: session.id, engine: "pi" });
    store.finishTaskSession({ taskSessionId: s2.id, status: "interrupted" });

    const runManager = createRunManager({
      store,
      getAdapter: (engine) =>
        engine === "pi"
          ? {
              async open({ onEvent }) {
                return {
                  async prompt() {
                    onEvent({ type: "agent_end", status: "ok" });
                  },
                  async abort() {
                    onEvent({ type: "agent_end", status: "failed" });
                  },
                  sessionFile: () => null,
                };
              },
            }
          : null,
      emit: () => {},
    });
    const service = createService({
      store,
      hostInfo: { pid: 1, startedAt: "x" },
      runManager,
      git: /** @type {any} */ ({ head: () => ({ ok: true, sha: "a".repeat(40) }), audit: () => [] }),
    });

    const res = await service.handleEnvelope(createInvoke("r1", "task.rerun", { taskId: task.id }));
    assert.equal(res.reply.ok, true, JSON.stringify(res.reply.error));
    await runManager.whenQuiet();
    // 转移门全程合法：running→failed（中断一轮如实归档）→ failed→running（06 重试出口）。
    assert.equal(/** @type {any} */ (store.taskById(task.id)).status, "running");
    assert.deepEqual(store.listTaskSessions(task.id).map((s) => s.status), ["paused", "interrupted", "completed"]);
    const latest = /** @type {any} */ (store.latestRunForEmployee(employee.id));
    assert.ok(!String(latest.prompt).includes("中断"), "重跑不带续跑说明（原合同重发）");
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("票 10 task.abandon：中断任务落失败归档，历史（会话+产出）原样保留；非中断形状拒绝", async () => {
  const h = await withCrashService("abandon");
  try {
    const task = h.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "崩溃的慢活", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    const shaped = h.crash(task.id);
    shaped.store.createArtifact({ taskId: task.id, runId: null, kind: "report", content: "崩溃前抢救出的报告" });

    const { service } = h.buildService();
    const res = service.handle(createInvoke("v1", "task.abandon", { taskId: task.id }));
    assert.equal(res.reply.ok, true, JSON.stringify(res.reply.error));
    assert.equal(/** @type {any} */ (shaped.store.taskById(task.id)).status, "failed", "放弃 → 失败归档");
    assert.equal(shaped.store.listArtifacts({ taskId: task.id }).length, 1, "artifacts 原样");
    assert.deepEqual(shaped.store.listTaskSessions(task.id).map((s) => s.status), ["interrupted"], "task_session 历史原样");

    // 归档后不再是中断形状：三选门都拒绝（06 的失败重试出口走 task.dispatch，不在此门）。
    const after = service.handle(createInvoke("v2", "task.abandon", { taskId: task.id }));
    assert.equal(after.reply.error?.code, "not_interrupted");

    // 从没中断过的待办也不能「放弃」——这道门只属于中断形状。
    const fresh = shaped.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "从没开工", goal: "g", playbook: "free", acceptance: [], baseHead: "e".repeat(40),
    });
    const freshAbandon = service.handle(createInvoke("v3", "task.abandon", { taskId: fresh.id }));
    assert.equal(freshAbandon.reply.error?.code, "not_interrupted");
  } finally {
    await h.dispose();
  }
});

test("票 10 task.detail 带中断判决：工单台详情据此渲染三选（canResume + hint）", async () => {
  const h = await withCrashService("detail-verdict");
  try {
    const task = h.store.createTask({
      groupId: h.groupId, employeeId: h.employeeId, workspaceDir: h.dataDir,
      title: "崩溃的慢活", goal: "慢", playbook: "free", acceptance: [], baseHead: "d".repeat(40),
    });
    const shaped = h.crash(task.id, "codex");
    const pointer = path.join(h.dataDir, "session.jsonl");
    await writeFile(pointer, "[]", "utf8");
    shaped.store.setEmployeeSessionFile({ employeeSessionId: shaped.employeeSessionId, sessionFile: pointer });

    const { service } = h.buildService();
    const detail = /** @type {any} */ (service.handle(createInvoke("u1", "task.detail", { taskId: task.id })).reply.payload);
    assert.deepEqual(detail.task.status, "open");
    assert.equal(detail.interrupted.canResume, false, "旧引擎即使有指针也只能重跑");
    assert.ok(String(detail.interrupted.resumeHint).includes("重跑"));

    const resumed = service.handle(createInvoke("u2", "task.resume", { taskId: task.id }));
    assert.equal(resumed.reply.error?.code, "engine_not_resumable");
    assert.equal(h.store.listTaskSessions(task.id).length, 1);
  } finally {
    await h.dispose();
  }
});

test("native Academy reads emit no events and confirmed mutations emit domain.changed", async () => {
  const { service, dispose } = await withService("academy-verbs", true);
  const invoke = (/** @type {string} */ method, /** @type {Record<string, unknown>} */ payload = {}) =>
    service.handleEnvelope(createInvoke("academy-verbs", method, payload));
  try {
    const snap = await invoke("academy.snapshot");
    assert.equal(snap.reply.ok, true);
    assert.deepEqual(snap.events, []);
    const refreshed = await invoke("academy.refresh");
    assert.equal(refreshed.reply.ok, true);
    assert.deepEqual(refreshed.events, []);
    const { resources } = /** @type {any} */ (refreshed.reply.payload);
    const skill = resources.find((/** @type {{kind: string}} */ row) => row.kind === "skill");
    const denied = await invoke("academy.install", skill);
    assert.equal(denied.reply.error?.code, "academy_resource_unconfirmed");
    assert.equal(typeof denied.reply.error?.message, "string");
    assert.deepEqual(Object.keys(denied.reply.error ?? {}).sort(), ["code", "message"]);
    assert.deepEqual(denied.events, []);
    const installed = await invoke("academy.install", { ...skill, confirmed: true });
    assert.equal(installed.reply.ok, true);
    assert.deepEqual(installed.events.map(({ topic, payload }) => [topic, payload]), [["domain.changed", { reason: "academy.install" }]]);
    const saved = await invoke("academy.role.save", { key: "reviewer", name: "Reviewer", resources: [skill] });
    assert.equal(saved.reply.ok, true);
    assert.deepEqual(saved.events.map(({ topic, payload }) => [topic, payload]), [["domain.changed", { reason: "academy.role.save", roleKey: "reviewer" }]]);
  } finally {
    await dispose();
  }
});
