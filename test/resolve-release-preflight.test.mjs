import assert from "node:assert/strict";
import { test } from "node:test";

import { resolveReleasePreflight } from "../scripts/resolve-release-preflight.mjs";

const repository = "Aiden-FE/cubicle";
const tag = "v0.4.2";
const treeSha = "a".repeat(40);
const headSha = "b".repeat(40);
const mergeSha = "c".repeat(40);

/** @param {Record<string, unknown>} responses */
function fakeRequest(responses) {
  return async (/** @type {string} */ pathname) => {
    if (!(pathname in responses)) throw new Error(`Unexpected API request: ${pathname}`);
    return responses[pathname];
  };
}

/** @param {Record<string, unknown>} overrides */
function responses(overrides = {}) {
  const base = {
    [`/repos/${repository}/git/ref/tags/${tag}`]: { object: { type: "commit", sha: mergeSha } },
    [`/repos/${repository}/git/commits/${mergeSha}`]: { tree: { sha: treeSha } },
    [`/repos/${repository}/commits/${mergeSha}/pulls`]: [{
      number: 42,
      merged_at: "2026-12-17T09:00:00Z",
      merge_commit_sha: mergeSha,
      base: { ref: "main" },
      head: { sha: headSha, ref: "codex/release-speedup" },
    }],
    [`/repos/${repository}/actions/workflows/release.yml/runs?event=pull_request&per_page=100`]: {
      workflow_runs: [
        {
          id: 100,
          run_number: 10,
          event: "pull_request",
          head_sha: headSha,
          head_branch: "codex/release-speedup",
          status: "completed",
          conclusion: "success",
          created_at: "2026-12-17T09:01:00Z",
          html_url: "https://github.com/Aiden-FE/cubicle/actions/runs/100",
          pull_requests: [{ number: 42 }],
        },
        {
          id: 101,
          run_number: 11,
          event: "pull_request",
          head_sha: headSha,
          head_branch: "codex/release-speedup",
          status: "completed",
          conclusion: "failure",
          created_at: "2026-12-17T09:05:00Z",
          html_url: "https://github.com/Aiden-FE/cubicle/actions/runs/101",
          pull_requests: [{ number: 42 }],
        },
      ],
    },
    [`/repos/${repository}/actions/runs/100/artifacts?per_page=100`]: {
      artifacts: [
        { name: `preflight-${treeSha}`, expired: false },
        { name: "cubicle-win-x64", expired: false },
        { name: "cubicle-mac-x64", expired: false },
      ],
    },
    [`/repos/${repository}/actions/runs/101/artifacts?per_page=100`]: { artifacts: [] },
  };
  return { ...base, ...overrides };
}

test("resolves a successful PR preflight whose marker proves the exact tag tree", async () => {
  const result = await resolveReleasePreflight({ repository, tag, request: fakeRequest(responses()) });
  assert.deepEqual(result, {
    run_id: 100,
    run_number: 10,
    run_url: "https://github.com/Aiden-FE/cubicle/actions/runs/100",
    tree_sha: treeSha,
    pr_number: 42,
    head_sha: headSha,
  });
});

test("follows annotated tags and skips a newer incomplete run", async () => {
  const annotatedSha = "d".repeat(40);
  const newerRun = {
    id: 102,
    run_number: 12,
    event: "pull_request",
    head_sha: headSha,
    head_branch: "codex/release-speedup",
    status: "completed",
    conclusion: "success",
    created_at: "2026-12-17T09:08:00Z",
    html_url: "https://github.com/Aiden-FE/cubicle/actions/runs/102",
    pull_requests: [{ number: 42 }],
  };
  const data = responses({
    [`/repos/${repository}/git/ref/tags/${tag}`]: { object: { type: "tag", sha: annotatedSha } },
    [`/repos/${repository}/git/tags/${annotatedSha}`]: { object: { sha: mergeSha } },
    [`/repos/${repository}/actions/workflows/release.yml/runs?event=pull_request&per_page=100`]: {
      workflow_runs: [
        {
          id: 100,
          run_number: 10,
          event: "pull_request",
          head_sha: headSha,
          status: "completed",
          conclusion: "success",
          created_at: "2026-12-17T09:01:00Z",
          pull_requests: [{ number: 42 }],
        },
        newerRun,
        newerRun,
      ],
    },
    [`/repos/${repository}/actions/runs/102/artifacts?per_page=100`]: {
      artifacts: [{ name: `preflight-${treeSha}`, expired: false }, { name: "cubicle-win-x64", expired: false }],
    },
  });
  const result = await resolveReleasePreflight({ repository, tag, request: fakeRequest(data) });
  assert.equal(result.run_id, 100, "newer run missing an artifact is skipped");
});

test("rejects a tag whose tree has no matching preflight marker or package artifacts", async () => {
  const data = responses({
    [`/repos/${repository}/actions/runs/100/artifacts?per_page=100`]: {
      artifacts: [
        { name: `preflight-${"e".repeat(40)}`, expired: false },
        { name: "cubicle-win-x64", expired: false },
        { name: "cubicle-mac-x64", expired: false },
      ],
    },
  });
  await assert.rejects(
    resolveReleasePreflight({ repository, tag, request: fakeRequest(data) }),
    /missing preflight-aaaaaaaa/,
  );
});

test("rejects expired artifacts and tags that are not merged PR commits on main", async () => {
  const expired = responses({
    [`/repos/${repository}/actions/runs/100/artifacts?per_page=100`]: {
      artifacts: [
        { name: `preflight-${treeSha}`, expired: true },
        { name: "cubicle-win-x64", expired: false },
        { name: "cubicle-mac-x64", expired: false },
      ],
    },
  });
  await assert.rejects(resolveReleasePreflight({ repository, tag, request: fakeRequest(expired) }), /expired|missing/i);

  const notMerged = responses({ [`/repos/${repository}/commits/${mergeSha}/pulls`]: [] });
  await assert.rejects(resolveReleasePreflight({ repository, tag, request: fakeRequest(notMerged) }), /not a merged PR commit on main/);
});

test("requires an explicit request implementation or token", async () => {
  await assert.rejects(resolveReleasePreflight({ repository, tag }), /GITHUB_TOKEN is required/);
});
