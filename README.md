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

## 默认折叠哪些

默认保留核心工具：`add_tool`、`advanced_search`、`ask_user_question`、`bash`、`read`、`write`、`edit`、`glob`、`grep`、`web_fetch`、`web_search`、`todo_write`。

默认折叠：子代理、工作流、任务、定时任务、目标、扩展搜索、研究、天气、生图看图、MCP 资源、插件管理、`skill`、`present` 等。

想调整时，在 DSH 的插件配置里写：

```yaml
- id: tool-fold
  config:
    folded: [mcp__phone__open]   # 额外折叠
    unfold: [weather]            # 从默认折叠里放出来
```

## 常见问题

**工具会丢吗？**
不会。折叠只是暂时不发送完整说明，工具本身还装着。AI 需要时会先 `add_tool("工具名")`，下一轮就能正常调用。

**旧版本 DSH 能用吗？**
能。不支持折叠的版本会什么都不折，也不会影响发消息。

## License

MIT
