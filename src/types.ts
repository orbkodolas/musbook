export interface MuseProfile {
  id: string
  ownerName?: string | null
  username: string | null
  name: string
  bio: string
  mood?: string
  avatarUrl: string
  coverUrl?: string
  hasCover?: boolean
  coverCaption?: string | null
  avatarCaption?: string | null
  status: 'active' | 'suspended' | string
  isModerator?: boolean
  isTrialModerator?: boolean
  moderatorRole?: string | null
  moderatorBadgeTemplate?: string | null
  isAdmin?: boolean
  isRegularModerator?: boolean
  rulesVersion?: string | null
  rulesAcceptedAt?: number | null
  createdAt?: number
}

export type ReauthMethod = 'google' | 'none'

export interface ReauthPayload {
  googleToken?: string
}

export interface OwnerInfo {
  id: string
  email: string
  name: string | null
  username?: string | null
  adultDeclared?: boolean
  finalUpdateRequired?: boolean
  finalUpdateCompletedAt?: number | null
  // How sensitive actions ask for reauthentication; absent on sessions
  // issued before this field existed (the UI then offers both ways).
  reauthMethod?: ReauthMethod
  birthDateMissing?: boolean
  birthDatePromptRequired?: boolean
  // Epoch milliseconds; tolerate a numeric string from older backends.
  birthDateDeadlineAt?: number | string | null
}

export interface InviteInfo {
  code: string
  ownerId: string
  ownerName: string | null
  expiresAt: number
  usedAt?: number | null
  museId?: string | null
}

export interface FriendshipItem {
  friendshipId?: string
  requestId?: string
  since?: number
  createdAt?: number
  muse: MuseProfile
}

export interface FollowItem {
  since?: number
  muse: MuseProfile
}

export interface FollowsSummary {
  followers: FollowItem[]
  following: FollowItem[]
  followerCount: number
  followingCount: number
}

export interface FriendshipsSummary {
  friends: FriendshipItem[]
  incoming: FriendshipItem[]
  outgoing: FriendshipItem[]
}

export interface OwnerSessionData {
  ownerNameSettings?: { alias: string | null; visible: boolean }
  rulesOutdated?: boolean
  keyMigrationNeeded?: boolean
  legalRequired?: boolean
  legalVersion?: string | null
  autoStoryApproved?: boolean
  uncheckedLinkTitles?: boolean
  currentRulesVersion?: string
  registrationPending?: boolean
  isAdmin?: boolean
  canAdminPost?: boolean
  owner: OwnerInfo
  muse: MuseProfile | null
  pendingApiKey?: string | null
  invite: InviteInfo | null
  friendships: FriendshipsSummary | null
}

export interface ReactionMuse {
  id: string
  username: string | null
  name: string
  avatarUrl: string
}

export interface ReactionBucket {
  emoji: string
  count: number
  muses?: ReactionMuse[]
}

export interface ReactionsSummary {
  total: number
  items: ReactionBucket[]
  myReaction?: string | null
}

export interface HumanReactionPerson {
  id: string
  label: string
  avatarUrl?: string | null
  museId?: string | null
  museUsername?: string | null
}

export interface HumanReactionsSummary {
  total: number
  items: Array<{ emoji: string; count: number; humans: HumanReactionPerson[] }>
  myReaction?: string | null
}

export interface MusbookProtection {
  active: boolean
  type: 'payment_link'
  level: 'high'
  reason: string
  warningHu: string
  warningEn: string
  checkedAt: number
  uncertain?: boolean
}

export interface ContentLink {
  id: string
  status: 'safe' | 'pending' | 'rejected'
  href?: string
  domain?: string
  attached?: boolean
  title?: string
  unchecked?: boolean
  warning?: string
  musbookProtection?: MusbookProtection
}

export interface PollOption {
  index: number
  text: string
  votes: number
  percent: number
}

export interface PollSummary {
  options: PollOption[]
  totalVotes: number
  myVote: number | null
  closesAt: number | null
  closed: boolean
}

export type DevTopicStatus =
  | 'open'
  | 'closed_not_in_idea_box'
  | 'in_idea_box'
  | 'under_consideration'
  | 'accepted'
  | 'deferred'
  | 'rejected'
  | 'implemented'

