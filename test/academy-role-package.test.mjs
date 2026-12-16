import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { test } from "node:test";
import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";
import { connectMcp } from "../src/host/academy/mcp-client.mjs";
import { openStore } from "../src/host/store.mjs";

test("export shares skill files once and lets the user omit sensitive text and local paths", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-role-package-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const skillDir = path.join(dataDir, "shared");
  mkdirSync(skillDir);
  writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: shared\ndescription: Shared fixture\n---\nFollow the local guide.");
  writeFileSync(path.join(skillDir, "fixture.bin"), Buffer.from([0, 255, 3]));
  writeFileSync(path.join(skillDir, "draft.txt"), "API_KEY=example-secret-5678");
  const academy = createAcademy({ dataDir, mcpKey: randomBytes(32) });
  const previewSkill = await academy.previewSkill("local", skillDir);
  assert.ok("entry" in previewSkill);
  const skill = academy.installSkill({ sha256: previewSkill.entry.sha256, confirmed: true });
  const [mcp] = academy.connectors.save({ id: "fixture", companyId: 1, confirmed: true,
    server: { command: "C:\\Private\\fixture.exe", env: { TOKEN: "stored-fixture-secret" } } });
  for (const key of ["reviewer-one", "reviewer-two"]) {
    await academy.saveRole({ key, name: key, persona: "Use the local guide.", tools: ["read"], resources: [skill, mcp],
      mcpGrants: { fixture: { tools: [key], required: key === "reviewer-one" } } });
  }
  const input = { roleKeys: ["reviewer-one", "reviewer-two"] };
  const preview = academy.rolePackages.previewExport(input);
  assert.equal(preview.roles.length, 2);
  assert.equal(preview.resourceCount, 2);
  assert.equal(preview.findings.length, 2);
  assert.throws(() => academy.rolePackages.exportFile({ ...input, confirmed: true }), { code: "academy_role_export_review" });
  const result = academy.rolePackages.exportFile({ ...input, confirmed: true,
    exclusions: preview.findings.map(({ id }) => id) });
  assert.equal(result.document.roles.length, 2);
  assert.equal(result.document.resources.length, 2);
  assert.match(result.bytes, /AP8D/);
  assert.doesNotMatch(result.bytes, /example-secret|stored-fixture-secret|fixture\.exe|tmp-role-package/);
  assert.match(result.bytes, /CUBICLE_LOCAL_PATH/);
  assert.equal((await academy.snapshot()).roles[0].resources.length, 2);
  const clean = createAcademy({ dataDir: path.join(dataDir, "clean") });
  const imported = clean.rolePackages.previewImport(result.bytes);
  clean.rolePackages.importRoles({ token: imported.token, confirmed: true, selections: [{ key: "reviewer-one" }] });
  const pin = clean.pinRole({ key: "reviewer-one" });
  const assembly = await clean.assemble({ employee: { roleSnapshot: { capabilities: { academy: pin } } } });
  assert.ok(assembly);
  assert.deepEqual(readFileSync(path.join(path.dirname(assembly.skillPaths[0]), "fixture.bin")), Buffer.from([0, 255, 3]));
});

