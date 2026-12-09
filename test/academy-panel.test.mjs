/**
 * 票 a03 — 学院浮层 host door (src/host/academy/panel.mjs) against the REAL
 * vendored Neo CLI in fixture NEO_HOMEs (native Windows paths — a POSIX-ish
 * "/c/..." env value silently becomes C:\c\... for node on Windows).
 * Never touches the user's real ~/.neo.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { openStore } from "../src/host/store.mjs";
import { createAcademyPanel } from "../src/host/academy/panel.mjs";
import { readNeoRoleProjections } from "../src/host/academy/neo-roles.mjs";
import { MAX_SKILL_DETAIL_BYTES } from "../src/host/academy/skill-files.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VENDOR_CLI = path.join(root, "vendor", "neo", "bin", "neo.js");

/** @param {string} name */
async function withTempDir(name) {
  const dir = await mkdtemp(path.join(tmpdir(), `cubicle-a03-${name}-`));
  const dispose = async () => {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        await rm(dir, { recursive: true, force: true });
        return;
      } catch (/** @type {any} */ err) {
        if (err.code !== "EBUSY" && err.code !== "EPERM") throw err;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
  };
  return { dir, dispose };
}

/**
 * @param {string} dir
 */
function makeDoor(dir) {
  const neoHome = path.join(dir, "neo-home");
  // openStore 的返回类型推断很大；和 createAcademyPanel 的 deps 注解放在一起会
  // 触发 TS 的自引用推断（TS2502），测试里按 any 用即可（运行时行为照常断言）。
  /** @type {any} */
  const store = openStore({ dataDir: path.join(dir, "data") });
  const env = { ...process.env, NEO_HOME: neoHome };
  const door = createAcademyPanel({ store, nodeBinary: process.execPath, cliEntry: VENDOR_CLI, env });
  return { store, neoHome, door, env };
}

/**
 * Seed a Neo role (dir + optional role.yaml domains + optional skills), then
 * run a01's projection refresh so the store cache has the source='neo' row.
 * （store 用鸭子类型：`ReturnType<typeof openStore>` 写在这会触发 TS 自引用推断。）
 * @param {string} neoHome @param {{ syncRoleProjection: (projections: unknown) => unknown }} store
 * @param {{ key: string, domains?: string[], skills?: Record<string,string> }} spec
 */
async function seedRole(neoHome, store, spec) {
  const roleDir = path.join(neoHome, "roles", spec.key);
  await mkdir(path.join(roleDir, "skills"), { recursive: true });
  for (const [name, body] of Object.entries(spec.skills ?? {})) {
    const skillDir = path.join(roleDir, "skills", name);
    await mkdir(skillDir, { recursive: true });
    await writeFile(path.join(skillDir, "SKILL.md"), body, "utf8");
  }
  if (spec.domains && spec.domains.length > 0) {
    await writeFile(path.join(roleDir, "role.yaml"), `version: 1\ndomains:\n${spec.domains.map((d) => `  - ${d}`).join("\n")}\n`, "utf8");
  }
  store.syncRoleProjection(await readNeoRoleProjections(neoHome));
}

/** Seed a library/<domain>/<skill> dir (fixture files, not app behavior). */
/** @param {string} neoHome @param {string} domain @param {string} skill @param {string} [body] */
async function seedLibrarySkill(neoHome, domain, skill, body = "BODY") {
  const dir = path.join(neoHome, "library", domain, skill);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "SKILL.md"), body, "utf8");
  return dir;
}

test("createContainer creates a Neo role and makes it available to hiring immediately", async () => {
  const { dir, dispose } = await withTempDir("create-role");
  const { store, neoHome, door } = makeDoor(dir);
  try {
    const created = await door.createContainer({ kind: "role", name: "editor" });
    assert.match(created.echo, /editor/);
    assert.deepEqual(created.snapshot.neoRoles, [{ key: "editor", name: "editor", domains: [] }]);
    assert.match(await readFile(path.join(neoHome, "roles", "editor", "AGENTS.md"), "utf8"), /editor/);
    const role = store.listRoles().find((/** @type {{ key: string }} */ item) => item.key === "editor");
    assert.equal(role?.source, "neo");
    const [desk] = store.officeSnapshot().desks;
    const { employee } = store.hireEmployee({ deskId: desk.id, roleId: role.id });
    assert.equal(employee.roleSnapshot.roleKey, "editor");
    await seedLibrarySkill(neoHome, "documentation", "hello");
    const dispatched = await door.dispatch({ domain: "documentation", roles: ["editor"] });
    assert.deepEqual(dispatched.snapshot.neoRoles.find((row) => row.key === "editor")?.domains, ["documentation"]);
  } finally {
    store.close();
    await dispose();
  }
});

