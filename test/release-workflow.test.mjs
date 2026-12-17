import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (/** @type {string} */ relative) => readFileSync(path.join(root, relative), "utf8");
const parseYaml = (/** @type {string} */ relative) => parse(read(relative));

test("release PR preflight runs verification and both platform builds in parallel", () => {
  const workflow = parseYaml(".github/workflows/release.yml");
  assert.ok(workflow.on.pull_request, "PR trigger exists");
  assert.ok(workflow.on.push.tags.includes("v*"), "tag trigger exists");
  assert.equal(workflow.on.workflow_dispatch.inputs.rebuild.default, false);

  const jobs = workflow.jobs;
  for (const name of ["verify", "build-windows", "build-macos"]) {
    assert.equal(jobs[name].needs, undefined, `${name} must not wait for another job`);
  }
  const verifyText = JSON.stringify(jobs.verify);
  assert.match(verifyText, /preflight-/, "verify uploads the tree marker artifact");
  assert.match(verifyText, /HEAD\^\{tree\}/, "marker hashes the checked-out tree");

  const windowsText = JSON.stringify(jobs["build-windows"]);
  const macText = JSON.stringify(jobs["build-macos"]);
  assert.match(windowsText, /e2e:embedded -- --packaged/);
  assert.match(macText, /e2e:embedded -- --packaged/);
  assert.doesNotMatch(windowsText, /--live-catalog|academy-role-package/);
  assert.doesNotMatch(macText, /--live-catalog|academy-role-package/);
});

test("tag publication resolves and promotes verified preflight artifacts", () => {
  const workflow = parseYaml(".github/workflows/release.yml");
  const prepare = workflow.jobs["prepare-release"];
  assert.ok(prepare, "prepare-release job exists");
  assert.equal(prepare.permissions.actions, "read");
  assert.equal(prepare.permissions["pull-requests"], "read");
  assert.match(JSON.stringify(prepare), /scripts\/resolve-release-preflight\.mjs/);
  assert.match(JSON.stringify(prepare), /RELEASE_TAG/);

  const promote = workflow.jobs["promote-release"];
  assert.equal(promote.needs, "prepare-release");
  const usesPublish = JSON.stringify(promote).includes(".github/actions/publish-release");
  assert.ok(usesPublish);
  assert.match(JSON.stringify(promote), /preflight_run_id/);
  assert.match(JSON.stringify(promote), /sign_macos.*true/);

  const rebuild = workflow.jobs["rebuild-release"];
  assert.deepEqual(rebuild.needs, ["verify", "build-windows", "build-macos"]);
  assert.match(JSON.stringify(rebuild), /preflight_run_id.*""/);
  const tagJobs = JSON.stringify([prepare, promote]);
  assert.doesNotMatch(tagJobs, /npm run check|electron-builder/);
});

test("publish composite action downloads, signs, publishes and verifies", () => {
  const action = parseYaml(".github/actions/publish-release/action.yml");
  assert.ok(action.inputs.preflight_run_id);
  assert.ok(action.inputs.sign_macos);
  assert.equal(action.runs.using, "composite");

  /** @type {any[]} */
  const steps = action.runs.steps;
  const crossRun = steps.find((step) => step.uses === "actions/download-artifact@v4" && step.with?.["run-id"]);
  assert.ok(crossRun);
  assert.match(crossRun.if, /preflight_run_id/);
  assert.match(crossRun.with["run-id"], /preflight_run_id/);
  assert.equal(crossRun.with["merge-multiple"], true);
  assert.ok(steps.some((step) => step.run?.includes("scripts/sign-mac-update.mjs")));
  assert.ok(steps.some((step) => step.uses === "softprops/action-gh-release@v2"));
  assert.ok(steps.some((step) => step.run?.includes("scripts/verify-release-assets.mjs")));
  assert.ok(!steps.some((step) => JSON.stringify(step).includes("inputs.preflight-run-id")));
});

test("live catalog and cross-platform role transfer live in a non-blocking compatibility workflow", () => {
  const workflow = parseYaml(".github/workflows/compatibility.yml");
  assert.ok(Array.isArray(workflow.on.schedule));
  assert.ok(workflow.on.workflow_dispatch !== undefined);
  assert.ok(!workflow.on.push && !workflow.on.pull_request);

  const jobs = workflow.jobs;
  assert.equal(jobs["role-package-import"].needs, "role-package-export");
  assert.match(JSON.stringify(jobs["role-package-export"]), /e2e-role-resources\.mjs --export/);
  assert.match(JSON.stringify(jobs["role-package-import"]), /e2e-role-resources\.mjs --receive/);
  assert.match(JSON.stringify(jobs["live-catalog-windows"]), /--packaged --live-catalog/);
  assert.match(JSON.stringify(jobs["live-catalog-macos"]), /--packaged --live-catalog/);
});

test("main CI no longer duplicates the PR release preflight tests", () => {
  const workflow = parseYaml(".github/workflows/ci.yml");
  assert.ok(workflow.on.push.branches.includes("main"));
  assert.ok(workflow.on.workflow_dispatch !== undefined);
  assert.equal(workflow.on.pull_request, undefined);

  const docs = read("docs/release.md");
  assert.match(docs, /preflight-<tree SHA>/);
  assert.match(docs, /rebuild=true/);
  assert.match(docs, /compatibility\.yml/);
});
