// Use the same responsive rectangles for layout and animation. Animating the
// frame instead of scaling a canvas keeps text and the border at native size.
export const zoomBounds = {
  left: 'var(--dbt-zoom-x)', top: 'var(--dbt-zoom-y)',
  width: 'calc(100% - 2 * var(--dbt-zoom-x))',
  height: 'calc(100% - 2 * var(--dbt-zoom-y))',
}

export function createPaneMotion(element, setFitPaused) {
  let previous
  let animation
  let splitBounds

  function finish() {
    animation = undefined
    delete element.dataset.zoomMotion
    setFitPaused(false)
  }

  return function update(bounds) {
    const from = previous
    previous = bounds
    if (from === bounds) return
    const zooming = bounds === zoomBounds
    if (!from || !bounds || zooming === (from === zoomBounds) || !element.animate
        || element.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // Hidden tabs, new splits and divider drags must follow layout immediately.
      if (animation) {
        animation.cancel()
        finish()
      }
      return
    }

    const split = zooming ? from : bounds
    if (animation && splitBounds === split && animation.playState === 'running') {
      animation.reverse()
      return
    }

    animation?.cancel()
    splitBounds = split
    const motion = element.animate([from, bounds], { duration: 150, easing: 'linear' })
    animation = motion
    element.dataset.zoomMotion = ''
    setFitPaused(true)
    const settle = () => { if (animation === motion) finish() }
    motion.finished.then(settle, settle)
  }
}
