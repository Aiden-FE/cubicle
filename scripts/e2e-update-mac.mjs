import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { signMacUpdate } from "../src/main/mac-update-signature.mjs";
import { createMacUpdates } from "../src/main/mac-updates.mjs";

const fixtureVersion = "0.1.99";
const script = fileURLToPath(import.meta.url);

/** @param {string} file */
async function exists(file) {
  try { await access(file); return true; } catch { return false; }
}

/** @param {() => Promise<boolean>} predicate @param {string} message */
async function waitFor(predicate, message) {
  const deadline = Date.now() + 90_000;
  do {
    if (await predicate()) return;
    await delay(300);
  } while (Date.now() < deadline);
  assert.fail(message);
}

/** @param {string} bundle */
function bundleVersion(bundle) {
  return execFileSync("/usr/libexec/PlistBuddy", ["-c", "Print :CFBundleShortVersionString", path.join(bundle, "Contents", "Info.plist")], { encoding: "utf8" }).trim();
}

if (process.argv[2] === "--worker") {
  const [resourcesPath, dataDir, archive, signaturePath, target] = process.argv.slice(3);
  const updater = createMacUpdates({
    resourcesPath, dataDir, version: fixtureVersion,
    async fetch(url) {
      if (url.endsWith("/latest")) {
        const response = new Response(null, { status: 200 });
        Object.defineProperty(response, "url", { value: `https://github.com/Aiden-FE/cubicle/releases/tag/v${target}` });
        return response;
      }
      if (url.endsWith(".sig")) return new Response(new Uint8Array(await readFile(signaturePath)));
      const stream = Readable.toWeb(createReadStream(archive));
      return new Response(/** @type {ReadableStream<Uint8Array>} */ (stream), {
        headers: { "content-length": String((await stat(archive)).size) },
      });
    },
  });
  assert.equal(await updater.check(), target);
  await updater.download(() => {});
  await updater.install();
} else {
  assert.equal(process.platform, "darwin");
  assert.equal(process.arch, "x64");
  const candidate = path.resolve(process.argv[2] || "dist/package/mac/Cubicle.app");
  const target = bundleVersion(candidate);
  const work = await mkdtemp(path.join(tmpdir(), "cubicle-mac-upgrade-"));
  const dataDir = path.join(work, "data");
  await mkdir(path.join(dataDir, "settings"), { recursive: true });
  await writeFile(path.join(dataDir, "settings", "app-updates.json"), "false\n");
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const previousOutput = path.join(work, "previous");
  execFileSync(process.execPath, [
    "node_modules/electron-builder/cli.js", "--mac", "--x64", "--dir", "--publish", "never",
    `--config.directories.output=${previousOutput}`, `--config.extraMetadata.version=${fixtureVersion}`,
  ], { env: { ...process.env, CUBICLE_MAC_UPDATE_PUBLIC_KEY: publicKey }, stdio: "inherit", timeout: 240_000 });
  const previous = path.join(previousOutput, "mac", "Cubicle.app");
  assert.equal(bundleVersion(previous), fixtureVersion);
  const previousBinary = path.join(previous, "Contents", "MacOS", "cubicle");
  const previousApp = spawn(previousBinary, { env: { ...process.env, CUBICLE_DATA_DIR: dataDir }, stdio: "inherit" });
  const previousExit = new Promise((resolve, reject) => {
    previousApp.once("error", reject);
    previousApp.once("exit", resolve);
  });
  try {
    await waitFor(() => exists(path.join(dataDir, "agenthost.pid.json")), "Previous app did not open its data directory");
  } finally {
    previousApp.kill();
    await previousExit;
  }
  const oldDatabase = path.join(dataDir, "cubicle.db");
  assert.ok(await exists(oldDatabase));
  const archive = path.join(work, "Cubicle-mac-x64.zip");
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--keepParent", candidate, archive]);
  const signature = path.join(work, "release.sig");
  await writeFile(signature, await signMacUpdate(target, archive, privateKey));
  execFileSync(process.execPath, [script, "--worker", path.join(previous, "Contents", "Resources"), dataDir, archive, signature, target], { stdio: "inherit", timeout: 180_000 });
  const installRecord = path.join(dataDir, "updates", "install-target");
  await waitFor(async () => bundleVersion(previous) === target && !await exists(installRecord), "The updated app did not reopen the original data directory");
  assert.ok(await exists(oldDatabase));
  console.log(`macOS x64 updated ${fixtureVersion} → ${target} and reopened the same data directory.`);
}
