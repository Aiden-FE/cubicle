import React, { useState } from "react";
import { AcademyDialog, KIND_LABELS, resourceVersionId } from "./AcademyModal.jsx";
import { resourceSummary } from "./academy-summaries.js";
import { sourceLabel } from "./academy-resource-ref.js";

/**
 * @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry
 * @typedef {import("./AcademyPanel.jsx").AcademyRole} AcademyRole
 * @typedef {import("./AcademyPanel.jsx").ModalState} ModalState
 */

const REQUIREMENT_LABELS = {
  cli: "命令行工具",
  runtime: "运行环境",
  credential: "凭据",
  service: "外部服务",
  host: "宿主能力",
};

/**
 * @param {{ entries: ResourceEntry[], installed: boolean, refreshing: boolean, source: string,
 *   onRefresh: () => void, onBatch:(entries:ResourceEntry[])=>void, onBrowse: () => void, onDetail: (entry: ResourceEntry) => void }} props
 */
export function AcademyBrowser({ entries, installed, refreshing, source, onRefresh, onBrowse, onDetail, onBatch }) {
  const [picked,setPicked] = useState(/** @type {Map<string,ResourceEntry>} */ (new Map()));
  const [review,setReview] = useState(false);
  /** @param {ResourceEntry[]} items @param {boolean} [toggle] */
  function choose(items, toggle=false) {
    setPicked(current => {
      const next = new Map(current);
      for (const item of items) {
        const key = resourceVersionId(item);
        if (toggle && next.has(key)) next.delete(key);
        else next.set(key,item);
      }
      return next;
    });
  }
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [category, setCategory] = useState("");
  const query = search.trim().toLowerCase();
  const matches = entries.filter((entry) => (!kind || kind === entry.kind) && (!query || [
    entry.name, entry.id, entry.version, entry.description, resourceSummary(entry), sourceLabel(entry),
    ...(entry.categories ?? []), ...(entry.requirements?.map((r) => r.name) ?? []),
  ].join(" ").toLowerCase().includes(query)));
  const categories = [...new Set(entries.flatMap((entry) => entry.categories ?? []))].sort((a, b) => a.localeCompare(b, "zh-CN"));
  const filters = [
    { key: "", label: "全部用途", rows: matches },
    ...(installed ? [{ key: "external", label: "第三方技能", rows: matches.filter((e) => e.origin) }] : []),
    ...categories.map((label) => ({ key: "category:" + label, label, rows: matches.filter((e) => e.categories?.includes(label)) })),
    { key: "other", label: "未分类", rows: matches.filter((e) => !e.categories?.length && !e.origin) },
  ];
  const active = filters.find((filter) => filter.key === category) ?? filters[0];
  const rows = review && picked.size ? [...picked.values()] : active.rows;
  const skills = rows.filter(r => r.kind === "skill");
  return (
    <>
      <div className="academy-filters">
        <input type="search" className="academy-input" aria-label="搜索资源" placeholder="搜索名称、用途或运行依赖"
          value={search} onChange={(event) => setSearch(event.target.value)} />
        <select className="academy-input" aria-label="按资源类型筛选" value={kind}
          onChange={(event) => setKind(event.target.value)}>
          <option value="">全部类型</option>
          {Object.entries(KIND_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <span role="status">{rows.length} 项</span>
        {!installed && <button type="button" className="academy-button" data-testid="academy-refresh"
          title={source} disabled={refreshing} onClick={onRefresh}>{refreshing ? "刷新中…" : "刷新目录"}</button>}
      </div>
      {(!!skills.length || !!picked.size) && <div className="batch-bar">
        <button type="button" className="academy-button" data-testid="batch-all" onClick={()=>choose(skills)}>全选技能 · {skills.length}</button>
        <button type="button" className="academy-button" onClick={()=>choose(skills,true)}>反选</button>
        <span className="batch-count">已选 {picked.size} 项</span>
        {!!picked.size && <>
          <button type="button" className="academy-button" onClick={()=>setReview(!review)}>{review?"返回列表":"查看已选"}</button>
          <button type="button" className="academy-button" onClick={()=>{setPicked(new Map());setReview(false);}}>清空</button>
          <button type="button" data-testid="batch-preview" className="academy-button primary" onClick={()=>onBatch([...picked.values()])}>{installed?"分配给角色":"批量安装"}</button>
        </>}
      </div>}
      <div className="academy-workspace">
        <nav className="academy-index" aria-label="按用途分类筛选" data-testid="academy-category-filter">
          {filters.map((filter) => (
            <button type="button" key={filter.key} aria-pressed={filter === active} onClick={() => setCategory(filter.key)}>
              {filter.label}<span>{filter.rows.length}</span>
            </button>
          ))}
        </nav>
        {rows.length ? (
          <ul className="academy-list" key={JSON.stringify([query, kind, category])}>
            {rows.map((entry) => (
              <li className={picked.size ? "batch-card batch-active" : "batch-card"} key={resourceVersionId(entry)}>
                <button type="button" className="academy-row" data-testid="academy-row" data-resource-key={entry.key}
                  data-kind={entry.kind} onClick={() => onDetail(entry)} aria-haspopup="dialog">
                  <strong className="academy-row-name" data-testid="academy-row-name">{entry.name}</strong>
                  <span className="academy-summary">{resourceSummary(entry)}</span>
                  <span className="academy-row-meta">
                    <span>{entry.origin ? sourceLabel(entry) : KIND_LABELS[entry.kind]} · {entry.version}</span>
                    {!entry.compatible ? <span className="academy-incompatible">不兼容</span>
                      : installed || entry.installed ? <span className="academy-installed">已安装</span> : <span>查看 ›</span>}
                  </span>
                </button>
                {entry.kind === "skill" && <input type="checkbox" className="batch-pick"
                  aria-label={"选择 " + entry.name + " " + entry.version} checked={picked.has(resourceVersionId(entry))}
                  onChange={()=>choose([entry],true)} />}
              </li>
            ))}
          </ul>
        ) : (
          <div className="academy-placeholder" data-testid="academy-empty">
            {!entries.length && !installed && refreshing ? <p role="status">正在加载官方目录…</p>
              : entries.length ? <>
                <h2>没有匹配的资源</h2>
                <button type="button" className="academy-button" onClick={() => { setSearch(""); setCategory(""); setKind(""); }}>清除筛选</button>
              </> : installed ? <>
                <h2>尚未安装资源</h2><p>可以从官方目录安装，也可以导入第三方技能。</p>
                <button type="button" className="academy-button" onClick={onBrowse}>浏览官方目录</button>
              </> : <p>官方目录暂无资源。可以刷新目录，或从顶部导入技能。</p>}
          </div>
        )}
      </div>
    </>
  );
}

/**
 * @param {{ selected: ResourceEntry, roles: AcademyRole[], installed: boolean,
 *   onClose: () => void, onAction: (state: ModalState) => void, onManage: (entry: ResourceEntry) => void }} props
 */
export function ResourceDetail({ selected, installed, roles, onClose, onAction, onManage }) {
  const [roleKey, setRoleKey] = useState("");
  const assigned = roles.filter((role) => role.resources.some((ref) => resourceVersionId(ref) === resourceVersionId(selected)));
  const role = roles.find((item) => item.key === roleKey) ?? null;
  return (
    <AcademyDialog title={selected.name} onClose={onClose} testId="academy-detail-dialog">
      <section className="academy-modal-body academy-detail" aria-label="资源详情" data-testid="academy-detail">
        <div className="academy-detail-head">
          {selected.description && <p className="academy-description">{selected.description}</p>}
        </div>
        <dl className="academy-metadata">
          <div><dt>类型</dt><dd>{KIND_LABELS[selected.kind]}</dd></div>
          <div><dt>用途</dt><dd>{selected.categories?.join("、") || "未分类"}</dd></div>
          <div><dt>版本</dt><dd><code>{selected.version}</code>{selected.archived ? " · 已归档" : installed && " · 已安装"}</dd></div>
          <div><dt>SHA-256</dt><dd><code title={selected.sha256}>{selected.sha256}</code></dd></div>
          {selected.pi && <div><dt>兼容 pi</dt><dd><code>{selected.pi}</code></dd></div>}
          <div className="academy-source-meta"><dt>来源 · {sourceLabel(selected)}</dt><dd>{selected.url}</dd></div>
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
        {installed && selected.kind !== "role" && <p>已分配角色　{assigned.map((item) => item.name).join("、") || "暂无"}</p>}
      </section>
      <footer className="academy-modal-footer">
        {!installed || selected.kind === "role" ? (
          <button type="button" className="academy-button primary" disabled={!selected.compatible}
            data-testid={installed ? "academy-role-activate" : "academy-install-open"}
            onClick={() => onAction({ kind: installed ? "activate" : "install", entry: selected })}>
            {installed ? "启用角色模板" : "安装此版本"}
          </button>
        ) : <>
          <button type="button" className="academy-button" onClick={() => onManage(selected)}>引用与归档</button>
          {!selected.archived && <>
          <select className="academy-input" aria-label="分配给角色" value={roleKey} onChange={(event) => setRoleKey(event.target.value)}>
            <option value="">新建角色</option>
            {roles.map((item) => <option key={item.key} value={item.key}>{item.name}{assigned.includes(item) ? "（已分配）" : ""}</option>)}
          </select>
          <button type="button" className="academy-button primary" disabled={!selected.compatible}
            onClick={() => onAction({ kind: "edit", role, assign: selected })}>
            {role && assigned.includes(role) ? "编辑角色" : "分配给角色"}
          </button>
          </>}
        </>}
      </footer>
    </AcademyDialog>
  );
}
