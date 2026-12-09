import { appError } from "../../shared/apperror.mjs";
import { isEmployeeToolId, supportsEmployeeTools } from "../../shared/employee-tools.mjs";

/**
 * Resolve the persisted employee override for the actual dispatch engine.
 * Keep undefined distinct from an empty list so older employees still inherit.
 * @param {unknown} employee
 * @param {string} engine
 */
export function employeeToolOverride(employee, engine) {
  const tools = /** @type {{roleSnapshot?: {tools?: unknown}} | null} */ (employee)?.roleSnapshot?.tools;
  if (tools === undefined) return undefined;
  if (!supportsEmployeeTools(engine)) {
    throw appError("employee_tools_unsupported", `${engine} 暂不支持自定义内置工具，请恢复默认工具或选择 Pi。`);
  }
  if (!Array.isArray(tools) || !tools.every(isEmployeeToolId)) {
    throw appError("invalid_employee_tools", "员工的内置工具配置无效，请重新保存工具配置。");
  }
  return [...new Set(tools)].sort();
}
