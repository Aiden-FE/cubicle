import React, { useEffect, useState } from "react";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { errorText } from "./AcademyModal.jsx";
import { resourceVersionId, sourceLabel } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry */
/** @typedef {import("./AcademyPanel.jsx").AcademyCompany} AcademyCompany */
/** @typedef {import("./AcademyPanel.jsx").Snapshot} Snapshot */
/** @typedef {{transport: "stdio", command: string, args: string[], env?: Record<string,string> }
 *   | {transport: "http", url: string, headers?: Record<string,string>}} McpServer */
/** @typedef {{name: string, description: string}} McpTool */
/** @typedef {{name: string, source?: string, ready: boolean, mode: "local" | "env" | null, variable: string | null}} Binding */
/** @typedef {{entry: ResourceEntry, server: McpServer, tools: McpTool[], canEncrypt: boolean, bindings: Binding[]}} McpDetails */
/** @typedef {{label: string, error: string} | {label: string, entry: ResourceEntry, server: McpServer,
 *   credentialNames: string[], localSecrets: string[]}} PreviewItem */
/** @typedef {{items: PreviewItem[], canEncrypt: boolean}} Preview */

/** @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole */
/** @param {{entries: ResourceEntry[], company?: AcademyCompany, roles: AcademyRole[], initialSelection?: ResourceEntry | null,
 *   onAssign: (entry: ResourceEntry, role: AcademyRole | null) => void,
 *   onManage: (entry: ResourceEntry, replacement?: ResourceEntry) => void,
 *   onSaved: (snapshot: Snapshot) => void, onBrowse: () => void}} props */
