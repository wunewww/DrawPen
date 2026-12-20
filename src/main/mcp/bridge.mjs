import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { DesktopError } from './desktop.mjs'
import { endpoint, tools, displayPattern } from './endpoint.mjs'

// One grant per live connection. No persisted approvals or renderer RPC.
export function createBridge({ home, approve, readStatus, execute, onFailure }) {
  let current
  let busy = false

  function stop() {
    if (!current) return
    const { server, clients, file } = current
    current = undefined
    for (const client of clients) client.destroy()
    server.close()
    if (file) {
      try { unlinkSync(file) } catch { /* A stale identifier grants no access. */ }
    }
  }

  function accept(session, socket) {
    if (session !== current) return socket.destroy()
    const controller = new AbortController()
    socket.on('close', () => controller.abort())
    session.clients.add(socket)
    socket.on('close', () => session.clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(45000, () => socket.destroy())
    let granted = false
    let buffer = ''
    let pending = false

    // One bounded JSON line per request. Never dispatch arbitrary IPC channels.
    socket.on('data', async bytes => {
      if (pending || buffer.length + bytes.length > 512) return socket.destroy()
      buffer += bytes.toString('latin1')
      if (!buffer.endsWith('\n')) return
      let request
      try { request = JSON.parse(buffer) } catch { return socket.destroy() }
      buffer = ''
      const { token, tool, displayId } = request ?? {}
      if (typeof token !== 'string' || Buffer.byteLength(token) !== session.token.length ||
          !timingSafeEqual(Buffer.from(token), session.token) || !tools.includes(tool) ||
          (displayId !== undefined && (tool !== 'take_screenshot' ||
            typeof displayId !== 'string' || !displayPattern.test(displayId)))) return socket.destroy()
      if (busy) return socket.end('{"error":"BUSY"}\n')
      busy = pending = true
      try {
        let response
        if (tool === 'get_status') {
          if (!granted) granted = await approve(controller.signal)
          if (!granted) throw new DesktopError('PERMISSION_DENIED')
          if (socket.destroyed || current !== session) return
          response = { result: readStatus() }
        } else {
          response = await execute(tool, displayId, controller.signal)
        }
        if (socket.destroyed || current !== session) return
        socket.setTimeout(0)
        socket.write(JSON.stringify(response) + '\n')
      } catch (error) {
        const code = error instanceof DesktopError ? error.message : 'CAPTURE_FAILED'
        if (!socket.destroyed) socket.end(JSON.stringify({ error: code }) + '\n')
      } finally {
        busy = pending = false
      }
    })
  }

  function start() {
    if (current) return
    const server = createServer(socket => accept(session, socket))
    server.maxConnections = 8
    const session = { server, clients: new Set() }
    current = session
    function fail() {
      if (current !== session) return
      stop()
      onFailure()
    }
    server.on('error', fail)
    try {
      const local = endpoint(home)
      mkdirSync(local.directory, { recursive: true, mode: 0o700 })
      local.checkDirectory()
      const id = randomUUID()
      const token = randomUUID()
      session.token = Buffer.from(token)
      server.listen(local.address(id), () => {
        if (current !== session) return
        try {
          const temporary = local.discovery + '.' + id
          writeFileSync(temporary, JSON.stringify({ id, token }), { flag: 'wx', mode: 0o600 })
          session.file = temporary
          renameSync(session.file, local.discovery)
          session.file = local.discovery
        } catch { fail() }
      })
    } catch { fail() }
  }

  return { start, stop, get enabled() { return Boolean(current) } }
}
