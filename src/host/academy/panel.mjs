/**
 * 票 a03 — 学院浮层的 host 门：probe / snapshot / detail / install / dispatch / remove。
 *
 * 所有对学院的写入都走 **vendored Neo CLI**（NEO_HOME 照旧生效；Cubicle 永不
 * 直接写 ~/.neo，见 impl/README「不写 ~/.neo」）。读侧 = 01 的投影缓存
 * （store 的 role 行）+ `neo list domains --json` + 对 `library/<domain>` 的
 * **只读**直读（缓存/UI 用途，同 a01 的 TODO(materialize) 限定）。
 *
 * 来源标记（本机 local / 远端 remote / 手写 written）是 **Cubicle 侧的账**
 * （store 的 academy_mark 表）：Neo 对 library 技能没有来源台账，而面板要
 * 记得「远端来源已经确认过哪一次」。键：容器级 `d:<domain>` / `r:<role>`，
 * 行级 `d:<domain>/<skill>`。判定优先级：面板标记 → 角色锁的 sourceType →
 * 手写。
 *
 * 下发按 vendor/README.md 的锁 dirty 宿主合同排序：
 * `neo role set --domains`（标脏）→ `neo update`（清脏）→ 投影刷新。
 * （materialize 永不清脏，装配时另行发生，不在这里。）
 *
 * MCP：面板与下发都 **不碰** —— 引擎侧 MCP 按 lead 外部验收（neo review
 * T1–T4）整体搁置，见 assembly.mjs 的 CUBICLE_ACADEMY_MCP 门。
 */
import { lstat } from "node:fs/promises";
import path from "node:path";

import { appError } from "../../shared/apperror.mjs";
import { listResourceDirs, readDomainSkill } from "./employee-skills.mjs";
import { runNeoCli } from "./neo-cli.mjs";
import { readRoleMcpServers } from "./neo-mcp.mjs";
import { dirContentSha, readNeoRoleProjections, readableChildDirs, resolveNeoHome } from "./neo-roles.mjs";
import { NAME_PATTERN, SKILL_NAME_PATTERN, parseResourceKey, readSkillDetail, resolveResourcePath } from "./skill-files.mjs";

/** vendored 钉死能力（materialize + library/domain + role set）的最低版本。 */
export const REQUIRED_NEO_VERSION = "0.2.8";

/**
 * store.academy_mark 行的镜像形状（单一来源仍是 store.mjs 的 toAcademyMark）。
 * @typedef {object} AcademyMarkRow
 * @property {string} resourceKey
 * @property {"local" | "remote" | "written"} kind
 * @property {string | null} source
 * @property {boolean} remoteAck
 * @property {string} updatedAt
 */

/**
 * @param {string | null | undefined} version
 * @param {string} minimum
 * @returns {boolean}
 */
export function isNeoVersionAtLeast(version, minimum) {
  const a = String(version ?? "").match(/^(\d+)\.(\d+)\.(\d+)/);
  const b = String(minimum).match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!a || !b) return false;
  for (let i = 1; i <= 3; i += 1) {
    const x = Number(a[i]);
    const y = Number(b[i]);
    if (x !== y) return x > y;
  }
  return true;
}

/** 与 neo core inferSourceType 同源的推断：路径形态 = 本机，其余 = 远端。 */
/** @param {string} source @returns {boolean} */
function looksLocalPath(source) {
  return /^[a-zA-Z]:[\\/]/.test(source) || source.startsWith("/") || source.startsWith("\\\\") || source.startsWith("\\") || source.startsWith(".");
}

/** @param {unknown} err */
function errMessage(err) {
  return err instanceof Error ? err.message : String(err);
}

