/**
 * Token readout for the usage reported by completed runs.
 *
 * @typedef {object} TokenSummary
 * @property {boolean} [measured]
 * @property {number} [total]
 */

/**
 * The honest three-state label: 未计量 (no usage ever reported) is NEVER a 0.
 *
 * @param {TokenSummary | null | undefined} summary
 * @returns {string}
 */
export function tokenText(summary) {
  if (!summary || summary.measured !== true) return "未计量";
  return String(summary.total ?? 0);
}

// Kept for old data-view tests and third-party renderer extensions. The task
// view no longer calls these helpers, and the host no longer enforces limits.
export const WARN_RATIO = 0.8;

/** @param {number} used @param {number | null | undefined} budget */
export function budgetStateFor(used, budget) {
  if (typeof budget !== "number" || !Number.isFinite(budget) || budget <= 0) return "ok";
  if (used >= budget) return "exhausted";
  if (used >= budget * WARN_RATIO) return "warn";
  return "ok";
}

/** @param {{ tokens?: TokenSummary, budget?: number | null } | null | undefined} detail */
export function taskBudgetMarker(detail) {
  if (!detail?.tokens || detail.tokens.measured !== true) return "ok";
  return budgetStateFor(detail.tokens.total ?? 0, detail.budget);
}
