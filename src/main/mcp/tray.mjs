import { createBridge } from './bridge.mjs'
import { DesktopError } from './desktop.mjs'

export function createMcpTray({ dialog, readStatus, refresh, home, desktop, editing = () => false }) {
  async function ask(message, detail, signal) {
    if (await editing()) throw new DesktopError('BUSY')
    signal.throwIfAborted()
    const { response } = await dialog.showMessageBox({
      type: 'question', title: 'DrawPen MCP', message, detail,
      buttons: ['Deny', 'Allow'], defaultId: 0, cancelId: 0,
    })
    signal.throwIfAborted()
    if (response === 1 && await editing()) throw new DesktopError('BUSY')
    return response === 1
  }

  const bridge = createBridge({
    home,
    readStatus,
    approve: signal => ask('Allow this connection to read DrawPen status?',
      'Only allow if you requested get_status. Shares app mode and display geometry until disconnect.', signal),
    async execute(tool, displayId, signal) {
      if (tool === 'take_screenshot') {
        const target = desktop.prepare(displayId)
        if (!await ask(`Share one full screenshot of ${target.label} (${target.id})?`,
          'All visible desktop content on this display will be sent to the MCP client. Only allow if you requested this screenshot.', signal)) {
          throw new DesktopError('PERMISSION_DENIED')
        }
        signal.throwIfAborted()
        return target.capture(signal)
      }
      if (tool !== 'hide_whiteboard' && tool !== 'show_whiteboard') throw new DesktopError('UNSUPPORTED_MODE')
      const hide = tool === 'hide_whiteboard'
      if (desktop.hidden === hide) return { result: { changed: false } }
      if (!await ask(hide ? 'Hide DrawPen overlays?' : 'Restore DrawPen overlays?',
        'Only allow if you requested this visibility change. Drawings are preserved.', signal)) {
        throw new DesktopError('PERMISSION_DENIED')
      }
      signal.throwIfAborted()
      return { result: desktop.setHidden(hide) }
    },
    onFailure() {
      desktop?.reset()
      refresh()
      dialog.showErrorBox('DrawPen MCP', 'Cannot open the local service. Check permissions on ~/.drawpen-mcp.')
    },
  })

  function stop(options) {
    bridge.stop()
    desktop?.reset(options)
  }

  return {
    stop,
    menuItem: () => ({
      label: 'MCP (Local)',
      type: 'checkbox',
      checked: bridge.enabled,
      click() {
        if (bridge.enabled) stop()
        else bridge.start()
        refresh()
      },
    }),
  }
}
