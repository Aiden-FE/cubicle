import assert from "node:assert/strict";
import { test } from "node:test";

import { MAIN_ONLY_METHODS, RENDERER_METHODS } from "../src/shared/ipc-methods.mjs";

test("renderer allow-list covers the UI verbs but never the lifecycle doors", () => {
  for (const method of ["office.get", "employee.capabilities", "run.start", "task.create", "task.detail", "schedule.get", "duty.override", "academy.snapshot", "academy.refresh", "academy.role.save", "academy.install", "task.releaseWorktree", "settings.gitIdentity.set"]) {
    assert.ok(RENDERER_METHODS.has(method), `${method} must stay reachable from the view`);
  }
  for (const forbidden of ["host.shutdown", "host.pauseAll", "host.awaitQuiet"]) {
    assert.equal(RENDERER_METHODS.has(forbidden), false, `${forbidden} is main-process only`);
  }
});

test("retired engine and Neo verbs are absent from the renderer allow-list", () => {
  for (const method of ["engine.list", "engine.enable", "engine.probe", "engine.overview", "employee.setEngine", "academy.createContainer", "academy.detail", "academy.remove", "academy.dispatch"]) {
    assert.equal(RENDERER_METHODS.has(method), false, method);
  }
});

test("main-only and renderer methods never overlap", () => {
  for (const method of MAIN_ONLY_METHODS) {
    assert.equal(RENDERER_METHODS.has(method), false, `${method} appears in both lists`);
  }
});
