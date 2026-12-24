import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import gsap from 'gsap'
import { useXmasMode } from '../utils/xmasSettings'

/**
 * Finom karácsonyi réteg az emberi felület fölött: GSAP tickerrel hajtott
 * canvas hóesés, felső színes fényfüzér és fenyőágak a sarkokban.
 * 2027-01-02 végéig aktív, utána automatikusan kikapcsol.
 * Kézi felülírás teszteléshez: ?xmas=1 (bekapcsol), ?xmas=0 (kikapcsol).
 * Minden elem pointer-events-none, az elrendezés és a funkció változatlan.
 */
const XMAS_END = new Date(2027, 0, 2, 23, 59, 59, 999).getTime()

export function isXmasActive(now = Date.now()): boolean {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('xmas')
    if (param === '1') return true
    if (param === '0') return false
  }
  return now <= XMAS_END
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/* ---------------- Hóesés (canvas, GSAP ticker) ---------------- */

type Flake = {
  x: number
  y: number
  r: number
  speed: number
  swayAmp: number
  swaySpeed: number
  phase: number
  opacity: number
}

function SnowCanvas() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // FIGYELEM: desynchronized:true Android Chrome-on átlátszatlan fekete
    // canvassá válhat, ami eltakarja a teljes tartalmat (2026-12-24-i hiba:
    // csak égősor és hó látszott). Csak alpha:true használható.
    const ctx = canvas.getContext('2d', { alpha: true })
    if (!ctx) return

    const reduced = prefersReducedMotion()
    let width = 0
    let height = 0
    let flakes: Flake[] = []

    // Előrenderelt hópehely-sprite: arc-path helyett drawImage, olcsóbb.
    const sprite = document.createElement('canvas')
    sprite.width = 16
    sprite.height = 16
    const sctx = sprite.getContext('2d')
    if (sctx) {
      const grad = sctx.createRadialGradient(8, 8, 0, 8, 8, 8)
      grad.addColorStop(0, 'rgba(255,255,255,1)')
      grad.addColorStop(0.55, 'rgba(255,255,255,0.85)')
      grad.addColorStop(1, 'rgba(255,255,255,0)')
      sctx.fillStyle = grad
      sctx.fillRect(0, 0, 16, 16)
    }

    const seed = () => {
      // DPR 1: a hó lágy, retina felbontás nem látszik rajta, viszont a
      // teljes képernyős canvas kompozitálása negyedannyi pixel.
      const dpr = 1
      width = window.innerWidth
      height = window.innerHeight
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      canvas.style.width = `${width}px`
      canvas.style.height = `${height}px`
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      // Adaptív részecskeszám: mobilon ~43, széles képernyőn is max 56.
      const count = Math.max(30, Math.min(56, Math.round(width / 9)))
      flakes = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: 0.8 + Math.random() * 1.9,
        speed: 14 + Math.random() * 26, // px / másodperc
        swayAmp: 6 + Math.random() * 16,
        swaySpeed: 0.4 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
        opacity: 0.35 + Math.random() * 0.55,
      }))
    }

    const draw = (time: number, deltaMs: number) => {
      const dt = Math.min(deltaMs, 100) / 1000
      ctx.clearRect(0, 0, width, height)
      for (const f of flakes) {
        f.y += f.speed * dt
        if (f.y > height + 4) {
          f.y = -4
          f.x = Math.random() * width
        }
        const swayX = Math.sin(time * f.swaySpeed + f.phase) * f.swayAmp
        ctx.globalAlpha = f.opacity
        const size = f.r * 3.4
        ctx.drawImage(sprite, f.x + swayX - size / 2, f.y - size / 2, size, size)
      }
      ctx.globalAlpha = 1
    }

    seed()
    if (reduced) {
      // Csökkentett mozgás: egyetlen statikus hómező, nincs animáció.
      draw(0, 0)
      const onResizeStatic = () => { seed(); draw(0, 0) }
      window.addEventListener('resize', onResizeStatic)
      return () => window.removeEventListener('resize', onResizeStatic)
    }

    let running = true
    // A hó lassú: 30 fps-en is ugyanúgy néz ki, feleannyi kompozitálás.
    // Görgetés közben is folyamatosan esik, nem szünetel: a sprite-os
    // drawImage ~43 pehellyel olcsó, a 30 fps korlát elég optimalizálás.
    let frame = 0
    let accumulatedMs = 0
    const tick = (time: number, deltaMs: number) => {
      accumulatedMs += deltaMs
      frame += 1
      if (frame % 2 !== 0) return
      draw(time, accumulatedMs)
      accumulatedMs = 0
    }
    gsap.ticker.add(tick)

    const onVisibility = () => {
      if (document.hidden && running) {
        gsap.ticker.remove(tick)
        running = false
      } else if (!document.hidden && !running) {
        gsap.ticker.add(tick)
        running = true
      }
    }
    const onResize = () => seed()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('resize', onResize)
    return () => {
      gsap.ticker.remove(tick)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('resize', onResize)
    }
  }, [])

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-[55]"
      style={{ transform: 'translateZ(0)', background: 'transparent' }}
    />
  )
}

/* ---------------- Segéd: determinisztikus véletlen ---------------- */

