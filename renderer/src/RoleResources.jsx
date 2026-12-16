import React, { useState } from "react";
import { createPortal } from "react-dom";
import { AcademyDialog } from "./AcademyDialog.jsx";
import { KIND_LABELS, resourceGroupId, resourceRef, resourceVersionId } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} ResourceEntry */
/** @typedef {import("./AcademyPanel.jsx").ResourceRef} ResourceRef */
/** @typedef {{ installed: ResourceEntry[], assigned: Map<string, ResourceRef>,
 *   onChange: (assigned: Map<string, ResourceRef>) => void }} ResourceProps */

/** @typedef {Exclude<ResourceRef["kind"], "role">} AssignableKind */
/** @type {AssignableKind[]} */
const kinds = ["skill", "mcp", "plugin"];

/** @param {ResourceProps & { disabled: boolean }} props */
export function RoleResources({ installed, assigned, disabled, onChange }) {
  const [selection, setSelection] = useState(/** @type {{ kind: AssignableKind, review: boolean } | null} */ (null));
  const exact = new Map(installed.map((entry) => [resourceVersionId(entry), entry]));
  return (
    <div className="academy-role-resources">
      {kinds.map((kind) => {
        const selected = [...assigned.values()].filter((ref) => ref.kind === kind);
        return (
          <section className="academy-role-summary" key={kind} data-testid={`academy-role-summary-${kind}`}>
            <header>
              <h3>{KIND_LABELS[kind]} <span>{selected.length} 项</span></h3>
              <div>
                {!!selected.length && <button type="button" className="academy-button" disabled={disabled}
                  data-testid="academy-role-show" onClick={() => setSelection({ kind, review: true })}>查看全部</button>}
                <button type="button" className="academy-button" disabled={disabled}
                  data-testid="academy-role-add" onClick={() => setSelection({ kind, review: false })}>＋ 添加</button>
              </div>
            </header>
            {!!selected.length && <ul>
              {selected.slice(0, 3).map((ref) => <li key={resourceGroupId(ref)}>{exact.get(resourceVersionId(ref))?.name ?? ref.id}</li>)}
              {selected.length > 3 && <li>＋{selected.length - 3}</li>}
            </ul>}
          </section>
        );
      })}
      {selection && createPortal(
        <ResourcePicker {...selection} installed={installed} assigned={assigned}
          onClose={() => setSelection(null)} onChange={(next) => { onChange(next); setSelection(null); }} />,
        document.body,
      )}
    </div>
  );
}

