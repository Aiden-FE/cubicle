import React, { useEffect, useRef, useState } from "react";

/**
 * @typedef {import("./AcademyPanel.jsx").ResourceRef} ResourceRef
 * @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry
 * @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole
 * @typedef {import("./AcademyPanel.jsx").InstallResult} InstallResult
 * @typedef {import("./AcademyPanel.jsx").RoleSaveResult} RoleSaveResult
 * @typedef {import("./AcademyPanel.jsx").ModalState} ModalState
 */

export const KIND_LABELS = { skill: "技能", mcp: "MCP 配置", plugin: "pi 插件", role: "角色模板" };
const KEY_PATTERN = "[a-z0-9][a-z0-9_\\-]{0,63}";
const KEY_HINT = "以小写字母或数字开头，可用小写字母、数字、下划线和连字符，最多 64 个字符。";

/** @param {unknown} error */
export function errorText(error) {
  return /** @type {{ message?: string } | null} */ (error)?.message ?? String(error);
}

/** @param {ResourceRef} resource @returns {ResourceRef} */
function resourceRef({ kind, id, version, sha256 }) {
  return { kind, id, version, sha256 };
}

/** @param {ResourceRef} ref */
export function resourceVersionId({ kind, id, version, sha256 }) {
  return `${kind}:${id}@${version}:${sha256}`;
}

/** @param {ResourceRef} ref */
function resourceGroupId({ kind, id }) {
  return `${kind}:${id}`;
}

/** @param {FormData} form @param {string} field */
function fieldText(form, field) {
  return String(form.get(field) ?? "").trim();
}

/**
 * @param {{ title: string, testId: string, onClose: () => void, busy?: boolean, children: React.ReactNode,
 *   onSubmit?: React.FormEventHandler<HTMLFormElement> }} props
 */
export function AcademyDialog({ title, testId, onClose, busy, onSubmit, children }) {
  const ref = useRef(/** @type {HTMLDialogElement | null} */ (null));
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    const input = dialog?.querySelector("input:not([readonly])");
    if (input instanceof HTMLInputElement) input.focus();
    return () => dialog?.close();
  }, []);

  return (
    <dialog ref={ref} className="academy-modal" aria-labelledby="academy-modal-title" data-testid={testId}
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      onKeyDown={(event) => { if (event.key === "Tab" || event.key === "Escape") event.stopPropagation(); }}>
      <form onSubmit={onSubmit ?? ((event) => event.preventDefault())}>
        <header className="academy-modal-header">
          <h2 id="academy-modal-title">{title}</h2>
          <button type="button" className="academy-close" disabled={busy} onClick={onClose} aria-label="关闭弹窗">×</button>
        </header>
        {children}
      </form>
    </dialog>
  );
}

/**
 * @param {{ state: ModalState, roles: AcademyRole[], installed: ResourceEntry[], onClose: () => void,
 *   onInstall: (result: InstallResult) => void, onRoleSave: (role: AcademyRole) => void }} props
 */
export function AcademyModal({ state, roles, installed, onClose, onInstall, onRoleSave }) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const existingRole = state.kind === "edit" ? state.role : null;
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
        ...(existingRole ? { tools: existingRole.tools } : {}),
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

/**
 * @param {{ installed: ResourceEntry[], assigned: Map<string, ResourceRef>, disabled: boolean,
 *   onChange: (assigned: Map<string, ResourceRef>) => void }} props
 */
function RoleResources({ installed, assigned, disabled, onChange }) {
  /** @type {Map<string, ResourceEntry[]>} */
  const groups = new Map();
  for (const entry of installed) {
    if (entry.kind === "role") continue;
    const key = resourceGroupId(entry);
    const versions = groups.get(key) ?? [];
    versions.push(entry);
    groups.set(key, versions);
  }
  for (const key of assigned.keys()) {
    if (!groups.has(key)) groups.set(key, []);
  }

  return (
    <fieldset className="academy-assignments" disabled={disabled}>
      <legend>分配已安装资源</legend>
      {groups.size ? [...groups].map(([key, versions]) => {
        const current = assigned.get(key);
        const selectedId = current ? resourceVersionId(current) : "";
        const hasMissing = current && !versions.some((entry) => resourceVersionId(entry) === selectedId);
        const first = versions[0];
        const resource = first ?? current;
        if (!resource) return null;
        return (
          <label className="academy-assignment" key={key}>
            <span>{first?.name ?? resource.id}<small>{KIND_LABELS[resource.kind]}{first?.origin ? " · 第三方" : ""}</small></span>
            <select className="academy-input" data-testid="academy-role-resource" data-resource-id={key} value={selectedId}
              onChange={(event) => {
                const next = new Map(assigned);
                const entry = versions.find((item) => resourceVersionId(item) === event.target.value);
                if (entry) next.set(key, resourceRef(entry));
                else next.delete(key);
                onChange(next);
              }}>
              <option value="">未分配</option>
              {hasMissing && <option value={selectedId} disabled>{current.version}（本地缺失）</option>}
              {versions.map((entry) => {
                const id = resourceVersionId(entry);
                return <option key={id} value={id} disabled={!entry.compatible} title={entry.incompatibility ?? undefined}>
                  {entry.version}{entry.compatible ? "" : "（不兼容）"}
                </option>;
              })}
            </select>
          </label>
        );
      }) : <p className="academy-limit">先从学院目录安装技能、MCP 配置或 pi 插件。</p>}
    </fieldset>
  );
}
