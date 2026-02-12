/**
 * opencode-cyberpunk
 *
 * Cyberpunk 2077-style visual post-processing effects for OpenCode TUI.
 * High-contrast neon aesthetic with animated scanlines, bloom/glow,
 * chromatic aberration, noise, glitch, flicker, and vignette.
 *
 * All effects are TIME-DRIVEN and run continuously at 60fps.
 * The pipeline operates on OptimizedBuffer typed arrays (Float32 RGBA).
 *
 * Usage in opencode.json:
 *   { "tui": { "effects": ["opencode-cyberpunk"] } }
 */

// ── Types ──────────────────────────────────────────────────────────────

interface Buffer {
  readonly char: Uint32Array
  readonly fg: Float32Array
  readonly bg: Float32Array
  readonly attributes: Uint32Array
}

interface OptimizedBuffer {
  readonly width: number
  readonly height: number
  readonly buffers: Buffer
}

interface EffectContext {
  postProcessFns: ((buffer: OptimizedBuffer, deltaTime: number) => void)[]
  cleanups: (() => void)[]
}

// ── Configuration ──────────────────────────────────────────────────────

const config = {
  gradient: {
    enabled: true,
    // Vertical gradient: near-black top fading to deep red-black bottom
    topR: 0.02, topG: 0.02, topB: 0.027,       // #050507
    bottomR: 0.10, bottomG: 0.0, bottomB: 0.03, // #1A0008
    strength: 0.6,
  },
  scanlines: {
    enabled: true,
    strength: 0.18,
    step: 2,
    // Animated vertical drift
    driftSpeed: 0.8,     // rows per second
    driftEnabled: true,
  },
  flicker: {
    enabled: true,
    // Slow global luminance oscillation (1-3 second cycle)
    speed: 2.5,
    min: 0.92,
    max: 1.0,
    // Micro-random intensity noise layered on top
    noiseStrength: 0.015,
  },
  chromatic: {
    enabled: true,
    strength: 1,
  },
  noise: {
    enabled: true,
    strength: 0.04,
  },
  glitch: {
    enabled: true,
    chance: 0.25,
    maxLines: 4,
    minDuration: 0.04,
    maxDuration: 0.12,
    maxShift: 10,
    colorGlitchChance: 0.4,
  },
  vignette: {
    enabled: true,
    strength: 0.45,
  },
  bloom: {
    enabled: true,
    threshold: 0.5,
    strength: 0.25,
    // Horizontal bleed into adjacent cells
    radius: 2,
  },
}

// ── Global time accumulator ────────────────────────────────────────────

let globalTime = 0

// ── Background gradient ────────────────────────────────────────────────

/**
 * Applies a vertical gradient to the background, shifting from
 * near-black at top to deep red-black at bottom. Creates atmospheric
 * depth instead of flat darkness.
 */
function gradient(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const bg = buffer.buffers.bg
  const c = config.gradient
  const s = c.strength

  for (let y = 0; y < h; y++) {
    const t = h > 1 ? y / (h - 1) : 0
    const gr = c.topR + (c.bottomR - c.topR) * t
    const gg = c.topG + (c.bottomG - c.topG) * t
    const gb = c.topB + (c.bottomB - c.topB) * t

    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      // Blend gradient into existing background
      bg[i] = bg[i] + (gr - bg[i]) * s
      bg[i + 1] = bg[i + 1] + (gg - bg[i + 1]) * s
      bg[i + 2] = bg[i + 2] + (gb - bg[i + 2]) * s
    }
  }
}

// ── Animated scanlines ─────────────────────────────────────────────────

/**
 * Darkens alternating rows with a vertical drift animation.
 * The scanline band slowly moves down the screen, creating
 * the illusion of a CRT refresh sweep.
 */
function scanlines(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const strength = config.scanlines.strength
  const step = config.scanlines.step

  // Compute drift offset from global time
  const drift = config.scanlines.driftEnabled
    ? Math.floor(globalTime * config.scanlines.driftSpeed) % step
    : 0

  for (let y = 0; y < h; y++) {
    // Apply scanline darkening on drifting rows
    if ((y + drift) % step === 0) continue
    const factor = 1.0 - strength
    const row = y * w
    for (let x = 0; x < w; x++) {
      const i = (row + x) * 4
      fg[i] *= factor
      fg[i + 1] *= factor
      fg[i + 2] *= factor
      bg[i] *= factor
      bg[i + 1] *= factor
      bg[i + 2] *= factor
    }
  }
}