test("createContainer keeps a pending domain across restarts and scopes it to its Neo home", async () => {
  const { dir, dispose } = await withTempDir("create-domain");
  const first = makeDoor(dir);
  let closed = false;
  try {
    const result = await first.door.createContainer({ kind: "domain", name: "documentation" });
    assert.deepEqual(result.snapshot.domains, [{ name: "documentation", skills: 0, pending: true }]);
    assert.deepEqual(result.snapshot.rows, []);
    await assert.rejects(readFile(path.join(first.neoHome, "library", "documentation")), { code: "ENOENT" });
    first.store.close();
    closed = true;
    const reopened = makeDoor(dir);
    try {
      assert.deepEqual((await reopened.door.snapshot()).domains, result.snapshot.domains);
      const alternate = createAcademyPanel({ store: reopened.store, nodeBinary: process.execPath, cliEntry: VENDOR_CLI,
        env: { ...reopened.env, NEO_HOME: path.join(dir, "other-neo") } });
      assert.deepEqual((await alternate.snapshot()).domains, []);
    } finally {
      reopened.store.close();
    }
  } finally {
    if (!closed) first.store.close();
    await dispose();
  }
});

test("createContainer rejects malformed and reserved names and preserves existing roles and domains", async () => {
  const { dir, dispose } = await withTempDir("container-duplicates");
  const { store, neoHome, door } = makeDoor(dir);
  try {
    await assert.rejects(door.createContainer({ kind: "skill", name: "editor" }), { code: "invalid_payload" });
    for (const kind of ["role", "domain"]) {
      await assert.rejects(door.createContainer({ kind, name: "../editor" }), { code: "invalid_payload" });
      await assert.rejects(door.createContainer({ kind, name: "default" }), { code: "academy_container_reserved" });
      await assert.rejects(door.createContainer({ kind, name: "com1" }), { code: "academy_container_reserved" });
    }
    await assert.rejects(door.createContainer({ kind: "role", name: "programmer" }), { code: "academy_container_exists" });
    await assert.rejects(readFile(path.join(neoHome, "roles", "programmer", "AGENTS.md")), { code: "ENOENT" });
    await mkdir(path.join(neoHome, "roles", "external"), { recursive: true });
    const persona = path.join(neoHome, "roles", "external", "AGENTS.md");
    await writeFile(persona, "original persona");
    await assert.rejects(door.createContainer({ kind: "role", name: "external" }), { code: "academy_container_exists" });
    assert.equal(await readFile(persona, "utf8"), "original persona");
    await seedLibrarySkill(neoHome, "external", "hello");
    await assert.rejects(door.createContainer({ kind: "domain", name: "external" }), { code: "academy_container_exists" });
    const attempts = await Promise.allSettled([
      door.createContainer({ kind: "domain", name: "pending" }),
      door.createContainer({ kind: "domain", name: "pending" }),
    ]);
    assert.equal(attempts.filter((outcome) => outcome.status === "fulfilled").length, 1);
    assert.equal(attempts.find((outcome) => outcome.status === "rejected")?.reason.code, "academy_container_exists");
    await assert.rejects(door.dispatch({ domain: "pending", roles: ["external"] }), { code: "academy_unknown_domain" });
  } finally {
    store.close();
    await dispose();
  }
});

test("probe: the vendored bundle answers and meets the required version", async () => {
  const { dir, dispose } = await withTempDir("probe-ok");
  try {
    const { door } = makeDoor(dir);
    const p = await door.probe();
    assert.equal(p.available, true, `probe failed: ${p.reason}`);
    assert.equal(p.reason, null);
    assert.match(String(p.version), /^\d+\.\d+\.\d+$/);
  } finally {
    await dispose();
  }
});

