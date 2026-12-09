import React from "react";
import { useDialog } from "./useDialog.js";
import "./styles-personnel.css";

/**
 * @param {{title: string, subtitle: string, ariaLabel?: string, prefix: string, busy: boolean, onClose: () => void, side: React.ReactNode, footer: React.ReactNode, children: React.ReactNode, error?: string | null, bodyRef?: React.Ref<HTMLDivElement>}} props
 */
export function PersonnelDialog({ title, subtitle, ariaLabel, prefix, busy, onClose, side, footer, children, error, bodyRef }) {
  const dialogRef = useDialog(() => { if (!busy) onClose(); });
  return (
    <div className="personnel-scrim" data-testid={`${prefix}-scrim`} onClick={busy ? undefined : onClose}>
      <div className="personnel-dialog" data-testid={`${prefix}-modal`} ref={dialogRef} role="dialog" aria-modal="true" aria-label={ariaLabel ?? title} tabIndex={-1} onClick={(event) => event.stopPropagation()}>
        <header className="personnel-header">
          <div>
            <h1>{title}</h1>
            <p>{subtitle}</p>
          </div>
          <button type="button" className="personnel-close" data-testid={`${prefix}-close`} aria-label="关闭" onClick={onClose} disabled={busy}>×</button>
        </header>
        <div className="personnel-layout">
          <aside className="personnel-side">{side}</aside>
          <div className="personnel-pane">
            <div className="personnel-scroll" ref={bodyRef}>
              {children}
            </div>
            {error ? <p className="personnel-error" data-testid={`${prefix}-error`} role="alert">{error}</p> : null}
            <footer className="personnel-footer">{footer}</footer>
          </div>
        </div>
      </div>
    </div>
  );
}

/** @typedef {{ref: string, label: string, model: any}} ModelChoice */

/** @param {any} library @param {string} engine @returns {ModelChoice[]} */
export function compatibleModels(library, engine) {
  const protocols = library?.engines?.find((/** @type {{engine: string}} */ entry) => entry.engine === engine)?.protocols ?? [];
  /** @type {ModelChoice[]} */
  const result = [];
  for (const provider of library?.providers ?? []) {
    if (!protocols.includes(provider.protocol)) continue;
    for (const model of provider.models ?? []) {
      result.push({ ref: `${provider.key}/${model.id}`, label: `${model.displayName} · ${provider.displayName}`, model });
    }
  }
  return result;
}

/** @param {ModelChoice | null | undefined} model */
export function reasoningLevels(model) {
  return model?.model.reasoning ? Object.keys(model.model.reasoningLevels ?? {}) : [];
}

/** @param {string[]} levels @param {string} draft */
export function chooseReasoning(levels, draft) {
  return levels.includes(draft) ? draft : levels.find((level) => level !== "off") ?? levels[0] ?? "";
}

/** @param {string} ref */
export function modelParts(ref) {
  const [provider, ...rest] = ref.split("/");
  return { provider, model: rest.join("/") };
}

/**
 * @param {{prefix: string, disabled: boolean, models: ModelChoice[], modelRef: string, reasoning: string, levels: string[], onModel: (value: string) => void, onReasoning: (value: string) => void, legacyModel?: boolean}} props
 */
export function RuntimeFields({ prefix, disabled, models, modelRef, reasoning, levels, onModel, onReasoning, legacyModel }) {
  const knownModel = models.some((entry) => entry.ref === modelRef);
  return (
    <div className="personnel-runtime">
      <label className="personnel-field">
        模型
        <select data-testid={`${prefix}-model`} value={modelRef} disabled={disabled || models.length === 0} onChange={(event) => onModel(event.target.value)}>
          {!knownModel ? <option value={modelRef} disabled>{legacyModel ? (modelRef || "沿用现有配置") : "没有兼容模型"}</option> : null}
          {models.map((entry) => <option key={entry.ref} value={entry.ref}>{entry.label}</option>)}
        </select>
      </label>
      {levels.length > 0 ? (
        <label className="personnel-field">
          推理档位
          <select data-testid={`${prefix}-reasoning`} value={reasoning} disabled={disabled} onChange={(event) => onReasoning(event.target.value)}>
            {!levels.includes(reasoning) ? <option value={reasoning} disabled>{reasoning || "沿用现有配置"}</option> : null}
            {levels.map((level) => <option key={level} value={level}>{level}</option>)}
          </select>
        </label>
      ) : null}
    </div>
  );
}