// ── Flicker ────────────────────────────────────────────────────────────

/**
 * Slow global luminance oscillation with micro-random noise.
 * Creates the feel of an unstable CRT power supply.
 */
let flickerPhase = 0
let noiseSeed = 1

function xorshift(): number {
  noiseSeed ^= noiseSeed << 13
  noiseSeed ^= noiseSeed >> 17
  noiseSeed ^= noiseSeed << 5
  return (noiseSeed & 0xffff) / 0xffff
}

function flicker(buffer: OptimizedBuffer, deltaTime: number) {
  flickerPhase += deltaTime * config.flicker.speed
  const t = (Math.sin(flickerPhase) + 1) * 0.5
  const base = config.flicker.min + t * (config.flicker.max - config.flicker.min)
  // Layer micro-random noise on top of the sinusoidal base
  const micro = (xorshift() - 0.5) * config.flicker.noiseStrength * 2
  const factor = Math.max(0, Math.min(1, base + micro))

  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const len = buffer.width * buffer.height * 4

  for (let i = 0; i < len; i += 4) {
    fg[i] *= factor
    fg[i + 1] *= factor
    fg[i + 2] *= factor
    bg[i] *= factor
    bg[i + 1] *= factor
    bg[i + 2] *= factor
  }
}

// ── Chromatic aberration ───────────────────────────────────────────────

/**
 * Shifts red channel left and blue channel right on foreground text.
 * Creates a color fringing effect on bright neon text.
 */
function chromatic(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const shift = config.chromatic.strength
  const len = w * h

  const red = new Float32Array(len)
  const blue = new Float32Array(len)

  for (let i = 0; i < len; i++) {
    red[i] = fg[i * 4]
    blue[i] = fg[i * 4 + 2]
  }

  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const i = row + x
      const srcR = x + shift < w ? i + shift : i
      fg[i * 4] = red[srcR]
      const srcB = x - shift >= 0 ? i - shift : i
      fg[i * 4 + 2] = blue[srcB]
    }
  }
}

// ── Noise ──────────────────────────────────────────────────────────────

/**
 * Adds random static noise to simulate CRT interference.
 * Applied to both foreground and background.
 */
function noise(buffer: OptimizedBuffer) {
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const strength = config.noise.strength
  const len = buffer.width * buffer.height * 4

  for (let i = 0; i < len; i += 4) {
    const n = (xorshift() - 0.5) * strength * 2
    fg[i] = Math.max(0, Math.min(1, fg[i] + n))
    fg[i + 1] = Math.max(0, Math.min(1, fg[i + 1] + n))
    fg[i + 2] = Math.max(0, Math.min(1, fg[i + 2] + n))
    bg[i] = Math.max(0, Math.min(1, bg[i] + n))
    bg[i + 1] = Math.max(0, Math.min(1, bg[i + 1] + n))
    bg[i + 2] = Math.max(0, Math.min(1, bg[i + 2] + n))
  }
}

// ── Glitch ─────────────────────────────────────────────────────────────

interface GlitchLine {
  y: number
  shift: number
  colorShift: boolean
  remaining: number
}

let glitchTimer = 0
let activeGlitches: GlitchLine[] = []

/**
 * Randomly shifts rows horizontally and optionally swaps color channels
 * to simulate digital signal corruption. More aggressive than before.
 */
