/**
 * 票 a03 acceptance runner — 「学院浮层」, driven from Electron main but parked
 * under scripts/ (main stays business-free).
 *
 * Phase "panel" (one continuous story in one 1280×800 window, NEO_HOME =
 * tmp/e2e-academy/neo-home seeded by the orchestrator):
 *   boot → 左轨第五入口「学院」在（公司切换 / 工单台 / 花名册 / 上下班 / 学院）
 *   → 画布基线（满窗 + 工位坐标）→ 开浮层：画布尺寸与工位坐标一动不动（验收 1）
 *   → 已有共享技能可按角色筛选和阅读，领域入口从学院隐藏
 *   → 新建角色并进入招聘角色列表 → 导入本机技能（来源=本机）
 *   → 删除角色技能后仍能查阅同名共享技能
 *   → 再测画布（浮层开着、行不少）→ 收起浮层 → 工位坐标回到基线
 *
 * Progress goes to process.stdout.write; evidence lands in <outDir>/<phase>.json.
 */
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";

import { out, sleep, waitFor, evalIn, click, typeInto, setSelect, bootAndShowOffice } from "./e2e-harness.mjs";

const ROLE = "e2e-role-b";
const SHARED_ROLE = "e2e-role-a";
const DOMAIN = "demo";
const SKILL = "hello-academy";
const ROLE_KEY = `r:${ROLE}/${SKILL}`;
const SHARED_KEY = `d:${DOMAIN}/${SKILL}`;
const ROLE_FILTER = 'select[aria-label="按角色筛选"]';
/** @param {string} key */
const skillRow = (key) => `[data-testid="academy-row"][data-resource-key="${key}"]`;
const NO_DOMAIN_CONTROLS_JS = `(() => {
  const panel = document.querySelector('[data-testid="academy-panel"]');
  const oldControls = '[data-testid="academy-view-domains"], [data-testid="academy-add-domains"], [data-testid="academy-domain-import"], [data-testid="academy-dispatch"], [data-testid="academy-row-domain"]';
  return Boolean(panel) && !panel.querySelector(oldControls) && !panel.innerText.includes('领域') && !panel.innerText.includes(${JSON.stringify(DOMAIN)});
})()`;

/** 照 e2e:08 的断法：office-floor 满窗 + room 尺寸（浮层不许挤压画布）。 */
const CANVAS_JS = `(() => {
  const floor = document.querySelector('[data-testid="office-floor"]');
  const room = document.querySelector('[data-testid="room"]');
  const rr = room?.getBoundingClientRect();
  return {
    innerW: window.innerWidth, innerH: window.innerHeight,
    floorW: floor ? floor.clientWidth : 0, floorH: floor ? floor.clientHeight : 0,
    roomW: room ? room.clientWidth : 0, roomH: room ? room.clientHeight : 0,
    roomRectW: rr ? Math.round(rr.width) : 0, roomRectH: rr ? Math.round(rr.height) : 0,
  };
})()`;

/** 工位坐标（票 16 的断法）：desk 的 [id,left,top]，浮层开合必须逐字节不变。 */
const DESKS_JS = `(() =>
  [...document.querySelectorAll('[data-testid="desk"]')].map((el) => {
    const r = el.getBoundingClientRect();
    return [Number(el.dataset.deskId), Math.round(r.left), Math.round(r.top)];
  })
)()`;

/** @param {string} resourceKey */
const ROW_CELLS_JS = (resourceKey) =>
  `(() => {
    const row = [...document.querySelectorAll('[data-testid="academy-row"]')].find((el) => el.dataset.resourceKey === ${JSON.stringify(resourceKey)});
    if (!row || row.getAttribute('aria-pressed') !== 'true') return null;
    const detail = document.querySelector('[data-testid="academy-detail"]');
    const text = (sel) => detail?.querySelector(sel)?.textContent ?? '';
    return {
      kind: text('[data-testid="academy-row-kind"]'),
      hash: text('[data-testid="academy-row-hash"]'),
      ref: text('[data-testid="academy-row-ref"]'),
      body: text('[data-testid="academy-content"]'),
    };
  })()`;

/** @param {import("electron").WebContents} contents */
const echoText = async (contents) => String(await evalIn(contents, `document.querySelector('[data-testid="academy-echo"]')?.textContent ?? ''`));

