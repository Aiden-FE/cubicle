import React, { useEffect, useState } from "react";
import { VariablesPanel, CredentialsPanel, sourceName } from "./ScopedPanels.jsx";
import { AboutPanel } from "./AboutPanel.jsx";
import { ModelsPanel } from "./ModelsPanel.jsx";
import { NetworkSettingsPanel } from "./NetworkSettingsPanel.jsx";
import { useDialog } from "./useDialog.js";

const SETTINGS_TAB_KEY = "cubicle.settingsTab";
const TABS = [
  { key: "appearance", label: "外观" },
  { key: "models", label: "模型" },
  { key: "network", label: "网络" },
  { key: "variables", label: "环境变量" },
  { key: "credentials", label: "MCP 凭据" },
  { key: "git", label: "Git" },
  { key: "about", label: "关于" },
];

/**
 * Unified Settings (ticket 14): one centered modal behind the top-right gear.
 * Appearance, model connections, and About share this modal.
 *
 * @param {{
 *   snapshot: import("./App.jsx").OfficeSnapshotData | null,
 *   initialLevel: string,
 *   viewPrefs: { plate: boolean },
 *   setViewPref: (key: "plate", value: boolean) => void,
 *   status: { state?: string, pid?: number, dataDir?: string },
 *   onClose: () => void,
 * }} props
 */
export function SettingsModal({ snapshot, initialLevel, viewPrefs, setViewPref, status, onClose }) {
  const [level, setLevel] = useState(initialLevel);
  const company = snapshot?.companies.find(c => c.id === snapshot.activeCompanyId);
  const group = snapshot?.groups.find(g => g.id === snapshot.activeGroupId);
  const scope = { companyId: level !== "global" ? company?.id : undefined, groupId: level === "group" ? group?.id : undefined };
  const shared = ["variables", "git", "credentials", "models"];
  const [tab, setTab] = useState(() => {
    if (initialLevel !== "global") return "variables";
    try {
      const saved = window.localStorage.getItem(SETTINGS_TAB_KEY);
      return TABS.some((entry) => entry.key === saved) ? String(saved) : "appearance";
    } catch {
      return "appearance";
    }
  });
  const dialogRef = useDialog(onClose);

  useEffect(() => {
    try {
      window.localStorage.setItem(SETTINGS_TAB_KEY, tab);
    } catch {
      // settings must still open without storage
    }
  }, [tab]);

  return (
    <div className="settings-scrim" data-testid="settings-scrim" onClick={onClose}>
      <div
        className="settings-modal"
        data-testid="settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        ref={dialogRef}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-header">
          <div>
            <div className="settings-title">设置</div>
            <div className="settings-subtitle">{level === "global" ? "全局凭据默认供所有公司使用" : level === "company" ? company?.name : company?.name + " / " + group?.name}</div>
          </div>
          <div className="scope-picker" aria-label="配置层级">
            {["global", "company", "group"].map((key, i) => <button key={key} type="button" data-testid={"scope-" + key}
              disabled={i === 1 ? !company : i === 2 && !group} aria-pressed={level === key}
              onClick={() => { setLevel(key); if (i && !shared.includes(tab)) setTab("variables"); }}>
              {["全局", "公司", "项目组"][i]}</button>)}
          </div>
          <button type="button" className="settings-close" data-testid="settings-close" aria-label="关闭设置" onClick={onClose}>
            ✕
          </button>
        </header>

        <div className="settings-status" data-testid="settings-status" data-state={status.state ?? "unknown"}>
          <span className="settings-status-dot" aria-hidden="true" />
          <span>{statusLabel(status.state)}</span>
          {status.pid ? <span className="settings-status-meta">host pid {status.pid}</span> : null}
          {status.dataDir ? <span className="settings-status-meta" title={status.dataDir}>数据目录 {status.dataDir}</span> : null}
        </div>

        <div className="settings-body">
          <nav className="settings-tabs" role="tablist" aria-label="设置分区">
            {TABS.filter(item => level === "global" || shared.includes(item.key)).map((entry) => (
              <button
                key={entry.key}
                type="button"
                role="tab"
                id={`settings-tab-${entry.key}`}
                aria-controls={tab === entry.key ? `settings-panel-${entry.key}` : undefined}
                aria-selected={tab === entry.key}
                className={tab === entry.key ? "settings-tab active" : "settings-tab"}
                data-testid={`settings-tab-${entry.key}`}
                onClick={() => setTab(entry.key)}
              >
                {entry.label}
              </button>
            ))}
          </nav>

          <section key={level} className="settings-content" role="tabpanel" id={`settings-panel-${tab}`} aria-labelledby={`settings-tab-${tab}`} data-testid={`settings-panel-${tab}`}>
            {tab === "appearance" ? (
              <div className="settings-appearance" data-testid="appearance-panel">
                <div className="settings-section-head">
                  <div>
                    <div className="settings-section-title">办公室显示</div>
                    <div className="settings-section-hint">画布上的员工姓名、角色和 token 名牌；员工状态由动作和电脑屏幕直接表达，不写状态文字。</div>
                  </div>
                </div>
                <label className="settings-check settings-check-card">
                  <input
                    type="checkbox"
                    data-testid="toggle-plate"
                    checked={viewPrefs.plate}
                    onChange={(event) => setViewPref("plate", event.target.checked)}
                  />
                  <span>
                    <strong>名牌</strong>
                    <small>显示员工姓名、角色和 token 汇总</small>
                  </span>
                </label>
              </div>
            ) : null}
            {tab === "models" ? <ModelsPanel scope={scope} /> : null}
            {tab === "network" ? <NetworkSettingsPanel /> : null}
            {tab === "git" ? <GitSettingsPanel scope={scope} /> : null}
            {tab === "variables" && <VariablesPanel scope={scope} />}
            {tab === "credentials" && <CredentialsPanel scope={scope} />}
            {tab === "about" ? <AboutPanel embedded /> : null}
          </section>
        </div>
      </div>
    </div>
  );
}

