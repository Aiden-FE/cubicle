import React, { useEffect, useId, useState } from "react";

const MAX_PROMPT_LENGTH = 32000;

/** @typedef {{name: string, label?: string, source?: string, selected: boolean, unavailable?: boolean, requiresConfirmation?: boolean, setup?: string}} Resource */
/** @typedef {{skills: string[], mcpServers: string[], plugins: string[]}} Selection */
/** @typedef {{skills: Resource[], mcpServers: Resource[], plugins?: Resource[], systemPrompt: string, tools?: string[]}} Catalog */

/**
 * Capabilities are opt-in employee overrides. A null prompt follows the role;
 * a custom draft is kept across mode changes, including an intentional "".
 * @param {{roleId: number} | {employeeId: number, latest?: boolean} | null} target
 * @param {string | null} [initialPrompt]
 */
export function usePersonnelCapabilities(target, initialPrompt = null) {
  const roleId = target && "roleId" in target ? target.roleId : null;
  const employeeId = target && "employeeId" in target ? target.employeeId : null;
  const latest = target && "latest" in target ? target.latest : undefined;
  const [lookup, setLookup] = useState(/** @type {{roleId: number | null, employeeId: number | null, latest?: boolean, catalog?: Catalog, error?: string} | null} */ (null));
  const [attempt, setAttempt] = useState(0);
  const [inherit, setInherit] = useState(initialPrompt === null);
  const [custom, setCustom] = useState(/** @type {string | null} */ (initialPrompt));
  const [selection, setSelection] = useState(/** @type {Selection | null} */ (null));
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    if (roleId === null && employeeId === null) return;
    let active = true;
    const payload = roleId === null ? { employeeId, latest } : { roleId };
    setSelection(null);
    setConfirmed(false);
    setLookup(null);
    window.cubicle.invoke("employee.capabilities", payload)
      .then((data) => {
        if (active) setLookup({ roleId, employeeId, latest, catalog: /** @type {Catalog} */ (data) });
      })
      .catch((error) => {
        if (active) setLookup({ roleId, employeeId, latest, error: error?.message ?? "读取能力清单失败" });
      });
    return () => { active = false; };
  }, [roleId, employeeId, latest, attempt]);

  const current = lookup && lookup.roleId === roleId && lookup.employeeId === employeeId && lookup.latest === latest ? lookup : null;
  const catalog = current?.catalog;
  const defaults = catalog && {
    skills: selectedNames(catalog.skills),
    mcpServers: selectedNames(catalog.mcpServers),
    plugins: selectedNames(catalog.plugins ?? []),
  };
  const selected = selection ?? defaults;
  const dirty = Boolean(selection && defaults && (
    !sameSelection(selection.skills, defaults.skills) || !sameSelection(selection.mcpServers, defaults.mcpServers)
    || !sameSelection(selection.plugins, defaults.plugins)
  ));
  const needsConfirmation = Boolean(catalog && selected && (dirty || roleId !== null) && (
    needsConsent(catalog.skills, selected.skills) || needsConsent(catalog.mcpServers, selected.mcpServers)
  ));
  const capabilities = selected && (dirty || needsConfirmation)
    ? { ...selected, ...(needsConfirmation && confirmed ? { confirmed: true } : {}) }
    : undefined;
  const hasUnavailableSelection = Boolean(catalog && selected && (roleId !== null || latest || capabilities) && (
    includesUnavailable(catalog.skills, selected.skills) || includesUnavailable(catalog.mcpServers, selected.mcpServers)
    || includesUnavailable(catalog.plugins ?? [], selected.plugins)
  ));
  const duplicateSkill = catalog && capabilities ? findDuplicateSkill(catalog.skills, capabilities.skills) : null;
  const customText = custom ?? catalog?.systemPrompt ?? "";
  const prompt = inherit ? null : customText;
  const promptTooLong = prompt !== null && prompt !== initialPrompt && prompt.length > MAX_PROMPT_LENGTH;

  return {
    catalog,
    error: current?.error,
    retry() {
      setLookup(null);
      setAttempt((n) => n + 1);
    },
    reset() {
      // Hire drafts contain role-scoped keys. A different role starts fresh.
      setLookup(null);
      setInherit(initialPrompt === null);
      setCustom(initialPrompt);
      setSelection(null);
      setConfirmed(false);
    },
    inherit,
    customText,
    promptTooLong,
    setInherit,
    /** @param {string | undefined} fallback */
    useCustom(fallback) {
      setCustom((previous) => previous ?? catalog?.systemPrompt ?? fallback ?? "");
      setInherit(false);
    },
    setCustom,
    selected,
    /** @param {keyof Selection} key @param {string} name @param {boolean} checked */
    toggle(key, name, checked) {
      if (!selected) return;
      setSelection({ ...selected, [key]: checked ? [...selected[key], name] : selected[key].filter((item) => item !== name) });
      setConfirmed(false);
    },
    confirmed,
    setConfirmed,
    needsConfirmation,
    hasUnavailableSelection,
    duplicateSkill,
    patch: {
      ...(prompt === initialPrompt ? {} : { systemPrompt: prompt }),
      ...(capabilities ? { capabilities } : {}),
    },
  };
}

