import { createStatusBridge } from './bridge.mjs'

export function createMcpTray({ dialog, readStatus, refresh, home }) {
  const bridge = createStatusBridge({
    home, readStatus,
    async approve() {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: 'DrawPen MCP',
        message: 'Allow this local connection to read DrawPen status?',
        detail: 'Only allow if you just requested get_status. Shares app mode and display geometry until disconnect or tray disable. No screenshots or drawing access.',
        buttons: ['Deny', 'Allow this connection'],
        defaultId: 0,
        cancelId: 0,
      })
      return response === 1
    },
    onFailure() {
      refresh()
      dialog.showErrorBox('DrawPen MCP', 'Cannot open the local status service. Check permissions on ~/.drawpen-mcp.')
    },
  })
  return {
    stop: bridge.stop,
    menuItem: () => ({
      label: 'MCP (Read-only Status)',
      type: 'checkbox',
      checked: bridge.enabled,
      click() {
        if (bridge.enabled) bridge.stop()
        else bridge.start()
        refresh()
      },
    }),
  }
}
