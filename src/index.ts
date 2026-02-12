/**
 * opencode-cyberpunk
 *
 * Cyberpunk 2077-style visual post-processing effects for OpenCode TUI.
 * Transforms the terminal into a CRT-style cyberpunk aesthetic with scanlines,
 * flicker, glow, chromatic aberration, noise, glitch effects, and vignette.
 *
 * All effects operate on the OptimizedBuffer cell data (typed arrays) and
 * are registered as post-process functions via the tui.effects config.
 *
 * Usage in opencode.json:
 *   { "tui": { "effects": ["opencode-cyberpunk"] } }
 *
 * Pair with the cyberpunk-2077 theme for the full experience:
 *   { "theme": "cyberpunk-2077", "tui": { "effects": ["opencode-cyberpunk"] } }
 */

// ── Types ──────────────────────────────────────────────────────────────

/** Matches OptimizedBuffer.buffers shape from @opentui/core */
interface Buffer {
  readonly char: Uint32Array
  readonly fg: Float32Array
  readonly bg: Float32Array
  readonly attributes: Uint32Array
}

/** Matches the OptimizedBuffer interface from @opentui/core */
interface OptimizedBuffer {
  readonly width: number
  readonly height: number
  readonly buffers: Buffer
}

/** Context provided by the OpenCode TUI effect loader */
interface EffectContext {
  postProcessFns: ((buffer: OptimizedBuffer, deltaTime: number) => void)[]
  cleanups: (() => void)[]
}

// ── Configuration ──────────────────────────────────────────────────────

const config = {
  scanlines: {
    enabled: true,
    strength: 0.12,
    step: 2,
  },
  flicker: {
    enabled: true,
    speed: 8.0,
    min: 0.96,
    max: 1.0,
  },
  chromatic: {
    enabled: true,
    strength: 1,
  },
  noise: {
    enabled: true,
    strength: 0.03,
  },
  glitch: {
    enabled: true,
    chance: 0.3,
    maxLines: 3,
    minDuration: 0.05,
    maxDuration: 0.15,
    maxShift: 8,
    colorGlitchChance: 0.3,
  },
  vignette: {
    enabled: true,
    strength: 0.35,
  },
  bloom: {
    enabled: true,
    threshold: 0.7,
    strength: 0.15,
  },
}

// ── Effect implementations ─────────────────────────────────────────────

/** Darkens every nth row to simulate CRT scanlines */
function scanlines(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const strength = config.scanlines.strength
  const step = config.scanlines.step
  const factor = 1.0 - strength

  for (let y = 0; y < h; y += step) {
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

/** Accumulator for flicker phase */
let flickerPhase = 0

/** Subtle brightness oscillation to simulate CRT flicker */
function flicker(buffer: OptimizedBuffer, deltaTime: number) {
  flickerPhase += deltaTime * config.flicker.speed
  const t = (Math.sin(flickerPhase) + 1) * 0.5
  const factor = config.flicker.min + t * (config.flicker.max - config.flicker.min)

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

/**
 * Shifts the red channel left and blue channel right to simulate
 * chromatic aberration. Operates on foreground colors only to
 * keep the effect subtle on text.
 */
function chromatic(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const shift = config.chromatic.strength

  // We need a copy of the red and blue channels before shifting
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
      // Shift red channel left
      const srcR = x + shift < w ? i + shift : i
      fg[i * 4] = red[srcR]
      // Shift blue channel right
      const srcB = x - shift >= 0 ? i - shift : i
      fg[i * 4 + 2] = blue[srcB]
    }
  }
}

/**
 * Adds subtle random noise to simulate CRT static.
 * Uses a fast PRNG seeded from frame time for variety.
 */
let noiseSeed = 1
function noise(buffer: OptimizedBuffer) {
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const strength = config.noise.strength
  const len = buffer.width * buffer.height * 4

  for (let i = 0; i < len; i += 4) {
    // xorshift32 PRNG — fast, no allocation
    noiseSeed ^= noiseSeed << 13
    noiseSeed ^= noiseSeed >> 17
    noiseSeed ^= noiseSeed << 5
    const n = ((noiseSeed & 0xffff) / 0xffff - 0.5) * strength * 2

    fg[i] = Math.max(0, Math.min(1, fg[i] + n))
    fg[i + 1] = Math.max(0, Math.min(1, fg[i + 1] + n))
    fg[i + 2] = Math.max(0, Math.min(1, fg[i + 2] + n))
    bg[i] = Math.max(0, Math.min(1, bg[i] + n))
    bg[i + 1] = Math.max(0, Math.min(1, bg[i + 1] + n))
    bg[i + 2] = Math.max(0, Math.min(1, bg[i + 2] + n))
  }
}

/** Active glitch line state */
interface GlitchLine {
  y: number
  shift: number
  colorShift: boolean
  remaining: number
}

let glitchTimer = 0
let activeGlitches: GlitchLine[] = []

/**
 * Randomly shifts rows horizontally and optionally color-shifts them
 * to simulate digital signal corruption.
 */
function glitch(buffer: OptimizedBuffer, deltaTime: number) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const ch = buffer.buffers.char
  const attr = buffer.buffers.attributes

  // Decay active glitches
  activeGlitches = activeGlitches.filter((g) => {
    g.remaining -= deltaTime
    return g.remaining > 0
  })

  // Randomly spawn new glitches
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

  // Apply active glitches
  for (const g of activeGlitches) {
    if (g.y >= h) continue
    const row = g.y * w

    if (g.shift !== 0) {
      // Horizontal row shift — copy cells with offset
      const tmpChar = new Uint32Array(w)
      const tmpFg = new Float32Array(w * 4)
      const tmpBg = new Float32Array(w * 4)
      const tmpAttr = new Uint32Array(w)

      for (let x = 0; x < w; x++) {
        let srcX = x - g.shift
        if (srcX < 0) srcX = 0
        if (srcX >= w) srcX = w - 1
        const src = row + srcX
        const dst = row + x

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
      // Swap R/G channels for a cyan/magenta corruption look
      for (let x = 0; x < w; x++) {
        const i = (row + x) * 4
        const tmp = fg[i]
        fg[i] = fg[i + 1]
        fg[i + 1] = tmp
      }
    }
  }
}

/**
 * Precomputed vignette attenuation factors.
 * Recomputed when terminal dimensions change.
 */
let vignetteCache: Float32Array | null = null
let vignetteCacheW = 0
let vignetteCacheH = 0

function computeVignette(w: number, h: number): Float32Array {
  if (vignetteCache && vignetteCacheW === w && vignetteCacheH === h) return vignetteCache
  const factors = new Float32Array(w * h)
  const cx = w / 2
  const cy = h / 2
  const maxDist = Math.sqrt(cx * cx + cy * cy)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) / cx
      const dy = (y - cy) / cy
      const dist = Math.sqrt(dx * dx + dy * dy)
      factors[y * w + x] = 1.0 - config.vignette.strength * dist * dist
    }
  }

  vignetteCache = factors
  vignetteCacheW = w
  vignetteCacheH = h
  return factors
}

