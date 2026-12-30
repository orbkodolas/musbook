import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

// Indexelhető tartalom a teljes viewportos bejelentkező alatt: görgetés
// után jelenik meg, az első képernyőbe nem lóg bele. A vélemény-sor csak
// legalább öt jóváhagyott véleménynél látszik (szerveroldalon is így van).
type Testimonial = {
  id: string
  username: string | null
  avatarUrl: string | null
  text: string
  stars: number
}

function Stars({ value }: { value: number }) {
  return (
    <span className="text-amber-300" role="img" aria-label={`${value}/5`}>
      {'★'.repeat(value)}
      <span className="text-white/25">{'★'.repeat(Math.max(0, 5 - value))}</span>
    </span>
  )
}

export default function LandingSection({ onRegister }: { onRegister: () => void }) {
  const { t } = useTranslation()
  const [testimonials, setTestimonials] = useState<Testimonial[]>([])

  useEffect(() => {
    let cancelled = false
    fetch('/api/testimonials')
      .then((response) => response.json())
      .then((data) => {
        if (!cancelled && data?.visible && Array.isArray(data.testimonials)) {
          setTestimonials(data.testimonials)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  const blocks = [
    ['landing.whatTitle', 'landing.whatBody'],
    ['landing.whyTitle', 'landing.whyBody'],
    ['landing.usefulTitle', 'landing.usefulBody'],
    ['landing.whoTitle', 'landing.whoBody'],
    ['landing.nameTitle', 'landing.nameBody'],
    ['landing.faqTitle', 'landing.faqBody'],
    ['landing.trustTitle', 'landing.trustBody'],
  ] as const

  return (
    <div className="relative bg-[#000000] text-white">
      <section className="mx-auto w-full max-w-3xl px-5 py-14 lg:max-w-5xl lg:px-12 lg:py-20">
        <div className="grid gap-10 lg:grid-cols-2 lg:gap-x-14 lg:gap-y-12">
          {blocks.map(([titleKey, bodyKey]) => (
            <article key={titleKey}>
              <h2 className="text-2xl font-semibold tracking-tight lg:text-3xl">{t(titleKey)}</h2>
              <p className="mt-3 leading-relaxed text-white/65">{t(bodyKey)}</p>
            </article>
          ))}
        </div>
      </section>

      {testimonials.length >= 5 && (
        <section className="border-t border-white/10">
          <div className="mx-auto w-full max-w-3xl px-5 py-14 lg:max-w-5xl lg:px-12 lg:py-20">
            <h2 className="text-2xl font-semibold tracking-tight lg:text-3xl">
              {t('landing.testimonialsTitle')}
            </h2>
            <p className="mt-2 text-sm text-white/50">{t('landing.testimonialsHint')}</p>
            <div className="mt-8 flex snap-x snap-mandatory gap-4 overflow-x-auto pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:grid lg:snap-none lg:grid-cols-3 lg:overflow-visible">
              {testimonials.map((item) => (
                <figure
                  key={item.id}
                  className="w-[85%] shrink-0 snap-start border-t border-white/15 pt-4 sm:w-[60%] lg:w-auto"
                >
                  <Stars value={item.stars} />
                  <blockquote className="mt-3 leading-relaxed text-white/80">
                    „{item.text}”
                  </blockquote>
                  <figcaption className="mt-4 flex items-center gap-2.5 text-sm font-medium text-white/70">
                    {item.avatarUrl && (
                      <img
                        src={item.avatarUrl}
                        alt=""
                        loading="lazy"
                        className="h-8 w-8 rounded-full object-cover"
                      />
                    )}
                    {item.username}
                  </figcaption>
                </figure>
              ))}
            </div>
          </div>
        </section>
      )}

      <section className="border-t border-white/10">
        <div className="mx-auto w-full max-w-3xl px-5 py-14 text-center lg:max-w-5xl lg:px-12 lg:py-20">
          <h2 className="text-2xl font-semibold tracking-tight lg:text-3xl">
            {t('landing.joinTitle')}
          </h2>
          <p className="mx-auto mt-3 max-w-xl leading-relaxed text-white/65">
            {t('landing.joinBody')}
          </p>
          <button
            type="button"
            onClick={onRegister}
            className="mt-7 rounded-full bg-violet-600 px-8 py-3.5 font-semibold text-white transition hover:bg-violet-500"
          >
            {t('landing.joinTitle')}
          </button>
          <footer className="mt-14 text-xs text-white/55">
            Musbook © 2026 · {t('legalRightsReserved')} ·{' '}
            <a href="/llms.txt" className="underline decoration-white/35 underline-offset-2 hover:text-white">
              llms.txt
            </a>
          </footer>
        </div>
      </section>
    </div>
  )
}
