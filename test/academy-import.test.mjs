import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { createAcademy } from "../src/host/academy/native.mjs";
import { readCatalog } from "../src/host/academy/catalog.mjs";
import { readInstalledEntry } from "../src/host/academy/local-resources.mjs";
import { MAIN_ONLY_METHODS, RENDERER_METHODS } from "../src/shared/ipc-methods.mjs";
import { createService } from "../src/host/service.mjs";
import { openStore } from "../src/host/store.mjs";
import { createInvoke } from "../src/shared/envelope.mjs";

const markdown = "---\r\nname: proofread\r\ndescription: >\r\n  Check spelling.\r\n---\r\nProofread this document.";
const sha = "a".repeat(40);

/** @param {import("node:test").TestContext} t */
function workspace(t) {
  const dir = fs.mkdtempSync(path.join(process.cwd(), "tmp-academy-import-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("local skill preview captures exact bytes, pins revisions and assembles offline", async (t) => {
  const dir = workspace(t);
  const source = path.join(dir, "source");
  const dataDir = path.join(dir, "data");
  fs.mkdirSync(path.join(source, "assets"), { recursive: true });
  const image = Buffer.from([255, 0, 10, 90]);
  fs.writeFileSync(path.join(source, "SKILL.md"), markdown);
  fs.writeFileSync(path.join(source, "assets", "示例 图.png"), image);
  fs.writeFileSync(path.join(source, ".env"), "secret");
  const academy = createAcademy({ dataDir });
  const preview = await academy.previewSkill("local", source);
  assert.ok("entry" in preview);
  assert.equal(preview.entry.description, "Check spelling.");
  assert.equal(preview.files.length, 2);
  const { sha256 } = preview.entry;
  assert.throws(() => academy.installSkill({ sha256 }), { code: "academy_resource_unconfirmed" });
  assert.throws(() => academy.installSkill({ sha256: sha, confirmed: true }), { code: "academy_resource_unconfirmed" });
  assert.equal((await academy.snapshot()).installed.length, 0);
  fs.writeFileSync(path.join(source, "SKILL.md"), markdown + " Changed.");
  const first = academy.installSkill({ sha256, confirmed: true });
  assert.equal(first.origin, "local");
  assert.throws(() => readCatalog({ schemaVersion: 1, resources: [preview.entry] }));
  assert.throws(() => readInstalledEntry({ ...preview.entry, kind: "plugin" }));
  const role = await academy.saveRole({ key: "editor", name: "编辑", resources: [first] });
  const next = await academy.previewSkill("local", source);
  assert.ok("entry" in next);
  const second = academy.installSkill({ sha256: next.entry.sha256, confirmed: true });
  assert.notEqual(first.version, second.version);
  const again = await academy.previewSkill("local", source);
  assert.ok("entry" in again && again.installed);
  assert.equal(again.entry.sha256, second.sha256);
  fs.rmSync(source, { recursive: true });
  const reopened = createAcademy({ dataDir, fetch: async () => { throw new Error("offline"); } });
  assert.equal((await reopened.refresh()).installed.length, 2);
  const pin = reopened.pinRole(role);
  const employee = { roleSnapshot: { capabilities: { academy: pin } } };
  const result = await reopened.assemble({ employee });
  assert.ok(result);
  assert.equal(fs.readFileSync(result.skillPaths[0], "utf8"), markdown);
  const file = path.join(path.dirname(result.skillPaths[0]), "assets", "示例 图.png");
  assert.deepEqual(fs.readFileSync(file), image);
  fs.writeFileSync(file, "changed");
  await assert.rejects(reopened.assemble({ employee }), { code: "academy_storage_invalid" });
});

test("GitHub skill selection pins a commit and fetches only the selected folder", async (t) => {
  const dataDir = workspace(t);
  const api = "https://api.github.com/repos/example/skills";
  const raw = "https://raw.githubusercontent.com/example/skills/" + sha + "/one/";
  /** @param {string} value */
  const blob = (value) => createHash("sha1").update("blob " + Buffer.byteLength(value) + "\0" + value).digest("hex");
  const calls = [];
  const academy = createAcademy({ dataDir, fetch: async (url, init) => {
    assert.equal(init?.redirect, "error");
    calls.push(String(url));
    if (url === api + "/commits?per_page=1&sha=HEAD") return Response.json([{ sha }]);
    if (url === api + "/git/trees/" + sha + "?recursive=1") {
      const tree = ["one/SKILL.md", "one/scripts/check.py", "two/SKILL.md"].map((file) => ({
        path: file, type: "blob", mode: "100644", size: file.endsWith(".py") ? 4 : Buffer.byteLength(markdown),
        sha: blob(file.endsWith(".py") ? "pass" : markdown),
      }));
      return Response.json({ tree });
    }
    if (url === raw + "SKILL.md") return new Response(markdown);
    if (url === raw + "scripts/check.py") throw new Error("fetch failed");
    if (url === api + "/git/blobs/" + blob("pass")) return Response.json({ encoding: "base64", content: "cGFzcw==" });
    throw new Error("unexpected download " + url);
  } });
  for (const source of ["https://example.com/a/b", "file:///tmp", "https://name@github.com/team/repo"]) {
    await assert.rejects(academy.previewSkill("github", source), { code: "academy_skill_invalid" });
  }
  assert.equal(calls.length, 0);
  const options = await academy.previewSkill("github", "example/skills");
  assert.ok("choices" in options && options.choices);
  assert.equal(options.choices.length, 2);
  assert.equal(calls.length, 2);
  const url = options.choices[0].url;
  assert.equal(url, "https://github.com/example/skills/tree/" + sha + "/one");
  const preview = await academy.previewSkill("github", url);
  assert.ok("entry" in preview);
  assert.deepEqual(preview.files, ["SKILL.md", "scripts/check.py"]);
  const result = academy.installSkill({ sha256: preview.entry.sha256, confirmed: true, kind: "plugin" });
  assert.equal(result.kind, "skill");
  assert.equal(result.snapshot.installed[0].url, url);
  assert.equal(result.snapshot.resources.length, 0);
  assert.equal((await createAcademy({ dataDir }).snapshot()).installed[0].origin, "github");
});

test("invalid local skill metadata and linked directories fail before publishing", async (t) => {
  const dir = workspace(t);
  const academy = createAcademy({ dataDir: path.join(dir, "data") });
  const source = path.join(dir, "skill");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "SKILL.md"), "---\nname: broken\n---\nHello");
  await assert.rejects(academy.previewSkill("local", source), /description/);
  fs.writeFileSync(path.join(source, "SKILL.md"), markdown);
  fs.symlinkSync(dir, path.join(source, "linked"), "junction");
  await assert.rejects(academy.previewSkill("local", source), /链接/);
  assert.equal((await academy.snapshot()).installed.length, 0);
  assert.ok(MAIN_ONLY_METHODS.has("academy.skill.local") && !RENDERER_METHODS.has("academy.skill.local"));
  assert.ok(RENDERER_METHODS.has("academy.skill.github") && RENDERER_METHODS.has("academy.skill.install"));
});