export function AcademyMcp({ entries, company, roles, initialSelection, onAssign, onManage, onSaved, onBrowse }) {
  const [editing, setEditing] = useState(/** @type {{mode: "form" | "json", base?: McpDetails} | null} */ (null));
  const [selected, setSelected] = useState(initialSelection ?? null);
  const [query, setQuery] = useState("");
  const matches = entries.filter((entry) => [entry.name, entry.id].some((value) => value.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <section className="academy-directory academy-mcp" aria-label="MCP 连接器">
      <div className="academy-mcp-actions">
        <input type="search" className="academy-input" placeholder="搜索连接器" aria-label="搜索连接器" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <button type="button" className="academy-button" disabled={!company} onClick={() => setEditing({ mode: "json" })}>导入 JSON</button>
        <button type="button" className="academy-button primary" disabled={!company} onClick={() => setEditing({ mode: "form" })}>＋ 新增连接器</button>
      </div>
      <p className="academy-limit">{company ? `凭据绑定到当前公司「${company.name}」。` : "创建公司后可配置连接器凭据。"}</p>
      <ul>
        {matches.map((entry) => <li key={resourceVersionId(entry)}>
          <div><h2>{entry.name}</h2><p>{entry.id} · {entry.version} · {sourceLabel(entry)}{entry.archived && " · 已归档"}</p></div>
          <button type="button" className="academy-button" onClick={() => onManage(entry)}>引用与归档</button>
          <button type="button" className="academy-button" disabled={!company} onClick={() => setSelected(entry)}>配置与测试</button>
        </li>)}
      </ul>
      {!matches.length && <div className="academy-placeholder">
        <p>{entries.length ? "没有匹配的连接器。" : "可添加自己的 MCP 连接器，或从官方目录安装。"}</p>
        {!entries.length && <button type="button" className="academy-button" onClick={onBrowse}>浏览官方目录</button>}
      </div>}
      {selected && company && <McpDetail entry={selected} company={company} roles={roles} onClose={() => setSelected(null)}
        onAssign={(role) => { setSelected(null); onAssign(selected, role); }}
        onEdit={(base) => { setSelected(null); setEditing({ mode: "form", base }); }} />}
      {editing && company && <McpEditor {...editing} company={company} onClose={() => setEditing(null)}
        onSaved={(snapshot, saved) => {
          onSaved(snapshot); setEditing(null);
          if (saved.length !== 1) return;
          if (editing.base) onManage(editing.base.entry, saved[0]);
          else setSelected(saved[0]);
        }} />}
    </section>
  );
}

/** @param {{server: McpServer}} props */
export function McpEndpoint({ server }) {
  return <div className="academy-mcp-endpoint">
    <small>{server.transport === "stdio" ? "stdio 启动命令与参数" : "HTTP 服务地址"}</small>
    <code>{server.transport === "stdio" ? [server.command, ...server.args.map((arg) => JSON.stringify(arg))].join(" ") : server.url}</code>
  </div>;
}

/** @param {{mode: "form"|"json", company: AcademyCompany, base?: McpDetails, onClose: () => void,
 *   onSaved: (snapshot: Snapshot, saved: ResourceEntry[]) => void}} props */
function McpEditor({ mode, base, company, onClose, onSaved }) {
  const [transport, setTransport] = useState(base?.server.transport ?? "stdio");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState(/** @type {{result: Preview, input: object} | null} */ (null));
  const [selected, setSelected] = useState(/** @type {string[]} */ ([]));
  const server = base?.server;
  const variables = server?.transport === "stdio" ? server.env : server?.headers;
  /** @param {React.FormEvent<HTMLFormElement>} event */
  async function submit(event) {
    const form = new FormData(event.currentTarget);
    setBusy(true); setError("");
    try {
      if (preview) {
        const result = /** @type {{snapshot: Snapshot, entries: ResourceEntry[]}} */ (await window.cubicle.invoke("academy.mcp.save", {
          ...preview.input, companyId: company.id, confirmed: true, selection: selected,
        }));
        onSaved(result.snapshot, result.entries);
        return;
      }
      let input;
      if (mode === "json") input = { json: form.get("json") };
      else {
        const fields = {};
        for (const line of String(form.get("variables") ?? "").split(/\r?\n/).filter((line) => line.trim())) {
          const separator = line.indexOf("=");
          if (separator < 1) throw new Error("请求头或环境变量请按每行一组「名称=值」填写。");
          Object.defineProperty(fields, line.slice(0, separator).trim(), { value: line.slice(separator + 1), enumerable: true, configurable: true });
        }
        const args = String(form.get("args") ?? "");
        input = {
          id: form.get("id"), name: form.get("name"), description: form.get("description"), base: base?.entry,
          server: transport === "stdio"
            ? { transport, command: String(form.get("command")).trim(), args: args ? args.split(/\r?\n/) : [], env: fields }
            : { transport, url: String(form.get("url")).trim(), headers: fields },
        };
      }
      const result = /** @type {Preview} */ (await window.cubicle.invoke("academy.mcp.preview", input));
      setSelected(result.items.filter((item) => !("error" in item)).map(({ label }) => label));
      setPreview({ result, input });
    } catch (cause) {
      setError(errorText(cause));
    } finally { setBusy(false); }
  }
  return <AcademyDialog title={mode === "json" ? "导入 MCP 配置" : base ? "编辑 MCP 连接器" : "新增 MCP 连接器"}
    testId="academy-mcp-editor" onClose={onClose} busy={busy} onSubmit={submit}>
    <div className="academy-modal-body">
      <fieldset className="academy-mcp-fields" hidden={!!preview} disabled={busy || !!preview}>
        {mode === "json" ? <label>mcpServers JSON
          <textarea name="json" className="academy-input" required rows={12} maxLength={524288} placeholder={'{ "mcpServers": { … } }'} />
        </label> : <>
          <label>连接器标识<input name="id" className="academy-input" required pattern="[a-z0-9][a-z0-9_\-]{0,63}" defaultValue={base?.entry.id} readOnly={!!base} /></label>
          <label>名称<input name="name" className="academy-input" required maxLength={120} defaultValue={base?.entry.name} /></label>
          <label>描述<input name="description" className="academy-input" maxLength={2000} defaultValue={base?.entry.description} /></label>
          <label>传输方式<select className="academy-input" value={transport} onChange={(event) => setTransport(event.target.value === "http" ? "http" : "stdio")}>
            <option value="stdio">stdio · 本机命令</option><option value="http">HTTP · 服务地址</option>
          </select></label>
          {transport === "stdio" ? <>
            <label>启动命令<input name="command" required className="academy-input" defaultValue={server?.transport === "stdio" ? server.command : ""} /></label>
            <label>参数（每行一个）<textarea name="args" className="academy-input" rows={3} defaultValue={server?.transport === "stdio" ? server.args.join("\n") : ""} /></label>
          </> : <label>服务地址<input name="url" className="academy-input" type="url" required defaultValue={server?.transport === "http" ? server.url : ""} /></label>}
          <label key={transport}>{transport === "stdio" ? "环境变量" : "请求头"}（每行一组名称=值）
            <textarea name="variables" className="academy-input" rows={3} defaultValue={server?.transport === transport
              ? Object.entries(variables ?? {}).map(([name, value]) => `${name}=${value}`).join("\n") : ""} />
          </label>
        </>}
        <p className="academy-limit">用 env:变量名声明凭据引用。请求头和环境变量中的明文值会加密绑定到「{company.name}」。</p>
      </fieldset>
      {preview?.result.items.map((item) => "error" in item
        ? <p key={item.label} className="academy-banner" role="alert"><strong>{item.label}</strong> · {item.error}</p>
        : <section className="academy-mcp-preview" key={item.label}>
          <label className="academy-check-row">
            <input type="checkbox" checked={selected.includes(item.label)} disabled={busy}
              onChange={(event) => setSelected((current) => event.target.checked ? [...current, item.label] : current.filter((part) => part !== item.label))} />
            <strong>{item.entry.name} · {item.entry.version}</strong>
          </label>
          <McpEndpoint server={item.server} />
          {!!item.credentialNames.length && <p className="academy-limit">凭据引用 · {item.credentialNames.join("、")}</p>}
        </section>)}
      {preview?.result.items.some((item) => !("error" in item) && item.localSecrets.length > 0) && !preview.result.canEncrypt &&
        <p className="academy-banner" role="alert">系统密钥存储不可用。请返回并将明文改为环境变量引用。</p>}
      {error && <p role="alert" className="academy-banner">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={busy} onClick={preview ? () => { setPreview(null); setError(""); } : onClose}>
        {preview ? "返回编辑" : "取消"}
      </button>
      <button type="submit" className="academy-button primary" disabled={busy || (!!preview && !selected.length)}>
        {busy ? "处理中…" : preview ? "确认保存" : "预览配置"}
      </button>
    </footer>
  </AcademyDialog>;
}

/** @param {{entry: ResourceEntry, company: AcademyCompany, roles: AcademyRole[], onAssign: (role: AcademyRole | null) => void,
 *   onClose: () => void, onEdit: (base: McpDetails) => void}} props */
function McpDetail({ entry, company, roles, onAssign, onClose, onEdit }) {
  const [detail, setDetail] = useState(/** @type {McpDetails | null} */ (null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [roleKey, setRoleKey] = useState("");
  const [binding, setBinding] = useState(/** @type {Binding | null} */ (null));
  const [mode, setMode] = useState(/** @type {"env" | "local" | "clear"} */ ("env"));
  const body = { ref: entry, companyId: company.id };
  useEffect(() => {
    let active = true;
    window.cubicle.invoke("academy.mcp.inspect", { ref: entry, companyId: company.id }).then(
      (next) => { if (active) setDetail(/** @type {McpDetails} */ (next)); },
      (cause) => { if (active) setError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [entry, company.id]);
  /** @param {() => Promise<void>} action */
  async function act(action) {
    setBusy(true); setError(""); setNotice("");
    try { await action(); } catch (cause) { setError(errorText(cause)); } finally { setBusy(false); }
  }
  return <AcademyDialog title={entry.name} testId="academy-mcp-detail" onClose={onClose} busy={busy}
    onSubmit={(event) => {
      if (!binding) return;
      const value = new FormData(event.currentTarget).get("credential");
      void act(async () => {
        const next = await window.cubicle.invoke("academy.mcp.bind", { ...body, name: binding.name, mode, value });
        setDetail(/** @type {McpDetails} */ (next)); setBinding(null); setNotice("凭据绑定已保存。");
      });
    }}>
    <div className="academy-modal-body">
      <p>{entry.version} · {sourceLabel(entry)}</p>
      {entry.description && <p>{entry.description}</p>}
      {detail && <>
        <McpEndpoint server={detail.server} />
        <section>
          <h3>「{company.name}」的凭据</h3>
          {detail.bindings.length === 0 && <p className="academy-limit">这个连接器无需配置凭据。</p>}
          {detail.bindings.map((item) => <div className="academy-mcp-binding" key={item.name}>
            <span><strong>{item.name}</strong><small>{item.source === "global" && item.mode ? "继承全局 · " : ""}{item.ready ? (item.mode === "env" ? `环境变量 ${item.variable}` : "已加密保存") : "待配置"}</small></span>
            <button type="button" className="academy-button" disabled={busy}
              onClick={() => { setBinding(item); setMode(item.mode ?? (detail.canEncrypt ? "local" : "env")); }}>{item.ready ? "更换" : "配置"}</button>
          </div>)}
          {binding && <div className="academy-mcp-preview" key={binding.name}>
            <label>绑定方式<select className="academy-input" value={mode}
              onChange={(event) => setMode(/** @type {typeof mode} */ (event.target.value))}>
              <option value="env">环境变量引用</option><option value="local" disabled={!detail.canEncrypt}>加密保存到本机</option>
              {binding.mode && binding.source !== "global" && <option value="clear">移除本级绑定</option>}
            </select></label>
            {mode !== "clear" && <label>{mode === "env" ? "环境变量名" : "凭据值"}
              <input key={mode} type={mode === "env" ? "text" : "password"} name="credential" className="academy-input" required
                autoComplete="off" defaultValue={mode === "env" ? binding.variable ?? binding.name : ""} />
            </label>}
            <button type="submit" className="academy-button" disabled={busy}>保存凭据</button>{" "}
            <button type="button" className="academy-button" disabled={busy} onClick={() => setBinding(null)}>取消</button>
          </div>}
        </section>
        {!!detail.tools.length && <section><h3>已发现 {detail.tools.length} 个工具</h3>
          <ul className="academy-mcp-tools">
            {detail.tools.map((tool) => <li key={tool.name}><strong>{tool.name}</strong>{tool.description && <small>{tool.description}</small>}</li>)}
          </ul>
        </section>}
        {!entry.archived && <div className="academy-mcp-actions">
          <select className="academy-input" aria-label="分配连接器的角色" value={roleKey}
            onChange={(event) => setRoleKey(event.target.value)}>
            <option value="">新建角色</option>
            {roles.map((role) => <option key={role.key} value={role.key}>{role.name}{role.resources.some((ref) =>
              resourceVersionId(ref) === resourceVersionId(entry)) ? "（已分配）" : ""}</option>)}
          </select>
          <button type="button" className="academy-button" disabled={busy}
            onClick={() => onAssign(roles.find(({ key }) => key === roleKey) ?? null)}>分配给角色</button>
        </div>}
      </>}
      {notice && <p role="status" className="academy-banner success">{notice}</p>}
      {error && <p role="alert" className="academy-banner">{error}</p>}
    </div>
    <footer className="academy-modal-footer">
      <button type="button" className="academy-button" disabled={!detail || busy} onClick={() => detail && onEdit(detail)}>编辑配置</button>
      <button type="button" className="academy-button primary" disabled={!detail || busy || !!binding}
        onClick={() => void act(async () => {
          const { tools } = /** @type {{tools: McpTool[]}} */ (await window.cubicle.invoke("academy.mcp.test", body, { timeoutMs: 20_000 }));
          setDetail((previous) => previous && { ...previous, tools });
          setNotice(`连接成功，发现 ${tools.length} 个工具。`);
        })}>{busy ? "处理中…" : "测试连接"}</button>
    </footer>
  </AcademyDialog>;
}
