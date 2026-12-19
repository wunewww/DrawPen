import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'

export class DesktopError extends Error {}

function hideVisible(windows) {
  const visible = windows.filter(w => !w.isDestroyed() && w.isVisible())
  const focused = visible.find(w => w.isFocused())
  const snapshot = { visible, focused }
  try {
    for (const window of visible) window.hide()
    return snapshot
  } catch (error) {
    restore(snapshot)
    throw error
  }
}

function restore({ visible, focused }) {
  for (const window of visible) {
    if (!window.isDestroyed()) window.showInactive()
  }
  if (focused && !focused.isDestroyed()) focused.focus()
}

function geometry(display) {
  return JSON.stringify([display.id, display.bounds, display.workArea, display.scaleFactor, display.rotation])
}

export function createDesktop({ windows, displays, currentId, blocked, canCapture, sources,
  settleMs = 150, timeoutMs = 8000 }) {
  let hidden
  let capturing
  let generation = 0

  function ensureAvailable() {
    if (blocked() || capturing) throw new DesktopError('BUSY')
  }

  function target(id = currentId()) {
    const display = displays().find(d => String(d.id) === id)
    if (!display || display.id === -1 || display.id === -10) throw new DesktopError('DISPLAY_NOT_FOUND')
    return display
  }

  function setHidden(value) {
    ensureAvailable()
    if (Boolean(hidden) === value) return { changed: false }
    if (value) {
      const snapshot = hideVisible(windows())
      if (!snapshot.visible.length) return { changed: false }
      hidden = snapshot
    } else {
      restore(hidden)
      hidden = undefined
    }
    return { changed: true }
  }

  // A native mode or display change takes priority over an MCP snapshot.
  function invalidate() {
    generation++
    hidden = undefined
    capturing?.abort()
  }

  function prepare(displayId) {
    ensureAvailable()
    const display = target(displayId)
    const { id, bounds, scaleFactor } = display
    const layout = geometry(display)
    const version = generation
    function verify() {
      if (version !== generation || layout !== geometry(target(String(id)))) {
        throw new DesktopError('STALE_CAPTURE')
      }
    }

    async function capture(signal) {
      ensureAvailable()
      verify()
      if (!canCapture()) throw new DesktopError('SCREEN_PERMISSION')
      const controller = new AbortController()
      capturing = controller
      const cancel = () => controller.abort()
      signal.addEventListener('abort', cancel)
      let snapshot, timer
      try {
        signal.throwIfAborted()
        snapshot = hideVisible(windows())
        await wait(settleMs, undefined, { signal: controller.signal })
        verify()
        const size = {
          width: Math.round(bounds.width * scaleFactor),
          height: Math.round(bounds.height * scaleFactor),
        }
        const failed = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new DesktopError('CAPTURE_TIMEOUT')), timeoutMs)
          controller.signal.addEventListener('abort', () => reject(new DesktopError('STALE_CAPTURE')), { once: true })
        })
        const screens = await Promise.race([sources(size), failed])
        verify()
        if (windows().some(w => !w.isDestroyed() && w.isVisible())) throw new DesktopError('BUSY')
        const matches = screens.filter(s => String(s.display_id ?? s.displayId) === String(id))
        if (matches.length !== 1) throw new DesktopError('DISPLAY_NOT_FOUND')
        const image = matches[0].thumbnail
        if (!image || image.isEmpty()) throw new DesktopError('CAPTURE_FAILED')
        const png = image.toPNG()
        if (png.length < 24) throw new DesktopError('CAPTURE_FAILED')
        if (png.length > 24 * 1024 * 1024) throw new DesktopError('IMAGE_TOO_LARGE')
        const overlay = windows()[0].getContentBounds()
        return {
          data: png.toString('base64'),
          result: {
            captureId: randomUUID(), displayId: String(id),
            imageWidth: png.readUInt32BE(16), imageHeight: png.readUInt32BE(20),
            logicalBounds: bounds,
            drawableBounds: currentId() === String(id) ? overlay : display.workArea,
            layoutVersion: version,
          },
        }
      } catch (error) {
        if (controller.signal.aborted) throw new DesktopError('STALE_CAPTURE')
        throw error
      } finally {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
        capturing = undefined
        if (snapshot && generation === version) restore(snapshot)
      }
    }
    return { capture, label: display.label || 'Display', id: String(id) }
  }

  return {
    prepare, setHidden, invalidate,
    get active() { return Boolean(hidden || capturing) },
    get hidden() { return Boolean(hidden) },
    reset({ quitting = false } = {}) {
      if (quitting) return invalidate()
      capturing?.abort()
      if (hidden) restore(hidden)
      hidden = undefined
    },
  }
}
