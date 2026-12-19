import { randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { endpoint } from './endpoint.mjs'

// One grant per live connection. No persisted approvals or renderer RPC.
export function createStatusBridge({ home, approve, readStatus, onFailure }) {
  let current
  let prompting = false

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
    session.clients.add(socket)
    socket.on('close', () => session.clients.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(45000, () => socket.destroy())
    let granted = false
    const request = Buffer.alloc(session.request.length)
    let offset = 0

    function reject(code) {
      socket.end(JSON.stringify({ error: code }) + '\n', () => socket.destroy())
    }

    // Fixed-size status request. A pipe name alone must not trigger a prompt.
    socket.on('data', async bytes => {
      if (bytes.length > request.length - offset) return socket.destroy()
      offset += bytes.copy(request, offset)
      if (offset < request.length) return
      if (!timingSafeEqual(request, session.request)) return socket.destroy()
      offset = 0
      socket.pause()
      try {
        if (!granted) {
          if (prompting) return reject('BUSY')
          prompting = true
          try { granted = await approve() } finally { prompting = false }
          if (!granted) return reject('PERMISSION_DENIED')
          socket.setTimeout(0)
        }
        if (socket.destroyed || current !== session) return
        socket.write(JSON.stringify({ status: readStatus() }) + '\n', () => socket.resume())
      } catch {
        socket.destroy()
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
      session.request = Buffer.from('S' + token)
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
