import { MAX_COLS, MAX_PIXELS, MAX_ROWS } from './transport.js'

// Both xterm renderers round the canvas to CSS pixels before the browser
// scales it. A just-revealed renderer may still have its old canvas until
// IntersectionObserver runs, so use the target grid and the cell metrics.
function pixels(count, cellSize, dpr) {
  const cssSize = Math.round(count * cellSize / dpr)
  return Math.min(MAX_PIXELS, Math.round(cssSize * dpr))
}

export function fitTerminal(term, fit, dpr) {
  const size = fit.proposeDimensions()
  if (!size || !Number.isFinite(size.cols) || !Number.isFinite(size.rows)) return
  const cols = Math.max(2, Math.min(MAX_COLS, size.cols))
  const rows = Math.max(1, Math.min(MAX_ROWS, size.rows))
  if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows)

  const cell = term.dimensions?.device.cell
  if (!cell) return [cols, rows]
  const width = pixels(cols, cell.width, dpr)
  const height = pixels(rows, cell.height, dpr)
  return width >= cols && height >= rows ? [cols, rows, width, height] : [cols, rows]
}

// Coalesce continuous resizes. During motion keep the old grid until the
// frame settles, then fit immediately, just as for reduced-motion zoom.
export function createFitScheduler(window, fit) {
  let visible = false
  let zoomed = false
  let paused = false
  let frame

  function cancel() {
    if (frame !== undefined) window.cancelAnimationFrame(frame)
    frame = undefined
  }

  function schedule() {
    if (!visible || paused || frame !== undefined) return
    frame = window.requestAnimationFrame(() => {
      frame = undefined
      fit()
    })
  }

  return {
    get visible() { return visible },
    schedule,
    setPaused(value) {
      if (paused === value) return
      paused = value
      if (paused) cancel()
      else if (visible) fit()
    },
    setLayout(shown, paneZoomed) {
      const zoomChanged = zoomed !== paneZoomed
      visible = shown
      zoomed = paneZoomed
      if (!visible || zoomChanged) cancel()
      if (!visible || paused) return
      if (zoomChanged) fit()
      else schedule()
    },
    dispose() {
      visible = false
      cancel()
    },
  }
}
