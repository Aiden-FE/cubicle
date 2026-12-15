Type: decision
Status: resolved
Blocked by: —

# 18 · Cubicle 应用更新

## 背景

现行发布将 Windows x64 便携目录和 macOS Intel x64 应用压成 ZIP。设置里的「关于」显示当前应用版本。Electron 内建的 macOS `autoUpdater` 要求应用签名。[当前发布流程](../../../docs/release.md) · [Electron 更新文档](https://www.electronjs.org/docs/latest/api/auto-updater)

## Answer

### 设置与安装时机

- 「设置 → 关于」显示当前版本、检查结果和下载状态。「自动更新」是全局设置，默认开启。开启时后台检查并下载，完成后显示「重启并更新」。关闭后仍可点击「检查更新」，发现新版后由用户发起下载。检查以 GitHub 最新稳定 Release 为准，只提供比当前版本更新且匹配平台与架构的包。
- 点击「重启并更新」才开始安装。还有员工在执行任务时，查询覆盖所有公司，并沿用退出流程提供「等任务完成」「暂停任务并更新」「取消」。任务完成或暂停状态落盘后再停止 AgentHost，完成退出并安装。取消后继续使用当前版本，保留已经下载的更新。无法确认任务已收尾时，保留当前版本并显示原因。[现有退出流程](../../../src/main/exit-coordinator.mjs)
- 检查、下载、校验或安装失败时显示原因，并提供「前往 GitHub 下载」。用户点击后打开固定的最新 Release 页面。[Cubicle 最新 Release](https://github.com/Aiden-FE/cubicle/releases/latest)

### 发布方式

- **Windows x64** 发布按当前用户安装的 NSIS `Setup.exe`，附带供 `electron-updater` 使用的更新元数据。安装和更新继续读取现有应用数据目录。[electron-builder 更新文档](https://www.electron.build/docs/features/auto-update/)
- **macOS Intel x64** 发布无签名、无公证的 `.app` ZIP。Cubicle 用随应用内置的公钥验证 ZIP 的独立签名，校验通过后才允许安装。首次安装或更新后若系统拦截，由用户在「隐私与安全性」中手动放行。[macOS 更新签名 ADR](../../../docs/adr/0003-macos-update-archive-signing.md) · [Apple 的启动说明](https://support.apple.com/zh-cn/102445)
- 两个平台都从首个带更新功能的版本开始支持应用内升级。旧版本用户需要从 GitHub 下载并手动升级一次。

### 实施验收

- 用两版实际发行产物，在 Windows x64 和 macOS Intel x64 分别验证首次安装、版本检查、下载、点击安装、重启后的版本号与原数据读取。Mac 验证无签名包的首次启动、系统放行与安装后的启动行为。
- 验证自动更新关闭后可以手动检查并下载，普通退出时已下载的更新仍等待用户点击安装。
- 跨公司运行任务时，分别验证等待、暂停并落盘、取消三种路径。暂停后的任务可以使用原会话和工作区恢复。
- 模拟断网、篡改 macOS ZIP 和替换失败，验证应用保留可使用的版本并提供 GitHub 下载入口。
