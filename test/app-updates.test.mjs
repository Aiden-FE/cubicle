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

test("断网与安装启动失败保留可重试状态和失败说明", async () => {
  let online = false;
  const updates = createAppUpdates({
    automatic: false,
    saveAutomatic: async () => {},
    installer: {
      check: async () => {
        if (!online) throw new Error("网络连接中断");
        return "0.2.0";
      },
      download: async () => {},
      install: async () => { throw new Error("无法启动安装器"); },
    },
    requestInstall: async (install) => { await install(); return true; },
  });
  assert.equal((await updates.run("check")).error, "网络连接中断");
  online = true;
  await updates.run("check");
  await updates.run("download");
  assert.equal((await updates.run("install")).phase, "ready");
  assert.equal(updates.snapshot().error, "无法启动安装器");
});
