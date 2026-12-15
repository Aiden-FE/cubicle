import React from "react";
import { EMPLOYEE_TOOL_CATALOG, isEmployeeToolId, piDefaultEmployeeToolIds } from "../../src/shared/employee-tools.mjs";

/** @param {{prefix: string, defaults: string[], value: string[] | null, onChange: (value: string[] | null) => void, disabled: boolean, unsupported?: boolean}} props */
export function EmployeeToolsField({ prefix, defaults, value, onChange, disabled, unsupported = false }) {
  // A custom list starts from the same four built-ins that Pi enables for a
  // fresh session. Role-specific manifests can still add tools explicitly.
  const initialTools = piDefaultEmployeeToolIds().filter(isEmployeeToolId);
  return (
    <fieldset className="personnel-section" data-testid="cap-tools">
      <legend>内置工具</legend>
      <label className="personnel-consent">
        <input
          type="checkbox"
          checked={value !== null}
          disabled={disabled || (unsupported && value === null)}
          onChange={(event) => onChange(event.target.checked ? initialTools : null)}
          data-testid={`${prefix}-custom-tools`}
        />
        自定义工具清单
      </label>
      {unsupported ? <p className="personnel-muted">当前引擎使用默认工具。</p> : null}
      {value === null && !unsupported ? <p className="personnel-muted">{defaults.length ? `角色默认工具 · ${defaults.join("、")}` : "使用 Pi 基础工具配置。"}</p> : null}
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
