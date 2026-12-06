# dsh-tool-fold

让 DeepSeek Harness **更省、更快**。

工具装多了以后，每次对话都会把所有工具说明一起发出去，又慢又费钱。这个插件每轮只发送核心工具，其他工具先收起来；AI 需要时自己调用 `add_tool` 打开，下一轮就能用。

装完即用，不用配置。

## 安装

```bash
dsh plugin add github:ximimangya/dsh-tool-fold
```

然后重启一次 DSH 引擎。

## 效果

- 工具多的会话，每轮输入 token 能减少一半以上
- 中转站、慢模型的首字明显更快
- 所有工具都还在，只是不常用的先不发送完整说明

## 设置

重启后打开 **设置 → 插件 → dsh-tool-fold**：

- **搜索与快速筛选**：支持按工具名或描述实时过滤
- **手动添加任意工具**：可直接输入未列出或自定义工具名（如 `skill`、`mcp__...`）一键添加并折叠
- **勾选 = 折叠**（不随请求发送完整定义，AI 需要时用 `add_tool` 打开）
- **不勾选 = 始终可见**
- 改完点**保存**，配置即时保存落盘并生效

默认只保留核心工具：`add_tool`、`advanced_search`、`ask_user_question`、`bash`、`read`、`write`、`edit`、`glob`、`grep`、`web_fetch`、`web_search`、`todo_write`；**核心之外的工具默认全部折叠**，不需要预先知道装了哪些插件。

也可以不打开设置页，直接写配置：

```yaml
- id: tool-fold
  config:
    folded: [subagent, workflow, weather]   # 折叠这些
```

## 常见问题

**工具会丢吗？**
不会。折叠只是暂时不发送完整说明，工具本身还装着。AI 需要时会先 `add_tool("工具名")`，下一轮就能正常调用。

**旧版本 DSH 能用吗？**
能。不支持折叠的版本会什么都不折，也不会影响发消息。

## License

MIT
