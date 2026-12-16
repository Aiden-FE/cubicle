import React, { useEffect, useRef, useState } from "react";
import { tokenText } from "./scene/tokenReadout.js";

/** @param {string | null} workspaceRoot @param {object} scope @param {() => Promise<unknown>} save */
async function saveWithWorkspaceInitialization(workspaceRoot, scope, save) {
  try {
    await save();
    return true;
  } catch (err) {
    const code = /** @type {{ code?: string }} */ (err ?? {}).code;
    if (!workspaceRoot || code !== "workspace_initialization_required") throw err;
  }
  const result = await window.cubicle.confirmInitializeWorkspace(workspaceRoot, scope);
  if (result.error) throw new Error(result.error);
  if (!result.initialized) return false;
  await save();
  return true;
}

/**
 * 公司 · 项目组切换器（票 08 起收进左轨）：Lists and "create" live in
 * dropdown panels — the office canvas stays untouched. 公司列表带各公司
 * 活跃数（进行中/待验收，来自 office.get 快照里的 taskCounts 聚合）。
 *
 * @param {{
 *   snapshot: import("./App.jsx").OfficeSnapshotData | null,
 *   onSettings: (level:string) => void,
 *   onChanged: () => Promise<void> | void,
 * }} props
 */
export function Switcher({ snapshot, onSettings, onChanged }) {
  const [openPanel, setOpenPanel] = useState(/** @type {"company" | "group" | null} */ (null));
  const [companyName, setCompanyName] = useState("");
  const [groupName, setGroupName] = useState("");
  const [workspaceDraft, setWorkspaceDraft] = useState(/** @type {{ companyId: number, path: string } | null} */ (null));
  const [workspaceChange, setWorkspaceChange] = useState(/** @type {{ groupId: number, path: string } | null} */ (null));
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const zoneRef = useRef(/** @type {HTMLDivElement | null} */ (null));

  const companies = snapshot?.companies ?? [];
  const groups = snapshot?.groups ?? [];
  const activeCompany = companies.find((c) => c.id === snapshot?.activeCompanyId);
  const activeGroup = groups.find((g) => g.id === snapshot?.activeGroupId);
  const draftPath = workspaceDraft && workspaceDraft.companyId === activeCompany?.id ? workspaceDraft.path : null;
  const changePath = workspaceChange && workspaceChange.groupId === activeGroup?.id ? workspaceChange.path : null;

  useEffect(() => {
    if (!openPanel) return;
    const onDown = (/** @type {MouseEvent} */ event) => {
      if (zoneRef.current && !zoneRef.current.contains(/** @type {Node} */ (event.target))) setOpenPanel(null);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [openPanel]);

  /** @param {() => Promise<unknown>} action @param {boolean} [refresh] */
  async function run(action, refresh = true) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await action();
      if (refresh && result !== false) await onChanged();
    } catch (err) {
      setError(/** @type {Error} */ (err).message ?? String(err));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /** @param {number} companyId */
  const pickCompany = (companyId) =>
    run(() => window.cubicle.invoke("office.setActive", { companyId }));

  /**
   * @param {number} companyId
   * @param {number} groupId
   */
  const pickGroup = (companyId, groupId) =>
    run(() => window.cubicle.invoke("office.setActive", { companyId, groupId }));

  function chooseDraftWorkspace() {
    const companyId = activeCompany?.id;
    if (!companyId) return;
    void run(async () => {
      const directory = await window.cubicle.pickWorkspaceFolder();
      if (directory !== null) setWorkspaceDraft({ companyId, path: directory });
    }, false);
  }

  /** @param {string | null} [selectedWorkspace] */
  function changeWorkspace(selectedWorkspace = null) {
    const groupId = activeGroup?.id;
    if (!groupId) return;
    void run(async () => {
      const workspaceRoot = selectedWorkspace ?? await window.cubicle.pickWorkspaceFolder();
      if (workspaceRoot === null) return false;
      setWorkspaceChange({ groupId, path: workspaceRoot });
      const saved = await saveWithWorkspaceInitialization(workspaceRoot, { companyId: activeCompany?.id, groupId }, () =>
        window.cubicle.invoke("projectGroup.setWorkspace", { groupId, workspaceRoot }),
      );
      if (saved) setWorkspaceChange(null);
      return saved;
    });
  }

  function openWorkspace() {
    const groupId = activeGroup?.id;
    if (!groupId) return;
    void run(async () => {
      const message = await window.cubicle.openProjectGroupWorkspace(groupId);
      if (message) throw new Error(message);
    }, false);
  }

  return (
    <div className="switcher" ref={zoneRef}>
      <div className="switcher-bar">
        <button
          type="button"
          className="switcher-trigger"
          data-testid="company-switcher"
          aria-expanded={openPanel === "company"}
          onClick={() => setOpenPanel((p) => (p === "company" ? null : "company"))}
          aria-label={`切换公司（当前：${activeCompany?.name ?? "未选择公司"}）`}
        >
          <span className="switcher-value" data-testid="company-name" title={activeCompany?.name ?? "未选择公司"}>
            {activeCompany?.name ?? "未选择公司"}
          </span>
          <span className="switcher-caret">▾</span>
        </button>
        <span className="dot-sep">·</span>
        <button
          type="button"
          className="switcher-trigger"
          data-testid="group-switcher"
          aria-expanded={openPanel === "group"}
          onClick={() => setOpenPanel((p) => (p === "group" ? null : "group"))}
          aria-label={`切换项目组（当前：${activeGroup?.name ?? "暂无项目组"}）`}
        >
          <span className="switcher-value" data-testid="group-name" title={activeGroup?.name ?? "暂无项目组"}>
            {activeGroup?.name ?? "暂无项目组"}
          </span>
          <span className="switcher-caret">▾</span>
        </button>
      </div>

      {openPanel === "company" ? (
        <div className="switcher-panel" data-testid="company-panel">
          <div className="switcher-panel-title scoped-heading">公司
            {activeCompany && <button type="button" className="task-mini-button" data-testid="company-settings" onClick={() => { setOpenPanel(null); onSettings("company"); }}>公司设置</button>}
          </div>
          <div className="switcher-options">
            {companies.map((company) => {
              const counts = snapshot?.taskCounts?.[String(company.id)];
              return (
                <button
                  key={company.id}
                  type="button"
                  data-testid="company-item"
                  data-running={String(counts?.running ?? 0)}
                  data-review={String(counts?.review ?? 0)}
                  className={company.id === snapshot?.activeCompanyId ? "active" : ""}
                  disabled={busy}
                  onClick={() => {
                    setOpenPanel(null);
                    void pickCompany(company.id);
                  }}
                >
                  {company.name}
                  <span className="switcher-active-count" data-testid="company-active">
                    进行中 {counts?.running ?? 0} · 待验收 {counts?.review ?? 0}
                  </span>
                  {/* 票 12 验收 3: 公司级 token 聚合（host 聚合走信封；未计量不是 0） */}
                  <span
                    className="switcher-token-count"
                    data-testid="company-tokens"
                    data-measured={snapshot?.companyTokens?.[String(company.id)]?.measured === true ? "true" : "false"}
                  >
                    tokens {tokenText(snapshot?.companyTokens?.[String(company.id)])}
                  </span>
                </button>
              );
            })}
          </div>
          <form
            className="switcher-form"
            onSubmit={(event) => {
              event.preventDefault();
              const name = companyName.trim();
              if (!name || busy) return;
              void run(async () => {
                await window.cubicle.invoke("company.create", { name });
                setCompanyName("");
                setOpenPanel(null);
              });
            }}
          >
            <input
              data-testid="company-name-input"
              placeholder="新公司名字"
              value={companyName}
              onChange={(event) => setCompanyName(event.target.value)}
            />
            <button data-testid="company-create" type="submit" disabled={busy}>
              新建公司
            </button>
          </form>
        </div>
      ) : null}

      {openPanel === "group" ? (
        <div className="switcher-panel switcher-panel-group" data-testid="group-panel">
          <div className="switcher-panel-title scoped-heading">项目组
            {activeGroup && <button type="button" className="task-mini-button" data-testid="group-settings" onClick={() => { setOpenPanel(null); onSettings("group"); }}>项目组设置</button>}
          </div>
          <div className="switcher-options">
            {groups.length === 0 ? <div className="switcher-empty">这家公司还没有项目组</div> : null}
            {groups.map((group) => (
              <button
                key={group.id}
                type="button"
                data-testid="group-item"
                className={group.id === snapshot?.activeGroupId ? "active" : ""}
                disabled={busy}
                onClick={() => {
                  setOpenPanel(null);
                  void pickGroup(group.companyId, group.id);
                }}
              >
                {group.name}
              </button>
            ))}
          </div>
          {activeGroup ? (
            <section className="switcher-workspace" aria-label="当前项目组工作区">
              <div className="switcher-panel-title">当前项目组工作区</div>
              <div className="switcher-workspace-path" data-testid="group-workspace-root" title={activeGroup.workspaceRoot ?? undefined}>
                {activeGroup.workspaceRoot ?? "尚未绑定 Git 工作区"}
              </div>
              <div className="switcher-workspace-actions">
                <button type="button" data-testid="group-workspace-change" disabled={busy} onClick={() => changeWorkspace()}>
                  {activeGroup.workspaceRoot || changePath ? "更换目录" : "绑定目录"}
                </button>
                {activeGroup.workspaceRoot ? (
                  <button type="button" data-testid="group-workspace-open" disabled={busy} onClick={openWorkspace}>
                    打开目录
                  </button>
                ) : null}
              </div>
              {changePath ? (
                <>
                  <div className="switcher-workspace-path" data-testid="group-workspace-change-draft" title={changePath}>{changePath}</div>
                  <div className="switcher-workspace-actions">
                    <button type="button" data-testid="group-workspace-save-change" disabled={busy} onClick={() => changeWorkspace(changePath)}>
                      绑定所选目录
                    </button>
                    <button type="button" disabled={busy} onClick={() => setWorkspaceChange(null)}>取消选择</button>
                  </div>
                </>
              ) : null}
              {activeGroup.workspaceRoot ? (
                <p className="switcher-hint">更换目录后，旧工单继续使用原工作区。源文件保存在工作区，验收产出可在工单详情查看。</p>
              ) : null}
            </section>
          ) : null}
          <form
            className="switcher-group-form"
            onSubmit={(event) => {
              event.preventDefault();
              const name = groupName.trim();
              const companyId = snapshot?.activeCompanyId;
              if (!name || busy || !companyId) return;
              void run(async () => {
                const payload = { companyId, name, ...(draftPath ? { workspaceRoot: draftPath } : {}) };
                const saved = await saveWithWorkspaceInitialization(draftPath, { companyId: activeCompany?.id }, () =>
                  window.cubicle.invoke("projectGroup.create", payload),
                );
                if (!saved) return false;
                setGroupName("");
                setWorkspaceDraft(null);
                setOpenPanel(null);
              });
            }}
          >
            <div className="switcher-form">
              <input
                data-testid="group-name-input"
                placeholder="新项目组名字"
                aria-label="新项目组名字"
                value={groupName}
                onChange={(event) => setGroupName(event.target.value)}
              />
              <button data-testid="group-create" type="submit" disabled={busy}>
                新建项目组
              </button>
            </div>
            <div className="switcher-workspace-actions">
              <button type="button" data-testid="group-workspace-pick" disabled={busy || !activeCompany} onClick={chooseDraftWorkspace}>
                {draftPath ? "更换所选目录" : "选择 Git 工作区（可选）"}
              </button>
              {draftPath ? (
                <button type="button" data-testid="group-workspace-clear" disabled={busy} onClick={() => setWorkspaceDraft(null)}>
                  取消选择
                </button>
              ) : null}
            </div>
            {draftPath ? <div className="switcher-workspace-path" data-testid="group-workspace-draft" title={draftPath}>{draftPath}</div> : null}
          </form>
          <div className="switcher-hint">新项目组建好后办公室会直接切过去。</div>
          {error ? <div className="switcher-error switcher-group-error" role="alert">{error}</div> : null}
        </div>
      ) : null}

      {error && openPanel !== "group" ? <div className="switcher-error" role="alert">{error}</div> : null}
    </div>
  );
}

