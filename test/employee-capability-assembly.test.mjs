import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createAcademyAssembler } from "../src/host/academy/assembly.mjs";
import { createAcademyPanel } from "../src/host/academy/panel.mjs";
import { enginePaths } from "../src/host/engine/paths.mjs";
import { readNeoRoleProjections } from "../src/host/academy/neo-roles.mjs";
import { openStore } from "../src/host/store.mjs";

/** @param {string} home @param {string[]} components @param {string} text */
async function seed(home, components, text) {
  const file = path.join(home, ...components);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  return file;
}

/** @param {import('node:test').TestContext} t */
async function fixture(t) {
  const dir = await mkdtemp(path.join(tmpdir(), "cubicle-employee-capabilities-"));
  const dataDir = path.join(dir, "data");
  const NEO_HOME = path.join(dir, "neo-fixture");
  const env = { ...process.env, NEO_HOME, CUBICLE_ACADEMY_MCP: "1" };
  const store = openStore({ dataDir });
  t.after(async () => {
    store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 2 });
  });
  const deps = { cliEntry: path.join(dir, "never-run.js"), nodeBinary: process.execPath, env };
  return { neoHome: NEO_HOME, dataDir, store, panel: createAcademyPanel({ ...deps, store }), assembler: createAcademyAssembler({ ...deps, dataDir }) };
}

test("employee catalog limits inherited names and exposes only MCP metadata", async (t) => {
  const { neoHome, store, panel } = await fixture(t);
  await seed(neoHome, ["roles", "default", "skills", "shared", "SKILL.md"], "Shared");
  await seed(neoHome, ["roles", "dev", "skills", "own", "SKILL.md"], "Own");
  await seed(neoHome, ["roles", "dev", "role.yaml"], "version: 1\ndomains: [frontend]\n");
  await seed(neoHome, ["library", "frontend", "configured", "SKILL.md"], "Configured");
  await seed(neoHome, ["library", "operations", "unrelated", "SKILL.md"], "Unrelated");
  await seed(neoHome, ["roles", "default", "mcp.yaml"], "servers:\n  shared-mcp:\n    transport: stdio\n    command: private-config\n    env:\n      TOKEN: env:PRIVATE_VAR\n");
  await seed(neoHome, ["roles", "dev", "mcp.yaml"], "servers:\n  broken:\n    transport: stdio\n    command: example\n    env:\n      TOKEN: literal-value\n");
  store.syncRoleProjection(await readNeoRoleProjections(neoHome));
  store.upsertAcademyMark({ resourceKey: "d:operations", kind: "remote", source: "example/operations" });
  const role = store.listRoles().find((row) => row.key === "dev");
  assert.ok(role);
  const catalog = await panel.employeeCatalog(role);
  assert.deepEqual(catalog.skills.filter((row) => row.selected).map((row) => row.name).sort(), ["configured", "own", "shared"]);
  const extra = catalog.skills.find((row) => row.name === "d:operations/unrelated");
  assert.ok(extra?.hash && extra.requiresConfirmation);
  assert.equal(extra.label, "unrelated");
  assert.equal(catalog.mcpServers.find((row) => row.name === "shared-mcp")?.requiresConfirmation, true);
  assert.equal(catalog.mcpServers.find((row) => row.name === "broken")?.unavailable, true);
  assert.doesNotMatch(JSON.stringify(catalog), /private-config|PRIVATE_VAR|literal-value/);
  const existing = await panel.employeeCatalog(role, { skills: ["gone"], mcpServers: ["shared-mcp"] });
  assert.equal(existing.skills.find((row) => row.name === "gone")?.unavailable, true);
  assert.equal(existing.mcpServers.find((row) => row.name === "shared-mcp")?.requiresConfirmation, undefined);
});

test("preset assembly mounts pinned direct domain picks and rejects drift, traversal, and conflicts", async (t) => {
  const { neoHome, dataDir, store, panel, assembler } = await fixture(t);
  const file = await seed(neoHome, ["library", "one", "selected", "SKILL.md"], "Pinned contents");
  await seed(neoHome, ["library", "two", "selected", "SKILL.md"], "Other contents");
  const role = store.listRoles().find((row) => row.key === "programmer");
  assert.ok(role);
  const catalog = await panel.employeeCatalog(role);
  assert.deepEqual(catalog.skills.map((row) => row.name), ["d:one/selected", "d:two/selected"]);
  const key = "d:one/selected";
  const hash = catalog.skills.find((row) => row.name === key)?.hash;
  assert.ok(hash);
  /** @param {string[]} skills */
  const run = (skills) => assembler.assemble({
    employee: { id: 1, role, roleSnapshot: { roleKey: role.key, capabilities: { skills, mcpServers: [], skillHashes: { [key]: hash } } } },
    engine: "pi",
  });
  const { agentDir } = enginePaths(dataDir, "pi", 1);
  const mounted = await run([key]);
  assert.deepEqual(mounted?.skills, [{ hash, name: "selected", source: "domain:one" }]);
  const skillsDir = path.join(agentDir, "skills");
  const slot = path.join(skillsDir, "selected");
  try {
    assert.equal(await readFile(path.join(slot, "SKILL.md"), "utf8"), "Pinned contents");
    await assert.rejects(run([key, "d:two/selected"]), { code: "academy_skill_conflict" });
    await assert.rejects(run(["d:one/../selected"]), { code: "academy_resource_unavailable" });
    await writeFile(file, "Drifted contents");
    await assert.rejects(run([key]), { code: "academy_skill_drift" });
    const existing = await panel.employeeCatalog(role, { skills: [key], mcpServers: [], skillHashes: { [key]: hash } });
    assert.equal(existing.skills.find((row) => row.name === key)?.unavailable, true);
    const empty = await run([]);
    assert.notEqual(empty?.fingerprint, mounted?.fingerprint);
    assert.deepEqual(await readdir(skillsDir), []);
  } finally {
    await rm(slot, { force: true });
  }
});
