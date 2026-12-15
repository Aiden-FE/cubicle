import { execFile } from "node:child_process";
import { createWriteStream } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { gt, prerelease, valid } from "semver";
import { RELEASE_PAGE } from "./app-updates.mjs";
import { verifyMacUpdate } from "./mac-update-signature.mjs";
import { launchInstaller, updateInstallRecord } from "./update-process.mjs";

const exec = promisify(execFile);
const ARCHIVE = "Cubicle-mac-x64.zip";
const BUNDLE = "Cubicle.app";

/** @param {{dataDir: string, resourcesPath: string, version: string, fetch: (url: string, options?: RequestInit) => Promise<Response>}} options */
export function createMacUpdates({ dataDir, resourcesPath, version: current, fetch }) {
  const cache = path.join(dataDir, "updates", "mac-x64");
  const bundle = path.resolve(resourcesPath, "..", "..");
  const record = updateInstallRecord(dataDir);
  const archive = path.join(cache, ARCHIVE);
  const signaturePath = path.join(cache, `${ARCHIVE}.sig`);
  const versionPath = path.join(cache, "version");
  /** @type {string | null} */
  let downloadBase = null;
  /** @type {string | null} */
  let target = null;

  return {
    async check() {
      target = null;
      downloadBase = null;
      const response = await fetch(RELEASE_PAGE, { method: "HEAD", signal: AbortSignal.timeout(30_000) });
      const location = new URL(response.url);
      const tag = location.pathname.match(/^\/Aiden-FE\/cubicle\/releases\/tag\/(v[^/]+)\/?$/i)?.[1];
      const version = tag && valid(tag);
      if (!response.ok || location.origin !== "https://github.com" || !tag || !version) {
        throw new Error("无法读取 GitHub 最新 Release。");
      }
      if (prerelease(version) || !gt(version, current)) return null;
      target = version;
      downloadBase = `https://github.com/Aiden-FE/cubicle/releases/download/${encodeURIComponent(tag)}`;
      return version;
    },
    async restore() {
      const version = await readFile(versionPath, "utf8");
      if (!valid(version) || prerelease(version) || !gt(version, current)) return null;
      const signature = await readFile(signaturePath);
      if (!await verifyMacUpdate(version, archive, await readPublicKey(), signature)) return null;
      target = version;
      return version;
    },
    /** @param {(percent: number) => void} progress */
    async download(progress) {
      if (!target || !downloadBase) throw new Error("尚未找到可下载的 macOS 更新。");
      const version = target;
      const publicKey = await readPublicKey();
      await mkdir(cache, { recursive: true, mode: 0o700 });
      const response = await fetch(`${downloadBase}/${ARCHIVE}.sig`, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`GitHub 缺少 macOS 更新签名（HTTP ${response.status}）。`);
      const signature = Buffer.from(await response.arrayBuffer());
      if (await verifyMacUpdate(version, archive, publicKey, signature).catch(() => false)) {
        await writeFile(signaturePath, signature, { mode: 0o600 });
        await writeFile(versionPath, version, { mode: 0o600 });
        return;
      }
      const staged = await mkdtemp(path.join(cache, "download-"));
      try {
        const downloaded = path.join(staged, ARCHIVE);
        await downloadArchive(`${downloadBase}/${ARCHIVE}`, downloaded, progress);
        if (!await verifyMacUpdate(version, downloaded, publicKey, signature)) throw new Error("macOS 更新 ZIP 的签名校验失败。");
        await rename(downloaded, archive);
        await writeFile(signaturePath, signature, { mode: 0o600 });
        await writeFile(versionPath, version, { mode: 0o600 });
      } finally {
        await rm(staged, { recursive: true, force: true });
      }
    },
    async install() {
      if (!target) throw new Error("尚未下载 macOS 更新。");
      const version = target;
      if (path.extname(bundle) !== ".app") throw new Error("找不到当前 Cubicle 应用包。");
      const signature = await readFile(path.join(cache, `${ARCHIVE}.sig`));
      if (!await verifyMacUpdate(version, archive, await readPublicKey(), signature)) {
        throw new Error("macOS 更新 ZIP 的签名校验失败。");
      }
      const stage = await mkdtemp(path.join(path.dirname(bundle), ".cubicle-update-"));
      try {
        await exec("/usr/bin/ditto", ["-x", "-k", archive, stage], { timeout: 120_000 });
        await access(path.join(stage, BUNDLE, "Contents", "Info.plist"));
        await exec("/bin/cp", [path.join(resourcesPath, "swap-bundles"), path.join(stage, "swap-bundles")]);
        const script = await readFile(new URL("./install-mac-update.sh", import.meta.url), "utf8");
        await record.begin(version);
        await launchInstaller("/bin/sh", ["-c", script.replace(/\r\n/g, "\n"), "cubicle-updater", String(process.pid), bundle, stage, dataDir], stage);
      } catch (error) {
        await record.clear().catch(() => {});
        await rm(stage, { recursive: true, force: true }).catch(() => {});
        throw error;
      }
    },
  };

  async function readPublicKey() {
    return readFile(path.join(resourcesPath, "mac-update-public.pem"), "utf8").catch(() => {
      throw new Error("此版本缺少 macOS 更新校验公钥。");
    });
  }

  /** @param {string} source @param {string} destination @param {(percent: number) => void} progress */
  async function downloadArchive(source, destination, progress) {
    const response = await fetch(source, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`下载 macOS 更新失败（HTTP ${response.status}）。`);
    const total = Number(response.headers.get("content-length"));
    let received = 0;
    let lastPercent = -1;
    const report = new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        const percent = Math.round(received / total * 100);
        if (total > 0 && percent !== lastPercent) {
          lastPercent = percent;
          progress(percent);
        }
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), report, createWriteStream(destination, { flags: "wx", mode: 0o600 }));
  }
}
