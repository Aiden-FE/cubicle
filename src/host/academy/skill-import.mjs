import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { parse } from "yaml";
import { appError } from "../../shared/apperror.mjs";
import { ARTIFACT_LIMIT, download, hash, identifier, parseJson, readArtifact, record, text } from "./catalog.mjs";
import { readInstalledEntry } from "./local-resources.mjs";

/** @typedef {ReturnType<import("./local-resources.mjs").createLocalAcademy>} LocalAcademy */
/** @typedef {{name: string, size: number, load: () => Promise<Buffer>}} FileSource */
/** @param {string} message */
const invalid = (message) => appError("academy_skill_invalid", message);
const ignored = /(?:^|\/)(?:\.git|node_modules|__pycache__|\.DS_Store|\.env(?:\..*)?)(?:\/|$)/i;
const tooLarge = () => invalid("技能包最多包含 2048 个文件，打包后不能超过 16 MiB。");

/** @param {unknown} source */
async function localFiles(source, single = false) {
  if (typeof source !== "string" || !path.isAbsolute(source)) throw invalid("请先选择技能文件夹。");
  const root = await fs.realpath(source);
  if (single && root !== source) throw invalid("所选目录已变更。");
  if (!single) {
    /** @type {{name:string,url:string}[]} */
    const choices = [];
    /** @param {string} dir @param {string} relative */
    async function scan(dir, relative) {
      const entries = await fs.readdir(dir,{withFileTypes:true});
      if (entries.some(e=>e.name==="SKILL.md" && e.isFile())) choices.push({name:relative || ".",url:dir});
      for (const item of entries) {
        if (!item.isDirectory() || item.isSymbolicLink() || ignored.test(item.name)) continue;
        const child = path.join(dir,item.name);
        if (await fs.realpath(child) === child) await scan(child, relative ? relative+"/"+item.name : item.name);
      }
    }
    await scan(root,"");
    if (choices.length !== 1) {
      if (!choices.length) throw invalid("没有找到 SKILL.md。");
      return {choices};
    }
    return collectLocal(choices[0].url);
  }
  return collectLocal(root);
}

