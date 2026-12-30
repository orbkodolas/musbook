import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('mobile comment panel pins composer to bottom with its own scrolling list', () => {
  const postCard = readFileSync(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8')
  const comments = readFileSync(new URL('../../src/components/CommentsSection.tsx', import.meta.url), 'utf8')
  const sheet = readFileSync(new URL('../../src/components/BottomSheet.tsx', import.meta.url), 'utf8')
  const composer = readFileSync(new URL('../../src/components/AdminCommentComposer.tsx', import.meta.url), 'utf8')

  // Mobile panel owns layout; desktop inline comments do not use panelLayout.
  assert.match(postCard, /contentScrolls=\{false\}\s+keyboardAware/)
  assert.match(postCard, /<div className="flex h-full min-h-0 flex-col px-4">/)
  assert.match(postCard, /data-bottom-sheet-handle className="relative z-10 -mx-4 flex shrink-0/)
  assert.equal((postCard.match(/panelLayout/g) || []).length, 1)
  assert.match(postCard, /\{isOpen && !isMobile && \([\s\S]*<CommentsSection/)
  assert.match(postCard, /\{isOpen && isMobile && \([\s\S]*panelLayout/)

  // Header/list/composer are flex rows: list fills and scrolls, composer is
  // outside the scroller as a shrink-0 footer, so few comments cannot pull
  // it up and many comments cannot slide underneath it.
  assert.match(comments, /panelLayout\?: boolean/)
  assert.match(comments, /'-mx-4 mt-2 flex min-h-0 flex-1 flex-col/)
  assert.match(comments, /'data-bottom-sheet-scroll': true/)
  assert.match(comments, /min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3 \[scroll-padding-bottom:1rem\]/)
  assert.match(comments, /ref=\{loadMoreRef\}[\s\S]*<\/div>\s+\{canAdminComment && postId && onAdminCommented && \(\s+<div className=\{panelLayout \? 'shrink-0' : undefined\}>/)
  assert.match(comments, /element\.closest\('\[data-bottom-sheet-scroll\]'\)/)
  assert.match(composer, /pb-\[max\(0\.5rem,env\(safe-area-inset-bottom\)\)\]/)

  // Keyboard-aware sheet follows visualViewport and cleans listeners up.
  assert.match(sheet, /keyboardAware\?: boolean/)
  assert.match(sheet, /window\.visualViewport/)
  assert.match(sheet, /viewport\.addEventListener\('resize', update\)/)
  assert.match(sheet, /viewport\.addEventListener\('scroll', update\)/)
  assert.match(sheet, /viewport\.removeEventListener\('resize', update\)/)
  assert.match(sheet, /height: `min\(92svh, \$\{visualViewport\.height\}px\)`/)
  assert.match(sheet, /fitContent \? 'max-h-\[92svh\]' : 'h-full'.*min-h-0 flex-col/)

  // Drag-close still keys off the inner scroller being at its top.
  assert.match(sheet, /panel\.querySelector\('\[data-bottom-sheet-scroll\]'\)/)
  assert.match(sheet, /scroller\.scrollTop <= 0/)
  assert.match(sheet, /target\?\.closest\('\[data-bottom-sheet-scroll\]'\)/)

  // Reply/mention/focus and optimistic/moderation/error behaviour preserved.
  assert.match(composer, /startReply\(comment: CommentItem\)/)
  assert.match(composer, /const mention = `@\$\{comment\.username\} `/)
  assert.match(composer, /textarea\.focus\(\)/)
  assert.match(composer, /setPendingText\(value\)/)
  assert.match(composer, /opacity-50/)
  assert.match(composer, /adminCommentModerationPending/)
  assert.match(composer, /setText\(value\)/)
  assert.match(composer, /<InfoToast message=\{toast\}/)
})
