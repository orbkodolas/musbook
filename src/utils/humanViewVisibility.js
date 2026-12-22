// Human analytics view qualification, following the established
// viewability method: at least 50% of the post is on screen continuously
// for 1 second. For a post taller than the screen, a visible part filling
// at least half of the screen for 1 continuous second is enough. The
// post's top or bottom edge does not need to be visible. Dropping below
// the threshold before 1 second resets the timer.

export const HUMAN_VIEW_MIN_RATIO = 0.5
export const HUMAN_VIEW_MIN_MS = 1000

const EPSILON_PX = 0.000001

export function isHumanViewVisible(entry) {
  if (!entry || !entry.isIntersecting) return false
  const bounds = entry.boundingClientRect
  const visible = entry.intersectionRect
  if (!bounds || !visible || !(bounds.height > 0) || !(visible.height > 0)) return false

  const viewportHeight = entry.rootBounds?.height
  const referenceHeight = viewportHeight > 0
    ? Math.min(bounds.height, viewportHeight)
    : bounds.height
  return visible.height + EPSILON_PX >= referenceHeight * HUMAN_VIEW_MIN_RATIO
}

// Timer state machine around isHumanViewVisible. Repeated qualifying
// updates keep the original timer; the first non-qualifying update clears
// it, so the 1 second must be continuous.
export function createHumanViewQualifier({
  onQualify,
  delayMs = HUMAN_VIEW_MIN_MS,
  setTimeoutFn = (fn, ms) => window.setTimeout(fn, ms),
  clearTimeoutFn = (id) => window.clearTimeout(id),
}) {
  let timer = null
  let qualified = false

  const clearTimer = () => {
    if (timer !== null) clearTimeoutFn(timer)
    timer = null
  }

  return {
    update(entry) {
      if (qualified) return
      if (!isHumanViewVisible(entry)) {
        clearTimer()
        return
      }
      if (timer !== null) return
      timer = setTimeoutFn(() => {
        timer = null
        qualified = onQualify() !== false
      }, delayMs)
    },
    reset() {
      clearTimer()
    },
    cancel() {
      clearTimer()
    },
    get pending() {
      return timer !== null
    },
    get qualified() {
      return qualified
    },
  }
}
