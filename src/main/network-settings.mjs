import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { appError } from "../shared/apperror.mjs";

/** @typedef {{mode: "system" | "direct" | "manual", proxyUrl: string}} NetworkSettings */
const DEFAULT_SETTINGS = /** @type {const} */ ({ mode: "system", proxyUrl: "" });

/** @param {unknown} input @returns {NetworkSettings} */
function parseSettings(input) {
  const { mode, proxyUrl } = /** @type {Partial<NetworkSettings>} */ (input ?? {});
  if (mode === "system" || mode === "direct") return { mode, proxyUrl: "" };
  if (mode !== "manual") throw appError("invalid_network_settings", "请选择有效的代理模式。");
  if (typeof proxyUrl !== "string" || proxyUrl.length > 512 || !/^https?:\/\//i.test(proxyUrl.trim()) || /[\s\\;,]/u.test(proxyUrl.trim())) {
    throw appError("invalid_proxy_url", "请输入完整的 HTTP 或 HTTPS 代理地址，例如 http://127.0.0.1:7890。");
  }
  try {
    const url = new URL(proxyUrl.trim());
    if (!url.hostname || url.username || url.password || url.pathname !== "/" || url.search || url.hash) throw new Error();
    return { mode, proxyUrl: url.origin };
  } catch {
    throw appError("invalid_proxy_url", "代理地址仅接受 HTTP 或 HTTPS 主机和端口。");
  }
}

/** @param {NetworkSettings} settings @returns {import('electron').ProxyConfig} */
function proxyConfig(settings) {
  if (settings.mode !== "manual") return { mode: settings.mode };
  return { mode: "fixed_servers", proxyRules: settings.proxyUrl };
}

/** @param {{dataDir: string, apply: (config: import('electron').ProxyConfig) => Promise<void>}} options */
export async function openNetworkSettings({ dataDir, apply }) {
  const folder = path.join(dataDir, "settings");
  const file = path.join(folder, "network.json");
  /** @type {NetworkSettings} */
  let settings = DEFAULT_SETTINGS;
  try {
    settings = parseSettings(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (!(error instanceof SyntaxError) && !["ENOENT", "invalid_network_settings", "invalid_proxy_url"].includes(String(/** @type {{code?: unknown}} */ (error)?.code))) {
      throw error;
    }
  }
  await apply(proxyConfig(settings));

  let queue = Promise.resolve();
  return {
    get() { return { ...settings }; },
    /** @param {unknown} input */
    async set(input) {
      const next = parseSettings(input);
      const save = queue.then(async () => {
        await mkdir(folder, { recursive: true });
        const staged = path.join(folder, `network-${randomUUID()}.tmp`);
        await writeFile(staged, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600, flag: "wx" });
        let applied = false;
        try {
          await apply(proxyConfig(next));
          applied = true;
          await rename(staged, file);
          settings = next;
          return { ...settings };
        } catch (error) {
          if (applied) await apply(proxyConfig(settings));
          throw error;
        } finally {
          await rm(staged, { force: true }).catch(() => {});
        }
      });
      queue = save.then(() => {}, () => {});
      return save;
    },
  };
}
