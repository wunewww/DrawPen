# DrawPen MCP · M1

M1 只提供 `get_status({})`。授权后返回应用模式、覆盖层可见性、当前显示器 ID、各屏逻辑范围与工作区、缩放倍率和可用工具。权限字段表示本次 MCP 连接的权限，不代表操作系统录屏权限。本版没有截图、绘图或模拟输入能力。

## 本地运行

需要包含本分支改动的 DrawPen、Node.js 22.22 和支持 stdio 的 MCP 客户端，三者位于同一用户的桌面会话。保留仓库目录结构，适配器使用 `../src/main/mcp/endpoint.mjs`。依赖装在独立目录中，使用 Bun 1.3.5 生成的锁文件。

从仓库根目录安装和测试：

```sh
(cd mcp && bun install --frozen-lockfile --ignore-scripts)
node --test --test-timeout=10000 mcp/server.test.mjs
```

在客户端配置中按实际安装位置替换两个绝对路径：

```json
{
  "mcpServers": {
    "drawpen": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/DrawPen/mcp/server.mjs"]
    }
  }
}
```

1. 在 DrawPen 托盘菜单勾选 **MCP (Read-only Status)**。默认关闭，重启应用后需重新开启。
2. 在客户端调用 `get_status`。仅在自己刚刚发起请求时选择 **Allow this connection**。本机连接的应用身份未经认证，意外提示请选择 **Deny**。
3. 一个连接授权一次，断开后失效。取消托盘勾选会关闭所有连接并撤销授权。工具仍可被客户端发现，但无法读取状态。

## 故障排查

| 返回码 | 处理 |
|---|---|
| APP_UNAVAILABLE | 确认应用已启动并已勾选托盘开关。检查双方是否使用同一主目录。Unix 下私有目录应属于当前用户且权限为 0700 |
| PERMISSION_DENIED | 用户拒绝，停止请求，获得同意后再试 |
| BUSY | 另一个连接在等待用户确认，稍后再试 |
| TIMEOUT | 等待超过 40 秒。处理原弹窗后重新发起请求 |

启用后主进程通过 Unix 域套接字或 Windows 命名管道提供本地通信，不监听 TCP。用户目录下的 `.drawpen-mcp/session` 包含临时连接信息，禁止复制进客户端配置或日志。关闭时清理会话文件，旧标识失效。Windows 依赖用户主目录的访问控制。Unix 套接字路径超过 103 字节时拒绝开启。

自动化测试使用官方 MCP 客户端、真实 stdio 子进程和本地连接，模拟 Electron 授权弹窗与状态数据。实机回归需分别在开关关闭、开启和撤销后核对托盘菜单、原快捷键、手绘、撤销和手动截图。核对显示器信息时应同时检查指针模式、绘图模式和缩放模式。
