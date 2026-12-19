# DrawPen MCP · M2

M2 包含 M1 的状态查询，并增加指定屏幕截图和覆盖层显隐。没有绘图、清空、点击或键盘输入工具。切换 M1/M2 分支后请同时重启 DrawPen 和客户端的 stdio 适配器，两版内部通信格式不同。

| 工具 | 行为 |
|---|---|
| `get_status({})` | 读取模式、屏幕、缩放和授权信息。只读授权按连接生效，不能用于批准截图 |
| `take_screenshot({displayId?})` | 每次单独确认后截取一块完整屏幕，默认选择主绘图窗口所在屏。可传 `get_status` 返回的字符串 ID |
| `hide_whiteboard({})` | 经确认暂时隐藏绘图窗口、常显窗口和浮动工具栏，保留画布，允许操作下层应用 |
| `show_whiteboard({})` | 经确认恢复先前由 MCP 隐藏的窗口。重复显隐返回 `changed:false` |

**截图会传给 MCP 客户端。** 请先移开敏感内容。DrawPen 不写入文件、剪贴板或日志。客户端和模型服务可能保留图像。截图期间仅暂时隐藏标注窗口与浮动工具栏，其他可见窗口（含设置窗口）仍可能出现在图中。没有匹配的屏幕来源时拒绝取图，不按分辨率猜测。

PNG 在 MCP 的 image 内容块中返回，最大 24 MiB。结构化结果含 `captureId`、`displayId`、`imageWidth`、`imageHeight`、`logicalBounds`、`drawableBounds` 和 `layoutVersion`。例如截图像素 u 对应全局逻辑横坐标 `logicalBounds.x + u * logicalBounds.width / imageWidth`，纵坐标同理。非当前屏的可绘区域按工作区估计。截图不移动当前绘图窗口。

## 本地运行

需要包含本分支改动的 DrawPen、Node.js 22.22 和支持 stdio 的 MCP 客户端，三者位于同一用户的桌面会话。保留仓库目录结构，适配器使用 `../src/main/mcp/endpoint.mjs`。依赖装在独立目录中，使用 Bun 1.3.5 生成的锁文件。

从仓库根目录安装和测试：

```sh
(cd mcp && bun install --frozen-lockfile --ignore-scripts)
node --test --test-timeout=10000 mcp/*.test.mjs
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

1. 在 DrawPen 托盘菜单勾选 **MCP (Local)**。默认关闭，重启应用后需重新开启。
2. 在客户端调用 `get_status`。仅在自己刚刚发起请求时选择 **Allow this connection**。本机连接的应用身份未经认证，意外提示请选择 **Deny**。
3. 状态查询授权断开后失效。每次截图和实际显隐变更均须另行授权。取消托盘勾选会关闭所有连接并撤销授权。工具仍可被客户端发现，但无法读取状态。

## 本地验收

1. 手绘一条线，开启“隐藏时自动清空”。调用截图，确认返回图中没有旧线条，原画布仍有线条。再拒绝一次截图，检查窗口状态与剪贴板。
2. 分别连续调用两次隐藏、两次恢复，检查下层窗口可操作，手绘线不丢失。手动切换原生模式优先于先前的 MCP 隐藏状态。
3. 双屏时分别传入两个显示器 ID。截图中的桌面应各自匹配。用 1× 和 2× 屏幕核对图片实际像素与逻辑尺寸。
4. 关闭托盘开关，确认现有连接失效。核对原快捷键、手绘、撤销和手动截图导出。

## 故障排查

| 返回码 | 处理 |
|---|---|
| APP_UNAVAILABLE | 确认应用已启动并已勾选托盘开关。检查双方是否使用同一主目录。Unix 下私有目录应属于当前用户且权限为 0700 |
| PERMISSION_DENIED | 用户拒绝，停止请求，获得同意后再试 |
| BUSY | 完成当前编辑、缩放或待确认请求后重试 |
| SCREEN_PERMISSION | 在系统设置中授予 DrawPen 屏幕录制权限 |
| DISPLAY_NOT_FOUND | 检查屏幕 ID。系统未提供唯一映射时不支持此屏 |
| STALE_CAPTURE | 显示布局或模式已变，刷新状态并重新截图 |
| CAPTURE_TIMEOUT / CAPTURE_FAILED | 检查系统选屏弹窗、权限和捕获服务 |
| IMAGE_TOO_LARGE | 降低目标屏幕的分辨率 |
| TIMEOUT | 等待超过 40 秒。处理原弹窗后重新发起请求 |

启用后主进程通过 Unix 域套接字或 Windows 命名管道提供本地通信，不监听 TCP。用户目录下的 `.drawpen-mcp/session` 包含临时连接信息，禁止复制进客户端配置或日志。关闭时清理会话文件，旧标识失效。Windows 依赖用户主目录的访问控制。Unix 套接字路径超过 103 字节时拒绝开启。

自动化测试使用官方 MCP 客户端、真实 stdio 子进程和本地连接，模拟 Electron 授权弹窗、窗口和显示器。