/**
 * @param {E2EContext} ctx
 * @returns {Promise<{ checks: { name: string, ok: boolean, detail?: string }[], evidence?: Record<string, unknown> }>}
 */
async function phasePanel(ctx) {
  /** @type {{ name: string, ok: boolean, detail?: string }[]} */
  const checks = [];
  /** @param {string} name @param {unknown} ok @param {string} [detail] */
  const add = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), detail: detail ?? "" });
  };

  const { win } = await bootAndShowOffice(ctx, add);
  if (!win) return { checks };
  const contents = win.webContents;

  // ── 画布基线 ─────────────────────────────────────────────────
  const baseCanvas = /** @type {any} */ (await evalIn(contents, CANVAS_JS));
  const baseDesks = /** @type {any} */ (await evalIn(contents, DESKS_JS));
  add(
    "窗口 ≈1280 且画布（office-floor）满窗",
    baseCanvas.innerW >= 1200 && baseCanvas.floorW === baseCanvas.innerW && baseCanvas.floorH === baseCanvas.innerH,
    JSON.stringify(baseCanvas),
  );

  // ── 左轨第五入口「学院」 ─────────────────────────────────────
  const rail = /** @type {any} */ (
    await evalIn(
      contents,
      `(() => ({
        academy: document.querySelector('[data-testid="rail-academy"]') !== null,
        roster: document.querySelector('[data-testid="rail-roster"]') !== null,
        duty: document.querySelector('[data-testid="rail-duty"]') !== null,
      }))()`,
    )
  );
  add("左轨五入口齐（公司切换 / 工单台 / 花名册 / 上下班 / 学院）", rail.academy && rail.roster && rail.duty, JSON.stringify(rail));

  // ── 开浮层：画布与工位坐标不动（验收 1，照 e2e:08 断法）──────
  await click(contents, '[data-testid="rail-academy"]');
  const opened = await waitFor(
    async () => (await evalIn(contents, `document.querySelector('[data-testid="academy-panel"]') !== null`)) === true,
    { timeoutMs: 4000 },
  );
  add("点「学院」开浮层", opened);
  await sleep(300);
  const canvasOpen = /** @type {any} */ (await evalIn(contents, CANVAS_JS));
  const desksOpen = /** @type {any} */ (await evalIn(contents, DESKS_JS));
  add(
    "学院浮层是浮层：画布仍满窗、房间尺寸不变、8 个工位坐标逐字节不变",
    canvasOpen.floorW === canvasOpen.innerW &&
      canvasOpen.floorH === canvasOpen.innerH &&
      canvasOpen.roomW === baseCanvas.roomW &&
      canvasOpen.roomH === baseCanvas.roomH &&
      JSON.stringify(desksOpen) === JSON.stringify(baseDesks),
    JSON.stringify({ canvasOpen, desksOpen }),
  );

  // ── Existing shared skill ───────────────────────────────────────
  const sharedRow = skillRow(SHARED_KEY);
  const sharedVisible = await waitFor(
    async () => (await evalIn(contents, `document.querySelector(${JSON.stringify(sharedRow)}) !== null`)) === true,
    { timeoutMs: 5000 },
  );
  add("已有共享技能在学院列表显示", sharedVisible);
  if (!sharedVisible) return { checks };

  await setSelect(contents, ROLE_FILTER, SHARED_ROLE);
  await click(contents, sharedRow);
  const readable = await waitFor(async () => {
    const cells = await evalIn(contents, ROW_CELLS_JS(SHARED_KEY));
    return cells?.ref.includes(SHARED_ROLE) && cells.body.includes("hello from the shared skill fixture");
  }, { timeoutMs: 5000 });
  add("按已有角色筛选后可读共享技能正文与引用角色", readable);
  add("技能页的导航与详情均隐藏领域", await evalIn(contents, NO_DOMAIN_CONTROLS_JS));

  // ── Create a role and import directly into it ───────────────────
  await click(contents, '[data-testid="academy-view-roles"]');
  add("角色页隐藏领域入口与名称", await evalIn(contents, NO_DOMAIN_CONTROLS_JS));
  await click(contents, '[data-testid="academy-add-roles"]');
  const createDialog = await waitFor(
    async () => (await evalIn(contents, `Boolean(document.querySelector('[data-testid="academy-create-dialog"]')?.open)`)) === true,
    { timeoutMs: 3000 },
  );
  add("新建角色打开创建弹窗", createDialog);
  if (!createDialog) return { checks };
  await typeInto(contents, '[data-testid="academy-container-name"]', ROLE);
  await click(contents, '[data-testid="academy-create-confirm"]');
  const roleCreated = await waitFor(async () => (await evalIn(contents, `document.querySelector('[data-testid="academy-role-entry"][data-name="${ROLE}"]') !== null`)) === true, { timeoutMs: 10_000 });
  const roleAvailable = await evalIn(contents, `(async () => (await window.cubicle.invoke('role.list')).roles.some(role => role.key === '${ROLE}'))()`);
  add("学院创建角色并立即进入招聘角色列表", roleCreated && roleAvailable);
  if (!roleCreated) return { checks };

  await click(contents, '[data-testid="academy-view-skills"]');
  add("技能页通过弹窗新增技能", await evalIn(contents, `document.querySelector('[data-testid="academy-source"]') === null`));
  await click(contents, '[data-testid="academy-add"]');
  const installDialog = await waitFor(
    async () => (await evalIn(contents, `Boolean(document.querySelector('[data-testid="academy-install-dialog"]')?.open)`)) === true,
    { timeoutMs: 3000 },
  );
  add("新增技能打开导入弹窗", installDialog);
  if (!installDialog) return { checks };
  const roleOnly = await evalIn(contents, `(() => {
    const dialog = document.querySelector('[data-testid="academy-install-dialog"]');
    const target = dialog.querySelector('select[name="targetName"][data-testid="academy-target-name"]');
    const options = Array.from(target?.options ?? [], option => option.value);
    return options.includes('${ROLE}') && options.includes('${SHARED_ROLE}') && !options.includes('${DOMAIN}') &&
      !dialog.querySelector('[data-testid="academy-target-kind"]') && !dialog.innerText.includes('领域');
  })()`);
  add("导入弹窗只提供现有角色作为目标", roleOnly);
  if (!roleOnly) return { checks };

  await setSelect(contents, '[data-testid="academy-target-name"]', ROLE);
  await typeInto(contents, '[data-testid="academy-source"]', path.join(ctx.outDir, "src"));
  await click(contents, '[data-testid="academy-install"]');
  const installClosed = await waitFor(
    async () => (await evalIn(contents, `document.querySelector('[data-testid="academy-install-dialog"]') === null`)) === true,
    { timeoutMs: 150_000, intervalMs: 500 },
  );
  const echoInstall = await echoText(contents);
  add("角色技能导入后关闭弹窗并显示结果", installClosed && /installed hello-academy/i.test(echoInstall), echoInstall.slice(0, 300));
  if (!installClosed) return { checks };

  // ── Filter and delete the role's own copy ───────────────────────
  await setSelect(contents, ROLE_FILTER, ROLE);
  const roleRow = skillRow(ROLE_KEY);
  const filtered = await waitFor(async () => (await evalIn(contents, `(() => {
    const rows = document.querySelectorAll('[data-testid="academy-row"]');
    return rows.length === 1 && rows[0].matches(${JSON.stringify(roleRow)});
  })()`)) === true, { timeoutMs: 5000 });
  add("按新建角色筛选可见其直接导入的技能", filtered);
  if (!filtered) return { checks };
  await click(contents, roleRow);
  const roleDetail = await waitFor(async () => {
    const cells = await evalIn(contents, ROW_CELLS_JS(ROLE_KEY));
    return cells?.kind === "本机" && /^[0-9a-f]{8}$/.test(cells.hash) && cells.ref.includes(ROLE) &&
      cells.body.includes("hello from the academy fixture");
  }, { timeoutMs: 5000 });
  add("角色技能详情展示正文、来源、哈希和引用角色", roleDetail);

  await click(contents, '[data-testid="academy-remove"]');
  const removeDialog = await waitFor(
    async () => (await evalIn(contents, `Boolean(document.querySelector('[data-testid="academy-remove-dialog"]')?.open)`)) === true,
    { timeoutMs: 3000 },
  );
  add("删除技能打开确认弹窗", removeDialog);
  if (!removeDialog) return { checks };
  await click(contents, '[data-testid="academy-remove-confirm"]');
  const removed = await waitFor(async () => (await evalIn(contents, `(() => {
    return document.querySelector('[data-testid="academy-echo"]')?.dataset.kind === 'ok' &&
      document.querySelector('[data-testid="academy-remove-dialog"]') === null &&
      document.querySelector(${JSON.stringify(roleRow)}) === null;
  })()`)) === true, { timeoutMs: 30_000 });
  add("删除角色技能后刷新列表", removed);
  if (!removed) return { checks };

  await setSelect(contents, ROLE_FILTER, "");
  const sharedSurvived = await waitFor(
    async () => (await evalIn(contents, `document.querySelector(${JSON.stringify(sharedRow)}) !== null`)) === true,
    { timeoutMs: 3000 },
  );
  if (sharedSurvived) await click(contents, sharedRow);
  const sharedStillReadable = sharedSurvived && await waitFor(async () => {
    const cells = await evalIn(contents, ROW_CELLS_JS(SHARED_KEY));
    return cells?.ref.includes(SHARED_ROLE) && cells.body.includes("hello from the shared skill fixture");
  }, { timeoutMs: 5000 });
  add("删除角色技能后仍可查看同名共享技能及其原始正文", sharedStillReadable);

  // ── 浮层仍开着：画布与工位坐标依旧一动不敢动 ────────────────
  const canvasAfterOps = /** @type {any} */ (await evalIn(contents, CANVAS_JS));
  const desksAfterOps = /** @type {any} */ (await evalIn(contents, DESKS_JS));
  add(
    "浮层开着且有技能行时，画布仍满窗、工位坐标仍与基线逐字节一致",
    canvasAfterOps.floorW === canvasAfterOps.innerW && canvasAfterOps.roomW === baseCanvas.roomW && JSON.stringify(desksAfterOps) === JSON.stringify(baseDesks),
    JSON.stringify(canvasAfterOps),
  );

  // ── 收起浮层：坐标回基线、入口 aria-expanded=false ───────────
  await click(contents, '[data-testid="academy-close"]');
  const closed = await waitFor(
    async () => (await evalIn(contents, `document.querySelector('[data-testid="academy-panel"]')`)) === null,
    { timeoutMs: 3000 },
  );
  const desksClosed = /** @type {any} */ (await evalIn(contents, DESKS_JS));
  const expanded = String(await evalIn(contents, `document.querySelector('[data-testid="rail-academy"]')?.getAttribute('aria-expanded') ?? ''`));
  add("收起浮层：工位坐标回到基线、入口状态复位", closed && JSON.stringify(desksClosed) === JSON.stringify(baseDesks) && expanded === "false");

  return {
    checks,
    evidence: {
      baseCanvas,
      canvasOpen,
      canvasAfterOps,
      baseDesks,
      desksOpen,
      desksClosed,
      echoInstall,
      sharedStillReadable,
    },
  };
}

