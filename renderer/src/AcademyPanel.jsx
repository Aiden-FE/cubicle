import React, { useEffect, useState } from "react";
import { AcademyModal, errorText, resourceVersionId } from "./AcademyModal.jsx";
import { useDialog } from "./useDialog.js";
import { AcademyBrowser, ResourceDetail } from "./AcademyBrowser.jsx";
import { BatchTasks } from "./BatchTasks.jsx";
import { BatchPreview } from "./AcademyBatch.jsx";
import { SkillImport } from "./SkillImport.jsx";
import { AcademyMcp } from "./AcademyMcp.jsx";
import { ResourceLifecycle } from "./ResourceLifecycle.jsx";
import { RolePackageExport } from "./RolePackageExport.jsx";
import { RolePackageImport, RoleSetup } from "./RolePackageImport.jsx";
import "./styles-academy.css";

/**
 * @typedef {"skill" | "mcp" | "plugin" | "role"} ResourceKind
 * @typedef {{ kind: ResourceKind, id: string, version: string, sha256: string }} ResourceRef
 * @typedef {{ kind: "cli" | "runtime" | "credential" | "service" | "host", name: string, detail?: string }} ResourceRequirement
 * @typedef {ResourceRef & { key: string, name: string, description: string, url: string, origin?: "github" | "local" | "manual" | "package",
 *   pi?: string, requirements?: ResourceRequirement[], categories?: string[], compatible: boolean, incompatibility: string | null, installed?: boolean, archived?: boolean }} ResourceEntry
 * @typedef {{tools: string[], required: boolean}} McpGrant
 * @typedef {{ key: string, name: string, tagline: string, persona: string,
 *   tools: string[], resources: ResourceRef[], role?: ResourceRef, mcpGrants?: Record<string, McpGrant> }} AcademyRole
 * @typedef {{ key: string, name: string, tagline: string, manifest?: { persona?: string, tools?: string[] } }} RosterRole
 * @typedef {{ source: string, roles: AcademyRole[], catalogError: string | null,
 *   installed: ResourceEntry[], resources: ResourceEntry[] }} Snapshot
 * @typedef {ResourceRef & { ok: boolean, echo: string, snapshot: Snapshot }} InstallResult
 * @typedef {{ role: AcademyRole }} RoleSaveResult
 * @typedef {"catalog" | "installed" | "roles" | "mcp"} AcademyView
 * @typedef {{id: number, name: string}} AcademyCompany
 * @typedef {{ kind: "install" | "activate", entry: ResourceEntry } | { kind: "edit", role: AcademyRole | null, assign?: ResourceEntry }} ModalState
 */

const VIEWS = /** @type {const} */ ([
  { id: "catalog", label: "官方目录" },
  { id: "installed", label: "已安装" },
  { id: "mcp", label: "MCP" },
  { id: "roles", label: "角色" },
]);

function requestCatalog() {
  return /** @type {Promise<Snapshot>} */ (window.cubicle.invoke("academy.refresh", undefined, { timeoutMs: 45_000 }));
}