/** @param {string} root */
async function collectLocal(root) {
  if (await fs.realpath(root) !== root) throw invalid("所选目录已变更。");
  /** @type {FileSource[]} */
  const files = [];
  const skill = await fs.lstat(path.join(root, "SKILL.md")).catch(() => null);
  if (!skill?.isFile()) throw invalid("请选择直接包含 SKILL.md 的文件夹。");
  /** @param {string} folder @param {string} prefix */
  async function visit(folder, prefix) {
    for (const item of await fs.readdir(folder, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (ignored.test(name)) continue;
      const file = path.join(folder, item.name);
      if (item.isSymbolicLink() || await fs.realpath(file) !== file) throw invalid("不支持链接文件：" + name);
      if (name.length > 220 || name.split("/").length > 20) throw invalid("文件路径过长：" + name);
      if (item.isDirectory()) {
        if (!(await fs.lstat(path.join(file,"SKILL.md")).catch(() => null))?.isFile()) await visit(file, name + "/");
      }
      else if (item.isFile()) {
        if (files.length >= 2048) throw tooLarge();
        files.push({ name, size: (await fs.stat(file)).size, load: async () => {
          if (await fs.realpath(file) !== file) throw invalid("不支持链接文件：" + name);
          return fs.readFile(file);
        } });
      } else throw invalid("不支持特殊文件：" + name);
    }
  }
  await visit(root, "");
  return { url: root, files };
}

/** @param {unknown} source */
function githubSource(source) {
  const value = text(source, 2048)?.trim() ?? "";
  const url = URL.parse(/^[\w.-]+\/[\w.-]+$/.test(value) ? "https://github.com/" + value : value);
  const error = invalid("请输入公开 GitHub 仓库、目录或 SKILL.md 链接，也可以填写 owner/repo。");
  if (!url || url.protocol !== "https:" || url.username || url.password || url.port
    || !["github.com", "raw.githubusercontent.com"].includes(url.hostname)) throw error;
  let parts;
  try { parts = url.pathname.slice(1).replace(/\/$/, "").split("/").map(decodeURIComponent); }
  catch { throw error; }
  const [owner, repo, ...tail] = parts;
  if (!owner || !repo || !/^[\w-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)
    || parts.some((part) => !part || part === "." || part === ".." || /[\\/\0]/.test(part))) throw error;
  if (url.hostname === "github.com" && tail.length) {
    if (!["tree", "blob"].includes(tail.shift() ?? "") || !tail.length) throw error;
  }
  const ref = tail.shift() ?? "HEAD";
  if (tail.at(-1) === "SKILL.md") tail.pop();
  return { repo: owner + "/" + repo.replace(/\.git$/, ""), ref, prefix: tail.length ? tail.join("/") + "/" : "" };
}

/** @param {string} file */
const encodePath = (file) => file.split("/").map(encodeURIComponent).join("/");

/** @param {typeof fetch} fetcher @param {unknown} source */
async function githubFiles(fetcher, source, single = false) {
  const { repo, ref, prefix } = githubSource(source);
  const api = "https://api.github.com/repos/" + repo;
  /** @param {string} route */
  async function json(route) {
    return parseJson(await download(fetcher, api + route, ARTIFACT_LIMIT), "academy_skill_invalid");
  }
  let sha = ref;
  if (!/^[a-f0-9]{40}$/.test(sha)) {
    const commits = await json("/commits?per_page=1&sha=" + encodeURIComponent(ref));
    const commit = Array.isArray(commits) && record(commits[0]);
    if (!commit || typeof commit.sha !== "string" || !/^[a-f0-9]{40}$/.test(commit.sha)) throw invalid("无法解析 GitHub 提交。");
    sha = commit.sha;
  }
  const tree = record(await json("/git/trees/" + sha + "?recursive=1"));
  if (!Array.isArray(tree?.tree) || tree.truncated) throw invalid("仓库目录不完整，请下载后从本地文件夹导入。");
  const items = tree.tree.map(record).filter((item) => typeof item?.path === "string" && item.path.startsWith(prefix));
  const folders = items.flatMap((item) => {
    const file = String(item?.path);
    return /(^|\/)SKILL\.md$/.test(file) && !ignored.test(file) ? [file.slice(0, -8)] : [];
  });
  if (!folders.length) throw invalid("没有找到 SKILL.md，请检查仓库和目录。");
  const base = "https://github.com/" + repo + "/tree/" + sha;
  if (single && !folders.includes(prefix)) throw invalid("所选技能已变更。");
  if (folders.length > 1 && !single) {
    return { choices: folders.map((dir) => ({ name: dir.slice(prefix.length, -1) || ".", url: base + (dir ? "/" + encodePath(dir.slice(0, -1)) : "") })) };
  }
  const dir = folders.includes(prefix) ? prefix : folders[0];
  const nested = folders.filter((other) => other !== dir && other.startsWith(dir));
  /** @type {FileSource[]} */
  const files = [];
  for (const item of items) {
    const file = String(item?.path);
    if (!file.startsWith(dir) || item?.type === "tree" || nested.some((other) => file.startsWith(other))) continue;
    const name = file.slice(dir.length);
    if (ignored.test(name)) continue;
    if (item?.type !== "blob" || !["100644", "100755"].includes(String(item.mode)) ||
      typeof item.size !== "number" || !Number.isSafeInteger(item.size) || item.size < 0 ||
      file.split("/").some((part) => !part || part === "." || part === "..")) throw invalid("不支持链接或特殊文件：" + name);
    const raw = "https://raw.githubusercontent.com/" + repo + "/" + sha + "/" + encodePath(file);
    const size = item.size;
    const blob = item.sha;
    if (typeof blob !== "string" || !/^[a-f0-9]{40}$/.test(blob)) throw invalid("无法核对 Git 文件：" + name);
    files.push({ name, size, async load() {
      let bytes;
      try {
        bytes = await download(fetcher, raw, size);
      } catch (error) {
        // Some networks allow the GitHub API but reset connections to Raw.
        const response = record(await json("/git/blobs/" + blob));
        if (response?.encoding !== "base64" || typeof response.content !== "string") throw error;
        bytes = Buffer.from(response.content, "base64");
      }
      const actual = createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
      if (actual !== blob) throw invalid("文件与 GitHub 提交不符：" + name);
      return bytes;
    } });
  }
  return { url: base + (dir ? "/" + encodePath(dir.slice(0, -1)) : ""), files };
}

/** @param {string} markdown */
function metadata(markdown) {
  const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  if (!match || match[1].length > 65536) throw invalid("SKILL.md 开头需要用 --- 包围的 YAML 说明。");
  let data;
  try { data = record(parse(match[1], { maxAliasCount: 0 })); }
  catch { throw invalid("SKILL.md 的 YAML 格式无效。"); }
  const name = text(data?.name, 120)?.trim();
  const description = text(data?.description, 2000)?.trim();
  if (!name || !description || /[\r\n]/.test(name)) throw invalid("SKILL.md 需要填写 name 和 description。");
  const id = identifier("import-" + name.toLowerCase()) ?? "import-" + hash(name).slice(0, 16);
  return { id, name, description };
}

/** @param {LocalAcademy} local @param {typeof fetch} fetcher */
export function createSkillImporter(local, fetcher) {
  /** @type {Map<string, {entry:import("./catalog.mjs").CatalogEntry, bytes:Buffer}>} */
  const pending = new Map();
  /** @type {Map<string, {origin:"local"|"github", url:string}>} */
  const candidates = new Map();
  let request = 0;

  /** @param {"github" | "local"} origin @param {unknown} source */
  async function previewSkill(origin, source) {
    ++request;
    pending.clear();
    candidates.clear();
    const result = origin === "local" ? await localFiles(source) : await githubFiles(fetcher, source);
    if ("choices" in result && result.choices) return { choices:result.choices.map(({name,url})=>{
      const token=randomUUID();
      candidates.set(token,{origin,url});
      return {name,url,token};
    }) };
    if (!("files" in result) || !result.files) throw invalid("请重新扫描目录。");
    return prepare(origin,result);
  }

  /** @param {unknown} token */
  async function previewChoice(token) {
    const candidate = typeof token === "string" && candidates.get(token);
    if (!candidate) throw invalid("请重新扫描目录。");
    const {origin,url} = candidate;
    const result = origin === "local" ? await collectLocal(url) : await githubFiles(fetcher,url,true);
    if (!result.files) throw invalid("请重新扫描目录。");
    return prepare(origin,result);
  }

  /** @param {"local"|"github"} origin @param {{files:FileSource[],url:string}} result */
  async function prepare(origin,result) {
    const currentRequest = request;
    const { files, url } = result;
    if (files.length > 2048 || files.reduce((sum, file) => sum + file.size, 0) > ARTIFACT_LIMIT) throw tooLarge();
    files.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    /** @type {Record<string, string>} */
    const contents = Object.create(null);
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    for (let index = 0; index < files.length; index += 6) {
      if (currentRequest !== request) throw invalid("已切换预览，请重新选择技能。");
      const batch = files.slice(index, index + 6);
      const buffers = await Promise.all(batch.map((file) => file.load()));
      batch.forEach(({ name, size }, i) => {
        if (buffers[i].length !== size) throw invalid("文件内容已改变，请重新预览：" + name);
        // Keep attachment bytes intact, including images and office templates.
        try { contents[name] = name === "SKILL.md" ? decoder.decode(buffers[i]) : buffers[i].toString("base64"); }
        catch { throw invalid("SKILL.md 需要使用 UTF-8 编码。"); }
      });
    }
    const markdown = contents["SKILL.md"];
    if (!markdown?.trim()) throw invalid("缺少有效的 SKILL.md 文件。");
    const { id, name, description } = metadata(markdown);
    const previous = local.list().filter((item) => item.origin && item.id === id);
    let patch = Math.max(1, ...previous.map((item) => Number(item.version.split(".")[2])));
    // Local revisions are immutable. Re-importing the latest snapshot is idempotent.
    for (;;) {
      const version = "0.0." + patch;
      const bytes = Buffer.from(JSON.stringify({ schemaVersion: 1, kind: "skill", id, version, url, files: contents }));
      if (bytes.length > ARTIFACT_LIMIT) throw tooLarge();
      const entry = readInstalledEntry({ kind: "skill", id, version, name, description, url, origin, sha256: hash(bytes) });
      const current = local.entryAt(entry);
      if (current && current.sha256 !== entry.sha256) { patch++; continue; }
      readArtifact(bytes, entry);
      if (currentRequest !== request) throw invalid("已切换预览，请重新选择技能。");
      if ([...pending.values()].some(p=>p.entry.id===id && p.entry.version===version && p.entry.sha256!==entry.sha256)) {
        patch++; continue;
      }
      pending.set(entry.sha256,{bytes,entry});
      // The packaged bytes stay in AgentHost. Bound the text sent across IPC.
      const limit = 64 * 1024;
      return {
        entry, markdown: markdown.slice(0, limit), truncated: markdown.length > limit,
        files: files.map((file) => file.name), installed: Boolean(current),
      };
    }
  }

  /** @param {unknown} payload */
  function installSkill(payload) {
    const body = record(payload);
    const preview = typeof body?.sha256 === "string" && pending.get(body.sha256);
    if (body?.confirmed !== true || !preview) {
      throw appError("academy_resource_unconfirmed", "请重新预览并确认要安装的技能。");
    }
    const { entry, bytes } = preview;
    const installed = local.publish(entry, bytes, readArtifact(bytes, entry));
    pending.delete(entry.sha256);
    return installed;
  }
  return { previewSkill, previewChoice, installSkill,
    /** @param {import("./catalog.mjs").ResourceRef} ref */
    stage(ref) {
      const preview=pending.get(ref.sha256);
      if(!preview || local.refKey(preview.entry)!==local.refKey(ref)) return;
      local.writeState("batch-"+ref.sha256+".json",{entry:preview.entry,content:preview.bytes.toString("base64")});
      pending.delete(ref.sha256);
    },
    /** @param {import("./catalog.mjs").ResourceRef} ref */
    publishStaged(ref) {
      const stored=record(local.stateFile("batch-"+ref.sha256+".json",2*ARTIFACT_LIMIT));
      if (!stored) return;
      const entry=readInstalledEntry(stored.entry);
      const bytes=Buffer.from(String(stored.content),"base64");
      if(local.refKey(entry)!==local.refKey(ref)||hash(bytes)!==ref.sha256)throw invalid("暂存内容校验失败，请重新预览。");
      return local.publish(entry,bytes,readArtifact(bytes,entry));
    }
  };

}
