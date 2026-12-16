import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hash, readArtifact } from "../src/host/academy/catalog.mjs";
import { createLocalAcademy } from "../src/host/academy/local-resources.mjs";
import { createAcademy } from "../src/host/academy/native.mjs";
import { printChecks, readJson } from "./e2e-harness.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const outputRoot = path.join(root, "tmp", "e2e-role-resources");
await mkdir(outputRoot, { recursive: true });
const outDir = await mkdtemp(path.join(outputRoot, "run-"));
const dataDir = path.join(outDir, "data");
const [mode, packagePath] = process.argv.slice(2);
assert.ok(!mode || ((mode === "--export" || mode === "--receive") && packagePath), "Use --export or --receive with a role package path");
if (mode !== "--export") assert.ok(existsSync(path.join(root, "dist/renderer/index.html")), "Run npm run build:renderer first");

/** @param {string} directory */
function seedResources(directory) {
  const local = createLocalAcademy(directory);
  /** @param {"skill"|"mcp"|"plugin"} kind @param {number} index @param {string} version */
  function seed(kind, index, version = "1.0.0") {
    const id = `fixture-${kind}-${String(index).padStart(3, "0")}`;
    const content = kind === "skill" ? { files: { "SKILL.md": "Role selection fixture", "attachments/guide.txt": "Shared Academy fixture\n" } }
      : kind === "mcp" ? { server: { transport: "http", url: "http://127.0.0.1:1/mcp" } }
        : { entry: "index.mjs", pi: "1.8.0", files: { "index.mjs": "export default function () {}" } };
    const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind, id, version, ...content }));
    const entry = {
      id, kind, version, name: id, categories: [index < 13 ? "研发" : "运营"],
      description: "Role selection fixture", sha256: hash(bytes),
      url: `https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/${kind}/${id}/${version}.json`,
      ...("pi" in content ? { pi: content.pi } : {}),
    };
    local.publish(entry, bytes, readArtifact(bytes, entry));
  }
  for (let index = 1; index <= 100; index++) seed("skill", index);
  seed("skill", 1, "2.0.0");
  for (let index = 1; index <= 15; index++) seed("mcp", index);
  for (let index = 1; index <= 5; index++) seed("plugin", index);
}

const electron = String(createRequire(import.meta.url)("electron"));
/** @param {"create"|"verify"} phase @param {string} dataDir @param {"single"|"all"} [selection] */
async function launch(phase, dataDir, selection) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  Object.assign(env, {
    CUBICLE_DATA_DIR: dataDir,
    CUBICLE_E2E_OUT_DIR: outDir,
    CUBICLE_E2E_PHASE: phase,
    CUBICLE_E2E_ROLE_SELECTION: selection ?? "",
    CUBICLE_E2E_MCP_ACCESS: "receiving-device-mcp-fixture",
    CUBICLE_E2E_RUNNER: "scripts/e2e-role-resources-runner.mjs",
  });
  const code = await new Promise((resolve, reject) => {
    const sandboxFlags = process.platform === "win32" ? ["--no-sandbox"] : [];
    const child = spawn(electron, [...sandboxFlags, path.join(root, "src/main/index.mjs"), "--cubicle-e2e"], {
      cwd: root, env, stdio: "inherit", windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), 150_000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("exit", (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });
  const evidence = path.join(outDir, phase === "create" ? "role-resources.json" : `role-import-${selection}.json`);
  console.log(evidence);
  const passed = printChecks(phase, await readJson(evidence));
  assert.ok(code === 0 && passed, `Electron exited ${code} during ${phase}`);
}
const packageFile = path.join(outDir, "shared.cubicle-role");
if (mode === "--receive") {
  await copyFile(path.resolve(packagePath), packageFile);
} else {
  seedResources(dataDir);
  if (mode === "--export") await writePortableFixture(packageFile, dataDir);
  else await launch("create", dataDir);
}
if (mode === "--export") {
  await mkdir(path.dirname(path.resolve(packagePath)), { recursive: true });
  await copyFile(packageFile, path.resolve(packagePath));
} else {
  await launch("verify", path.join(outDir, "receiver-single"), "single");
  await launch("verify", path.join(outDir, "receiver-all"), "all");
}

/** @param {string} file @param {string} directory */
async function writePortableFixture(file, directory) {
  const academy = createAcademy({ dataDir: directory });
  const { installed } = await academy.snapshot();
  const skills = installed.filter(({ kind, id, version }) =>
    kind === "skill" && version === "1.0.0" && Number(id.slice(-3)) <= 12);
  const unique = installed.find(({ id }) => id === "fixture-skill-099");
  assert.equal(skills.length, 12);
  assert.ok(unique);
  const [connector] = academy.connectors.save({
    id: "electron-fixture", companyId: 1, confirmed: true,
    server: { transport: "http", url: "http://127.0.0.1:1/mcp", headers: { Authorization: "env:MCP_EXPORT_TOKEN" } },
  });
  await academy.saveRole({
    key: "picker-fixture", name: "Picker fixture", resources: [...skills, connector],
    mcpGrants: { "electron-fixture": { tools: ["read_fixture"], required: false } },
  });
  await academy.saveRole({
    key: "picker-author", name: "Author fixture", resources: [skills[0], unique, connector],
    mcpGrants: { "electron-fixture": { tools: ["write_fixture"], required: true } },
  });
  const roleKeys = ["picker-fixture", "picker-author"];
  const { findings } = academy.rolePackages.previewExport({ roleKeys });
  assert.deepEqual(findings.map(({ kind }) => kind), ["internal"]);
  const { bytes } = academy.rolePackages.exportFile({ roleKeys, exclusions: findings.map(({ id }) => id), confirmed: true });
  await writeFile(file, bytes, { mode: 0o600 });
  console.log("Exported two roles with shared skills and different tool grants using the Academy host.");
}