/** @param {{ onClose: () => void, company?: AcademyCompany }} props */
export function AcademyPanel({ onClose, company }) {
  const dialogRef = useDialog(onClose);
  const [snapshot, setSnapshot] = useState(/** @type {Snapshot | null} */ (null));
  const [roster, setRoster] = useState(/** @type {RosterRole[]} */ ([]));
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState(/** @type {AcademyView} */ ("catalog"));
  const [detail, setDetail] = useState(/** @type {ResourceEntry | null} */ (null));
  const [managed, setManaged] = useState(/** @type {{ entry: ResourceEntry, replacement?: ResourceEntry } | null} */ (null));
  const [exporting, setExporting] = useState(false);
  const [importingRoles, setImportingRoles] = useState(false);
  const [setupKey, setSetupKey] = useState(/** @type {string | null} */ (null));
  const [repairConnector, setRepairConnector] = useState(/** @type {ResourceEntry | null} */ (null));
  const [readiness, setReadiness] = useState(/** @type {Record<string, import("./RolePackageImport.jsx").SetupIssue[]>} */ ({}));
  const [importing, setImporting] = useState(false);
  const [modal, setModal] = useState(/** @type {ModalState | null} */ (null));
  const [batch,setBatch] = useState(/** @type {ResourceEntry[]|null} */ (null));
  const [job,setJob] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([window.cubicle.invoke("academy.snapshot"), window.cubicle.invoke("role.list")]).then(
      async ([data, result]) => {
        if (!active) return;
        setSnapshot(/** @type {Snapshot} */ (data));
        setRoster(/** @type {{ roles: RosterRole[] }} */ (result).roles);
        setLoadError("");
        setRefreshing(true);
        setLoading(false);
        try {
          const latest = await requestCatalog();
          if (active) setSnapshot(latest);
        } catch (error) {
          if (active) setLoadError(errorText(error));
        } finally {
          if (active) setRefreshing(false);
        }
      },
      (error) => {
        if (!active) return;
        setLoadError(errorText(error));
        setLoading(false);
      },
    );
    return () => { active = false; };
  }, [retry]);

  // Refresh the directory after a background job finishes, without resetting an open editor.
  useEffect(()=>{
    if(!snapshot)return;
    let live=true, timer=0;
    async function track(){
      try{
        const jobs=/** @type {import("../../src/shared/academy-batch.js").Summary[]} */(await window.cubicle.invoke("academy.batch.list"));
        if(!live)return;
        if(jobs.some(j=>j.state==="queued"||j.state==="running"))timer=window.setTimeout(track,800);
        else {
          const latest=/** @type {Snapshot} */(await window.cubicle.invoke("academy.snapshot"));
          if(live)setSnapshot(latest);
        }
      }catch(cause){if(live)setLoadError(errorText(cause));}
    }
    void track();
    return ()=>{live=false;clearTimeout(timer);};
  },[!!snapshot,job]);

  async function closeTasks() {
    try {
      setSnapshot(/** @type {Snapshot} */(await window.cubicle.invoke("academy.snapshot")));
    } catch (cause) {setLoadError(errorText(cause));}
    finally {setJob("");}
  }

  async function refresh() {
    setRefreshing(true);
    setNotice("");
    setLoadError("");
    try {
      const data = await requestCatalog();
      setSnapshot(data);
      if (!data.catalogError) setNotice("资源目录已刷新。");
    } catch (error) {
      setLoadError(errorText(error));
    } finally {
      setRefreshing(false);
    }
  }

  /** @type {Map<string, AcademyRole>} */
  const rolesByKey = new Map(roster.map(({ key, name, tagline, manifest }) => [key, {
    key, name, tagline, persona: manifest?.persona ?? "", tools: manifest?.tools ?? [], resources: [],
  }]));
  for (const role of snapshot?.roles ?? []) rolesByKey.set(role.key, role);
  const roles = [...rolesByKey.values()];
  const connectors = snapshot?.installed.filter(({ kind }) => kind === "mcp") ?? [];
  const counts = { installed: snapshot?.installed.length, roles: roles.length, mcp: connectors.length };
  useEffect(() => {
    let active = true;
    const keys = snapshot?.roles.map(({ key }) => key);
    if (view !== "roles" || !company || !keys?.length) return;
    window.cubicle.invoke("academy.rolePackage.readiness", { keys, companyId: company.id }).then(
      (data) => { if (active) setReadiness(/** @type {typeof readiness} */ (data)); },
      (cause) => { if (active) setLoadError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [snapshot, view, company?.id]);
  const setupRole = roles.find(({ key }) => key === setupKey);

  /** @param {ModalState} next */
  function openModal(next) {
    setNotice("");
    setDetail(null);
    setModal(next);
  }

  /** @param {InstallResult} result */
  function completeInstall(result) {
    setSnapshot(result.snapshot);
    setImporting(false);
    if (importing) setView("installed");
    setDetail(result.snapshot.installed.find((item) => resourceVersionId(item) === resourceVersionId(result)) ?? null);
    setNotice(result.echo.trim() || "资源已安装。");
    setModal(null);
  }

  /** @param {AcademyRole} role */
  function completeRole(role) {
    setSnapshot((previous) => previous && ({
      ...previous, roles: [...previous.roles.filter(({ key }) => key !== role.key), role],
    }));
    setView("roles");
    setNotice(`已保存角色 ${role.name}。`);
    setModal(null);
  }

  return (
    <aside className="rail-drawer academy-panel" data-testid="academy-panel" ref={dialogRef}
      role="dialog" aria-modal="true" aria-labelledby="academy-title" tabIndex={-1}>
      <header className="academy-header">
        <h1 id="academy-title">学院</h1>
        <nav className="academy-nav" aria-label="学院资源">
          {VIEWS.map(({ id, label }) => (
            <button type="button" className="academy-nav-button" key={id} aria-pressed={view === id}
              data-testid={`academy-view-${id}`} onClick={() => { setView(id); setNotice(""); }}>
              {label}{snapshot && id !== "catalog" && <span>{counts[id]}</span>}
            </button>
          ))}
        </nav>
        <div className="academy-actions">
          <button type="button" className="academy-button" data-testid="batch-tasks" onClick={()=>setJob("all")}>批量任务</button>
          {view === "roles" ? (<>
            <button type="button" className="academy-button" data-testid="batch-edit" disabled={!snapshot || !roles.length} onClick={()=>setBatch([])}>批量编辑</button>
            <button type="button" className="academy-button" disabled={!snapshot || !company}
              data-testid="academy-role-package-import" onClick={() => setImportingRoles(true)}>导入角色包</button>
            <button type="button" className="academy-button" disabled={!snapshot || !roles.length}
              data-testid="academy-role-package-export" onClick={() => setExporting(true)}>导出角色包</button>
            <button type="button" className="academy-button primary" data-testid="academy-add-roles" disabled={!snapshot}
              onClick={() => openModal({ kind: "edit", role: null })}>新建角色</button>
          </>) : view !== "mcp" && (
            <button type="button" className="academy-button primary" data-testid="academy-import" disabled={!snapshot}
              onClick={() => { setNotice(""); setImporting(true); }}>＋ 导入技能</button>
          )}
          <button type="button" className="academy-close" data-testid="academy-close" onClick={onClose} aria-label="收起学院">×</button>
        </div>
      </header>

      {loadError && <div className="academy-banner" role="alert" data-testid="academy-error">
        学院请求失败：{loadError}{" "}
        <button type="button" className="academy-button" disabled={loading || refreshing}
          onClick={() => snapshot ? void refresh() : setRetry((value) => value + 1)}>重试</button>
      </div>}
      {snapshot?.catalogError && view === "catalog" && !refreshing && (
        <div className="academy-banner" role="status" data-testid="academy-catalog-error">
          无法更新官方目录。已安装的版本仍可使用。{`\n${snapshot.catalogError}`}
        </div>
      )}
      {notice && <div className="academy-banner success" role="status" data-testid="academy-echo">{notice}</div>}
      {!snapshot && loading && <p className="academy-placeholder" role="status">正在加载学院…</p>}

      {snapshot && view === "roles" && (
        <section className="academy-directory" aria-label="角色列表">
          {roles.length ? (
            <ul>
              {roles.map((role) => (
                <li key={role.key} data-testid="academy-role-entry" data-name={role.key}>
                  <div>
                    <h2>{role.name}</h2>
                    {role.tagline && <p>{role.tagline}</p>}
                    <p>{role.resources.length} 项已分配资源{role.role ? ` · 模板 ${role.role.id} ${role.role.version}` : ""}</p>
                  </div>
                  {!!readiness[role.key]?.length && <button type="button" className="academy-button" data-testid="academy-role-needs-setup"
                    onClick={() => setSetupKey(role.key)}>待完善 · {readiness[role.key].length}</button>}
                  <button type="button" className="academy-button" data-testid="academy-role-edit"
                    onClick={() => openModal({ kind: "edit", role })}>编辑角色</button>
                </li>
              ))}
            </ul>
          ) : <p className="academy-placeholder">新建角色，或使用已安装的角色模板。</p>}
        </section>
      )}

      {snapshot && view === "mcp" && (
        <AcademyMcp key={`${company?.id}:${repairConnector?.key ?? ""}`} entries={connectors} company={company} roles={roles}
          initialSelection={repairConnector}
          onAssign={(assign, role) => openModal({ kind: "edit", role, assign })}
          onManage={(entry, replacement) => setManaged({ entry, replacement })}
          onSaved={setSnapshot} onBrowse={() => setView("catalog")} />
      )}
      {snapshot && view !== "roles" && view !== "mcp" && (
        <AcademyBrowser key={view} installed={view === "installed"}
          entries={view === "installed" ? snapshot.installed : snapshot.resources}
          refreshing={refreshing} source={snapshot.source} onRefresh={refresh}
          onBatch={setBatch} onBrowse={() => setView("catalog")} onDetail={setDetail} />
      )}
      {batch && snapshot && <BatchPreview companyId={company?.id} entries={batch.length ? batch : snapshot.installed} edit={!batch.length} assign={view==="installed"} roles={roles} installed={snapshot.installed} onClose={()=>setBatch(null)}
        onStart={id=>{setBatch(null);setJob(id);}} />}
      {job && <BatchTasks id={job==="all"?"":job} onClose={()=>void closeTasks()} />}
      {detail && <ResourceDetail selected={snapshot?.installed.find((entry) => resourceVersionId(entry) === resourceVersionId(detail)) ?? detail} roles={roles}
        installed={!!snapshot?.installed.some((entry) => resourceVersionId(entry) === resourceVersionId(detail))}
        onClose={() => setDetail(null)} onAction={openModal}
        onManage={(entry) => { setDetail(null); setManaged({ entry }); }} />}
      {managed && snapshot && <ResourceLifecycle {...managed} installed={snapshot.installed}
        onClose={() => setManaged(null)} onChange={(next) => { setSnapshot(next); setManaged(null); setNotice("资源管理操作已完成。"); }} />}
      {exporting && snapshot && <RolePackageExport roles={roles} onClose={() => setExporting(false)}
        onSaved={() => { setExporting(false); setNotice("角色包已导出。"); }} />}
      {importingRoles && company && <RolePackageImport companyId={company.id} onClose={() => setImportingRoles(false)}
        onImported={(next, imported) => {
          setSnapshot(next); setImportingRoles(false); setNotice(`已导入 ${imported.length} 个角色。`);
          if (imported.length === 1) setSetupKey(imported[0].key);
        }} />}
      {setupRole && <RoleSetup role={setupRole} issues={readiness[setupRole.key] ?? []} onClose={() => setSetupKey(null)}
        onFix={({ ref, problem }) => {
          setSetupKey(null);
          if (ref.kind === "mcp") {
            if (problem.includes("授权")) { openModal({ kind: "edit", role: setupRole }); return; }
            setRepairConnector(connectors.find((item) => resourceVersionId(item) === resourceVersionId(ref)) ?? null);
            setView("mcp"); return;
          }
          const match = snapshot?.resources.find((item) => resourceVersionId(item) === resourceVersionId(ref));
          if (match && match.compatible) openModal({ kind: "install", entry: match });
          else { setView("catalog"); void refresh(); }
        }} />}
      {importing && snapshot && <SkillImport roles={roles} installed={snapshot.installed} onClose={() => setImporting(false)} onStart={id=>{setImporting(false);setJob(id);}} />}
      {modal && snapshot && <AcademyModal state={modal} roles={roles} installed={snapshot.installed} company={company}
        onClose={() => setModal(null)} onInstall={completeInstall} onRoleSave={completeRole} />}
    </aside>
  );
}
