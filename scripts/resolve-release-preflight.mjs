import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const API_ROOT = "https://api.github.com";

/**
 * @typedef {object} PreflightResult
 * @property {number} run_id
 * @property {number} run_number
 * @property {string} run_url
 * @property {string} tree_sha
 * @property {number} pr_number
 * @property {string} head_sha
 */

/** @param {string} pathname @param {string} token @param {typeof fetch} [fetchImpl] */
async function githubJson(pathname, token, fetchImpl = fetch) {
  const response = await fetchImpl(`${API_ROOT}${pathname}`, {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "User-Agent": "cubicle-release-resolver",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    const detail = (await response.text()).slice(0, 400);
    throw new Error(`GitHub API ${response.status} for ${pathname}: ${detail}`);
  }
  return response.json();
}

/**
 * Resolve the successful PR preflight run whose marker artifact proves it built
 * the exact tree now being tagged.
 *
 * @param {{
 *   repository: string,
 *   tag: string,
 *   token?: string,
 *   request?: (pathname: string) => Promise<any>,
 * }} input
 * @returns {Promise<PreflightResult>}
 */
export async function resolveReleasePreflight({ repository, tag, token, request }) {
  if (!/^[^/]+\/[^/]+$/.test(repository)) throw new Error(`Invalid GitHub repository: ${repository}`);
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Release tag must match vX.Y.Z: ${tag}`);
  if (!request && !token) throw new Error("GITHUB_TOKEN is required");
  /** @param {string} pathname */
  const api = request ?? ((pathname) => githubJson(pathname, /** @type {string} */ (token)));

  const ref = await api(`/repos/${repository}/git/ref/tags/${encodeURIComponent(tag)}`);
  let commitSha = /** @type {string} */ (ref.object?.sha);
  if (ref.object?.type === "tag") {
    const annotated = await api(`/repos/${repository}/git/tags/${commitSha}`);
    commitSha = /** @type {string} */ (annotated.object?.sha);
  }
  if (!commitSha) throw new Error(`Tag ${tag} does not resolve to a commit`);

  const commit = await api(`/repos/${repository}/git/commits/${commitSha}`);
  const treeSha = /** @type {string} */ (commit.tree?.sha);
  if (!treeSha) throw new Error(`Commit ${commitSha} has no tree SHA`);

  const pulls = /** @type {any[]} */ (await api(`/repos/${repository}/commits/${commitSha}/pulls`));
  const pr = pulls.find((entry) => entry.merged_at && entry.merge_commit_sha === commitSha && entry.base?.ref === "main");
  if (!pr) throw new Error(`Tag ${tag} (${commitSha}) is not a merged PR commit on main`);
  const prNumber = /** @type {number} */ (pr.number);
  const headSha = /** @type {string} */ (pr.head?.sha);

  const runResponse = await api(`/repos/${repository}/actions/workflows/release.yml/runs?event=pull_request&per_page=100`);
  const runs = /** @type {any[]} */ (runResponse.workflow_runs ?? [])
    .filter((run) =>
      run.event === "pull_request" &&
      run.head_sha === headSha &&
      run.status === "completed" &&
      run.conclusion === "success" &&
      (Array.isArray(run.pull_requests) && run.pull_requests.length
        ? run.pull_requests.some((/** @type {{ number?: number }} */ item) => item.number === prNumber)
        : run.head_branch === pr.head?.ref),
    )
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || Number(b.run_number) - Number(a.run_number));

  if (!runs.length) {
    throw new Error(`No successful Release preflight run found for PR #${prNumber} (${headSha}). Re-run the PR workflow before tagging.`);
  }

  const marker = `preflight-${treeSha}`;
  const required = [marker, "cubicle-win-x64", "cubicle-mac-x64"];
  let lastMissing = required;
  let lastRun = runs[0];
  for (const run of runs) {
    const response = await api(`/repos/${repository}/actions/runs/${run.id}/artifacts?per_page=100`);
    const artifacts = /** @type {{ name: string, expired?: boolean }[]} */ (response.artifacts ?? []);
    const available = new Set(artifacts.filter((artifact) => !artifact.expired).map((artifact) => artifact.name));
    const missing = required.filter((name) => !available.has(name));
    if (!missing.length) {
      return {
        run_id: Number(run.id),
        run_number: Number(run.run_number),
        run_url: String(run.html_url ?? ""),
        tree_sha: treeSha,
        pr_number: prNumber,
        head_sha: headSha,
      };
    }
    lastMissing = missing;
    lastRun = run;
  }

  throw new Error(
    `Preflight run #${lastRun.run_number} (${lastRun.id}) does not contain live artifacts for tree ${treeSha}; ` +
    `missing ${lastMissing.join(", ")}. Re-run the PR preflight, or dispatch this workflow with rebuild=true.`,
  );
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  const [tag] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  if (!tag) throw new Error("Usage: node scripts/resolve-release-preflight.mjs vX.Y.Z");
  const result = await resolveReleasePreflight({ repository, tag, token: process.env.GITHUB_TOKEN });
  const lines = Object.entries(result).map(([key, value]) => `${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
  else process.stdout.write(`${lines.join("\n")}\n`);
}
