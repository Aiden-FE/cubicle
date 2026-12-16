import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { click, evalIn, setSelect, typeInto, waitFor } from "./e2e-harness.mjs";

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx */
export async function runE2E(ctx) {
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
  } catch (error) {
    add("Role resource picker", false, error instanceof Error ? error.stack : JSON.stringify(error));
  }
  const ok = checks.length > 0 && checks.every((item) => item.ok);
  await writeFile(path.join(ctx.outDir, "role-resources.json"), JSON.stringify({ ok, checks }, null, 2));
  return ok ? 0 : 1;
}
