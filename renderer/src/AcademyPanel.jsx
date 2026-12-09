import React, { useEffect, useState } from "react";
import { AcademyModal, KIND_LABELS, errorText, resourceVersionId } from "./AcademyModal.jsx";
import { useDialog } from "./useDialog.js";
import "./styles-academy.css";

/**
 * @typedef {"skill" | "mcp" | "plugin" | "role"} ResourceKind
 * @typedef {{ kind: ResourceKind, id: string, version: string, sha256: string }} ResourceRef
 * @typedef {{ kind: "cli" | "runtime" | "credential" | "service" | "host", name: string, detail?: string }} ResourceRequirement
 * @typedef {ResourceRef & { key: string, name: string, description: string, url: string,
 *   pi?: string, requirements?: ResourceRequirement[], categories?: string[], compatible: boolean, incompatibility: string | null, installed?: boolean }} ResourceEntry
 * @typedef {{ key: string, name: string, tagline: string, persona: string,
 *   tools: string[], resources: ResourceRef[], role?: ResourceRef }} AcademyRole
 * @typedef {{ key: string, name: string, tagline: string, manifest?: { persona?: string, tools?: string[] } }} RosterRole
 * @typedef {{ source: string, roles: AcademyRole[], catalogError: string | null,
 *   installed: ResourceEntry[], resources: ResourceEntry[] }} Snapshot
 * @typedef {{ ok: boolean, echo: string, snapshot: Snapshot }} InstallResult
 * @typedef {{ role: AcademyRole }} RoleSaveResult
 * @typedef {"catalog" | "installed" | "roles"} AcademyView
 * @typedef {{ kind: "install" | "activate", entry: ResourceEntry } | { kind: "edit", role: AcademyRole | null }} ModalState
 */

const REQUIREMENT_LABELS = {
  cli: "命令行工具",
  runtime: "运行环境",
  credential: "凭据",
  service: "外部服务",
  host: "宿主能力",
};

const VIEWS = /** @type {const} */ ([
  { id: "catalog", label: "资源目录" },
  { id: "installed", label: "已安装" },
  { id: "roles", label: "角色" },
]);

function requestCatalog() {
  return /** @type {Promise<Snapshot>} */ (window.cubicle.invoke("academy.refresh", undefined, { timeoutMs: 45_000 }));
}

