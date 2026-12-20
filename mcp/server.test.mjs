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
import { createBridge } from '../src/main/mcp/bridge.mjs'
import { createConnection } from 'node:net'

function fixture(t, approve) {
  const home = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'dp-'))
  const local = endpoint(home)
  let reads = 0
  const bridge = createBridge({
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

test('official stdio client discovers M2 tools, grants per connection and revokes live access', async t => {
  let prompts = 0
  const f = fixture(t, async () => ++prompts > 1)
  const client = await clientFor(t, f.home)
  const call = async () => (await client.callTool({ name: 'get_status', arguments: {} })).structuredContent
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['get_status', 'take_screenshot', 'hide_whiteboard', 'show_whiteboard'])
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
  socket.write(JSON.stringify({ token, tool: 'draw_batch' }) + '\n')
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
  const bridge = createBridge({
    home: f.home, approve: assert.fail, readStatus: assert.fail, onFailure: () => failures++,
  })
  t.after(bridge.stop)
  bridge.start()
  assert.equal(bridge.enabled, false)
  assert.equal(failures, 1)
  assert.equal(existsSync(f.local.discovery), false)
})

test('M2 status approval never grants capture, images and metadata reach the SDK client', async t => {
  const f = fixture(t, assert.fail)
  const decisions = [1, 0, 1, 1, 1]
  const data = Buffer.alloc(100000).toString('base64')
  let captures = 0
  const desktop = {
    hidden: false,
    reset() {},
    setHidden(hidden) {
      this.hidden = hidden
      return { changed: true }
    },
    prepare(id) {
      assert.equal(id, '42')
      return {
        id, label: 'Test display',
        capture() {
          captures++
          return { data, result: { displayId: id, imageWidth: 640, imageHeight: 480 } }
        },
      }
    },
  }
  const tray = createMcpTray({
    home: f.home, desktop, readStatus: () => ({ connected: true }), refresh() {},
    dialog: { showMessageBox: () => ({ response: decisions.shift() }), showErrorBox: assert.fail },
  })
  t.after(tray.stop)
  tray.menuItem().click()
  await f.ready()
  const client = await clientFor(t, f.home)
  const call = (name, args = {}) => client.callTool({ name, arguments: args })
  assert.ok((await call('get_status')).structuredContent.connected)
  assert.equal((await call('take_screenshot', { displayId: '42' })).structuredContent.code, 'PERMISSION_DENIED')
  assert.equal(captures, 0)
  const image = await call('take_screenshot', { displayId: '42' })
  assert.equal(image.structuredContent.displayId, '42')
  assert.deepEqual(image.content[1], { type: 'image', mimeType: 'image/png', data })
  assert.equal((await call('hide_whiteboard')).structuredContent.changed, true)
  assert.equal((await call('hide_whiteboard')).structuredContent.changed, false)
  assert.equal((await call('show_whiteboard')).structuredContent.changed, true)
  assert.equal(decisions.length, 0)
})

test('active editing prevents native approval dialogs and window changes', async t => {
  const f = fixture(t, assert.fail)
  const tray = createMcpTray({
    home: f.home, readStatus: assert.fail, refresh() {}, editing: () => true,
    desktop: { hidden: false, setHidden: assert.fail, reset() {} },
    dialog: { showMessageBox: assert.fail, showErrorBox: assert.fail },
  })
  t.after(tray.stop)
  tray.menuItem().click()
  await f.ready()
  const client = await clientFor(t, f.home)
  for (const name of ['get_status', 'hide_whiteboard']) {
    const reply = await client.callTool({ name, arguments: {} })
    assert.equal(reply.structuredContent.code, 'BUSY')
  }
})
