# 发布流程（Cubicle）

> 与 Neo 仓库同风格：一次 tag 触发 CI 完成「校验 → 打包 → GitHub Release」。
> Windows x64 发布 NSIS 安装程序。macOS Intel x64 发布无签名、无公证的应用 ZIP，更新 ZIP 带独立签名。

## 版本与 tag

- 唯一版本源：`package.json` 的 `version`（semver）。
- tag 规范：`v<version>`（例如 `v0.1.0`）。**tag 必须与 package.json lockstep**，CI 里
  `release.yml` 的 verify 会硬校验（不一致直接红）。
- 语义：破坏应用数据目录兼容 → minor 起步自行说明；milestone/feature → minor；修 → patch。

## 发一次版

发布任务使用锁定的 Electron 和 pi SDK。打包钩子按平台获取 Git 发行物，校验 SHA-256 后将其放到 `resources/git`，同时保留上游许可证和对应源码入口。学院资源从本仓库主分支的 [资源清单](../academy/catalog.json) 发布，资源包版本和哈希的规则见 [学院资源格式](../academy/README.md)。

首次启用 macOS 应用内更新时，在 GitHub 仓库变量 `CUBICLE_MAC_UPDATE_PUBLIC_KEY` 设置 PEM 格式的 RSA 公钥，在 Actions secret `CUBICLE_MAC_UPDATE_PRIVATE_KEY` 设置对应的 PEM 私钥。产物内置公钥，发布任务验证私钥与包内公钥一致，再为版本与 ZIP 生成独立签名。后续发行版使用同一信任链。[签名决策](adr/0003-macos-update-archive-signing.md)

```bash
# 1) 改版本（单独提交）
npm version patch --no-git-tag-version   # 或手工改 package.json
git add package.json && git commit -m "chore(release): 0.1.1"

# 2) 走 PR 合入 main（CI 绿是前置）

# 3) 打 tag 并推送 → 自动发布
git tag v0.1.1
git push origin v0.1.1
```

`workflow_dispatch` 输入 tag 后从该 tag 构建，校验版本一致，并将资产挂到同一 tag。留空时执行构建与验收。

## CI 做什么（`.github/workflows/release.yml`）

1. **verify**：lockstep 校验 + `npm run check`（typecheck×2 + 单元测试）+ `build:renderer`。
2. **build-windows**：构建按当前用户安装的 `Cubicle-Setup-<version>-x64.exe`，并生成 `latest.yml` 和 `.blockmap`。
3. **build-macos**：构建 Intel 的 `Cubicle-mac-x64.zip`，发布任务生成对应的 `.sig`。
4. **release**：将两平台的安装包及更新文件上传到同一 GitHub Release，发布说明包含安装步骤及提交列表。

两个打包任务都调用 `npm run e2e:embedded -- --packaged`。脚本用隔离的 PATH 启动产物，验证内嵌 Node、pi 真实工具调用、工单 worktree、Git 提交身份和验收后的释放。

## 发布物的验收

| 平台 | 怎么跑 | 判据 |
|---|---|---|
| Windows x64 | 运行 `Cubicle-Setup-<version>-x64.exe` | 可以打开办公室和学院浮层 |
| macOS Intel | 解压后将 `Cubicle.app` 拖到应用程序文件夹，系统拦截时到「隐私与安全性」点「仍要打开」 | macOS Ventura 或更新版本可以启动并打开学院浮层 |

旧版用户先退出正在运行的 Cubicle，再从 GitHub 手动下载安装首个支持应用内更新的版本。若要继续使用 v0.1.1 的数据，启动新版前将 `CUBICLE_DATA_DIR` 指向旧目录，Windows 默认是 `%APPDATA%\cubicle`，Mac 默认是 `~/Library/Application Support/cubicle`。可从「设置 → 关于」核对实际数据路径。

用相邻的两版发行构建验证「设置 → 关于」检查、下载、重启安装、版本号和数据读取。有公司正在执行任务时验证等待、暂停落盘和取消，模拟下载或校验失败时验证 GitHub 下载入口。[研发票验收项](../.scratch/v1/issues/19-desktop-app-updates.md)

发版前本地（Windows）跑：

```bash
npm run check
npm run build:renderer && npm run e2e:embedded
npm run package && npm run e2e:embedded -- --packaged
```

打包产物从应用数据目录读本地学院资源。默认数据根使用 `cubicle-embedded`，早期版本的数据根可自行保留或清理。需要继续使用既有数据目录时，可通过 `CUBICLE_DATA_DIR` 指定。

## 已知边界

- Windows SmartScreen 可能警告。macOS 无签名包由用户手动放行。
- macOS 发布目标为 Intel x64。Apple Silicon 原生发布需要对应的应用和内置 Git 构建。
