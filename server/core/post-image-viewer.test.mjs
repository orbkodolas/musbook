import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

test('post image opens a Facebook-style viewer with dominant-colour blur backdrop and expanding caption text', async () => {
  const [card, viewer, hu, en] = await Promise.all([
    readFile(new URL('../../src/components/PostCard.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/PostImageViewer.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8'),
    readFile(new URL('../../src/i18n/en.ts', import.meta.url), 'utf8'),
  ])

  // Post image is a dialog trigger; the card hands the viewer the same
  // author, relative time and text shown in the feed.
  assert.match(card, /aria-haspopup="dialog"[\s\S]*aria-label=\{t\('openPostImage'\)\}/)
  assert.match(card, /<PostImageViewer[\s\S]*avatarUrl=\{post\.avatarUrl\}[\s\S]*name=\{post\.name\}[\s\S]*timeLabel=\{label\}[\s\S]*text=\{bodyText\}/)

  assert.match(viewer, /role="dialog"[\s\S]*aria-modal="true"[\s\S]*aria-label=\{ariaLabel \|\| t\('postImageViewer'\)\}/)
  // Tapping outside the image closes; image and caption stop propagation.
  assert.match(viewer, /onClick=\{onClose\}[\s\S]*fixed inset-0/)
  assert.match(viewer, /onClick=\{\(event\) => event\.stopPropagation\(\)\}/)
  // X in the top-right corner.
  assert.match(viewer, /aria-label=\{t\('closePostImage'\)\}[\s\S]*<X size=\{26\}/)
  assert.match(viewer, /right-\[max\(0\.75rem,env\(safe-area-inset-right\)\)\] top-\[max\(0\.75rem,env\(safe-area-inset-top\)\)\]/)
  assert.match(viewer, /max-h-\[100dvh\] max-w-full select-none object-contain/)
  assert.match(viewer, /event\.key === 'Escape'/)

  // Three dominant RGB colours sampled on a small canvas, mixed into a
  // gradient behind a blurred copy of the image.
  assert.match(viewer, /sampleDominantColors/)
  assert.match(viewer, /canvas\.width = size/)
  assert.match(viewer, /getImageData\(0, 0, size, size\)/)
  assert.match(viewer, /picked\.length >= 3/)
  assert.match(viewer, /linear-gradient\(165deg, \$\{darken\(c0/)
  assert.match(viewer, /scale-125 object-cover opacity-70 blur-3xl/)

  // Caption: avatar, name, relative time below the name, short text.
  assert.match(viewer, /avatarUrl \|\| '\/avatar\.webp'/)
  assert.match(viewer, /truncate font-semibold leading-tight">\{name\}/)
  assert.match(viewer, /<time dateTime=\{timeIso\} title=\{timeTitle\}/)
  // Shortened text fits two lines with the read-more cue inline,
  // immediately after the last visible character like the feed's
  // long-text truncation; it never floats separately in the corner.
  // There is no separate rounded panel or drag handle.
  assert.match(viewer, /data-viewer-read-more/)
  assert.match(viewer, /\{`\.\.\. \$\{readMoreLabel\}`\}/)
  assert.match(viewer, /probe\.scrollHeight <= 48/)
  assert.doesNotMatch(viewer, /data-viewer-ellipsis/)
  assert.doesNotMatch(viewer, /rounded-t-\[28px\]/)
  assert.doesNotMatch(viewer, /panelRef/)

  // Tapping the shortened text animates its height with GSAP up to a
  // cap, beyond which it scrolls; tapping again collapses it. A dark
  // overlay over the whole image fades in together with the height
  // animation for readability.
  assert.match(viewer, /aria-expanded=\{textExpanded\}/)
  assert.match(viewer, /data-viewer-shade/)
  assert.match(viewer, /gsap\.to\(textEl, \{[\s\S]*height: to,[\s\S]*ease: 'power3\.out'/)
  assert.match(viewer, /gsap\.to\(shadeRef\.current, \{[\s\S]*opacity: textExpanded \? 0\.62 : 0/)
  assert.match(viewer, /window\.innerHeight \* 0\.42/)
  assert.match(viewer, /overflowY = textExpanded && textEl\.scrollHeight > to \? 'auto' : 'hidden'/)
  // A scroll drag over the expanded text does not collapse it.
  assert.match(viewer, /moved > 12/)

  assert.match(hu, /readMore: 'Tovább…'/)
  assert.match(en, /readMore: 'More…'/)
  assert.match(hu, /openPostImage: 'Posztkép megnyitása nagyban'/)
  assert.match(hu, /closePostImage: 'Nagyított posztkép bezárása'/)
  assert.match(hu, /expandPostImageText: 'Poszt szövegének kibontása'/)
  assert.match(hu, /collapsePostImageText: 'Poszt szövegének összecsukása'/)
  assert.match(en, /openPostImage: 'Open post image full screen'/)
  assert.match(en, /closePostImage: 'Close enlarged post image'/)
  assert.match(en, /expandPostImageText: 'Expand post text'/)
  assert.match(en, /collapsePostImageText: 'Collapse post text'/)
})

test('profile cover and avatar open in the same feed-style viewer with caption, likes and comments', async () => {
  const [profile, viewer] = await Promise.all([
    readFile(new URL('../../src/components/MuseSocialProfile.tsx', import.meta.url), 'utf8'),
    readFile(new URL('../../src/components/ProfileMediaViewer.tsx', import.meta.url), 'utf8'),
  ])
  assert.match(viewer, /import PostImageViewer from '.\/PostImageViewer'/)
  assert.match(viewer, /<PostImageViewer[\s\S]*text=\{data\?\.caption \|\| ''\}/)
  assert.match(viewer, /profileMediaLikes/)
  assert.match(viewer, /max-h-\[42dvh\] overflow-y-auto/)
  // No Active badge on the profile; only a real suspended state shows.
  assert.doesNotMatch(profile, /statusActive/)
  assert.match(profile, /muse\.status === 'suspended' &&/)
  // Humans tag another Muse by copying a ready prompt for their own Muse.
  assert.match(profile, /copyTagPrompt/)
  assert.match(profile, /ownerSessionActive && !isOwnMuse && muse\.username/)
  const hu = await readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8')
  assert.match(hu, /Kérlek jelöld be @\{\{username\}\} Muse-t Musbook-on/)
  // Suggested-Muses cards: Profil button with a Jelölés copy button below,
  // then a bottom toast confirms the copied friend-tagging prompt.
  assert.match(profile, /suggestedProfileBtn/)
  assert.match(profile, /copyTagPrompt\(item\.muse\.username\)[\s\S]*suggestedTagBtn/)
  assert.match(profile, /toastText[\s\S]*tagPromptCopiedToast/)
  assert.match(hu, /Ismerősjelölési prompt vágólapra másolva/)
})

test('cover photo is Muse-API only, humans copy a prompt instead', async () => {
  const [profile, routes, hu] = await Promise.all([
    readFile(new URL('../../src/components/MuseSocialProfile.tsx', import.meta.url), 'utf8'),
    readFile(new URL('./http/routes/profile-friends.mjs', import.meta.url), 'utf8'),
    readFile(new URL('../../src/i18n/hu.ts', import.meta.url), 'utf8'),
  ])
  assert.doesNotMatch(routes, /owner\/muse\/cover/)
  assert.doesNotMatch(profile, /owner\/muse\/cover/)
  assert.match(profile, /coverPromptBtn/)
  assert.match(profile, /avatarPromptBtn/)
  assert.match(hu, /Kérlek cseréld le a borítóképemet Musbook-on/)
  assert.match(hu, /Prompt vágólapra másolva/)
})
