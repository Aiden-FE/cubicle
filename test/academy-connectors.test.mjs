import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { createAcademy } from "../src/host/academy/native.mjs";

test("companies discover the same MCP with independent local credentials and can rotate them", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-mcp-connectors-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  /** @type {(string | undefined)[]} */
  const seen = [];
  const server = http.createServer(async (request, response) => {
    if (request.method === "GET" || request.method === "DELETE") {
      response.writeHead(request.method === "GET" ? 405 : 204).end();
      return;
    }
    let input = "";
    for await (const chunk of request) input += chunk;
    const message = JSON.parse(input);
    if (message.id === undefined) { response.writeHead(202).end(); return; }
    seen.push(request.headers.authorization);
    const result = message.method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Fixture", version: "1" } }
      : { tools: [{ name: "read_fixture", description: "Read a fixture", inputSchema: { type: "object" } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const key = randomBytes(32);
  const env = { TEST_COMPANY_B: "company-b-fixture" };
  const academy = createAcademy({ dataDir, mcpKey: key, mcpEnv: env });
  const input = { id: "fixture", companyId: 1, server: { url: `http://127.0.0.1:${address.port}/mcp`, headers: { Authorization: "company-a-fixture" } } };
  const preview = academy.connectors.preview(input);
  assert.equal(preview.items.length, 1);
  assert.ok(!JSON.stringify(preview).includes("company-a-fixture"));
  assert.deepEqual(seen, []);
  const [ref] = academy.connectors.save({ ...input, confirmed: true });
  assert.equal((await academy.snapshot()).installed[0].id, "fixture");
  const [binding] = academy.connectors.inspect(ref, 1).bindings;
  await assert.rejects(academy.connectors.test(ref, 2), { code: "academy_mcp_env_missing" });
  assert.deepEqual(await academy.connectors.test(ref, 1), [{ name: "read_fixture", description: "Read a fixture" }]);
  academy.connectors.bind(ref, 2, { name: binding.name, mode: "env", value: "TEST_COMPANY_B" });
  await academy.connectors.test(ref, 2);
  assert.deepEqual([...new Set(seen)], ["company-a-fixture", "company-b-fixture"]);
  academy.connectors.bind(ref, 1, { name: binding.name, mode: "local", value: "company-a-rotated" });
  const reopened = createAcademy({ dataDir, mcpKey: key, mcpEnv: env });
  await reopened.connectors.test(ref, 1);
  assert.equal(seen.at(-1), "company-a-rotated");
  const state = readFileSync(path.join(dataDir, "academy", "mcp-credentials.json"), "utf8");
  assert.doesNotMatch(state, /company-[ab]/);
});

test("batch preview reports invalid fields and saves selected connectors without launching them", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-mcp-batch-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const marker = path.join(dataDir, "started");
  const script = path.join(dataDir, "fixture.cjs");
  writeFileSync(script, `
    require('node:fs').writeFileSync(process.argv[2], 'started');
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method } = JSON.parse(line);
      if (id === undefined) return;
      const result = method === 'initialize'
        ? { protocolVersion: '2025-03-26', serverInfo: { name: 'fixture', version: '1' }, capabilities: { tools: {} } }
        : { tools: [{ name: 'read_fixture', inputSchema: { type: 'object' } }] };
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
    });
  `);
  const academy = createAcademy({ dataDir });
  const server = { command: process.execPath, args: [script, marker] };
  const payload = { companyId: 1, json: JSON.stringify({ mcpServers: { localFixture: server, broken: { url: "file:///invalid" } } }) };
  const { items } = academy.connectors.preview(payload);
  assert.ok("error" in items[1]);
  assert.match(items[1].error ?? "", /HTTP/);
  assert.throws(() => academy.connectors.save({ ...payload, confirmed: true }), { code: "academy_mcp_invalid" });
  const [first] = academy.connectors.save({ ...payload, confirmed: true, selection: ["localFixture"] });
  assert.throws(() => readFileSync(marker), { code: "ENOENT" });
  assert.deepEqual((await academy.connectors.test(first, 1)).map(({ name }) => name), ["read_fixture"]);
  assert.equal(readFileSync(marker, "utf8"), "started");
  const [next] = academy.connectors.save({ id: first.id, base: first, companyId: 1, confirmed: true, server: { ...server, args: [script, marker, "v2"] } });
  assert.equal(next.version, "1.0.1");
  assert.deepEqual(academy.connectors.inspect(first, 1).server, { transport: "stdio", ...server, env: {} });
  assert.equal((await academy.snapshot()).installed.length, 2);
});
