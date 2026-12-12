import websocket from './lib/ws.cjs'
import { spawnBridge } from './src/pty-bridge.js'
import { PATH, serveTerminal } from './src/transport.js'

const { WebSocketServer } = websocket

// `connection` admits the upgrade route through `webserver/authorize`; the
// plugin consumes the admitted Peer instead of authenticating requests itself.
export const inject = ['webServer', 'connection', 'subprocess', 'workingDirectory', 'sessionController']

const profiles = {
  bash: ['bash', '-i'],
  zsh: ['zsh', '-i'],
  fish: ['fish', '-i'],
  pwsh: ['pwsh', '-NoLogo'],
  powershell: ['powershell.exe', '-NoLogo'],
  cmd: ['cmd.exe'],
  // WSL maps the inherited Windows PTY working directory to a Linux path.
  wsl: ['wsl.exe'],
}

async function spawn(ctx, request, signal) {
  let { subprocess } = ctx
  let cwd = ctx.workingDirectory.defaultDirectory || process.cwd()
  if (request.sessionId !== undefined) {
    const result = await ctx.sessionController.resolveAgent(request.sessionId)
    signal.throwIfAborted()
    if ('error' in result) throw result.error
    const { agent } = result
    subprocess = agent.ctx.get('subprocess')
    const directory = agent.ctx.get('workingDirectory')
    if (!subprocess || !directory) throw new Error('The selected Session has no terminal execution environment')
    cwd = await directory.ensure(agent, signal)
  }

  let environment
  let profile = profiles[request.shell]
  if (!profile) {
    environment = await subprocess.terminalEnvironment(signal)
    const path = environment.defaultShell || (environment.platform === 'windows' ? 'cmd.exe' : '/bin/sh')
    const kind = path.split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '')
    profile = [path, ...(profiles[kind]?.slice(1) ?? ['-i'])]
  }
  const [executable, ...args] = profile
  const path = await subprocess.resolveExecutable(executable, undefined, signal)
  const shell = path.split(/[\\/]/).at(-1)
  if (request.pixelWidth && typeof subprocess.spawn === 'function') {
    try {
      const wsl = shell.toLowerCase() === 'wsl.exe'
      if (wsl || (environment ?? await subprocess.terminalEnvironment(signal)).platform === 'posix') {
        const handle = await spawnBridge(subprocess, [path, ...args], cwd, request, signal, wsl)
        return { handle, cwd, shell }
      }
    } catch (error) {
      signal.throwIfAborted()
      ctx.logger.debug('[bottom-terminal] Pixel-aware PTY startup failed', error)
    }
  }
  const handle = await subprocess.spawnTerminal({
    argv: [path, ...args], cwd, cols: request.cols, rows: request.rows,
    terminalType: 'xterm-256color',
    env: { COLORTERM: 'truecolor', ...(request.sessionId && { DSH_SESSION_ID: request.sessionId }) },
    graceMs: 1000, signal,
  })
  return { handle, cwd, shell }
}

export function apply(ctx) {
  ctx.effect(() => {
    const server = new WebSocketServer({
      noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false,
    })
    const connections = new Map()
    const tasks = new Set()
    const report = error => ctx.logger.warn('[bottom-terminal]', error)
    const off = ctx.webServer.registerUpgrade({
      path: PATH,
      // The host authorizes the upgrade before dispatch: Connection applies its
      // source fence and credential providers, then passes the admitted Peer.
      auth: 'required',
      handler(req, socket, head, peer) {
        // The browser owner can run an interactive shell. API peers can have
        // narrower capabilities even when their HTTP authentication succeeds;
        // browsers always send Origin on a WebSocket handshake.
        if (!peer || peer.principal.kind !== 'owner' || !req.headers.origin) {
          socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
          return
        }
        server.handleUpgrade(req, socket, head, ws => {
          connections.set(ws, true)
          ws.on('pong', () => connections.set(ws, true))
          ws.once('close', () => connections.delete(ws))
          const task = serveTerminal(ws, (request, signal) => spawn(ctx, request, signal), report)
          tasks.add(task)
          void task.then(() => tasks.delete(task), error => {
            tasks.delete(task)
            report(error)
          })
        })
      },
    })
    const heartbeat = setInterval(() => {
      for (const [ws, alive] of connections) {
        if (!alive) {
          ws.terminate()
        } else if (ws.readyState === 1) {
          connections.set(ws, false)
          ws.ping()
        }
      }
    }, 20_000)
    heartbeat.unref()
    return async () => {
      off()
      clearInterval(heartbeat)
      for (const ws of connections.keys()) ws.terminate()
      await Promise.allSettled(tasks)
      server.close()
    }
  }, 'bottom-terminal: browser PTY transport')
}
