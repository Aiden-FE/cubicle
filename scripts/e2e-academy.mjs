/**
 * 票 a03 acceptance run — 学院浮层, one command:
 *
 *   npm run build:renderer && npm run e2e:academy
 *
 * Phase "panel" (scripts/e2e-academy-runner.mjs) in a 1280×800 window:
 *  左轨第五入口「学院」可用；开合浮层画布仍满窗、房间与工位坐标不变（照 e2e:08 断法）；
 *  已有共享技能仍可在临时 NEO_HOME 的角色筛选和详情中查看；
 *  创建角色 → role.list 当即出现 → 导入本机技能 → 查看正文与来源 → 确认删除；
 *  确认删除只影响新角色自己的技能，同名共享技能仍可读。
 *
 * Raw evidence: tmp/e2e-academy/panel.json.
 */
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { readJson, printChecks } from "./e2e-harness.mjs";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electronBinary = /** @type {string} */ (/** @type {unknown} */ (require("electron")));
const vendorCli = path.join(root, "vendor", "neo", "bin", "neo.js");
const outDir = path.join(root, "tmp", "e2e-academy");
const mainPath = path.join(root, "src", "main", "index.mjs");
const dataDir = path.join(outDir, "data");
const neoHome = path.join(outDir, "neo-home");
const srcDir = path.join(outDir, "src");

const rendererIndex = path.join(root, "dist", "renderer", "index.html");
if (!existsSync(rendererIndex)) {
  console.error("renderer not built — run: npm run build:renderer");
  process.exit(1);
}

/**
 * @param {{ phase: string }} options
 */
async function launch(options) {
  return new Promise((resolve) => {
    /** @type {NodeJS.ProcessEnv} */
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // 学院 e2e 铁律：NEO_HOME 指临时 fixture，绝不读写用户真实 ~/.neo
    // （fixture 里也只有本 e2e 自己种的东西）。
    env.NEO_HOME = neoHome;
    env.CUBICLE_E2E_PHASE = options.phase;
    env.CUBICLE_E2E_RUNNER = path.join("scripts", "e2e-academy-runner.mjs");
    env.CUBICLE_E2E_OUT_DIR = outDir;
    env.CUBICLE_DATA_DIR = dataDir;
    const extraFlags = process.env.CUBICLE_E2E_NO_SANDBOX === "0" ? [] : ["--no-sandbox"];
    const child = spawn(electronBinary, [...extraFlags, mainPath, "--cubicle-e2e"], {
      cwd: root,
      env,
      stdio: "inherit",
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * @param {string[]} args
 */
function neo(args) {
  const r = spawnSync(process.execPath, [vendorCli, ...args], {
    cwd: root,
    env: { ...process.env, NEO_HOME: neoHome },
    encoding: "utf8",
    timeout: 120_000,
  });
  if (r.status !== 0) {
    console.error(`seed neo ${args.join(" ")} failed (${r.status}):\n${r.stderr ?? ""}`);
    process.exit(1);
  }
  return r.stdout;
}

await rm(outDir, { recursive: true, force: true });
await mkdir(path.join(srcDir, "skills", "hello-academy"), { recursive: true });
await mkdir(neoHome, { recursive: true });

// Seed an existing role and shared skill in the isolated NEO_HOME fixture.
neo(["create", "e2e-role-a"]);
neo(["role", "set", "e2e-role-a", "--domains", "demo"]);
const sharedSkillDir = path.join(neoHome, "library", "demo", "hello-academy");
await mkdir(sharedSkillDir, { recursive: true });
await writeFile(
  path.join(sharedSkillDir, "SKILL.md"),
  "---\nname: hello-academy\ndescription: Shared fixture skill\n---\n\nhello from the shared skill fixture\n",
  "utf8",
);
await writeFile(
  path.join(srcDir, "skills", "hello-academy", "SKILL.md"),
  "---\nname: hello-academy\ndescription: Academy e2e skill with a secret-free body\n---\n\nhello from the academy fixture\n",
  "utf8",
);

const started = Date.now();

console.log("ticket a03 e2e · phase panel（学院入口 / 画布不变 / 新建角色 / 导入角色技能 / 同名共享技能保留）");
const code = await launch({ phase: "panel" });
const phaseResult = await readJson(path.join(outDir, "panel.json"));
const phaseOk = code === 0 && printChecks("panel", phaseResult);

const seconds = ((Date.now() - started) / 1000).toFixed(1);
if (phaseOk) {
  console.log(`\nPASS · ticket a03 acceptance (${seconds}s total)`);
  process.exit(0);
} else {
  console.log(`\nFAIL · read tmp/e2e-academy/panel.json (Electron console output does not reach this pipe) (${seconds}s total)`);
  process.exit(1);
}