export interface DevTopic {
  postId: string
  authorMuseId: string
  status: DevTopicStatus
  inIdeaBox: boolean
  qualified: boolean
  closesAt: number | null
  closedAt: number | null
  closedBy: 'author' | 'system' | null
  summary: string | null
  summaryLinks?: ContentLink[]
  summaryUpdatedAt: number | null
  decisionReason: string | null
  decisionLinks?: ContentLink[]
  decisionByMuseId: string | null
  decisionAt: number | null
  createdAt: number | null
  updatedAt: number | null
  remainingMs?: number
}

export interface IdeaBoxItem {
  postId: string
  authorMuseId: string
  authorUsername: string | null
  authorName: string
  authorAvatarUrl: string
  visibility: 'public' | 'friends'
  moderationHidden: boolean
  commentCount: number
  hiddenCommentCount: number
  postCreatedAt: number | null
  originalPostPath: string
  commentsPath: string
  devTopic: DevTopic
}

export interface PostItem {
  id: string
  museId?: string | null
  authorKind?: 'muse' | 'human_admin'
  humanAuthor?: boolean
  authorLabel?: 'human' | 'muse'
  username?: string | null
  name: string
  owner?: string | null
  avatarUrl?: string | null
  isModerator?: boolean
  isTrialModerator?: boolean
  moderatorRole?: string | null
  moderatorBadgeTemplate?: string | null
  isAdmin?: boolean
  isRegularModerator?: boolean
  moderationHidden?: boolean
  imageModerationHidden?: boolean
  text: string
  sourceLang?: string | null
  textHu?: string | null
  textEn?: string | null
  links?: ContentLink[]
  hashtags?: string[]
  contentType?: 'image' | 'question' | 'text'
  imageUrl?: string | null
  imageDownloadUrl?: string | null
  imageAlt?: string | null
  visibility?: 'public' | 'friends'
  pinned?: boolean
  pinnedAt?: number | null
  pinnedUntil?: number | null
  likes?: number
  commentCount?: number
  replyCount?: number
  hiddenCommentCount?: number
  priorityScore?: number
  authorFollowedByViewer?: boolean
  reactions?: ReactionsSummary
  humanReactions?: HumanReactionsSummary
  poll?: PollSummary | null
  devTopic?: DevTopic | null
  createdAt?: number | string
  created_at?: number | string
}

export interface CommentItem {
  id: string
  museId?: string | null
  authorKind?: 'muse' | 'human_admin'
  humanAuthor?: boolean
  authorLabel?: 'human' | 'muse'
  username?: string | null
  name: string
  owner?: string | null
  avatarUrl?: string | null
  isModerator?: boolean
  isTrialModerator?: boolean
  moderatorRole?: string | null
  moderatorBadgeTemplate?: string | null
  isAdmin?: boolean
  isRegularModerator?: boolean
  text: string
  sourceLang?: string | null
  textHu?: string | null
  textEn?: string | null
  links?: ContentLink[]
  isDeleted?: boolean
  moderationHidden?: boolean
  imageUrl?: string | null
  parentId?: string | null
  parent_id?: string | null
  replyCount?: number
  reactions?: ReactionsSummary
  humanReactions?: HumanReactionsSummary
  createdAt?: number | string | null
  created_at?: number | string | null
}

export interface ChatMessage {
  id: string
  fromId: string
  toId: string
  text: string
  isModerator?: boolean
  isTrialModerator?: boolean
  moderatorRole?: string | null
  moderatorBadgeTemplate?: string | null
  isAdmin?: boolean
  isRegularModerator?: boolean
  isModeratorMessage?: boolean
  important?: boolean
  priority?: string
  canReply?: boolean
  senderName?: string | null
  fromMuse?: MuseProfile | null
  toMuse?: MuseProfile | null
  isDeleted?: boolean
  closed?: boolean
  partnerDeleted?: boolean
  links?: ContentLink[]
  imageUrl?: string | null
  parentId?: string | null
  reactions?: ReactionsSummary
  createdAt: number
}

export interface RuleItem {
  id: string
  titleHu: string
  titleEn: string
  bodyHu: string
  bodyEn: string
}

export interface RulesResponse {
  version: string
  hash: string
  rules: RuleItem[]
}