test("probe degradation: missing bundle / too-old version → available:false with a readable reason, no throw", async () => {
  const { dir, dispose } = await withTempDir("probe-bad");
  try {
    const store = openStore({ dataDir: path.join(dir, "data") });
    const env = { ...process.env, NEO_HOME: path.join(dir, "neo-home") };

    const missing = createAcademyPanel({ store, nodeBinary: process.execPath, cliEntry: path.join(dir, "nope", "neo.js"), env });
    const pMissing = await missing.probe();
    assert.equal(pMissing.available, false);
    assert.ok(pMissing.reason && pMissing.reason.length > 10, "readable reason");

    const stub = path.join(dir, "old-neo.mjs");
    await writeFile(stub, 'console.log("0.2.2")\n', "utf8");
    const old = createAcademyPanel({ store, nodeBinary: process.execPath, cliEntry: stub, env });
    const pOld = await old.probe();
    assert.equal(pOld.available, false);
    assert.match(String(pOld.reason), /过老/);

    // The panel keeps answering read-only and writes are refused with a readable
    // error — nothing throws uncaught (验收: neo 缺失或版本过老 → 降级只读).
    const snap = await old.snapshot();
    assert.equal(snap.readOnly, true);
    await assert.rejects(
      () => old.install({ source: "C:\\x", target: "domain", targetName: "demo" }),
      (/** @type {{ code?: string }} */ err) => err.code === "academy_neo_unavailable",
    );
  } finally {
    await dispose();
  }
});

test("empty ~/.neo → empty list, no error, nothing hardcoded", async () => {
  const { dir, dispose } = await withTempDir("empty");
  try {
    const { door } = makeDoor(dir);
    const snap = await door.snapshot();
    assert.equal(snap.readOnly, false);
    assert.deepEqual(snap.rows, []);
    assert.deepEqual(snap.domains, []);
    assert.deepEqual(snap.neoRoles, []);
  } finally {
    await dispose();
  }
});

test("list rows: role-layer + domain-layer from ~/.neo, 来源/hash/被引用角色 all present", async () => {
  const { dir, dispose } = await withTempDir("rows");
  try {
    const { store, neoHome, door } = makeDoor(dir);
    await seedRole(neoHome, store, { key: "dev", skills: { alpha: "A" } });
    await seedRole(neoHome, store, { key: "editor", domains: ["demo"] });
    await seedLibrarySkill(neoHome, "demo", "hello");

    const snap = await door.snapshot();
    const roleRow = snap.rows.find((r) => r.resourceKey === "r:dev/alpha");
    assert.ok(roleRow, JSON.stringify(snap.rows));
    assert.equal(roleRow.layer, "role");
    assert.equal(roleRow.hash && /^[0-9a-f]{64}$/.test(roleRow.hash), true);
    assert.deepEqual(roleRow.referencedBy, ["dev"]);
    assert.equal(roleRow.kind, "written"); // no mark, no lock → 手写

    const domainRow = snap.rows.find((r) => r.resourceKey === "d:demo/hello");
    assert.ok(domainRow, JSON.stringify(snap.rows));
    assert.equal(domainRow.layer, "domain");
    assert.equal(domainRow.kind, "written");
    assert.deepEqual(domainRow.referencedBy, ["editor"]); // 被哪些角色引用 ← role domains

    // lock sourceType surfaces as 来源 when Cubicle never installed it.
    store.syncRoleProjection(/** @type {import("../src/host/academy/neo-roles.mjs").NeoRoleProjection[]} */ ([
      { key: "ops", name: "ops", tagline: "", domains: [], skills: [{ name: "tool", hash: "h", via: "lock", sourceType: "git" }], mcp: [], persona: "" },
    ]));
    const snap2 = await door.snapshot();
    const remoteRow = snap2.rows.find((r) => r.resourceKey === "r:ops/tool");
    assert.equal(remoteRow?.kind, "remote");
  } finally {
    await dispose();
  }
});

