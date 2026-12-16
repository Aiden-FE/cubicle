import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { dialog } from "electron";
import { click, evalIn, setSelect, typeInto, waitFor } from "./e2e-harness.mjs";

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx */
export async function runE2E(ctx) {
  if (ctx.phase === "verify") return verifyRoleImport(ctx);
  /** @type {{name: string, ok: boolean, detail: string}[]} */
  const checks = [];
  /** @param {string} name @param {unknown} ok @param {string} [detail] */
  const add = (name, ok, detail = "") => checks.push({ name, ok: Boolean(ok), detail });
  try {
    assert.ok(await waitFor(async () => ctx.supervisor.state === "online", { timeoutMs: 5000 }));
    const win = ctx.getMainWindow();
    assert.ok(win);
    const contents = win.webContents;
    /** @param {string} id */
    const byId = (id) => `[data-testid="${id}"]`;
    /** @param {string} selector */
    const press = (selector) => click(contents, selector);
    /** @param {string} selector */
    const present = (selector) => evalIn(contents, `Boolean(document.querySelector(${JSON.stringify(selector)}))`);
    /** @param {string} selector */
    const whenPresent = async (selector) => {
      assert.ok(await waitFor(() => present(selector), { timeoutMs: 5000 }), selector);
    };
    /** @param {string} id */
    const open = (id) => press(byId(id));
    const picker = byId("academy-role-picker");
    const skill = byId("academy-role-summary-skill");
    const search = byId("academy-role-picker-search");
    const category = byId("academy-role-picker-category");
    const save = byId("academy-role-save");
    win.setSize(1280, 800, false);
    await whenPresent(byId("rail-academy"));
    await open("rail-academy");
    await whenPresent(byId("academy-view-roles"));
    await open("academy-view-roles");
    assert.ok(await waitFor(() => present(`${byId("academy-add-roles")}:enabled`), { timeoutMs: 5000 }));
    await open("academy-add-roles");
    await whenPresent(skill);
    await typeInto(contents, byId("academy-role-key"), "picker-fixture");
    await typeInto(contents, byId("academy-role-name"), "Picker fixture");
    await press(`${skill} ${byId("academy-role-add")}`);
    await whenPresent(picker);
    const scrollable = await evalIn(contents, `(() => {
      const list = document.querySelector('[data-testid="academy-role-available"]');
      list.scrollTop = list.scrollHeight;
      return list.scrollTop > 0;
    })()`);
    add("100 skills scroll inside the picker", scrollable);
    await setSelect(contents, category, "研发");
    await open("academy-role-add-results");
    await setSelect(contents, category, "运营");
    await typeInto(contents, search, "fixture-skill-100");
    assert.equal(await evalIn(contents, `document.querySelectorAll('${byId("academy-role-available")} li').length`), 1);
    assert.equal(await evalIn(contents, `document.querySelectorAll('${byId("academy-role-selected")} li').length`), 12);
    const first = `${byId("academy-role-resource")}[data-resource-id="skill:fixture-skill-001"]`;
    assert.equal(await evalIn(contents, `document.querySelector('${first}').selectedOptions[0].text`), "2.0.0");
    const newVersion = await evalIn(contents, `[...document.querySelector('${first}').options].find(option => option.text === '1.0.0')?.value`);
    await setSelect(contents, first, newVersion);
    await open("academy-role-picker-apply");
    await press(save);
    const roleRow = `${byId("academy-role-entry")}[data-name="picker-fixture"]`;
    await whenPresent(roleRow);
    await press(`${roleRow} ${byId("academy-role-edit")}`);
    await whenPresent(skill);
    const compact = await evalIn(contents, `(() => {
      const summary = document.querySelector('${skill}');
      const save = document.querySelector('${save}').getBoundingClientRect();
      return /12 项/.test(summary.textContent) && !summary.textContent.includes('fixture-skill-012')
        && save.bottom <= innerHeight && save.top >= 0;
    })()`);
    add("Summary stays compact and Save is reachable when reopened", compact);
    await press(`${skill} ${byId("academy-role-show")}`);
    await whenPresent(first);
    assert.equal(await evalIn(contents, `document.querySelector('${first}').selectedOptions[0].text`), "1.0.0");
    assert.match(await evalIn(contents, `document.activeElement.textContent`), /已选资源/);
    await press(`${picker} ${byId("academy-role-picker-cancel")}`);
    await press(`${skill} ${byId("academy-role-add")}`);
    await whenPresent(picker);
    await open("academy-role-add-results");
    await open("academy-role-picker-cancel");
    await press(`${skill} ${byId("academy-role-show")}`);
    await whenPresent(first);
    assert.equal(await evalIn(contents, `document.querySelectorAll('${byId("academy-role-selected")} li').length`), 12);
    add("Saved version survives reopening and cancel discards the draft", true);
    await open("academy-role-picker-cancel");
    await press(`${byId("academy-edit-dialog")} .academy-close`);
    await open("academy-view-installed");
    await whenPresent(`${byId("academy-row")}[data-resource-key="mcp:fixture-mcp-001@1.0.0"]`);
    await press(`${byId("academy-row")}[data-resource-key="mcp:fixture-mcp-001@1.0.0"]`);
    await whenPresent('select[aria-label="分配给角色"]');
    await setSelect(contents, 'select[aria-label="分配给角色"]', "picker-fixture");
    await press(`${byId("academy-detail-dialog")} footer .primary`);
    await whenPresent(byId("academy-role-summary-mcp"));
    const combined = await evalIn(contents, `document.querySelector('${byId("academy-role-summary-mcp")}').textContent.includes('fixture-mcp-001')
      && document.querySelector('${skill}').textContent.includes('12 项')`);
    add("Assigning from resource details preserves the role’s skills", combined);
    await press(`${byId("academy-edit-dialog")} .academy-close`);
    await open("academy-view-mcp");
    await verifyConnectorFlow(contents);
    add("An imported MCP uses encrypted credentials and reports saved role grants", true);
    add("A referenced MCP cannot be deleted and can be archived and restored", true);
    await open("academy-view-roles");
    await verifyRoleExport(contents, path.join(ctx.outDir, "shared.cubicle-role"));
    add("Electron saves the reviewed role package to the chosen location", true);
  } catch (error) {
    add("Role resource picker", false, error instanceof Error ? error.stack : JSON.stringify(error));
  }
  const ok = checks.length > 0 && checks.every((item) => item.ok);
  await writeFile(path.join(ctx.outDir, "role-resources.json"), JSON.stringify({ ok, checks }, null, 2));
  return ok ? 0 : 1;
}

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx */
async function verifyRoleImport(ctx) {
  const checks = [];
  const originalDialog = dialog.showOpenDialog;
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path.join(ctx.outDir, "shared.cubicle-role")] });
  try {
    assert.ok(await waitFor(async () => ctx.supervisor.state === "online", { timeoutMs: 8000 }));
    const win = ctx.getMainWindow();
    assert.ok(win);
    const contents = win.webContents;
    const modal = '[data-testid="academy-role-import"]';
    assert.ok(await waitFor(() => evalIn(contents, `Boolean(document.querySelector('[data-testid="rail-academy"]'))`), { timeoutMs: 8000 }));
    await click(contents, '[data-testid="rail-academy"]');
    await click(contents, '[data-testid="academy-view-roles"]');
    assert.ok(await waitFor(() => evalIn(contents, `Boolean(document.querySelector('[data-testid="academy-role-package-import"]:enabled'))`), { timeoutMs: 8000 }));
    await click(contents, '[data-testid="academy-role-package-import"]');
    await click(contents, `${modal} footer .primary`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${modal}')?.textContent.includes('Picker fixture')`), { timeoutMs: 8000 }));
    const before = await evalIn(contents, `window.cubicle.invoke('academy.snapshot')`);
    assert.equal(before.installed.length, 0);
    await click(contents, `${modal} label.academy-check-row:last-child input`);
    await click(contents, `${modal} button[type=submit]`);
    const roleRow = '[data-testid="academy-role-entry"][data-name="picker-fixture"]';
    const ready = await waitFor(() => evalIn(contents, `document.querySelector('${roleRow}')?.textContent.includes('待完善')`), { timeoutMs: 8000 });
    assert.ok(ready, await evalIn(contents, `document.querySelector('${modal} [role="alert"]')?.textContent ?? 'Missing role or readiness report'`));
    const snapshot = await evalIn(contents, `window.cubicle.invoke('academy.snapshot')`);
    const role = snapshot.roles.find((/** @type {{key: string}} */ item) => item.key === "picker-fixture");
    assert.equal(role.resources.length, 13);
    assert.deepEqual(role.mcpGrants["electron-fixture"], { tools: ["read_fixture"], required: false });
    assert.ok(await evalIn(contents, `document.querySelector('[data-testid="academy-role-setup"]')?.textContent.includes('凭据')`));
    checks.push({ name: "An empty second Electron profile imports the role and reports missing local setup", ok: true });
  } catch (error) {
    checks.push({ name: "Role package import", ok: false, detail: error instanceof Error ? error.stack : String(error) });
  } finally {
    dialog.showOpenDialog = originalDialog;
  }
  const ok = checks.every((check) => check.ok);
  await writeFile(path.join(ctx.outDir, "role-import.json"), JSON.stringify({ ok, checks }, null, 2));
  return ok ? 0 : 1;
}

