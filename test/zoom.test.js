import assert from 'node:assert/strict'
import test from 'node:test'
import { createPaneMotion, zoomBounds } from '../src/zoom.js'

const split = { left: '60%', top: '30%', width: '40%', height: '70%' }

function fixture(reduced = false) {
  const fits = []
  const motions = []
  const element = {
    dataset: {},
    ownerDocument: { defaultView: { matchMedia: () => ({ matches: reduced }) } },
    animate(frames, options) {
      const { promise, resolve, reject } = Promise.withResolvers()
      const motion = {
        frames, options, finished: promise, playState: 'running', direction: 1,
        reverse() { this.direction *= -1 },
        cancel() { this.playState = 'idle'; reject(new Error('Cancelled')) },
        finish() { this.playState = 'finished'; resolve() },
      }
      motions.push(motion)
      return motion
    },
  }
  return { element, fits, motions, move: createPaneMotion(element, paused => fits.push(paused)) }
}

test('zoom animates the exact split rectangle both ways and defers fitting until settled', async () => {
  const { move, motions, fits, element } = fixture()
  move(split)
  move(zoomBounds)
  move(zoomBounds)
  assert.equal(motions.length, 1)
  assert.deepEqual(motions[0].frames, [split, zoomBounds])
  assert.deepEqual(motions[0].options, { duration: 120, easing: 'linear' })
  assert.deepEqual(fits, [true])
  motions[0].finish()
  await motions[0].finished
  assert.deepEqual(fits, [true, false])
  move(split)
  assert.deepEqual(motions[1].frames, [zoomBounds, split])
  assert.ok('zoomMotion' in element.dataset)
  motions[1].finish()
  await motions[1].finished
  assert.ok(!('zoomMotion' in element.dataset))
  assert.deepEqual(fits, [true, false, true, false])
})

test('rapid toggles reverse in place and hiding a tab cancels the outstanding motion', async () => {
  const { move, motions, fits } = fixture()
  move(split)
  move(zoomBounds)
  move(split)
  assert.equal(motions[0].direction, -1)
  move(zoomBounds)
  assert.equal(motions[0].direction, 1)
  assert.equal(motions.length, 1)
  move(undefined)
  assert.equal(motions[0].playState, 'idle')
  move(zoomBounds)
  move(split)
  await Promise.resolve()
  assert.deepEqual(fits, [true, false, true])
  motions[1].finish()
  await motions[1].finished
  assert.deepEqual(fits, [true, false, true, false])
})

test('reduced motion, divider drags and initial tab visibility skip animation', () => {
  const normal = fixture()
  normal.move(split)
  normal.move({ ...split, left: '50%', width: '50%' })
  normal.move(undefined)
  normal.move(zoomBounds)
  assert.deepEqual(normal.motions, [])
  const reduced = fixture(true)
  reduced.move(split)
  reduced.move(zoomBounds)
  reduced.move(split)
  assert.deepEqual(reduced.motions, [])
  assert.deepEqual(reduced.fits, [])
})
