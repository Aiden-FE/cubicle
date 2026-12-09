import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startMockModelServer05 } from "./e2e-05-mock-server.mjs";
import { readJson, printChecks } from "./e2e-harness.mjs";
import { seedModelLibrary } from "./e2e-models.mjs";
import { ACADEMY_CATALOG_URL, createAcademy } from "../src/host/academy/native.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const packaged = process.argv.includes("--packaged");
const windows = process.platform === "win32";
const packageExe = windows
  ? path.join(root, "dist/package/win-unpacked/cubicle.exe")
  : ["Cubicle", "cubicle"].map((name) => path.join(root, "dist/package/mac/Cubicle.app/Contents/MacOS", name)).find(existsSync);
const electron = packaged ? packageExe : String(createRequire(import.meta.url)("electron"));
assert.ok(electron && existsSync(electron), `Packaged Cubicle executable missing from ${path.join(root, "dist/package")}`);
const evidenceRoot = path.join(root, "tmp", "e2e-embedded");
await mkdir(evidenceRoot, { recursive: true });
const outDir = await mkdtemp(path.join(evidenceRoot, packaged ? "packaged-" : "dev-"));
const dataDir = path.join(outDir, "data");
const shellTool = windows ? "powershell" : "bash";
const shellCommand = windows
  ? "git --version; git add -- deliverable.md; git commit -m 'Cubicle fixture'"
  : "git --version && git add -- deliverable.md && git commit -m 'Cubicle fixture'";
const sessionMarker = "cubicle embedded session fixture";
let resumedModelContext = false;
let pluginEvidence = "";
const model = await startMockModelServer05({ reply(messages) {
  const userMessages = messages.filter((message) => message?.role === "user").map((message) => JSON.stringify(message.content));
  if (userMessages.at(-1)?.includes(sessionMarker)) {
    if (userMessages.at(-1)?.includes(`${sessionMarker} resume`)) {
      resumedModelContext = userMessages.slice(0, -1).some((text) => text.includes(`${sessionMarker} first`));
    }
    return { frames: [{ content: "Session proof received." }, { finish: "stop" }] };
  }
  const toolResults = messages.filter((message) => message?.role === "tool").length;
  if (toolResults >= 3) {
    const pluginResult = messages.filter((message) => message?.role === "tool")[0];
    pluginEvidence = JSON.stringify(pluginResult);
    return { frames: [{ content: "The fixture is ready for review." }, { finish: "stop" }] };
  }
  const calls = [
    { id: "fixture_plugin", name: "cubicle_workspace_location", args: "{}" },
    { id: "fixture_write", name: "write", args: JSON.stringify({ path: "deliverable.md", content: "Embedded Cubicle\n" }) },
    { id: "fixture_commit", name: shellTool, args: JSON.stringify({ command: shellCommand }) },
  ];
  const toolCall = calls[toolResults];
  return { frames: [{ toolCall }, { finish: "tool_calls" }] };
} });

try {
  seedModelLibrary(dataDir, { baseUrl: model.baseUrl, modelId: "cubicle-e2e-05-model" });
  // PRs use the checkout's unchanged resource bytes. Release jobs use GitHub Raw.
  const liveCatalog = process.argv.includes("--live-catalog");
  const fetchFixture = /** @type {typeof globalThis.fetch} */ (async (url) => {
    if (String(url) === ACADEMY_CATALOG_URL) return new Response(await readFile(path.join(root, "academy/catalog.json")));
    const suffix = String(url).split("/main/academy/resources/")[1];
    assert.match(suffix, /^[a-z]+\/[a-z0-9-]+\/[0-9.]+\.json$/);
    return new Response(await readFile(path.join(root, "academy/resources", suffix)));
  });
  const academy = createAcademy({ dataDir, fetch: liveCatalog ? globalThis.fetch : fetchFixture });
  const { resources, catalogError } = await academy.refresh();
  assert.equal(catalogError, null);
  for (const resource of resources) {
    await academy.install({ ...resource, confirmed: true });
  }
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  if (packaged) {
    for (const key of Object.keys(env)) {
      if (/^(PATH|GIT_.*|NODE_PATH|NODE_OPTIONS)$/i.test(key)) delete env[key];
    }
    env.PATH = windows ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/bin";
  }
  Object.assign(env, {
    CUBICLE_DATA_DIR: dataDir,
    CUBICLE_E2E_OUT_DIR: outDir,
    CUBICLE_E2E_RUNNER: "scripts/e2e-embedded-runner.mjs",
    CUBICLE_TEST_PACKAGED: packaged ? "1" : "0",
    CUBICLE_TEST_SESSION_MARKER: sessionMarker,
  });
  const args = [
    ...(windows ? ["--no-sandbox"] : []),
    ...(packaged ? [] : [path.join(root, "src/main/index.mjs")]),
    "--cubicle-e2e",
  ];
  for (const [phase, filename] of [["create", "embedded.json"], ["verify", "restart.json"]]) {
    const code = await new Promise((resolve, reject) => {
      const child = spawn(electron, args, {
        env: { ...env, CUBICLE_E2E_PHASE: phase }, cwd: outDir, stdio: "inherit", windowsHide: true,
      });
      const timer = setTimeout(() => { child.kill(); }, 240_000);
      child.on("error", (error) => { clearTimeout(timer); reject(error); });
      child.on("exit", (exitCode) => { clearTimeout(timer); resolve(exitCode); });
    });
    const evidence = await readJson(path.join(outDir, filename));
    console.log(`Evidence: ${path.join(outDir, filename)}`);
    const passed = printChecks(phase, evidence) && evidence?.ok && code === 0;
    if (!passed) {
      const hostLog = await readFile(path.join(dataDir, "agenthost.log"), "utf8").catch(() => "");
      console.error(`Model tool-result counts ${JSON.stringify(model.requests.map(({ toolResults }) => toolResults))}`);
      if (hostLog) console.error(hostLog.slice(-4000));
    }
    assert.ok(passed, `Electron exited ${code} in ${phase}`);
  }
  assert.ok(resumedModelContext, "The restarted model request omitted the previous conversation");
  assert.ok(model.requests.some(({ toolResults }) => toolResults >= 3), "Model did not receive the three tool results");
  assert.match(pluginEvidence, /worktrees[\\/]/i, "The Academy plugin did not return a worktree directory");
} finally {
  await model.close();
}
