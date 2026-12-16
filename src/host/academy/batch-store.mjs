/** @typedef {import("../../shared/academy-batch.js").Batch} Batch */
/** @typedef {Pick<Batch,"id"|"time"|"targets">} Undo */
/** @param {ReturnType<import("./local-resources.mjs").createLocalAcademy>} local */
export function openBatchStore(local) {
  /** @param {string} file */
  function load(file) {
    try {
      return local.stateFile(file, Number.MAX_SAFE_INTEGER);
    } catch (error) {
      process.stderr.write("Cannot read " + file + ": " + String(error) + "\n");
      return null;
    }
  }
  const index = /** @type {{ids:string[],undo?:Undo}|null} */ (load("batch-index.json"));
  /** @type {Batch[]} */
  const jobs = [];
  for (const id of Array.isArray(index?.ids) ? index.ids : []) {
    if (!/^[0-9a-f-]{36}$/.test(id)) continue;
    const job = /** @type {Batch|null} */ (load("job-" + id + ".json"));
    if (job?.id === id && Array.isArray(job.items) && Array.isArray(job.targets)) jobs.push(job);
  }
  const state = { jobs, undo: index?.undo };
  /** @param {Batch} [job] */
  function save(job) {
    if (job) local.writeState("job-" + job.id + ".json", job);
    const obsolete = jobs.filter((j) => j.state === "done" || j.state === "cancelled").slice(30);
    for (const old of obsolete) jobs.splice(jobs.indexOf(old), 1);
    local.writeState("batch-index.json", { ids: jobs.map((j) => j.id), undo: state.undo });
    for (const old of obsolete) {
      local.discardBatch(old.id);
      for (const { ref } of old.items)
        if (!jobs.some((j) => j.items.some((i) => i.ref.sha256 === ref.sha256))) local.discardPreview(ref.sha256);
    }
  }
  return { state, save };
}
