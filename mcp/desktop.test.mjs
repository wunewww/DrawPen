import test from 'node:test'
import assert from 'node:assert/strict'
import { createDesktop } from '../src/main/mcp/desktop.mjs'

function overlay(visible, focused = false) {
  return {
    isVisible: () => visible,
    isDestroyed: () => false,
    isFocused: () => focused,
    hide() { visible = focused = false },
    showInactive() { visible = true },
    focus() { focused = true },
    getContentBounds: () => ({ x: -640, y: 24, width: 640, height: 456 }),
  }
}

function createFixture(options = {}) {
  const windows = [overlay(true, true), overlay(false), overlay(true)]
  const display = { id: 7, bounds: { x: -640, y: 0, width: 640, height: 480 }, scaleFactor: 2 }
  const state = () => windows.map(w => [w.isVisible(), w.isFocused()])
  const original = state()
  const desktop = createDesktop({
    windows: () => windows, currentId: () => '7', displays: () => [display],
    blocked: () => false, canCapture: () => true, settleMs: 0,
    ...options,
  })
  const capture = (signal = new AbortController().signal) => desktop.prepare().capture(signal)
  return { desktop, capture, display, state, original, windows }
}

test('explicit visibility is idempotent and preserves the original window subset and focus', () => {
  const f = createFixture()
  assert.deepEqual(f.desktop.setHidden(false), { changed: false })
  assert.deepEqual(f.desktop.setHidden(true), { changed: true })
  assert.deepEqual(f.desktop.setHidden(true), { changed: false })
  assert.ok(f.windows.every(w => !w.isVisible()))
  f.desktop.setHidden(false)
  assert.deepEqual(f.state(), f.original)
  f.desktop.setHidden(true)
  f.desktop.reset()
  assert.deepEqual(f.state(), f.original)
})

test('selects exact display, hides overlays and reports encoded pixel dimensions at negative origin', async () => {
  const bytes = Buffer.alloc(24)
  bytes.writeUInt32BE(960, 16)
  bytes.writeUInt32BE(720, 20)
  const f = createFixture({
    sources(size) {
      assert.deepEqual(size, { width: 1280, height: 960 })
      assert.ok(f.windows.every(w => !w.isVisible()))
      return [{ display_id: '42' }, { display_id: '7', thumbnail: { isEmpty: () => false, toPNG: () => bytes } }]
    },
  })
  const { result } = await f.capture()
  assert.deepEqual([result.imageWidth, result.imageHeight], [960, 720])
  assert.equal(result.logicalBounds.x, -640)
  assert.equal(result.drawableBounds.y, 24)
  assert.deepEqual(f.state(), f.original)
  f.desktop.setHidden(true)
  await f.capture()
  assert.ok(f.windows.every(w => !w.isVisible()))
})

for (const [name, options, error] of [
  ['denied recording permission', { canCapture: () => false }, /SCREEN_PERMISSION/],
  ['capture timeout', { sources: () => new Promise(() => {}), timeoutMs: 10 }, /CAPTURE_TIMEOUT/],
  ['missing display source', { sources: () => [{ display_id: '8' }] }, /DISPLAY_NOT_FOUND/],
  ['duplicate display sources', { sources: () => [{ display_id: '7' }, { display_id: '7' }] }, /DISPLAY_NOT_FOUND/],
  ['empty image', { sources: () => [{ display_id: '7', thumbnail: { isEmpty: () => true } }] }, /CAPTURE_FAILED/],
  ['encoder failure', { sources: () => [{ display_id: '7', thumbnail: {
    isEmpty: () => false, toPNG() { throw Error('encode') },
  } }] }, /encode/],
]) {
  test(name + ' preserves visibility and focus', async () => {
    const f = createFixture(options)
    await assert.rejects(f.capture(), error)
    assert.deepEqual(f.state(), f.original)
  })
}

test('cancel releases capture lock and stale display changes block capture', async () => {
  const started = Promise.withResolvers()
  const f = createFixture({ sources() { started.resolve(); return new Promise(() => {}) } })
  const controller = new AbortController()
  const pending = f.capture(controller.signal)
  await started.promise
  assert.throws(() => f.desktop.setHidden(true), /BUSY/)
  controller.abort()
  await assert.rejects(pending)
  assert.deepEqual(f.state(), f.original)
  const request = f.desktop.prepare()
  f.display.scaleFactor = 1
  await assert.rejects(request.capture(new AbortController().signal), /STALE_CAPTURE/)
  assert.deepEqual(f.state(), f.original)
})

test('manual mode switch supersedes a pending screenshot', async () => {
  const f = createFixture({ settleMs: 100 })
  const pending = f.capture()
  f.desktop.invalidate()
  await assert.rejects(pending)
  assert.ok(f.windows.every(w => !w.isVisible()))
})
