# Cubicle 品牌素材

已选定方向：**01 开放工位 / Open Bay**。提案原稿继续保存在 [`docs/brand/proposals/open-bay-v1`](../docs/brand/proposals/open-bay-v1)，本目录是正式落地产物，两者互不覆盖。

## 矢量源稿

`svg/` 内是正式矢量母版，字标已转为轮廓路径：

- `cubicle-logo-horizontal.svg`：浅底主标识。
- `cubicle-logo-horizontal-reversed.svg`：深底反白组合。
- `cubicle-logo-horizontal-mono.svg`：单色印刷组合。
- `cubicle-logo-stacked.svg`：居中堆叠组合。
- `cubicle-wordmark.svg`：独立字标。
- `cubicle-mark.svg`、`cubicle-mark-reversed.svg`、`cubicle-mark-mono.svg`：独立符号。
- `cubicle-app-icon.svg`：桌面应用图标母版。

主色：Ink `#28231F`、Paper `#F7F0E3`、Ember `#DE643A`。

## 自动生成素材

运行 `npm run brand:assets` 会从 `svg/cubicle-app-icon.svg` 生成：

- `assets/icon.ico`：16 / 24 / 32 / 48 / 64 / 128 / 256 px，供 Windows 打包使用。
- `assets/icon.icns`：16–1024 px 标准 PNG chunks，供 macOS 打包使用。
- `assets/icon.png`：1024 px 通用图标；`assets/icon.svg` 为同源矢量副本。
- `assets/png/app-icon-*.png`：16 / 24 / 32 / 48 / 64 / 128 / 256 / 512 / 1024 px 导出。
- `renderer/public/` 下的 `favicon.svg`、`favicon.ico`、`favicon-32x32.png`、`icon.png`。

`electron-builder.yml` 的 `buildResources` 指向 `branding/assets`，Windows 与 macOS 分别显式使用 `icon.ico` 和 `icon.icns`。

## 原版归档

落地前盘点当前仓库及完整 Git 历史，没有发现旧 Logo SVG 或构建图标源文件；因此本次没有覆盖或删除旧品牌资源。已批准的提案 SVG 均原样保留。若后续找到旧版 SVG，请先原样放入 `docs/brand/archive/legacy/`，正式素材仍只从 `branding/svg/` 生成。
