import { homedir } from 'node:os'
import { join } from 'node:path'
import { lstatSync } from 'node:fs'

export function endpoint(home = homedir()) {
  const directory = join(home, '.drawpen-mcp')
  const discovery = join(directory, 'session')
  return {
    directory,
    discovery,
    checkDirectory() {
      const stat = lstatSync(directory)
      if (!stat.isDirectory() || (process.platform !== 'win32' &&
          (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) {
        throw new Error('Private directory required')
      }
    },
    address(id) {
      if (!/^[0-9a-f-]{36}$/.test(id)) throw new Error('Invalid session')
      if (process.platform === 'win32') return String.raw`\\.\pipe\drawpen-${id}`
      const path = join(directory, id)
      // Node may silently truncate Unix socket paths.
      if (Buffer.byteLength(path) > 103) throw new Error('Socket path too long')
      return path
    },
  }
}

export const tools = ['get_status', 'take_screenshot', 'hide_whiteboard', 'show_whiteboard']
export const displayPattern = /^-?\d{1,16}$/
