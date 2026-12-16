import React, { useEffect, useState } from "react";

/** @param {string | undefined} id */
export function sourceName(id) {
  return id?.startsWith("group:") ? "项目组" : id?.startsWith("company:") ? "公司" : "全局";
}

/** @typedef {{scope:{companyId?:number, groupId?:number}}} Props */
/** @param {Props} props */
export function VariablesPanel({ scope }) {
  const [data, setData] = useState(/** @type {any} */ (null));
  const [name, setName] = useState("");
  const [secret, setSecret] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    window.cubicle.invoke("settings.scoped.get", { scope }).then(setData, e => setError(e.message));
  }, []);
  /** @param {string} key @param {boolean} clear */
  async function save(key, clear) {
    setBusy(true); setError("");
    try {
      setData(await window.cubicle.invoke("settings.scoped.set", { scope, kind: "variable", name: key, clear, value, secret }));
      setName(""); setValue(""); setSecret(false);
    } catch (e) { setError(/** @type {any} */ (e).message); }
    finally { setBusy(false); }
  }
  return <div className="personnel-stack">
    <div>
      <div className="settings-section-title">员工环境变量</div>
      <p className="settings-section-hint">按变量名覆盖，从下一次执行起提供给员工的 Shell 命令。敏感值请选择「Shell 密钥」，命令仍可读取并输出它。</p>
    </div>
    {data?.variables.map((/** @type {any} */ item) => <div key={item.name} className="scope-row">
      <div><strong>{item.name}</strong> · {sourceName(item.source)}
        <small>{item.secret ? item.ready ? "Shell 密钥 · 已加密" : "密钥不可用，请重新配置" : item.value || "空字符串"}</small></div>
      <button type="button" className="task-mini-button" disabled={busy} onClick={() => {
        setName(item.name); setValue(item.value); setSecret(item.secret);
      }}>{item.source === data.current ? "编辑" : "覆盖"}</button>
      {item.source === data.current && <button className="task-mini-button" disabled={busy} onClick={() => void save(item.name, true)}>
        {item.source === "global" ? "删除" : "移除本级配置"}</button>}
    </div>)}
    <form className="settings-editor personnel-stack" onSubmit={event => { event.preventDefault(); void save(name, false); }}>
      <label className="personnel-field">变量名<input data-testid="variable-name" required placeholder="例如 APP_ENV" value={name} onChange={e => setName(e.target.value)} /></label>
      <label className="personnel-field">变量值<input data-testid="variable-value" autoComplete="off" type={secret ? "password" : "text"} required={secret} value={value} onChange={e => setValue(e.target.value)} /></label>
      <label className="settings-check"><input type="checkbox" checked={secret} onChange={e => setSecret(e.target.checked)} />Shell 密钥 · 在本机加密保存</label>
      <button className="settings-primary" data-testid="variable-save" disabled={busy || !data || !name.trim()}>保存到{sourceName(data?.current)}</button>
    </form>
    <small className="settings-section-hint">移除本级配置后恢复继承。没有上级配置时使用原有系统环境。</small>
    {error && <p role="alert">{error}</p>}
  </div>;
}

/** @param {Props} props */
export function CredentialsPanel({ scope }) {
  const [entries, setEntries] = useState(/** @type {import("./AcademyPanel.jsx").ResourceEntry[]} */ ([]));
  const [index, setIndex] = useState(0);
  const [detail, setDetail] = useState(/** @type {any} */ (null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const entry = entries[index];
  const current = scope.groupId ? "group:" + scope.groupId : scope.companyId ? "company:" + scope.companyId : "global";
  useEffect(() => {
    window.cubicle.invoke("academy.snapshot").then(result => setEntries(
      /** @type {import("./AcademyPanel.jsx").Snapshot} */ (result).installed.filter(item => item.kind === "mcp")
    ), e => setError(e.message));
  }, []);
  useEffect(() => {
    if (!entry) return;
    let active = true;
    setDetail(null); setNote(""); setError("");
    window.cubicle.invoke("academy.mcp.inspect", { scope, ref: entry }).then(
      result => { if (active) setDetail(result); }, e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [entry]);
  /** @param {string} [name] @param {string} [mode] @param {FormDataEntryValue|null} [value] */
  async function act(name, mode, value) {
    setBusy(true); setNote(""); setError("");
    try {
      if (name) {
        setDetail(await window.cubicle.invoke("academy.mcp.bind", { scope, ref: entry, name, mode, value }));
        setNote(mode === "clear" ? "已移除本级绑定。" : "已保存凭据绑定。");
      } else {
        const result = /** @type {{tools:unknown[]}} */ (await window.cubicle.invoke("academy.mcp.test", { scope, ref: entry }, { timeoutMs: 20000 }));
        setNote("连接成功，发现 " + result.tools.length + " 个工具。");
      }
    } catch (e) { setError(/** @type {any} */ (e).message); }
    finally { setBusy(false); }
  }
  return <div className="personnel-stack">
    <div className="settings-section-title">MCP 连接器凭据</div>
    <div className="settings-section-hint">在学院中管理连接器和工具授权。这里仅设置当前层级的认证信息。</div>
    {!entry ? <p className="task-empty">请先在学院添加 MCP 连接器。</p> :
      <label className="personnel-field">连接器<select value={index} disabled={busy} onChange={e => setIndex(Number(e.target.value))}>
        {entries.map((item, i) => <option value={i} key={item.sha256 + i}>{item.name} · {item.version}</option>)}
      </select></label>}
    {detail && <>
      <div className="settings-section-hint">{detail.server.url ?? detail.server.command}</div>
      {!detail.bindings.length && <p>此连接器无需凭据。</p>}
      {detail.bindings.map((/** @type {any} */ item) => <form key={index + item.name} className="settings-editor personnel-stack" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        void act(item.name, String(form.get("mode")), form.get("value"));
        event.currentTarget.reset();
      }}>
        <strong>{item.name} · {item.mode ? sourceName(item.source ?? current) : "未绑定"} · {item.ready ? item.variable ?? "已加密" : "待配置"}</strong>
        <label className="personnel-field">绑定方式<select name="mode">
          <option value="local" disabled={!detail.canEncrypt}>加密保存</option><option value="env">引用环境变量</option>
        </select></label>
        <label className="personnel-field">凭据值或变量名<input required type="password" name="value" autoComplete="off" /></label>
        <div className="settings-editor-actions">
          {item.mode && (item.source ?? current) === current && <button type="button" disabled={busy} className="settings-secondary" onClick={() => void act(item.name, "clear")}>{current === "global" ? "解除绑定" : "恢复继承"}</button>}
          <button disabled={busy} className="settings-primary">保存到{sourceName(current)}</button>
        </div>
      </form>)}
      <button className="settings-secondary" disabled={busy} onClick={() => void act()}>测试连接</button>
    </>}
    {note && <p role="status">{note}</p>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
