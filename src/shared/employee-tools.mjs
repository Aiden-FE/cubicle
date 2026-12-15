/** Built-in tool names exposed by the installed Pi SDK. */
export const EMPLOYEE_TOOL_CATALOG = /** @type {const} */ ([
  { id: "read", label: "读取文件" },
  { id: "write", label: "写入文件" },
  { id: "edit", label: "编辑文件" },
  { id: "grep", label: "搜索内容" },
  { id: "find", label: "查找文件" },
  { id: "ls", label: "列出目录" },
  { id: "bash", label: "Bash" },
  { id: "powershell", label: "PowerShell" },
]);

/** @typedef {(typeof EMPLOYEE_TOOL_CATALOG)[number]["id"]} EmployeeToolId */

export const PI_DEFAULT_EMPLOYEE_TOOL_IDS = /** @type {const} */ (["read", "bash", "edit", "write"]);

/**
 * Pi's default shell follows the host platform. Cubicle runs on Windows first,
 * where the PowerShell tool is the supported shell entry point.
 * @param {string} [platform]
 * @returns {string[]}
 */
export function piDefaultEmployeeToolIds(platform = detectPlatform()) {
  const shell = platform === "win32" ? "powershell" : "bash";
  return PI_DEFAULT_EMPLOYEE_TOOL_IDS.map((id) => id === "bash" ? shell : id);
}

function detectPlatform() {
  const runtime = /** @type {{ process?: { platform?: string } }} */ (globalThis);
  if (typeof runtime.process?.platform === "string") return runtime.process.platform;
  if (typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent)) return "win32";
  return "linux";
}

/** @type {ReadonlySet<unknown>} */
const knownTools = new Set(EMPLOYEE_TOOL_CATALOG.map(({ id }) => id));

/** @param {unknown} value @returns {value is EmployeeToolId} */
export function isEmployeeToolId(value) {
  return knownTools.has(value);
}

/** @param {string} engine */
export function supportsEmployeeTools(engine) {
  return engine === "pi";
}
