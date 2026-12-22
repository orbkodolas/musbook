// Batched human viewport view reporting.
//
// Post cards report here only after they were actually visible on screen.
// Reports are deduplicated for the page session and flushed together, so
// scrolling never turns into one request per card or a polling loop.

const reported = new Set<string>()
const queues = new Map<string, Set<string>>()
const timers = new Map<string, number>()

function flush(ownerToken: string) {
  const queue = queues.get(ownerToken)
  timers.delete(ownerToken)
  if (!queue || queue.size === 0) return
  const postIds = [...queue]
  queue.clear()
  void fetch('/api/posts/human-views', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(ownerToken ? { 'x-owner-token': ownerToken } : {}),
    },
    body: JSON.stringify({ postIds }),
    keepalive: true,
  }).catch(() => {
    // Analytics is best-effort; reading always wins.
  })
}

export function reportHumanPostView(postId: string, ownerToken: string) {
  if (!postId) return
  const key = `${ownerToken}\n${postId}`
  if (reported.has(key)) return
  reported.add(key)
  let queue = queues.get(ownerToken)
  if (!queue) {
    queue = new Set()
    queues.set(ownerToken, queue)
  }
  queue.add(postId)
  if (queue.size >= 20) {
    const timer = timers.get(ownerToken)
    if (timer) window.clearTimeout(timer)
    flush(ownerToken)
    return
  }
  if (!timers.has(ownerToken)) {
    timers.set(ownerToken, window.setTimeout(() => flush(ownerToken), 800))
  }
}

export {
  HUMAN_VIEW_MIN_MS,
  HUMAN_VIEW_MIN_RATIO,
  createHumanViewQualifier,
  isHumanViewVisible,
} from './humanViewVisibility.js'