/** @param {Resource[]} resources */
function selectedNames(resources) {
  return resources.filter((entry) => entry.selected).map((entry) => entry.name);
}

/** @param {string[]} a @param {string[]} b */
function sameSelection(a, b) {
  return a.length === b.length && a.every((name) => b.includes(name));
}

/** @param {Resource[]} resources @param {string[]} selected */
function needsConsent(resources, selected) {
  return resources.some((entry) => entry.requiresConfirmation && !entry.unavailable && selected.includes(entry.name));
}

/** @param {Resource[]} entries @param {string[]} selected */
function findDuplicateSkill(entries, selected) {
  const names = new Set();
  for (const entry of entries) {
    if (!selected.includes(entry.name) || entry.unavailable) continue;
    const label = entry.label ?? entry.name;
    const runtimeName = label.toLowerCase();
    if (names.has(runtimeName)) return label;
    names.add(runtimeName);
  }
  return null;
}

/** @param {Resource[]} entries @param {string[]} selected */
function includesUnavailable(entries, selected) {
  return entries.some((entry) => entry.unavailable && selected.includes(entry.name));
}

/**
 * @param {{draft: ReturnType<typeof usePersonnelCapabilities>, prefix: string, disabled: boolean, fallback?: {persona?: string, skills?: string[], mcpServers?: string[]}}} props
 */