/** @param {string} entry */
async function hasNeoEntry(entry) {
  try {
    await lstat(entry);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * @typedef {object} AcademyRowView
 * @property {string} resourceKey       `d:<domain>/<skill>` 或 `r:<role>/<skill>`
 * @property {"domain" | "role"} layer
 * @property {string} name              技能名
 * @property {string} [domain]          layer=domain：所属领域；layer=role：角色声明的领域列表在 domains
 * @property {string} [role]            layer=role：所属角色
 * @property {string[]} domains         该资源关联的领域（role 行 = 角色的 domains）
 * @property {string | null} hash
 * @property {"local" | "remote" | "written"} kind  来源标记（本机/远端/手写）
 * @property {string | null} source     标记里的源字符串（若有）
 * @property {string[]} referencedBy    被哪些角色引用（role 键）
 * @property {boolean} remoteAck        远端首次下发确认已落库（仅远端有意义）
 */

/**
 * @param {{
 *   store: ReturnType<import("../store.mjs").openStore>,
 *   nodeBinary: string,
 *   cliEntry: string,
 *   env?: Record<string, string | undefined>,
 * }} deps
 */
export function createAcademyPanel({ store, nodeBinary, cliEntry, env = process.env }) {
  /** @param {string[]} args @param {number} [timeoutMs] */
  function neo(args, timeoutMs = 30_000) {
    return runNeoCli({ nodeBinary, cliEntry, args, env: { ...env }, timeoutMs });
  }

  /**
   * 可用性探针：`--version` 起得来且 ≥ REQUIRED_NEO_VERSION。
   * 永不抛 —— 面板降级为只读全靠这个返回值（验收：不抛未捕获异常）。
   */
  async function probe() {
    try {
      const { stdout } = await neo(["--version"], 15_000);
      const version = stdout.trim().split(/\r?\n/)[0]?.trim() ?? "";
      if (!isNeoVersionAtLeast(version, REQUIRED_NEO_VERSION)) {
        return {
          available: /** @type {const} */ (false),
          version: version.length > 0 ? version : null,
          reason: `vendored neo CLI 版本 ${version.length > 0 ? version : "（读不到）"} 过老，学院需要 ≥ ${REQUIRED_NEO_VERSION}（materialize / 领域库 / role set）`,
        };
      }
      return { available: /** @type {const} */ (true), version, reason: null };
    } catch (err) {
      return {
        available: /** @type {const} */ (false),
        version: null,
        reason: `vendored neo CLI 起不来：${errMessage(err)}`,
      };
    }
  }

  /** `neo list domains --json` → [{name, skills}]；CLI 不可用/输出坏 = []（面板照常渲染缓存）。 */
  async function listDomains() {
    try {
      const { stdout } = await neo(["list", "domains", "--json"]);
      const parsed = /** @type {{ domains?: unknown }} */ (JSON.parse(stdout.trim()));
      if (!Array.isArray(parsed?.domains)) return [];
      return /** @type {{ name: string; skills: number }[]} */ (
        parsed.domains
          .filter((d) => typeof d?.name === "string" && d.name.length > 0)
          .map((d) => ({ name: d.name, skills: Number(d.skills ?? 0) }))
      );
    } catch {
      return [];
    }
  }

  /**
   * 面板标记优先 → 角色锁 sourceType → 手写。
   * @param {Map<string, AcademyMarkRow | null>} marks
   * @param {string} rowKey @param {string} containerKey @param {string | undefined} lockSourceType
   * @returns {{ kind: "local" | "remote" | "written", mark: AcademyMarkRow | null }}
   */
  function resolveKind(marks, rowKey, containerKey, lockSourceType) {
    const mark = marks.get(rowKey) ?? marks.get(containerKey) ?? null;
    if (mark) return { kind: mark.kind, mark };
    if (lockSourceType === "local") return { kind: "local", mark: null };
    if (lockSourceType === "git" || lockSourceType === "wellknown") return { kind: "remote", mark: null };
    return { kind: "written", mark: null };
  }

  /**
   * 列表快照（验收：数据全部来自 ~/.neo；空目录 = 空态）。
   * @param {{ probeResult?: Awaited<ReturnType<typeof probe>> }} [opts]
   */
  async function buildSnapshot({ probeResult } = {}) {
    const p = probeResult ?? (await probe());
    const neoHome = path.resolve(resolveNeoHome({ env }));
    const marks = new Map(store.listAcademyMarks().map((m) => [m.resourceKey, m]));
    const neoRoles = store.listRoles().filter((role) => role.source === "neo");
    const neoDomains = p.available ? await listDomains() : [];
    const domains = neoDomains.map((domain) => ({ ...domain, pending: false }));
    const materialized = new Set(neoDomains.map((domain) => domain.name));
    for (const name of store.listPendingAcademyDomains(neoHome)) {
      if (materialized.has(name)) store.clearPendingAcademyDomain(neoHome, name);
      else domains.push({ name, skills: 0, pending: true });
    }
    domains.sort((a, b) => a.name.localeCompare(b.name));

    /** @type {AcademyRowView[]} */
    const rows = [];
    // 角色层：来自 a01 投影缓存（skills 名字 + hash + 锁 sourceType）。
    for (const role of neoRoles) {
      for (const skill of role.skills ?? []) {
        const resourceKey = `r:${role.key}/${skill.name}`;
        const { kind, mark } = resolveKind(marks, resourceKey, `r:${role.key}`, skill.sourceType);
        rows.push({
          resourceKey,
          layer: "role",
          role: role.key,
          name: skill.name,
          domains: role.domains ?? [],
          hash: typeof skill.hash === "string" ? skill.hash : null,
          kind,
          source: mark?.source ?? null,
          referencedBy: [role.key],
          remoteAck: mark?.remoteAck === true,
        });
      }
    }
    // 领域层：`list domains --json` 给领域，library/<domain>/<skill> 只读直读给名字 + 展示 hash。
    for (const domain of neoDomains) {
      const skillNames = (await readableChildDirs(path.join(neoHome, "library", domain.name))).sort();
      for (const name of skillNames) {
        const resourceKey = `d:${domain.name}/${name}`;
        const { kind, mark } = resolveKind(marks, resourceKey, `d:${domain.name}`, undefined);
        rows.push({
          resourceKey,
          layer: "domain",
          domain: domain.name,
          name,
          domains: [domain.name],
          hash: await dirContentSha(path.join(neoHome, "library", domain.name, name)).catch(() => null),
          kind,
          source: mark?.source ?? null,
          // 「被哪些角色引用」= 声明了这个领域的角色（投影缓存现值 → 下发后实时跟着变）。
          referencedBy: neoRoles.filter((role) => (role.domains ?? []).includes(domain.name)).map((role) => role.key),
          remoteAck: marks.get(`d:${domain.name}`)?.remoteAck === true,
        });
      }
    }
    rows.sort((a, b) =>
      a.layer !== b.layer ? (a.layer < b.layer ? -1 : 1) : (a.domain ?? a.role ?? "") !== (b.domain ?? b.role ?? "")
        ? String(a.domain ?? a.role) < String(b.domain ?? b.role)
          ? -1
          : 1
        : a.name < b.name
          ? -1
          : a.name > b.name
            ? 1
            : 0,
    );

    return {
      probe: p,
      neoHome,
      readOnly: !p.available,
      domains,
      neoRoles: neoRoles.map((role) => ({ key: role.key, name: role.name, domains: role.domains ?? [] })),
      rows,
    };
  }

  /**
   * Choices for this employee. Neo materialize remains authoritative for the
   * inherited plain-name keys at dispatch, while explicit library picks carry pins.
   * @param {import("../store.mjs").RoleRow} role
   * @param {import("../employee-config.mjs").EmployeeCapabilities} [selection]
   * @returns {Promise<import("../employee-config.mjs").EmployeeCatalog>}
   */
  async function employeeCatalog(role, selection) {
    const neoHome = resolveNeoHome({ env });
    const marks = new Map(store.listAcademyMarks().map((mark) => [mark.resourceKey, mark]));
    const selectedSkills = new Set(selection?.skills);
    const selectedMcp = new Set(selection?.mcpServers);
    const isNeo = role.source === "neo" && NAME_PATTERN.test(role.key);
    const roleSource = (/** @type {string} */ key) => key === "default" ? "默认角色" : `角色 · ${role.name}`;
    /** @type {Map<string, import("../employee-config.mjs").ResourceOption>} */
    const inherited = new Map();
    /** @type {import("../employee-config.mjs").ResourceOption[]} */
    const extra = [];
    /** @param {string} name @param {string} source @param {boolean} [unavailable] @param {boolean} [requiresConfirmation] */
    function inherit(name, source, unavailable, requiresConfirmation) {
      inherited.set(name, {
        name, source,
        selected: selection ? selectedSkills.has(name) : !unavailable,
        ...(unavailable && { unavailable }),
        ...(requiresConfirmation && !selectedSkills.has(name) && { requiresConfirmation }),
      });
    }

    if (isNeo) {
      for (const name of await listResourceDirs(neoHome, ["roles", "default", "skills"], { includeLinks: true })) {
        inherit(name, roleSource("default"));
      }
    }
    const seenDomainNames = new Set();
    const configuredDomains = new Set(isNeo ? role.domains : []);
    for (const domain of await listResourceDirs(neoHome, ["library"])) {
      if (!NAME_PATTERN.test(domain)) continue;
      for (const label of await listResourceDirs(neoHome, ["library", domain])) {
        const name = `d:${domain}/${label}`;
        const candidate = await readDomainSkill(neoHome, name).catch(() => null);
        const pinned = selection?.skillHashes?.[name];
        const unavailable = !candidate || (pinned !== undefined && pinned !== candidate.hash);
        const { kind, mark } = resolveKind(marks, name, `d:${domain}`, undefined);
        const domainSource = `领域 · ${domain}`;
        const selected = selectedSkills.has(name);
        const source = kind === "remote" ? `${domainSource} · 远端` : domainSource;
        const requiresConfirmation = kind === "remote" && !mark?.remoteAck && !marks.get(`d:${domain}`)?.remoteAck;
        if (configuredDomains.has(domain) && !seenDomainNames.has(label)) {
          seenDomainNames.add(label);
          inherit(label, source, !candidate, requiresConfirmation);
        }
        extra.push({
          name, label, source, selected,
          ...(unavailable && { unavailable }),
          ...(candidate && { hash: candidate.hash }),
          ...(requiresConfirmation && !selected && { requiresConfirmation: true }),
        });
      }
    }
    if (isNeo && role.key !== "default") {
      for (const name of await listResourceDirs(neoHome, ["roles", role.key, "skills"], { includeLinks: true })) {
        inherit(name, roleSource(role.key));
      }
    }
    const skills = [...inherited.values(), ...extra];

    /** @type {Map<string, {source: string, unavailable?: boolean}>} */
    const mcpSources = new Map();
    const mcpEnabled = env.CUBICLE_ACADEMY_MCP !== "0";
    if (isNeo && mcpEnabled) {
      // The full reader applies the same server validation as runtime. Return
      // only sources and names, including when the YAML is malformed.
      await readRoleMcpServers(neoHome, role.key, { catalog: mcpSources }).catch(() => mcpSources.clear());
    }
    /** @type {import("../employee-config.mjs").ResourceOption[]} */
    const mcpServers = [...mcpSources].sort(([a], [b]) => a.localeCompare(b)).map(([name, entry]) => ({
      name,
      source: roleSource(entry.source),
      selected: selection ? selectedMcp.has(name) : !entry.unavailable,
      ...(entry.unavailable ? { unavailable: true } : !selectedMcp.has(name) ? { requiresConfirmation: true } : {}),
    }));

    /** @param {import("../employee-config.mjs").ResourceOption[]} rows @param {Set<string>} selected @param {string} [source] */
    function includeMissing(rows, selected, source = "学院资源已缺失") {
      const names = new Set(rows.map((row) => row.name));
      for (const name of selected) {
        if (names.has(name)) continue;
        const label = /^d:[^/]+\/(.+)$/.exec(name)?.[1];
        rows.push({ name, ...(label && { label }), source, selected: true, unavailable: true });
      }
    }
    includeMissing(skills, selectedSkills);
    includeMissing(mcpServers, selectedMcp, mcpEnabled ? undefined : "学院 MCP 已停用");
    return { skills, mcpServers, systemPrompt: role.manifest.persona ?? "", tools: [...(role.manifest.tools ?? [])] };
  }

  // Read and publish in order so a slower pre-create read cannot overwrite
  // a newly created role's projection.
  let projectionRefresh = Promise.resolve();

  function queueProjectionRefresh() {
    const refresh = projectionRefresh.then(async () => {
      store.syncRoleProjection(await readNeoRoleProjections(resolveNeoHome({ env })));
    });
    projectionRefresh = refresh.catch(() => {});
    return refresh;
  }

  async function refreshProjection() {
    try {
      await queueProjectionRefresh();
    } catch (err) {
      // 缓存刷新失败不能吞掉调用方的结果；写动作的成败以 CLI 回显为准。
      process.stderr.write(`academy panel projection refresh failed: ${errMessage(err)}\n`);
    }
  }

  /** @param {unknown} raw @returns {string[] | null} null = 默认全部 */
  function parseSkillSelection(raw) {
    if (raw === undefined || raw === null) return null;
    const items = Array.isArray(raw)
      ? raw.map((item) => String(item).trim()).filter((item) => item.length > 0)
      : String(raw)
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);
    if (items.length === 0) return null;
    if (items.includes("*") && items.length > 1) {
      throw appError("invalid_payload", "技能选择里的 * 必须单独使用（表示全部）");
    }
    for (const item of items) {
      if (item !== "*" && !SKILL_NAME_PATTERN.test(item)) {
        throw appError("invalid_payload", `技能名 ${JSON.stringify(item)} 不符合 Neo 的名字规则`);
      }
    }
    return items;
  }

  /**
   * 装：`neo add <source> [--role|--domain] <name> -s <…|*>`（vendored CLI，
   * NEO_HOME 在 env 里）。成功回显上游输出；失败以 academy_cli_failed 抛回
   * （message = neo 自己的可读原因）。成功后把来源标记（本机/远端）落到
   * Cubicle 的 academy_mark 并刷投影缓存（部分成功也刷）。
   *
   * @param {{ source: unknown, target: unknown, targetName: unknown, skills?: unknown }} payload
   */
  async function install(payload) {
    const p = await probe();
    if (!p.available) throw appError("academy_neo_unavailable", `装不了：${p.reason ?? "neo 不可用"}`);
    const record = /** @type {Record<string, unknown>} */ (payload ?? {});
    const source = typeof record.source === "string" ? record.source.trim() : "";
    if (source.length === 0) {
      throw appError("invalid_payload", "装需要源字符串（本机目录的绝对路径，或 git 仓库 / 可安装源）");
    }
    if (record.target !== "role" && record.target !== "domain") {
      throw appError("invalid_payload", "装的目标只能是 role 或 domain");
    }
    const targetName = typeof record.targetName === "string" ? record.targetName.trim() : "";
    if (!NAME_PATTERN.test(targetName)) {
      throw appError("invalid_payload", `目标名 ${JSON.stringify(targetName)} 不符合 Neo 的名字规则（小写字母/数字/连字符）`);
    }
    const skills = parseSkillSelection(record.skills) ?? ["*"];
    const args = ["add", source, record.target === "domain" ? "--domain" : "--role", targetName, "-s", skills.join(",")];
    let stdout;
    try {
      // 上游 `npx skills` 可能要联网克隆 —— 给足超时。
      ({ stdout } = await neo(args, 180_000));
    } finally {
      if (record.target === "domain") {
        const neoHome = path.resolve(resolveNeoHome({ env }));
        if (store.listPendingAcademyDomains(neoHome).includes(targetName)) {
          // Neo can create the directory before some of the requested skills fail.
          const materialized = await lstat(path.join(neoHome, "library", targetName)).catch(() => null);
          if (materialized?.isDirectory()) store.clearPendingAcademyDomain(neoHome, targetName);
        }
      }
      await refreshProjection();
    }
    const kind = looksLocalPath(source) ? "local" : "remote";
    store.upsertAcademyMark({ resourceKey: `${record.target === "domain" ? "d" : "r"}:${targetName}`, kind, source });
    const echo = stdout.trim();
    return { ok: /** @type {const} */ (true), echo, snapshot: await buildSnapshot({ probeResult: p }) };
  }

  /**
   * 下发：把领域写进角色装配（`neo role set --domains` 全量并集），随后按
   * 宿主合同 `neo update` 收敛清脏，再刷投影缓存 —— 列表的「被引用角色」
   * 实时更新。远端来源第一次要确认（confirmed=true 再进来一次），确认一次
   * 永久落库；本机/手写来源从不问。
   *
   * @param {{ domain: unknown, roles: unknown, confirmed?: unknown }} payload
   */
  async function dispatch(payload) {
    const p = await probe();
    if (!p.available) throw appError("academy_neo_unavailable", `下发不了：${p.reason ?? "neo 不可用"}`);
    const record = /** @type {Record<string, unknown>} */ (payload ?? {});
    const domain = typeof record.domain === "string" ? record.domain.trim() : "";
    if (!NAME_PATTERN.test(domain)) {
      throw appError("invalid_payload", `领域名 ${JSON.stringify(domain)} 不符合 Neo 的名字规则`);
    }
    const roles = Array.isArray(record.roles) ? record.roles.map((r) => String(r).trim()) : [];
    if (roles.length === 0 || roles.some((r) => !NAME_PATTERN.test(r))) {
      throw appError("invalid_payload", "roles 必须是非空的 Neo 角色名列表");
    }

    const domains = await listDomains();
    if (!domains.some((d) => d.name === domain)) {
      throw appError("academy_unknown_domain", `~/.neo 里没有领域「${domain}」——先在学院里装一个资源进这个领域`);
    }

    // 远端来源首次下发：一次确认，永久落库（验收项）。
    const marks = new Map(store.listAcademyMarks().map((m) => [m.resourceKey, m]));
    const skillNames = await readableChildDirs(path.join(resolveNeoHome({ env }), "library", domain));
    const kinds = skillNames.map((name) => resolveKind(marks, `d:${domain}/${name}`, `d:${domain}`, undefined).kind);
    if (kinds.includes("remote") && marks.get(`d:${domain}`)?.remoteAck !== true) {
      if (record.confirmed !== true) {
        throw appError(
          "academy_remote_unconfirmed",
          `领域「${domain}」里有远端来源的资源：第一次下发需要你确认一次（之后不再询问）。确认请把 confirmed=true 再发一次。`,
        );
      }
      store.ackAcademyRemote(`d:${domain}`);
    }

    const projections = await readNeoRoleProjections(resolveNeoHome({ env }));
    const byKey = new Map(projections.map((projection) => [projection.key, projection]));
    const echoes = [];
    const touched = [];
    try {
      for (const role of roles) {
        const projection = byKey.get(role);
        if (!projection) {
          throw appError(
            "academy_unknown_role",
            `角色「${role}」不在 ~/.neo 里，下发只认 Neo 角色（预设角色还没迁进 Neo 之前不能下发）`,
          );
        }
        const current = projection.domains ?? [];
        if (current.includes(domain)) {
          echoes.push(`${role}：已声明领域「${domain}」，跳过`);
          continue;
        }
        const next = [...current, domain];
        await neo(["role", "set", role, "--domains", next.join(","), "--json"]);
        echoes.push(`${role}：写入 domains [${next.join(", ")}]（锁已标脏，正在收敛）`);
        touched.push(role);
      }

      // 宿主合同：角色写 → update/use 清脏（materialize 永不清脏）。失败不吞
      // 已完成的写入 —— 回显里点名，status 会把 lock-dirty 报出来。
      for (const role of touched) {
        try {
          const { stdout } = await neo(["update", "--role", role], 120_000);
          const line = stdout.trim().split(/\r?\n/).filter((l) => l.trim().length > 0).join(" / ");
          echoes.push(`${role}：收敛完成${line.length > 0 ? `（${line}）` : ""}`);
        } catch (err) {
          echoes.push(`${role}：收敛失败（锁可能仍脏，neo status 会报 lock-dirty）：${errMessage(err)}`);
        }
      }
    } finally {
      await refreshProjection();
    }
    return { ok: /** @type {const} */ (true), echo: echoes.join("\n"), snapshot: await buildSnapshot({ probeResult: p }) };
  }

  const creatingRoles = new Set();

  /** @param {unknown} payload */
  async function createContainer(payload) {
    const record = /** @type {{ kind?: unknown, name?: unknown } | null | undefined} */ (payload);
    const kind = record?.kind;
    const name = typeof record?.name === "string" ? record.name.trim() : "";
    if (kind !== "role" && kind !== "domain") {
      throw appError("invalid_payload", "学院只能创建角色或领域");
    }
    const label = kind === "role" ? "角色" : "领域";
    if (!NAME_PATTERN.test(name)) {
      throw appError("invalid_payload", `${label}名称须以小写字母或数字开头，只能包含小写字母、数字和连字符（最多 64 个字符）`);
    }
    if (name === "default" || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(name)) {
      throw appError("academy_container_reserved", `${label}名称「${name}」为保留名称`);
    }
    const p = await probe();
    if (!p.available) throw appError("academy_neo_unavailable", `无法创建${label}：${p.reason ?? "Neo 不可用"}`);
    const neoHome = path.resolve(resolveNeoHome({ env }));
    const duplicate = () => appError("academy_container_exists", `${label}「${name}」已存在`);
    if (kind === "domain") {
      const exists = await hasNeoEntry(path.join(neoHome, "library", name));
      if (exists || !store.reserveAcademyDomain(neoHome, name)) throw duplicate();
      return { echo: `已创建领域「${name}」`, snapshot: await buildSnapshot({ probeResult: p }) };
    }
    if (creatingRoles.has(name) || store.listRoles().some((role) => role.key === name)) throw duplicate();
    creatingRoles.add(name);
    try {
      if (await hasNeoEntry(path.join(neoHome, "roles", name))) throw duplicate();
      await neo(["create", name]);
      await queueProjectionRefresh();
      return { echo: `已创建角色「${name}」`, snapshot: await buildSnapshot({ probeResult: p }) };
    } finally {
      creatingRoles.delete(name);
    }
  }

  const removingRoles = new Set();

  /** @param {string} roleKey */
  function assertRoleHireAllowed(roleKey) {
    if (removingRoles.has(roleKey) || removingRoles.has("default")) {
      throw appError("academy_remove_in_progress", "学院正在删除该角色依赖的技能，完成后请重新招聘");
    }
  }

  /** @param {unknown} payload */
  async function detail(payload) {
    const { prefix, container, skill } = parseResourceKey(payload);
    const components = prefix === "r" ? ["roles", container, "skills", skill] : ["library", container, skill];
    return readSkillDetail(resolveNeoHome({ env }), components);
  }

  /** @param {unknown} payload */
  async function remove(payload) {
    const { prefix, container: role, skill } = parseResourceKey(payload);
    if (prefix === "d") {
      throw appError("academy_domain_remove_unsupported", "当前 Neo 只支持删除角色内的技能，无法删除领域技能");
    }
    const p = await probe();
    if (!p.available) throw appError("academy_neo_unavailable", `删不了：${p.reason ?? "neo 不可用"}`);
    await resolveResourcePath(resolveNeoHome({ env }), ["roles", role, "skills", skill]);
    assertRoleHireAllowed(role);
    if (role === "default" && removingRoles.size > 0) {
      throw appError("academy_remove_in_progress", "学院正在删除其他角色的技能，请稍后再试");
    }
    // Assembly links to live Neo content and re-materializes on each dispatch.
    // Pin hashes alone cannot preserve a removed skill. Default is shared by all Neo roles.
    const employeeDependsOnRole = store.listAllEmployees().some((employee) =>
      employee.role?.source === "neo" && (role === "default" || employee.roleSnapshot.roleKey === role),
    );
    if (employeeDependsOnRole) {
      throw appError("academy_skill_in_use", `已有员工依赖角色「${role}」的技能，无法删除`);
    }
    // Reserve the role synchronously after checking employees. Hiring must not
    // take a pre-removal role snapshot while the CLI or projection refresh is pending.
    removingRoles.add(role);
    let stdout;
    try {
      ({ stdout } = await neo(["remove", skill, "--role", role, "--yes"]));
    } finally {
      try {
        // Neo can remove the skill before its mount convergence reports failure.
        await refreshProjection();
      } finally {
        removingRoles.delete(role);
      }
    }
    return { echo: stdout.trim(), snapshot: await buildSnapshot({ probeResult: p }) };
  }

  return {
    probe,
    snapshot: () => buildSnapshot(),
    employeeCatalog,
    createContainer,
    detail,
    install,
    dispatch,
    remove,
    assertRoleHireAllowed,
  };
}
