import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { valid, lt } from "semver";

/** @param {string} dataDir */
export function updateInstallRecord(dataDir) {
  const file = path.join(dataDir, "updates", "install-target");
  const errorFile = path.join(dataDir, "updates", "install-error");
  return {
    file,
    errorFile,
    /** @param {string} target */
    async begin(target) {
      await mkdir(path.dirname(file), { recursive: true });
      await rm(errorFile, { force: true });
      await writeFile(file, target, { mode: 0o600 });
    },
    clear: () => rm(file, { force: true }),
    /** @param {string} current */
    async previousError(current) {
      const target = await readFile(file, "utf8").catch((error) => {
        if (error.code === "ENOENT") return "";
        throw error;
      });
      if (!valid(target) || !valid(current)) return undefined;
      if (lt(current, target)) {
        const detail = (await readFile(errorFile, "utf8").catch(() => "")).trim();
        return `未能安装 ${target}，当前仍在运行 ${current}。${detail ? ` ${detail}` : ""}`;
      }
      await rm(file, { force: true });
      await rm(errorFile, { force: true });
      return undefined;
    },
  };
}

/** Wait until the OS has launched the installer, so dispatch errors can stay in Settings.
 * @param {string} executable
 * @param {string[]} args
 * @param {string} cwd
 * @param {NodeJS.ProcessEnv} [env] */
export function launchInstaller(executable, args, cwd, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, env, detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(undefined); });
  });
}
