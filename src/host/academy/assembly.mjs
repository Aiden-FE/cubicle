/**
 * 票 a02 — resource assembly: the role's skills + MCP land in ONE employee's
 * own engine root, so roles never see each other.
 *
 * The assembled set is NOT recomputed here: `neo materialize --json` (the
 * vendored CLI, vendor/README.md) computes it through Neo's single render
 * path, and this module mirrors the result into the employee's engine root as
 * LINKS (Windows junction / POSIX symlink — same strategy as neo's link
 * port):
 *
 *   <dataDir>/engines/<engine>/employee-<id>/agent/
 *     neo-materialized/        the `neo materialize --out` product (machine-local;
 *                              exported with --no-auth --agent-models: no
 *                              credentials, no neo model config — never in git)
 *     skills/<name>            junction/symlink → the role skill content
 *     academy-mcp.json         canonical MCP in env:VAR REFERENCE shape (票 a04)
 *     mcp.json / config.toml   adapters resolve the refs at open into the
 *                              employee's engine config — machine-local files
 *                              that DO carry resolved values (0600 on POSIX)
 *
 * Timing: assembly runs per dispatch, right before an engine session opens
 * (run-manager calls `assemble`), so every run reflects the academy's current
 * state; the returned fingerprint retires a live engine session when the
 * assembled set changed (skill content hash included).
 *
 * For an explicit employee selection, filter Neo's inherited set and add
 * separately verified library picks. Presets can use those picks directly.
 */
import fs from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

import { appError } from "../../shared/apperror.mjs";
import { enginePaths } from "../engine/paths.mjs";
import { readDomainSkill, unavailableSkill } from "./employee-skills.mjs";
import { removeLinkOnly } from "./link-safe-remove.mjs";
import { NAME_PATTERN, parseResourceKey } from "./skill-files.mjs";
import { runMaterialize } from "./neo-cli.mjs";
import { readRoleMcpServers } from "./neo-mcp.mjs";
import { resolveNeoHome } from "./neo-roles.mjs";

/**
 * @typedef {object} AssemblyOutcome
 * @property {string} fingerprint            changes when the assembled set changes (drives live-session retire)
 * @property {string} roleKey
 * @property {string} [rolePersona]            Neo role/default text ready for the engine to append
 * @property {{ name: string, hash: string, source: string }[]} skills
 * @property {{ name: string, transport: string }[]} mcp         rendered servers (names only here)
 *
 * @typedef {import("./neo-cli.mjs").MaterializeManifest} MaterializeManifest
 */

/**
 * Directory link, neo link-port semantics: junction on Windows (absolute
 * target, no privileges), symlink on POSIX. lstat sees a link; unlink removes
 * only the reparse point, never the target's content.
 *
 * @param {string} target @param {string} linkPath
 */
async function linkDir(target, linkPath) {
  await fs.symlink(target, linkPath, process.platform === "win32" ? "junction" : "dir");
}

/**
 * Remove a link itself (junction/symlink). Never recurses, never touches the
 * target. Mirrors neo nodeLinkPort.unlink (older Windows junctions need rmdir).
 *
 * a04 hardening: on this machine a junction CREATED INSIDE ELECTRON carries
 * `\??\Global\` reparse data and node's lstat/readlink report it as a plain
 * directory (EINVAL on readlink). fs.rmdir on such a link FOLLOWS it and would
 * delete the TARGET — never use it here. The link-safe door (.NET
 * Directory.Delete via powershell) removes only
 * the junction itself, which is the safe last door for links node can't see.
 *
 * @param {string} linkPath
 */
async function unlinkOnly(linkPath) {
  try {
    await fs.unlink(linkPath);
    return;
  } catch (err) {
    const code = /** @type {NodeJS.ErrnoException} */ (err).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EISDIR")) {
      const stat = await fs.lstat(linkPath).catch(() => null);
      if (stat?.isSymbolicLink() === true) {
        // node-visible junction: rmdir removes only the reparse link.
        await fs.rmdir(linkPath);
        return;
      }
      // Alias-safe identity, same rule as resolveFirstHop (no ps spawn here):
      // real dir ⇔ realpath is a direct child of the canonical parent.
      const real = await fs.realpath(linkPath).catch(() => null);
      if (real !== null) {
        const realParent = path.resolve(path.dirname(real));
        const canonParent = await fs.realpath(path.dirname(linkPath)).catch(() => null);
        const inOwnParent = canonParent !== null && sameDir(realParent, canonParent);
        if (!inOwnParent) {
          // junction invisible to node: the shared link-safe door
          // (classify + rename-aside — plain fs.rmdir would FOLLOW it).
          await removeLinkOnly(linkPath);
          return;
        }
      } else if (await existsInDir(linkPath)) {
        // phantom dangling reparse (lstat lied): link-safe door handles it.
        await removeLinkOnly(linkPath);
        return;
      }
    }
    throw err;
  }
}

