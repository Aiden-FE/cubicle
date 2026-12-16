import React, { useRef, useState } from "react";
import { RoleResources } from "./RoleResources.jsx";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { KIND_LABELS, resourceGroupId, resourceRef } from "./academy-resource-ref.js";
import { RoleMcpGrants } from "./RoleMcpGrants.jsx";

export { AcademyDialog } from "./AcademyDialog.jsx";
export { KIND_LABELS, resourceVersionId } from "./academy-resource-ref.js";

/**
 * @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry
 * @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole
 * @typedef {import("./AcademyPanel.jsx").InstallResult} InstallResult
 * @typedef {import("./AcademyPanel.jsx").RoleSaveResult} RoleSaveResult
 * @typedef {import("./AcademyPanel.jsx").ModalState} ModalState
 */

const KEY_PATTERN = "[a-z0-9][a-z0-9_\\-]{0,63}";
const KEY_HINT = "以小写字母或数字开头，可用小写字母、数字、下划线和连字符，最多 64 个字符。";

/** @param {unknown} error */
export function errorText(error) {
  return /** @type {{ message?: string } | null} */ (error)?.message ?? String(error);
}

/** @param {FormData} form @param {string} field */
function fieldText(form, field) {
  return String(form.get(field) ?? "").trim();
}

/**
 * @param {{ state: ModalState, roles: AcademyRole[], installed: ResourceEntry[], company?: import("./AcademyPanel.jsx").AcademyCompany, onClose: () => void,
 *   onInstall: (result: InstallResult) => void, onRoleSave: (role: AcademyRole) => void }} props
 */
export function AcademyModal({ state, roles, installed, company, onClose, onInstall, onRoleSave }) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const existingRole = state.kind === "edit" ? state.role : null;
  const [mcpGrants, setMcpGrants] = useState(existingRole?.mcpGrants ?? {});
  const [assigned, setAssigned] = useState(() => {
    const initial = new Map(existingRole?.resources.map((resource) => [resourceGroupId(resource), resource]));
    if (state.kind === "edit" && state.assign) initial.set(resourceGroupId(state.assign), state.assign);
    return initial;
  });
  const activationKey = state.kind === "activate" && !roles.some(({ key }) => key === state.entry.id) ? state.entry.id : "";

  /** @param {React.FormEvent<HTMLFormElement>} event */
  async function submit(event) {
    event.preventDefault();
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    try {
      if (state.kind === "install") {
        const result = /** @type {InstallResult} */ (await window.cubicle.invoke("academy.install", {
          ...resourceRef(state.entry), confirmed: true,
        }, { timeoutMs: 120_000 }));
        onInstall(result);
        return;
      }

      const key = existingRole?.key ?? fieldText(form, "key");
      if (!existingRole && roles.some((role) => role.key === key)) {
        setError("这个角色标识已存在，请使用其他标识。");
        return;
      }
      const payload = state.kind === "activate" ? { key, role: resourceRef(state.entry) } : {
        key,
        name: fieldText(form, "name"),
        description: String(form.get("description") ?? ""),
        persona: String(form.get("persona") ?? ""),
        resources: [...assigned.values()].map(resourceRef),
        mcpGrants: Object.fromEntries([...assigned.values()].filter(({ kind, id }) => kind === "mcp" && Object.hasOwn(mcpGrants, id))
          .map(({ id }) => [id, mcpGrants[id]])),
        ...(existingRole ? { tools: existingRole.tools, expected: { resources:existingRole.resources, tools:existingRole.tools, mcpGrants:existingRole.mcpGrants } } : {}),
        ...(existingRole?.role ? { role: resourceRef(existingRole.role) } : {}),
      };
      const { role } = /** @type {RoleSaveResult} */ (await window.cubicle.invoke("academy.role.save", payload));
      onRoleSave(role);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const title = state.kind === "install" ? "确认安装" : state.kind === "activate" ? "启用角色模板" : existingRole ? "编辑角色" : "新建角色";
  const action = state.kind === "install" ? "确认安装" : state.kind === "activate" ? "启用角色" : "保存角色";
  const dialogKind = state.kind === "edit" && !existingRole ? "create" : state.kind;

  return (
    <AcademyDialog title={title} testId={`academy-${dialogKind}-dialog`} onClose={onClose} busy={busy} onSubmit={submit}>
        <div className="academy-modal-body">
          {state.kind === "edit" && state.assign && <p>已选中「{state.assign.name}」{state.assign.version}，保存角色后生效。</p>}
          {state.kind === "install" && (
            <>
              <p><strong>{state.entry.name}</strong> · {KIND_LABELS[state.entry.kind]} · <code>{state.entry.version}</code></p>
              <dl className="academy-confirm-details">
                <div><dt>下载来源</dt><dd>{state.entry.url}</dd></div>
                <div><dt>SHA-256</dt><dd><code>{state.entry.sha256}</code></dd></div>
                {state.entry.pi && <div><dt>兼容 pi</dt><dd><code>{state.entry.pi}</code></dd></div>}
              </dl>
              {state.entry.kind === "plugin" && (
                <p className="academy-banner academy-detail-warning" data-testid="academy-plugin-notice">
                  pi 插件包含可执行代码。分配给角色并由员工加载时，代码将在 AgentHost 中以应用的本机权限运行。
                </p>
              )}
              <p>确认后将下载并校验此版本，供角色分配时使用。</p>
            </>
          )}
          {state.kind !== "install" && (
            <>
              {state.kind === "activate" && <p>使用已安装的「{state.entry.name}」{state.entry.version} 创建角色。</p>}
              <label>角色标识
                <input className="academy-input" name="key" required pattern={KEY_PATTERN} readOnly={!!existingRole} disabled={busy}
                  data-testid="academy-role-key" aria-describedby="academy-key-hint" defaultValue={existingRole?.key ?? activationKey}
                  placeholder="reviewer" />
              </label>
              <p className="academy-limit" id="academy-key-hint">{existingRole ? "保存时更新这个角色。" : KEY_HINT}</p>
              {state.kind === "edit" && (
                <>
                  <label>角色名称
                    <input className="academy-input" name="name" required maxLength={120} disabled={busy}
                      data-testid="academy-role-name" defaultValue={existingRole?.name ?? ""} />
                  </label>
                  <label>角色描述
                    <input className="academy-input" name="description" maxLength={2000} disabled={busy}
                      defaultValue={existingRole?.tagline ?? ""} />
                  </label>
                  <label>角色提示词
                    <textarea className="academy-input" name="persona" rows={4} maxLength={32_000} disabled={busy}
                      defaultValue={existingRole?.persona ?? ""} />
                  </label>
                  <RoleResources installed={installed} assigned={assigned} onChange={setAssigned} disabled={busy} />
                  <RoleMcpGrants refs={[...assigned.values()].filter(({ kind }) => kind === "mcp")} installed={installed}
                    company={company} grants={mcpGrants} disabled={busy}
                    onChange={(id, grant) => setMcpGrants((previous) => ({ ...previous, [id]: grant }))} />
                  <p className="academy-limit">角色资源版本会在招聘时固定。已招聘员工可通过员工设置更新。</p>
                </>
              )}
            </>
          )}
          {error && <p className="academy-banner academy-detail-warning" role="alert">{error}</p>}
        </div>
        <footer className="academy-modal-footer">
          <button type="button" className="academy-button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="academy-button primary" disabled={busy}
            data-testid={state.kind === "install" ? "academy-install" : state.kind === "activate" ? "academy-activate-confirm" : "academy-role-save"}>
            {busy ? "处理中…" : action}
          </button>
        </footer>
    </AcademyDialog>
  );
}
