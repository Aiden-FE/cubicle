import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createAcademy } from "../src/host/academy/native.mjs";

test("export shares skill files once and lets the user omit sensitive text and local paths", async (t) => {
  const dataDir = mkdtempSync(path.join(process.cwd(), "tmp-role-package-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true, maxRetries: 4 }));
  const skillDir = path.join(dataDir, "shared");
  mkdirSync(skillDir);
  writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: shared\ndescription: Shared fixture\n---\nFollow the local guide.");
  writeFileSync(path.join(skillDir, "fixture.bin"), Buffer.from([0, 255, 3]));
  writeFileSync(path.join(skillDir, "draft.txt"), "API_KEY=example-secret-5678");
  const academy = createAcademy({ dataDir, mcpKey: randomBytes(32) });
  const previewSkill = await academy.previewSkill("local", skillDir);
  assert.ok("entry" in previewSkill);
  const skill = academy.installSkill({ sha256: previewSkill.entry.sha256, confirmed: true });
  const [mcp] = academy.connectors.save({ id: "fixture", companyId: 1, confirmed: true,
    server: { command: "C:\\Private\\fixture.exe", env: { TOKEN: "stored-fixture-secret" } } });
  for (const key of ["reviewer-one", "reviewer-two"]) {
    await academy.saveRole({ key, name: key, persona: "Use the local guide.", tools: ["read"], resources: [skill, mcp],
      mcpGrants: { fixture: { tools: [key], required: key === "reviewer-one" } } });
  }
  const input = { roleKeys: ["reviewer-one", "reviewer-two"] };
  const preview = academy.rolePackages.previewExport(input);
  assert.equal(preview.roles.length, 2);
  assert.equal(preview.resourceCount, 2);
  assert.equal(preview.findings.length, 2);
  assert.throws(() => academy.rolePackages.exportFile({ ...input, confirmed: true }), { code: "academy_role_export_review" });
  const result = academy.rolePackages.exportFile({ ...input, confirmed: true,
    exclusions: preview.findings.map(({ id }) => id) });
  assert.equal(result.document.roles.length, 2);
  assert.equal(result.document.resources.length, 2);
  assert.match(result.bytes, /AP8D/);
  assert.doesNotMatch(result.bytes, /example-secret|stored-fixture-secret|fixture\.exe|tmp-role-package/);
  assert.match(result.bytes, /CUBICLE_LOCAL_PATH/);
  assert.equal((await academy.snapshot()).roles[0].resources.length, 2);
});
