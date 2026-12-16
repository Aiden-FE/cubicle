import { useRolePlan } from "./BatchRoles.jsx";
import React, { useState } from "react";
import { AcademyDialog, errorText, resourceVersionId } from "./AcademyModal.jsx";
import { resourceRef } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {import("../../src/shared/academy-batch.js").Batch} Batch */

/** @param {{roles: import("./AcademyPanel.jsx").AcademyRole[],companyId?:number,edit?:boolean,assign?:boolean,children?:React.ReactNode, entries:Entry[], installed:Entry[], onClose:()=>void, onStart:(id:string)=>void}} props */
export function BatchPreview({
  roles,
  companyId,
  edit = false,
  assign = false,
  children,
  entries,
  installed,
  onClose,
  onStart,
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const rows = entries.map((entry) => {
    const existing = installed.find((i) => i.key === entry.key);
    const issue =
      existing && existing.sha256 !== entry.sha256
        ? "同版本内容冲突"
        : existing?.archived
          ? "已归档"
          : !entry.compatible
            ? entry.incompatibility || "不兼容"
            : "";
    return { entry, issue, label: issue || (existing ? "复用" : "待安装") };
  });
  const usable = rows.filter((r) => !r.issue).map((r) => r.entry);
  const installs = edit || assign ? [] : usable.map(resourceRef);
  const { editor, targets, invalid } = useRolePlan({ roles, entries: edit ? installed : usable, companyId, edit });
  const disabled = invalid || (!installs.length && !targets.some((t) => t.changes.length));
  async function submit() {
    if (busy || disabled) return;
    setBusy(true);
    try {
      const result = /** @type {{id:string}} */ (
        await window.cubicle.invoke("academy.batch.submit", {
          installs,
          targets,
          confirmed: true,
          skipped: rows.filter((r) => r.issue && !edit).map((r) => r.entry.key + " · " + r.issue),
        })
      );
      onStart(result.id);
    } catch (cause) {
      setError(errorText(cause));
      setBusy(false);
    }
  }
  return (
    <AcademyDialog
      wide
      title={edit ? "批量编辑角色" : assign ? "批量分配技能" : "批量安装预览"}
      testId="batch-dialog"
      onSubmit={submit}
      onClose={onClose}
      busy={busy}
    >
      <section className="academy-modal-body">
        {children}
        {!edit && (
          <details>
            <summary>
              已选 {rows.length} 项 · 不可用 {rows.length - usable.length} 项
            </summary>
            {!assign && (
              <p>
                {children ? "第三方导入" : "官方目录"} · 确认后下载并校验所选版本，跳过 {rows.length - usable.length}{" "}
                项不可用资源。
              </p>
            )}
            <div>
              {rows.map(({ entry, label }) => (
                <div className="batch-line" key={resourceVersionId(entry)}>
                  <span>
                    {entry.name} · {entry.version}
                  </span>
                  <strong>{label}</strong>
                </div>
              ))}
            </div>
          </details>
        )}
        {editor}
        {error && <p role="alert">{error}</p>}
      </section>
      <footer className="academy-modal-footer">
        <button type="button" disabled={busy} className="academy-button" onClick={onClose}>
          返回调整
        </button>
        <button
          type="submit"
          data-testid="batch-submit"
          className="academy-button primary"
          disabled={disabled || busy}
        >
          {edit ? "确认修改" : assign ? "确认分配" : targets.length ? "安装并分配给角色" : "仅安装"} ·{" "}
          {installs.length || targets.length}
        </button>
      </footer>
    </AcademyDialog>
  );
}