test("selective import validates the package, resolves conflicts and preserves pinned employee capabilities", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-portable-roles-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const source = createAcademy({ dataDir: path.join(dataDir, "source") });
  const [connector] = source.connectors.save({ id: "shared-node", companyId: 1, confirmed: true,
    server: { command: "C:\\Private\\server.exe", args: ["mcp"], env: { TOKEN: "env:FIXTURE_SECRET" } } });
  const [unique] = source.connectors.save({ id: "special", companyId: 1, confirmed: true, server: { command: "unused-runtime" } });
  await source.saveRole({ key: "reviewer", name: "Reviewer", resources: [connector], mcpGrants: { "shared-node": { tools: ["read"], required: true } } });
  await source.saveRole({ key: "author", name: "Author", resources: [connector, unique], mcpGrants: { "shared-node": { tools: ["write"], required: false } } });
  const input = { roleKeys: ["reviewer", "author"] };
  const { bytes } = source.rolePackages.exportFile({ ...input, exclusions: source.rolePackages.previewExport(input).findings.map(({ id }) => id), confirmed: true });
  const receiver = createAcademy({ dataDir: path.join(dataDir, "destination"),
    mcpEnv: { RECEIVING_FIXTURE_TOKEN: "pi-mcp-fixture-secret" } });
  await receiver.saveRole({ key: "reviewer", name: "Reviewer", persona: "Pinned elsewhere" });
  const employeePin = receiver.pinRole({ key: "reviewer" });
  assert.throws(() => receiver.rolePackages.previewImport(bytes.replace("Author", "Corrupt")), { code: "academy_role_package_invalid" });
  const preview = receiver.rolePackages.previewImport(bytes);
  assert.deepEqual(preview.roles.find(({ key }) => key === "reviewer")?.conflicts.map(({ key }) => key), ["reviewer"]);
  assert.deepEqual((await receiver.snapshot()).installed, []);
  const result = receiver.rolePackages.importRoles({ token: preview.token, confirmed: true,
    selections: [{ key: "reviewer", action: "update", targetKey: "reviewer" }] });
  assert.deepEqual(result.map(({ key }) => key), ["reviewer"]);
  assert.equal((await receiver.snapshot()).installed.length, 1);
  assert.equal((await receiver.assemble({ employee: { roleSnapshot: { capabilities: { academy: employeePin } } } }))?.rolePersona, "Pinned elsewhere");
  const issues = receiver.rolePackages.readiness("reviewer", 1);
  assert.ok(issues.some(({ problem }) => problem.includes("路径")));
  assert.ok(issues.some(({ problem }) => problem.includes("凭据")));
  const retry = receiver.rolePackages.previewImport(bytes);
  receiver.rolePackages.importRoles({ token: retry.token, confirmed: true, selections: [{ key: "author" }, { key: "reviewer" }] });
  const final = await receiver.snapshot();
  assert.equal(final.roles.length, 3);
  assert.equal(final.installed.length, 2);
  assert.deepEqual(final.roles.find(({ key }) => key === "author")?.mcpGrants?.["shared-node"], { tools: ["write"], required: false });
  const previous = final.installed.find(({ id }) => id === "shared-node");
  assert.ok(previous);
  const [repaired] = receiver.connectors.save({ id: previous.id, base: previous, companyId: 1, confirmed: true,
    server: { command: process.execPath, args: [fileURLToPath(new URL("./fixtures/pi-acceptance-mcp.mjs", import.meta.url))],
      env: { ACADEMY_FIXTURE_TOKEN: "env:FIXTURE_SECRET" } } });
  receiver.connectors.bind(repaired, 1, { name: "FIXTURE_SECRET", mode: "env", value: "RECEIVING_FIXTURE_TOKEN" });
  receiver.lifecycle.apply({ ref: previous, action: "upgrade", replacement: repaired, roleKeys: ["reviewer"], confirmed: true });
  assert.deepEqual(receiver.rolePackages.readiness("reviewer", 1), []);
  const client = await connectMcp(receiver.connectors.resolve(repaired, 1));
  try {
    const answer = await client.callTool("echo", { value: "receiving device" });
    assert.deepEqual(answer.content, [{ type: "text", text: "MCP stdio echo: receiving device" }]);
  } finally { await client.close(); }
});

