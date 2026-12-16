import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { dialog, ipcMain } from "electron";

const filters = [{ name: "Cubicle 角色包", extensions: ["cubicle-role"] }];

/** @param {{getWindow: () => import("electron").BrowserWindow | null,
 *   invokeHost: (method: string, payload: Record<string, unknown>, timeoutMs?: number) => Promise<unknown>}} options */
export function registerRolePackageIpc({ getWindow, invokeHost }) {
  ipcMain.handle("cubicle:export-role-package", async (event, input) => {
    const win = getWindow();
    const frame = event.senderFrame;
    if (!win || !frame || frame !== win.webContents.mainFrame) throw new Error("无法在此窗口导出角色包。");
    const { name, bytes } = /** @type {{name: string, bytes: string}} */ (
      await invokeHost("academy.rolePackage.exportFile", input, 60_000)
    );
    if (win.isDestroyed() || frame !== win.webContents.mainFrame) return false;
    const chosen = await dialog.showSaveDialog(win, { title: "导出角色包", defaultPath: `${name}.cubicle-role`, filters });
    if (chosen.canceled || !chosen.filePath || win.isDestroyed() || frame !== win.webContents.mainFrame) return false;
    const file = chosen.filePath;
    const folder = await mkdtemp(path.join(path.dirname(file), ".cubicle-role-"));
    try {
      const temporary = path.join(folder, "package");
      await writeFile(temporary, bytes, { mode: 0o600, flag: "wx" });
      await rename(temporary, file);
    } finally {
      await rm(folder, { recursive: true, force: true, maxRetries: 4 });
    }
    return true;
  });
}
