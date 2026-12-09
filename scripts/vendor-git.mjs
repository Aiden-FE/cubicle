import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { resolveGitExecutable, runGit } from "../src/host/git/runtime.mjs";

const exec = promisify(execFile);
const buildRoot = fileURLToPath(new URL("../tmp/vendor-git/", import.meta.url));
const gitLicense = "https://raw.githubusercontent.com/git/git/v2.56.1/COPYING";
/** @typedef {{ name: string, asset: string, release: string, url: string, sha256: string, version: string, entry: string[], source: string, recipes: string[] }} GitRelease */
/** @type {Record<string, GitRelease>} */
const releases = {
  win32: {
    name: "Git for Windows MinGit",
    asset: "MinGit-2.56.1.2-64-bit.zip",
    release: "https://github.com/git-for-windows/git/releases/tag/v2.56.1.windows.2",
    url: "https://github.com/git-for-windows/git/releases/download/v2.56.1.windows.2/MinGit-2.56.1.2-64-bit.zip",
    sha256: "e9a9cad9be796c049d2bf709aadb728d85615011675b8e0c67548bda66f30d28",
    version: "git version 2.56.1.windows.2",
    entry: ["cmd", "git.exe"],
    source: "https://github.com/git-for-windows/git/archive/refs/tags/v2.56.1.windows.2.tar.gz",
    recipes: ["https://github.com/git-for-windows/build-extra", "https://github.com/git-for-windows/MINGW-packages", "https://github.com/git-for-windows/MSYS2-packages"],
  },
  darwin: {
    name: "GitHub Desktop Dugite Native",
    asset: "dugite-native-v2.56.1-238326e-macOS-x64.tar.gz",
    release: "https://github.com/desktop/dugite-native/releases/tag/v2.56.1",
    url: "https://github.com/desktop/dugite-native/releases/download/v2.56.1/dugite-native-v2.56.1-238326e-macOS-x64.tar.gz",
    sha256: "3fdb0c2f102fe0273d64b5d5fb77315c19f2b4648a154593723cb9ed98f2bc7d",
    version: "git version 2.56.1",
    entry: ["bin", "git"],
    source: "https://github.com/git/git/archive/refs/tags/v2.56.1.tar.gz",
    recipes: ["https://github.com/desktop/dugite-native/tree/v2.56.1"],
  },
};

/** @param {string} url @param {string} output @param {boolean} [resume] */
async function download(url, output, resume = false) {
  await exec("curl", [
    "--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
    "--connect-timeout", "20", "--max-time", "600", ...(resume ? ["--continue-at", "-"] : []), "--output", output, url,
  ], { windowsHide: true, timeout: 605_000 });
}

/** @param {string} file */
async function sha256(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

/** @param {GitRelease} release */
function distributionNotice(release) {
  return [
    `# ${release.name}`,
    "",
    "Cubicle ships the intact upstream binary distribution alongside the application.",
    "Git is licensed under GPL-2.0. See LICENSE-Git-GPL-2.0.txt and the notices included in the distribution.",
    "",
    `- Upstream release ${release.release}`,
    `- Binary asset ${release.url}`,
    `- Published SHA-256 ${release.sha256}`,
    `- Git source for this build ${release.source}`,
    ...release.recipes.map((url) => `- Upstream packaging, dependency and source references ${url}`),
    "",
  ].join("\n");
}

/** @param {string} gitExecutable @param {string} version */
async function smoke(gitExecutable, version) {
  const isolated = await mkdtemp(path.join(buildRoot, "smoke-"));
  const project = path.join(isolated, "project");
  const isolatedPath = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32") : "/bin";
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== "PATH"));
  try {
    await mkdir(project);
    const run = async (/** @type {string[]} */ args, cwd = project) => {
      const result = await runGit(args, cwd, {
        gitExecutable,
        env: { ...env, PATH: isolatedPath },
        identity: { name: "Cubicle bundle check", email: "bundle-check@example.test" },
      });
      if (result.status !== 0) throw new Error(`${gitExecutable} ${args[0]} failed: ${result.stderr}`);
      return result.stdout.trim();
    };
    const gitVersion = await run(["--version"]);
    if (!gitVersion.startsWith(version)) throw new Error(`Expected ${version}, received ${gitVersion}`);
    await run(["init", "--quiet", "--template=", "--initial-branch=main"]);
    await run(["commit", "--quiet", "--allow-empty", "--no-gpg-sign", "-m", "Check bundled Git"]);
    const checkout = path.join(isolated, "linked worktree");
    await run(["worktree", "add", "--quiet", "-b", "bundle-check", "--", checkout, "HEAD"]);
    await writeFile(path.join(checkout, "verify.txt"), "bundled Git\n");
    await run(["add", "--", "verify.txt"], checkout);
    await run(["commit", "--quiet", "--no-gpg-sign", "-m", "Check identity in a worktree"], checkout);
    if (await run(["log", "-1", "--format=%an|%ae|%cn|%ce"], checkout) !==
        "Cubicle bundle check|bundle-check@example.test|Cubicle bundle check|bundle-check@example.test") {
      throw new Error("Bundled Git did not preserve the scoped identity");
    }
    if (await run(["diff", "--name-only", "HEAD^", "HEAD"], checkout) !== "verify.txt") {
      throw new Error("Bundled Git did not return the worktree diff");
    }
    await run(["worktree", "remove", "--", checkout]);
    console.log(`Verified ${gitVersion} (${gitExecutable})`);
  } finally {
    await rm(isolated, { recursive: true, force: true });
  }
}

