# 学院 · 施工切片（Cubicle 侧）

> 决策见 [`../map.md`](../map.md) 与 [`../issues/`](../issues/)；这里只回答「下一步做什么」。
> 票头三行 `**What to build:**` / `**Blocked by:**` / `**Status:**`；状态词 `ready-for-agent | in-progress | done`。
> **取票**：编号最小 + `Blocked by` 全部 done；动手前 `Status` 改 `in-progress`；完工勾验收项 + `## Answer`。

| # | 票 | Blocked by |
|---|---|---|
| 01 | [学院数据层](01-academy-data-layer.md) | — |
| 02 | [资源装配](02-resource-assembly.md) | 01 |
| 03 | [学院浮层](03-academy-panel.md) | 01 |
| 04 | [`e2e:15` 正反断言](04-e2e-15.md) | 01, 02, 03 |
| 05 | [学院技能管理](05-skill-management.md) | 03 |
| 06 | [学院浏览与第三方技能](06-external-skills.md) | 05 |
| 07 | [角色资源摘要与双栏选择器](07-role-resource-picker.md) | 06 |
| 08 | [MCP 连接器管理与公司凭据](08-mcp-connectors.md) | 06 |
| 09 | [角色工具授权与执行](09-mcp-grants.md) | 07, 08 |
| 10 | [版本升级与资源归档](10-resource-lifecycle.md) | 09 |
| 11 | [角色包导出与预检](11-role-export.md) | 09 |
| 12 | [角色包导入与依赖修复](12-role-import.md) | 10, 11 |
| 13 | [官方技能批量安装](13-bulk-install.md) | 06 |
| 14 | [第三方技能批量导入](14-bulk-import.md) | 13 |
| 15 | [批量分配与角色技能编辑](15-bulk-assignment.md) | 07, 10, 14 |
| 16 | [跨角色能力配置](16-bulk-capabilities.md) | 09, 15 |
| 17 | [后台队列与恢复](17-batch-queue.md) | 16 |
| 18 | [操作历史与撤销](18-batch-undo.md) | 17 |

07–12 以[学院角色配置与分享](../../../docs/academy-roles.md)和 [Cubicle 原生学院](../../cubicle/issues/17-embedded-pi-academy-git.md)为准。07 与 08 都可从 06 开始。下方 Neo 依赖仅涉及历史方案。

13–18 对应[学院批量管理设计与验收索引](../../../docs/academy-bulk-management.md#决策与验收索引)及 [ADR 0007](../../../docs/adr/0007-academy-batch-results-and-undo.md)。从 13 号票开始，复用当前学院的技能安装、角色配置与授权能力。

## 跨仓库依赖

**范围以 [`SCOPE.md`](SCOPE.md) 为准：`neo/` 只读，`~/.neo` 只读。**

Neo 侧 01–04 已由 lead 恢复并逐项复验（Neo `894e5bf`；`pnpm verify` 40 文件 / 650 测试绿；T1–T5 在临时 `NEO_HOME` 上手打通过）。导出命令：

```
neo materialize --role R --agent pi --out DIR --no-auth --agent-models --json
```

- `--out` 必须是**专用子目录**（`root.json` marker 认领；指向已有 agent 根 → exit 1）。
- **恒传 `--no-auth`**：凭据由 Cubicle 自己管，导出目录不得出现 `auth.json`。
- **恒传 `--agent-models`**：模型来自 Cubicle 的模型库，导出不渲染 `models.json` / `settings.json`。
- `--json` 清单：`skills[{name,hash,source}]`、`mcp{file,servers,envRefs}`（`envRefs` = `server → key → VAR` 的**引用**，不含值，MCP 启动时由宿主注入）、`model{file,providers,default,owner,reason}`、`authExcluded`、`hash`。
- MCP 的 `env:VAR` **不再要求导出进程里存在该变量**（T2 已修），引用从 `envRefs` 读。

## 别再想的事

- 不做公司级能力覆盖（02 票已废）。
- 不做离线安装（联网 `npx skills`）。
- 不写 `~/.neo`（唯一写者是 Neo CLI）。