/**
 * Resolve a link's first hop. readlink is the primary door; on Windows it is
 * complemented by realpath, which also sees through junctions node's lstat
 * cannot identify (electron-created `\??\Global\` reparse data, see unlinkOnly).
 *
 * @param {string} p
 * @returns {Promise<string | null>} resolved target, null when p is not a link
 */
async function resolveFirstHop(p) {
  try {
    const raw = await fs.readlink(p);
    return path.resolve(path.dirname(p), raw);
  } catch {
    // not readable as a link — try the realpath door
  }
  if (process.platform === "win32") {
    // No PowerShell probe here: this runs on the DISPATCH hot path inside
    // utilityProcess, and spawning ps per slot costs seconds (and PS cannot
    // read electron-created junctions anyway — they report GONE).
    // Alias-safe identity: a REAL directory's realpath is a DIRECT CHILD of
    // its canonical parent — dirname(realpath(p)) === realpath(dirname(p)) —
    // which survives 8.3 short aliases on every component (GH-runner TEMP).
    // A link's realpath resolves OUTSIDE that parent (junctions here always
    // point into the library tree, never to a same-directory sibling; a
    // same-parent target would be misjudged as a real dir — a SAFE reject,
    // never a data eat).
    const real = await fs.realpath(p).catch(() => null);
    if (real !== null) {
      const realParent = path.resolve(path.dirname(real));
      const canonParent = await fs.realpath(path.dirname(p)).catch(() => null);
      if (canonParent !== null && sameDir(realParent, canonParent)) return null; // real dir in own parent
      return path.resolve(real); // link: first hop is the resolved position
    }
    if (await existsInDir(p)) {
      // phantom dangling reparse: sentinel forces relink (never eats data).
      return `${path.resolve(p)}\u0000dangling`;
    }
  }
  return null;
}

/** case-insensitive dir identity (win32) @param {string} a @param {string} b */
function sameDir(a, b) {
  return a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();
}

/** readdir visibility (lstat lies on phantom reparse points). @param {string} p */
async function existsInDir(p) {
  const entries = await fs.readdir(path.dirname(p)).catch(() => null);
  return entries !== null && entries.includes(path.basename(p));
}

/**
 * @param {object} options
 * @param {string} options.dataDir app data root (engine roots hang under it)
 * @param {string} options.nodeBinary executable for the vendored CLI child (see neo-cli.mjs)
 * @param {string} options.cliEntry path of vendor/neo/bin/neo.js
 * @param {Record<string, string | undefined>} [options.env] full child env (NEO_HOME override + env:VAR secrets); the app passes process.env, tests pass a fixture env
 */
