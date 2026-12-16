import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createAcademy } from "../src/host/academy/native.mjs";
import { openStore } from "../src/host/store.mjs";

test("version upgrades and removals distinguish role, employee and running references", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-academy-lifecycle-"));
  const store = openStore({ dataDir });
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }); });
  const academy = createAcademy({
    dataDir,
    store: { syncRoleProjection: (roles) => store.syncRoleProjection(roles, "academy"),
      listAllEmployees: store.listAllEmployees, updateAcademyPins: store.updateAcademyPins },
  });
  const stdio = { command: "fixture-runtime", args: ["v1"] };
  const [first] = academy.connectors.save({ id: "demo", companyId: 1, confirmed: true, server: stdio });
  const [next] = academy.connectors.save({ id: "demo", companyId: 1, confirmed: true, base: first, server: { ...stdio, args: ["v2"] } });
  const role = await academy.saveRole({ key: "fixture-role", name: "Fixture", resources: [first],
    mcpGrants: { demo: { tools: ["read"], required: true } } });
  const rosterRole = store.listRoles().find(({ key }) => key === role.key);
  assert.ok(rosterRole);
  const company = store.createCompany({ name: "Academy fixture" });
  const group = store.createProjectGroup({ companyId: company.id, name: "Workspace" });
  const desks = store.listDesks({ groupId: group.id });
  const pin = academy.pinRole(rosterRole);
  const hire = (/** @type {number} */ index) => store.hireEmployee({ deskId: desks[index].id, roleId: rosterRole.id,
    engine: "pi", capabilities: { academy: pin, skills: [], mcpServers: ["mcp:demo@1.0.0"] } }).employee;
  const one = hire(0);
  const two = hire(1);
  const refs = academy.lifecycle.usage(first);
  assert.equal(refs.roles.length, 1);
  assert.equal(refs.employees.length, 2);
  academy.lifecycle.apply({ ref: first, action: "upgrade", replacement: next, roleKeys: [role.key], employeeIds: [one.id], confirmed: true });
  assert.equal((await academy.snapshot()).roles[0].resources[0].version, "1.0.1");
  assert.deepEqual((await academy.assemble({ employee: one }))?.mcpServers.demo, { transport: "stdio", ...stdio, env: {} });
  assert.equal((await academy.assemble({ employee: store.employeeById(one.id) ?? one }))?.mcpConnectors?.[0].ref.version, "1.0.1");
  assert.equal((await academy.assemble({ employee: store.employeeById(two.id) ?? two }))?.mcpConnectors?.[0].ref.version, "1.0.0");
  academy.lifecycle.apply({ ref: first, action: "archive", confirmed: true });
  assert.equal((await academy.snapshot()).installed.find(({ version }) => version === "1.0.0")?.archived, true);
  const current = store.employeeById(two.id)?.roleSnapshot.capabilities;
  const assigned = (await academy.employeeCatalog(rosterRole, current)).mcpServers;
  assert.equal(assigned.find((item) => item.selected)?.ref.version, "1.0.0");
  assert.equal((await academy.employeeCatalog(rosterRole)).mcpServers.some(({ ref }) => ref.version === "1.0.0"), false);
  await assert.rejects(academy.saveRole({ key: "another-fixture", name: "Another", resources: [first] }), { code: "academy_resource_archived" });
  assert.throws(() => academy.lifecycle.apply({ ref: first, action: "delete", confirmed: true }), { code: "academy_resource_in_use" });
  academy.lifecycle.apply({ ref: first, action: "unbind", employeeIds: [two.id], confirmed: true });
  assert.throws(() => academy.lifecycle.apply({ ref: first, action: "delete", confirmed: true }, [{ employeeId: two.id, pin }]), { code: "academy_resource_in_use" });
  academy.lifecycle.apply({ ref: first, action: "delete", confirmed: true });
  assert.deepEqual((await academy.snapshot()).installed.map(({ version }) => version), ["1.0.1"]);
});
