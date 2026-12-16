import assert from "node:assert/strict";
import { dialog } from "electron";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { click, evalIn, waitFor } from "./e2e-harness.mjs";
import { hash, ACADEMY_CATALOG_URL } from "../src/host/academy/catalog.mjs";

/** @param {import('./e2e-13-runner.mjs').E2EContext} ctx */
export async function runE2E(ctx) {
  const win = ctx.getMainWindow();
  assert.ok(win);
  const wc = win.webContents;
  const artifacts = new Map(),
    reads = new Map();
  const resources = Array.from({ length: 48 }, (_, i) => {
    const id = "batch-" + i,
      version = "1.0.0";
    const url =
      "https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/skill/" + id + "/1.0.0.json";
    const bytes = JSON.stringify({ schemaVersion: 1, kind: "skill", id, version, files: { "SKILL.md": id } });
    artifacts.set(url, bytes);
    return { id, version, kind: "skill", name: id, url, sha256: hash(bytes), categories: [i < 36 ? "A" : "B"] };
  });
  const log = path.join(ctx.outDir, "batch.txt");
  /** @param {string} selector */
  const press = async (selector) => {
    assert.ok(
      await waitFor(() => evalIn(wc, "!!document.querySelector(" + JSON.stringify(selector) + ")"), {
        timeoutMs: 10000,
      }),
      selector,
    );
    await click(wc, selector);
    if (selector.includes("academy-close"))
      assert.ok(
        await waitFor(() => evalIn(wc, "!document.querySelector('[data-testid=batch-result]')"), { timeoutMs: 5000 }),
      );
  };
  try {
    wc.session.protocol.handle("https", ({ url }) => {
      if (url === ACADEMY_CATALOG_URL) return Response.json({ schemaVersion: 1, resources });
      reads.set(url, (reads.get(url) ?? 0) + 1);
      return new Response(reads.size <= 3 && reads.get(url) === 1 ? "bad" : artifacts.get(url));
    });
    await press('[data-testid="rail-academy"]');
    await press(".academy-index button:nth-child(2):has(+button +button)");
    await press('[data-testid="batch-all"]');
    await press(".academy-index button:nth-child(3)");
    await press('[data-testid="batch-all"]');
    assert.equal(await evalIn(wc, "document.querySelector('.batch-count').innerText"), "已选 48 项");
    await evalIn(wc, "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    writeFileSync(path.join(ctx.outDir, "selection.png"), (await wc.capturePage()).toPNG());
    await press(".academy-list li:first-child input");
    await press(".academy-list li:nth-child(2) input");
    await press('[data-testid="batch-preview"]');
    await press('[data-testid="batch-submit"]:enabled');
    await press('[data-testid="batch-retry"]:enabled');
    assert.ok(await waitFor(() => evalIn(wc, "document.body.innerText.includes('成功 46')"), { timeoutMs: 15000 }));
    assert.equal(reads.size, 46);
    assert.equal([...reads.values()].filter((n) => n === 2).length, 3);
    assert.equal(await evalIn(wc, "window.cubicle.invoke('academy.snapshot').then(s=>s.installed.length)"), 46);
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="academy-view-installed"]');
    await press('[data-testid="batch-all"]');
    await press('[data-testid="batch-preview"]');
    await press(".batch-roles input");
    await press('[data-testid="batch-submit"]:enabled');
    await press('[data-testid="batch-result"] .batch-target-done');
    assert.equal(
      await evalIn(wc, "window.cubicle.invoke('academy.snapshot').then(s=>s.roles[0].resources.length)"),
      46,
    );
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="academy-view-roles"]');
    await press('[data-testid="batch-edit"]');
    await press(".batch-roles input");
    await press('[data-testid="remove-results"]');
    await press('[data-testid="batch-submit"]:enabled');
    await press('[data-testid="batch-result"] .batch-target-done');
    assert.equal(
      await evalIn(wc, "window.cubicle.invoke('academy.snapshot').then(s=>s.roles[0].resources.length)"),
      0,
    );
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="batch-tasks"]');
    await press('[data-testid="batch-undo"]:enabled');
    await press('[data-testid="batch-undo"]:enabled');
    assert.ok(
      await waitFor(
        () => evalIn(wc, "window.cubicle.invoke('academy.snapshot').then(s=>s.roles[0].resources.length===46)"),
        { timeoutMs: 5000 },
      ),
    );
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="batch-edit"]');
    await press(".batch-line button");
    assert.equal(await evalIn(wc, "document.querySelectorAll('.batch-roles input:checked').length"), 3);
    assert.equal(await evalIn(wc, "document.querySelectorAll('.batch-options input:indeterminate').length"), 46);
    await press(".batch-options input");
    await evalIn(wc, "new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))");
    writeFileSync(path.join(ctx.outDir, "mixed.png"), (await wc.capturePage()).toPNG());
    await press('[data-testid="batch-submit"]:enabled');
    await press('[data-testid="batch-result"] .batch-target-done');
    assert.deepEqual(
      await evalIn(
        wc,
        "window.cubicle.invoke('academy.snapshot').then(s=>s.roles.map(r=>r.resources.length).sort())",
      ),
      [1, 1, 46],
    );
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="academy-view-installed"]');
    const folder = path.join(ctx.outDir, "skills");
    for (const name of ["root", "nested"]) {
      const dir = name === "root" ? folder : path.join(folder, name);
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, "SKILL.md"), "---\nname: " + name + "\ndescription: Test\n---\nTest");
    }
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    try {
      await press('[data-testid="academy-import"]');
      await press('[data-testid="academy-local"]');
      await press('[data-testid="academy-import-dialog"] .batch-line button');
      await press('[data-testid="academy-import-submit"]:enabled');
      await press('[data-testid="batch-dialog"] .batch-roles input');
      await press('[data-testid="batch-submit"]:enabled');
      await press('[data-testid="batch-result"] .batch-target-done');
      assert.equal(
        await evalIn(
          wc,
          "window.cubicle.invoke('academy.snapshot').then(s=>s.installed.filter(i=>i.origin==='local').length)",
        ),
        2,
      );
      assert.equal(
        await evalIn(
          wc,
          "window.cubicle.invoke('academy.snapshot').then(s=>s.roles.flatMap(r=>r.resources).filter(i=>i.id.startsWith('import-')).length)",
        ),
        2,
      );
    } finally {
      dialog.showOpenDialog = original;
    }
    await press('[data-testid="batch-result"] .academy-close');
    await press('[data-testid="academy-view-roles"]');
    await press('[data-testid="academy-role-edit"]');
    await press('[data-testid="academy-role-summary-skill"] [data-testid="academy-role-add"]');
    await press('[data-testid="academy-role-remove-results"]:enabled');
    assert.equal(await evalIn(wc, "document.querySelectorAll('[data-testid=academy-role-selected] li').length"), 0);
    await press('[data-testid="academy-role-add-results"]:enabled');
    assert.equal(await evalIn(wc, "document.querySelectorAll('[data-testid=academy-role-selected] li').length"), 48);
    writeFileSync(
      log,
      "PASS single-role add/remove, local nested import with role assignment, three-role mixed state, undo, both assignment directions, 36 + 12 - 2, 43 installed, 3 retried",
    );
    return 0;
  } catch (error) {
    writeFileSync(
      log,
      String(error instanceof Error ? error.stack : error) +
        "\n" +
        (await evalIn(wc, "document.body.innerText.slice(-700)")),
    );
    return 1;
  }
}
