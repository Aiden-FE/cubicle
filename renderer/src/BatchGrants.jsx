import React, { useState } from "react";
import { EMPLOYEE_TOOL_CATALOG } from "../../src/shared/employee-tools.mjs";

/** @typedef {import("./AcademyPanel.jsx").AcademyRole} Role */
/** @typedef {import("./AcademyPanel.jsx").ResourceEntry} Entry */
/** @typedef {{tools:Map<string,boolean>, required?:boolean}} GrantChange */
/** @param {{name:string,total:number,count:number,action?:boolean,onChange:(action?:boolean)=>void}} props */
function Flag({ name, total, count, action, onChange }) {
  return (
    <div className="batch-line">
      <label className="academy-check-row">
        <input
          type="checkbox"
          checked={action ?? (count > 0 && count === total)}
          ref={(el) => {
            if (el) el.indeterminate = action === undefined && count > 0 && count < total;
          }}
          onChange={(e) => onChange(e.target.checked)}
        />
        {name} · {count}/{total}
      </label>
      {action !== undefined && (
        <button type="button" className="academy-button" onClick={() => onChange(undefined)}>
          还原
        </button>
      )}
    </div>
  );
}

/** @param {Map<string,boolean>} flags @param {string} name @param {boolean} [value] */
function update(flags, name, value) {
  const next = new Map(flags);
  if (value === undefined) next.delete(name);
  else next.set(name, value);
  return next;
}

/** @param {{roles:Role[],tools:Map<string,boolean>,setTools:(map:Map<string,boolean>)=>void}} props */
export function Builtins({ roles, tools, setTools }) {
  return (
    <details>
      <summary>内置工具 · 已调整 {tools.size} 项</summary>
      {EMPLOYEE_TOOL_CATALOG.map(({ id, label }) => (
        <Flag
          key={id}
          name={label}
          total={roles.length}
          count={roles.filter((r) => r.tools.includes(id)).length}
          action={tools.get(id)}
          onChange={(value) => setTools(update(tools, id, value))}
        />
      ))}
    </details>
  );
}

/** @param {{entry:Entry,companyId?:number,roles:Role[],patch:GrantChange,onChange:(patch:GrantChange)=>void}} props */
export function BatchGrants({ entry, roles, companyId, patch, onChange }) {
  const [known, setKnown] = useState(/** @type {string[]} */ ([]));
  const [error, setError] = useState("");
  const grants = roles.map((r) => r.mcpGrants?.[entry.id]);
  async function inspect() {
    if (!companyId) return;
    try {
      const info = /** @type {import("./AcademyMcp.jsx").McpDetails} */ (
        await window.cubicle.invoke("academy.mcp.inspect", { ref: entry, companyId })
      );
      setKnown(info.tools.map((t) => t.name));
      if (!info.tools.length) setError("尚未发现工具，请在 MCP 页测试连接。");
      else setError("");
    } catch (cause) {
      setError(String(/** @type {Error} */ (cause).message));
    }
  }
  const names = new Set([...known, ...grants.flatMap((g) => g?.tools ?? []), ...patch.tools.keys()]);
  return (
    <details
      className="batch-grant"
      onToggle={(e) => {
        if (e.currentTarget.open) void inspect();
      }}
    >
      <summary>工具授权与依赖</summary>
      <Flag
        name="必需"
        total={roles.length}
        count={grants.filter((g) => g?.required).length}
        action={patch.required}
        onChange={(required) => onChange({ ...patch, required })}
      />
      {error && <p>{error}</p>}
      {[...names].map((name) => (
        <Flag
          key={name}
          name={name}
          total={roles.length}
          count={grants.filter((g) => g?.tools.includes(name)).length}
          action={patch.tools.get(name)}
          onChange={(value) => onChange({ ...patch, tools: update(patch.tools, name, value) })}
        />
      ))}
    </details>
  );
}
