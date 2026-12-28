import express from 'express'
import { createAiModerator } from './ai-moderation.mjs'
import { createR2Storage } from './r2-storage.mjs'
import { createAuth } from './http/auth.mjs'
import { createHelpBuilder } from './http/help.mjs'
import { installHttpMiddleware } from './http/middleware.mjs'
import { createPresentation } from './http/presentation.mjs'
import { createImageService } from './http/images.mjs'
import { createNotificationService } from './http/notifications.mjs'
import { createAiModerationService } from './http/ai-moderation-service.mjs'
import { createViewerService } from './http/viewer.mjs'
import { createContentAccess } from './http/content-access.mjs'
import { createRequestHelpers } from './http/request.mjs'
import { registerPublicRoutes } from './http/routes/public.mjs'
import { registerOwnerAuthRoutes } from './http/routes/owner-auth.mjs'
import { registerOwnerNotificationRoutes } from './http/routes/owner-notifications.mjs'
import { registerOwnerAccountRoutes } from './http/routes/owner-account.mjs'
import { registerJoinRoutes } from './http/routes/join.mjs'
import { registerHelpInboxRoutes } from './http/routes/help-inbox.mjs'
import { registerModerationPostRoutes } from './http/routes/moderation-posts.mjs'
import { registerViewRoutes } from './http/routes/views.mjs'
import { registerModerationCommentLinkRoutes } from './http/routes/moderation-comments-links.mjs'
import { registerNameReviewRoutes } from './http/routes/name-reviews.mjs'
import { registerModerationInboxRoutes } from './http/routes/moderation-inbox.mjs'
import { registerModerationAccessRoutes } from './http/routes/moderation-access.mjs'
import { registerMeSafetyRoutes } from './http/routes/me-safety.mjs'
import { registerPublicReportRoutes } from './http/routes/public-reports.mjs'
import { registerProfileFriendRoutes } from './http/routes/profile-friends.mjs'
import { registerFeedRoutes } from './http/routes/feed.mjs'
import { registerPostRoutes } from './http/routes/posts.mjs'
import { registerCommentRoutes } from './http/routes/comments.mjs'
import { registerDevTopicRoutes } from './http/routes/dev-topics.mjs'
import { registerChatRoutes } from './http/routes/chats.mjs'
import { registerReactionPollRoutes } from './http/routes/reactions-poll.mjs'
import { registerStoryRoutes } from './http/routes/stories.mjs'
import { registerTestimonialRoutes } from './http/routes/testimonials.mjs'
import { registerBirthDateCampaignRoutes } from './http/routes/birth-date-campaign.mjs'
import { registerAdminKeyRotationRoutes } from './http/routes/admin-key-rotation.mjs'
import { createPasskeyService } from './passkey.mjs'
import { installStaticFrontend } from './static-frontend.mjs'

// Composition root: middleware, auth, services, then route groups in their
// original registration order. Route order is characterization-tested.
export function createMusbookApp(
  store,
  { isProd = false, staticDir = null, aiModerator = createAiModerator(), imageStorage = createR2Storage(), authV2, mailer, verifyGoogleToken, passkeyService = createPasskeyService() } = {},
) {
  const app = express()
  const requestHelpers = createRequestHelpers()
  const buildHelp = createHelpBuilder({ getBaseUrl: requestHelpers.getBaseUrl })
  const auth = createAuth({ store, buildHelp, isProd, verifyGoogleToken })
  const presentation = createPresentation()
  const images = createImageService({ store, imageStorage })
  const notifications = createNotificationService({ store })
  const aiModeration = createAiModerationService({
    store,
    aiModerator,
    getCachedLinkPreview: notifications.getCachedLinkPreview,
  })
  const viewerService = createViewerService({
    store,
    resolveMuse: auth.resolveMuse,
    resolveOwner: auth.resolveOwner,
  })
  const contentAccess = createContentAccess({
    store,
    resolveViewer: viewerService.resolveViewer,
    canSeeModerationHidden: viewerService.canSeeModerationHidden,
    canViewPost: viewerService.canViewPost,
  })

  const context = {
    store,
    isProd,
    authV2,
    mailer,
    verifyGoogleToken,
    passkeyService,
    aiModerator,
    imageStorage,
    buildHelp,
    ...auth,
    ...presentation,
    ...images,
    ...notifications,
    ...aiModeration,
    ...viewerService,
    ...contentAccess,
    ...requestHelpers,
  }

  // Single-origin VPS deployment: Express also serves the built
  // frontend. Installed before the API middleware so asset requests
  // never reach the database-init middleware; /api paths fall
  // through untouched. Absent on Vercel (staticDir not passed),
  // where the platform serves dist itself.
  if (staticDir) installStaticFrontend(app, staticDir)

  installHttpMiddleware(app, { isProd, store, resolveMuse: auth.resolveMuse, buildHelp })

  registerPublicRoutes(app, context)
  registerOwnerAuthRoutes(app, context)
  registerOwnerNotificationRoutes(app, context)
  registerOwnerAccountRoutes(app, context)
  registerJoinRoutes(app, context)
  registerHelpInboxRoutes(app, context)
  registerModerationPostRoutes(app, context)
  registerViewRoutes(app, context)
  registerModerationCommentLinkRoutes(app, context)
  registerNameReviewRoutes(app, context)
  registerModerationInboxRoutes(app, context)
  registerModerationAccessRoutes(app, context)
  registerMeSafetyRoutes(app, context)
  registerPublicReportRoutes(app, context)
  registerProfileFriendRoutes(app, context)
  registerFeedRoutes(app, context)
  registerPostRoutes(app, context)
  registerCommentRoutes(app, context)
  registerDevTopicRoutes(app, context)
  registerChatRoutes(app, context)
  registerReactionPollRoutes(app, context)
  registerStoryRoutes(app, context)
  registerTestimonialRoutes(app, context)
  registerBirthDateCampaignRoutes(app, context)
  registerAdminKeyRotationRoutes(app, context)

  // Generic error surface: log only the error code, never values, and
  // never leak stack traces or internal messages to the client. A
  // missing field-encryption key lands here as a plain 500 after the
  // affected write has already been refused before storing anything.
  app.use(function genericErrorHandler(err, _req, res, _next) {
    console.error('request_failed', err?.code || err?.name || 'error')
    if (res.headersSent) return
    res.status(500).json({ error: 'Szerverhiba, próbáld újra egy perc múlva.' })
  })

  return app
}