test("only a confirmed preview publishes a service event and becomes available to hiring", async (t) => {
  const dir = fs.mkdtempSync(path.join(process.cwd(), "tmp-academy-import-"));
  const dataDir = path.join(dir, "data");
  const store = openStore({ dataDir });
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const academy = createAcademy({ dataDir, store: { syncRoleProjection: (roles) => store.syncRoleProjection(roles, "academy") } });
  const service = createService({ academy, store, hostInfo: { pid: 1, startedAt: "2026-12-15T00:00:00Z" } });
  const source = path.join(dir, "source");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source, "SKILL.md"), markdown);
  const preview = await service.handleEnvelope(createInvoke("p", "academy.skill.local", { directory: source }));
  assert.deepEqual(preview.events, []);
  assert.equal(preview.reply.ok, true);
  const { entry } = /** @type {{entry: {sha256: string}}} */ (preview.reply.payload);
  const installed = await service.handleEnvelope(createInvoke("i", "academy.skill.install", { confirmed: true, sha256: entry.sha256 }));
  assert.equal(installed.reply.ok, true);
  assert.deepEqual(installed.events.map((e) => e.payload), [{ reason: "academy.install" }]);
  const saved = await service.handleEnvelope(createInvoke("r", "academy.role.save", { key: "proofreader", name: "校对", resources: [entry] }));
  assert.equal(saved.reply.ok, true);
  const { reply } = await service.handleEnvelope(createInvoke("l", "role.list"));
  const { roles } = /** @type {{roles: {key: string}[]}} */ (reply.payload);
  assert.ok(roles.some((role) => role.key === "proofreader"));
});