function glitch(buffer: OptimizedBuffer, deltaTime: number) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const ch = buffer.buffers.char
  const attr = buffer.buffers.attributes

  activeGlitches = activeGlitches.filter((g) => {
    g.remaining -= deltaTime
    return g.remaining > 0
  })

  glitchTimer += deltaTime
  if (glitchTimer > 1.0 / config.glitch.chance) {
    glitchTimer = 0
    const count = Math.floor(Math.random() * config.glitch.maxLines) + 1
    for (let i = 0; i < count; i++) {
      const y = Math.floor(Math.random() * h)
      const shift = Math.floor((Math.random() * 2 - 1) * config.glitch.maxShift)
      const duration = config.glitch.minDuration + Math.random() * (config.glitch.maxDuration - config.glitch.minDuration)
      const colorShift = Math.random() < config.glitch.colorGlitchChance
      activeGlitches.push({ y, shift, colorShift, remaining: duration })
    }
  }

  for (const g of activeGlitches) {
    if (g.y >= h) continue
    const row = g.y * w

    if (g.shift !== 0) {
      const tmpChar = new Uint32Array(w)
      const tmpFg = new Float32Array(w * 4)
      const tmpBg = new Float32Array(w * 4)
      const tmpAttr = new Uint32Array(w)

      for (let x = 0; x < w; x++) {
        let srcX = x - g.shift
        if (srcX < 0) srcX = 0
        if (srcX >= w) srcX = w - 1
        const src = row + srcX
        tmpChar[x] = ch[src]
        tmpFg[x * 4] = fg[src * 4]
        tmpFg[x * 4 + 1] = fg[src * 4 + 1]
        tmpFg[x * 4 + 2] = fg[src * 4 + 2]
        tmpFg[x * 4 + 3] = fg[src * 4 + 3]
        tmpBg[x * 4] = bg[src * 4]
        tmpBg[x * 4 + 1] = bg[src * 4 + 1]
        tmpBg[x * 4 + 2] = bg[src * 4 + 2]
        tmpBg[x * 4 + 3] = bg[src * 4 + 3]
        tmpAttr[x] = attr[src]
      }

      for (let x = 0; x < w; x++) {
        const dst = row + x
        ch[dst] = tmpChar[x]
        fg[dst * 4] = tmpFg[x * 4]
        fg[dst * 4 + 1] = tmpFg[x * 4 + 1]
        fg[dst * 4 + 2] = tmpFg[x * 4 + 2]
        fg[dst * 4 + 3] = tmpFg[x * 4 + 3]
        bg[dst * 4] = tmpBg[x * 4]
        bg[dst * 4 + 1] = tmpBg[x * 4 + 1]
        bg[dst * 4 + 2] = tmpBg[x * 4 + 2]
        bg[dst * 4 + 3] = tmpBg[x * 4 + 3]
        attr[dst] = tmpAttr[x]
      }
    }

    if (g.colorShift) {
      for (let x = 0; x < w; x++) {
        const i = (row + x) * 4
        // Swap R and G for a harsh cyan/magenta corruption
        const tmp = fg[i]
        fg[i] = fg[i + 1]
        fg[i + 1] = tmp
      }
    }
  }
}

// ── Bloom / Glow ───────────────────────────────────────────────────────

/**
 * Multi-cell bloom: bright foreground characters bleed light into
 * horizontally adjacent cells. Creates the neon glow effect.
 *
 * Warm glow for amber/red (high R), cool glow for cyan (high B/G, low R).
 */
function bloom(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const threshold = config.bloom.threshold
  const strength = config.bloom.strength
  const radius = config.bloom.radius
  const len = w * h

  // First pass: identify bright cells and their excess luminance
  const excess = new Float32Array(len * 3)
  for (let i = 0; i < len; i++) {
    const base = i * 4
    const lum = fg[base] * 0.299 + fg[base + 1] * 0.587 + fg[base + 2] * 0.114
    if (lum <= threshold) continue
    const e = (lum - threshold) * strength
    excess[i * 3] = fg[base] * e       // preserve color temperature
    excess[i * 3 + 1] = fg[base + 1] * e
    excess[i * 3 + 2] = fg[base + 2] * e
  }

  // Second pass: spread bloom horizontally to adjacent cells
  for (let y = 0; y < h; y++) {
    const row = y * w
    for (let x = 0; x < w; x++) {
      const idx = row + x
      const eR = excess[idx * 3]
      const eG = excess[idx * 3 + 1]
      const eB = excess[idx * 3 + 2]
      if (eR === 0 && eG === 0 && eB === 0) continue

      // Apply to self (direct bloom brightening)
      const selfBase = idx * 4
      fg[selfBase] = Math.min(1, fg[selfBase] + eR)
      fg[selfBase + 1] = Math.min(1, fg[selfBase + 1] + eG)
      fg[selfBase + 2] = Math.min(1, fg[selfBase + 2] + eB)

      // Bleed into neighbors with falloff
      for (let dx = 1; dx <= radius; dx++) {
        const falloff = 1.0 - dx / (radius + 1)
        const bR = eR * falloff * 0.5
        const bG = eG * falloff * 0.5
        const bB = eB * falloff * 0.5

        // Right neighbor
        if (x + dx < w) {
          const ni = (row + x + dx) * 4
          fg[ni] = Math.min(1, fg[ni] + bR)
          fg[ni + 1] = Math.min(1, fg[ni + 1] + bG)
          fg[ni + 2] = Math.min(1, fg[ni + 2] + bB)
          // Bleed into background too for glow halo
          bg[ni] = Math.min(1, bg[ni] + bR * 0.3)
          bg[ni + 1] = Math.min(1, bg[ni + 1] + bG * 0.3)
          bg[ni + 2] = Math.min(1, bg[ni + 2] + bB * 0.3)
        }
        // Left neighbor
        if (x - dx >= 0) {
          const ni = (row + x - dx) * 4
          fg[ni] = Math.min(1, fg[ni] + bR)
          fg[ni + 1] = Math.min(1, fg[ni + 1] + bG)
          fg[ni + 2] = Math.min(1, fg[ni + 2] + bB)
          bg[ni] = Math.min(1, bg[ni] + bR * 0.3)
          bg[ni + 1] = Math.min(1, bg[ni + 1] + bG * 0.3)
          bg[ni + 2] = Math.min(1, bg[ni + 2] + bB * 0.3)
        }
      }
    }
  }
}