/** @param {ResourceProps & { kind: AssignableKind, review: boolean, onClose: () => void }} props */
function ResourcePicker({ kind, review, installed, assigned, onClose, onChange }) {
  const [draft, setDraft] = useState(() => new Map(assigned));
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState("");
  /** @type {Map<string, ResourceEntry[]>} */
  const groups = new Map();
  for (const entry of installed) {
    if (entry.kind !== kind) continue;
    const key = resourceGroupId(entry);
    const versions = groups.get(key) ?? [];
    versions.push(entry);
    groups.set(key, versions);
  }
  for (const versions of groups.values()) {
    versions.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  }
  const categories = [...new Set([...groups.values()].flatMap((versions) => versions.flatMap((entry) => entry.categories ?? [])))].sort();
  const results = [...groups].flatMap(([key, versions]) => {
    const matching = versions.filter((entry) => !entry.archived && (!category || entry.categories?.includes(category))
      && [entry.name, entry.id, entry.description].some((text) => text.toLowerCase().includes(query.trim().toLowerCase())));
    return matching.length ? [{ key, entry: matching[0], selectable: matching.find((entry) => entry.compatible) }] : [];
  });
  const selected = [...draft].filter(([, ref]) => ref.kind === kind);
  const canAdd = results.some(({ key, selectable }) => selectable && !draft.has(key));

  /** @param {string} key @param {ResourceRef | undefined} ref */
  function choose(key, ref) {
    setDraft((current) => {
      const next = new Map(current);
      if (ref) next.set(key, resourceRef(ref));
      else next.delete(key);
      return next;
    });
  }

  return (
    <AcademyDialog wide title={`选择${KIND_LABELS[kind]}`} testId="academy-role-picker" onClose={onClose}
      onSubmit={() => onChange(draft)}>
      <div className="academy-picker">
        <section aria-label="可选资源">
          <div className="academy-picker-filters">
            <input className="academy-input" type="search" aria-label="搜索资源" placeholder={`搜索${KIND_LABELS[kind]}`}
              data-testid="academy-role-picker-search" value={query} onChange={(event) => setQuery(event.target.value)} />
            {!!categories.length && <select className="academy-input" aria-label="按分类筛选" value={category}
              data-testid="academy-role-picker-category" onChange={(event) => setCategory(event.target.value)}>
              <option value="">全部分类</option>
              {categories.map((label) => <option key={label}>{label}</option>)}
            </select>}
          </div>
          <header>
            <h3>可选资源 <span>{results.length} 项</span></h3>
            <button type="button" className="academy-button" data-testid="academy-role-add-results" disabled={!canAdd}
              onClick={() => setDraft((current) => {
                const next = new Map(current);
                for (const { key, selectable } of results) {
                  if (selectable && !next.has(key)) next.set(key, resourceRef(selectable));
                }
                return next;
              })}>选择搜索结果</button>
            <button type="button" className="academy-button" data-testid="academy-role-remove-results"
              disabled={!results.some(({key})=>draft.has(key))}
              onClick={() => setDraft(current => {
                const next = new Map(current);
                for (const {key} of results) next.delete(key);
                return next;
              })}>移除搜索结果</button>
          </header>
          <ul data-testid="academy-role-available">
            {results.map(({ key, entry, selectable }) => <li key={key}>
              <label>
                <input type="checkbox" checked={draft.has(key)} disabled={!selectable && !draft.has(key)}
                  onChange={(event) => choose(key, event.target.checked ? selectable : undefined)} />
                <span>{entry.name}{!selectable && <small>{entry.incompatibility ?? "不兼容"}</small>}</span>
              </label>
            </li>)}
          </ul>
          {!results.length && <p className="academy-limit">{groups.size ? "没有匹配的资源。" : "还没有安装此类资源。"}</p>}
        </section>
        <section aria-label="已选资源">
          <header><h3 tabIndex={-1} data-initial-focus={review || undefined}>已选资源 <span>{selected.length} 项</span></h3></header>
          <ul data-testid="academy-role-selected">
            {selected.map(([key, ref]) => {
              const versions = groups.get(key) ?? [];
              const current = versions.find((entry) => resourceVersionId(entry) === resourceVersionId(ref));
              const name = current?.name ?? versions[0]?.name ?? ref.id;
              return (
                <li className="academy-picker-choice" key={key}>
                  <span>{name}</span>
                  <select className="academy-input" aria-label={`${name}的版本`} data-testid="academy-role-resource"
                    data-resource-id={key} value={resourceVersionId(ref)}
                    onChange={(event) => choose(key, versions.find((entry) => resourceVersionId(entry) === event.target.value) ?? ref)}>
                    {!current && <option value={resourceVersionId(ref)} disabled>{ref.version}（本地缺失）</option>}
                    {versions.filter((entry) => !entry.archived || entry === current).map((entry) =>
                      <option key={resourceVersionId(entry)} value={resourceVersionId(entry)} disabled={!entry.compatible || entry.archived}>
                        {entry.version}{entry.archived ? "（已归档）" : entry.compatible ? "" : "（不兼容）"}
                      </option>)}
                  </select>
                  <button type="button" className="academy-close" aria-label={`移除${name}`} onClick={() => choose(key, undefined)}>×</button>
                </li>
              );
            })}
          </ul>
          {!selected.length && <p className="academy-limit">尚未选择资源。</p>}
        </section>
      </div>
      <footer className="academy-modal-footer">
        <button type="button" className="academy-button" data-testid="academy-role-picker-cancel" onClick={onClose}>取消</button>
        <button type="submit" className="academy-button primary" data-testid="academy-role-picker-apply">应用选择</button>
      </footer>
    </AcademyDialog>
  );
}