/** @param {{ onClose: () => void }} props */
export function AcademyPanel({ onClose }) {
  const dialogRef = useDialog(onClose);
  const [snapshot, setSnapshot] = useState(/** @type {Snapshot | null} */ (null));
  const [roster, setRoster] = useState(/** @type {RosterRole[]} */ ([]));
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState(/** @type {AcademyView} */ ("catalog"));
  const [search, setSearch] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [selection, setSelection] = useState("");
  const [modal, setModal] = useState(/** @type {ModalState | null} */ (null));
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
  const entries = (view === "installed" ? snapshot?.installed : snapshot?.resources) ?? [];
  const categoryOptions = [...new Set(entries.flatMap(({ categories }) => categories ?? []))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const query = search.trim().toLowerCase();
  const rows = entries.filter((entry) => {
    const categories = entry.categories ?? [];
    const categoryMatches = categoryFilter === "none"
      ? categories.length === 0
      : !categoryFilter || categories.includes(categoryFilter.slice("category:".length));
    return categoryMatches && (!kindFilter || entry.kind === kindFilter) && (
      !query || [entry.name, entry.id, entry.version, entry.description, ...categories].some((text) => text.toLowerCase().includes(query))
    );
  });
  const selected = rows.find((entry) => resourceVersionId(entry) === selection) ?? rows[0];
  const locallyInstalled = Boolean(selected && (view === "installed" || selected.installed));

  /** @param {AcademyView} next */
  function changeView(next) {
    setView(next);
    setSearch("");
    setKindFilter("");
    setCategoryFilter("");
  }

  /** @param {ModalState} next */
  function openModal(next) {
    setNotice("");
    setModal(next);
  }

  /** @param {InstallResult} result */
  function completeInstall(result) {
    setSnapshot(result.snapshot);
    setNotice(result.echo.trim() || "资源已安装。");
    setModal(null);
  }

  /** @param {AcademyRole} role */
  function completeRole(role) {
    setSnapshot((previous) => previous && ({
      ...previous, roles: [...previous.roles.filter(({ key }) => key !== role.key), role],
    }));
    changeView("roles");
    setNotice(`已保存角色 ${role.name}。`);
    setModal(null);
  }

  return (
    <aside className="rail-drawer academy-panel" data-testid="academy-panel" ref={dialogRef}
      role="dialog" aria-modal="true" aria-labelledby="academy-title" tabIndex={-1}>
      <header className="academy-header">
        <button type="button" className="academy-close" data-testid="academy-close" onClick={onClose} aria-label="收起学院">×</button>
        <div className="academy-heading">
          <h1 id="academy-title">学院</h1>
          {view === "roles" ? (
            <button type="button" className="academy-button primary" data-testid="academy-add-roles" disabled={!snapshot || refreshing}
              onClick={() => openModal({ kind: "edit", role: null })}>新建角色</button>
          ) : (
            <button type="button" className="academy-button primary" data-testid="academy-refresh" disabled={loading || refreshing}
              onClick={() => void refresh()}>{refreshing ? "正在刷新…" : "刷新目录"}</button>
          )}
        </div>
        <nav className="academy-nav" aria-label="学院资源">
          {VIEWS.map(({ id, label }) => (
            <button type="button" className="academy-nav-button" key={id} aria-pressed={view === id}
              data-testid={`academy-view-${id}`} onClick={() => { changeView(id); setNotice(""); }}>{label}</button>
          ))}
        </nav>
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
                  <button type="button" className="academy-button" data-testid="academy-role-edit" disabled={refreshing}
                    onClick={() => openModal({ kind: "edit", role })}>编辑角色</button>
                </li>
              ))}
            </ul>
          ) : <p className="academy-placeholder">新建角色，或使用已安装的角色模板。</p>}
        </section>
      )}

      {snapshot && view !== "roles" && !entries.length && (
        view === "catalog" && refreshing ? (
          <p className="academy-placeholder" role="status">正在加载资源目录…</p>
        ) : (
          <div className="academy-placeholder" data-testid="academy-empty">
            <h2>{view === "catalog" ? "目录暂无资源" : "尚未安装资源"}</h2>
            <p>{view === "catalog" ? "点击刷新目录重试。" : "在资源目录中选择版本并安装。"}</p>
          </div>
        )
      )}
      {snapshot && view !== "roles" && entries.length > 0 && (
        <div className="academy-workspace">
          <section className="academy-index" aria-label={view === "catalog" ? "目录版本" : "已安装版本"}>
            <div className="academy-filters">
              <input type="search" className="academy-input" aria-label="搜索资源" placeholder="搜索资源" value={search}
                onChange={(event) => setSearch(event.target.value)} />
              <div className="academy-filter-line">
                <select className="academy-input" aria-label="按资源类型筛选" value={kindFilter}
                  onChange={(event) => setKindFilter(event.target.value)}>
                  <option value="">所有类型</option>
                  {Object.entries(KIND_LABELS).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
                </select>
                <span role="status">{rows.length} 个版本</span>
              </div>
              <select className="academy-input" aria-label="按用途分类筛选" data-testid="academy-category-filter" value={categoryFilter}
                onChange={(event) => setCategoryFilter(event.target.value)}>
                <option value="">所有用途</option>
                {categoryOptions.map((category) => <option key={category} value={`category:${category}`}>{category}</option>)}
                <option value="none">未分类</option>
              </select>
            </div>
            <ul className="academy-list">
              {rows.map((entry) => {
                const id = resourceVersionId(entry);
                return (
                  <li key={id}>
                    <button type="button" className="academy-row" data-testid="academy-row" data-resource-key={entry.key}
                      data-kind={entry.kind} aria-pressed={selected === entry} onClick={() => setSelection(id)}>
                      <span className="academy-row-name" data-testid="academy-row-name">{entry.name}</span>
                      <span className="academy-row-meta">{KIND_LABELS[entry.kind]} · {entry.version}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {!rows.length && <p className="academy-no-results">试试其他关键词或资源类型。</p>}
          </section>

          {selected ? (
            <section className="academy-detail" aria-label="资源详情" data-testid="academy-detail">
              <div className="academy-detail-head">
                <h2>{selected.name}</h2>
                {selected.description && <p className="academy-description">{selected.description}</p>}
              </div>
              <dl className="academy-metadata">
                <div><dt>类型</dt><dd>{KIND_LABELS[selected.kind]}</dd></div>
                <div><dt>用途</dt><dd>{selected.categories?.join("、") || "未分类"}</dd></div>
                <div><dt>版本</dt><dd><code>{selected.version}</code>{locallyInstalled && " · 已安装"}</dd></div>
                <div><dt>SHA-256</dt><dd><code title={selected.sha256}>{selected.sha256.slice(0, 12)}</code></dd></div>
                {selected.pi && <div><dt>兼容 pi</dt><dd><code>{selected.pi}</code></dd></div>}
                <div className="academy-source-meta"><dt>来源</dt><dd>{selected.url}</dd></div>
              </dl>
              {selected.requirements && selected.requirements.length > 0 && (
                <section className="academy-requirements" aria-labelledby="academy-requirements-title" data-testid="academy-requirements">
                  <h3 id="academy-requirements-title">运行依赖</h3>
                  <ul>
                    {selected.requirements.map(({ kind, name, detail }) => (
                      <li key={`${kind}:${name}`}>
                        <span className="academy-requirement-kind">{REQUIREMENT_LABELS[kind]}</span>
                        <div>
                          <strong>{name}</strong>
                          {detail && <p>{detail}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              {!selected.compatible && <p className="academy-banner academy-detail-warning" role="status">
                {selected.incompatibility ?? "此版本与内置 pi 不兼容。"}
              </p>}
              <div className="academy-actions">
                {!locallyInstalled ? (
                  <button type="button" className="academy-button primary" data-testid="academy-install-open"
                    disabled={!selected.compatible || refreshing} onClick={() => openModal({ kind: "install", entry: selected })}>安装此版本</button>
                ) : selected.kind === "role" ? (
                  <button type="button" className="academy-button primary" data-testid="academy-role-activate"
                    disabled={!selected.compatible || refreshing} onClick={() => openModal({ kind: "activate", entry: selected })}>启用角色模板</button>
                ) : (
                  <button type="button" className="academy-button" onClick={() => changeView("roles")}>管理角色资源</button>
                )}
              </div>
            </section>
          ) : <div className="academy-placeholder compact">没有与当前筛选匹配的版本。</div>}
        </div>
      )}

      {snapshot && <footer className="academy-footer"><span>官方清单</span><code>{snapshot.source}</code></footer>}
      {modal && snapshot && <AcademyModal state={modal} roles={roles} installed={snapshot.installed}
        onClose={() => setModal(null)} onInstall={completeInstall} onRoleSave={completeRole} />}
    </aside>
  );
}
