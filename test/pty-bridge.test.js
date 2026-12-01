import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { spawnBridge } from '../src/pty-bridge.js'

const hasPython = process.platform !== 'win32'
  && spawnSync('python3', ['--version'], { stdio: 'ignore' }).status === 0

test('sets the initial PTY geometry and resizes before delivering subsequent input', {
  skip: !hasPython,
  timeout: 5000,
}, async t => {
  const subprocess = {
    resolveExecutable: async executable => executable,
    spawn({ argv, cwd }) {
      const child = spawn(argv[0], argv.slice(1), { cwd, stdio: ['pipe', 'pipe', 'inherit'] })
      const done = new Promise((resolve, reject) => {
        child.once('error', reject)
        child.once('close', (exitCode, signal) => resolve({ exitCode, signal }))
      })
      return { stdin: child.stdin, stdout: child.stdout, done, terminate: () => child.kill(), waitForExit: () => done }
    },
  }
  const query = `python3 -c 'import fcntl, struct, termios; print(*struct.unpack("HHHH", fcntl.ioctl(1, termios.TIOCGWINSZ, bytes(8))))'`
  const handle = await spawnBridge(subprocess, ['/bin/sh', '-c', `${query}; read -r next; ${query}; exit 7`],
    process.cwd(), { cols: 80, rows: 24, pixelWidth: 800, pixelHeight: 480 }, AbortSignal.timeout(3000), false)
  t.after(() => handle.terminate())
  let output = ''
  handle.output.setEncoding('utf8').on('data', chunk => { output += chunk })
  for (let attempt = 0; !output.includes('24 80 800 480') && attempt < 100; attempt++) await delay(10)
  assert.match(output, /24 80 800 480/)

  await handle.resize(100, 30, 1000, 600)
  await handle.write('next\r')
  assert.deepEqual(await handle.done, { exitCode: 7, signal: null })
  assert.match(output, /30 100 1000 600/)
})
