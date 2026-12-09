import React, { useRef, useState } from "react";
import { appearanceFor } from "./roleAppearance.js";
import { EMPLOYEE_LOOKS, lookFor } from "./scene/employeeLook.js";
import { LookPicker } from "./LookPicker.jsx";
import { EmployeeToolsField, TaskBudgetField, parseTokenBudget } from "./PersonnelLimits.jsx";
import { PersonnelCapabilities, usePersonnelCapabilities } from "./PersonnelCapabilities.jsx";
import { PersonnelDialog, RuntimeFields, chooseReasoning, compatibleModels, modelParts, reasoningLevels } from "./PersonnelDialog.jsx";

const STEPS = ["选角色", "配能力", "确认入职"];

/** @param {{desk: import("./App.jsx").DeskData, onClose: () => void}} props */
export function HireModal({ desk, onClose }) {
  const [step, setStep] = useState(1);
  const [roles, setRoles] = useState(/** @type {import("./App.jsx").RoleData[] | null} */ (null));
  const [roleId, setRoleId] = useState(/** @type {number | null} */ (null));
  const [library, setLibrary] = useState(/** @type {any} */ (null));
  const [modelRef, setModelRef] = useState("");
  const [reasoning, setReasoning] = useState("");
  const [name, setName] = useState("");
  const [tools, setTools] = useState(/** @type {string[] | null} */ (null));
  const [budget, setBudget] = useState("");
  const [appearance, setAppearance] = useState(EMPLOYEE_LOOKS[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(/** @type {string | null} */ (null));
  const scroll = useRef(/** @type {HTMLDivElement | null} */ (null));
  const heading = useRef(/** @type {HTMLHeadingElement | null} */ (null));
  const previousStep = useRef(step);
  const draft = usePersonnelCapabilities(roleId === null ? null : { roleId });

  const role = roles?.find((entry) => entry.id === roleId) ?? null;
  const models = compatibleModels(library, "pi");
  const selectedModel = models.find((entry) => entry.ref === modelRef) ?? models[0] ?? null;
  const levels = reasoningLevels(selectedModel);
  const effectiveReasoning = chooseReasoning(levels, reasoning);
  const needsConsent = draft.needsConfirmation && !draft.confirmed;
  const tokenBudget = parseTokenBudget(budget);
  const capabilityBlocked = needsConsent || draft.hasUnavailableSelection || Boolean(draft.duplicateSkill) || draft.promptTooLong || tokenBudget === null;

  React.useEffect(() => {
    let alive = true;
    Promise.all([
      window.cubicle.invoke("role.list"),
      window.cubicle.invoke("model.library"),
    ])
      .then(([roleList, modelLibrary]) => {
        if (!alive) return;
        setRoles(/** @type {any} */ (roleList).roles);
        setLibrary(modelLibrary);
      })
      .catch((err) => {
        if (alive) setError(err?.message ?? "读取角色和运行配置失败");
      });
    return () => { alive = false; };
  }, []);

  /** @param {import("./App.jsx").RoleData} preset */
  function selectRole(preset) {
    if (roleId === preset.id) return;
    setRoleId(preset.id);
    setModelRef("");
    setReasoning("");
    setAppearance(lookFor({ appearance: null, roleSnapshot: preset }).id);
    setTools(null);
    setBudget(String(preset.manifest.cost.tokenBudgetPerTask));
    draft.reset();
  }

  React.useLayoutEffect(() => {
    if (previousStep.current === step) return;
    previousStep.current = step;
    if (scroll.current) scroll.current.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [step]);

  /** @param {number} next */
  function moveTo(next) {
    setError(null);
    setStep(next);
  }

  async function confirmHire() {
    if (!role || busy || !selectedModel || !draft.catalog || capabilityBlocked || tokenBudget === null) return;
    setBusy(true);
    setError(null);
    try {
      await window.cubicle.invoke("employee.hire", {
        deskId: desk.id,
        roleId: role.id,
        name,
        appearance,
        ...modelParts(selectedModel.ref),
        reasoningEffort: effectiveReasoning || null,
        ...(tools !== null ? { tools } : {}),
        tokenBudgetPerTask: tokenBudget,
        ...draft.patch,
      });
      onClose();
    } catch (err) {
      setError(/** @type {Error} */ (err).message ?? String(err));
      setBusy(false);
    }
  }

  return (
    <PersonnelDialog
      title="招聘新员工"
      subtitle={`${desk.label} · 新员工入职`}
      prefix="hire"
      busy={busy}
      onClose={onClose}
      bodyRef={scroll}
      error={error}
      side={(
        <>
          <ol className="personnel-steps" data-testid="hire-step" data-step={step} aria-label={`第 ${step} 步，共 3 步`}>
            {STEPS.map((title, index) => (
              <li key={title} aria-current={index + 1 === step ? "step" : undefined} data-complete={index + 1 < step}>
                <span aria-hidden="true" className="personnel-step-mark">{index + 1 < step ? "✓" : `0${index + 1}`}</span>
                {title}
              </li>
            ))}
          </ol>
          <dl className="personnel-summary" aria-label="入职概要">
            <div><dt>工位</dt><dd>{desk.label}</dd></div>
            <div><dt>角色</dt><dd>{role?.name ?? "待选择"}</dd></div>
            {draft.selected ? <div><dt>能力</dt><dd>{draft.selected.skills.length} 技能 · {draft.selected.mcpServers.length} MCP</dd></div> : null}
          </dl>
        </>
      )}
      footer={(
        <>
          <button type="button" className="personnel-button" data-testid="hire-back" disabled={step === 1 || busy} onClick={() => moveTo(step - 1)}>上一步</button>
          {step < 3 ? (
            <button type="button" className="personnel-button personnel-primary" data-testid="hire-next" disabled={!role || (step === 2 && (!draft.catalog || capabilityBlocked))} onClick={() => moveTo(step + 1)}>下一步 <span aria-hidden="true">→</span></button>
          ) : (
            <button type="button" className="personnel-button personnel-primary" data-testid="hire-confirm" disabled={busy || !role || !selectedModel || !draft.catalog || capabilityBlocked} onClick={() => void confirmHire()}>{busy ? "录用中…" : "确认入职"}</button>
          )}
        </>
      )}
    >
      <h2 className="personnel-step-title" ref={heading} tabIndex={-1}>{STEPS[step - 1]}</h2>
      {step === 1 ? (
        <>
          <p className="personnel-step-intro">角色提供默认人格和能力，可在下一步为员工单独配置。</p>
          {roles === null && !error ? <p className="personnel-muted" role="status">读取角色库…</p> : null}
          {roles?.length === 0 ? <p className="personnel-muted">角色库中暂时没有可用角色。</p> : null}
          <div className="personnel-roles" role="group" aria-label="可招聘的角色">
            {(roles ?? []).map((preset) => (
              <button type="button" key={preset.id} className="personnel-role" data-testid="role-option" data-role-key={preset.key} aria-pressed={roleId === preset.id} onClick={() => selectRole(preset)}>
                <RoleGlyph roleKey={preset.key} />
                <span className="personnel-role-copy"><strong>{preset.name}</strong><small>{preset.tagline}</small></span>
                <span className="personnel-role-mark" aria-hidden="true" />
              </button>
            ))}
          </div>
        </>
      ) : null}

      {step === 2 && role ? (
        <div className="personnel-stack" data-testid="capability-list" data-role-key={role.key}>
          <PersonnelCapabilities draft={draft} prefix="hire" disabled={busy} fallback={role.manifest} />
          <EmployeeToolsField prefix="hire" defaults={draft.catalog?.tools ?? role.manifest.tools ?? []} value={tools} onChange={setTools} disabled={busy} />
          <TaskBudgetField prefix="hire" value={budget} onChange={setBudget} disabled={busy} />
        </div>
      ) : null}

      {step === 3 && role ? (
        <div className="personnel-stack">
          <p className="personnel-step-intro">确认姓名、形象和运行配置。提交后，员工将入座。</p>
          <fieldset className="personnel-section">
            <legend>基本资料</legend>
            <label className="personnel-field" htmlFor="hire-name">
              员工名字
              <input id="hire-name" data-testid="employee-name-input" value={name} placeholder={role.name} onChange={(event) => setName(event.target.value)} disabled={busy} />
            </label>
            <p className="personnel-muted">留空使用角色名。</p>
            <div className="personnel-look">
              <span>员工形象</span>
              <LookPicker value={appearance} onChange={setAppearance} disabled={busy} testId="hire-look-picker" />
            </div>
          </fieldset>
          <fieldset className="personnel-section">
            <legend>运行配置</legend>
            <RuntimeFields prefix="hire" disabled={busy} models={models} modelRef={selectedModel?.ref ?? ""} reasoning={effectiveReasoning} levels={levels} onModel={(value) => {
              setModelRef(value);
              setReasoning(chooseReasoning(reasoningLevels(models.find((entry) => entry.ref === value)), effectiveReasoning));
            }} onReasoning={setReasoning} />
            {!selectedModel ? <p className="personnel-muted" data-testid="hire-model-missing">请在「设置 → 模型」添加供应商和模型。</p> : null}
          </fieldset>
        </div>
      ) : null}
    </PersonnelDialog>
  );
}

/** @param {{roleKey: string}} props */
export function RoleGlyph({ roleKey }) {
  const color = appearanceFor(roleKey);
  return (
    <svg className="role-glyph" viewBox="0 0 40 40" aria-hidden="true">
      <circle cx="20" cy="20" r="19" fill="rgba(43,38,32,0.06)" />
      <circle cx="20" cy="15" r="7.5" fill={color.skin} />
      <path d="M12.5 14.5 Q13 7.5 20 7.5 Q27 7.5 27.5 14.5 Q24 11.5 20 11.5 Q16 11.5 12.5 14.5 Z" fill={color.hair} />
      <path d="M8 32 Q8 23.5 20 23.5 Q32 23.5 32 32 L32 34 L8 34 Z" fill={color.top} />
      {color.decor === "glasses" ? (
        <g stroke="#2b2620" strokeWidth="1.1" fill="none">
          <circle cx="16.8" cy="15.4" r="2.6" />
          <circle cx="23.2" cy="15.4" r="2.6" />
          <line x1="19.4" y1="15.4" x2="20.6" y2="15.4" />
        </g>
      ) : null}
      {color.decor === "tie" ? <path d="M14.5 24.5 L20 28.5 L25.5 24.5 L23.5 30 L16.5 30 Z" fill="#c98a2c" /> : null}
      {color.decor === "headset" ? (
        <path d="M12.8 12 Q13 6.5 20 6.5 Q27 6.5 27.2 12" stroke={color.hair} strokeWidth="1.6" fill="none" />
      ) : null}
    </svg>
  );
}
