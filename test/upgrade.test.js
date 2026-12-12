import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { IncomingMessage } from 'node:http'
import net from 'node:net'
import test from 'node:test'
import { apply } from '../index.js'
import { PATH } from '../src/transport.js'

const origin = { origin: 'http://127.0.0.1:3080' }
const owner = { principal: { kind: 'owner' } }

function setup() {
  const routes = []
  const disposers = []
  const ctx = {
    webServer: {
      registerUpgrade(route) {
        routes.push(route)
        return () => routes.splice(routes.indexOf(route), 1)
      },
    },
    // The host admits the upgrade, so the route must never authenticate again.
    connection: { admit() { throw new Error('upgrade route re-authenticated the request') } },
    logger: { warn() {} },
    effect(callback) {
      const dispose = callback()
      disposers.push(() => dispose?.())
    },
  }
  apply(ctx)
  return { route: routes[0], dispose: () => Promise.all(disposers.map(dispose => dispose())) }
}

function readStatus(client) {
  return new Promise((resolve, reject) => {
    let text = ''
    client.setEncoding('utf8')
    client.on('data', chunk => {
      text += chunk
      const end = text.indexOf('\r\n\r\n')
      if (end === -1) return
      resolve(text.slice(0, end).split('\r\n')[0])
      client.destroy()
    })
    client.on('error', () => reject(new Error('socket failed before a response')))
    client.on('close', () => reject(new Error('socket closed before a response')))
  })
}

async function upgrade(route, peer, headers) {
  const server = net.createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const client = net.connect(server.address().port, '127.0.0.1')
  const [socket] = await once(server, 'connection')
  socket.on('error', () => {})
  const request = new IncomingMessage(socket)
  request.method = 'GET'
  request.url = PATH
  request.headers = {
    host: '127.0.0.1:3080',
    connection: 'Upgrade',
    upgrade: 'websocket',
    'sec-websocket-key': randomBytes(16).toString('base64'),
    'sec-websocket-version': '13',
    ...headers,
  }
  try {
    route.handler(request, socket, Buffer.alloc(0), peer)
    return await readStatus(client)
  } finally {
    client.destroy()
    socket.destroy()
    await new Promise(resolve => { server.close(resolve) })
  }
}

test('registers the PTY upgrade as an authenticated route', async () => {
  const { route, dispose } = setup()
  assert.equal(route.path, PATH)
  assert.equal(route.auth, 'required')
  await dispose()
})

test('admits the owner Peer the host passes to the upgrade route', async () => {
  const { route, dispose } = setup()
  try {
    assert.equal(await upgrade(route, owner, origin), 'HTTP/1.1 101 Switching Protocols')
  } finally {
    await dispose()
  }
})

test('refuses upgrades without an owner Peer or a browser Origin', async () => {
  const { route, dispose } = setup()
  try {
    for (const [peer, headers] of [
      [undefined, origin],
      [{ principal: { kind: 'guest' } }, origin],
      [owner, {}],
    ]) {
      assert.equal(await upgrade(route, peer, headers), 'HTTP/1.1 403 Forbidden')
    }
  } finally {
    await dispose()
  }
})
