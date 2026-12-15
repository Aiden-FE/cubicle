import assert from "node:assert/strict";
import test from "node:test";
import { createAppUpdates } from "../src/main/app-updates.mjs";

test("手动检查发现新版后等待用户下载和重启安装", async () => {
  let installed = false;
  const updates = createAppUpdates({
    automatic: false,
    saveAutomatic: async () => {},
    installer: {
      check: async () => "0.2.0",
      download: async (progress) => progress(100),
      install: async () => { installed = true; },
    },
    requestInstall: async (install) => { await install(); return true; },
  });
  await updates.run("check");
  assert.equal(updates.snapshot().phase, "available");
  await updates.run("download");
  assert.equal(updates.snapshot().phase, "ready");
  assert.equal(installed, false);
  await updates.run("install");
  assert.equal(installed, true);
});

test("后台可完成下载，取消安装后保留下载结果", async () => {
  let downloaded = false;
  const updates = createAppUpdates({
    automatic: true,
    saveAutomatic: async () => {},
    installer: {
      check: async () => "0.2.0",
      download: async () => { downloaded = true; },
      install: async () => assert.fail("取消安装后不能启动安装器"),
    },
    requestInstall: async () => false,
  });
  await updates.run("background");
  assert.equal(downloaded, true);
  await updates.run("install");
  assert.equal(updates.snapshot().phase, "ready");
});
