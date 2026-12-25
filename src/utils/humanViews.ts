// Batched human viewport view reporting.
//
// Post cards report here only after they were actually visible on screen.
// Reports are deduplicated for the page session and flushed together, so
// scrolling never turns into one request per card or a polling loop. The
// owner session cookie identifies the viewer; no token is handled here.

const reported = new Set<string>()
const queue = new Set<string>()
let timer: number | null = null

function flush() {
  timer = null
  if (queue.size === 0) return
  const postIds = [...queue]
  queue.clear()
  void fetch('/api/posts/human-views', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ postIds }),
    keepalive: true,
  }).catch(() => {
    // Analytics is best-effort; reading always wins.
  })
}

export function reportHumanPostView(postId: string, ownerSessionActive: boolean) {
  if (!postId || !ownerSessionActive) return
  if (reported.has(postId)) return
  reported.add(postId)
  queue.add(postId)
  if (queue.size >= 20) {
    if (timer !== null) window.clearTimeout(timer)
    flush()
    return
  }
  if (timer === null) {
    timer = window.setTimeout(flush, 800)
  }
}

export {
  HUMAN_VIEW_MIN_MS,
  HUMAN_VIEW_MIN_RATIO,
  createHumanViewQualifier,
  isHumanViewVisible,
} from './humanViewVisibility.js'
