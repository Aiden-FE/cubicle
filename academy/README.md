# Cubicle 学院资源目录

客户端从 [官方 GitHub Raw 清单](https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/catalog.json) 浏览资源。确认时锁定资源类型、ID、版本与 SHA-256。AgentHost 校验下载内容，再以完整目录安装到本机。角色保存版本引用，招聘将这些引用钉入员工，执行时从本机读取。

## 导入第三方技能

在「学院 → 导入技能」输入公开 GitHub 仓库（如 `owner/repo`）、目录链接或 `SKILL.md` 链接。也可以选择本机上的技能目录或父文件夹。扫描出多个技能时，可按目录分组、搜索并多选。嵌套的技能会独立列出。私有仓库可先下载到本地。

1. 核对预览中的来源、技能指令和文件清单。技能可能要求员工运行脚本，只安装信任的内容。
2. 确认后，学院保存预览时的内容。可在「已安装 → 第三方技能」找到它。GitHub 来源锁定到具体提交，本地文件不上传。
3. 可在预览时选中目标角色，一次确认安装与分配，也可以稍后从「已安装」中[批量分配](../docs/academy-bulk-management.md)。新员工会使用保存的版本，已有员工需在员工设置中显式更新。

技能说明须为 UTF-8，开头用 `---` 包围 YAML，填写 `name` 和 `description`。正文预览最多显示 65,536 个字符。技能目录中的脚本、图片和模板都会一起保存，跳过 `.git`、`.env`、`.env.*`、`node_modules`、`__pycache__` 和 `.DS_Store`。不支持符号链接。每个包最多 2048 个文件，编码打包后不超过 16 MiB。导入版本从 `0.0.1` 开始，来源或内容变化时递增，不覆盖旧版本。

第三方入口只安装技能。角色模板、MCP 配置和 pi 插件仍从官方清单安装。

## 目录格式

- [catalog.json](catalog.json) 的 `schemaVersion` 为 `1`。每个资源有 `kind`、`id`、`version`、`name`、`description`、`url`、`sha256`，插件另有 `pi`。下载地址采用 `https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/<kind>/<id>/<version>.json`。
- `categories` 是可选的中文用途分类数组，供目录筛选。按资源的主要使用场景填写，可同时归入多个分类，例如 `['研发', 'UX 设计']`。首批分类包括研发、UX 设计、自媒体、办公和产品。用途广泛或与这些分类无关的资源可省略该字段。修改分类无须重新打包资源。
- `requirements` 是可选的运行依赖说明，每项包含 `kind`、`name` 和可选的 `detail`。`kind` 支持 `cli`、`runtime`、`credential`、`service`、`host`。例如，MCP 的 `credential` 项写环境变量的名字，具体值由用户设置。安装只保存资源文件，运行依赖由用户准备。
- ID 用小写 ASCII 字母、数字和 `-` 或 `_`。版本用完整稳定版本 `MAJOR.MINOR.PATCH`。按下载包的原始 UTF-8 字节计算小写 SHA-256。发布新版时新增版本路径和独立清单条目，原版本文件保持原来的字节。
- 资源包为 UTF-8 JSON，包含 `schemaVersion: 1`、`kind`、`id` 和 `version`。以下字段因类型而异。

| 类型 | 资源包内容 |
| --- | --- |
| `skill` | `files` 将相对路径映射到 UTF-8 内容。必需 `SKILL.md`，可以包含附属文件。 |
| `mcp` | `server` 为 `stdio`（`command`、`args`、可选 `env`）或 `http`（`url`、可选 `headers`）配置。环境变量和请求头值用 `env:VAR` 引用。 |
| `plugin` | `entry` 是包内 `.mjs` 文件。`files` 收录入口及全部运行依赖。`pi` 为稳定版本、`^`、`~` 或空格连接的比较条件，例如 `>=1.8.0 <2.0.0`。清单和包中声明须一致。 |
| `role` | `name`、`description`、`persona`、可选 `tools` 及 `resources`。每个引用包含 `kind`、`id`、`version` 和 `sha256`。先安装角色引用的资源，再保存本地角色。 |

插件在角色显式启用后由 AgentHost 装载，支持 pi 工具与后台事件钩子。每个插件版本都以执行本机代码的标准审查。`workspace-location` 包提供一个查询当前工作区的工具。

GitHub MCP 示例使用 GitHub 的远程服务。`GITHUB_MCP_AUTHORIZATION` 需包含该服务预期的完整 `Authorization` 值，由启动 Cubicle 的环境提供。

## 首批 Neo 资源

盘点覆盖 Neo 的默认角色、其他角色及领域库入口，共发现 46 份不同的 `SKILL.md`。当前 Neo 安装的领域库为空，角色目录及其已物化目录中也没有 MCP 配置。目录原有的 GitHub MCP 示例继续使用公开端点，凭据通过环境变量提供。

- 技能包以 Neo 已安装的技能名选取上游资源。每包保存固定 Git 提交的源码链接和许可证。与该提交内容一致的本地文件可直接使用。其余文件取该提交的公开版本，保留配套模板、脚本、引用文件和许可证。包里保留原技能名 `prototype`，清单使用可用的资源 ID `prototype-workflow`。
- `find-skills` 来自 Vercel 的 MIT 仓库。开发角色的公开技能来自 Matt Pocock 的 MIT 仓库。`skill-creator`、`docx`、`pdf`、`pptx`、`xlsx` 的包保留 Anthropic 上游自带的 Apache-2.0 许可证。
- `web-design-engineer` 取自 [conardli/garden-skills](https://github.com/conardli/garden-skills/tree/f2d7adeaf53dcce3d0eb19cbffe8c04f4c636c2a/skills/web-design-engineer)。`jmcomic` 取自 [hect0x7/jmcomic-ai v0.1.12](https://github.com/hect0x7/jmcomic-ai/tree/27f5717962abbc75e4a156b8a959f1eb5aa35b34/src/jmcomic_ai/skills/jmcomic)。两者随包保留 MIT 许可证。使用 JMComic CLI 时，在员工环境安装 `jmcomic-ai==0.1.12` 并确保 `jmai` 可用。

运行脚本前按资源的 `requirements` 准备相应依赖。内置 Git 可用于工单工作区。文档类脚本仍使用员工工具能访问的 Python、Node.js 或办公工具。标注外部宿主的功能需要该宿主或具备等效能力的环境。

## 首批 npm 扩展

| 扩展 | 上游版本 | Cubicle 中的用法 |
| --- | --- | --- |
| `npm:pi-hermes-memory` | `0.11.0` | 分配给角色后，记忆和会话索引保存在各员工的私有目录。SQLite 使用 Cubicle 内置运行时。终端斜线命令和独立 pi 子进程回退属于上游 CLI 功能。 |
| `npm:@injaneity/pi-computer-use` | `0.5.1` | 使用随资源包提供的桌面助手。Windows 需要交互式桌面，macOS 14+ 需要辅助功能和屏幕录制权限。 |
| `npm:pi-web-access` | `0.48.0` | 默认搜索使用 Exa MCP，需要联网。可按所选服务提供凭据。浏览器 Cookie 功能需要显式配置。 |

发布前用 `node --test test/academy-native.test.mjs test/pi-adapter.test.mjs` 验证清单、全部资源包，以及三个扩展在 pi 员工会话中的加载与关闭。
