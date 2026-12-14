import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { ImageAddon } from '@xterm/addon-image'
import { WebglAddon } from '@xterm/addon-webgl'
import { terminalFont, themes } from './appearance.js'
import { createFitScheduler, fitTerminal } from './fit.js'
import { PATH } from './transport.js'

function socketUrl() {
  const base = new URL(globalThis.__DSH_TRANSPORT__?.streamBaseUrl ?? document.baseURI)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const url = new URL(PATH.slice(1), base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url
}

export function mountScreen(element, options, onStatus) {
  const term = new Terminal({
    fontFamily: terminalFont(options.preferences.font), fontSize: options.preferences.fontSize,
    theme: themes[options.preferences.theme].terminal, scrollback: 3500,
    cursorBlink: false, cursorStyle: 'block', allowTransparency: false,
    allowProposedApi: true,
  })
  const fit = new FitAddon()
  term.loadAddon(fit)
  term.open(element)
  term.loadAddon(new ImageAddon({ sixelSupport: false, iipSupport: false }))
  const screen = term.element.querySelector('.xterm-screen')
  const window = element.ownerDocument.defaultView
  let socket
  let ready = false
  let disposed = false
  let status = { state: 'opening', renderer: 'dom' }
  let preferences = options.preferences
  let gpu
  let gpuJob
  let gpuFailed = false
  let lastSize
  let viewportWidth
  let viewportHeight

  function publish(update) {
    status = { ...status, ...update }
    if (!disposed) onStatus(status)
  }

  function send(message) {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }

  function open() {
    try { socket = new WebSocket(socketUrl()) }
    catch (error) {
      publish({ state: 'error', detail: error.message })
      return
    }
    socket.binaryType = 'arraybuffer'
    let startSize
    socket.onopen = () => {
      startSize = lastSize
      const [cols, rows, ...pixels] = startSize
      send(['start', cols, rows, options.sessionId ?? null, options.shell, ...pixels])
    }
    socket.onmessage = ({ data }) => {
      if (disposed) return
      if (typeof data !== 'string') {
        const bytes = new Uint8Array(data)
        term.write(bytes, () => {
          send(['ack', bytes.byteLength])
        })
        return
      }
      const [op, a, b] = JSON.parse(data)
      if (op === 'ready') {
        ready = true
        publish({ state: 'ready', shell: a, cwd: b })
        if (startSize !== lastSize) send(['resize', ...lastSize])
      } else if (op === 'exit') {
        ready = false
        publish({ state: 'exit', detail: a ?? b })
      } else if (op === 'error') {
        ready = false
        publish({ state: 'error', detail: a })
      }
    }
    socket.onerror = () => {
      if (status.state === 'opening') publish({ state: 'unavailable' })
    }
    socket.onclose = () => {
      ready = false
      if (status.state === 'opening' || status.state === 'ready') publish({ state: 'unavailable' })
    }
  }

  const sizing = createFitScheduler(window, () => {
    viewportWidth = element.clientWidth
    viewportHeight = element.clientHeight
    if (!viewportWidth || !viewportHeight) return
    const dimensions = fitTerminal(term, fit, window.devicePixelRatio)
    if (!dimensions) return
    if (lastSize?.length === dimensions.length && dimensions.every((value, index) => value === lastSize[index])) return
    lastSize = dimensions
    if (!socket && status.state === 'opening') open()
    else if (ready) send(['resize', ...dimensions])
  })

  function disposeGpu() {
    clearTimeout(gpuJob)
    gpuJob = undefined
    const addon = gpu
    gpu = undefined
    if (addon) {
      addon.dispose()
      publish({ renderer: 'dom' })
    }
  }

  function scheduleGpu() {
    if (!sizing.visible || preferences.renderer !== 'auto' || gpu || gpuFailed || gpuJob !== undefined) return
    gpuJob = setTimeout(() => {
      gpuJob = undefined
      if (disposed || !sizing.visible) return
      const addon = new WebglAddon()
      try {
        term.loadAddon(addon)
        gpu = addon
        addon.onContextLoss(() => {
          gpuFailed = true
          disposeGpu()
        })
        publish({ renderer: 'webgl' })
      } catch (error) {
        gpuFailed = true
        console.debug('[bottom-terminal] WebGL unavailable', error)
      }
    }, 60)
  }

  const observer = new ResizeObserver(sizing.schedule)
  observer.observe(element)
  observer.observe(screen)
  window.addEventListener('resize', sizing.schedule)
  document.fonts?.addEventListener('loadingdone', sizing.schedule)
  function copySelection() {
    const clipboard = navigator.clipboard
    if (!clipboard || !term.hasSelection()) return false
    const text = term.getSelection()
    if (text === '') return false
    void clipboard.writeText(text).catch(error => {
      console.debug('[bottom-terminal] Clipboard write failed', error)
    })
    return true
  }

  // For mouse selections, xterm emits this event when the gesture ends.
  const selectionChange = term.onSelectionChange(copySelection)
  // xterm handles normal paste and IME. Copying a selection never takes Ctrl+C
  // away from the shell, and the browser keeps its usual Ctrl+V / Cmd+V path.
  term.attachCustomKeyEventHandler(event => {
    if (event.type !== 'keydown' || !event.ctrlKey || !event.shiftKey || event.altKey || event.metaKey) return true
    if (event.code !== 'KeyC' || !copySelection()) return true
    event.preventDefault()
    return false
  })
  term.onData(data => {
    if (!ready) return
    // Bound each WebSocket message and leave surrogate pairs intact.
    for (const chunk of data.match(/[\s\S]{1,2048}/gu) ?? []) send(['input', chunk])
  })
  publish({})
  return {
    focus: () => term.focus(),
    // Clip the last measured viewport inside the moving frame. Reading its
    // bounds here would force layout after React has set the target rectangle.
    setFitPaused(paused) {
      element.style.width = paused && viewportWidth ? viewportWidth + 'px' : ''
      element.style.height = paused && viewportHeight ? viewportHeight + 'px' : ''
      sizing.setPaused(paused)
    },
    setLayout(shown, paneZoomed) {
      sizing.setLayout(shown, paneZoomed)
      scheduleGpu()
    },
    setPreferences(value) {
      if (preferences.theme !== value.theme) term.options.theme = themes[value.theme].terminal
      if (preferences.font !== value.font) term.options.fontFamily = terminalFont(value.font)
      if (preferences.fontSize !== value.fontSize) term.options.fontSize = value.fontSize
      if (preferences.renderer !== value.renderer) {
        if (value.renderer === 'dom') disposeGpu()
        else gpuFailed = false
      }
      preferences = value
      sizing.schedule()
      scheduleGpu()
    },
    dispose() {
      disposed = true
      clearTimeout(gpuJob)
      sizing.dispose()
      observer.disconnect()
      window.removeEventListener('resize', sizing.schedule)
      document.fonts?.removeEventListener('loadingdone', sizing.schedule)
      socket?.close()
      selectionChange.dispose()
      term.dispose()
    },
  }
}
