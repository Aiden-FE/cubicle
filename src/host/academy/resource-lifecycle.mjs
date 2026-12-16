import { appError } from "../../shared/apperror.mjs";
import { readRef, record, resourceKey } from "./catalog.mjs";
import { readPin } from "./native-roles.mjs";
import { retainMcpGrants } from "./mcp-grants.mjs";

/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {ReturnType<import("./native-roles.mjs").createAcademyRoles>} AcademyRoles */
/** @typedef {ReturnType<import("../store.mjs").openStore>} Store */
/** @typedef {{syncRoleProjection(projections: ReturnType<AcademyRoles["listRoleProjections"]>): unknown} &
 *   Partial<Pick<Store, "listAllEmployees" | "updateAcademyPins">>} AcademyStore */
/** @typedef {import("./catalog.mjs").ResourceRef} ResourceRef */
/** @typedef {import("./native-roles.mjs").RolePin} RolePin */
/** @typedef {{employeeId: number, pin: unknown}[]} RunningPins */

/** @param {LocalAcademy} local @param {AcademyRoles} roles @param {AcademyStore} [store] */
export function createResourceLifecycle(local, roles, store) {
  /** @param {ResourceRef} ref @param {RolePin} pin */
  const uses = (ref, pin) => pin.resources.some((saved) => local.refKey(saved) === local.refKey(ref));
  /** @param {unknown} value */
  function resource(value) {
    const ref = readRef(value);
    if (ref.kind === "role") throw appError("academy_resource_invalid", "请选择技能、MCP 连接器或 pi 插件。");
    return ref;
  }
  /** @param {ResourceRef} ref */
  function employeesUsing(ref) {
    return (store?.listAllEmployees?.() ?? []).flatMap((employee) => {
      const capabilities = employee.roleSnapshot.capabilities;
      if (capabilities?.academy === undefined) return [];
      const pin = readPin(capabilities.academy);
      return uses(ref, pin) ? [{ employee, capabilities, pin }] : [];
    });
  }

  /** @param {unknown} value @param {RunningPins} [running] */
  function usage(value, running = []) {
    const ref = resource(value);
    local.read(ref);
    return {
      archived: local.isArchived(ref),
      roles: roles.listConfigs().filter((role) => uses(ref, role)).map(({ key, name }) => ({ key, name })),
      employees: employeesUsing(ref).map(({ employee }) => ({
        id: employee.id, name: employee.name, companyId: employee.companyId, roleName: employee.roleName,
      })),
      running: running.filter(({ pin }) => pin !== undefined && uses(ref, readPin(pin))).map(({ employeeId }) => employeeId),
    };
  }

  /** @param {unknown} value @param {RunningPins} [running] */
  function apply(value, running = []) {
    const body = record(value);
    if (body?.confirmed !== true) throw appError("academy_resource_unconfirmed", "请确认资源管理操作。");
    const ref = resource(body.ref);
    const usageBefore = usage(ref, running);
    const { action } = body;
    if (action === "archive" || action === "restore") {
      local.setArchived(ref, action === "archive");
      return;
    }
    if (action === "delete") {
      if (usageBefore.roles.length || usageBefore.employees.length || usageBefore.running.length) {
        throw appError("academy_resource_in_use", "此版本仍被角色、员工或进行中的执行引用。");
      }
      local.remove(ref);
      if (usageBefore.archived) local.setArchived(ref, false);
      return;
    }
    if (action !== "upgrade" && action !== "unbind") throw appError("academy_resource_invalid", "无法识别资源管理操作。");
    const replacement = action === "upgrade" ? resource(body.replacement) : null;
    if (replacement) {
      if (ref.kind !== "mcp" || replacement.kind !== ref.kind || replacement.id !== ref.id || local.refKey(replacement) === local.refKey(ref)
        || local.isArchived(replacement)) throw appError("academy_resource_invalid", "请选择该连接器的另一可用版本。");
      local.read(replacement, true);
    }
    const roleKeys = new Set(Array.isArray(body.roleKeys) ? body.roleKeys : []);
    const employeeIds = new Set(Array.isArray(body.employeeIds) ? body.employeeIds : []);
    if ((!roleKeys.size && !employeeIds.size) || [...roleKeys].some((key) => !usageBefore.roles.some((item) => item.key === key))
      || [...employeeIds].some((id) => !usageBefore.employees.some((item) => item.id === id))) {
      throw appError("academy_resource_conflict", "引用关系已变化，请重新选择要更新的角色和员工。");
    }
    /** @param {RolePin} pin */
    function change(pin) {
      const resources = pin.resources.flatMap((saved) => local.refKey(saved) === local.refKey(ref) ? replacement ?? [] : [saved]);
      return { ...pin, resources, mcpGrants: retainMcpGrants(pin.mcpGrants, resources) };
    }
    const before = roles.listConfigs();
    const updates = employeesUsing(ref).filter(({ employee }) => employeeIds.has(employee.id)).map(({ employee, capabilities, pin }) => {
      const academy = change(pin);
      const keys = (/** @type {"skill" | "mcp"} */ kind) => academy.resources.filter((resource) => resource.kind === kind).map(resourceKey);
      return { employeeId: employee.id, capabilities: { ...capabilities, academy, skills: keys("skill"), mcpServers: keys("mcp") } };
    });
    if (roleKeys.size) roles.replaceConfigs(before.map((role) => roleKeys.has(role.key) ? { ...role, ...change(role) } : role));
    try {
      if (roleKeys.size) store?.syncRoleProjection(roles.listRoleProjections());
      if (updates.length) store?.updateAcademyPins?.(updates);
    } catch (error) {
      if (roleKeys.size) {
        roles.replaceConfigs(before);
        store?.syncRoleProjection(roles.listRoleProjections());
      }
      throw error;
    }
  }
  return { usage, apply };
}
