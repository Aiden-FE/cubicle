import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";
import { hash } from "../src/host/academy/catalog.mjs";

/** @param {import("node:test").TestContext} t @param {number} [count] */
async function fixture(t, count = 4) {
  const dataDir = mkdtempSync("tmp-academy-batch-");
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const artifacts = new Map();
  const failed = new Set();
  const reads = new Map();
  const resources = Array.from({ length: count }, (_, i) => {
    const id = "bulk-" + i,
      version = "1.0.0";
    const url =
      "https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/skill/" + id + "/1.0.0.json";
    const bytes = JSON.stringify({ schemaVersion: 1, kind: "skill", id, version, files: { "SKILL.md": id } });
    artifacts.set(url, bytes);
    return { kind: "skill", id, version, name: id, url, sha256: hash(bytes) };
  });
  /** @type {typeof fetch} */
  const fetcher = async (url) => {
    if (url === ACADEMY_CATALOG_URL) return Response.json({ schemaVersion: 1, resources });
    reads.set(url, (reads.get(url) || 0) + 1);
    return new Response(failed.has(url) ? "bad" : artifacts.get(url));
  };
  const open = () => createAcademy({ dataDir, fetch: fetcher });
  const academy = open();
  await academy.refresh();
  return { academy, resources, failed, reads, open };
}

test("confirmed skill batch deduplicates, reuses installed versions and retries only failed downloads", async (t) => {
  const { academy, resources, failed, reads } = await fixture(t);
  await academy.install({ ...resources[0], confirmed: true });
  failed.add(resources[1].url);
  const request = { installs: [...resources, resources[0]] };
  assert.throws(() => academy.batches.submit(request));
  const job = academy.batches.submit({ ...request, confirmed: true });
  await academy.batches.idle();
  assert.equal((await academy.snapshot()).installed.length, 3);
  assert.equal(academy.batches.detail(job.id).items.filter((i) => i.status === "failed").length, 1);
  failed.clear();
  academy.batches.retry(job.id);
  await academy.batches.idle();
  assert.equal((await academy.snapshot()).installed.length, 4);
  assert.deepEqual(
    resources.map((r) => reads.get(r.url)),
    [1, 2, 1, 1],
  );
  assert.deepEqual((await academy.snapshot()).roles, []);
});

test("install and assign keeps per-role exclusions on retry and rejects overflow before installation", async (t) => {
  const { academy, resources, failed } = await fixture(t, 165);
  const seed = resources.slice(0, 115);
  academy.batches.submit({ confirmed: true, installs: seed });
  await academy.batches.idle();
  for (const [key, count] of /** @type {const} */ ([
    ["dev", 115],
    ["arch", 80],
    ["qa", 60],
  ]))
    await academy.saveRole({ key, name: key, resources: seed.slice(0, count) });
  const installs = resources.slice(115);
  const changes = installs.map((ref) => ({ slot: "skill:" + ref.id, before: null, after: { ref } }));
  const submit = (dev = 20) =>
    academy.batches.submit({
      confirmed: true,
      installs,
      targets: [
        { key: "dev", changes: changes.slice(0, dev) },
        { key: "arch", changes: changes.slice(0, 20) },
        { key: "qa", changes: changes.slice(0, 20) },
      ],
    });
  assert.throws(() => submit(), /128/);
  for (const entry of installs.slice(0, 3)) failed.add(entry.url);
  const job = submit(13);
  await academy.batches.idle();
  const counts = () => academy.listConfigs().map((role) => role.resources.length);
  assert.deepEqual(counts(), [125, 97, 77]);
  failed.clear();
  academy.batches.retry(job.id);
  await academy.batches.idle();
  assert.deepEqual(counts(), [128, 100, 80]);
  assert.equal((await academy.snapshot()).installed.length, 165);
});

test("MCP grant and built-in changes preserve other role settings and affect new hires only", async (t) => {
  const { academy } = await fixture(t);
  const [ref] = academy.connectors.save({
    id: "repo",
    companyId: 1,
    server: { url: "http://127.0.0.1:4123/mcp" },
    confirmed: true,
  });
  const grant = { tools: ["list", "push"], required: false };
  await academy.saveRole({
    key: "dev",
    name: "Dev",
    persona: "P",
    tools: ["read"],
    resources: [ref],
    mcpGrants: { repo: grant },
  });
  const prior = academy.pinRole({ key: "dev" });
  const next = { tools: ["get", "list"], required: true };
  const submit = () =>
    academy.batches.submit({
      confirmed: true,
      installs: [],
      targets: [
        {
          key: "dev",
          changes: [
            { slot: "mcp:repo", before: { ref, grant }, after: { ref, grant: next } },
            { slot: "tool:write", before: null, after: { enabled: true } },
          ],
        },
      ],
    });
  submit();
  await academy.batches.idle();
  assert.deepEqual(prior.mcpGrants?.repo, grant);
  const hired = academy.pinRole({ key: "dev" });
  assert.deepEqual(hired.mcpGrants?.repo, next);
  assert.deepEqual(hired.tools, ["read", "write"]);
  assert.equal(hired.persona, "P");
});

