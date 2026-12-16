import { openBatchStore } from "./batch-store.mjs";
import { readTargets, applyTarget } from "./batch-roles.mjs";
import { randomUUID } from "node:crypto";
import { readRef, record } from "./catalog.mjs";
import { appError } from "../../shared/apperror.mjs";

/** @typedef {import("../../shared/academy-batch.js").Batch} Batch */
/** @param {ReturnType<import("./local-resources.mjs").createLocalAcademy>} local
 * @param {(payload: unknown) => Promise<unknown>} install
 * @param {(ref: import("./catalog.mjs").ResourceRef)=>void} stage
 * @param {ReturnType<import("./native-roles.mjs").createAcademyRoles>} roles @param {()=>void} sync */
export function createBatches(local, install, stage, roles, sync) {
  const { state, save } = openBatchStore(local);
  const jobs = state.jobs;
  function pause() {
    for (const job of jobs)
      if (job.state === "running" || job.state === "queued") {
        job.state = "paused";
        save(job);
      }
  }
  pause();
  let running = Promise.resolve();

  /** @param {unknown} id */
  function find(id) {
    const job = jobs.find((j) => j.id === id);
    if (!job) throw appError("academy_batch_missing", "找不到批量任务");
    return job;
  }

  /** @param {Batch} job */
  function start(job) {
    job.state = "queued";
    save(job);
    running = running
      .then(async () => {
        if (job.state !== "queued") return;
        job.state = "running";
        save(job);
        const pending = job.items.filter((item) => item.status === "pending");
        async function downloadNext() {
          while (job.state === "running") {
            const item = pending.shift();
            if (!item) return;
            try {
              const reused = local.entryAt(item.ref);
              await install({ ...item.ref, confirmed: true });
              item.status = "done";
              item.message = reused ? "已复用" : "安装成功";
            } catch (error) {
              item.status = "failed";
              item.message = error instanceof Error ? error.message : String(error);
            }
            if (item.status === "done") local.discardPreview(item.ref.sha256);
            // Pending installs are reconciled by hash on resume.
          }
        }
        await Promise.all(Array.from({ length: Math.min(4, pending.length) }, downloadNext));
        save(job);
        await new Promise((resolve) => setImmediate(resolve));
        if (job.state !== "running") return;
        const failed = new Set(job.items.filter((i) => i.status === "failed").map((i) => local.refKey(i.ref)));
        for (const target of job.targets) {
          if (job.state !== "running") return;
          const pending = target.changes.filter((c) => c.status === "pending");
          applyTarget(target, roles, local, failed);
          const applied = pending.filter((c) => c.status === "done");
          if (applied.length) {
            if (state.undo?.id !== job.id) state.undo = { id: job.id, time: Date.now(), targets: [] };
            const earlier = state.undo.targets.find((t) => t.key === target.key);
            if (earlier) earlier.changes.push(...applied);
            else state.undo.targets.push({ key: target.key, changes: [...applied] });
            sync();
          }
          save(job);
          await new Promise((resolve) => setImmediate(resolve));
        }
        if (job.state === "running") job.state = "done";
        save(job);
      })
      .catch((error) => {
        for (const step of [...job.items, ...job.targets.flatMap((t) => t.changes)]) {
          if (step.status === "pending") {
            step.status = "failed";
            step.message = String(error);
          }
        }
        job.state = "done";
        save(job);
      });
    return { id: job.id };
  }

  /** @param {unknown} payload */
  function submit(payload) {
    const body = record(payload);
    if (
      body?.confirmed !== true ||
      !Array.isArray(body.installs) ||
      (!body.installs.length && !Array.isArray(body.targets))
    )
      throw appError("academy_batch_invalid", "请确认所选技能");
    const unique = new Map(
      body.installs.map((value) => {
        const ref = readRef(value);
        if (ref.kind !== "skill") throw appError("academy_batch_invalid", "仅支持批量安装技能");
        return [local.refKey(ref), ref];
      }),
    );
    /** @type {Batch} */
    const job = {
      id: randomUUID(),
      time: Date.now(),
      state: "running",
      skipped: Array.isArray(body.skipped)
        ? body.skipped.filter((s) => typeof s === "string").map((s) => s.slice(0, 1024))
        : [],
      targets: readTargets(body.targets, roles.listAllConfigs()),
      items: [...unique.values()].map((ref) => ({ ref, status: "pending", message: "" })),
    };
    for (const item of job.items) stage(item.ref);
    jobs.unshift(job);
    return start(job);
  }

  /** @param {unknown} id */
  function retry(id) {
    const body = record(id);
    const job = find(body?.id ?? id);
    const exclude = new Set(Array.isArray(body?.exclude) ? body.exclude : []);
    if (job.state !== "done") throw appError("academy_batch_busy", "批量任务执行中");
    readTargets(
      job.targets.map((t) => ({
        key: t.key,
        changes: t.changes.filter((c) => c.status === "failed" && !exclude.has(t.key + "/" + c.slot)),
      })),
      roles.listAllConfigs(),
    );
    for (const target of job.targets)
      for (const c of target.changes)
        if (c.status === "failed") {
          const skipped = exclude.has(target.key + "/" + c.slot);
          c.status = skipped ? "skipped" : "pending";
          c.message = skipped ? "重试时已排除" : "";
        }
    for (const item of job.items) if (item.status === "failed") item.status = "pending";
    return start(job);
  }

  /** @param {unknown} id */
  function cancel(id) {
    const job = find(id);
    if (job.state === "done") return false;
    job.state = "cancelled";
    for (const step of [...job.items, ...job.targets.flatMap((t) => t.changes)]) {
      if (step.status === "pending") {
        step.status = "skipped";
        step.message = "已取消";
      }
    }
    save(job);
    return true;
  }
  /** @param {unknown} id */
  function resume(id) {
    const job = find(id);
    if (job.state !== "paused") throw appError("academy_batch_busy", "批次无需恢复");
    for (const item of job.items)
      if (item.status === "done") {
        try {
          local.read(item.ref, true);
        } catch {
          item.status = "pending";
        }
      }
    return start(job);
  }
  function list() {
    return jobs.map(({ id, time, state, items, targets }) => {
      const steps = [...items, ...targets.flatMap((t) => t.changes)];
      return {
        id,
        time,
        state,
        resources: items.length,
        roles: targets.length,
        total: steps.length,
        done: steps.filter((s) => s.status === "done").length,
        failed: steps.filter((s) => s.status === "failed").length,
      };
    });
  }
  function undoInfo() {
    const point = state.undo;
    return point ? { id: point.id, time: point.time, count: point.targets.length } : null;
  }
  /** @param {unknown} id */
  function undo(id) {
    if (!state.undo || state.undo.id !== id) throw appError("academy_batch_invalid", "可撤销的批次已变更");
    if (jobs.some((j) => j.state === "running" || j.state === "queued"))
      throw appError("academy_batch_busy", "请等待当前批次完成");
    const targets = structuredClone(state.undo.targets);
    for (const target of targets) {
      for (const c of target.changes) {
        [c.before, c.after] = [c.after, c.before];
        c.status = "pending";
        c.message = "";
      }
      applyTarget(target, roles, local, new Set());
    }
    delete state.undo;
    save();
    sync();
    return targets;
  }
  /** @param {unknown} payload */
  function page(payload) {
    const input = record(payload);
    const job = find(input?.id);
    const offset =
      typeof input?.offset === "number" && Number.isSafeInteger(input.offset) ? Math.max(0, input.offset) : 0;
    const rows = [];
    /** @param {import("../../shared/academy-batch.js").Value} value */
    const describe = (value) =>
      !value
        ? "无"
        : "ref" in value
          ? value.ref.version +
            (value.grant
              ? " · " + (value.grant.required ? "必需" : "可选") + " · " + value.grant.tools.join("、")
              : "")
          : "启用";
    for (const target of job.targets) {
      for (const c of target.changes) {
        const text = c.slot + " · " + describe(c.before) + " → " + describe(c.after);
        rows.push({ key: target.key, slot: c.slot, text, message: c.message, status: c.status });
      }
      for (const text of target.skipped ?? []) rows.push({ key: target.key, text, message: "", status: "skipped" });
    }
    for (const item of job.items)
      rows.push({
        key: "",
        text: item.ref.id + " · " + item.ref.version,
        message: item.message,
        status: item.status,
      });
    for (const text of job.skipped ?? []) rows.push({ key: "", text, message: "", status: "skipped" });
    return { total: rows.length, rows: rows.slice(offset, offset + 50) };
  }
  return {
    page,
    undoInfo,
    undo,
    submit,
    retry,
    pause,
    cancel,
    resume,
    list,
    idle: () => running,
    detail: (/** @type {unknown} */ id) => structuredClone(find(id)),
  };
}
