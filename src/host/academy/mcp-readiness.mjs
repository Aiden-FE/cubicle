import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { MCP_PATH_PLACEHOLDER, UNCONFIGURED_MCP_URL } from "./role-package-format.mjs";

/** @param {string} filename */
function executable(filename) {
  try {
    accessSync(filename, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return statSync(filename).isFile();
  } catch {
    return false;
  }
}

/** @param {import("./catalog.mjs").McpServer} server */
export function mcpRuntimeProblem(server) {
  if (server.transport === "http") return server.url === UNCONFIGURED_MCP_URL ? "请配置本机可访问的服务地址" : null;
  if ([server.command, ...server.args].some((value) => MCP_PATH_PLACEHOLDER.test(value))) return "请补齐本机命令或参数路径";
  if (path.isAbsolute(server.command)) return executable(server.command) ? null : "本机找不到指定的启动命令，请修复路径";
  if (/[/\\]/.test(server.command)) return null; // Relative paths depend on the employee's workspace.
  const extensions = process.platform === "win32" && !path.extname(server.command)
    ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const found = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean).some((directory) =>
    extensions.some((extension) => executable(path.join(directory.replace(/^"|"$/g, ""), server.command + extension))));
  return found ? null : `未找到运行环境 ${server.command}，请安装后测试连接`;
}