/**
 * @typedef {object} E2EContext
 * @property {import("electron").App} app
 * @property {() => import("electron").BrowserWindow | null} getMainWindow
 * @property {{ state: string, pid: number | null, send: (m: unknown) => boolean }} supervisor
 * @property {string} dataDir
 * @property {number} bootStartMs
 * @property {string} phase
 * @property {string} outDir
 */

/**
 * @param {E2EContext} ctx
 * @returns {Promise<number>} exit code
 */
export async function runE2E(ctx) {
  /** @type {{ checks: { name: string, ok: boolean, detail?: string }[], evidence?: Record<string, unknown> }} */
  let outcome = { checks: [] };
  try {
    outcome = await phasePanel(ctx);
  } catch (err) {
    outcome.checks.push({ name: "unexpected error", ok: false, detail: String(err) });
  }

  const allOk = outcome.checks.length > 0 && outcome.checks.every((check) => check.ok);
  for (const check of outcome.checks) {
    out(`E2E ${check.ok ? "ok  " : "FAIL"}  ${check.name}${check.detail ? ` — ${check.detail}` : ""}`);
  }

  mkdirSync(ctx.outDir, { recursive: true });
  await writeFile(
    path.join(ctx.outDir, `${ctx.phase}.json`),
    `${JSON.stringify({ phase: ctx.phase, allOk, ...outcome }, null, 2)}\n`,
    "utf8",
  );
  return allOk ? 0 : 1;
}
