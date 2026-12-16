import React, { useState } from "react";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { errorText } from "./AcademyModal.jsx";

/** @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole */
/** @typedef {{roles: {key: string, name: string, count: number}[], resourceCount: number,
 *   contents: {name: string, persona: string, resources: string[]}[],
 *   findings: {id: string, label: string, kind: "secret" | "path" | "internal"}[]}} ExportPreview */
const riskLabels = { secret: "疑似密钥或敏感配置", path: "本机路径", internal: "内部地址" };

/** @param {{roles: AcademyRole[], onClose: () => void, onSaved: () => void}} props */
export function RolePackageExport({ roles, onClose, onSaved }) {
  const [selected, setSelected] = useState(/** @type {string[]} */ (roles.length === 1 ? [roles[0].key] : []));
  const [preview, setPreview] = useState(/** @type {ExportPreview | null} */ (null));
  const [exclusions, setExclusions] = useState(/** @type {string[]} */ ([]));
  const [accepted, setAccepted] = useState(/** @type {string[]} */ ([]));
  const [edits, setEdits] = useState(/** @type {Record<string, string>} */ ({}));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [needsReview, setNeedsReview] = useState(false);
  const payload = { roleKeys: selected, exclusions, accepted, edits };

  async function submit() {
    setBusy(true); setError("");
    try {
      if (preview && !needsReview && !preview.findings.length && confirmed) {
        if (await window.cubicle.exportRolePackage({ ...payload, confirmed: true })) onSaved();
      } else {
        setPreview(/** @type {ExportPreview} */ (await window.cubicle.invoke("academy.rolePackage.previewExport", payload, { timeoutMs: 60_000 })));
        setNeedsReview(false); setConfirmed(false);
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }

  return <AcademyDialog wide title="导出角色包" testId="academy-role-export" onClose={onClose} busy={busy} onSubmit={submit}>
    <div className="academy-modal-body">
      {!preview ? <section className="academy-role-package-choices">
        <div className="academy-role-summary">
          <header><h3>已选 {selected.length} 个角色</h3>
            <button type="button" className="academy-button" disabled={busy} onClick={() =>
              setSelected(selected.length === roles.length ? [] : roles.map(({ key }) => key))}>
              {selected.length === roles.length ? "清除全选" : "全选"}
            </button>
          </header>
        </div>
        {roles.map(({ key, name, resources }) => <label key={key} className="academy-check-row">
          <input type="checkbox" checked={selected.includes(key)} disabled={busy}
            onChange={(event) => setSelected((current) => event.target.checked ? [...current, key] : current.filter((id) => id !== key))} />
          {name} · {resources.length} 项资源
        </label>)}
      </section> : <>
        <p>{preview.roles.map(({ name }) => name).join("、")} · {preview.resourceCount} 项不同资源</p>
        <p className="academy-limit">预检可能遗漏敏感信息，请在分享前检查提示词、技能附件和连接器配置。</p>
        {!!preview.contents.length && <details><summary>查看将分享的角色和资源</summary>
          {preview.contents.map(({ name, persona, resources }, index) => <section className="academy-package-resource" key={index}>
            <strong>{name}</strong>{persona && <pre className="academy-package-text">{persona}</pre>}
            {!!resources.length && <p>资源 {resources.join("、")}</p>}
          </section>)}
        </details>}
        {preview.findings.map(({ id, kind, label }) => <section className="academy-mcp-preview" key={id}>
          <strong>{label} · {riskLabels[kind]}</strong>
          <label className="academy-check-row">
            <input type="checkbox" checked={exclusions.includes(id)} disabled={busy} onChange={(event) => {
              setExclusions((current) => event.target.checked ? [...current, id] : current.filter((key) => key !== id));
              setNeedsReview(true);
            }} />排除此内容
          </label>
          {kind === "internal" && <label className="academy-check-row">
            <input type="checkbox" checked={accepted.includes(id)} disabled={busy || exclusions.includes(id)} onChange={(event) => {
              setAccepted((current) => event.target.checked ? [...current, id] : current.filter((key) => key !== id));
              setNeedsReview(true);
            }} />已确认可分享该地址
          </label>}
          {!exclusions.includes(id) && <label>替换为可分享内容
            <textarea className="academy-input" rows={2} maxLength={32000} value={edits[id] ?? ""} disabled={busy}
              onChange={(event) => {
                setEdits((current) => ({ ...current, [id]: event.target.value })); setNeedsReview(true);
              }} />
          </label>}
        </section>)}
        {!preview.findings.length && !needsReview && <label className="academy-check-row">
          <input type="checkbox" checked={confirmed} disabled={busy} onChange={(event) => setConfirmed(event.target.checked)} />
          我已检查内容，可以分享此角色包
        </label>}
      </>}
      {error && <p role="alert" className="academy-banner">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={busy} onClick={preview ? () => {
        setPreview(null); setError(""); setExclusions([]); setAccepted([]); setEdits({});
      } : onClose}>{preview ? "返回选择" : "取消"}</button>
      <button type="submit" className="academy-button primary" disabled={busy || !selected.length || (!!preview && !needsReview && !confirmed)}>
        {busy ? "处理中…" : !preview ? "预检" : needsReview ? "重新预检" : "保存角色包"}
      </button>
    </footer>
  </AcademyDialog>;
}