/** Darkens corners to simulate CRT tube curvature */
function vignette(buffer: OptimizedBuffer) {
  const w = buffer.width
  const h = buffer.height
  const fg = buffer.buffers.fg
  const bg = buffer.buffers.bg
  const factors = computeVignette(w, h)

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x
      const f = factors[idx]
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

/**
 * Simplified bloom — brightens pixels above a luminance threshold.
 * Adds a subtle glow to bright text (cyan highlights, etc).
 */
function bloom(buffer: OptimizedBuffer) {
  const fg = buffer.buffers.fg
  const len = buffer.width * buffer.height
  const threshold = config.bloom.threshold
  const strength = config.bloom.strength

  for (let i = 0; i < len; i++) {
    const base = i * 4
    const lum = fg[base] * 0.299 + fg[base + 1] * 0.587 + fg[base + 2] * 0.114
    if (lum <= threshold) continue
    const excess = (lum - threshold) * strength
    fg[base] = Math.min(1, fg[base] + excess)
    fg[base + 1] = Math.min(1, fg[base + 1] + excess)
    fg[base + 2] = Math.min(1, fg[base + 2] + excess)
  }
}

// ── Main post-process pipeline ─────────────────────────────────────────

function cyberpunkPipeline(buffer: OptimizedBuffer, deltaTime: number) {
  // Order matters: structural effects first, color adjustments last
  if (config.glitch.enabled) glitch(buffer, deltaTime)
  if (config.chromatic.enabled) chromatic(buffer)
  if (config.scanlines.enabled) scanlines(buffer)
  if (config.noise.enabled) noise(buffer)
  if (config.bloom.enabled) bloom(buffer)
  if (config.flicker.enabled) flicker(buffer, deltaTime)
  if (config.vignette.enabled) vignette(buffer)
}

// ── Plugin entry point ─────────────────────────────────────────────────

/**
 * Register the cyberpunk effect pipeline with the OpenCode TUI.
 *
 * Called by the TUI effect loader. The context provides arrays where
 * the plugin pushes its post-process functions and optional cleanup callbacks.
 */
export default function register(ctx: EffectContext): () => void {
  ctx.postProcessFns.push(cyberpunkPipeline)

  return () => {
    const idx = ctx.postProcessFns.indexOf(cyberpunkPipeline)
    if (idx !== -1) ctx.postProcessFns.splice(idx, 1)
    // Reset state
    flickerPhase = 0
    glitchTimer = 0
    activeGlitches = []
    vignetteCache = null
  }
}

export { config as cyberpunkConfig }
export type { EffectContext, OptimizedBuffer }
