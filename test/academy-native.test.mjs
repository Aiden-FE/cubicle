import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";

const artifactRoot = "https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/";

/** @param {string} kind @param {string} id @param {string} version @param {Record<string, unknown>} content */
function fixture(kind, id, version, content) {
  const body = JSON.stringify({ schemaVersion: 1, kind, id, version, ...content });
  const sha256 = createHash("sha256").update(body).digest("hex");
  const ref = { kind, id, version, sha256 };
  return {
    ref,
    entry: { ...ref, name: id, url: `${artifactRoot}${kind}/${id}/${version}.json` },
    body,
  };
}

/** @param {import('node:test').TestContext} t */
function dataDir(t) {
  const dir = mkdtempSync(path.join(process.cwd(), "tmp-academy-native-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("Academy only installs a confirmed, hash-matching resource version and keeps it available offline", async (t) => {
  const dir = dataDir(t);
  const skill = fixture("skill", "review", "1.0.0", {
    files: { "SKILL.md": "---\nname: review\ndescription: Review changes.\n---\nReview the diff." },
  });
  let artifactReads = 0;
  let artifactBody = `${skill.body} `;
  const academy = createAcademy({
    dataDir: dir,
    fetch: async (url) => {
      if (String(url) === ACADEMY_CATALOG_URL) return Response.json({ schemaVersion: 1, resources: [skill.entry] });
      assert.equal(url, skill.entry.url);
      artifactReads += 1;
      return new Response(artifactBody);
    },
  });

  assert.equal((await academy.refresh()).resources.length, 1);
  await assert.rejects(academy.install(skill.ref), { code: "academy_resource_unconfirmed" });
  assert.equal(artifactReads, 0);
  await assert.rejects(academy.install({ ...skill.ref, confirmed: true }), { code: "academy_hash_mismatch" });
  assert.deepEqual((await academy.snapshot()).installed, []);

  artifactBody = skill.body;
  await Promise.all([
    academy.install({ ...skill.ref, confirmed: true }),
    academy.install({ ...skill.ref, confirmed: true }),
  ]);
  assert.equal(artifactReads, 2);
  const offline = createAcademy({ dataDir: dir, fetch: async () => { throw new Error("offline"); } });
  const snapshot = await offline.refresh();
  assert.equal(snapshot.installed.length, 1);
  assert.equal(snapshot.installed[0].sha256, skill.ref.sha256);
  assert.ok(snapshot.catalogError);
  assert.equal((await offline.install({ ...skill.ref, confirmed: true })).sha256, skill.ref.sha256);
});

test("employee assembly is offline and keeps the exact role and resource versions it was hired with", async (t) => {
  const dir = dataDir(t);
  const skill1 = fixture("skill", "review", "1.0.0", { files: { "SKILL.md": "Pinned v1 skill" } });
  const skill2 = fixture("skill", "review", "2.0.0", { files: { "SKILL.md": "Updated v2 skill" } });
  const plugin = fixture("plugin", "example-tool", "1.0.0", {
    pi: ">=1.8.0 <2.0.0", entry: "entry.mjs",
    files: {
      "entry.mjs": "import { name } from './lib/tool.mjs'; export default (pi) => pi.registerTool({ name });",
      "lib/tool.mjs": "export const name = 'isolated_tool';",
    },
  });
  const mcp = fixture("mcp", "internal", "1.0.0", {
    server: { transport: "http", url: "https://example.com/mcp", headers: { Authorization: "env:MCP_TOKEN" } },
  });
  const role = fixture("role", "reviewer", "1.0.0", {
    name: "Reviewer", persona: "Look for regressions", tools: ["read"], resources: [skill1.ref, plugin.ref, mcp.ref],
  });
  const all = [skill1, skill2, plugin, mcp, role];
  const academy = createAcademy({
    dataDir: dir,
    fetch: async (url) => {
      if (String(url) === ACADEMY_CATALOG_URL) {
        const resources = all.map((item) => item === plugin ? { ...item.entry, pi: ">=1.8.0 <2.0.0" } : item.entry);
        return Response.json({ schemaVersion: 1, resources });
      }
      const item = all.find(({ entry }) => url === entry.url);
      assert.ok(item);
      return new Response(item.body);
    },
  });
  await academy.refresh();
  for (const item of all) await academy.install({ ...item.ref, confirmed: true });
  const projection = await academy.saveRole({ key: "reviewer", role: role.ref });
  assert.equal(projection.name, "Reviewer");
  assert.deepEqual(projection.tools, ["read"]);
  const pinned = academy.pinRole(projection);
  const other = academy.pinRole(await academy.saveRole({ key: "tester", name: "Tester", resources: [skill2.ref] }));
  await academy.saveRole({ key: "reviewer", persona: "New prompt", resources: [skill2.ref] });

  const offline = createAcademy({ dataDir: dir, fetch: async () => { assert.fail("assembly must not fetch"); } });
  assert.equal(offline.listRoleProjections().length, 2);
  const oldResult = await offline.assemble({ employee: { roleSnapshot: { capabilities: { academy: pinned } } }, engine: "pi" });
  const otherResult = await offline.assemble({ employee: { roleSnapshot: { capabilities: { academy: other } } }, engine: "pi" });
  assert.ok(oldResult && otherResult);
  assert.equal(oldResult.rolePersona, "Look for regressions");
  assert.equal(readFileSync(oldResult.skillPaths[0], "utf8"), "Pinned v1 skill");
  assert.equal(readFileSync(otherResult.skillPaths[0], "utf8"), "Updated v2 skill");
  assert.deepEqual(Object.keys(oldResult.mcpServers), ["internal"]);
  assert.deepEqual(otherResult.mcpServers, {});
  assert.deepEqual(otherResult.extensionPaths, []);
  assert.notEqual(oldResult.fingerprint, otherResult.fingerprint);
  const { default: extension } = await import(pathToFileURL(oldResult.extensionPaths[0]).href);
  /** @type {string[]} */
  const tools = [];
  extension({ registerTool: (/** @type {{name: string}} */ tool) => tools.push(tool.name) });
  assert.deepEqual(tools, ["isolated_tool"]);

  const update = offline.pinRole({ key: "reviewer" });
  const newResult = await offline.assemble({ employee: { roleSnapshot: { capabilities: { academy: update } } }, engine: "pi" });
  assert.ok(newResult);
  assert.equal(newResult.rolePersona, "New prompt");
  assert.notEqual(newResult.fingerprint, oldResult.fingerprint);

  writeFileSync(oldResult.extensionPaths[0], "export default () => {}", "utf8");
  await assert.rejects(offline.assemble({ employee: { roleSnapshot: { capabilities: { academy: pinned } } } }), {
    code: "academy_storage_invalid",
  });
  assert.ok(await offline.assemble({ employee: { roleSnapshot: { capabilities: { academy: other } } } }));
});

test("Academy rejects escaping and case-colliding file names and incompatible plugins", async (t) => {
  const escape = fixture("skill", "escape", "1.0.0", {
    files: { "SKILL.md": "Required entry", "../escape.txt": "Must not be extracted" },
  });
  const collision = fixture("skill", "collision", "1.0.0", {
    files: { "SKILL.md": "Required entry", "skill.md": "Colliding entry" },
  });
  const plugin = fixture("plugin", "future", "1.0.0", {
    pi: ">=2.0.0", entry: "index.mjs", files: { "index.mjs": "export default () => {}" },
  });
  const academy = createAcademy({
    dataDir: dataDir(t),
    piVersion: "1.8.0",
    fetch: async (url) => {
      if (url === ACADEMY_CATALOG_URL) {
        return Response.json({ schemaVersion: 1, resources: [escape.entry, collision.entry, { ...plugin.entry, pi: ">=2.0.0" }] });
      }
      if (url === escape.entry.url) return new Response(escape.body);
      if (url === collision.entry.url) return new Response(collision.body);
      assert.fail("must not fetch incompatible plugins");
    },
  });
  assert.equal((await academy.refresh()).resources.find((item) => item.id === "future")?.compatible, false);
  await assert.rejects(academy.install({ ...escape.ref, confirmed: true }), { code: "academy_artifact_invalid" });
  await assert.rejects(academy.install({ ...collision.ref, confirmed: true }), { code: "academy_artifact_invalid" });
  await assert.rejects(academy.install({ ...plugin.ref, confirmed: true }), { code: "academy_plugin_incompatible" });
  assert.deepEqual((await academy.snapshot()).installed, []);
});

test("the release catalog installs and assembles the checked-in role and all listed package types", async (t) => {
  const root = new URL("../academy/", import.meta.url);
  const academy = createAcademy({
    dataDir: dataDir(t),
    fetch: async (url) => {
      const prefix = ACADEMY_CATALOG_URL.replace(/catalog\.json$/, "");
      const raw = String(url);
      assert.ok(raw.startsWith(prefix));
      return new Response(readFileSync(new URL(raw.slice(prefix.length), root), "utf8"));
    },
  });
  const catalog = await academy.refresh();
  assert.equal(catalog.catalogError, null);
  assert.deepEqual(catalog.resources.map(({ kind }) => kind).sort(), ["mcp", "plugin", "role", "skill"]);
  for (const ref of catalog.resources) await academy.install({ ...ref, confirmed: true });
  const role = catalog.resources.find(({ kind }) => kind === "role");
  assert.ok(role);
  const projection = await academy.saveRole({ key: role.id, role });
  const pinned = academy.pinRole(projection);
  const assembled = await academy.assemble({ employee: { roleSnapshot: { capabilities: { academy: pinned } } } });
  assert.ok(assembled);
  assert.equal(assembled.skillPaths.length, 1);
  assert.equal(assembled.extensionPaths.length, 1);
  const { default: extension } = await import(pathToFileURL(assembled.extensionPaths[0]).href);
  const tools = new Map();
  extension({ registerTool: (/** @type {{name: string}} */ tool) => tools.set(tool.name, tool) });
  const result = await tools.get("cubicle_workspace_location").execute("test", {}, undefined, undefined, { cwd: "/workspace" });
  assert.deepEqual(result.content, [{ type: "text", text: "/workspace" }]);
});