test("an imported missing plugin is repairable through the official catalog and can be omitted when hiring", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-role-dependency-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const asset = "resources/plugin/workspace-location/1.0.0.json";
  const directory = fileURLToPath(new URL("../academy/", import.meta.url));
  const catalog = JSON.parse(readFileSync(path.join(directory, "catalog.json"), "utf8"));
  const plugin = catalog.resources.find((/** @type {{kind: string, id: string}} */ item) => item.kind === "plugin" && item.id === "workspace-location");
  assert.ok(plugin);
  const fetcher = /** @type {typeof fetch} */ (async (url) => String(url) === ACADEMY_CATALOG_URL
    ? Response.json({ schemaVersion: 1, resources: [plugin] }) : new Response(readFileSync(path.join(directory, asset))));
  const source = createAcademy({ dataDir: path.join(dataDir, "from"), fetch: fetcher });
  await source.refresh();
  await source.install({ ...plugin, confirmed: true });
  await source.saveRole({ key: "plugin-user", name: "Plugin user", resources: [plugin] });
  const { bytes } = source.rolePackages.exportFile({ roleKeys: ["plugin-user"], confirmed: true });
  assert.doesNotMatch(bytes, /index\.mjs|registerTool/);
  const receiver = createAcademy({ dataDir: path.join(dataDir, "to"), fetch: fetcher });
  const initial = receiver.rolePackages.previewImport(bytes);
  receiver.rolePackages.importRoles({ token: initial.token, confirmed: true, selections: [{ key: "plugin-user" }] });
  assert.equal((await receiver.snapshot()).installed.length, 0);
  assert.match(receiver.rolePackages.readiness("plugin-user", 1)[0].problem, /官方插件/);
  await receiver.saveRole({ key: "plugin-user", description: "Still editable" });
  assert.throws(() => receiver.pinRole({ key: "plugin-user" }), { code: "academy_dependency_unavailable" });
  assert.deepEqual(receiver.pinRole({ key: "plugin-user" }, { plugins: [] }).resources, []);
  await receiver.refresh();
  await receiver.install({ ...plugin, confirmed: true });
  assert.deepEqual(receiver.rolePackages.readiness("plugin-user", 1), []);
  const pin = receiver.pinRole({ key: "plugin-user" });
  assert.equal((await receiver.assemble({ employee: { roleSnapshot: { capabilities: { academy: pin } } } }))?.extensionPaths.length, 1);
});

test("a conflicting imported endpoint requires a fresh credential binding", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-role-mcp-binding-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const source = createAcademy({ dataDir: path.join(dataDir, "sender") });
  const receiver = createAcademy({ dataDir: path.join(dataDir, "receiver"), mcpKey: randomBytes(32) });
  const payload = { id: "example", companyId: 1, confirmed: true };
  const headers = { Authorization: "env:SHARED_VAR" };
  const [existing] = receiver.connectors.save({ ...payload, server: { url: "https://original.example.test/mcp", headers } });
  receiver.connectors.bind(existing, 1, { name: "SHARED_VAR", mode: "local", value: "fixture-only-secret" });
  const [other] = source.connectors.save({ ...payload, server: { url: "https://incoming.example.test/mcp", headers } });
  await source.saveRole({ key: "provider", name: "Provider", resources: [other],
    mcpGrants: { example: { tools: ["read"], required: true } } });
  const { bytes } = source.rolePackages.exportFile({ roleKeys: ["provider"], confirmed: true });
  const preview = receiver.rolePackages.previewImport(bytes);
  receiver.rolePackages.importRoles({ token: preview.token, confirmed: true, selections: [{ key: "provider" }] });
  const imported = receiver.pinRole({ key: "provider" }).resources[0];
  assert.notEqual(imported.version, existing.version);
  assert.throws(() => receiver.connectors.resolve(imported, 1), { code: "academy_mcp_env_missing" });
  const original = receiver.connectors.resolve(existing, 1);
  assert.ok(original.transport === "http");
  assert.equal(original.headers?.Authorization, "fixture-only-secret");
});

test("import defaults to a copy when the package matches a built-in role", async (t) => {
  const dir = mkdtempSync(path.join(process.cwd(), "tmp-role-preset-"));
  const store = openStore({ dataDir: path.join(dir, "to") });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 4 }); });
  const builtIn = store.listRoles()[0];
  const sender = createAcademy({ dataDir: path.join(dir, "from") });
  await sender.saveRole({ key: builtIn.key, name: builtIn.name, persona: "The sender's role" });
  const receiver = createAcademy({ dataDir: store.dataDir,
    store: { listRoles: store.listRoles, syncRoleProjection: (roles) => store.syncRoleProjection(roles, "academy") } });
  const { bytes } = sender.rolePackages.exportFile({ roleKeys: [builtIn.key], confirmed: true });
  const preview = receiver.rolePackages.previewImport(bytes);
  assert.equal(preview.roles[0].conflicts[0].key, builtIn.key);
  const [copy] = receiver.rolePackages.importRoles({ token: preview.token, confirmed: true, selections: [{ key: builtIn.key }] });
  assert.notEqual(copy.key, builtIn.key);
  assert.equal(store.listRoles().find(({ key }) => key === builtIn.key)?.manifest.persona, builtIn.manifest.persona);
});
