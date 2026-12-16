import fs from "node:fs";
import path from "node:path";

import { appError } from "../../shared/apperror.mjs";
import { ARTIFACT_LIMIT, hash, identifier, parseJson, readArtifact, readCatalogEntry, readRef, record, resourceKey, text } from "./catalog.mjs";

const renameDelay = new Int32Array(new SharedArrayBuffer(4));

/** @param {string} source @param {string} target */
function renameAcademyFile(source, target) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(source, target); return; }
    catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code;
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY") || attempt >= 4) throw error;
      // A scanner may hold the newly written files open briefly on Windows.
      Atomics.wait(renameDelay, 0, 0, 15 * (attempt + 1));
    }
  }
}

/** @typedef {import('./catalog.mjs').CatalogEntry} CatalogEntry */
/** @typedef {import('./catalog.mjs').ResourceRef} ResourceRef */
/** @typedef {import('./catalog.mjs').Artifact} Artifact */

/** @param {unknown} value @returns {CatalogEntry} */
export function readInstalledEntry(value) {
  const raw = record(value);
  if (!raw || raw.origin === undefined) return readCatalogEntry(value);
  const ref = readRef(raw);
  const name = text(raw.name, 120)?.trim();
  const description = text(raw.description, 2000)?.trim();
  const url = text(raw.url, 4096);
  const origin = raw.origin;
  const credentialScope = ref.kind === "mcp" && typeof raw.credentialScope === "string" && /^[a-f0-9]{32}$/.test(raw.credentialScope)
    ? raw.credentialScope : undefined;
  if (ref.kind === "mcp" && origin === "manual" && url === "cubicle:mcp" && name && description !== undefined) {
    return { ...ref, name, description, url, origin, ...(credentialScope ? { credentialScope } : {}) };
  }
  if ((ref.kind === "skill" || ref.kind === "mcp") && origin === "package" && url === "cubicle:role-package" && name && description !== undefined) {
    return { ...ref, name, description, url, origin, ...(credentialScope ? { credentialScope } : {}) };
  }
  if (ref.kind !== "skill" || !ref.id.startsWith("import-") || !name || !description || !url
    || !(origin === "github" && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[a-f0-9]{40}(?:\/|$)/.test(url)
      || origin === "local" && path.isAbsolute(url))) {
    throw appError("academy_storage_invalid", "第三方技能来源或说明无效");
  }
  return { ...ref, name, description, url, origin };
}

/** @param {string} directory */
function checkedDirectory(directory) {
  const info = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || info.isSymbolicLink() || !samePath(fs.realpathSync(directory), directory)) {
    throw appError("academy_storage_invalid", `学院目录无效：${path.basename(directory)}`);
  }
  return true;
}

/** @param {string} a @param {string} b */
function samePath(a, b) {
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** @param {string} directory */
function ensureDirectory(directory) {
  if (!checkedDirectory(directory)) fs.mkdirSync(directory, { mode: 0o700 });
  return directory;
}

/** @param {string} file @param {number} limit */
function optionalFile(file, limit) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info) return null;
  if (!info.isFile() || info.isSymbolicLink() || info.size > limit || !samePath(fs.realpathSync(file), file)) {
    throw appError("academy_storage_invalid", `学院文件无效：${path.basename(file)}`);
  }
  return fs.readFileSync(file);
}

/** @param {string} dir @param {Record<string, string | Buffer>} files */
function verifyPayload(dir, files) {
  const expected = new Set(Object.keys(files));
  const folders = new Set();
  for (const file of expected) {
    for (let index = file.indexOf("/"); index >= 0; index = file.indexOf("/", index + 1)) {
      folders.add(file.slice(0, index));
    }
  }
  /** @param {string} folder @param {string} prefix */
  function visit(folder, prefix) {
    if (!checkedDirectory(folder)) throw appError("academy_storage_invalid", "资源缺少本地文件目录");
    for (const item of fs.readdirSync(folder, { withFileTypes: true })) {
      const key = `${prefix}${item.name}`;
      const location = path.join(folder, item.name);
      if (item.isDirectory() && folders.has(key)) {
        visit(location, `${key}/`);
        continue;
      }
      if (!item.isFile() || !expected.delete(key)) throw appError("academy_storage_invalid", `资源含清单外文件：${key}`);
      const value = files[key];
      const expectedBytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
      const actual = optionalFile(location, expectedBytes.length);
      if (!actual?.equals(expectedBytes)) throw appError("academy_storage_invalid", `已安装资源的内容有变动：${key}`);
    }
  }
  visit(dir, "");
  if (expected.size > 0) throw appError("academy_storage_invalid", "已安装资源缺少文件");
}

