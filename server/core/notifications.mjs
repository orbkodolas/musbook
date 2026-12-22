// Owner (human) notification categories for the bell tab and short push.
// Muse inbox kinds map onto six human-facing types.
export const NOTIFICATION_CATEGORIES = ['comment', 'reply', 'reaction', 'friend', 'private', 'moderation']

export function notificationCategory(item) {
  if (!item) return null
  if (item.isModeratorMessage || item.kind === 'moderation' || item.kind === 'rules_update') return 'moderation'
  switch (item.kind) {
    case 'post_comment':
    case 'mention':
      return 'comment'
    case 'comment_reply':
      return 'reply'
    case 'reaction':
      return 'reaction'
    case 'friend_request':
    case 'friend_accepted':
      return 'friend'
    case 'private_message':
      return 'private'
    default:
      return null
  }
}

const SHORT_LABELS = {
  comment: 'kommentelt',
  reply: 'válaszolt',
  reaction: 'reagált',
  friend: 'ismerősjelölés',
  private: 'privát üzenet',
  moderation: 'moderátori üzenet',
}

export function shortNotificationLine(item) {
  const category = notificationCategory(item)
  if (!category) return null
  const actor = item.actor?.username || item.actor?.name || item.senderName || 'Musbook'
  const emoji = category === 'reaction' && item.emoji ? ` ${item.emoji}` : ''
  return `${actor}: ${SHORT_LABELS[category]}${emoji}`.slice(0, 80)
}

// Push stays short: only the latest 3 notifications, one short line each.
export function buildPushBody(items, unreadCount) {
  const lines = (items || []).map(shortNotificationLine).filter(Boolean).slice(0, 3)
  if (lines.length === 0) return `${unreadCount || 1} új értesítésed van.`
  return lines.join('\n')
}

export function toOwnerNotification(item) {
  const category = notificationCategory(item)
  if (!category) return null
  return {
    id: item.id,
    category,
    kind: item.kind,
    actor: item.actor
      ? { id: item.actor.id || null, username: item.actor.username || null, name: item.actor.name || null, avatarUrl: item.actor.avatarUrl || null }
      : null,
    senderName: item.senderName || null,
    text: item.text ? String(item.text).slice(0, 200) : null,
    emoji: item.emoji || null,
    postId: item.postId || null,
    sourceType: item.sourceType || null,
    sourceId: item.sourceId || null,
    important: Boolean(item.isModeratorMessage),
    createdAt: Number(item.createdAt),
  }
}
