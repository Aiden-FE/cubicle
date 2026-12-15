import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const RELEASE_PAGE = "https://github.com/Aiden-FE/cubicle/releases/latest";

/** @typedef {"unsupported" | "idle" | "checking" | "current" | "available" | "downloading" | "ready" | "installing" | "failed"} UpdatePhase */
/** @typedef {{automatic: boolean, phase: UpdatePhase, version: string | null, percent: number | null, error: string | null}} UpdateSnapshot */
/** @typedef {{check: () => Promise<string | null>, download: (progress: (percent: number) => void) => Promise<void>, install: () => Promise<void>, restore?: () => Promise<string | null>}} UpdateInstaller */

/** @param {string} dataDir */
export async function openUpdatePreference(dataDir) {
  const file = path.join(dataDir, "settings", "app-updates.json");
  const saved = await readFile(file, "utf8").catch((error) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return {
    automatic: saved.trim() !== "false",
    /** @param {boolean} enabled */
    async saveAutomatic(enabled) {
      await mkdir(path.dirname(file), { recursive: true });
      const staged = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(staged, `${enabled}\n`, { flag: "wx", mode: 0o600 });
        await rename(staged, file);
      } finally {
        await rm(staged, { force: true }).catch(() => {});
      }
    },
  };
}

/** @param {{
 *   automatic: boolean,
 *   saveAutomatic: (enabled: boolean) => Promise<void>,
 *   installer: UpdateInstaller | null,
 *   requestInstall: (install: () => Promise<void>) => Promise<boolean>,
 *   publish?: (state: UpdateSnapshot) => void,
 *   previousError?: string,
 *   downloadedVersion?: string | null,
 * }} options */
export function createAppUpdates({ automatic, saveAutomatic, installer, requestInstall, publish = () => {}, previousError, downloadedVersion }) {
  /** @type {UpdateSnapshot} */
  let state = {
    automatic,
    phase: installer ? previousError ? "failed" : downloadedVersion ? "ready" : "idle" : "unsupported",
    version: downloadedVersion ?? null,
    percent: null,
    error: previousError ?? null,
  };
  let busy = false;
  let preferenceQueue = Promise.resolve();
  let changingPreference = false;

  const snapshot = () => ({ ...state });

  /** @param {Partial<UpdateSnapshot>} patch */
  function update(patch) {
    state = { ...state, ...patch };
    publish(snapshot());
  }

  /** @param {unknown} value */
  async function setAutomatic(value) {
    if (!installer || typeof value !== "boolean") return snapshot();
    changingPreference = true;
    const save = preferenceQueue.then(async () => {
      await saveAutomatic(value);
      update({ automatic: value });
    });
    const settled = save.then(() => {}, () => {});
    preferenceQueue = settled;
    try {
      await save;
    } finally {
      if (preferenceQueue === settled) changingPreference = false;
    }
    if (value && !changingPreference && !busy && state.phase !== "ready" && state.phase !== "installing") {
      void run("background");
    }
    return snapshot();
  }

  /** @param {unknown} action */
  async function run(action) {
    if (!installer || busy || state.phase === "installing") return snapshot();
    const checking = action === "check" || action === "background";
    if (checking && state.phase === "ready") return snapshot();
    if (action === "background" && (!state.automatic || changingPreference)) return snapshot();
    if (action === "download" && state.phase !== "available") return snapshot();
    if (action === "install" && state.phase !== "ready") return snapshot();
    if (!checking && action !== "download" && action !== "install") return snapshot();

    busy = true;
    try {
      if (action === "install") {
        update({ phase: "installing", error: null });
        if (!await requestInstall(installer.install)) update({ phase: "ready" });
        return snapshot();
      }
      if (checking) {
        update({ phase: "checking", version: null, percent: null, error: null });
        const version = await installer.check();
        update({ phase: version ? "available" : "current", version });
        await preferenceQueue;
      }
      if (action === "download" || (state.phase === "available" && state.automatic && !changingPreference)) {
        update({ phase: "downloading", percent: null, error: null });
        await installer.download((percent) => update({ percent: Math.max(0, Math.min(100, Math.round(percent))) }));
        update({ phase: "ready", percent: null });
      }
    } catch (error) {
      update({
        phase: action === "install" ? "ready" : "failed",
        percent: null,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      busy = false;
    }
    return snapshot();
  }

  return { snapshot, run, setAutomatic };
}