/** @param {{scope:object}} props */
function GitSettingsPanel({ scope }) {
  const [source, setSource] = useState("");
  const [own, setOwn] = useState(false);
  /** @param {any} data */
  function update(data) {
    setSource(sourceName(data.identitySource));
    setOwn(data.current !== "global" && data.current === data.identitySource);
  }
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(true);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    window.cubicle.invoke("settings.scoped.get", { scope }).then((payload) => {
      if (!active) return;
      update(payload);
      const { identity } = /** @type {{ identity: { name: string, email: string } }} */ (payload);
      setName(identity.name);
      setEmail(identity.email);
    }).catch((error) => {
      if (!active) return;
      setFailed(true);
      setMessage(error?.message ?? "读取 Git 身份失败。");
    }).finally(() => {
      if (active) setPending(false);
    });
    return () => { active = false; };
  }, []);

  /** @param {React.SyntheticEvent} event */
  async function save(event, clear = false) {
    event.preventDefault();
    setPending(true);
    setMessage("");
    try {
      const payload = await window.cubicle.invoke("settings.scoped.set", { scope, kind: "git", name, email, clear });
      update(payload);
      const { identity } = /** @type {{ identity: { name: string, email: string } }} */ (payload);
      setName(identity.name);
      setEmail(identity.email);
      setFailed(false);
      setMessage("已保存 Git 身份。");
    } catch (error) {
      setFailed(true);
      setMessage(/** @type {{message?: string}} */ (error)?.message ?? "保存 Git 身份失败。");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="personnel-stack" data-testid="git-settings" onSubmit={(event) => void save(event)}>
      <div className="settings-section-head">
        <div>
          <div className="settings-section-title">Git 提交身份 · {source}</div>
          <div className="settings-section-hint">项目已配置完整的姓名和邮箱时优先使用项目身份，其余提交使用这里的设置。</div>
        </div>
      </div>
      <label className="personnel-field">姓名
        <input data-testid="git-identity-name" value={name} required disabled={pending} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="personnel-field">邮箱
        <input data-testid="git-identity-email" value={email} required disabled={pending} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <button type="submit" className="personnel-button personnel-primary" data-testid="git-identity-save" disabled={pending || !name.trim() || !email.trim()}>保存</button>
      {own && <button type="button" className="settings-secondary" disabled={pending} onClick={event => void save(event, true)}>恢复继承</button>}
      {message ? <p role={failed ? "alert" : "status"}>{message}</p> : null}
    </form>
  );
}

/** @param {string | undefined} state */
function statusLabel(state) {
  if (state === "online") return "引擎宿主在线";
  if (state === "starting") return "引擎宿主启动中";
  if (state === "offline") return "引擎宿主离线";
  return "引擎宿主未知";
}
