import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'

const script = new URL('./pty-bridge.py', import.meta.url)

function waitForReady(output, signal) {
  return new Promise((resolve, reject) => {
    function finish(error) {
      output.off('readable', read)
      output.off('error', finish)
      output.off('end', closed)
      output.off('close', closed)
      signal.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve()
    }
    const closed = () => finish(new Error('PTY bridge closed during startup'))
    const abort = () => finish(signal.reason)
    function read() {
      if (output.readableEnded || output.destroyed) return closed()
      const marker = output.read(1)
      if (marker) finish(marker[0] === 0 ? undefined : new Error('Invalid PTY bridge response'))
    }
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    output.on('readable', read)
    output.once('error', finish)
    output.once('end', closed)
    output.once('close', closed)
    read()
  })
}

export async function spawnBridge(subprocess, argv, cwd, request, signal, wsl) {
  const { cols, rows, pixelWidth = 0, pixelHeight = 0, sessionId = '' } = request
  const code = (await readFile(script)).toString('base64')
  const python = ['-c', `import base64; exec(compile(base64.b64decode('${code}'), 'pty-bridge.py', 'exec'))`,
    ...[cols, rows, pixelWidth, pixelHeight].map(String), sessionId]
  const command = wsl
    ? [argv[0], '--exec', 'python3', ...python]
    : [await subprocess.resolveExecutable('python3', undefined, signal), ...python, ...argv]
  signal.throwIfAborted()
  const child = subprocess.spawn({
    argv: command, cwd, stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 4096 } },
    graceMs: 1000,
  })
  const { stdin, stdout, done } = child
  // Startup may fail before the terminal transport subscribes to the outcome.
  const settled = done.catch(() => {})
  stdin?.on('error', () => {})
  async function terminate() {
    stdin?.end()
    await Promise.race([settled, delay(1000, undefined, { ref: false })])
    child.terminate()
    await child.waitForExit()
  }
  try {
    if (!stdin || !stdout) throw new Error('PTY bridge pipes are unavailable')
    await waitForReady(stdout, signal)
  } catch (error) {
    stdout?.resume()
    await terminate()
    throw error
  }
  const send = frame => new Promise((resolve, reject) => {
    stdin.write(frame, error => error ? reject(error) : resolve())
  })
  return {
    output: stdout, done,
    write(data) {
      const bytes = Buffer.from(data)
      if (!bytes.length) return
      const frame = Buffer.allocUnsafe(4 + bytes.length)
      frame.writeUInt32BE(bytes.length)
      bytes.copy(frame, 4)
      return send(frame)
    },
    resize(cols, rows, width = 0, height = 0) {
      const frame = Buffer.alloc(12)
      frame.writeUInt16BE(cols, 4)
      frame.writeUInt16BE(rows, 6)
      frame.writeUInt16BE(width, 8)
      frame.writeUInt16BE(height, 10)
      return send(frame)
    },
    terminate,
  }
}
