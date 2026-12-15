import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openNetworkSettings } from "../src/main/network-settings.mjs";

test("network settings apply system by default and persist a validated manual proxy", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cubicle-network-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  /** @type {import('electron').ProxyConfig[]} */
  const applied = [];
  const settings = await openNetworkSettings({ dataDir, apply: async (config) => { applied.push(config); } });
  assert.deepEqual(settings.get(), { mode: "system", proxyUrl: "" });
  assert.deepEqual(applied, [{ mode: "system" }]);
  for (const proxyUrl of ["server:1234", "http://user:pass@server", "https://server/path", "http://proxy;DIRECT", "http://server,other"]) {
    await assert.rejects(settings.set({ mode: "manual", proxyUrl }), { code: "invalid_proxy_url" });
  }
  const manual = { mode: "manual", proxyUrl: "https://proxy.example:8443" };
  await settings.set(manual);
  const reopened = await openNetworkSettings({ dataDir, apply: async (config) => { applied.push(config); } });
  assert.deepEqual(reopened.get(), manual);
  assert.deepEqual(applied.at(-1), { mode: "fixed_servers", proxyRules: manual.proxyUrl });
  const direct = await reopened.set({ mode: "direct", proxyUrl: manual.proxyUrl });
  assert.deepEqual(applied.at(-1), { mode: "direct" });
  assert.deepEqual(direct, { mode: "direct", proxyUrl: "" });
});

test("failed proxy application retains the saved configuration and allows the next save", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cubicle-network-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const settings = await openNetworkSettings({ dataDir, apply: async ({ mode }) => {
    if (mode === "fixed_servers") throw new Error("proxy unavailable");
  } });
  await assert.rejects(settings.set({ mode: "manual", proxyUrl: "http://proxy.example:3128" }), /proxy unavailable/);
  assert.deepEqual(settings.get(), { mode: "system", proxyUrl: "" });
  assert.deepEqual(await settings.set({ mode: "direct" }), { mode: "direct", proxyUrl: "" });
});
