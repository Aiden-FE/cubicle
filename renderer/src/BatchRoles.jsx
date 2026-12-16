import { BatchGrants, Builtins } from "./BatchGrants.jsx";
import React, { useState } from "react";
import { resourceGroupId, resourceVersionId, resourceRef } from "./academy-resource-ref.js";

/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {import("./AcademyPanel.jsx").AcademyRole} Role */
/** @typedef {import("../../src/shared/academy-batch.js").Change} Change */
/** @typedef {{key:string, changes:Change[]}} Plan */

/** @param {string[]} values @param {string} key */
function toggle(values, key) {
  return values.includes(key) ? values.filter((v) => v !== key) : [...values, key];
}

/** @param {{roles:Role[],entries:Entry[],edit:boolean,companyId?:number}} options */
export function useRolePlan({ roles, entries, edit, companyId }) {
  const [kind, setKind] = useState("skill");
  const [tools, setTools] = useState(/** @type {Map<string,boolean>} */ (new Map()));
  const [patches, setPatches] = useState(
    /** @type {Map<string,import("./BatchGrants.jsx").GrantChange>} */ (new Map()),
  );
  const [keys, setKeys] = useState(/** @type {string[]} */ ([]));
  const [excluded, setExcluded] = useState(/** @type {string[]} */ ([]));
  const [replace, setReplace] = useState(false);
  const [query, setQuery] = useState("");
  const [actions, setActions] = useState(/** @type {Map<string, Entry|null>} */ (new Map()));
  const selected = roles.filter((role) => keys.includes(role.key));
  /** @type {Map<string,Entry[]>} */
  const groups = new Map();
  for (const entry of entries) {
    if (entry.kind === "role") continue;
    const slot = resourceGroupId(entry);
    const group = groups.get(slot) ?? [];
    group.push(entry);
    groups.set(slot, group);
  }
  const visible = [...groups].filter(
    ([, versions]) =>
      versions[0].kind === kind &&
      versions.some((e) =>
        [e.name, e.id, ...(e.categories ?? [])].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
      ),
  );
  /** @param {Entry} entry */
  const available = (entry) => entry.compatible && !entry.archived;
  /** @param {Entry[]} versions */
  function preferred(versions) {
    return versions
      .filter(available)
      .sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
  }
  /** @param {[string, Entry[]][]} rows @param {"add"|"remove"|"reset"} action */
  function choose(rows, action) {
    const next = new Map(actions);
    for (const [slot, versions] of rows) {
      const entry = preferred(versions);
      if (action === "reset") {
        next.delete(slot);
        setPatches((old) => {
          const map = new Map(old);
          map.delete(slot);
          return map;
        });
      } else if (action === "remove") next.set(slot, null);
      else if (entry) next.set(slot, entry);
    }
    setActions(next);
  }
  const desired = edit ? actions : new Map([...groups].map(([s, v]) => [s, actions.get(s) ?? preferred(v)]));
  const plans = selected.map((role) => {
    const existing = new Map(role.resources.map((ref) => [resourceGroupId(ref), ref]));
    /** @type {Change[]} */
    const changes = [];
    const details = [];
    let count = existing.size,
      invalidGrant = false;
    for (const [id, enabled] of tools) {
      const had = role.tools.includes(id);
      if (had === enabled) continue;
      const slot = "tool:" + id,
        key = role.key + "/" + slot;
      details.push({ key, apply: true, label: enabled ? "启用" : "停用", name: id });
      if (!excluded.includes(key))
        changes.push({ slot, before: had ? { enabled: true } : null, after: enabled ? { enabled: true } : null });
    }
    const assignments = new Map(desired);
    for (const [slot, patch] of patches) {
      if (desired.has(slot) || (!patch.tools.size && patch.required === undefined)) continue;
      const old = existing.get(slot);
      const retained = old && groups.get(slot)?.find((e) => resourceVersionId(e) === resourceVersionId(old));
      if (retained) assignments.set(slot, retained);
    }
    for (const [slot, entry] of assignments) {
      const old = existing.get(slot);
      const key = role.key + "/" + slot;
      const skip = excluded.includes(key);
      const conflict = old && entry && resourceVersionId(old) !== resourceVersionId(entry);
      const grant = old?.kind === "mcp" ? role.mcpGrants?.[old.id] : undefined;
      const patch = entry?.kind === "mcp" ? patches.get(slot) : undefined;
      let next = grant;
      if (patch && (patch.tools.size || patch.required !== undefined)) {
        const allowed = new Set(grant?.tools);
        for (const [tool, enabled] of patch.tools) enabled ? allowed.add(tool) : allowed.delete(tool);
        next = { tools: [...allowed].sort(), required: patch.required ?? grant?.required ?? false };
      }
      const same = entry ? old && !conflict && JSON.stringify(grant) === JSON.stringify(next) : !old;
      const apply = !same && (!conflict || replace);
      const label = same
        ? entry
          ? "已拥有"
          : "未拥有"
        : conflict
          ? replace
            ? "切换版本"
            : "版本冲突，保留原版"
          : entry
            ? old
              ? "更新授权"
              : "新增"
            : "移除";
      details.push({
        key,
        apply,
        label,
        name:
          (entry?.name ?? old?.id ?? slot) +
          " " +
          (old?.version ?? "") +
          (conflict ? " → " + entry.version : entry && !old ? entry.version : "") +
          (next && entry
            ? " · " + (next.required ? "必需" : "可选") + " · " + (next.tools.join("、") || "未授权")
            : ""),
      });
      if (!skip && apply) {
        count += entry ? (old ? 0 : 1) : -1;
        if (entry && next?.required && !next.tools.length) invalidGrant = true;
        changes.push({
          slot,
          before: old ? { ref: resourceRef(old), grant } : null,
          after: entry ? { ref: resourceRef(entry), grant: next } : null,
        });
      }
    }
    const skipped = details
      .filter((d) => !d.apply || excluded.includes(d.key))
      .map((d) => d.name + " · " + (excluded.includes(d.key) ? "已排除" : d.label));
    return { key: role.key, name: role.name, count, changes, details, skipped, invalidGrant };
  });
  const editor = (
    <>
      <div>
        <div className="batch-line">
          <strong>
            {edit ? "目标角色" : "同时分配给角色（可选）"} · {keys.length}
          </strong>
          <button
            type="button"
            className="academy-button"
            onClick={() => setKeys(keys.length === roles.length ? [] : roles.map((r) => r.key))}
          >
            {keys.length === roles.length ? "取消全选" : "全选角色"}
          </button>
        </div>
        <div className="batch-roles">
          {roles.map((r) => (
            <label key={r.key} className="academy-check-row">
              <input type="checkbox" checked={keys.includes(r.key)} onChange={() => setKeys(toggle(keys, r.key))} />
              {r.name} · {r.resources.length}/128
            </label>
          ))}
        </div>
      </div>
      {edit && <Builtins roles={selected} tools={tools} setTools={setTools} />}
      {edit && (
        <div>
          <div className="batch-roles">
            {[
              ["skill", "技能"],
              ["mcp", "MCP"],
              ["plugin", "pi 插件"],
            ].map(([id, label]) => (
              <button
                key={id}
                className={"academy-button" + (kind === id ? " primary" : "")}
                type="button"
                onClick={() => {
                  setKind(id);
                  setQuery("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
          {kind === "plugin" && <p className="academy-banner">员工加载插件时会以应用的本机权限执行代码。</p>}
          <div className="batch-line">
            <input
              type="search"
              placeholder="搜索资源或分类"
              aria-label="搜索资源或分类"
              className="academy-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button type="button" className="academy-button" onClick={() => choose(visible, "add")}>
              添加全部结果
            </button>
            <button
              type="button"
              data-testid="remove-results"
              className="academy-button"
              onClick={() => choose(visible, "remove")}
            >
              移除全部结果
            </button>
            <button type="button" className="academy-button" onClick={() => choose(visible, "reset")}>
              还原
            </button>
          </div>
          <div className="batch-options">
            {visible.map(([slot, versions]) => {
              const n = selected.filter((r) => r.resources.some((ref) => resourceGroupId(ref) === slot)).length;
              const action = actions.get(slot);
              const entry = action || preferred(versions) || versions[0];
              return (
                <div key={slot} className="batch-line">
                  <label className="academy-check-row">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) el.indeterminate = action === undefined && n > 0 && n < keys.length;
                      }}
                      checked={action === undefined ? !!n && n === keys.length : !!action}
                      disabled={!n && !preferred(versions)}
                      onChange={(e) => choose([[slot, versions]], e.target.checked ? "add" : "remove")}
                    />
                    {entry.name} · {n}/{keys.length}
                    {action === null ? " · 移除" : action ? " · 添加" : ""}
                  </label>
                  <select
                    value={resourceVersionId(entry)}
                    aria-label={entry.name + " 版本"}
                    onChange={(e) => {
                      const match = versions.find((v) => resourceVersionId(v) === e.target.value);
                      if (match) choose([[slot, [match]]], "add");
                    }}
                  >
                    {versions.map((v) => (
                      <option disabled={!available(v)} key={v.sha256} value={resourceVersionId(v)}>
                        {v.version}
                        {available(v) ? "" : " · 不可新增"}
                      </option>
                    ))}
                  </select>
                  {entry.kind === "mcp" && action !== null && (
                    <BatchGrants
                      entry={entry}
                      companyId={companyId}
                      roles={selected}
                      patch={patches.get(slot) ?? { tools: new Map() }}
                      onChange={(patch) => {
                        setPatches(new Map(patches).set(slot, patch));
                      }}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
      {!!keys.length && (
        <>
          {!edit &&
            [...groups]
              .filter(([, v]) => v.length > 1)
              .map(([slot, versions]) => (
                <label key={slot}>
                  选择分配版本 · {versions[0].name}
                  <select
                    value={desired.get(slot)?.sha256}
                    onChange={(e) => choose([[slot, versions.filter((v) => v.sha256 === e.target.value)]], "add")}
                  >
                    {versions.map((v) => (
                      <option value={v.sha256} key={v.sha256}>
                        {v.version}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
          <label className="academy-check-row">
            <input type="checkbox" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            遇到不同版本时统一切换到所选版本
          </label>
          <strong>变更预览 · 展开后可逐项排除</strong>
          {plans.map((plan) => (
            <details key={plan.key}>
              <summary>
                {plan.name} · {plan.changes.length} 项变更 · {plan.count}/128{" "}
                {plan.invalidGrant && "必需连接器需授权工具"}{" "}
                {plan.count > 128 && "超出 " + (plan.count - 128) + " 项，请排除部分资源或取消勾选角色"}
              </summary>
              {plan.details.map((d) => (
                <label key={d.key} className="academy-check-row">
                  <input
                    type="checkbox"
                    disabled={!d.apply}
                    checked={!!d.apply && !excluded.includes(d.key)}
                    onChange={() => setExcluded(toggle(excluded, d.key))}
                  />
                  {d.label} · {d.name}
                </label>
              ))}
            </details>
          ))}
        </>
      )}
    </>
  );
  return {
    editor,
    targets: plans.map(({ key, changes, skipped }) => ({ key, changes, skipped })),
    invalid: plans.some((p) => p.count > 128 || p.invalidGrant),
  };
}
