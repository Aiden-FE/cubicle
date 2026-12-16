import { McpAuthRequiredError, McpClient, McpTimeoutError, StdioTransport, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { appError } from "../../shared/apperror.mjs";

const stdioEnv = new Set([
  "PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "COMSPEC", "WINDIR", "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA",
  "LANG", "LC_ALL", "SHELL", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
]);

/** @param {import("./catalog.mjs").McpServer} server @param {{cwd?: string}} [options] */
export async function connectMcp(server, { cwd } = {}) {
  const client = new McpClient({ name: "Cubicle", version: "1.0.0", connectTimeoutMs: 6000, requestTimeoutMs: 8000 });
  const transport = server.transport === "stdio"
    ? new StdioTransport({
      command: server.command, args: server.args, cwd, inheritEnv: false,
      env: { ...Object.fromEntries(Object.entries(process.env).flatMap(([key, value]) => stdioEnv.has(key.toUpperCase()) && value !== undefined ? [[key, value]] : [])), ...server.env },
    })
    : new StreamableHttpTransport({ url: server.url, headers: server.headers,
      fetch: (input, init) => globalThis.fetch(input, { ...init, redirect: "error" }),
    });
  try {
    await client.connect(transport);
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw mcpConnectionError(error, server.transport);
  }
}

/** @param {unknown} error @param {"http" | "stdio"} transport */
export function mcpConnectionError(error, transport) {
  if (error instanceof McpAuthRequiredError) return appError("academy_mcp_connection_failed", "MCP 服务需要认证，请检查当前公司的凭据。");
  if (error instanceof McpTimeoutError) return appError("academy_mcp_connection_failed", "MCP 服务没有按时响应，请检查启动命令或服务地址。");
  return appError("academy_mcp_connection_failed", transport === "stdio"
    ? "无法连接 MCP，请检查命令、参数及本机运行环境。"
    : "无法连接 MCP，请检查服务地址、网络和当前公司的凭据。");
}
