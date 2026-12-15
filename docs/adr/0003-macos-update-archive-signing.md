# macOS 更新 ZIP 使用独立签名

Cubicle 以无签名、无公证的 macOS Intel `.app` 分发，系统拦截时由用户手动放行。Electron 内建的 macOS 更新器要求应用签名，因此 Cubicle 的 macOS 更新流程使用内置公钥验证发布时独立签名的 ZIP，验证通过后才替换应用。[Electron 更新文档](https://www.electronjs.org/docs/latest/api/auto-updater) · [应用更新决策](../../.scratch/cubicle/issues/18-desktop-app-updates.md)
