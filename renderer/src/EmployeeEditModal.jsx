import React, { useEffect, useRef, useState } from "react";
import { EMPLOYEE_LOOKS, lookFor } from "./scene/employeeLook.js";
import { LookGlyph, LookPicker } from "./LookPicker.jsx";
import { EmployeeToolsField, TaskBudgetField, parseTokenBudget } from "./PersonnelLimits.jsx";
import { PersonnelCapabilities, usePersonnelCapabilities } from "./PersonnelCapabilities.jsx";
import { PersonnelDialog, RuntimeFields, chooseReasoning, compatibleModels, modelParts, reasoningLevels } from "./PersonnelDialog.jsx";

/** @param {{employee: import("./App.jsx").RosterEmployeeData, onClose: () => void, onSaved: () => void}} props */
export function EmployeeEditModal({ employee, onClose, onSaved }) {
  const pins = /** @type {import("./App.jsx").RoleSnapshotData & {systemPrompt?: string | null}} */ (employee.roleSnapshot);
  const initialLook = lookFor(employee);
  const initialModelRef = pinnedModelRef(pins);
  const initialReasoning = typeof pins.reasoningEffort === "string" ? pins.reasoningEffort : "";
  const [name, setName] = useState(employee.name);
  const [appearance, setAppearance] = useState(initialLook.id);
  const [modelRef, setModelRef] = useState(initialModelRef);
  const [reasoning, setReasoning] = useState(initialReasoning);
  const [tools, setTools] = useState(pins.tools ?? null);
  const [budget, setBudget] = useState(String(pins.cost.tokenBudgetPerTask));
  const [library, setLibrary] = useState(/** @type {any} */ (null));
  const [runtimeError, setRuntimeError] = useState(/** @type {string | null} */ (null));
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const [refreshAcademy, setRefreshAcademy] = useState(false);
  const [busy, setBusy] = useState(false);
  const capabilityHeading = useRef(/** @type {HTMLHeadingElement | null} */ (null));
  const scroll = useRef(/** @type {HTMLDivElement | null} */ (null));
  const draft = usePersonnelCapabilities({ employeeId: employee.id }, pins.systemPrompt ?? null);

  useEffect(() => {
    let alive = true;
    window.cubicle.invoke("model.library")
      .then((modelLibrary) => {
        if (!alive) return;
        setLibrary(modelLibrary);
      })
      .catch((err) => {
        if (alive) setRuntimeError(err?.message ?? "读取引擎和模型失败");
      });
    return () => { alive = false; };
  }, []);

  const models = compatibleModels(library, "pi");
  const selectedModel = models.find((entry) => entry.ref === modelRef);
  const levels = reasoningLevels(selectedModel);
  const runtimeChanged = modelRef !== initialModelRef || reasoning !== initialReasoning;
  const runtimeBlocked = runtimeChanged && !selectedModel;
  const tokenBudget = parseTokenBudget(budget);
  const capabilityBlocked = (draft.needsConfirmation && !draft.confirmed) || draft.hasUnavailableSelection || Boolean(draft.duplicateSkill) || draft.promptTooLong || tokenBudget === null;
  const nameChanged = name.trim() !== employee.name;
  const appearanceChanged = appearance !== initialLook.id;
  const portrait = EMPLOYEE_LOOKS.find((entry) => entry.id === appearance) ?? initialLook;

  /** @param {string} value */
  function changeModel(value) {
    const nextModel = models.find((entry) => entry.ref === value);
    setModelRef(value);
    setReasoning(chooseReasoning(reasoningLevels(nextModel), reasoning));
  }

  function showCapabilities() {
    const heading = capabilityHeading.current;
    const pane = scroll.current;
    if (!heading || !pane) return;
    pane.scrollTop += heading.getBoundingClientRect().top - pane.getBoundingClientRect().top - 16;
    heading.focus({ preventScroll: true });
  }

  async function save() {
    if (busy || runtimeBlocked || capabilityBlocked) return;
    setBusy(true);
    setError(null);
    try {
      await window.cubicle.invoke("employee.update", {
        employeeId: employee.id,
        ...(nameChanged ? { name: name.trim() } : {}),
        ...(appearanceChanged ? { appearance } : {}),
        ...(tools !== (pins.tools ?? null) ? { tools } : {}),
        ...(tokenBudget !== pins.cost.tokenBudgetPerTask && tokenBudget !== null ? { tokenBudgetPerTask: tokenBudget } : {}),
        ...(runtimeChanged && selectedModel ? {
          ...modelParts(selectedModel.ref),
          reasoningEffort: chooseReasoning(levels, reasoning) || null,
        } : {}),
        ...draft.patch,
        ...(refreshAcademy || draft.patch.capabilities ? { refreshAcademy: true } : {}),
      });
      onSaved();
    } catch (err) {
      const failure = /** @type {{message?: string, code?: string}} */ (err);
      setError(failure.message ?? failure.code ?? "保存失败");
      setBusy(false);
    }
  }

  return (
    <PersonnelDialog
      title="编辑员工"
      subtitle="改动从下一轮派单开始生效"
      ariaLabel={`编辑员工 ${employee.name}`}
      prefix="employee-edit"
      busy={busy}
      onClose={onClose}
      error={error}
      bodyRef={scroll}
      side={(
        <>
          <div className="personnel-profile">
            <LookGlyph look={portrait} />
            <div><strong>{name.trim() || employee.name}</strong><small>{employee.roleName}</small></div>
          </div>
          <dl className="personnel-summary" aria-label="员工概要">
            <div><dt>工位</dt><dd>{employee.deskLabel}</dd></div>
            <div><dt>项目组</dt><dd>{employee.groupName}</dd></div>
            {draft.selected ? <div><dt>能力</dt><dd>{draft.selected.skills.length} 技能 · {draft.selected.mcpServers.length} MCP</dd></div> : null}
          </dl>
          <button type="button" className="personnel-button personnel-capability-link" onClick={showCapabilities} aria-controls="employee-edit-capability-heading" disabled={busy}>转到能力配置 <span aria-hidden="true">↓</span></button>
        </>
      )}
      footer={(
        <>
          <button type="button" className="personnel-button" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="personnel-button personnel-primary" data-testid="employee-edit-save" disabled={busy || runtimeBlocked || capabilityBlocked} onClick={() => void save()}>{busy ? "保存中…" : "保存"}</button>
        </>
      )}
    >
      <div className="personnel-stack">
        <fieldset className="personnel-section">
          <legend>基本资料</legend>
          <label className="personnel-field" htmlFor="employee-edit-name">
            员工名字
            <input id="employee-edit-name" data-testid="employee-edit-name" value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
          </label>
          <div className="personnel-look">
            <span>员工形象</span>
            <LookPicker value={appearance} onChange={setAppearance} disabled={busy} testId="edit-look-picker" />
          </div>
        </fieldset>
        <fieldset className="personnel-section">
          <legend>运行配置</legend>
          <RuntimeFields prefix="employee-edit" disabled={busy} models={models} modelRef={modelRef} reasoning={reasoning} levels={levels} onModel={changeModel} onReasoning={setReasoning} legacyModel={!runtimeChanged} />
          {runtimeError ? <p className="personnel-muted" role="status">{runtimeError}。仍可保存其他资料和能力变更。</p> : null}
          {!library && !runtimeError ? <p className="personnel-muted" role="status">读取引擎和模型…</p> : null}
          {library && !selectedModel ? <p className="personnel-muted" data-testid="employee-edit-model-missing">{runtimeChanged ? "请选择兼容模型，或恢复原有运行配置。" : "当前模型未在兼容列表中。保存其他改动会沿用当前配置。"}</p> : null}
          {runtimeChanged ? (
            <button type="button" className="personnel-button personnel-runtime-reset" onClick={() => {
              setModelRef(initialModelRef);
              setReasoning(initialReasoning);
            }} disabled={busy}>恢复原有运行配置</button>
          ) : null}
        </fieldset>
        <h2 className="personnel-step-title" id="employee-edit-capability-heading" ref={capabilityHeading} tabIndex={-1}>能力配置</h2>
        <PersonnelCapabilities draft={draft} prefix="employee-edit" disabled={busy} />
        <label className="settings-check">
          <input type="checkbox" data-testid="employee-edit-update-academy" checked={refreshAcademy} onChange={(event) => setRefreshAcademy(event.target.checked)} disabled={busy || !draft.catalog} />
          <span>更新到角色当前的学院版本</span>
        </label>
        <EmployeeToolsField prefix="employee-edit" defaults={draft.catalog?.tools ?? []} value={tools} onChange={setTools} disabled={busy || (!draft.catalog && tools === null)} />
        <TaskBudgetField prefix="employee-edit" value={budget} onChange={setBudget} disabled={busy} />
      </div>
    </PersonnelDialog>
  );
}

/** @param {import("./App.jsx").RoleSnapshotData} pins */
function pinnedModelRef(pins) {
  if (typeof pins.model !== "string" || pins.model === "default") return "";
  if (!pins.provider || pins.model.startsWith(`${pins.provider}/`)) return pins.model;
  return `${pins.provider}/${pins.model}`;
}
