# 19 · 应用内更新

**What to build:** 从「设置 → 关于」检查并下载 GitHub 最新稳定版，让用户选择何时重启安装。交付支持这条路径的 Windows x64 和 macOS Intel x64 发行物。

**Blocked by:** 10, 13, 14

**Status:** done

产品行为和发布方式见 [18 号决策票](../../cubicle/issues/18-desktop-app-updates.md)。macOS 更新签名见 [ADR 0003](../../../docs/adr/0003-macos-update-archive-signing.md)。

## 实施范围

- 主进程管理应用级自动更新设置和更新状态，通过 preload 将检查、下载和重启安装接到「设置 → 关于」。识别当前平台和架构的新版，展示检查结果、下载状态和失败原因。失败时可点击「前往 GitHub 下载」，打开固定的最新 Release 页。
- 重启安装复用退出流程，覆盖所有公司的进行中任务。等任务完成或暂停落盘后停止 AgentHost，再交给安装器。取消时保留已下载的包。任务收尾结果无法确认时显示原因并继续运行。
- GitHub Release 为 Windows x64 提供按当前用户安装的 NSIS `Setup.exe` 和 `electron-updater` 所需元数据，为 macOS Intel x64 提供无签名、无公证的 `.app` ZIP 和独立签名。Mac 更新器用内置公钥验证 ZIP。发布说明写明旧版用户需手动升级一次，以及 macOS 拦截启动时的放行路径。

## 验收

- [x] Windows x64 用两版 NSIS 验证首次安装、检查下载、手动触发安装、自动重启和原数据目录。macOS Intel 用两版实际构建验证下载、校验、替换、重启及原数据目录。
- [x] 自动更新默认开启，后台检查并下载。关闭后仍可手动检查和下载。只有用户点击「重启并更新」才安装，普通退出时保留已下载的更新。
- [x] 验证等待、暂停并更新、取消三个分支。跨公司暂停用真实存储和任务运行时验证，暂停后原工单可续跑。
- [x] 验证断网、签名或版本不匹配和安装启动失败的反馈。失败入口指向固定的 GitHub 最新 Release 页。

## 验收进度

- Windows 用独立更新程序确认旧进程退出后调用 NSIS。实测从 0.2.0 更新到 0.2.1，关闭自动更新后可离线恢复已下载的包。点击「重启并更新」后，新版打开原自定义数据目录。
- Intel Mac Actions 用无签名应用从 0.1.99 升级到 0.2.0。CI 验证实际替换和启动，Finder 中的 Gatekeeper 放行由用户在目标机器操作。[GitHub Actions](https://github.com/Aiden-FE/cubicle/actions/runs/49455319264) · [发布流程](../../../docs/release.md)
