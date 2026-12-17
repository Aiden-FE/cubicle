# 发布流程（Cubicle）

> PR 预检并行完成测试和双平台打包；合并后打 tag，只复用同一树 SHA 的已验证产物并签名发布。
> Windows x64 发布 NSIS 安装程序。macOS Intel x64 发布无签名、无公证的应用 ZIP，更新 ZIP 带独立签名。

## 版本与 tag

- 唯一版本源：`package.json` 的 `version`（semver）。
- tag 规范：`v<version>`（例如 `v0.4.2`）。tag 必须与 `package.json` lockstep。
- tag 必须指向已合并 PR 的提交。发布 job 会读取该提交对应的 PR，确认 PR 预检生成的 `preflight-<tree SHA>` 标记与 tag 树一致，再下载同一次预检的 Windows / macOS 产物。
- 预检产物保留 14 天。超过保留期或预检没有成功完成时，使用手动重建入口。

## 日常发版

```bash
# 1) 改版本（单独提交）
npm version patch --no-git-tag-version
git add package.json package-lock.json docs/releases/vX.Y.Z.md
git commit -m "chore(release): X.Y.Z"

# 2) 推送功能分支并创建 PR；等 Release 预检三个 job 全绿

# 3) 合并 PR，在合并提交上打 tag 并推送
git tag vX.Y.Z
git push origin vX.Y.Z
```

### PR 预检（`.github/workflows/release.yml`，`pull_request`）

三个 job 并行，不再让打包等待单测：

1. **verify**：`npm run check`、`npm run build:renderer`，并上传 `preflight-<tree SHA>` 标记产物。
2. **build-windows**：构建 NSIS 安装程序，运行 fixture 打包态 `e2e:embedded --packaged`，上传安装包、blockmap 和 `latest.yml`。
3. **build-macos**：构建 Intel `Cubicle.app`，运行 fixture 打包态 E2E 和升级验证，上传 `Cubicle-mac-x64.zip`。

`ci.yml` 只负责 `main` 推送和手动守门，不再在 PR 上重复跑同一套 `npm run check`。

### Tag 发布（`.github/workflows/release.yml`，`push tag v*`）

1. **prepare-release**：校验版本 lockstep，解析 tag 对应的已合并 PR，找到成功且仍有效的预检 run，确认 `preflight-<tree SHA>`、`cubicle-win-x64`、`cubicle-mac-x64` 三个产物都存在。
2. **promote-release**：从该预检 run 下载产物，核对预检包内嵌的 macOS 公钥并用私钥给 ZIP 生成 `.sig`，创建 GitHub Release，再执行 `scripts/verify-release-assets.mjs` 校验线上资产。

tag 路径不再重复整套单测，也不重新打包安装包。macOS 升级签名只在发布 job 执行一次。

### 手动入口

`workflow_dispatch` 有三种用法：

| 输入 | 行为 |
| --- | --- |
| `tag` 留空 | 只执行 PR 同款预检（verify + 双平台打包），不发布 |
| `tag=vX.Y.Z`、`rebuild=false` | 复用已合并 PR 的预检产物并签名发布 |
| `tag=vX.Y.Z`、`rebuild=true` | 忽略预检产物，从 tag 重新运行 verify / 双平台打包 / macOS 签名并发布 |

## 非阻塞兼容性检查

`.github/workflows/compatibility.yml` 每周一 UTC 03:17 自动运行，也可手动 `workflow_dispatch`：

- Windows 导出 Academy 角色包，macOS Intel 接收并验证双向可用。
- Windows / macOS 分别构建目录包并运行 `--live-catalog` 打包态 E2E，验证 GitHub Raw 线上学院目录。

线上目录依赖外部网络，且与安装包构建本身无关，因此该 workflow 失败只作为兼容性告警，不阻塞补丁发布。

## 发布物的验收

| 平台 | 怎么跑 | 判据 |
| --- | --- | --- |
| Windows x64 | 运行 `Cubicle-Setup-<version>-x64.exe` | 可以打开办公室和学院浮层 |
| macOS Intel | 解压后将 `Cubicle.app` 拖到应用程序文件夹，系统拦截时到「隐私与安全性」点「仍要打开」 | macOS Ventura 或更新版本可以启动并打开学院浮层 |

Windows 安装程序按当前用户安装，不是便携解压包；旧便携版请先退出。macOS ZIP 未经 Apple 签名或公证，首次启动可能需要手动放行。

旧版用户先退出正在运行的 Cubicle，再从 GitHub 手动下载安装首个支持应用内更新的版本。若要继续使用旧数据，启动新版前将 `CUBICLE_DATA_DIR` 指向旧目录，Windows 默认是 `%APPDATA%\cubicle`，Mac 默认是 `~/Library/Application Support/cubicle`。可从「设置 → 关于」核对实际数据路径。

更新与重启安装行为继续由相邻版本发行构建验证：[研发票验收项](../.scratch/v1/issues/19-desktop-app-updates.md)。

## 本地发版前检查

```bash
npm run check
npm run build:renderer
npm run e2e:02
npm run e2e:14
npm run e2e:embedded
npm run package
npm run e2e:embedded -- --packaged
```

首次启用 macOS 应用内更新时，在 GitHub 仓库变量 `CUBICLE_MAC_UPDATE_PUBLIC_KEY` 设置 PEM 格式的 RSA 公钥，在 Actions secret `CUBICLE_MAC_UPDATE_PRIVATE_KEY` 设置对应的 PEM 私钥。发布 job 会验证私钥与预检构建内嵌公钥一致，并在发布后再次用公钥校验线上 ZIP 签名。

## 已知边界

- Windows SmartScreen 可能警告。macOS 无签名包由用户手动放行。
- macOS 发布目标为 Intel x64。Apple Silicon 原生发布需要对应的应用和内置 Git 构建。
- 预检产物超过 14 天被清理、PR 分支未走预检或 tag 树与预检标记不一致时，使用 `workflow_dispatch` 的 `rebuild=true` 重新构建发布。
