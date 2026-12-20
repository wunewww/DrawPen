import { readFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { endpoint } from '../src/main/mcp/endpoint.mjs'

const recovery = {
  APP_UNAVAILABLE: 'Open DrawPen and enable MCP (Read-only Status) in the tray, then retry.',
  PERMISSION_DENIED: 'The status request was denied. Ask the user before retrying.',
  BUSY: 'Another approval is pending. Retry after it finishes.',
  TIMEOUT: 'Status request timed out. Check the DrawPen approval dialog.',
}

function failure(code) {
  return {
    isError: true,
    content: [{ type: 'text', text: recovery[code] }],
    structuredContent: { code, tool: 'get_status', hint: recovery[code] },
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

function requestStatus() {
  return new Promise(resolve => {
    if (!connection || connection.socket.destroyed) connection = connect()
    const { socket, token } = connection
    let buffer = ''
    const timer = setTimeout(() => finish(failure('TIMEOUT')), 40000)
    function disconnected() {
      finish(failure('APP_UNAVAILABLE'))
    }
    function finish(result) {
      clearTimeout(timer)
      socket.off('close', disconnected)
      socket.off('data', receive)
      if (result.isError) socket.destroy()
      resolve(result)
    }
    function receive(chunk) {
      buffer += chunk
      if (buffer.length > 65536) return disconnected()
      if (!buffer.endsWith('\n')) return
      try {
        const { error, status } = JSON.parse(buffer)
        if (error === 'PERMISSION_DENIED' || error === 'BUSY') return finish(failure(error))
        if (status?.connected !== true) return disconnected()
        finish({ content: [{ type: 'text', text: JSON.stringify(status) }], structuredContent: status })
      } catch { disconnected() }
    }
    socket.once('close', disconnected)
    socket.on('data', receive)
    socket.write('S' + token)
  })
}

const server = new McpServer({ name: 'drawpen', version: '0.1.0' })
server.registerTool('get_status', {
  description: 'Read DrawPen connection, permissions, mode and display geometry. First access requests local approval. No screenshot is taken.',
  inputSchema: z.strictObject({}),
  annotations: { readOnlyHint: true, openWorldHint: false },
}, () => {
  pending ??= requestStatus().catch(() => failure('APP_UNAVAILABLE')).finally(() => { pending = undefined })
  return pending
})

process.stdin.once('end', () => connection?.socket.destroy())
await server.connect(new StdioServerTransport())