test("dispatch (下发): role set --domains + converge clears lock-dirty + projection cache refreshes live", async () => {
  const { dir, dispose } = await withTempDir("dispatch");
  try {
    const { store, neoHome, door } = makeDoor(dir);
    await seedRole(neoHome, store, { key: "editor" });
    await seedLibrarySkill(neoHome, "demo", "hello");

    const out = await door.dispatch({ domain: "demo", roles: ["editor"] });
    assert.match(out.echo, /editor/);

    // neo side: domains written, lock exists but dirty cleared by `neo update`.
    const roleYaml = await readFile(path.join(neoHome, "roles", "editor", "role.yaml"), "utf8");
    assert.match(roleYaml, /domains:[\s\S]*demo/);
    const lock = await readFile(path.join(neoHome, "state", "locks", "editor.yaml"), "utf8").catch(() => "");
    assert.doesNotMatch(lock, /dirty:\s*true/);

    // a01 projection cache refreshed: 列表上的「引用角色」跟着变 (store row + row).
    const roleRow = store.listRoles().find((/** @type {any} */ r) => r.key === "editor");
    assert.deepEqual(roleRow?.domains, ["demo"]);
    const domainRow = out.snapshot.rows.find((r) => r.resourceKey === "d:demo/hello");
    assert.deepEqual(domainRow?.referencedBy, ["editor"]);
  } finally {
    await dispose();
  }
});

test("remote 来源: first dispatch asks once (error code), confirmed retry persists the ack", async () => {
  const { dir, dispose } = await withTempDir("remote-ack");
  try {
    const { store, neoHome, door } = makeDoor(dir);
    await seedRole(neoHome, store, { key: "editor" });
    await seedRole(neoHome, store, { key: "writer" });
    await seedLibrarySkill(neoHome, "demo", "hello");
    // The domain came from a remote source (as if installed via the panel from a URL).
    store.upsertAcademyMark({ resourceKey: "d:demo", kind: "remote", source: "https://github.com/acme/skills" });

    await assert.rejects(
      () => door.dispatch({ domain: "demo", roles: ["editor"] }),
      (/** @type {{ code?: string, message?: string }} */ err) => {
        assert.equal(err.code, "academy_remote_unconfirmed");
        assert.match(err.message ?? "", /远端/);
        return true;
      },
    );

    await door.dispatch({ domain: "demo", roles: ["editor"], confirmed: true });
    const marks = store.listAcademyMarks();
    const mark = marks.find((/** @type {any} */ m) => m.resourceKey === "d:demo");
    assert.equal(mark?.remoteAck, true);
    assert.equal(mark?.kind, "remote", "kind/source survive the ack");

    // 之后不再打扰: second dispatch to another role, no confirmed flag.
    await door.dispatch({ domain: "demo", roles: ["writer"] });
  } finally {
    await dispose();
  }
});

test("local / 手写 来源 never ask; unknown role/domain give readable errors", async () => {
  const { dir, dispose } = await withTempDir("dispatch-gates");
  try {
    const { store, neoHome, door } = makeDoor(dir);
    await seedRole(neoHome, store, { key: "editor" });
    await seedLibrarySkill(neoHome, "demo", "hello");

    // 手写 domain（无 mark）直发，不问。
    const out = await door.dispatch({ domain: "demo", roles: ["editor"] });
    assert.match(out.echo, /demo/);

    await assert.rejects(
      () => door.dispatch({ domain: "demo", roles: ["ghost"] }),
      (/** @type {{ code?: string, message?: string }} */ err) => {
        assert.equal(err.code, "academy_unknown_role");
        assert.match(err.message ?? "", /~\/\.neo|Neo 角色/);
        return true;
      },
    );
    await assert.rejects(
      () => door.dispatch({ domain: "ghost", roles: ["editor"] }),
      (/** @type {{ code?: string }} */ err) => err.code === "academy_unknown_domain",
    );
  } finally {
    await dispose();
  }
});

