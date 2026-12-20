import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { endpoint, displayPattern } from '../src/main/mcp/endpoint.mjs'

const recovery = {
  APP_UNAVAILABLE: 'Open DrawPen and enable MCP (Local) in the tray, then retry.',
  SCREEN_PERMISSION: 'Grant DrawPen screen recording permission in system settings.',
  DISPLAY_NOT_FOUND: 'Cannot identify this display uniquely. Check get_status and select another display.',
  STALE_CAPTURE: 'The desktop changed. Check get_status and retry.',
  CAPTURE_FAILED: 'Could not capture the desktop. Check screen permissions.',
  CAPTURE_TIMEOUT: 'Screen capture timed out. Check the system screen picker.',
  IMAGE_TOO_LARGE: 'Choose a display with a lower resolution.',
  PERMISSION_DENIED: 'The request was denied. Ask the user before retrying.',
  BUSY: 'Finish editing, zooming or responding to pending requests, then retry.',
  TIMEOUT: 'Request timed out. Check the DrawPen approval dialog.',
}

function failure(tool, code) {
  return {
    isError: true,
    content: [{ type: 'text', text: recovery[code] }],
    structuredContent: { code, tool, hint: recovery[code] },
  }
}

let connection
let pending

function connect() {
  const local = endpoint()
  local.checkDirectory()
  const { id, token } = JSON.parse(readFileSync(local.discovery, 'utf8'))
  const address = local.address(id)
  const socket = createConnection(address)
  socket.setEncoding('utf8')
  socket.on('error', () => socket.destroy())
  return { socket, token }
}

function request(tool, args, signal) {
  return new Promise(resolve => {
    if (!connection || connection.socket.destroyed) connection = connect()
    const { socket, token } = connection
    const chunks = []
    let length = 0
    const cancel = () => finish(failure(tool, 'TIMEOUT'))
    signal.addEventListener('abort', cancel)
    const timer = setTimeout(() => finish(failure(tool, 'TIMEOUT')), 40000)
    function disconnected() {
      finish(failure(tool, 'APP_UNAVAILABLE'))
    }
    function finish(result) {
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
      socket.off('close', disconnected)
      socket.off('data', receive)
      if (result.isError) socket.destroy()
      resolve(result)
    }
    function receive(chunk) {
      chunks.push(chunk)
      length += chunk.length
      if (length > 34 * 1024 * 1024) return disconnected()
      if (!chunk.endsWith('\n')) return
      try {
        const { error, result, data } = JSON.parse(chunks.join(''))
        if (Object.hasOwn(recovery, error)) return finish(failure(tool, error))
        if (!result) return disconnected()
        const content = [{ type: 'text', text: JSON.stringify(result) }]
        if (tool === 'take_screenshot') content.push({ type: 'image', mimeType: 'image/png', data })
        finish({ content, structuredContent: result })
      } catch { disconnected() }
    }
    socket.once('close', disconnected)
    socket.on('data', receive)
    socket.write(JSON.stringify({ tool, token, displayId: args.displayId }) + '\n')
  })
}

const server = new McpServer({ name: 'drawpen', version: '0.1.0' })
function register(tool, description, shape = {}) {
  server.registerTool(tool, {
    description,
    inputSchema: z.strictObject(shape),
    annotations: { readOnlyHint: tool === 'get_status' || tool === 'take_screenshot' },
  }, async (args, { signal }) => {
    if (pending) return failure(tool, 'BUSY')
    pending = true
    try { return await request(tool, args, signal) }
    catch { return failure(tool, 'APP_UNAVAILABLE') }
    finally { pending = false }
  })
}

register('get_status', 'Read DrawPen mode, permissions and display geometry. No image is taken.')
register('take_screenshot', 'Share one full display without DrawPen overlays after explicit user approval. Defaults to the current display.', {
  displayId: z.string().regex(displayPattern).optional(),
})
register('hide_whiteboard', 'Temporarily hide DrawPen overlays while preserving drawings.')
register('show_whiteboard', 'Restore overlays previously hidden through MCP.')

process.stdin.once('end', () => connection?.socket.destroy())
await server.connect(new StdioServerTransport())