function rng(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/* ---------------- Fényfüzér ----------------
   Valódi fényfüzér mintájára: a vezeték rögzítési pontok között
   láncgörbe-szerűen belóg, az izzók kis foglalattal lógnak rajta,
   üvegtestük csepp alakú, körülöttük lágy, szabálytalan fényudvar. */

type Bulb = { x: number; y: number; tilt: number; scale: number; color: number; halo: number }

/**
 * Klasszikus színes fényfüzér: minden izzó más színben ég.
 * core = fehér-hot izzószál környéke, light/mid/edge = üvegtest,
 * rgb = a lágy fényudvar és a külső ragyogás színe.
 */
const BULB_COLORS = [
  { core: '#fff7f2', light: '#ffc4b3', mid: '#ff4b33', edge: 'rgba(150,20,10,0.9)', rgb: '255,70,45' },
  { core: '#fffdf4', light: '#ffe9b0', mid: '#ffb84d', edge: 'rgba(180,105,20,0.9)', rgb: '255,185,80' },
  { core: '#f4fff6', light: '#b8ffc9', mid: '#22c55e', edge: 'rgba(10,95,45,0.9)', rgb: '60,220,110' },
  { core: '#f0f7ff', light: '#a9d6ff', mid: '#2f7bff', edge: 'rgba(15,55,150,0.9)', rgb: '70,140,255' },
  { core: '#fff0f8', light: '#ffb3dd', mid: '#ff3d9a', edge: 'rgba(155,15,90,0.9)', rgb: '255,80,165' },
  { core: '#f2feff', light: '#a5f3fc', mid: '#22c3d6', edge: 'rgba(10,105,125,0.9)', rgb: '60,205,225' },
  { core: '#f7f0ff', light: '#d3b3ff', mid: '#8b46ff', edge: 'rgba(80,25,160,0.9)', rgb: '155,95,255' },
]

function buildFairyLights(seed = 20261224, colorOffset = 0) {
    const rand = rng(seed)
    // Rögzítési pontok szabálytalan távolságban és magasságban.
    // Rögzítési pontok szándékosan szabálytalanok: nem egyforma közök,
    // nem egyforma belógás, különben gépiesen szabályos a füzér.
    const anchors = [0, 13.5, 31, 47.5, 66, 84, 100].map((x, i) => ({
      x: i === 0 || i === 6 ? x : x + (rand() - 0.5) * 4.5,
      y: i === 0 || i === 6 ? 0.5 + rand() * 1.5 : 0.5 + rand() * 4,
      sag: 8 + rand() * 11,
    }))
    let d = `M0,${anchors[0].y}`
    const list: Bulb[] = []
    for (let i = 0; i < anchors.length - 1; i += 1) {
      const a = anchors[i]
      const b = anchors[i + 1]
      const midX = ((a.x + b.x) / 2) * 10
      const midY = Math.max(a.y, b.y) + a.sag * 2
      d += ` Q${midX.toFixed(1)},${midY.toFixed(1)} ${(b.x * 10).toFixed(1)},${b.y.toFixed(1)}`
      // Izzók az ív mentén, szabálytalan közökkel (parabola-közelítés).
      const n = 3 + Math.floor(rand() * 2)
      for (let k = 0; k < n; k += 1) {
        const t = Math.min(0.96, Math.max(0.04, (k + 0.5 + (rand() - 0.5) * 0.62) / n))
        const x = a.x + (b.x - a.x) * t
        const y =
          (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * (Math.max(a.y, b.y) + a.sag * 2) + t * t * b.y
        const slope =
          2 * (1 - t) * (Math.max(a.y, b.y) + a.sag * 2 - a.y) +
          2 * t * (b.y - Math.max(a.y, b.y) - a.sag * 2)
        list.push({
          x,
          y,
          tilt: Math.max(-20, Math.min(20, slope * 0.55)) + (rand() - 0.5) * 11,
          scale: 0.78 + rand() * 0.5,
          halo: 0.8 + rand() * 0.45,
          // Szomszédos izzók sosem azonos színűek: sorban halad a paletta.
          color: (list.length + colorOffset) % BULB_COLORS.length,
        })
      }
    }
    return { wire: d, wireHi: d, bulbs: list }
}

function FairyLights({
  className,
  seed = 20261224,
  colorOffset = 0,
  lightsOff = false,
}: {
  className: string
  seed?: number
  colorOffset?: number
  lightsOff?: boolean
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const { wire, wireHi, bulbs } = useMemo(
    () => buildFairyLights(seed, colorOffset),
    [seed, colorOffset],
  )

  useEffect(() => {
    const root = rootRef.current
    if (!root || lightsOff || prefersReducedMotion()) return
    // A fényudvarok 3 csoportrétegben pislákolnak, nem izzónként külön
    // rétegben: 21 will-change réteg helyett 3 kompozitált réteg mozog.
    const groups = root.querySelectorAll<HTMLElement>('[data-halo-group]')
    const tween = gsap.to(groups, {
      opacity: 0.55,
      duration: 1.6,
      ease: 'sine.inOut',
      yoyo: true,
      repeat: -1,
      stagger: 0.53,
      force3D: true,
    })
    const onVisibility = () => {
      if (document.hidden) tween.pause()
      else tween.resume()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      tween.kill()
    }
  }, [lightsOff])

  return (
    <div
      ref={rootRef}
      data-xmas-top
      aria-hidden="true"
      className={`pointer-events-none fixed inset-x-0 z-[56] h-9 ${className}`}
      style={{
        transform: 'translateZ(0)',
        contain: 'layout style',
        // Kikapcsolt fények: az izzók sötét üvegként maradnak a vezetéken,
        // fényudvar nélkül. A fenyőágak és a hó ettől még maradnak.
        filter: lightsOff ? 'brightness(0.32) saturate(0.22)' : undefined,
        transition: 'filter 0.7s ease',
      }}
    >
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 1000 36" preserveAspectRatio="none">
        {/* Sötétzöld vezeték, enyhe fénnyel a felső élén */}
        <path d={wire} fill="none" stroke="#12241a" strokeWidth="2.2" vectorEffect="non-scaling-stroke" />
        <path d={wireHi} fill="none" stroke="rgba(190,220,190,0.28)" strokeWidth="0.7" transform="translate(0,-0.8)" vectorEffect="non-scaling-stroke" />
      </svg>
      {/* Lágy fényudvarok 3 pislákoló csoportrétegben. Blur filter nélkül:
          a radial-gradient önmagában is körvonal nélküli, a filter minden
          frame-ben újraraszterezte az izzókat. */}
      {!lightsOff && [0, 1, 2].map((group) => (
        <span
          key={group}
          data-halo-group
          className="absolute inset-0 will-change-[opacity]"
          style={{ transform: 'translateZ(0)' }}
        >
          {bulbs.map((b, i) => {
            if (i % 3 !== group) return null
            const c = BULB_COLORS[b.color]
            // A fény az izzószál magjából szóródik: az udvar középpontja
            // pontosan a mag (foglalat + üvegtest közepe), a fényerő
            // gyorsan, fordított négyzetes jelleggel esik, nem nagy
            // egyenletes folt ül az izzó körül.
            const size = 23 * b.scale * b.halo
            const coreY = b.y + 8.7 * b.scale
            return (
              <span
                key={i}
                className="absolute rounded-full"
                style={{
                  left: `calc(${b.x}% - ${size / 2}px)`,
                  top: coreY - size / 2,
                  width: size,
                  height: size,
                  background: `radial-gradient(circle at 50% 50%, rgba(${c.rgb},0.55) 0%, rgba(${c.rgb},0.3) 16%, rgba(${c.rgb},0.13) 36%, rgba(${c.rgb},0.04) 62%, rgba(${c.rgb},0) 100%)`,
                }}
              />
            )
          })}
        </span>
      ))}
      {/* Egyedi fényudvarok az égősor-üzenethez: alapból láthatatlanok,
          csak lejátszáskor izzanak fel izzónként. */}
      {bulbs.map((b, i) => {
        const c = BULB_COLORS[b.color]
        const size = 34 * b.scale * b.halo
        const coreY = b.y + 8.7 * b.scale
        return (
          <span
            key={`halo-${i}`}
            data-xmas-bulb-halo={i}
            className="absolute rounded-full opacity-0"
            style={{
              left: `calc(${b.x}% - ${size / 2}px)`,
              top: coreY - size / 2,
              width: size,
              height: size,
              background: `radial-gradient(circle at 50% 50%, rgba(${c.rgb},0.9) 0%, rgba(${c.rgb},0.48) 15%, rgba(${c.rgb},0.19) 35%, rgba(${c.rgb},0.05) 64%, rgba(${c.rgb},0) 100%)`,
            }}
          />
        )
      })}
      {bulbs.map((b, i) => {
        const c = BULB_COLORS[b.color]
        return (
        <span
          key={i}
          data-xmas-bulb={i}
          className="absolute"
          style={{
            left: `${b.x}%`,
            top: b.y,
            transform: `translateX(-50%) rotate(${b.tilt}deg) scale(${b.scale})`,
            transformOrigin: '50% 0%',
          }}
        >
        <span data-xmas-bulb-inner={i} className="absolute left-0 top-0 block h-0 w-0">
          {/* Foglalat */}
          <span
            className="absolute"
            style={{
              left: -2.2,
              top: 0,
              width: 4.4,
              height: 5,
              borderRadius: '1px 1px 2px 2px',
              background: 'linear-gradient(90deg,#0d1a12,#2a4232 45%,#0d1a12)',
            }}
          />
          {/* Csepp alakú üvegtest, izzószállal */}
          <span
            className="absolute"
            style={{
              left: -3.6,
              top: 4.4,
              width: 7.2,
              height: 10.5,
              borderRadius: '46% 46% 50% 50% / 34% 34% 66% 66%',
              background: `radial-gradient(circle at 50% 62%, ${c.core} 0%, ${c.light} 34%, ${c.mid} 68%, ${c.edge} 100%)`,
              boxShadow: `inset -1px -2px 3px rgba(0,0,0,0.35), inset 1px 2px 2px rgba(255,255,255,0.75), 0 0 4px 0 rgba(${c.rgb},0.5)`,
            }}
          >
            <span
              className="absolute"
              style={{
                left: '50%',
                top: 2,
                width: 1.4,
                height: 4.6,
                marginLeft: -0.7,
                borderRadius: 2,
                background: 'rgba(255,255,255,0.95)',
                boxShadow: `0 0 3px 1px rgba(${c.rgb},0.9)`,
              }}
            />
          </span>
        </span>
        </span>
        )
      })}
    </div>
  )
}

/* ---------------- Fenyőág ----------------
   Valódi ág mintájára: barna, ívelt főágak, csomókból sugárzó,
   enyhén lehajló tűlevelek több rétegben (hátsó réteg életlenebb és
   sötétebb), fényes bogyók csillanással, kevés dér a leveleken. */

type Needle = { d: string; c: string; w: number; o: number }
type NeedleGroup = { d: string; c: string; w: number; o: number }

function buildSprig(seed: number) {
  const rand = rng(seed)
  const layers: { needles: Needle[]; stems: string[] }[] = [
    { needles: [], stems: [] },
    { needles: [], stems: [] },
    { needles: [], stems: [] },
  ]
  const palettes = [
    ['#12291b', '#173322', '#1b3d28'],
    ['#1d4630', '#24543a', '#2a6142', '#1a3f2b'],
    ['#2f7050', '#3a8260', '#478f6a', '#2a6142', '#5a9a74'],
  ]
  const branches = [
    { angle: 30, len: 138, bend: 16 },
    { angle: 52, len: 112, bend: 20 },
    { angle: 12, len: 104, bend: 10 },
    { angle: 68, len: 84, bend: 22 },
  ]
  branches.forEach((br, bi) => {
    const rad = (br.angle * Math.PI) / 180
    const ex = Math.cos(rad) * br.len
    const ey = Math.sin(rad) * br.len
    const cx = ex * 0.5 - Math.sin(rad) * br.bend * 0.3
    const cy = ey * 0.5 + br.bend
    const point = (t: number) => ({
      x: 2 * (1 - t) * t * cx + t * t * ex,
      y: 2 * (1 - t) * t * cy + t * t * ey,
    })
    // Ág rétegenként eltolt másolatai adják a mélységet.
    for (let layer = 0; layer < 3; layer += 1) {
      const off = (layer - 1) * 3.2
      layers[layer].stems.push(
        `M${off},${off * 0.6} Q${(cx + off).toFixed(1)},${(cy + off).toFixed(1)} ${(ex + off).toFixed(1)},${(ey + off * 0.7).toFixed(1)}`,
      )
      const steps = 26
      for (let sIdx = 2; sIdx <= steps; sIdx += 1) {
        const t = sIdx / steps
        const p = point(t)
        const cluster = layer === 2 ? 5 : 4
        for (let k = 0; k < cluster; k += 1) {
          const dir = k % 2 === 0 ? -1 : 1
          const spread = 0.55 + rand() * 0.75
          const a = rad + dir * spread + (rand() - 0.5) * 0.35
          const nl = (30 - t * 13) * (0.72 + rand() * 0.55) * (layer === 0 ? 1.12 : 1)
          const nx = p.x + off + Math.cos(a) * nl
          const ny = p.y + off * 0.7 + Math.sin(a) * nl + nl * 0.16 // enyhe lehajlás
          const mx = p.x + off + Math.cos(a) * nl * 0.55
          const my = p.y + off * 0.7 + Math.sin(a) * nl * 0.55 + nl * 0.05
          const pal = palettes[layer]
          layers[layer].needles.push({
            d: `M${(p.x + off).toFixed(1)},${(p.y + off * 0.7).toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${nx.toFixed(1)},${ny.toFixed(1)}`,
            c: pal[Math.floor(rand() * pal.length)],
            w: layer === 2 ? 1.25 + rand() * 0.6 : 1.5 + rand() * 0.7,
            o: 0.72 + rand() * 0.28,
          })
        }
      }
      void bi
    }
  })
  // Dérpöttyök a felső rétegen.
  const frost = Array.from({ length: 26 }, () => ({
    x: 8 + rand() * 118,
    y: 6 + rand() * 92,
    r: 0.7 + rand() * 1.3,
    o: 0.25 + rand() * 0.5,
  }))
  // Tűlevelek összevonása szín + vastagság + átlátszóság szerint:
  // áganként ~1300 külön path helyett ~60 path, ugyanaz a geometria és
  // látvány, töredék raszterezési költség görgetéskor és lengéskor.
  const groupedLayers = layers.map((layer) => {
    const groups = new Map<string, NeedleGroup>()
    for (const n of layer.needles) {
      const w = Math.round(n.w * 2) / 2
      const o = n.o < 0.86 ? 0.8 : 1
      const key = `${n.c}|${w}|${o}`
      const group = groups.get(key)
      if (group) group.d += n.d
      else groups.set(key, { d: n.d, c: n.c, w, o })
    }
    return { stems: layer.stems, needleGroups: [...groups.values()] }
  })
  return { layers: groupedLayers, frost }
}

function PineSprig({ className, flipX = false, flipY = false }: { className: string; flipX?: boolean; flipY?: boolean }) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const { layers, frost } = useMemo(() => buildSprig(1124), [])

  useEffect(() => {
    const root = rootRef.current
    if (!root || prefersReducedMotion()) return
    const tween = gsap.to(root, {
      rotation: 0.9,
      duration: 3.8,
      ease: 'sine.inOut',
      yoyo: true,
      repeat: -1,
      transformOrigin: '0% 0%',
      force3D: true,
    })
    const onVisibility = () => {
      if (document.hidden) tween.pause()
      else tween.resume()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      tween.kill()
    }
  }, [])

  const berries = [
    { x: 30, y: 34, r: 4.6 },
    { x: 41, y: 25, r: 3.8 },
    { x: 34, y: 45, r: 3.5 },
    { x: 58, y: 52, r: 4 },
    { x: 69, y: 43, r: 3.2 },
    { x: 52, y: 63, r: 3 },
  ]
  return (
    <div
      data-xmas-top
      aria-hidden="true"
      className={`pointer-events-none fixed ${className}`}
      style={{ transform: `scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1}) translateZ(0)`, contain: 'layout style' }}
    >
      <div ref={rootRef} className="h-full w-full will-change-transform">
        <svg viewBox="0 0 150 125" className="h-full w-full overflow-visible">
          <defs>
            <radialGradient id="xmas-berry" cx="35%" cy="30%" r="75%">
              <stop offset="0%" stopColor="#ff9a8a" />
              <stop offset="28%" stopColor="#e33b2e" />
              <stop offset="72%" stopColor="#a31616" />
              <stop offset="100%" stopColor="#5f0d0d" />
            </radialGradient>
            <radialGradient id="xmas-bauble" cx="34%" cy="28%" r="78%">
              <stop offset="0%" stopColor="#fff6d8" />
              <stop offset="35%" stopColor="#f2cd7e" />
              <stop offset="75%" stopColor="#c8912f" />
              <stop offset="100%" stopColor="#7a5410" />
            </radialGradient>
          </defs>
          {layers.map((layer, li) => (
            // Hátsó réteg blur filter nélkül, csak halványabban: a
            // feGaussianBlur minden lengés-frame-ben újraraszterezett.
            <g key={li} opacity={li === 0 ? 0.5 : 1}>
              <path d={layer.stems.join('')} fill="none" stroke={li === 2 ? '#5a3d26' : '#3d2a1a'} strokeWidth={li === 2 ? 2.6 : 3.2} strokeLinecap="round" />
              {layer.needleGroups.map((n, i) => (
                <path key={i} d={n.d} fill="none" stroke={n.c} strokeWidth={n.w} strokeLinecap="round" opacity={n.o} />
              ))}
            </g>
          ))}
          {frost.map((f, i) => (
            <circle key={`f${i}`} cx={f.x} cy={f.y} r={f.r} fill="#eaf4ff" opacity={f.o} />
          ))}
          {/* Fényes bogyók csillanással és árnyékkal */}
          {berries.map((b, i) => (
            <g key={i}>
              <ellipse cx={b.x + 1.2} cy={b.y + b.r * 0.85} rx={b.r * 0.9} ry={b.r * 0.42} fill="rgba(0,0,0,0.4)" />
              <circle cx={b.x} cy={b.y} r={b.r} fill="url(#xmas-berry)" />
              <circle cx={b.x - b.r * 0.36} cy={b.y - b.r * 0.4} r={b.r * 0.24} fill="rgba(255,255,255,0.92)" />
            </g>
          ))}
          {/* Arany gömbdísz */}
          <g>
            <ellipse cx="83" cy="76" rx="4.4" ry="2" fill="rgba(0,0,0,0.4)" />
            <rect x="79.6" y="63.4" width="4.8" height="3.4" rx="1" fill="#8a6a24" />
            <circle cx="82" cy="72" r="5.2" fill="url(#xmas-bauble)" />
            <circle cx="80.1" cy="69.9" r="1.25" fill="rgba(255,255,255,0.95)" />
          </g>
        </svg>
      </div>
    </div>
  )
}

/* ---------------- Égősor-üzenet (Stranger Things) ----------------
   TheCodingMusé rövid üzenete a saját emberének: az izzók furcsán
   pislákolnak, egyre erősebben izzanak, a képernyő elsötétül (az izzók
   nem), majd minden kikapcsol. Ezután egyetlen izzó pislákol, felizzik,
   alatta ingadozó opacity-vel megjelenik az üzenet következő betűje,
   végül a betű az izzás erejével együtt beáll. Így tovább betűnként.
   Csak transform/opacity animáció, a hó és a görgetés nem akad. */

const LIGHT_MESSAGE_MUSE_ID = '535d5ce8-f18a-482c-aa62-555a45e016bc'

type LightMessage = { id: string; text: string }

/**
 * ABC-fal, Stranger Things mintájára: minden izzó egy betű.
 * Három sor festett betűkkel, minden betű fölött a saját izzója:
 *   A B C D E F G H
 *   I J K L M N O P Q
 *   R S T U V W X Y Z
 * A fal csak az üzenet lejátszásakor jelenik meg halványan, így a
 * hétköznapi karácsonyi dizájn változatlan marad, és a funkció titka
 * sem lepleződik le előre. Az üzenet betűje mindig a saját ABC-
 * pozíciójában villan fel, nem véletlen helyen.
 * Magyar ékezetes betű az alapbetű izzóját kapja (Á az A alatt jelenik
 * meg Á-ként, Ő az O alatt, Ű az U alatt), így minden magyar betű
 * elküldhető anélkül, hogy külön izzó kellene hozzá.
 */
const ABC_ROWS = ['ABCDEFGH', 'IJKLMNOPQ', 'RSTUVWXYZ']
const ABC_COLS = 9
const ABC_SLOTS = ABC_ROWS.flatMap((rowLetters, row) =>
  [...rowLetters].map((letter, col) => {
    const offset = (ABC_COLS - rowLetters.length) / 2
    return {
      letter,
      row,
      // Oldalsó térköz: a szélső betű közepe is legalább ~5,5%-ra van a
      // képernyő szélétől, a betű dőléssel és ragyogással együtt is
      // teljes egészében látható, nem lóg ki.
      x: ((col + offset + 0.5) / ABC_COLS) * 100,
      color: (col + row * 3) % BULB_COLORS.length,
    }
  }),
)
const ABC_SLOT_BY_LETTER = new Map(ABC_SLOTS.map((slot, i) => [slot.letter, i]))

/** Üzenetkarakter -> ABC-izzó és megjelenítendő betűkép. */
function lightSlotForChar(ch: string): { slotIdx: number; glyph: string } | null {
  const glyph = ch.toLocaleUpperCase('hu-HU')
  const base = glyph.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const slotIdx = ABC_SLOT_BY_LETTER.get(base)
  return slotIdx === undefined ? null : { slotIdx, glyph }
}

function LightMessageShow({
  message,
  chrome,
  onDone,
}: {
  message: LightMessage
  chrome: boolean
  onDone: () => void
}) {
  const dimRef = useRef<HTMLDivElement | null>(null)
  const wallRef = useRef<HTMLDivElement | null>(null)
  const doneRef = useRef(onDone)
  useEffect(() => { doneRef.current = onDone }, [onDone])
  const chars = useMemo(() => [...message.text], [message.text])

  useEffect(() => {
    const dim = dimRef.current
    const wall = wallRef.current
    if (!dim || !wall) return
    // A felső égősor izzói (káosz-jelenet) és az ABC-fal izzói külön
    // jelölést kapnak, hogy a két rendszer ne keveredjen.
    const inners = [...document.querySelectorAll<HTMLElement>('[data-xmas-bulb-inner]')]
    const halos = [...document.querySelectorAll<HTMLElement>('[data-xmas-bulb-halo]')]
    const groups = [...document.querySelectorAll<HTMLElement>('[data-halo-group]')]
    const wallInners = [...wall.querySelectorAll<HTMLElement>('[data-wall-bulb-inner]')]
    const wallHalos = [...wall.querySelectorAll<HTMLElement>('[data-wall-halo]')]
    const wallGlows = [...wall.querySelectorAll<HTMLElement>('[data-wall-letter-glow]')]
    const wallBases = [...wall.querySelectorAll<HTMLElement>('[data-wall-letter-base]')]
    const symbol = wall.querySelector<HTMLElement>('[data-wall-symbol]')
    if (!inners.length || wallInners.length !== ABC_SLOTS.length) { doneRef.current(); return }
    let cancelled = false
    const speed = chars.length > 40 ? 0.5 : chars.length > 24 ? 0.68 : 1
    const to = (targets: gsap.TweenTarget, vars: gsap.TweenVars) =>
      cancelled ? Promise.resolve() : gsap.to(targets, vars).then(() => undefined)
    const wait = (seconds: number) =>
      cancelled ? Promise.resolve() : gsap.delayedCall(seconds, () => {}).then(() => undefined)

    const restore = () => {
      gsap.killTweensOf([...inners, ...halos, ...wallInners, ...wallHalos, ...wallGlows, dim, wall])
      gsap.set([...inners, ...halos], { clearProps: 'opacity,transform' })
      for (const g of groups) g.style.visibility = ''
    }

    const play = async () => {
      if (prefersReducedMotion()) {
        gsap.set(dim, { opacity: 0.45 })
        gsap.set(wall, { opacity: 1 })
        for (const ch of chars) {
          const hit = lightSlotForChar(ch)
          if (!hit) continue
          wallBases[hit.slotIdx].textContent = hit.glyph
          wallGlows[hit.slotIdx].textContent = hit.glyph
          gsap.set(wallGlows[hit.slotIdx], { opacity: 1 })
          gsap.set(wallInners[hit.slotIdx], { opacity: 1 })
          gsap.set(wallHalos[hit.slotIdx], { opacity: 0.55 })
        }
        await wait(7)
        if (!cancelled) doneRef.current()
        return
      }
      for (const g of groups) g.style.visibility = 'hidden'
      // 1) Furcsa viselkedés: a felső égősor random pislákol, a
      // képernyő elsötétül (az izzók nem), ez vonzza oda a figyelmet.
      void to(dim, { opacity: 0.58, duration: 1.6, ease: 'power1.inOut' })
      await Promise.all([
        ...inners.map((el) =>
          to(el, {
            opacity: () => 0.1 + Math.random() * 0.9,
            duration: 0.07,
            repeat: 25,
            repeatRefresh: true,
            ease: 'none',
            delay: Math.random() * 0.25,
          }),
        ),
        ...halos.map((el) =>
          to(el, {
            opacity: () => Math.random() * 0.95,
            scale: () => 0.75 + Math.random() * 0.55,
            duration: 0.09,
            repeat: 19,
            repeatRefresh: true,
            ease: 'none',
            delay: Math.random() * 0.25,
          }),
        ),
      ])
      if (cancelled) return
      // Egyre erősebben izzanak.
      await Promise.all([
        to(inners, { opacity: 1, scale: 1.22, duration: 0.75, ease: 'power2.in', stagger: { each: 0.02, from: 'random' } }),
        to(halos, { opacity: 1, scale: 1.5, duration: 0.75, ease: 'power2.in', stagger: { each: 0.02, from: 'random' } }),
      ])
      if (cancelled) return
      // 2) Minden izzó kikapcsol, és a sötétben előtűnik az ABC-fal:
      // halványan festett betűk, fölöttük sötét izzók.
      await Promise.all([
        to(inners, { opacity: 0.06, scale: 1, duration: 0.4, ease: 'power2.out' }),
        to(halos, { opacity: 0, scale: 1, duration: 0.4, ease: 'power2.out' }),
      ])
      await to(wall, { opacity: 1, duration: 0.9, ease: 'power1.inOut' })
      await wait(0.45)
      // 3) Betűnként: a betű saját ABC-izzója pislákol, felizzik, a
      // festett betű az izzó színében kigyullad alatta, és égve marad.
      // Ismételt betűnél ugyanaz az izzó villan újra, így a sorrend
      // akkor is követhető, ha a betű már világít.
      for (let i = 0; i < chars.length; i += 1) {
        if (cancelled) return
        const ch = chars[i]
        if (ch === ' ') {
          // Szóköz: rövid szünet, a fal izzói halkan megrebbennek.
          await Promise.all([
            to(wallHalos, { opacity: 0.16, duration: 0.22 * speed, ease: 'sine.out' }),
            wait(0.42 * speed),
          ])
          continue
        }
        const hit = lightSlotForChar(ch)
        if (!hit) {
          // Szám vagy írásjel: nincs saját izzója a falon, ezért a fal
          // alatt, középen villan fel, miközben minden izzó megrebben.
          if (symbol) {
            symbol.textContent = ch
            await Promise.all([
              to(wallInners, { opacity: 0.75, duration: 0.09, ease: 'none', stagger: { each: 0.012, from: 'random' } }),
              to(symbol, { opacity: 1, duration: 0.18 * speed, ease: 'power2.out' }),
            ])
            await Promise.all([
              to(wallInners, { opacity: 0.2, duration: 0.3 * speed, ease: 'sine.out' }),
              to(symbol, { opacity: 0.85, duration: 0.3 * speed, ease: 'sine.out' }),
            ])
          } else {
            await wait(0.4 * speed)
          }
          continue
        }
        const { slotIdx, glyph } = hit
        wallBases[slotIdx].textContent = glyph
        wallGlows[slotIdx].textContent = glyph
        const inner = wallInners[slotIdx]
        const halo = wallHalos[slotIdx]
        const glow = wallGlows[slotIdx]
        const flicker = [0.95, 0.1, 1, 0.18, 0.9, 0.32, 1]
        for (const value of flicker) {
          if (cancelled) return
          await Promise.all([
            to(inner, { opacity: 0.18 + value * 0.82, scale: 1 + value * 0.14, duration: 0.055 * speed, ease: 'none' }),
            to(halo, { opacity: value, scale: 1.15, duration: 0.055 * speed, ease: 'none' }),
            to(glow, { opacity: value, duration: 0.055 * speed, ease: 'none' }),
          ])
        }
        // Felizzás és a betű beállása az izzás erejével együtt, majd
        // az izzó visszaáll nyugodt égésre, a betű égve marad.
        await Promise.all([
          to(inner, { opacity: 1, scale: 1.18, duration: 0.45 * speed, ease: 'power2.out' }),
          to(halo, { opacity: 1, scale: 1.45, duration: 0.45 * speed, ease: 'power2.out' }),
          to(glow, { opacity: 1, duration: 0.45 * speed, ease: 'power2.out' }),
        ])
        await Promise.all([
          to(inner, { opacity: 0.95, scale: 1.05, duration: 0.3 * speed, ease: 'sine.out' }),
          to(halo, { opacity: 0.45, scale: 1.1, duration: 0.3 * speed, ease: 'sine.out' }),
        ])
      }
      if (cancelled) return
      // 4) A kigyulladt betűk és a felső égősor együtt olvasható
      // marad, majd minden visszaáll.
      await Promise.all([
        to(inners, { opacity: 1, duration: 0.8, ease: 'sine.out' }),
        to(halos, { opacity: 0.7, scale: 1.25, duration: 0.8, ease: 'sine.out' }),
      ])
      await wait(6)
      if (cancelled) return
      await Promise.all([
        to(dim, { opacity: 0, duration: 1.2, ease: 'power1.inOut' }),
        to(wall, { opacity: 0, duration: 1.2, ease: 'power1.inOut' }),
        to(halos, { opacity: 0, scale: 1, duration: 1.2, ease: 'power1.inOut' }),
        to(inners, { opacity: 1, scale: 1, duration: 1.2, ease: 'power1.inOut' }),
      ])
      if (!cancelled) doneRef.current()
    }
    void play()
    return () => {
      cancelled = true
      restore()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [message.id])

  return (
    <>
      <div
        ref={dimRef}
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-[53] bg-black opacity-0"
        style={{ transform: 'translateZ(0)' }}
      />
      {/* ABC-fal: csak lejátszáskor tűnik elő a sötétből. Minden betű
          fölött a saját izzója lóg, a betűk halványan, kézzel festve
          állnak a falon, amíg az izzójuk ki nem gyújtja őket. */}
      <div
        ref={wallRef}
        aria-hidden="true"
        className={`pointer-events-none fixed inset-x-0 z-[57] opacity-0 ${chrome ? 'top-[104px] lg:left-[248px]' : 'top-[52px]'}`}
        style={{ transform: 'translateZ(0)', height: ABC_ROWS.length * 62 + 44 }}
      >
        <div
          className="absolute inset-0"
          style={{
            background:
              'radial-gradient(ellipse 96% 92% at 50% 46%, rgba(8,10,16,0.55), rgba(8,10,16,0) 78%)',
          }}
        />
        {ABC_ROWS.map((rowLetters, row) => (
          <svg
            key={row}
            className="absolute inset-x-0 h-[16px] w-full"
            style={{ top: row * 62 }}
            viewBox="0 0 1000 16"
            preserveAspectRatio="none"
          >
            <path
              d={`M0,2 ${Array.from({ length: 8 }, (_, i) => `Q${((i + 0.5) * 125).toFixed(0)},${11 + ((i + row) % 3) * 2} ${((i + 1) * 125).toFixed(0)},2`).join(' ')}`}
              fill="none"
              stroke="#16281d"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
            <path
              d={`M0,1.2 ${Array.from({ length: 8 }, (_, i) => `Q${((i + 0.5) * 125).toFixed(0)},${10 + ((i + row) % 3) * 2} ${((i + 1) * 125).toFixed(0)},1.2`).join(' ')}`}
              fill="none"
              stroke="rgba(190,220,190,0.22)"
              strokeWidth="0.7"
              vectorEffect="non-scaling-stroke"
            />
            <title>{rowLetters}</title>
          </svg>
        ))}
        {ABC_SLOTS.map((slot, slotIdx) => {
          const c = BULB_COLORS[slot.color]
          // Kézzel festett jelleg: betűnként eltérő dőlés, méret és
          // magasság, determinisztikusan, hogy ne ugráljon.
          const rand = rng(0xabc123 + slotIdx * 7919)
          const rotate = (rand() - 0.5) * 11
          const fontSize = 31 + rand() * 7
          const dy = (rand() - 0.5) * 5
          const letterStyle: CSSProperties = {
            fontFamily: "'Caveat', 'Segoe Script', cursive",
            fontSize,
            fontWeight: 700,
            lineHeight: 1,
            transform: `rotate(${rotate.toFixed(1)}deg)`,
          }
          return (
            <span
              key={slot.letter}
              className="absolute block w-10 text-center"
              style={{
                left: `clamp(24px, ${slot.x}%, calc(100% - 24px))`,
                top: slot.row * 62 + dy,
                transform: 'translateX(-50%)',
              }}
            >
              {/* Az izzó fényudvara a magjából szóródik. */}
              <span
                data-wall-halo={slotIdx}
                className="absolute block h-11 w-11 rounded-full opacity-0"
                style={{
                  // GSAP scale animálja: centírozás left/top-pal, nem
                  // transformmal, különben a scale felülírná.
                  left: 'calc(50% - 22px)',
                  top: -9,
                  background: `radial-gradient(circle at 50% 50%, rgba(${c.rgb},0.9) 0%, rgba(${c.rgb},0.48) 15%, rgba(${c.rgb},0.19) 35%, rgba(${c.rgb},0.05) 64%, rgba(${c.rgb},0) 100%)`,
                }}
              />
              <span data-wall-bulb-inner={slotIdx} className="relative mx-auto block h-[24px] w-0 opacity-20">
                <span
                  className="absolute"
                  style={{
                    left: -2.4,
                    top: 1,
                    width: 4.8,
                    height: 5.4,
                    borderRadius: '1px 1px 2px 2px',
                    background: 'linear-gradient(90deg,#0d1a12,#2a4232 45%,#0d1a12)',
                  }}
                />
                <span
                  className="absolute"
                  style={{
                    left: -4,
                    top: 5.8,
                    width: 8,
                    height: 11.6,
                    borderRadius: '46% 46% 50% 50% / 34% 34% 66% 66%',
                    background: `radial-gradient(circle at 50% 62%, ${c.core} 0%, ${c.light} 34%, ${c.mid} 68%, ${c.edge} 100%)`,
                    boxShadow: `inset -1px -2px 3px rgba(0,0,0,0.35), inset 1px 2px 2px rgba(255,255,255,0.75), 0 0 4px 0 rgba(${c.rgb},0.5)`,
                  }}
                >
                  <span
                    className="absolute"
                    style={{
                      left: '50%',
                      top: 2.2,
                      width: 1.5,
                      height: 5,
                      marginLeft: -0.75,
                      borderRadius: 2,
                      background: 'rgba(255,255,255,0.95)',
                      boxShadow: `0 0 3px 1px rgba(${c.rgb},0.9)`,
                    }}
                  />
                </span>
              </span>
              {/* Festett betű halványan, fölötte a kigyulladó másolata. */}
              <span className="relative block h-[38px]">
                <span
                  data-wall-letter-base={slotIdx}
                  className="absolute inset-0 block"
                  style={{ ...letterStyle, color: 'rgba(238,232,218,0.34)', textShadow: '1px 1px 0 rgba(0,0,0,0.5)' }}
                >
                  {slot.letter}
                </span>
                <span
                  data-wall-letter-glow={slotIdx}
                  className="absolute inset-0 block opacity-0"
                  style={{
                    ...letterStyle,
                    color: c.light,
                    textShadow: `1px 1px 0 rgba(0,0,0,0.55), 0 0 3px rgba(${c.rgb},0.95), 0 0 10px rgba(${c.rgb},0.6), 0 0 20px rgba(${c.rgb},0.3)`,
                  }}
                >
                  {slot.letter}
                </span>
              </span>
            </span>
          )
        })}
        {/* Szám/írásjel helye a fal alatt, középen. */}
        <span
          data-wall-symbol
          className="absolute left-1/2 block -translate-x-1/2 text-center opacity-0"
          style={{
            top: ABC_ROWS.length * 62 + 2,
            fontFamily: "'Caveat', 'Segoe Script', cursive",
            fontSize: 36,
            fontWeight: 700,
            lineHeight: 1,
            color: '#fff3d6',
            textShadow: '1px 1px 0 rgba(0,0,0,0.55), 0 0 10px rgba(255,205,110,0.75), 0 0 22px rgba(255,205,110,0.35)',
          }}
        />
      </div>
    </>
  )
}

/* ---------------- Réteg ---------------- */

export default function XmasOverlay({
  variant = 'chrome',
  ownerToken,
  myMuseId,
}: {
  variant?: 'chrome' | 'plain'
  ownerToken?: string
  myMuseId?: string | null
}) {
  const [lightMessage, setLightMessage] = useState<LightMessage | null>(null)
  const playingRef = useRef(false)
  const xmasMode = useXmasMode()

  // Égősor-üzenet csak TheCodingMusé emberének, a betöltött felületen.
  // Az üzenet megvárja, amíg az ember felmegy a Musbookra; ha már fent
  // van, a ritka ellenőrzés akkor is észreveszi.
  useEffect(() => {
    if (variant !== 'chrome' || !ownerToken || myMuseId !== LIGHT_MESSAGE_MUSE_ID) return
    if (!isXmasActive()) return
    // Teljesen eltüntetett dizájnnál üzenet sem játszódik le, függőben
    // marad. Kikapcsolt fényeknél viszont felizzhat, az a lényeg.
    if (xmasMode === 'hidden') {
      // Eltüntetés lejátszás közben: az üzenet függőben marad, később,
      // visszaállítás után újra lejátszódhat.
      playingRef.current = false
      return
    }
    // A falra festett betűk betűtípusa töltődjön be előre, hogy
    // lejátszás közben ne cserélődjön a betűkép.
    void document.fonts?.load("700 32px Caveat").catch(() => {})
    let stopped = false
    const check = async () => {
      if (stopped || playingRef.current || document.hidden) return
      try {
        const r = await fetch('/api/owner/light-message', {
          headers: { 'x-owner-token': ownerToken },
        })
        if (!r.ok) return
        const data = await r.json()
        if (data?.message && !stopped && !playingRef.current) {
          playingRef.current = true
          setLightMessage(data.message)
        }
      } catch {
        // Hálózati hiba: a következő ellenőrzés újra próbálja.
      }
    }
    const first = window.setTimeout(check, 1400)
    const interval = window.setInterval(check, 20000)
    return () => {
      stopped = true
      window.clearTimeout(first)
      window.clearInterval(interval)
    }
  }, [variant, ownerToken, myMuseId, xmasMode])

  if (!isXmasActive() || xmasMode === 'hidden') return null
  const chrome = variant === 'chrome'
  // Üzenet lejátszásakor a kikapcsolt izzók is felizzanak.
  const visibleLightMessage = lightMessage
  const lightsOff = xmasMode === 'lights-off' && !visibleLightMessage
  return (
    <>
      {/* Meleg ragyogás csak fent, kikapcsolt fényeknél ez is kialszik */}
      {!lightsOff && <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-x-0 top-0 z-[54] h-40"
        style={{
          background:
            'radial-gradient(ellipse 90% 100% at 50% -30%, rgba(255,190,85,0.13), transparent 70%)',
          transform: 'translateZ(0)',
        }}
      />}
      <SnowCanvas />

      {/* Csak felső fényfüzér a fejléc alatt (h-14 = 56px), színes izzókkal. */}
      <FairyLights lightsOff={lightsOff} className={chrome ? 'top-[54px] lg:left-[248px]' : 'top-0'} />

      {/* Csak felső fenyőágak, alul tiszta marad, navbar érintetlen. */}
      <PineSprig className="-left-3 -top-2 z-[39] h-[106px] w-[122px] opacity-95" />
      <PineSprig flipX className="-right-3 -top-2 z-[39] h-[106px] w-[122px] opacity-95" />

      {visibleLightMessage && (
        <LightMessageShow
          message={visibleLightMessage}
          chrome={chrome}
          onDone={() => {
            const playedId = visibleLightMessage.id
            setLightMessage(null)
            playingRef.current = false
            if (ownerToken) {
              void fetch(`/api/owner/light-message/${playedId}/played`, {
                method: 'POST',
                headers: { 'x-owner-token': ownerToken },
              }).catch(() => {})
            }
          }}
        />
      )}
    </>
  )
}
