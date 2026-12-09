# Cubicle 学院资源目录

客户端从 [官方 GitHub Raw 清单](https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/catalog.json) 浏览资源。确认时锁定资源类型、ID、版本与 SHA-256。AgentHost 校验下载内容，再以完整目录安装到本机。角色保存版本引用，招聘将这些引用钉入员工，执行时从本机读取。

## 目录格式

- [catalog.json](catalog.json) 的 `schemaVersion` 为 `1`。每个资源有 `kind`、`id`、`version`、`name`、`description`、`url`、`sha256`，插件另有 `pi`。下载地址采用 `https://raw.githubusercontent.com/Aiden-FE/cubicle/main/academy/resources/<kind>/<id>/<version>.json`。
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

发布前用 `node --test test/academy-native.test.mjs` 验证清单、资源包及引用。
