import assert from 'node:assert/strict'
import test from 'node:test'
import { createFitScheduler, fitTerminal } from '../src/fit.js'

function scheduler() {
  let id = 0
  const pending = new Map()
  const window = {
    requestAnimationFrame(fn) { pending.set(id, fn); return id++ },
    cancelAnimationFrame(handle) { pending.delete(handle) },
  }
  let calls = 0
  const sizing = createFitScheduler(window, () => calls++)
  function paint() {
    const jobs = [...pending.values()]
    pending.clear()
    for (const job of jobs) job()
  }
  return { sizing, paint, calls: () => calls }
}

test('zoom and restore fit before paint and supersede queued measurements', () => {
  const { sizing, paint, calls } = scheduler()
  sizing.setLayout(true, false)
  assert.equal(calls(), 0)
  sizing.setLayout(true, true)
  assert.equal(calls(), 1)
  paint()
  assert.equal(calls(), 1)
  sizing.schedule()
  sizing.setLayout(true, false)
  assert.equal(calls(), 2)
  paint()
  assert.equal(calls(), 2)
})

test('continuous resizes share a frame and hidden or disposed panes skip pending work', () => {
  const { sizing, paint, calls } = scheduler()
  sizing.setLayout(true, false)
  sizing.schedule()
  sizing.schedule()
  paint()
  assert.equal(calls(), 1)
  sizing.schedule()
  sizing.setLayout(false, false)
  sizing.schedule()
  paint()
  assert.equal(calls(), 1)
  sizing.setLayout(true, true)
  assert.equal(calls(), 2)
  sizing.schedule()
  sizing.dispose()
  paint()
  assert.equal(calls(), 2)
})

test('a newly revealed pane uses the target grid even while its canvas still has the split size', () => {
  const resizes = []
  const term = {
    cols: 87, rows: 17,
    dimensions: { device: { cell: { width: 8, height: 16 }, canvas: { width: 696, height: 272 } } },
    resize(cols, rows) { this.cols = cols; this.rows = rows; resizes.push([cols, rows]) },
  }
  const fit = { proposeDimensions: () => ({ cols: 179, rows: 36 }) }
  assert.deepEqual(fitTerminal(term, fit, 1), [179, 36, 1432, 576])
  term.dimensions.device.canvas = { width: 1432, height: 576 }
  assert.deepEqual(fitTerminal(term, fit, 1), [179, 36, 1432, 576])
  assert.deepEqual(resizes, [[179, 36]])
})

test('pixel-only changes follow CSS canvas rounding at fractional display scale', () => {
  const cell = { width: 10.25, height: 20 }
  const term = { cols: 85, rows: 36, dimensions: { device: { cell } } }
  const fit = { proposeDimensions: () => ({ cols: 85, rows: 36 }) }
  assert.deepEqual(fitTerminal(term, fit, 1.25), [85, 36, 871, 720])
  cell.width = 10
  assert.deepEqual(fitTerminal(term, fit, 1.25), [85, 36, 850, 720])
})

test('motion and reversal suppress intermediate fits and resume immediately on settle', () => {
  const { sizing, paint, calls } = scheduler()
  sizing.setLayout(true, false)
  sizing.setPaused(true)
  sizing.setLayout(true, true)
  sizing.schedule()
  paint()
  sizing.setLayout(true, false)
  sizing.schedule()
  paint()
  assert.equal(calls(), 0)
  sizing.setPaused(false)
  assert.equal(calls(), 1)
  paint()
  assert.equal(calls(), 1)
  sizing.setPaused(true)
  sizing.dispose()
  sizing.setPaused(false)
  assert.equal(calls(), 1)
})