export function createAcademyAssembler({ dataDir, nodeBinary, cliEntry, env = process.env }) {
  /**
   * @param {{ employee: any, engine: string }} input
   * @returns {Promise<AssemblyOutcome | null>} null when no Academy resources apply
   */
  async function assemble({ employee, engine }) {
    const roleRow = employee?.role;
    /** @type {import("../employee-config.mjs").EmployeeCapabilities | undefined} */
    const selection = employee?.roleSnapshot?.capabilities;
    const isNeo = roleRow?.source === "neo";
    if (!isNeo && selection === undefined) return null;
    if (!roleRow) throw appError("academy_assembly_no_role", "员工的角色已不可用，无法装配");
    const roleKey = String(employee?.roleSnapshot?.roleKey ?? "");
    if (!NAME_PATTERN.test(roleKey)) {
      throw appError("academy_assembly_no_role", `员工 ${employee?.id ?? "?"} 的角色快照没有有效的 roleKey，无法装配`);
    }

    const neoHome = resolveNeoHome({ env });
    const { agentDir } = enginePaths(dataDir, engine, Number(employee.id));
    await fs.mkdir(agentDir, { recursive: true });
    const outDir = path.join(agentDir, "neo-materialized");

    // 1) ask Neo (the single rule owner) for the role×agent resource root.
    //    Vendored pin b0767f9 (Neo ticket 05) makes materialize's own swap-out
    //    link-safe: it detects electron-invisible junctions by realpath and only
    //    removes the link, never the academy content. The a04 pre-clear workaround
    //    is therefore gone — re-pinning BELOW b0767f9 resurrects N5 (repeat
    //    export eats skill content).
    const manifest = isNeo ? await runMaterialize({
      nodeBinary,
      cliEntry,
      role: roleKey,
      agent: engine,
      out: outDir,
      env: { ...env },
    }) : null;
    const materialized = manifest?.skills ?? [];
    /** @type {(MaterializeManifest["skills"][number] & {target?: string})[]} */
    const skillSet = selection ? await selectSkills(neoHome, selection, materialized) : materialized;

    const requestedMcp = selection ? new Set(selection.mcpServers) : undefined;
    const mcpEnabled = env.CUBICLE_ACADEMY_MCP !== "0";
    const rawServers = manifest && mcpEnabled && requestedMcp?.size !== 0
      ? await readRoleMcpServers(neoHome, roleKey, { selected: requestedMcp })
      : {};
    const allEnvRefs = manifest?.mcp.envRefs ?? {};
    const envRefs = requestedMcp ? Object.fromEntries(Object.entries(allEnvRefs).filter(([name]) => requestedMcp.has(name))) : allEnvRefs;
    if (mcpEnabled) {
      for (const name of requestedMcp ?? []) {
        if (!Object.hasOwn(rawServers, name)) {
          throw appError("academy_resource_unavailable", `MCP「${name}」已不可用，请重新选择`);
        }
      }
      if (manifest) crossCheckEnvRefs(roleKey, rawServers, envRefs);
    }

    // 2) mirror the skill set into this employee's skills dir as links.
    const skillsRoot = path.join(agentDir, "skills");
    await fs.mkdir(skillsRoot, { recursive: true });
    for (const skill of skillSet) {
      const slot = path.join(skillsRoot, skill.name);
      const staged = path.join(outDir, "skills", skill.name);
      // Neo's staged entry is already a link. Direct library picks have a
      // verified target and bypass the staging tree.
      const target = skill.target ?? (await resolveFirstHop(staged)) ?? staged;
      const info = await fs.lstat(slot).catch(() => null);
      if (info === null) {
        await linkDir(target, slot);
        continue;
      }
      if (info.isSymbolicLink()) {
        const current = path.resolve(path.dirname(slot), await fs.readlink(slot));
        if (current !== target) {
          await unlinkOnly(slot);
          await linkDir(target, slot);
        }
        continue;
      }
      // lstat says "real directory". That is either the user's data (refuse)
      // or OUR OWN electron-created junction that this machine's node cannot
      // identify through stat/readlink (a04 field finding). realpath tells
      // them apart: it still sees through the junction to the content dir.
      const current = await resolveFirstHop(slot);
      if (current === null) {
        // A real directory where a link belongs: never silently destroy it.
        throw appError(
          "academy_slot_not_link",
          `${slot} 是一个真实目录而不是链接；为避免吞掉数据，装配中止（请手工移除后重试）`,
        );
      }
      if (current !== target) {
        await unlinkOnly(slot);
        await linkDir(target, slot);
      }
    }
    // Skills the role dropped: unlink the employee slot (dangling/copy-free —
    // no stale content survives a role-side deletion).
    const desired = new Set(skillSet.map((skill) => skill.name));
    for (const entry of await fs.readdir(skillsRoot, { withFileTypes: true })) {
      if (desired.has(entry.name)) continue;
      const slot = path.join(skillsRoot, entry.name);
      const info = await fs.lstat(slot);
      if (info.isSymbolicLink() || (await resolveFirstHop(slot)) !== null) {
        await unlinkOnly(slot);
      } else if (selection) {
        // The engines discover this directory recursively. An unmanaged entry
        // could inject an unselected skill, so fail instead of deleting it.
        throw appError("academy_slot_not_link", `${slot} 不是学院技能链接，请移出技能目录后重试`);
      }
    }

    // 3) MCP wiring (票 a04 contract, vendored pin 894e5bf):
    //    the manifest lists `mcp.envRefs` (server → key → variable NAME, no
    //    values), and the export no longer requires those variables to exist
    //    (the old T2 hard-fail is gone at this pin). Cubicle keeps only
    //    REFERENCES on disk (academy-mcp.json holds `env:VAR` shapes; assembly
    //    writes no values), and the engine adapters resolve them at engine open
    //    — pi mirrors values into <agentDir>/mcp.json, codex into config.toml
    //    (both machine-local, 0600 on POSIX), dsh keeps them in memory
    //    (session/new). Missing values fail there, readably, before the model
    //    is asked anything. The literal-secret gate stays on
    //    the mcp.yaml reader (readRoleMcpServers). Emergency opt-out that
    //    behaves exactly like "no academy MCP": CUBICLE_ACADEMY_MCP=0.
    const canonPath = path.join(agentDir, "academy-mcp.json");
    const piMcpPath = path.join(agentDir, "mcp.json");
    const serverNames = Object.keys(rawServers).sort();
    if (serverNames.length > 0) {
      await fs.writeFile(
        canonPath,
        `${JSON.stringify(
          { version: 2, roleKey, manifestHash: manifest?.hash, envRefs, servers: rawServers },
          null,
          2,
        )}\n`,
        "utf8",
      );
    } else {
      await fs.rm(canonPath, { force: true });
      // stale pi render from an older assembly (engine adapters also clear it
      // at open; clearing here keeps the file layer honest between runs)
      await fs.rm(piMcpPath, { force: true });
    }

    // Fingerprint: everything a live engine session would need to re-open for.
    // The manifest hash covers skill content; MCP rides as name/transport +
    // command shape (secret VALUES never enter the fingerprint). The Role
    // prompt is NOT covered by the manifest hash (0.2.10 实测: AGENTS.md 从 A
    // 改到 B,hash 不变), yet materialize exports it into the agent's
    // instruction file — without it a prompt edit would leave the live session
    // on the stale text.
    const mcpShape = JSON.stringify(
      Object.entries(rawServers)
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([name, server]) =>
          server.transport === "stdio"
            ? { name, transport: "stdio", command: server.command, args: server.args, env: server.env ?? {} }
            : { name, transport: "http", url: server.url, headers: server.headers ?? {} },
        ),
    );
    const promptOverride = typeof employee.roleSnapshot.systemPrompt === "string";
    const rolePersona = manifest ? await assembledRolePersona(neoHome, roleKey, engine, outDir, manifest, promptOverride) : undefined;
    // Legacy selection tracks all of Neo's resources and both original prompt
    // inputs. An explicit selection tracks only the effective resources.
    const promptShape = manifest && !selection && !promptOverride ? await rolePromptShape(neoHome, roleKey) : "";
    const skillShape = selection ? hashOf(JSON.stringify(skillSet)) : manifest?.hash ?? "";
    return {
      fingerprint: `${roleKey}|${engine}|${skillShape}|${hashOf(mcpShape)}|${promptShape}|${hashOf(rolePersona ?? "")}`,
      roleKey,
      ...(rolePersona !== undefined && { rolePersona }),
      skills: skillSet.map((skill) => ({ name: skill.name, hash: skill.hash, source: skill.source })),
      mcp: serverNames.map((name) => ({ name, transport: rawServers[name].transport })),
    };
  }

  return { assemble };
}

