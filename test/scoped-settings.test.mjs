import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openStore } from "../src/host/store.mjs";
import { createScopedSettings } from "../src/host/scoped-settings.mjs";
import { createAcademy } from "../src/host/academy/native.mjs";
import { modelLibraryPath, readModelLibrary, resolveModelForManifest, saveModel, saveProvider, writePiModels } from "../src/host/models/library.mjs";

/** @param {import("node:test").TestContext} t */
function fixture(t) {
  const dataDir = mkdtempSync(path.join(tmpdir(), "cubicle-scoped-"));
  const store = openStore({ dataDir });
  t.after(() => { store.close(); rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }); });
  const companyId = store.createCompany({ name: "A" }).id;
  const groupId = store.createProjectGroup({ companyId, name: "One" }).id;
  const other = { companyId: store.createCompany({ name: "B" }).id };
  const key = randomBytes(32);
  const settings = createScopedSettings(store, () => key);
  return { store, dataDir, settings, key, company: { companyId }, project: { companyId, groupId }, other };
}

test("environment and Git fall back independently, without mutating concurrent runs or other companies", t => {
  const { settings, company, project, other, store } = fixture(t);
  const variable = { kind: "variable", name: "OFFICE_FIXTURE", value: "global" };
  settings.save({}, variable);
  settings.save(company, { ...variable, value: "company" });
  settings.save(project, { ...variable, value: "project" });
  settings.save(company, { kind: "git", name: "A", email: "a@example.test" });
  assert.equal(settings.runtime(project).identity.name, "A");
  settings.save(project, { kind: "git", name: "B", email: "b@example.test" });
  const first = settings.runtime(project);
  store.setActive(other);
  settings.save(project, { ...variable, clear: true });
  settings.save(project, { kind: "git", clear: true });
  assert.equal(first.env.OFFICE_FIXTURE, "project");
  assert.equal(first.identity.name, "B");
  assert.equal(settings.runtime(project).env.OFFICE_FIXTURE, "company");
  assert.equal(settings.runtime(project).identity.email, "a@example.test");
  assert.equal(settings.runtime(other).env.OFFICE_FIXTURE, "global");
  assert.notEqual(first.fingerprint, settings.runtime(project).fingerprint);
  assert.throws(() => settings.read({ ...project, ...other }), /不匹配/);
  assert.throws(() => settings.save(company, { ...variable, name: "git_config_global" }), /运行时/);
});

test("Shell secrets are write-only and a broken local binding cannot select an inherited account", t => {
  const { store, settings, company, project } = fixture(t);
  const variable = { kind: "variable", name: "OFFICE_TEST_TOKEN", value: "inherited-token", secret: true };
  settings.save(company, variable);
  const view = settings.save(project, { ...variable, value: "private-token" });
  assert.equal(settings.runtime(project).env.OFFICE_TEST_TOKEN, "private-token");
  assert.doesNotMatch(JSON.stringify([view, store.settingsFor(view.current)]), /private-token/);
  const layer = store.settingsFor(view.current);
  layer.variables[0].value = "invalid";
  store.saveSettings(view.current, layer);
  assert.throws(() => settings.runtime(project), /重新配置/);
});

test("legacy keys migrate once, provider overrides require independent credentials and keep employee pins", async t => {
  const { store, dataDir, settings, key, project, other, company } = fixture(t);
  const provider = { key: "test", displayName: "Test", baseUrl: "https://example.invalid", protocol: "openai-responses" };
  saveProvider(dataDir, { ...provider, apiKey: "old-secret-1234" });
  saveModel(dataDir, "test", { id: "first" });
  const derived = writePiModels(dataDir, readModelLibrary(dataDir));
  const locked = createScopedSettings(store, () => undefined);
  assert.throws(() => locked.migrate(), /解锁/);
  assert.equal(readModelLibrary(dataDir).providers[0].apiKey, "old-secret-1234");
  settings.migrate();
  assert.ok(derived && !existsSync(derived));
  assert.doesNotMatch(readFileSync(modelLibraryPath(dataDir), "utf8") + JSON.stringify(store.settingsFor("global")), /old-secret/);
  assert.equal(settings.read(other).library.providers[0].apiKey, "old-secret-1234");
  await assert.rejects(settings.model("model.provider.save", company, provider), /API Key/);
  await settings.model("model.provider.save", company, { ...provider, apiKey: "company-secret-2345" });
  await assert.rejects(settings.model("model.provider.save", company, { ...provider, baseUrl: "https://other.invalid" }), /API Key/);
  await settings.model("model.model.save", company, { providerKey: "test", id: "second" });
  await settings.model("model.defaults.set", project, { providerKey: "test", modelId: "second" });
  const reopened = createScopedSettings(store, () => key);
  reopened.migrate();
  const view = reopened.read(project);
  assert.equal(view.library.providers[0].apiKey, "company-secret-2345");
  assert.equal(view.models.defaults.modelId, "second");
  assert.doesNotMatch(JSON.stringify(view.models), /company-secret/);
  assert.equal(reopened.read(other).models.defaults.modelId, "first");
  const pins = { provider: "test", model: "first" };
  assert.equal(resolveModelForManifest(view.library, "pi", pins).model.id, "first");
  await reopened.model("model.model.delete", company, { providerKey: "test", modelId: "first" });
  assert.throws(() => resolveModelForManifest(reopened.read(project).library, "pi", pins), /重新选择/);
  await reopened.model("model.provider.delete", company, { providerKey: "test" });
  assert.equal(reopened.read(project).library.providers[0].apiKey, "old-secret-1234");
});

test("MCP global, company and project bindings resolve in order, including scoped variable references", t => {
  const { dataDir, key, settings, company, project, other } = fixture(t);
  const { connectors } = createAcademy({ dataDir, mcpKey: key });
  const [ref] = connectors.save({ id: "fixture", companyId: company.companyId, confirmed: true,
    server: { url: "https://example.invalid/mcp", headers: { Authorization: "company-secret" } } });
  const { name } = connectors.inspect(ref, company.companyId).bindings[0];
  connectors.bind(ref, 0, { name, mode: "local", value: "global-secret" });
  const { groupId, companyId } = project;
  /** @param {number} id @param {{groupId?:number,env?:NodeJS.ProcessEnv}} [context] */
  function auth(id, context) {
    const server = connectors.resolve(ref, id, context);
    assert.equal(server.transport, "http");
    return server.headers?.Authorization;
  }
  assert.equal(auth(other.companyId), "global-secret");
  assert.equal(auth(companyId, { groupId }), "company-secret");
  const bindings = connectors.snapshotBindings();
  connectors.bind(ref, companyId, { name, mode: "env", value: "OFFICE_VAR" }, { groupId });
  const previous = connectors.resolve(ref, companyId, { groupId, bindings });
  assert.equal(previous.transport, "http");
  assert.equal(previous.headers?.Authorization, "company-secret");
  assert.throws(() => auth(companyId, { groupId, env: {} }), { code: "academy_mcp_env_missing" });
  settings.save(project, { kind: "variable", name: "OFFICE_VAR", value: "project-secret", secret: true });
  assert.equal(auth(companyId, { groupId, env: settings.runtime(project).env }), "project-secret");
  connectors.bind(ref, companyId, { name, mode: "clear" }, { groupId });
  assert.equal(auth(companyId, { groupId }), "company-secret");
});