// ── Vignette ───────────────────────────────────────────────────────────

let vignetteCache: Float32Array | null = null
let vignetteCacheW = 0
let vignetteCacheH = 0

function computeVignette(w: number, h: number): Float32Array {
  if (vignetteCache && vignetteCacheW === w && vignetteCacheH === h) return vignetteCache
  const factors = new Float32Array(w * h)
  const cx = w / 2
  const cy = h / 2

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / cx
      const dy = (y - cy) / cy
      const dist = Math.sqrt(dx * dx + dy * dy)
      // Stronger falloff at edges: cubic curve for deeper corners
      factors[y * w + x] = 1.0 - config.vignette.strength * dist * dist * dist
    }
  }

  vignetteCache = factors
  vignetteCacheW = w
  vignetteCacheH = h
  return factors
}

function vignette(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const factors = computeVignette(w, h)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      const f = Math.max(0, factors[idx])
      const i = idx * 4
      fg[i] *= f
      fg[i + 1] *= f
      fg[i + 2] *= f
      bg[i] *= f
      bg[i + 1] *= f
      bg[i + 2] *= f
    }
  }
}

// ── Main pipeline ──────────────────────────────────────────────────────

function cyberpunkPipeline(buffer: OptimizedBuffer, deltaTime: number) {
  // Accumulate global time for time-driven effects
  globalTime += deltaTime

  // Pipeline order:
  // 1. Background gradient (atmospheric depth)
  // 2. Glitch (structural distortion before color work)
  // 3. Chromatic aberration (color fringing)
  // 4. Bloom/glow (neon light bleed — before scanlines darken it)
  // 5. Scanlines (CRT line pattern with drift)
  // 6. Noise (random static)
  // 7. Flicker (global luminance oscillation)
  // 8. Vignette (edge darkening — always last)
  if (config.gradient.enabled) gradient(buffer)
  if (config.glitch.enabled) glitch(buffer, deltaTime)
  if (config.chromatic.enabled) chromatic(buffer)
  if (config.bloom.enabled) bloom(buffer)
  if (config.scanlines.enabled) scanlines(buffer)
  if (config.noise.enabled) noise(buffer)
  if (config.flicker.enabled) flicker(buffer, deltaTime)
  if (config.vignette.enabled) vignette(buffer)
}

// ── Plugin entry point ─────────────────────────────────────────────────

export default function register(ctx: EffectContext): () => void {
  ctx.postProcessFns.push(cyberpunkPipeline)

  return () => {
    const idx = ctx.postProcessFns.indexOf(cyberpunkPipeline)
    if (idx !== -1) ctx.postProcessFns.splice(idx, 1)
    flickerPhase = 0
    glitchTimer = 0
    activeGlitches = []
    vignetteCache = null
    globalTime = 0
    noiseSeed = 1
  }
}

export { config as cyberpunkConfig }
export type { EffectContext, OptimizedBuffer }
