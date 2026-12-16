import React, { useState } from "react";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { errorText } from "./AcademyModal.jsx";
import { McpEndpoint } from "./AcademyMcp.jsx";
import { KIND_LABELS, resourceVersionId } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole */
/** @typedef {import("./AcademyPanel.jsx").ResourceRef} ResourceRef */
/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {import("./AcademyPanel.jsx").Snapshot} Snapshot */
/** @typedef {import("./AcademyMcp.jsx").McpServer} McpServer */
/** @typedef {{entry: Entry, source: string, files: string[], scripts: string[], server: McpServer | null}} Dependency */
/** @typedef {AcademyRole & {description: string, conflicts: (AcademyRole & {description: string})[]}} IncomingRole */
/** @typedef {{token: string, roles: IncomingRole[], dependencies: Record<string, Dependency>}} ImportPreview */
/** @typedef {{ref: ResourceRef, name: string, problem: string}} SetupIssue */

/** @param {{companyId: number, onClose: () => void, onImported: (snapshot: Snapshot, imported: {key: string, name: string}[]) => void}} props */
export function RolePackageImport({ companyId, onClose, onImported }) {
  const [preview, setPreview] = useState(/** @type {ImportPreview | null} */ (null));
  const [selected, setSelected] = useState(/** @type {string[]} */ ([]));
  const [targets, setTargets] = useState(/** @type {Record<string, string>} */ ({}));
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function open() {
    setError(""); setBusy(true);
    try {
      const next = /** @type {ImportPreview | null} */ (await window.cubicle.pickRolePackage());
      if (next) {
        setPreview(next); setSelected(next.roles.map(({ key }) => key)); setTargets({}); setConfirmed(false);
      }
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  async function submit() {
    if (!preview || !confirmed || !selected.length) return;
    setError(""); setBusy(true);
    try {
      const { imported, snapshot } = /** @type {{imported: {key: string, name: string}[], snapshot: Snapshot}} */ (
        await window.cubicle.invoke("academy.rolePackage.import", {
          companyId, token: preview.token, confirmed: true,
          selections: selected.map((key) => targets[key] ? { key, action: "update", targetKey: targets[key] } : { key, action: "copy" }),
        }, { timeoutMs: 60_000 })
      );
      onImported(snapshot, imported);
    } catch (cause) { setError(errorText(cause)); }
    finally { setBusy(false); }
  }
  return <AcademyDialog wide title="导入角色包" testId="academy-role-import" onClose={onClose} busy={busy} onSubmit={submit}>
    <div className="academy-modal-body">
      {!preview ? <p>打开一个 .cubicle-role 文件，预览后选择要导入的角色。</p> : <>
        {preview.roles.map((role) => <section className="academy-mcp-preview" key={role.key}>
          <label className="academy-check-row">
            <input type="checkbox" checked={selected.includes(role.key)} disabled={busy}
              onChange={(event) => {
                setSelected((current) => event.target.checked ? [...current, role.key] : current.filter((key) => key !== role.key));
                setConfirmed(false);
              }} />
            <strong>{role.name}</strong> · {role.resources.length} 项资源
          </label>
          {role.description && <p>{role.description}</p>}
          {!!role.conflicts.length && <>
            <label>同名或同标识角色<select className="academy-input" value={targets[role.key] ?? ""} disabled={busy}
              onChange={(event) => { setTargets((previous) => ({ ...previous, [role.key]: event.target.value })); setConfirmed(false); }}>
              <option value="">另存为新角色</option>
              {role.conflicts.map(({ key, name }) => <option key={key} value={key}>更新 {name}（{key}）</option>)}
            </select></label>
            {role.conflicts.map((existing) => <RoleDiff key={existing.key} local={existing} incoming={role} />)}
          </>}
          <details><summary>配置与依赖</summary>
            <p>角色标识 {role.key}</p>
            <p>内置工具 {role.tools.join("、") || "使用默认内置工具"}</p>
            {role.persona && <pre className="academy-package-text">{role.persona}</pre>}
            {role.resources.map((ref) => preview.dependencies[resourceVersionId(ref)]).map(({ entry, source, files, scripts, server }) => {
              const grant = role.mcpGrants?.[entry.id];
              const bindings = server?.transport === "stdio" ? server.env : server?.headers;
              return <div className="academy-package-resource" key={resourceVersionId(entry)}>
                <strong>{entry.name} · {KIND_LABELS[entry.kind]} · {entry.version}</strong>
                <p className="academy-limit">来源 {source}</p>
                {!!files.length && <p>文件 {files.join("、")}</p>}
                {!!scripts.length && <p>附带脚本 {scripts.join("、")}</p>}
                {server && <McpEndpoint server={server} />}
                {!!Object.keys(bindings ?? {}).length && <p>凭据引用 {[...new Set(Object.values(bindings ?? {}))].join("、")}</p>}
                {server && <p>{grant?.required ? "必需" : "可选"} · {grant?.tools.join("、") || "尚无授权工具"}</p>}
                {entry.pi && <p>从官方目录补齐 · 需要 pi {entry.pi}</p>}
              </div>;
            })}
          </details>
        </section>)}
        <label className="academy-check-row"><input type="checkbox" checked={confirmed} disabled={busy}
          onChange={(event) => setConfirmed(event.target.checked)} />我已查看所选角色的脚本和连接器配置，确认导入</label>
      </>}
      {error && <p className="academy-banner" role="alert">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={busy} onClick={onClose}>取消</button>
      <button type="button" className={preview ? "academy-button" : "academy-button primary"} disabled={busy}
        onClick={() => void open()}>{preview ? "选择其他文件" : "打开角色包"}</button>
      {preview && <button type="submit" className="academy-button primary" disabled={busy || !confirmed || !selected.length}>
        {busy ? "正在导入…" : `导入 ${selected.length} 个角色`}
      </button>}
    </footer>
  </AcademyDialog>;
}

/** @param {{local: IncomingRole["conflicts"][number], incoming: IncomingRole}} props */
function RoleDiff({ local, incoming }) {
  const refs = (/** @type {ResourceRef[]} */ items) => items.map(({ kind, id, version, sha256 }) =>
    `${KIND_LABELS[kind]} ${id}@${version} · ${sha256.slice(0, 12)}`).join("\n");
  const grants = (/** @type {AcademyRole["mcpGrants"]} */ items) => Object.entries(items ?? {})
    .map(([id, grant]) => `${id} · ${grant.required ? "必需" : "可选"} · ${grant.tools.join("、")}`).join("\n");
  const lines = [
    ["名称", local.name, incoming.name], ["描述", local.description, incoming.description], ["提示词", local.persona, incoming.persona],
    ["内置工具", local.tools.join("、"), incoming.tools.join("、")], ["资源版本", refs(local.resources), refs(incoming.resources)],
    ["MCP 授权", grants(local.mcpGrants), grants(incoming.mcpGrants)],
  ].filter(([, before, after]) => before !== after);
  return <details><summary>与 {local.name}（{local.key}）的差异</summary>
    {lines.length ? lines.map(([label, before, after]) => <section className="academy-package-resource" key={label}>
      <h4>{label}</h4>
      <div className="academy-lifecycle-refs">
        <div><small>本机</small><pre className="academy-package-text">{before || "空"}</pre></div>
        <div><small>角色包</small><pre className="academy-package-text">{after || "空"}</pre></div>
      </div>
    </section>) : <p>配置相同。</p>}
  </details>;
}

/** @param {{role: AcademyRole, issues: SetupIssue[], onClose: () => void, onFix: (issue: SetupIssue) => void}} props */
export function RoleSetup({ role, issues, onClose, onFix }) {
  return <AcademyDialog title={`${role.name} · 依赖检查`} testId="academy-role-setup" onClose={onClose}>
    <div className="academy-modal-body">
      {issues.length ? issues.map((item, index) => <div className="academy-mcp-binding" key={`${resourceVersionId(item.ref)}:${index}`}>
        <span><strong>{item.name}</strong><small>{item.problem}</small></span>
        <button type="button" className="academy-button" onClick={() => onFix(item)}>{item.ref.kind === "mcp" ? "配置" : "查看官方目录"}</button>
      </div>) : <p>已检查当前设备和公司的依赖。</p>}
    </div>
    <footer className="academy-modal-footer"><button type="button" className="academy-button" onClick={onClose}>完成</button></footer>
  </AcademyDialog>;
}
