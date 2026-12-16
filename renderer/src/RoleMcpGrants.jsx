import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { resourceVersionId } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceRef} ResourceRef */
/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry */
/** @typedef {import("./AcademyPanel.jsx").McpGrant} McpGrant */
/** @typedef {import("./AcademyPanel.jsx").AcademyCompany} AcademyCompany */
/** @typedef {import("./AcademyMcp.jsx").McpDetails} McpDetails */
/** @typedef {import("./AcademyMcp.jsx").McpTool} McpTool */

/** @param {{refs: ResourceRef[], installed: ResourceEntry[], company?: AcademyCompany, grants: Record<string, McpGrant>,
 *  disabled: boolean, onChange: (id: string, grant: McpGrant) => void}} props */
export function RoleMcpGrants({ refs, installed, company, grants, disabled, onChange }) {
  const [active, setActive] = useState(/** @type {ResourceRef | null} */ (null));
  /** @param {ResourceRef} ref */
  const name = (ref) => installed.find((item) => resourceVersionId(item) === resourceVersionId(ref))?.name ?? ref.id;
  if (!refs.length) return null;
  return <div className="academy-role-summary">
    <h3>MCP 工具授权</h3>
    {refs.map((ref) => <div key={resourceVersionId(ref)} className="academy-mcp-binding">
      <span>{name(ref)} <small>{grants[ref.id]?.tools.length || "未"}{grants[ref.id]?.tools.length ? " 个工具" : "授权"} · {grants[ref.id]?.required ? "必需" : "可选"}</small></span>
      <button type="button" className="academy-button" disabled={disabled || !company}
        onClick={() => setActive(ref)}>配置授权</button>
    </div>)}
    {active && company && createPortal(<GrantDialog entry={active} name={name(active)} company={company} grant={grants[active.id]}
      onClose={() => setActive(null)} onApply={(grant) => { onChange(active.id, grant); setActive(null); }} />, document.body)}
  </div>;
}

/** @param {{entry: ResourceRef, name: string, company: AcademyCompany, grant?: McpGrant,
 *  onClose: () => void, onApply: (grant: McpGrant) => void}} props */
function GrantDialog({ entry, name, company, grant, onClose, onApply }) {
  const [selected, setSelected] = useState(() => new Set(grant?.tools));
  const [required, setRequired] = useState(grant?.required ?? false);
  const [known, setKnown] = useState(/** @type {McpTool[]} */ ([]));
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(/** @type {string[]} */ (grant?.tools ?? []));
  useEffect(() => {
    let active = true;
    window.cubicle.invoke("academy.mcp.inspect", { ref: entry, companyId: company.id }).then(
      (data) => { if (active) setKnown(/** @type {McpDetails} */ (data).tools); },
      (cause) => { if (active) setError(cause?.message ?? String(cause)); },
    );
    return () => { active = false; };
  }, [entry, company.id]);
  const available = new Map(known.map((tool) => [tool.name, tool]));
  for (const tool of selected) if (!available.has(tool)) available.set(tool, { name: tool, description: "最近未发现" });
  const visible = [...available.values()].filter(({ name, description }) => `${name} ${description}`.toLowerCase().includes(query.trim().toLowerCase()));
  const added = grant ? known.filter((tool) => !checked.includes(tool.name)) : [];
  /** @param {boolean} allow */
  function selectVisible(allow) {
    setSelected((current) => {
      const next = new Set(current);
      for (const { name } of visible) { if (allow) next.add(name); else next.delete(name); }
      return next;
    });
    if (allow) setChecked((previous) => [...new Set([...previous, ...visible.map(({ name }) => name)])]);
  }
  return <AcademyDialog wide title={`${name} · 工具授权`} testId="academy-mcp-grant" busy={busy} onClose={onClose}
    onSubmit={() => onApply({ tools: [...selected].sort(), required })}>
    <div className="academy-modal-body">
      <label>连接器依赖<select className="academy-input" value={required ? "required" : "optional"} disabled={busy}
        onChange={(event) => setRequired(event.target.value === "required")}>
        <option value="optional">可选 · 服务不可用时继续执行</option><option value="required">必需 · 服务不可用时等待修复</option>
      </select></label>
      <div className="academy-mcp-actions">
        <input className="academy-input" type="search" placeholder="搜索工具" aria-label="搜索 MCP 工具" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="academy-button" disabled={busy}
          onClick={async () => {
            setBusy(true); setError("");
            try {
              const result = /** @type {{tools: McpTool[]}} */ (await window.cubicle.invoke("academy.mcp.test",
                { ref: entry, companyId: company.id }, { timeoutMs: 20_000 }));
              setKnown(result.tools);
            } catch (cause) {
              setError(/** @type {Error} */ (cause).message ?? String(cause));
            } finally { setBusy(false); }
          }}>{busy ? "正在连接…" : "发现工具"}</button>
      </div>
      {!!added.length && <p className="academy-limit">{added.length} 个发现的工具尚未授权。</p>}
      <div className="academy-role-summary">
        <header><h3>已授权 {selected.size} 项</h3><div>
          <button type="button" className="academy-button" disabled={!visible.length} onClick={() => selectVisible(true)}>全选结果</button>
          <button type="button" className="academy-button" disabled={!visible.length} onClick={() => selectVisible(false)}>清除结果</button>
        </div></header>
        <ul className="academy-mcp-grant-tools">{visible.map((tool) => <li key={tool.name}>
          <label className="academy-check-row"><input type="checkbox" checked={selected.has(tool.name)}
            onChange={(event) => setSelected((current) => {
              const next = new Set(current);
              if (event.target.checked) next.add(tool.name); else next.delete(tool.name);
              return next;
            })} /><span>{tool.name}<small>{tool.description}</small></span></label>
        </li>)}</ul>
        {known.length === 0 && <p className="academy-limit">使用当前公司「{company.name}」的凭据发现工具。</p>}
      </div>
      {error && <p className="academy-banner" role="alert">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={busy} onClick={onClose}>取消</button>
      <button type="submit" className="academy-button primary" disabled={busy || (required && !selected.size)}>应用授权</button>
    </footer>
  </AcademyDialog>;
}