/** @param {import("electron").WebContents} contents @param {string} file */
async function verifyRoleExport(contents, file) {
  const originalDialog = dialog.showSaveDialog;
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
  const modal = '[data-testid="academy-role-export"]';
  try {
    await click(contents, '[data-testid="academy-role-package-export"]');
    await evalIn(contents, `[...document.querySelectorAll('${modal} label')].find(label => label.textContent.includes('Picker fixture'))
      ?.querySelector('input').click()`);
    await click(contents, `${modal} button[type=submit]`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${modal} .academy-mcp-preview')?.textContent.includes('内部地址')`),
      { timeoutMs: 4000 }));
    await click(contents, `${modal} .academy-mcp-preview input[type=checkbox]:nth-of-type(1)`);
    await click(contents, `${modal} button[type=submit]`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${modal}')?.textContent.includes('我已检查内容')`),
      { timeoutMs: 4000 }));
    await click(contents, `${modal} input[type=checkbox]`);
    await click(contents, `${modal} button[type=submit]`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('[data-testid="academy-echo"]')?.textContent.includes('角色包已导出')`),
      { timeoutMs: 4000 }));
    const bytes = await readFile(file, "utf8");
    assert.equal(JSON.parse(bytes).roles[0].key, "picker-fixture");
    assert.doesNotMatch(bytes, /electron-credential-fixture/);
  } finally {
    dialog.showSaveDialog = originalDialog;
  }
}

/** @param {import("electron").WebContents} contents */
async function verifyConnectorFlow(contents) {
  const secrets = new Set();
  const server = http.createServer(async (request, response) => {
    if (request.method !== "POST") { response.writeHead(request.method === "GET" ? 405 : 204).end(); return; }
    let input = "";
    for await (const chunk of request) input += chunk;
    const { id, method } = JSON.parse(input);
    if (id === undefined) { response.writeHead(202).end(); return; }
    secrets.add(request.headers.authorization);
    const result = method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "Fixture", version: "1" } }
      : { tools: [{ name: "read_fixture", inputSchema: { type: "object" } }] };
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  /** @param {string} text @param {string} selector */
  const pressText = (text, selector) => evalIn(contents, `[...document.querySelectorAll(${JSON.stringify(selector)})]
    .find(el => el.textContent.trim() === ${JSON.stringify(text)})?.click() ?? null`);
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const input = JSON.stringify({ mcpServers: { "electron-fixture": {
      url: `http://127.0.0.1:${address.port}/mcp`, headers: { Authorization: "electron-credential-fixture" },
    } } });
    const editor = '[data-testid="academy-mcp-editor"]';
    const detail = '[data-testid="academy-mcp-detail"]';
    await pressText("导入 JSON", ".academy-mcp-actions button");
    await typeInto(contents, `${editor} textarea[name=json]`, input);
    await pressText("预览配置", `${editor} button`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${editor} .academy-mcp-preview')?.textContent.includes('凭据引用')`), { timeoutMs: 4000 }));
    assert.equal(secrets.size, 0);
    await pressText("确认保存", `${editor} button`);
    const bound = await waitFor(() => evalIn(contents, `document.querySelector('${detail}')?.textContent.includes('已加密保存')`), { timeoutMs: 4000 });
    assert.ok(bound, await evalIn(contents, `document.querySelector(':is(${editor}, ${detail}) [role="alert"]')?.textContent ?? 'Credential status missing'`));
    await pressText("测试连接", `${detail} button`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${detail}')?.textContent.includes('read_fixture')`), { timeoutMs: 12_000 }));
    assert.deepEqual([...secrets], ["electron-credential-fixture"]);
    await setSelect(contents, `${detail} select[aria-label="分配连接器的角色"]`, "picker-fixture");
    await pressText("分配给角色", `${detail} button`);
    const role = '[data-testid="academy-edit-dialog"]';
    const grant = '[data-testid="academy-mcp-grant"]';
    await pressText("配置授权", `${role} button`);
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('${grant} .academy-mcp-grant-tools')?.textContent.includes('read_fixture')`), { timeoutMs: 4000 }));
    await pressText("全选结果", `${grant} button`);
    await pressText("应用授权", `${grant} button`);
    await click(contents, '[data-testid="academy-role-save"]');
    assert.ok(await waitFor(() => evalIn(contents, `document.querySelector('[data-testid="academy-echo"]')?.textContent.includes('已保存角色')`), { timeoutMs: 4000 }));
    const saved = await evalIn(contents, `window.cubicle.invoke('academy.snapshot').then(({roles}) =>
      roles.find(({key}) => key === 'picker-fixture').mcpGrants['electron-fixture'])`);
    assert.deepEqual(saved, { tools: ["read_fixture"], required: false });
    await click(contents, '[data-testid="academy-view-mcp"]');
    await evalIn(contents, `[...document.querySelectorAll('.academy-mcp > ul > li')].find(row => row.textContent.includes('electron-fixture'))
      ?.querySelector('button').click()`);
    const management = '[data-testid="academy-resource-lifecycle"]';
    assert.ok(await waitFor(() => evalIn(contents, `Boolean(document.querySelector('${management} select'))`), { timeoutMs: 4000 }));
    assert.ok(await evalIn(contents, `document.querySelector('${management} option[value=delete]').disabled`));
    await setSelect(contents, `${management} select`, "archive");
    await click(contents, `${management} input[type=checkbox]`);
    await pressText("应用变更", `${management} button`);
    assert.ok(await waitFor(() => evalIn(contents, `[...document.querySelectorAll('.academy-mcp > ul > li')].some(row =>
      row.textContent.includes('electron-fixture') && row.textContent.includes('已归档'))`), { timeoutMs: 4000 }));
    await evalIn(contents, `[...document.querySelectorAll('.academy-mcp > ul > li')].find(row => row.textContent.includes('electron-fixture'))
      ?.querySelector('button').click()`);
    assert.ok(await waitFor(() => evalIn(contents, `Boolean(document.querySelector('${management} option[value=restore]'))`), { timeoutMs: 4000 }));
    await setSelect(contents, `${management} select`, "restore");
    await click(contents, `${management} input[type=checkbox]`);
    await pressText("应用变更", `${management} button`);
    assert.ok(await waitFor(() => evalIn(contents, `[...document.querySelectorAll('.academy-mcp > ul > li')].some(row =>
      row.textContent.includes('electron-fixture') && !row.textContent.includes('已归档'))`), { timeoutMs: 4000 }));
  } finally {
    server.closeAllConnections();
    server.close();
  }
}
