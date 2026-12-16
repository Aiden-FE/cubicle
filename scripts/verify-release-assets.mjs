import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { verifyMacUpdate } from "../src/main/mac-update-signature.mjs";

const [tag] = process.argv.slice(2);
assert.match(tag ?? "", /^v\d+\.\d+\.\d+$/);
const version = tag.slice(1);
const repository = process.env.GITHUB_REPOSITORY ?? "Aiden-FE/cubicle";
const release = JSON.parse(execFileSync("gh", ["api", `repos/${repository}/releases/tags/${tag}`], { encoding: "utf8" }));
assert.equal(release.tag_name, tag);
assert.equal(release.draft, false);
assert.equal(release.prerelease, false);

/** @type {{name: string, state: string, size: number, digest: string}[]} */
const assets = release.assets;
const installer = `Cubicle-Setup-${version}-x64.exe`;
const macZip = "Cubicle-mac-x64.zip";
const assetsExpected = [installer, `${installer}.blockmap`, "latest.yml", macZip, `${macZip}.sig`];
assert.deepEqual(assets.map(({ name }) => name).sort(), assetsExpected.sort());

/** @param {string} file @param {string} algorithm @param {"hex" | "base64"} encoding */
async function checksum(file, algorithm, encoding) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest(encoding);
}

for (const { name, state, size, digest } of assets) {
  assert.equal(state, "uploaded");
  assert.equal((await stat(name)).size, size);
  assert.equal("sha256:" + await checksum(name, "sha256", "hex"), digest);
  console.log(`Published ${name} matches the uploaded artifact.`);
}

const metadata = (await readFile("latest.yml", "utf8")).split(/\r?\n/).map((line) => line.trim());
const installerHash = await checksum(installer, "sha512", "base64");
assert.ok(metadata.includes(`version: ${version}`) && metadata.includes(`path: ${installer}`));
assert.ok(metadata.includes(`size: ${(await stat(installer)).size}`));
assert.deepEqual(metadata.filter((line) => line.startsWith("sha512:")), [`sha512: ${installerHash}`, `sha512: ${installerHash}`]);

const keyEntries = execFileSync("unzip", ["-Z1", macZip], { encoding: "utf8" }).split(/\r?\n/)
  .filter((entry) => /^cubicle\.app\/contents\/resources\/mac-update-public\.pem$/i.test(entry));
assert.equal(keyEntries.length, 1, "The macOS ZIP must contain one embedded update key.");
const embeddedKey = execFileSync("unzip", ["-p", macZip, keyEntries[0]], { encoding: "utf8" });
const releaseKey = process.env.CUBICLE_MAC_UPDATE_PUBLIC_KEY;
assert.ok(releaseKey);
assert.deepEqual(
  createPublicKey(embeddedKey).export({ type: "spki", format: "der" }),
  createPublicKey(releaseKey).export({ type: "spki", format: "der" }),
);
assert.ok(await verifyMacUpdate(version, macZip, embeddedKey, await readFile(`${macZip}.sig`)));
console.log(`Verified Windows update metadata and the macOS ZIP signature for ${tag}.`);