test("装 (install) via the vendored CLI from a LOCAL source: echo readable, mark persisted (本机)", async () => {
  const { dir, dispose } = await withTempDir("install");
  try {
    const { store, neoHome, door } = makeDoor(dir);
    // A local skill-source dir (absolute path — the upstream `skills` CLI
    // resolves relative paths inside its own staging root).
    const src = path.join(dir, "src");
    await mkdir(path.join(src, "skills", "hello-panel"), { recursive: true });
    await writeFile(path.join(src, "skills", "hello-panel", "SKILL.md"), "---\nname: hello-panel\ndescription: A panel demo skill\n---\nhi\n", "utf8");

    const pending = await door.createContainer({ kind: "domain", name: "demo" });
    assert.deepEqual(pending.snapshot.domains, [{ name: "demo", skills: 0, pending: true }]);
    const out = await door.install({ source: src, target: "domain", targetName: "demo" });
    assert.match(out.echo, /installed hello-panel/);
    assert.deepEqual(out.snapshot.domains, [{ name: "demo", skills: 1, pending: false }]);
    const mark = store.listAcademyMarks().find((/** @type {any} */ m) => m.resourceKey === "d:demo");
    assert.equal(mark?.kind, "local");
    assert.equal(mark?.source, src);
    const row = out.snapshot.rows.find((r) => r.resourceKey === "d:demo/hello-panel");
    assert.ok(row, `rows: ${JSON.stringify(out.snapshot.rows.map((r) => r.resourceKey))}`);
    assert.equal(row.kind, "local");
    await rm(path.join(neoHome, "library", "demo"), { recursive: true });
    assert.deepEqual((await door.snapshot()).domains, [], "an assimilated pending domain must not reappear after external removal");
  } finally {
    await dispose();
  }
});

test("装 failure: readable reason comes back through the door (academy_cli_failed)", async () => {
  const { dir, dispose } = await withTempDir("install-fail");
  try {
    const { door } = makeDoor(dir);
    const ghost = path.join(dir, "no-such-src");
    await assert.rejects(
      () => door.install({ source: ghost, target: "domain", targetName: "demo" }),
      (/** @type {{ code?: string, message?: string }} */ err) => {
        assert.equal(err.code, "academy_cli_failed");
        assert.match(err.message ?? "", /neo add/);
        return true;
      },
    );
  } finally {
    await dispose();
  }
});

test("detail returns exact role and domain Markdown, even with a missing CLI", async () => {
  const { dir, dispose } = await withTempDir("detail");
  const { store, neoHome, env } = makeDoor(dir);
  try {
    const body = "---\r\nname: hello\r\n---\r\n# 你好\r\n";
    await seedRole(neoHome, store, { key: "editor", skills: { "Hello-v2.md": body } });
    await seedLibrarySkill(neoHome, "shared", "hello", "# Domain skill\n");
    const door = createAcademyPanel({ store, nodeBinary: process.execPath, cliEntry: path.join(dir, "missing.js"), env });
    assert.deepEqual(await door.detail({ resourceKey: "r:editor/Hello-v2.md" }), { content: body });
    assert.deepEqual(await door.detail({ resourceKey: "d:shared/hello" }), { content: "# Domain skill\n" });
    await assert.rejects(door.detail({ resourceKey: "r:editor/missing" }), { code: "academy_resource_not_found" });
  } finally {
    store.close();
    await dispose();
  }
});

