import { lstatSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import path from "node:path";
import { employeeWorkspaceDir } from "./paths.mjs";

/** @param {any} employee */
function identity(employee) {
  return {
    name: String(employee?.name ?? "员工"),
    role: String(employee?.roleName ?? employee?.role?.name ?? employee?.name ?? "员工"),
  };
}

/** @param {any} employee */
function projectedPersona(employee) {
  return String(employee?.role?.manifest?.persona ?? "").trim();
}

/**
 * Assemble the Cubicle contribution for an engine's system or developer prompt.
 * Academy assembly can supply the rendered Neo role text, or just its shared
 * default when the employee overrides the role-specific part. Other roles use
 * the store's persona projection. The employee's exact string is kept as-is.
 *
 * @param {any} employee
 * @param {string} [rolePersona] optional role text selected by academy assembly
 */
export function employeeInstructions(employee, rolePersona) {
  const { name, role } = identity(employee);
  const override = employee?.roleSnapshot?.systemPrompt;
  const hasOverride = typeof override === "string";
  const persona = rolePersona ?? (hasOverride ? "" : projectedPersona(employee));
  return [`你是员工「${name}」，角色：${role}。`, persona, hasOverride ? override : ""].filter(Boolean).join("\n\n");
}

/**
 * Earlier Codex adapters generated a workspace AGENTS.md, including the old
 * role persona. Remove an exact generated copy in the managed workspace so it
 * doesn't compete with the native instruction channel after an engine switch.
 * An edited file, renamed employee/role, or changed role persona is ambiguous
 * and leaves the existing file in place.
 *
 * @param {string} dataDir
 * @param {string} workspaceDir
 * @param {any} employee
 */
export function removeLegacyCodexInstructions(dataDir, workspaceDir, employee) {
  const managed = employeeWorkspaceDir(dataDir, employee.id);
  const oldManaged = path.join(dataDir, "engines", "codex", `employee-${employee.id}`, "workspace");
  if (workspaceDir !== managed && workspaceDir !== oldManaged) return;
  const { name, role } = identity(employee);
  const original = [
    `# 员工「${name}」（角色：${role}）的工作区约定`,
    "",
    projectedPersona(employee) || "按角色职责工作。",
    "",
    "- 你的专属工作目录就是这个目录；改动都发生在自己的工作区内。",
    "- 引擎策略由 Cubicle 宿主注入并在每次工具调用前执行，被拦下的命令不会执行。",
    "",
  ].join("\n");
  try {
    const expectedPath = path.join(realpathSync(dataDir), path.relative(dataDir, workspaceDir));
    if (expectedPath !== realpathSync(workspaceDir)) return;
    const file = path.join(workspaceDir, "AGENTS.md");
    const stat = lstatSync(file);
    if (stat.isFile() && stat.size === Buffer.byteLength(original) && readFileSync(file, "utf8") === original) {
      unlinkSync(file);
    }
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== "ENOENT") throw err;
  }
}