test("local and GitHub scans isolate nested skills and confirm multiple independent previews", async t => {
  const dir = workspace(t);
  const root = path.join(dir,"source");
  const files = new Map([["SKILL.md",markdown],["doc.txt","data"],[".env","secret"],
    ["one/SKILL.md",markdown.replace("proofread","child")],["one/sub/SKILL.md","broken"]]);
  fs.mkdirSync(path.join(root,"one/sub"),{recursive:true});
  for (const [file,value] of files) fs.writeFileSync(path.join(root,file),value);
  const tree = [...files].map(([file,value])=>({path:file,type:"blob",mode:"100644",size:value.length,
    sha:createHash("sha1").update("blob "+value.length+"\0"+value).digest("hex")}));
  for (const origin of /** @type {const} */ (["github","local"])) {
    const academy = createAcademy({dataDir:path.join(dir,origin),fetch:async url=>String(url).includes("trees/") ?
      Response.json({tree}) : new Response(files.get(String(url).split(sha+"/")[1]))});
    const scan = await academy.previewSkill(origin,origin==="local"?root:"https://github.com/example/skills/tree/"+sha);
    assert.ok("choices" in scan && scan.choices);
    assert.deepEqual(scan.choices.map(c=>c.name),[".","one","one/sub"]);
    const [a,b,bad] = scan.choices;
    const parent = await academy.previewChoice(a.token);
    const child = await academy.previewChoice(b.token);
    await assert.rejects(academy.previewChoice(bad.token),/YAML/);
    assert.deepEqual(parent.files,["SKILL.md","doc.txt"]);
    assert.deepEqual(child.files,["SKILL.md"]);
    assert.equal((await academy.snapshot()).installed.length,0);
    academy.batches.submit({confirmed:true,installs:[parent.entry,child.entry]});
    await academy.batches.idle();
    assert.equal((await academy.snapshot()).installed.length,2);
  }
});

test("invalid attachments stay isolated and size limits apply per selected skill", async t=>{
  const root=workspace(t);
  const source=path.join(root,"source");
  for (const folder of ["large","ok"]) {
    fs.mkdirSync(path.join(source,folder),{recursive:true});
    fs.writeFileSync(path.join(source,folder,"SKILL.md"),markdown);
  }
  fs.writeFileSync(path.join(source,"large","data"),"");
  fs.truncateSync(path.join(source,"large","data"),17*1024*1024);
  const academy=createAcademy({dataDir:path.join(root,"data")});
  const scan=await academy.previewSkill("local",source);
  assert.ok("choices" in scan && scan.choices);
  await assert.rejects(academy.previewChoice(scan.choices.find(i=>i.name==="large")?.token),/16 MiB/);
  await assert.rejects(academy.previewChoice(source));
  assert.equal((await academy.previewChoice(scan.choices.find(i=>i.name==="ok")?.token)).entry.name,"proofread");
});

test("a pending import resumes with reviewed bytes even when the source was edited or removed",async t=>{
  const dir=workspace(t), dataDir=path.join(dir,"data"), source=path.join(dir,"source");
  fs.mkdirSync(source);
  fs.writeFileSync(path.join(source,"SKILL.md"),markdown);
  const first=createAcademy({dataDir});
  const preview=await first.previewSkill("local",source);
  assert.ok("entry" in preview);
  const job=first.batches.submit({confirmed:true,installs:[preview.entry]});
  first.batches.pause();
  await first.batches.idle();
  fs.writeFileSync(path.join(source,"SKILL.md"),"changed");
  const next=createAcademy({dataDir});
  assert.equal((await next.snapshot()).installed.length,0);
  next.batches.resume(job.id);
  await next.batches.idle();
  assert.equal((await next.snapshot()).installed[0].sha256,preview.entry.sha256);
});

test("manual v3 wins over a pending v1 to v2 change while a separate addition still succeeds",async t=>{
  const dir=workspace(t), source=path.join(dir,"source");
  const academy=createAcademy({dataDir:path.join(dir,"data")});
  fs.mkdirSync(source);
  /** @param {string} body */
  async function install(body){
    fs.writeFileSync(path.join(source,"SKILL.md"),body);
    const p=await academy.previewSkill("local",source);
    assert.ok("entry" in p);
    return academy.installSkill({...p.entry,confirmed:true});
  }
  const [a,b,c,d]=[await install(markdown),await install(markdown+"2"),await install(markdown+"3"),await install(markdown.replace("proofread","another"))];
  await academy.saveRole({key:"dev",name:"Dev",resources:[a]});
  const job=academy.batches.submit({confirmed:true,installs:[],targets:[{key:"dev",changes:[
    {slot:"skill:"+a.id,before:{ref:a},after:{ref:b}},{slot:"skill:"+d.id,before:null,after:{ref:d}}]}]});
  await academy.saveRole({key:"dev",resources:[c],tools:["read"]});
  await academy.batches.idle();
  const pin=academy.pinRole({key:"dev"});
  assert.deepEqual(pin.resources.map(r=>r.sha256),[d.sha256,c.sha256]);
  assert.deepEqual(pin.tools,["read"]);
  assert.match(academy.batches.detail(job.id).targets[0].changes[0].message,/冲突/);
});
