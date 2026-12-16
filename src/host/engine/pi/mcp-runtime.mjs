import { createMcpToolName, limitMcpContent, normalizeMcpInputSchema, toMcpModelContent } from "@earendil-works/pi-mcp";
import { appError } from "../../../shared/apperror.mjs";
import { connectMcp, mcpConnectionError } from "../../academy/mcp-client.mjs";
import { listMcpTools } from "../../academy/mcp-connectors.mjs";

/** @typedef {import("../../academy/mcp-grants.mjs").PinnedConnector} PinnedConnector */
/** @typedef {(ref: PinnedConnector["ref"], companyId: number, context?: {groupId?: number, env?: NodeJS.ProcessEnv, bindings?:Record<string,unknown>}) => import("../../academy/catalog.mjs").McpServer} ResolveMcp */

/** @param {{connectors: PinnedConnector[], companyId: number, cwd: string, resolve?: ResolveMcp,
 *   onDisconnect: (name: string, required: boolean) => void}} input */
export async function prepareMcp({ connectors, companyId, cwd, resolve, onDisconnect }) {
  /** @type {import("@earendil-works/pi-mcp").McpClient[]} */
  const clients = [];
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await Promise.allSettled(clients.map((client) => client.close()));
  };
  const tools = /** @type {import("@earendil-works/pi-coding-agent").ToolDefinition[]} */ ([]);
  /** @type {string[]} */
  const warnings = [];
  const names = new Set();

  try {
    const results = await Promise.allSettled(connectors.map(async ({ ref, name, grant }) => {
      if (!grant?.tools.length) {
        const message = `${name} 不可用，请在学院为角色授权工具后更新员工配置。`;
        if (grant?.required) throw appError("academy_mcp_required_unavailable", message);
        return { warning: message };
      }
      /** @type {Awaited<ReturnType<typeof connectMcp>> | undefined} */
      let client;
      let transport = /** @type {"stdio"|"http"} */ ("stdio");
      try {
        if (!resolve) throw appError("academy_mcp_unavailable", "当前设备无法解析 MCP 连接器配置。");
        const config = resolve(ref, companyId);
        transport = config.transport;
        client = await connectMcp(config, { cwd });
        clients.push(client);
        const available = await listMcpTools(client, AbortSignal.timeout(8500));
        const byName = new Map(available.map((tool) => [tool.name, tool]));
        const missing = grant.tools.filter((name) => !byName.has(name));
        if (missing.length && grant.required) throw appError("academy_mcp_required_tools_missing", `已授权工具缺失：${missing.join("、")}`);
        const secretValues = Object.values(config.transport === "stdio" ? config.env ?? {} : config.headers ?? {}).filter(Boolean);
        /** @param {string} value */
        const redact = (value) => secretValues.reduce((current, secret) => current.replaceAll(secret, "•••"), value);
        const found = grant.tools.flatMap((name) => {
          const tool = byName.get(name);
          return tool ? [tool] : [];
        });
        client.onClose(() => { if (!closing) onDisconnect(name, grant.required); });
        return { client, ref, transport, found, redact, ...(missing.length ? { warning: `${name} 的部分工具不可用：${missing.join("、")}` } : {}) };
      } catch (error) {
        await client?.close().catch(() => {});
        const cause = error instanceof Error && "code" in error && String(error.code).startsWith("academy_mcp_")
          ? error : mcpConnectionError(error, transport);
        const message = `${name} 不可用。 ${cause.message.replace(/^academy_mcp_[^:]+: /, "")}`;
        if (grant.required) throw appError("academy_mcp_required_unavailable", message);
        return { warning: message };
      }
    }));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      const { warning } = result.value;
      if (warning) warnings.push(warning);
      if (!("client" in result.value) || !result.value.client) continue;
      const { client, ref, transport, found, redact } = result.value;
      for (const tool of found) {
        const name = createMcpToolName(ref.id, tool.name, (candidate) => names.has(candidate));
        names.add(name);
        tools.push({
          name, label: `${ref.id}/${tool.name}`,
          description: redact(tool.description?.trim() || `MCP · ${tool.name}`),
          parameters: JSON.parse(JSON.stringify(normalizeMcpInputSchema(tool.inputSchema),
            (_key, value) => typeof value === "string" ? redact(value) : value)),
          async execute(_id, params, signal) {
            try {
              const result = await client.callTool(tool.name, /** @type {Record<string, unknown>} */ (params ?? {}), { signal });
              const content = (await toMcpModelContent(ref.id, result)).map((block) => block.type === "text" ? { ...block, text: redact(block.text) } : block);
              return { ...await limitMcpContent(content), details: { connector: ref.id, tool: tool.name }, isError: result.isError };
            } catch (error) {
              if (signal?.aborted) throw error;
              throw mcpConnectionError(error, transport);
            }
          },
        });
      }
    }
    return { tools, warnings, close };
  } catch (error) {
    await close();
    throw error;
  }
}