test("detail rejects malformed keys, junctions and oversized files", async () => {
  const { dir, dispose } = await withTempDir("detail-unsafe");
  const { store, neoHome, door } = makeDoor(dir);
  try {
    for (const resourceKey of [undefined, "r:editor", "d:../hello", "r:editor/../../file", "r:editor/a\\b", "r:editor/file:secret", "r:editor/COM1.md", "r:editor/hello.", "r:editor/hello\n", "r:editor/*", "r:editor/-flag"]) {
      await assert.rejects(door.detail({ resourceKey }), { code: "invalid_payload" });
      await assert.rejects(door.remove({ resourceKey }), { code: "invalid_payload" });
    }
    const external = path.join(dir, "outside-neo-home");
    await mkdir(external);
    await writeFile(path.join(external, "SKILL.md"), "private");
    const domainDir = path.join(neoHome, "library", "shared");
    await mkdir(domainDir, { recursive: true });
    await symlink(external, path.join(domainDir, "linked"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(door.detail({ resourceKey: "d:shared/linked" }), { code: "academy_resource_unsafe_path" });
    const hardLinkedSkill = path.join(domainDir, "hard-linked");
    await mkdir(hardLinkedSkill);
    await link(path.join(external, "SKILL.md"), path.join(hardLinkedSkill, "SKILL.md"));
    await assert.rejects(door.detail({ resourceKey: "d:shared/hard-linked" }), { code: "academy_resource_unsafe_path" });

    const atLimit = "x".repeat(MAX_SKILL_DETAIL_BYTES);
    await seedLibrarySkill(neoHome, "shared", "exact", atLimit);
    await seedLibrarySkill(neoHome, "shared", "large", atLimit + "界");
    assert.equal((await door.detail({ resourceKey: "d:shared/exact" })).content, atLimit);
    await assert.rejects(door.detail({ resourceKey: "d:shared/large" }), { code: "academy_skill_too_large" });
  } finally {
    store.close();
    await dispose();
  }
});

test("remove uses the role-only Neo CLI and refreshes the skill projection", async () => {
  const { dir, dispose } = await withTempDir("remove");
  const { store, neoHome, door } = makeDoor(dir);
  try {
    await seedRole(neoHome, store, { key: "editor", skills: { shared: "# Role", keep: "# Keep" } });
    const domainDir = await seedLibrarySkill(neoHome, "shared", "shared", "# Domain");
    await assert.rejects(door.remove({ resourceKey: "d:shared/shared" }), { code: "academy_domain_remove_unsupported" });
    const { echo, snapshot } = await door.remove({ resourceKey: "r:editor/shared" });
    assert.match(echo, /removed shared from role editor/);
    assert.deepEqual(snapshot.rows.map((row) => row.resourceKey), ["d:shared/shared", "r:editor/keep"]);
    assert.deepEqual(store.listRoles().find((/** @type {{key: string}} */ r) => r.key === "editor").skills.map((/** @type {{name: string}} */ s) => s.name), ["keep"]);
    assert.equal(await readFile(path.join(domainDir, "SKILL.md"), "utf8"), "# Domain");
    await assert.rejects(door.detail({ resourceKey: "r:editor/shared" }), { code: "academy_resource_not_found" });
  } finally {
    store.close();
    await dispose();
  }
});

test("remove protects live role skills across companies, including inherited default skills", async () => {
  const { dir, dispose } = await withTempDir("remove-in-use");
  const { store, neoHome, door } = makeDoor(dir);
  try {
    await seedRole(neoHome, store, { key: "editor" });
    const role = store.listRoles().find((/** @type {{key: string}} */ r) => r.key === "editor");
    const company = store.createCompany({ name: "Other company" });
    const group = store.createProjectGroup({ companyId: company.id, name: "Other group" });
    const [desk] = store.listDesks({ groupId: group.id });
    store.hireEmployee({ deskId: desk.id, roleId: role.id });
    // A skill added after hiring is still consumed by the live assembly on dispatch.
    await seedRole(neoHome, store, { key: "editor", skills: { later: "# Role" } });
    await seedRole(neoHome, store, { key: "default", skills: { base: "# Base" } });
    await seedRole(neoHome, store, { key: "unused", skills: { later: "# Unused" } });
    for (const [resourceKey, content] of [["r:editor/later", "# Role"], ["r:default/base", "# Base"]]) {
      await assert.rejects(door.remove({ resourceKey }), { code: "academy_skill_in_use" });
      assert.deepEqual(await door.detail({ resourceKey }), { content });
    }
    assert.match((await door.remove({ resourceKey: "r:unused/later" })).echo, /removed later from role unused/);
  } finally {
    store.close();
    await dispose();
  }
});

test("install rejects malformed payloads before spawning anything", async () => {
  const { dir, dispose } = await withTempDir("install-invalid");
  try {
    const { door } = makeDoor(dir);
    await assert.rejects(
      () => door.install({ source: "   ", target: "domain", targetName: "demo" }),
      (/** @type {{ code?: string }} */ err) => err.code === "invalid_payload",
    );
    await assert.rejects(
      () => door.install({ source: "x", target: "domain", targetName: "Bad Name!" }),
      (/** @type {{ code?: string }} */ err) => err.code === "invalid_payload",
    );
    await assert.rejects(
      () => door.install({ source: "x", target: "weird", targetName: "demo" }),
      (/** @type {{ code?: string }} */ err) => err.code === "invalid_payload",
    );
    await assert.rejects(
      () => door.install({ source: "x", target: "domain", targetName: "demo", skills: ["bad name"] }),
      (/** @type {{ code?: string }} */ err) => err.code === "invalid_payload",
    );
  } finally {
    await dispose();
  }
});