export function PersonnelCapabilities({ draft, prefix, disabled, fallback }) {
  const promptId = useId();
  const inheritedPrompt = draft.catalog?.systemPrompt ?? fallback?.persona;
  const preview = inheritedPrompt?.length ? inheritedPrompt :
    inheritedPrompt === "" ? "角色系统提示词为空。" :
    draft.error ? "角色系统提示词暂不可用。" : "正在读取角色系统提示词…";
  return (
    <div className="personnel-capabilities">
      {draft.error ? (
        <div className="personnel-notice" role="status">
          <span>{draft.error}</span>
          <button className="personnel-button" type="button" onClick={draft.retry} disabled={disabled}>重试</button>
        </div>
      ) : !draft.catalog ? <p className="personnel-muted" role="status">读取能力清单…</p> : null}

      <fieldset className="personnel-section" data-testid={prefix === "hire" ? "cap-persona" : undefined}>
        <legend>{prefix === "hire" ? "人格 · 系统提示词" : "系统提示词"}</legend>
        <div className="personnel-prompt-mode">
          <label>
            <input type="radio" name={`${promptId}-mode`} checked={draft.inherit} disabled={disabled} onChange={() => draft.setInherit(true)} data-testid={`${prefix}-prompt-inherit`} />
            继承角色
          </label>
          <label>
            <input type="radio" name={`${promptId}-mode`} checked={!draft.inherit} disabled={disabled} onChange={() => draft.useCustom(inheritedPrompt)} data-testid={`${prefix}-prompt-custom`} />
            自定义
          </label>
        </div>
        {draft.inherit ? (
          <pre className="personnel-prompt-preview" tabIndex={inheritedPrompt ? 0 : undefined} aria-label="角色系统提示词">{preview}</pre>
        ) : (
          <>
            <textarea
              aria-label="员工系统提示词"
              aria-describedby={`${promptId}-hint`}
              className="personnel-prompt-editor"
              data-testid={`${prefix}-system-prompt`}
              maxLength={MAX_PROMPT_LENGTH}
              aria-invalid={draft.promptTooLong || undefined}
              rows={5}
              value={draft.customText}
              onChange={(event) => draft.setCustom(event.target.value)}
              disabled={disabled}
            />
            <p id={`${promptId}-hint`} className="personnel-muted">{draft.promptTooLong ? '系统提示词最多 32,000 个字符。' : '留空会以空白提示词覆盖角色设置。'}</p>
          </>
        )}
      </fieldset>

      <div className="personnel-resource-grid">
        <ResourceList title="技能" testId={prefix === "hire" ? "cap-skills" : `${prefix}-skills`} entries={draft.catalog?.skills} fallback={fallback?.skills} selected={draft.selected?.skills} disabled={disabled} onToggle={(name, checked) => draft.toggle("skills", name, checked)} />
        <ResourceList title="MCP" testId={prefix === "hire" ? "cap-mcp" : `${prefix}-mcp`} entries={draft.catalog?.mcpServers} fallback={fallback?.mcpServers} selected={draft.selected?.mcpServers} disabled={disabled} onToggle={(name, checked) => draft.toggle("mcpServers", name, checked)} />
        {!!draft.catalog?.plugins?.length && <ResourceList title="pi 插件" testId={`${prefix}-plugins`} entries={draft.catalog.plugins}
          selected={draft.selected?.plugins} disabled={disabled} onToggle={(name, checked) => draft.toggle("plugins", name, checked)} />}
      </div>
      {draft.hasUnavailableSelection ? (
        <p className="personnel-notice" role="status">保存能力变更前，请取消勾选已不可用的条目。</p>
      ) : null}
      {draft.catalog?.mcpServers.some((entry) => entry.setup && draft.selected?.mcpServers.includes(entry.name)) &&
        <p className="personnel-notice" role="status">已选 MCP 有待补齐的授权或凭据，可在学院配置或取消选用。</p>}
      {draft.duplicateSkill ? (
        <p className="personnel-notice" role="status">技能「{draft.duplicateSkill}」有多个来源，请保留其中一个。</p>
      ) : null}
      {draft.needsConfirmation ? (
        <label className="personnel-consent">
          <input type="checkbox" checked={draft.confirmed} onChange={(event) => draft.setConfirmed(event.target.checked)} disabled={disabled} data-testid={`${prefix}-capabilities-confirm`} />
          我已检查所选外部技能及 MCP，允许该员工使用。
        </label>
      ) : null}
    </div>
  );
}

/** @param {{title: string, testId: string, entries?: Resource[], fallback?: string[], selected?: string[], disabled: boolean, onToggle: (name: string, checked: boolean) => void}} props */
function ResourceList({ title, testId, entries, fallback, selected, disabled, onToggle }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLocaleLowerCase();
  const visible = entries?.filter((entry) => [entry.label, entry.name, entry.source].some((value) => value?.toLocaleLowerCase().includes(search)));
  return (
    <fieldset className="personnel-section personnel-resource-section" data-testid={testId}>
      <legend>{title}{selected ? <span className="personnel-resource-count">{selected.length} 已选</span> : null}</legend>
      {entries && entries.length >= 8 ? (
        <input className="personnel-search" type="search" aria-label={`筛选${title}`} placeholder={`筛选${title}`} value={query} onChange={(event) => setQuery(event.target.value)} />
      ) : null}
      {visible?.length ? (
        <div className="personnel-resource-list">
          {visible.map((entry) => {
            const checked = selected?.includes(entry.name) ?? false;
            return (
              <label className="personnel-resource" key={entry.name} data-resource-key={entry.name}>
                <input type="checkbox" checked={checked} disabled={disabled || (entry.unavailable && !checked)} onChange={(event) => onToggle(entry.name, event.target.checked)} />
                <span>
                  <span className="personnel-resource-name">{entry.label ?? entry.name}</span>
                  <small>{[entry.source, entry.unavailable ? "不可用" : entry.setup, entry.requiresConfirmation ? "外部来源" : null].filter(Boolean).join(" · ")}</small>
                </span>
              </label>
            );
          })}
        </div>
      ) : entries ? (
        <p className="personnel-muted">{entries.length ? "没有匹配的条目。" : `暂无可选${title}。`}</p>
      ) : fallback?.length ? <p className="personnel-muted">{fallback.join("、")}</p> : null}
    </fieldset>
  );
}