test("127 references leave one shared slot for a plugin or connector and do not limit tools", async (t) => {
  const { academy, resources } = await fixture(t, 127);
  academy.batches.submit({ confirmed: true, installs: resources });
  await academy.batches.idle();
  await academy.saveRole({ key: "full", name: "Full", resources });
  const [ref] = academy.connectors.save({
    id: "repo",
    companyId: 1,
    server: { url: "http://127.0.0.1:4123/mcp" },
    confirmed: true,
  });
  const plugin = { ...ref, id: "ext", kind: "plugin" };
  const changes = [
    { slot: "tool:write", before: null, after: { enabled: true } },
    { slot: "mcp:repo", before: null, after: { ref, grant: { required: false, tools: ["get"] } } },
    { slot: "plugin:ext", before: null, after: { ref: plugin } },
  ];
  const submit = () => academy.batches.submit({ confirmed: true, installs: [], targets: [{ key: "full", changes }] });
  assert.throws(submit, /128/);
  changes.pop();
  submit();
  await academy.batches.idle();
  assert.equal(academy.pinRole({ key: "full" }).resources.length, 128);
  assert.deepEqual(academy.pinRole({ key: "full" }).tools, ["write"]);
});

test("queued work pauses on restart, preserves completed installs and respects later role edits", async (t) => {
  const { academy, resources, open, reads } = await fixture(t);
  await academy.saveRole({ key: "dev", name: "Dev" });
  const changes = resources.map((ref) => ({ slot: "skill:" + ref.id, before: null, after: { ref } }));
  const { id } = academy.batches.submit({ confirmed: true, installs: resources, targets: [{ key: "dev", changes }] });
  const second = academy.batches.submit({ confirmed: true, installs: [resources[1]] });
  const third = academy.batches.submit({ confirmed: true, installs: [resources[2]] });
  assert.equal(academy.batches.detail(second.id).state, "queued");
  academy.batches.cancel(second.id);
  academy.batches.pause();
  await academy.batches.idle();
  const reopened = open();
  assert.equal(reopened.batches.detail(id).state, "paused");
  assert.equal(reopened.batches.detail(second.id).state, "cancelled");
  assert.equal(reopened.batches.detail(third.id).state, "paused");
  await reopened.install({ ...resources[0], confirmed: true });
  await reopened.saveRole({ key: "dev", resources: [resources[0]], tools: ["read"] });
  reopened.batches.resume(id);
  await reopened.batches.idle();
  assert.equal(reopened.listConfigs()[0].resources.length, 4);
  assert.deepEqual(reopened.listConfigs()[0].tools, ["read"]);
  assert.equal(reads.get(resources[0].url), 1);
  assert.equal(reopened.batches.detail(id).targets[0].changes[0].status, "skipped");
  assert.equal(reopened.batches.detail(third.id).state, "paused");
});

test("cancelling an active batch stops pending work and allows the next batch to run", async (t) => {
  const { academy, resources, reads } = await fixture(t, 12);
  const job = academy.batches.submit({ confirmed: true, installs: resources.slice(0, 11) });
  const other = academy.batches.submit({ confirmed: true, installs: [resources[11]] });
  await Promise.resolve();
  assert.equal(academy.batches.detail(job.id).state, "running");
  assert.equal(academy.batches.detail(other.id).state, "queued");
  academy.batches.cancel(job.id);
  await academy.batches.idle();
  assert.equal(academy.batches.detail(job.id).state, "cancelled");
  assert.ok(academy.batches.detail(job.id).items.some((i) => i.status === "skipped"));
  assert.equal(reads.has(resources[10].url), false);
  assert.equal(academy.batches.detail(other.id).state, "done");
  assert.ok((await academy.snapshot()).installed.some((e) => e.id === resources[11].id));
});

