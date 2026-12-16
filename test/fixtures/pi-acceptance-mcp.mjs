import { createInterface } from "node:readline";

// A local MCP stdio server used by the pi adapter acceptance test.
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === "initialize") {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "cubicle-acceptance", version: "1.0.0" },
    };
  } else if (method === "tools/list") {
    result = { tools: [{
      name: "echo",
      description: "Echoes the requested value",
      inputSchema: { type: "object", properties: { value: { type: "string" } }, required: ["value"] },
    }, {
      name: "new_tool", description: "A newly discovered fixture tool", inputSchema: { type: "object" },
    }] };
  } else if (method === "tools/call" && params.name === "echo") {
    const authorized = process.env.ACADEMY_FIXTURE_TOKEN === "pi-mcp-fixture-secret";
    result = {
      content: [{ type: "text", text: authorized ? `MCP stdio echo: ${params.arguments.value}` : "Fixture token missing" }],
      isError: !authorized,
    };
  } else {
    process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } })}\n`);
    continue;
  }
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, result })}\n`);
}
