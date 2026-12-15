import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import updater from "electron-updater";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";
import { gt, prerelease, valid } from "semver";
import { launchInstaller, updateInstallRecord } from "./update-process.mjs";

class CubicleNsisUpdater extends updater.NsisUpdater {
  /** @param {string} cacheDir */
  constructor(cacheDir) {
    super();
    this.downloadedUpdateHelper = new DownloadedUpdateHelper(cacheDir);
  }
}

/** @param {{dataDir: string, version: string}} options */
export function createWindowsUpdates({ dataDir, version: current }) {
  const cache = path.join(dataDir, "updates", "win-x64");
  const nsis = new CubicleNsisUpdater(path.join(cache, "downloads"));
  nsis.autoDownload = false;
  nsis.autoInstallOnAppQuit = false;
  nsis.allowPrerelease = false;
  nsis.allowDowngrade = false;
  nsis.on("error", () => {}); // checkForUpdates/downloadUpdate propagate errors to Settings.
  const record = updateInstallRecord(dataDir);
  const setup = path.join(cache, "setup.exe");
  const metadata = path.join(cache, "pending.json");
  /** @type {{version: string, sha512: string} | null} */
  let pending = null;

  return {
    async check() {
      pending = null;
      const result = await nsis.checkForUpdates();
      if (!result?.isUpdateAvailable) return null;
      const { version, files } = result.updateInfo;
      if (!valid(version) || prerelease(version) || !gt(version, current)) return null;
      const asset = files.find((file) => file.url.toLowerCase().endsWith(".exe"));
      if (!asset?.sha512) throw new Error("Windows 更新缺少安装程序或校验数据。");
      pending = { version, sha512: asset.sha512 };
      return version;
    },
    async restore() {
      const { version, sha512 } = JSON.parse(await readFile(metadata, "utf8"));
      if (typeof version !== "string" || !valid(version) || prerelease(version) || !gt(version, current)) return null;
      if (typeof sha512 !== "string" || !await matchesInstaller(setup, sha512)) return null;
      pending = { version, sha512 };
      return version;
    },
    /** @param {(percent: number) => void} progress */
    async download(progress) {
      if (!pending) throw new Error("尚未找到可下载的 Windows 更新。");
      /** @param {import('electron-updater').ProgressInfo} event */
      const onProgress = (event) => progress(event.percent);
      nsis.on("download-progress", onProgress);
      try {
        const [installer] = await nsis.downloadUpdate();
        if (!installer || path.extname(installer).toLowerCase() !== ".exe") throw new Error("下载结果缺少 Windows 安装程序。");
        await mkdir(cache, { recursive: true });
        const stage = await mkdtemp(path.join(cache, "download-"));
        try {
          const staged = path.join(stage, "setup.exe");
          await copyFile(installer, staged);
          if (!await matchesInstaller(staged, pending.sha512)) throw new Error("Windows 安装程序校验失败。");
          await rename(staged, setup);
          const stagedMetadata = path.join(stage, "pending.json");
          await writeFile(stagedMetadata, JSON.stringify(pending));
          await rename(stagedMetadata, metadata);
        } finally {
          await rm(stage, { recursive: true, force: true });
        }
      } finally {
        nsis.removeListener("download-progress", onProgress);
      }
    },
    async install() {
      if (!pending || !await matchesInstaller(setup, pending.sha512)) throw new Error("Windows 安装程序校验失败。");
      const helper = path.join(cache, "cubicle-update.exe");
      const ready = path.join(cache, "handoff-ready");
      await rm(ready, { force: true });
      await copyFile(path.join(process.resourcesPath, "cubicle-update.exe"), helper);
      await record.begin(pending.version);
      try {
        await launchInstaller(helper, [
          String(process.pid), process.execPath, setup, ready, record.errorFile, dataDir,
          process.argv.includes("--no-sandbox") ? "1" : "0",
        ], cache, {
          ...process.env,
          TEMP: cache,
          TMP: cache,
        });
        await waitForInstaller(ready, record.errorFile);
      } catch (error) {
        await record.clear().catch(() => {});
        throw error;
      }
    },
  };
}

/** @param {string} ready @param {string} errorFile */
async function waitForInstaller(ready, errorFile) {
  const deadline = Date.now() + 8_000;
  do {
    if (await readFile(ready, "utf8").catch(() => "") === "ready") return;
    const failure = await readFile(errorFile, "utf8").catch(() => "");
    if (failure) throw new Error(failure);
    await delay(100);
  } while (Date.now() < deadline);
  throw new Error("Windows 更新程序未能启动。");
}

/** @param {string} executable @param {string} expected */
async function matchesInstaller(executable, expected) {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(executable)) hash.update(chunk);
  return hash.digest("base64") === expected;
}
