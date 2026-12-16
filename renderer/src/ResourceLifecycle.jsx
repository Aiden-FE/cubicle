import React, { useEffect, useState } from "react";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { errorText } from "./AcademyModal.jsx";
import { resourceVersionId } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {import("./AcademyPanel.jsx").Snapshot} Snapshot */
/** @typedef {{archived: boolean, roles: {key: string, name: string}[],
 *  employees: {id: number, name: string, roleName: string, companyId: number}[], running: number[]}} Usage */
/** @typedef {"archive" | "restore" | "delete" | "upgrade" | "unbind"} Action */
const actions = { archive: "归档", restore: "恢复归档", delete: "彻底删除", upgrade: "升级所选引用", unbind: "解除所选引用" };

/** @param {{entry: Entry, replacement?: Entry, installed: Entry[], onClose: () => void, onChange: (snapshot: Snapshot) => void}} props */
export function ResourceLifecycle({ entry, replacement, installed, onClose, onChange }) {
  const [usage, setUsage] = useState(/** @type {Usage | null} */ (null));
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [action, setAction] = useState(/** @type {Action | null} */ (replacement ? "upgrade" : null));
  const [target, setTarget] = useState(replacement ? resourceVersionId(replacement) : "");
  const [roles, setRoles] = useState(/** @type {string[]} */ ([]));
  const [employees, setEmployees] = useState(/** @type {number[]} */ ([]));
  const [confirmed, setConfirmed] = useState(false);
  const options = installed.filter((item) => item.kind === "mcp" && item.id === entry.id && item.version !== entry.version && !item.archived);
  const inUse = Boolean(usage && (usage.roles.length || usage.employees.length || usage.running.length));
  const selecting = action === "upgrade" || action === "unbind";
  const valid = usage && action && (!selecting || roles.length + employees.length > 0)
    && (action !== "upgrade" || options.some((entry) => resourceVersionId(entry) === target)) && (action !== "delete" || !inUse);
  useEffect(() => {
    let active = true;
    window.cubicle.invoke("academy.resource.usage", entry).then(
      (result) => { if (active) setUsage(/** @type {Usage} */ (result)); },
      (cause) => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [entry]);
  return <AcademyDialog wide title={`${entry.name} · ${entry.version}`} testId="academy-resource-lifecycle" busy={busy} onClose={onClose}
    onSubmit={async () => {
      if (!valid || !confirmed) return;
      setBusy(true); setError("");
      try {
        const payload = { ref: entry, action, confirmed, roleKeys: roles, employeeIds: employees,
          replacement: options.find((entry) => resourceVersionId(entry) === target) };
        onChange(/** @type {Snapshot} */ (await window.cubicle.invoke("academy.resource.change", payload)));
      } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
    }}>
    <div className="academy-modal-body">
      {replacement && <p>已保存 {replacement.version}。已有引用保留当前版本，可选择升级对象。</p>}
      {usage && <>
        <label>操作<select className="academy-input" value={action ?? ""} disabled={busy}
          onChange={(event) => { setAction(/** @type {Action} */ (event.target.value) || null); setConfirmed(false); }}>
          <option value="">查看引用</option>
          <option value={usage.archived ? "restore" : "archive"}>{usage.archived ? "恢复归档" : "归档"}</option>
          <option value="delete" disabled={inUse}>彻底删除{inUse && "（仍有引用）"}</option>
          <option value="unbind" disabled={!usage.roles.length && !usage.employees.length}>解除所选引用</option>
          {entry.kind === "mcp" && options.length > 0 && <option value="upgrade">升级所选引用</option>}
        </select></label>
        {action === "upgrade" && <label>升级到<select className="academy-input" value={target} disabled={busy}
          onChange={(event) => setTarget(event.target.value)}>
          <option value="">选择版本</option>
          {options.map((item) => <option key={resourceVersionId(item)} value={resourceVersionId(item)}>{item.version}</option>)}
        </select></label>}
        <div className="academy-lifecycle-refs">
          <section><h3>角色 · {usage.roles.length}</h3>
            {usage.roles.map(({ key, name }) => <label className="academy-check-row" key={key}>
              {!!selecting && <input type="checkbox" checked={roles.includes(key)} onChange={(event) =>
                setRoles((current) => event.target.checked ? [...current, key] : current.filter((id) => id !== key))} disabled={busy} />}{name}
            </label>)}
          </section>
          <section><h3>员工快照 · {usage.employees.length}</h3>
            {usage.employees.map(({ id, name, roleName, companyId }) => <label className="academy-check-row" key={id}>
              {!!selecting && <input type="checkbox" checked={employees.includes(id)} onChange={(event) =>
                setEmployees((current) => event.target.checked ? [...current, id] : current.filter((key) => key !== id))} disabled={busy} />}
              <span>{name}<small>{roleName} · 公司 {companyId}{usage.running.includes(id) && " · 执行中"}</small></span>
            </label>)}
          </section>
        </div>
        {usage.running.length > 0 && <p className="academy-limit">当前有 {usage.running.length} 次执行使用此版本。员工快照变更从下一次执行开始。</p>}
        {action && <label className="academy-check-row"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)} />确认{actions[action]}</label>}
      </>}
      {error && <p className="academy-banner" role="alert">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={busy} onClick={onClose}>{replacement ? "保留旧引用并关闭" : "关闭"}</button>
      <button type="submit" className="academy-button primary" disabled={!valid || !confirmed || busy}>{busy ? "处理中…" : "应用变更"}</button>
    </footer>
  </AcademyDialog>;
}
