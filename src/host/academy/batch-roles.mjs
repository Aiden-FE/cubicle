import { readMcpGrants } from "./mcp-grants.mjs";
import { isEmployeeToolId } from "../../shared/employee-tools.mjs";
import { appError } from "../../shared/apperror.mjs";
import { readRef, record } from "./catalog.mjs";

/** @typedef {import("../../shared/academy-batch.js").Target} Target */
/** @typedef {import("../../shared/academy-batch.js").Value} Value */
/** @typedef {import("./native-roles.mjs").RoleConfig} Role */
/** @param {string} reason */
const invalid = (reason) => appError("academy_batch_invalid", reason);

/** @param {unknown} input @param {string} slot @returns {Value} */
function readValue(input, slot) {
  if (input === null) return null;
  const data = record(input);
  if (slot.startsWith("tool:") && isEmployeeToolId(slot.slice(5)) && data?.enabled === true) return { enabled: true };
  const ref = readRef(data?.ref);
  if (ref.kind === "role" || ref.kind + ":" + ref.id !== slot) throw invalid("角色资源与变更不一致");
  if (ref.kind === "mcp" && data?.grant) {
    const grant = readMcpGrants({ [ref.id]: data.grant }, [ref])[ref.id];
    return { ref, grant };
  }
  return { ref };
}

/** @param {Role} role @param {string} slot @returns {Value} */
function current(role, slot) {
  if (slot.startsWith("tool:")) return role.tools.includes(slot.slice(5)) ? { enabled: true } : null;
  const ref = role.resources.find((r) => r.kind + ":" + r.id === slot);
  const grant = ref?.kind === "mcp" && role.mcpGrants?.[ref.id];
  return ref ? (grant ? { ref, grant } : { ref }) : null;
}

/** @param {Role} role @param {Target["changes"]} changes */
function projected(role, changes) {
  const slots = new Set(role.resources.map((r) => r.kind + ":" + r.id));
  for (const c of changes) {
    if (c.slot.startsWith("tool:")) continue;
    if (c.after) slots.add(c.slot);
    else slots.delete(c.slot);
  }
  return slots.size;
}

/** @param {unknown} input @param {Role[]} roles @returns {Target[]} */
export function readTargets(input, roles) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw invalid("请选择目标角色");
  const seen = new Set();
  return input.map((value) => {
    const raw = record(value);
    const role = roles.find((r) => r.key === raw?.key);
    if (!raw || !role || seen.has(role.key) || !Array.isArray(raw.changes)) throw invalid("角色无效或重复");
    seen.add(role.key);
    const slots = new Set();
    /** @type {Target["changes"]} */
    const changes = raw.changes.map((v) => {
      const c = record(v);
      if (typeof c?.slot !== "string" || slots.has(c.slot)) throw invalid("同一项能力只能选择一个版本");
      slots.add(c.slot);
      return {
        slot: c.slot,
        before: readValue(c.before, c.slot),
        after: readValue(c.after, c.slot),
        status: "pending",
        message: "",
      };
    });
    if (projected(role, changes) > 128) throw invalid(role.name + " 超过 128 项，请调整选择或跳过该角色");
    const skipped = Array.isArray(raw.skipped)
      ? raw.skipped.filter((s) => typeof s === "string").map((s) => s.slice(0, 1024))
      : [];
    return { key: role.key, changes, skipped };
  });
}

/** @param {Target} target @param {ReturnType<import("./native-roles.mjs").createAcademyRoles>} roles
 * @param {ReturnType<import("./local-resources.mjs").createLocalAcademy>} local
 * @param {Set<string>} failed */
export function applyTarget(target, roles, local, failed) {
  const role = roles.listAllConfigs().find((r) => r.key === target.key);
  const ready = target.changes.filter((c) => {
    if (c.status !== "pending") return false;
    const now = role && current(role, c.slot);
    if (!role || JSON.stringify(now) !== JSON.stringify(c.before)) {
      c.status = "skipped";
      c.message = "冲突，保留最新配置";
      return false;
    }
    if (JSON.stringify(now) === JSON.stringify(c.after)) {
      c.status = "skipped";
      c.message = "已有相同配置";
      return false;
    }
    if (c.after && "ref" in c.after && c.after.grant?.required && !c.after.grant.tools.length) {
      c.status = "failed";
      c.message = "必需连接器需授权工具";
      return false;
    }
    if (
      c.after &&
      "ref" in c.after &&
      (failed.has(local.refKey(c.after.ref)) ||
        !local.entryAt(c.after.ref) ||
        (local.isArchived(c.after.ref) &&
          !(now && "ref" in now && local.refKey(now.ref) === local.refKey(c.after.ref))))
    ) {
      c.status = "failed";
      c.message = "资源未安装或已归档";
      return false;
    }
    return true;
  });
  if (!role || !ready.length) return;
  try {
    if (projected(role, ready) > 128) throw invalid("超过 128 项，请先调整角色容量或跳过该角色");
    const refs = new Map(role.resources.map((r) => [r.kind + ":" + r.id, r]));
    const tools = new Set(role.tools);
    const grants = { ...role.mcpGrants };
    for (const c of ready) {
      if (c.slot.startsWith("tool:")) {
        if (c.after) tools.add(c.slot.slice(5));
        else tools.delete(c.slot.slice(5));
        continue;
      }
      if (c.slot.startsWith("mcp:")) delete grants[c.slot.slice(4)];
      if (c.after && "ref" in c.after) {
        refs.set(c.slot, c.after.ref);
        if (c.after.grant) grants[c.after.ref.id] = c.after.grant;
      } else refs.delete(c.slot);
    }
    roles.saveRole({ ...role, tools: [...tools], resources: [...refs.values()], mcpGrants: grants });
    for (const c of ready) {
      c.status = "done";
      c.message = c.after ? (c.before ? "更新配置" : "新增") : "移除";
    }
  } catch (cause) {
    for (const c of ready) {
      c.status = "failed";
      c.message = cause instanceof Error ? cause.message : String(cause);
    }
  }
}
