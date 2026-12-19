import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chmodSync, mkdirSync, readFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { createMcpTray } from '../src/main/mcp/tray.mjs'
import { endpoint } from '../src/main/mcp/endpoint.mjs'
import { createStatusBridge } from '../src/main/mcp/bridge.mjs'
import { createConnection } from 'node:net'

function fixture(t, approve) {
  const home = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'dp-'))
  const local = endpoint(home)
  let reads = 0
  const bridge = createStatusBridge({
    home, approve, readStatus: () => ({ connected: true, reads: ++reads }),
    onFailure: () => assert.fail('Failed to start bridge'),
  })
  t.after(() => {
    bridge.stop()
    rmSync(home, { recursive: true, force: true })
  })
  async function ready() {
    for (let i = 0; i < 100 && !existsSync(local.discovery); i++) await delay(10)
    assert.ok(existsSync(local.discovery))
    if (process.platform !== 'win32') assert.equal(statSync(local.directory).mode & 0o777, 0o700)
  }
  return { home, local, bridge, ready, start() { bridge.start(); return ready() }, reads: () => reads }
}

async function clientFor(t, home) {
  const client = new Client({ name: 'drawpen-test', version: '1' })
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('./server.mjs', import.meta.url))],
    env: { HOME: home, USERPROFILE: home },
  }))
  t.after(() => client.close())
  return client
}

test('tray is off by default without reading app state', () => {
  const tray = createMcpTray({ readStatus: assert.fail })
  assert.equal(tray.menuItem().checked, false)
  tray.stop()
})

test('official stdio client discovers only status, grants per connection and revokes live access', async t => {
  let prompts = 0
  const f = fixture(t, async () => ++prompts > 1)
  const client = await clientFor(t, f.home)
  const call = async () => (await client.callTool({ name: 'get_status', arguments: {} })).structuredContent
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['get_status'])
  assert.equal((await call()).code, 'APP_UNAVAILABLE')
  assert.equal(existsSync(f.local.directory), false)
  await f.start()
  assert.equal((await client.callTool({ name: 'get_status', arguments: { screenshot: true } })).isError, true)
  assert.equal(prompts, 0)
  assert.equal((await call()).code, 'PERMISSION_DENIED')
  assert.equal(f.reads(), 0)
  assert.equal((await call()).reads, 1)
  assert.equal((await call()).reads, 2)
  assert.equal(prompts, 2)
  f.bridge.stop()
  assert.equal(existsSync(f.local.discovery), false)
  assert.equal((await call()).code, 'APP_UNAVAILABLE')
  await f.start()
  assert.equal((await call()).reads, 3)
  assert.equal(prompts, 3)
})

test('stop during approval prevents late reads', async t => {
  const prompt = Promise.withResolvers()
  const answer = Promise.withResolvers()
  const f = fixture(t, () => { prompt.resolve(); return answer.promise })
  await f.start()
  const client = await clientFor(t, f.home)
  const pending = client.callTool({ name: 'get_status', arguments: {} })
  await prompt.promise
  f.bridge.stop()
  answer.resolve(true)
  assert.equal((await pending).structuredContent.code, 'APP_UNAVAILABLE')
  assert.equal(f.reads(), 0)
})

test('unknown local commands cannot access the app', async t => {
  const f = fixture(t, assert.fail)
  await f.start()
  const { id, token } = JSON.parse(readFileSync(f.local.discovery, 'utf8'))
  const socket = createConnection(f.local.address(id))
  socket.write('X' + token)
  await once(socket, 'close')
  assert.equal(f.reads(), 0)
})

test('tray toggle enables only the approved connection and disables the listener', async t => {
  const f = fixture(t, assert.fail)
  let prompts = 0
  const tray = createMcpTray({
    home: f.home,
    dialog: {
      showMessageBox(options) {
        prompts++
        assert.equal(options.defaultId, 0)
        return { response: 1 }
      },
      showErrorBox: assert.fail,
    },
    refresh() {},
    readStatus: () => ({ connected: true }),
  })
  t.after(tray.stop)
  const client = await clientFor(t, f.home)
  tray.menuItem().click()
  await f.ready()
  assert.equal(tray.menuItem().checked, true)
  const request = { name: 'get_status', arguments: {} }
  assert.equal((await client.callTool(request)).structuredContent.connected, true)
  const second = await clientFor(t, f.home)
  assert.equal((await second.callTool(request)).structuredContent.connected, true)
  assert.equal(prompts, 2)
  tray.menuItem().click()
  assert.equal(tray.menuItem().checked, false)
  for (const caller of [client, second]) {
    assert.equal((await caller.callTool(request)).structuredContent.code, 'APP_UNAVAILABLE')
  }
})

test('unprotected Unix directory fails closed without replacing files', { skip: process.platform === 'win32' }, t => {
  const f = fixture(t, assert.fail)
  mkdirSync(f.local.directory)
  chmodSync(f.local.directory, 0o755)
  let failures = 0
  const bridge = createStatusBridge({
    home: f.home, approve: assert.fail, readStatus: assert.fail, onFailure: () => failures++,
  })
  t.after(bridge.stop)
  bridge.start()
  assert.equal(bridge.enabled, false)
  assert.equal(failures, 1)
  assert.equal(existsSync(f.local.discovery), false)
})