/** @param {string} [platform] */
export async function stageGit(platform = process.platform) {
  const release = releases[platform];
  if (!release) throw new Error(`No bundled Git release for ${platform}/x64`);
  const destination = path.join(buildRoot, `${platform}-x64`);
  await mkdir(buildRoot, { recursive: true });
  const provenance = distributionNotice(release);
  const provenanceFile = "CUBICLE-DISTRIBUTION.md";
  const existingNotice = await readFile(path.join(destination, provenanceFile), "utf8").catch(() => null);
  if (existingNotice === provenance) {
    await access(path.join(destination, ...release.entry));
    if (process.platform === platform && process.arch === "x64") await smoke(path.join(destination, ...release.entry), release.version);
    return destination;
  }

  const archive = path.join(buildRoot, release.asset);
  const cachedDigest = await sha256(archive).catch((error) => {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw error;
  });
  if (cachedDigest !== release.sha256) {
    try {
      await download(release.url, archive, true);
    } catch (error) {
      // 33/36 are curl's resume failures if the cached file is stale.
      if (![33, 36].includes(Number(/** @type {{code?: unknown}} */ (error).code))) throw error;
      await rm(archive, { force: true });
      await download(release.url, archive);
    }
    const digest = await sha256(archive);
    if (digest !== release.sha256) {
      await rm(archive, { force: true });
      throw new Error(`SHA-256 mismatch for ${release.asset}: ${digest}`);
    }
  }

  const staging = await mkdtemp(path.join(buildRoot, "stage-"));
  try {
    const payload = path.join(staging, "payload");
    await mkdir(payload);
    // Both release hosts provide bsdtar, which extracts ZIP and tar.gz and
    // preserves the hard links, symlinks and executable modes shipped by Git.
    const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
    await exec(tar, ["-xf", archive, "-C", payload], { windowsHide: true, timeout: 120_000 });
    let distribution = payload;
    if (!await access(path.join(payload, ...release.entry)).then(() => true, () => false)) {
      distribution = path.join(payload, "git");
      await access(path.join(distribution, ...release.entry));
    }
    const licenseFile = path.join(distribution, "LICENSE-Git-GPL-2.0.txt");
    let license = "";
    for (const name of ["LICENSE.txt", "COPYING", "share/doc/git/COPYING"]) {
      const upstream = await readFile(path.join(distribution, name), "utf8").catch(() => "");
      if (upstream.includes("GNU GENERAL PUBLIC LICENSE") && upstream.includes("Version 2, June 1991")) {
        license = upstream;
        break;
      }
    }
    if (!license) {
      await download(gitLicense, licenseFile);
      license = await readFile(licenseFile, "utf8");
      if (!license.includes("GNU GENERAL PUBLIC LICENSE") || !license.includes("Version 2, June 1991")) throw new Error("Unexpected Git license text");
    }
    await writeFile(licenseFile, license);
    await writeFile(path.join(distribution, provenanceFile), provenance);
    if (process.platform === platform && process.arch === "x64") await smoke(path.join(distribution, ...release.entry), release.version);
    // The prior directory can only be replaced if it was staged by this helper.
    if (existingNotice?.startsWith(`# ${release.name}\n`)) await rm(destination, { recursive: true, force: true });
    await rename(distribution, destination);
    return destination;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** @param {{ electronPlatformName: string, arch: number }} context */
export default async function beforePack({ electronPlatformName, arch }) {
  if (arch !== 1) throw new Error("Cubicle bundles Git for x64 release targets"); // builder-util Arch.x64
  await stageGit(electronPlatformName);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [flag, value] = process.argv.slice(2);
  if (flag === "--verify" && value && releases[process.platform]) {
    const resourcesPath = path.resolve(value);
    await mkdir(buildRoot, { recursive: true });
    await smoke(resolveGitExecutable({ resourcesPath, packaged: true }), releases[process.platform].version);
  } else {
    console.log(await stageGit(flag === "--platform" && value ? value : process.platform));
  }
}