/** @param {string} dataDir */
export function createLocalAcademy(dataDir) {
  fs.mkdirSync(path.resolve(dataDir), { recursive: true, mode: 0o700 });
  const root = ensureDirectory(path.join(fs.realpathSync(path.resolve(dataDir)), "academy"));
  const installedRoot = ensureDirectory(path.join(root, "installed"));

  /** @param {string} name @param {number} limit */
  function stateFile(name, limit) {
    const raw = optionalFile(path.join(root, name), limit);
    return raw === null ? null : parseJson(raw, "academy_storage_invalid");
  }

  /** @param {string} name @param {unknown} value */
  function writeState(name, value) {
    const stage = fs.mkdtempSync(path.join(root, ".state-"));
    try {
      const staged = path.join(stage, name);
      fs.writeFileSync(staged, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
      renameAcademyFile(staged, path.join(root, name));
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  /** @param {Pick<ResourceRef, 'kind' | 'id' | 'version'>} ref */
  function location(ref) {
    return path.join(installedRoot, ref.kind, ref.id, ref.version);
  }

  /** @param {Pick<ResourceRef, 'kind' | 'id' | 'version'>} ref */
  function entryAt(ref) {
    const dir = location(ref);
    if (!checkedDirectory(path.join(installedRoot, ref.kind))
      || !checkedDirectory(path.dirname(dir)) || !checkedDirectory(dir)) return null;
    const entryDocument = optionalFile(path.join(dir, "entry.json"), 64 * 1024);
    const entry = readInstalledEntry(entryDocument === null ? null : parseJson(entryDocument, "academy_storage_invalid"));
    if (entry.kind !== ref.kind || entry.id !== ref.id || entry.version !== ref.version) {
      throw appError("academy_storage_invalid", "已安装资源信息与本地路径不匹配");
    }
    return entry;
  }

  /** @param {ResourceRef} ref */
  function requireEntry(ref) {
    const entry = entryAt(ref);
    if (!entry) throw appError("academy_resource_unavailable", `学院资源尚未安装：${resourceKey(ref)}`);
    if (entry.sha256 !== ref.sha256) throw appError("academy_version_conflict", `已安装资源的版本哈希不符：${resourceKey(ref)}`);
    return entry;
  }

  /** @param {ResourceRef} ref @param {boolean} [verifyFiles] */
  function read(ref, verifyFiles = false) {
    const entry = requireEntry(ref);
    const dir = location(ref);
    const raw = optionalFile(path.join(dir, "artifact.json"), ARTIFACT_LIMIT);
    if (!raw || hash(raw) !== ref.sha256) throw appError("academy_hash_mismatch", `本地学院资源校验失败：${resourceKey(ref)}`);
    const artifact = readArtifact(raw, entry);
    const filesDir = path.join(dir, "files");
    if (verifyFiles && (artifact.kind === "plugin" || artifact.kind === "skill")) verifyPayload(filesDir, artifact.files);
    return { entry, artifact, filesDir };
  }

  /** @param {CatalogEntry} entry @param {Buffer} data @param {Artifact} artifact */
  function publish(entry, data, artifact) {
    const dir = location(entry);
    ensureDirectory(path.join(installedRoot, entry.kind));
    ensureDirectory(path.dirname(dir));
    if (entryAt(entry)) return read(entry, true).entry;
    const stage = fs.mkdtempSync(path.join(path.dirname(dir), ".install-"));
    try {
      fs.writeFileSync(path.join(stage, "entry.json"), JSON.stringify(entry), { mode: 0o600, flag: "wx" });
      fs.writeFileSync(path.join(stage, "artifact.json"), data, { mode: 0o600, flag: "wx" });
      if (artifact.kind === "skill" || artifact.kind === "plugin") {
        for (const [name, contents] of Object.entries(artifact.files)) {
          const file = path.join(stage, "files", ...name.split("/"));
          fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
          fs.writeFileSync(file, contents, { mode: 0o600, flag: "wx" });
        }
      }
      // A release becomes visible as a single complete directory.
      renameAcademyFile(stage, dir);
      return entry;
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }

  function list() {
    /** @type {CatalogEntry[]} */
    const entries = [];
    for (const kind of /** @type {const} */ (["skill", "mcp", "plugin", "role"])) {
      const folder = path.join(installedRoot, kind);
      if (!checkedDirectory(folder)) continue;
      for (const id of fs.readdirSync(folder).filter(identifier)) {
        const idDir = path.join(folder, id);
        if (!checkedDirectory(idDir)) continue;
        for (const version of fs.readdirSync(idDir).filter((name) => /^\d+\.\d+\.\d+$/.test(name))) {
          try {
            const entry = entryAt({ kind, id, version });
            if (entry) entries.push(entry);
          } catch {
            // Stale or damaged installs fail on exact read and do not appear as choices.
          }
        }
      }
    }
    return entries.sort((a, b) => resourceKey(a).localeCompare(resourceKey(b)));
  }

  /** @param {ResourceRef} ref */
  function remove(ref) {
    requireEntry(ref);
    const dir = location(ref);
    const trash = fs.mkdtempSync(path.join(path.dirname(dir), ".removed-"));
    try {
      renameAcademyFile(dir, path.join(trash, "resource"));
    } finally {
      fs.rmSync(trash, { recursive: true, force: true, maxRetries: 4 });
    }
  }

  const archivedKeys = () => new Set(/** @type {string[]} */ (stateFile("archives.json", 4 * 1024 * 1024) ?? []));
  /** @param {ResourceRef} ref */
  const refKey = (ref) => `${resourceKey(ref)}:${ref.sha256}`;
  /** @param {ResourceRef} ref @param {boolean} archived */
  function setArchived(ref, archived) {
    const archives = archivedKeys();
    if (archived) archives.add(refKey(ref)); else archives.delete(refKey(ref));
    if (Buffer.byteLength(JSON.stringify([...archives])) >= 4 * 1024 * 1024) throw appError("academy_storage_invalid", "归档记录已达存储上限。");
    writeState("archives.json", [...archives]);
  }

  /** @param {string} sha */
  function discardPreview(sha) {
    if (/^[0-9a-f]{64}$/.test(sha)) fs.rmSync(path.join(root,"batch-"+sha+".json"),{force:true});
  }

  /** @param {string} id */
  function discardBatch(id) {
    if (/^[0-9a-f-]{36}$/.test(id)) fs.rmSync(path.join(root,"job-"+id+".json"),{force:true});
  }
  return { stateFile, writeState, discardBatch, discardPreview, entryAt, requireEntry, read, publish, list, remove, setArchived,
    archivedKeys, refKey, isArchived: (/** @type {ResourceRef} */ ref) => archivedKeys().has(refKey(ref)) };
}
