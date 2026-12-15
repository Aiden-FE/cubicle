/**
 * AgentHost lifecycle supervisor, living in the main process.
 *
 * Owns one utilityProcess running the AgentHost entry and publishes a tiny
 * state machine to the UI: starting → online → offline → starting …
 * `stop()` marks a deliberate shutdown so no restart is scheduled.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createInvoke } from "../shared/envelope.mjs";

/**
 * @typedef {"idle" | "starting" | "online" | "offline" | "stopped"} HostState
 *
 * @typedef {object} HostStatus
 * @property {HostState} state
 * @property {number | null} pid
 *
 * @typedef {object} ForkedChild
 * @property {number | undefined} [pid]
 * @property {(event: any, listener: (...args: any[]) => void) => unknown} on
 * @property {() => void} kill
 * @property {(message: unknown) => void} [postMessage]
 */

const hostEntry = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "host", "entry.cjs");

/**
 * @param {object} options
 * @param {(entryPath: string, options: Record<string, unknown>) => ForkedChild} options.fork
 * @param {string} [options.entryPath]
 * @param {number} [options.restartDelayMs]
 * @param {number} [options.startupTimeoutMs] kill a host that never sends anything
 * @param {number} [options.shutdownGraceMs] give a stopping host this long to reclaim engine children before kill
 * @param {(fn: () => void, ms: number) => unknown} [options.setTimeoutFn]
 * @param {(id: unknown) => void} [options.clearTimeoutFn]
 * @param {(message: unknown) => void} [options.onMessage] passthrough for host traffic
 * @param {() => void} [options.onExit] host process died (crash or deliberate stop): reject pending calls
 */
export function createHostSupervisor({
  fork,
  entryPath = hostEntry,
  restartDelayMs = 1000,
  startupTimeoutMs = 6000,
  shutdownGraceMs = 600,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(/** @type {NodeJS.Timeout} */ (id)),
  onMessage,
  onExit,
}) {
  /** @type {HostState} */
  let state = "idle";
  /** @type {ForkedChild | null} */
  let child = null;
  /** consecutive crashes without a healthy message; drives backoff */
  let restartAttempt = 0;
  /** @type {unknown} */
  let restartTimer = null;
  /** @type {unknown} */
  let startupTimer = null;
  /** @type {Promise<void> | null} */
  let stopping = null;
  /** @type {Set<(status: HostStatus) => void>} */
  const listeners = new Set();

  function notify() {
    const status = { state, pid: child?.pid ?? null };
    for (const listener of listeners) listener(status);
  }

  /** @param {Promise<void>} exited */
  async function waitForShutdown(exited) {
    /** @type {NodeJS.Timeout | undefined} */
    let timeout;
    try {
      await Promise.race([exited, new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("无法确认 AgentHost 已退出，请稍后重试。")), shutdownGraceMs + 5_000);
      })]);
    } finally {
      clearTimeout(timeout);
    }
  }

  function spawn() {
    state = "starting";
    child = fork(entryPath, { serviceName: "cubicle-agent-host" });
    const born = child;
    if (startupTimeoutMs > 0) {
      startupTimer = setTimeoutFn(() => {
        startupTimer = null;
        if (state === "starting" && child === born) born.kill();
      }, startupTimeoutMs);
    }
    child.on("message", (message) => {
      if (child !== born) return;
      if (startupTimer !== null) {
        clearTimeoutFn(startupTimer);
        startupTimer = null;
      }
      // A host that answered is healthy: the next crash starts the backoff at
      // the base delay again.
      restartAttempt = 0;
      if (state !== "online") {
        state = "online";
        notify();
      }
      if (onMessage) onMessage(message);
    });
    child.on("exit", () => {
      if (child !== born) return;
      child = null;
      if (startupTimer !== null) {
        clearTimeoutFn(startupTimer);
        startupTimer = null;
      }
      // Pending main→host invokes belong to a process that no longer exists.
      // Without this, 「等完成」 waits out its 30-minute timeout while the
      // window looks frozen (the exit dialog has already been answered).
      try {
        onExit?.();
      } catch {
        // a broken listener must not stop the restart path
      }
      if (state === "stopped") return;
      state = "offline";
      notify();
      // Exponential backoff (1s → 2s → … → 30s). The old fixed 1s loop turned
      // a host that cannot open its DB into 60 spawns/minute plus 60 ledger
      // lines that the NEXT boot then has to sweep serially.
      const delay = Math.min(restartDelayMs * 2 ** Math.min(restartAttempt, 5), 30_000);
      restartAttempt += 1;
      restartTimer = setTimeoutFn(() => {
        restartTimer = null;
        spawn();
      }, delay);
    });
    notify();
  }

  return {
    /** @returns {HostState} */
    get state() {
      return state;
    },
    /** @returns {number | null} */
    get pid() {
      return child?.pid ?? null;
    },

    start() {
      if (state === "idle" || (state === "stopped" && !stopping)) spawn();
    },

    /**
     * Stop the host and resolve once it is gone (graceful ack or kill).
     * Awaitable so `will-quit` can actually delay the app exit: a synchronous
     * stop() returned immediately, leaving the 600ms grace timer no chance to
     * run and the host's shutdown handshake unawaited.
     *
     * @param {{requireExit?: boolean}} [options] updates wait for actual process exit
     * @returns {Promise<void>}
     */
    stop({ requireExit = false } = {}) {
      if (state === "stopped") return requireExit && stopping ? waitForShutdown(stopping) : Promise.resolve();
      state = "stopped";
      if (restartTimer !== null) {
        clearTimeoutFn(restartTimer);
        restartTimer = null;
      }
      if (startupTimer !== null) {
        clearTimeoutFn(startupTimer);
        startupTimer = null;
      }
      if (!child) return Promise.resolve();
      const dying = child;
      child = null;
      /** @type {unknown} */
      let shutdownTimer = null;
      const exited = new Promise((resolve) => {
        dying.on("exit", () => {
          if (shutdownTimer !== null) clearTimeoutFn(shutdownTimer);
          stopping = null;
          try { onExit?.(); } catch { /* continue shutdown */ }
          resolve(undefined);
        });
      });
      stopping = exited;
      const killed = new Promise((resolve) => {
        shutdownTimer = setTimeoutFn(() => {
          shutdownTimer = null;
          try { dying.kill(); } catch { /* already gone */ }
          resolve(undefined);
        }, shutdownGraceMs);
        // Ask the CLI host to reclaim engine children first, then kill after
        // a short grace so an uncooperative host still goes down. (票 04 duty.)
        if (typeof dying.postMessage === "function") {
          try {
            dying.postMessage(createInvoke("host-shutdown", "host.shutdown", {}));
          } catch {
            // postMessage on a dying channel is best-effort
          }
        }
      });
      if (!requireExit) return Promise.race([exited, killed]);
      return waitForShutdown(exited);
    },

    /**
     * Forward a message to the live host child, if any.
     *
     * @param {unknown} message
     * @returns {boolean} whether it was handed to the child
     */
    send(message) {
      if (!child || typeof child.postMessage !== "function") return false;
      child.postMessage(message);
      return true;
    },

    /**
     * @param {(status: HostStatus) => void} listener
     * @returns {() => void} unsubscribe
     */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