/**
 * @param {string} neoHome
 * @param {import("../employee-config.mjs").EmployeeCapabilities} selection
 * @param {MaterializeManifest["skills"]} materialized
 * @returns {Promise<(MaterializeManifest["skills"][number] & {target?: string, selectionKey: string})[]>}
 */
async function selectSkills(neoHome, selection, materialized) {
  const inherited = new Map(materialized.map((skill) => [skill.name, skill]));
  const runtimeNames = new Set();
  const selected = [];
  for (const key of [...new Set(selection.skills)].sort()) {
    let skill;
    if (key.startsWith("d:")) {
      skill = await readDomainSkill(neoHome, key).catch(() => { throw unavailableSkill(key); });
      const hash = selection.skillHashes?.[key];
      if (hash !== undefined && hash !== skill.hash) {
        throw appError("academy_skill_drift", `技能「${key}」的版本已变化，请重新选择后重试`);
      }
    } else {
      skill = inherited.get(key);
      if (!skill) throw unavailableSkill(key);
      // Runtime link slots accept the same single-component names as detail.
      parseResourceKey({ resourceKey: `r:default/${skill.name}` });
    }
    const name = skill.name.toLowerCase();
    if (runtimeNames.has(name)) {
      throw appError("academy_skill_conflict", `技能「${skill.name}」有多个来源，请保留其中一个`);
    }
    runtimeNames.add(name);
    selected.push({ ...skill, selectionKey: key });
  }
  return selected;
}

