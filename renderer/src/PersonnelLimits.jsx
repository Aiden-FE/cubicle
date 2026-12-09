import React from "react";
import { EMPLOYEE_TOOL_CATALOG, isEmployeeToolId, PI_DEFAULT_EMPLOYEE_TOOL_IDS } from "../../src/shared/employee-tools.mjs";

/** @param {string} input */
export function parseTokenBudget(input) {
  const value = Number(input);
  return /^\d+$/.test(input.trim()) && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** @param {{prefix: string, value: string, onChange: (value: string) => void, disabled: boolean}} props */
export function TaskBudgetField({ prefix, value, onChange, disabled }) {
  const invalid = parseTokenBudget(value) === null;
  const helpId = `${prefix}-token-budget-help`;
  return (
    <fieldset className="personnel-section" data-testid="cap-cost">
      <legend>成本控制</legend>
      <label className="personnel-field">
        单工单预算（token）
        <input
          type="text"
          inputMode="numeric"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={helpId}
          data-testid={`${prefix}-token-budget`}
        />
      </label>
      <p id={helpId} className="personnel-muted">{invalid ? "请输入正整数 token 数。" : "新工单使用此预算。已计量用量达到 80% 时提醒，达到预算时自动暂停。"}</p>
    </fieldset>
  );
}

/** @param {{prefix: string, defaults: string[], value: string[] | null, onChange: (value: string[] | null) => void, disabled: boolean, unsupported?: boolean}} props */
export function EmployeeToolsField({ prefix, defaults, value, onChange, disabled, unsupported = false }) {
  const initialTools = defaults.filter(isEmployeeToolId);
  return (
    <fieldset className="personnel-section" data-testid="cap-tools">
      <legend>内置工具</legend>
      <label className="personnel-consent">
        <input
          type="checkbox"
          checked={value !== null}
          disabled={disabled || (unsupported && value === null)}
          onChange={(event) => onChange(event.target.checked ? (initialTools.length ? initialTools : [...PI_DEFAULT_EMPLOYEE_TOOL_IDS]) : null)}
          data-testid={`${prefix}-custom-tools`}
        />
        自定义工具清单
      </label>
      {unsupported ? <p className="personnel-muted">当前引擎使用默认工具。</p> : null}
      {value === null && !unsupported ? <p className="personnel-muted">{defaults.length ? `角色默认工具 · ${defaults.join("、")}` : "使用默认工具配置。"}</p> : null}
      {value !== null ? (
        <div className="personnel-resource-list personnel-tool-grid">
          {EMPLOYEE_TOOL_CATALOG.map(({ id, label }) => (
            <label className="personnel-resource" key={id}>
              <input
                type="checkbox"
                checked={value.includes(id)}
                disabled={disabled || unsupported}
                onChange={(event) => onChange(event.target.checked ? [...value, id] : value.filter((entry) => entry !== id))}
                data-testid={`${prefix}-tool-${id}`}
              />
              <span className="personnel-resource-name">{label} <small>{id}</small></span>
            </label>
          ))}
        </div>
      ) : null}
    </fieldset>
  );
}
