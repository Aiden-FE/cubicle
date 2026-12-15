import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { signMacUpdate } from "../src/main/mac-update-signature.mjs";
import { createMacUpdates } from "../src/main/mac-updates.mjs";

test("macOS 下载只接受由发行公钥验证通过且版本匹配的 ZIP", async (ctx) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cubicle-test-update-"));
  ctx.after(() => rm(dataDir, { recursive: true, force: true }));
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { format: "pem", type: "pkcs8" },
    publicKeyEncoding: { format: "pem", type: "spki" },
  });
  const archive = path.join(dataDir, "fixture.zip");
  await writeFile(archive, "archive contents");
  await writeFile(path.join(dataDir, "mac-update-public.pem"), publicKey);
  let contents = "tampered archive";
  let signature = await signMacUpdate("0.3.0", archive, privateKey);
  const updater = createMacUpdates({ dataDir, resourcesPath: dataDir, version: "0.1.0", fetch: async (url) => {
    if (url.endsWith("/latest")) {
      const result = new Response();
      Object.defineProperty(result, "url", { value: "https://github.com/Aiden-FE/cubicle/releases/tag/v0.2.0" });
      return result;
    }
    assert.match(url, /\/download\/v0\.2\.0\//);
    return new Response(url.endsWith(".sig") ? Uint8Array.from(signature) : contents);
  } });
  assert.equal(await updater.check(), "0.2.0");
  await assert.rejects(updater.download(() => {}), /签名校验失败/);
  contents = "archive contents";
  await assert.rejects(updater.download(() => {}), /签名校验失败/);
  signature = await signMacUpdate("0.2.0", archive, privateKey);
  await updater.download(() => {});
  const reopened = createMacUpdates({ dataDir, resourcesPath: dataDir, version: "0.1.0", fetch: async () => assert.fail("已下载的更新可以离线恢复") });
  assert.equal(await reopened.restore(), "0.2.0");
});
