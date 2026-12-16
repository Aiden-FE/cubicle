/**
 * The methods a renderer is allowed to invoke through `window.cubicle`.
 *
 * The host bus is intentionally a string-keyed method table, but the renderer
 * is not the only possible frame: a navigated document or a future webview
 * would inherit the preload bridge. Keep the renderer-reachable surface an
 * explicit allow-list — lifecycle doors (`host.pauseAll` / `host.awaitQuiet` /
 * `host.shutdown`) are main-process-only.
 *
 * Keep this in sync with `src/host/service.mjs`; a new renderer feature that
 * forgets an entry fails closed with `method_not_allowed`, which is visible in
 * the UI, not silent.
 */
export const RENDERER_METHODS = new Set([
  "office.get",
  "office.setActive",
  "company.create",
  "projectGroup.create",
  "projectGroup.setWorkspace",
  "role.list",
  "employee.list",
  "employee.capabilities",
  "employee.hire",
  "employee.update",
  "model.library",
  "model.provider.save",
  "model.provider.delete",
  "model.model.save",
  "model.model.delete",
  "model.defaults.set",
  "model.test",
  "run.start",
  "run.abort",
  "run.history",
  "task.draft",
  "task.create",
  "task.dispatch",
  "task.accept",
  "task.reject",
  "task.cancel",
  "task.list",
  "task.detail",
  "task.gitAudit",
  "task.releaseWorktree",
  "settings.scoped.get",
  "settings.scoped.set",
  "settings.gitIdentity.get",
  "settings.gitIdentity.set",
  "settings.network.get",
  "settings.network.set",
  "task.interrupted.list",
  "task.resume",
  "task.rerun",
  "task.abandon",
  "schedule.get",
  "schedule.set",
  "duty.override",
  // 学院浮层：查看和刷新清单，安装资源版本，保存角色。
  "academy.snapshot",
  "academy.refresh",
  "academy.role.save",
  "academy.batch.undoInfo",
  "academy.batch.undo",
  "academy.batch.list",
  "academy.batch.cancel",
  "academy.batch.resume",
  "academy.batch.submit",
  "academy.batch.detail",
  "academy.batch.retry",
  "academy.install",
  "academy.skill.choice",
  "academy.skill.github",
  "academy.skill.install",
  "academy.mcp.preview",
  "academy.mcp.save",
  "academy.mcp.inspect",
  "academy.mcp.bind",
  "academy.mcp.test",
  "academy.resource.usage",
  "academy.resource.change",
  "academy.rolePackage.previewExport",
  "academy.rolePackage.import",
  "academy.rolePackage.readiness",
]);

/** Main-process-only methods (never reachable from a renderer). */
export const MAIN_ONLY_METHODS = new Set([
  "academy.rolePackage.exportFile",
  "academy.rolePackage.previewImport",
  "academy.skill.local",
  "host.exitStatus", "host.pauseAll", "host.awaitQuiet", "host.prepareUpdate", "host.cancelUpdate", "host.shutdown", "projectGroup.initWorkspace",
]);