/**
 * @param {string} neoHome @param {string} roleKey @param {string} engine
 * @param {string} outDir @param {MaterializeManifest} manifest @param {boolean} override
 */
async function assembledRolePersona(neoHome, roleKey, engine, outDir, manifest, override) {
  if (override) {
    if (roleKey === "default") return "";
    const shared = await readPromptFile(path.join(neoHome, "roles", "default", "AGENTS.md"));
    // `neo create` leaves a single stub comment before the author adds text.
    return /^\s*<!--\s*neo:.*-->\s*$/.test(shared) ? "" : shared;
  }
  if (manifest.instruction?.written === false) return "";
  // Neo 0.2.10 reports the instruction in its internal root result but omits
  // it from the exported manifest. All currently supported engines use AGENTS.md.
  const file = manifest.instruction?.file ?? (engine === "claude-code" ? "CLAUDE.md" : "AGENTS.md");
  const absolute = path.resolve(outDir, file);
  const relative = path.relative(outDir, absolute);
  if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw appError("academy_cli_bad_output", "Neo 的指令文件不在本次装配目录内");
  }
  return readPromptFile(absolute);
}

/** @param {string} file */
async function readPromptFile(file) {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return "";
    throw err;
  }
}

/**
 * Cross-check the two views of the same truth: the mcp.yaml Cubicle reads
 * (literal secrets already rejected there) and the manifest's `mcp.envRefs`
 * computed by Neo's own merge at export time. A mismatch means the role was
 * edited between materialize and this read (or one door reads the shape
 * wrong) — refusing beats rendering a half-truth.
 *
 * @param {string} roleKey
 * @param {import("./neo-mcp.mjs").McpServers} servers   reference-shape (env values are `env:VAR`)
 * @param {Record<string, Record<string, string>>} envRefs
 */
function crossCheckEnvRefs(roleKey, servers, envRefs) {
  /** @type {Record<string, Record<string, string>>} */
  const yamlRefs = {};
  for (const [name, server] of Object.entries(servers)) {
    const map = server.transport === "stdio" ? server.env : server.headers;
    /** @type {Record<string, string>} */
    const refs = {};
    for (const [key, value] of Object.entries(map ?? {})) {
      const match = /^env:([A-Za-z_][A-Za-z0-9_]*)$/.exec(value);
      if (match !== null) refs[key] = match[1];
    }
    if (Object.keys(refs).length > 0) yamlRefs[name] = refs;
  }
  const norm = (/** @type {Record<string, Record<string, string>>} */ m) =>
    JSON.stringify(
      Object.keys(m)
        .sort()
        .map((name) => [name, Object.keys(m[name]).sort().map((k) => [k, m[name][k]])]),
    );
  if (norm(yamlRefs) !== norm(envRefs)) {
    throw appError(
      "academy_mcp_refs_mismatch",
      `角色「${roleKey}」的 mcp.yaml 引用与 materialize 清单的 mcp.envRefs 不一致（装配前后角色被改过或导出形状变了）；本次派工中止，重派即可收敛`,
    );
  }
}

/**
 * Role prompt (角色提示词) bytes behind this role's instruction file.
 *
 * Neo composes `roles/default/AGENTS.md` + `roles/<role>/AGENTS.md` at
 * materialize time (ADR 0002 的 default ∪ role 基底), and the exported
 * AGENTS.md / CLAUDE.md carries both. Neither file rides the manifest hash
 * (v0.2.10 实测:A→B 的提示词编辑 hash 不变), so a live engine session would
 * survive a prompt edit and keep the stale instruction file.
 *
 * Interim door: hash the two source files' bytes (missing = ""). A future
 * Neo manifest field (prompt hash) should replace this — Cubicle must not own
 * the composition rule; over-retiring is the safe direction until then.
 *
 * @param {string} neoHome @param {string} roleKey
 * @returns {Promise<string>}
 */
async function rolePromptShape(neoHome, roleKey) {
  const read = (/** @type {string} */ p) => fs.readFile(p, "utf8").catch(() => "");
  const base = await read(path.join(neoHome, "roles", "default", "AGENTS.md"));
  const own = await read(path.join(neoHome, "roles", roleKey, "AGENTS.md"));
  return hashOf(`${base}\u0000${own}`);
}

/** @param {string} text @returns {string} */
function hashOf(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