test("resume with the original reviewed content after closing between installation and assignment", async (t) => {
  const { academy, resources, reads, open } = await fixture(t);
  await academy.saveRole({ key: "dev", name: "Dev" });
  const ref = resources[0];
  const { id } = academy.batches.submit({
    confirmed: true,
    installs: [ref],
    targets: [{ key: "dev", changes: [{ slot: "skill:" + ref.id, before: null, after: { ref } }] }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await academy.snapshot()).installed.length, 1);
  assert.equal(academy.listConfigs()[0].resources.length, 0);
  academy.batches.pause();
  await academy.batches.idle();
  const next = open();
  assert.equal(next.listConfigs()[0].resources.length, 0);
  next.batches.resume(id);
  await next.batches.idle();
  assert.equal(next.listConfigs()[0].resources[0].sha256, ref.sha256);
  assert.equal(reads.get(ref.url), 1);
});

test("the latest role change survives thirty later installs, reopening and manual edits", async (t) => {
  const { academy, resources, open } = await fixture(t);
  await academy.saveRole({ key: "dev", name: "Dev" });
  const { id } = academy.batches.submit({
    confirmed: true,
    installs: resources,
    targets: [
      {
        key: "dev",
        changes: [
          ...resources.slice(0, 2).map((ref) => ({ slot: "skill:" + ref.id, before: null, after: { ref } })),
          { slot: "tool:read", before: null, after: { enabled: true } },
        ],
      },
    ],
  });
  for (let n = 0; n < 30; n++) academy.batches.submit({ confirmed: true, installs: [resources[3]] });
  await academy.batches.idle();
  const next = open();
  assert.equal(next.batches.list().length, 30);
  assert.equal(
    next.batches.list().some((j) => j.id === id),
    false,
  );
  await next.saveRole({ key: "dev", resources: [resources[0], resources[3]], tools: ["write", "read"] });
  assert.equal(next.batches.undoInfo()?.id, id);
  const result = next.batches.undo(id);
  assert.equal(result[0].changes.filter((c) => c.status === "skipped").length, 1);
  const saved = next.pinRole({ key: "dev" });
  assert.deepEqual(saved.tools, ["write"]);
  assert.deepEqual(
    saved.resources.map((r) => r.id),
    ["bulk-3"],
  );
  assert.equal((await next.snapshot()).installed.length, 4);
  assert.equal(next.batches.undoInfo(), null);
  assert.throws(() => next.batches.undo(id));
});

test("undo rolls back only applied changes of the latest batch, including versions and grants", async (t) => {
  const { academy, resources, failed } = await fixture(t);
  const [ref] = academy.connectors.save({
    id: "repo",
    companyId: 1,
    server: { url: "http://127.0.0.1:4123/mcp" },
    confirmed: true,
  });
  const [v2] = academy.connectors.save({
    id: "repo",
    base: ref,
    companyId: 1,
    server: { url: "http://127.0.0.1:4124/mcp" },
    confirmed: true,
  });
  const grant = { tools: ["get"], required: false };
  await academy.saveRole({ key: "dev", name: "Dev", resources: [ref], mcpGrants: { repo: grant } });
  const earlier = academy.batches.submit({
    confirmed: true,
    installs: [],
    targets: [{ key: "dev", changes: [{ slot: "tool:read", before: null, after: { enabled: true } }] }],
  });
  failed.add(resources[0].url);
  const latest = academy.batches.submit({
    confirmed: true,
    installs: resources,
    targets: [
      {
        key: "dev",
        changes: [
          ...resources.map((ref) => ({ slot: "skill:" + ref.id, before: null, after: { ref } })),
          {
            slot: "mcp:repo",
            before: { ref, grant },
            after: { ref: v2, grant: { required: true, tools: ["get", "set"] } },
          },
        ],
      },
    ],
  });
  await academy.batches.idle();
  const changed = academy.pinRole({ key: "dev" });
  assert.equal(changed.resources.length, 4);
  assert.equal(changed.resources[0].version, v2.version);
  assert.throws(() => academy.batches.undo(earlier.id));
  const restored = academy.batches.undo(latest.id);
  assert.equal(restored[0].changes.length, 4);
  const role = academy.pinRole({ key: "dev" });
  assert.equal(role.resources.length, 1);
  assert.equal(role.resources[0].version, ref.version);
  assert.deepEqual(role.tools, ["read"]);
  assert.deepEqual(role.mcpGrants?.repo, grant);
  assert.equal(academy.batches.undoInfo(), null);
  assert.throws(() => academy.batches.undo(earlier.id));
});

test("retry allows excluding an individual failed assignment after capacity changes", async (t) => {
  const { academy, resources, failed } = await fixture(t, 130);
  const seed = resources.slice(0, 128);
  academy.batches.submit({ confirmed: true, installs: seed });
  await academy.batches.idle();
  await academy.saveRole({ key: "dev", name: "Dev", resources: seed.slice(0, 126) });
  const installs = resources.slice(128);
  for (const r of installs) failed.add(r.url);
  const changes = installs.map((ref) => ({ slot: "skill:" + ref.id, before: null, after: { ref } }));
  const job = academy.batches.submit({ confirmed: true, installs, targets: [{ key: "dev", changes }] });
  await academy.batches.idle();
  await academy.saveRole({ key: "dev", resources: seed.slice(0, 127) });
  failed.clear();
  assert.throws(() => academy.batches.retry(job.id), /128/);
  academy.batches.retry({ id: job.id, exclude: ["dev/skill:bulk-128"] });
  await academy.batches.idle();
  const final = academy.pinRole({ key: "dev" });
  assert.equal(final.resources.length, 128);
  assert.ok(final.resources.some((r) => r.id === "bulk-129"));
  assert.ok(!final.resources.some((r) => r.id === "bulk-128"));
});

test("a role form opened before a background assignment cannot overwrite that assignment", async (t) => {
  const { academy, resources } = await fixture(t);
  const initial = await academy.saveRole({ key: "dev", name: "Dev" });
  const ref = resources[0];
  academy.batches.submit({
    confirmed: true,
    installs: [ref],
    targets: [{ key: "dev", changes: [{ slot: "skill:" + ref.id, before: null, after: { ref } }] }],
  });
  await academy.batches.idle();
  await assert.rejects(academy.saveRole({ ...initial, name: "Renamed", expected: initial }), /重新打开/);
  assert.equal(academy.pinRole({ key: "dev" }).resources.length, 1);
});
