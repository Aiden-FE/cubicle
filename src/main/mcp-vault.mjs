import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { safeStorage } from "electron";

/** @param {string} dataDir */
export async function mcpVaultKey(dataDir) {
  try {
    if (!await safeStorage.isAsyncEncryptionAvailable() || (process.platform === "linux" && safeStorage.getSelectedStorageBackend() === "basic_text")) return null;
    const file = path.join(dataDir, "mcp-vault.key");
    try {
      const { result: key } = await safeStorage.decryptStringAsync(readFileSync(file));
      return /^[a-f0-9]{64}$/.test(key) ? key : null;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") return null;
      const key = randomBytes(32).toString("hex");
      writeFileSync(file, await safeStorage.encryptStringAsync(key), { flag: "wx", mode: 0o600 });
      return key;
    }
  } catch {
    return null;
  }
}
