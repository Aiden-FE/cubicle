# 发布流程（Cubicle）

> 与 Neo 仓库同风格：一次 tag 触发 CI 完成「校验 → 打包 → GitHub Release」。
> 打包决策沿用票 13：**dir 便携目录 + zip 资产**，不做安装器、v1 不签名。

## 版本与 tag

- 唯一版本源：`package.json` 的 `version`（semver）。
- tag 规范：`v<version>`（例如 `v0.1.0`）。**tag 必须与 package.json lockstep**，CI 里
  `release.yml` 的 verify 会硬校验（不一致直接红）。
- 语义：破坏应用数据目录兼容 → minor 起步自行说明；milestone/feature → minor；修 → patch。

## 发一次版

发布任务使用锁定的 Electron 和 pi SDK。打包钩子按平台获取 Git 发行物，校验 SHA-256 后将其放到 `resources/git`，同时保留上游许可证和对应源码入口。学院资源从本仓库主分支的 [资源清单](../academy/catalog.json) 发布，资源包版本和哈希的规则见 [学院资源格式](../academy/README.md)。

```bash
# 1) 改版本（单独提交）
npm version patch --no-git-tag-version   # 或手工改 package.json
git add package.json && git commit -m "chore(release): 0.1.1"

# 2) 走 PR 合入 main（CI 绿是前置）

# 3) 打 tag 并推送 → 自动发布
git tag v0.1.1
git push origin v0.1.1
```

`workflow_dispatch` 用于重跑发布：它按**当前 main** 构建、把资产挂到输入的 tag 上
（重出旧包请用对应 tag 的 push 触发或分支回退后 dispatch）。

## CI 做什么（`.github/workflows/release.yml`）

1. **verify**：lockstep 校验 + `npm run check`（typecheck×2 + 单元测试）+ `build:renderer`。
2. **build-windows**：`electron-builder --win --dir` → `Cubicle-win-x64.zip`。
3. **build-macos**（x64，Intel；未签名）：`electron-builder --mac --x64 --dir` → `Cubicle-mac-x64.zip`。
4. **release**：GitHub Release，notes = 自上个 tag 的提交列表；资产 = 两个 zip。
   源码 tar.gz/zip GitHub 自动生成（Source code）。

两个打包任务都调用 `npm run e2e:embedded -- --packaged`。脚本用隔离的 PATH 启动产物，验证内嵌 Node、pi 真实工具调用、工单 worktree、Git 提交身份和验收后的释放。

## 发布物的验收

| 平台 | 怎么跑 | 判据 |
|---|---|---|
| Windows | 解压 zip，`cubicle.exe`（或 `Start-Cubicle.ps1`） | 办公室画面 + 左轨五入口；学院浮层可开；数据落 `%APPDATA%\cubicle-embedded` |
| macOS Intel | 解压，首次运行去 quarantine（未签名），macOS Ventura+ | 同上；细节见 [release-mac-intel.md](release-mac-intel.md) |

发版前本地（Windows）跑：

```bash
npm run check
npm run build:renderer && npm run e2e:embedded
npm run package && npm run e2e:embedded -- --packaged
```

打包产物从应用数据目录读本地学院资源。默认数据根使用 `cubicle-embedded`，早期版本的数据根可自行保留或清理。

## 已知边界

- **未签名 / 未公证**：macOS 首次运行要手动放行；Windows SmartScreen 可能警告。v1 自用接受，
  签名/公证属「分发与更新」雾区（wayfinder map）。
- 自动更新、崩溃上报：未做（同上雾区）。
- mac 构建只出 **x64**（验收机是 Intel）；要 arm64 时在 `release.yml` 的 mac 任务加
  `--arm64` 并改资产名。
