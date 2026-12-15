import { app, ipcMain, net, shell } from "electron";
import { createAppUpdates, openUpdatePreference, RELEASE_PAGE } from "./app-updates.mjs";
import { updateInstallRecord } from "./update-process.mjs";

/** @param {{
 *   dataDir: string,
 *   enabled: boolean,
 *   getWindow: () => import('electron').BrowserWindow | null,
 *   requestInstall: (install: () => Promise<void>) => Promise<boolean>,
 * }} options */
export async function registerAppUpdates({ dataDir, enabled, getWindow, requestInstall }) {
  const version = app.getVersion();
  /** @type {import('./app-updates.mjs').UpdateInstaller | null} */
  let installer = null;
  if (enabled && process.arch === "x64") {
    if (process.platform === "win32") {
      const { createWindowsUpdates } = await import("./windows-updates.mjs");
      installer = createWindowsUpdates({ dataDir, version });
    } else if (process.platform === "darwin") {
      const { createMacUpdates } = await import("./mac-updates.mjs");
      installer = createMacUpdates({ dataDir, version, resourcesPath: process.resourcesPath, fetch: net.fetch });
    }
  }

  const preference = await openUpdatePreference(dataDir).catch(() => ({
    automatic: false,
    async saveAutomatic() { throw new Error("无法保存自动更新设置。"); },
  }));
  const previousError = installer
    ? await updateInstallRecord(dataDir).previousError(version).catch(() => undefined)
    : undefined;
  const downloadedVersion = !previousError ? await installer?.restore?.().catch(() => null) : null;

  const updates = createAppUpdates({
    ...preference,
    installer,
    previousError,
    downloadedVersion,
    requestInstall,
    publish(state) {
      const window = getWindow();
      if (window && !window.isDestroyed()) window.webContents.send("cubicle:app-update-state", state);
    },
  });

  ipcMain.handle("cubicle:app-updates", async (event, action, value) => {
    const window = getWindow();
    if (!window || event.senderFrame !== window.webContents.mainFrame) return null;
    if (action === "state") return updates.snapshot();
    if (action === "automatic") return updates.setAutomatic(value);
    if (action === "release") {
      await shell.openExternal(RELEASE_PAGE);
      return updates.snapshot();
    }
    if (action === "check" || action === "download" || action === "install") return updates.run(action);
    return null;
  });

  if (installer) {
    const check = () => void updates.run("background");
    if (!previousError) setTimeout(check, 5_000).unref();
    setInterval(check, 4 * 60 * 60_000).unref();
  }
}
