# opencode-cyberpunk

Cyberpunk 2077-style visual post-processing effects for the [OpenCode](https://github.com/anomalyco/opencode) TUI.

Transforms your terminal into a CRT-style cyberpunk aesthetic with scanlines, flicker, chromatic aberration, noise, glitch effects, bloom, and vignette -- all done via cell buffer post-processing on the OpenTUI renderer.

## Requirements

This plugin requires a fork of OpenCode with TUI visual effects support (`tui.effects` config). See [0xCaso/opencode](https://github.com/0xCaso/opencode) (branch `dev`).

## Setup

### 1. Install the cyberpunk theme

Copy the theme file to your OpenCode themes directory:

```bash
mkdir -p ~/.config/opencode/themes
curl -o ~/.config/opencode/themes/cyberpunk-2077.json \
  https://raw.githubusercontent.com/0xCaso/opencode-cyberpunk/main/themes/cyberpunk-2077.json
```

Or create `~/.config/opencode/themes/cyberpunk-2077.json` manually (see the `themes/` directory in this repo).

### 2. Configure OpenCode

Add the following to your `~/.config/opencode/opencode.json`:

```json
{
  "theme": "cyberpunk-2077",
  "tui": {
    "effects": ["opencode-cyberpunk"]
  }
}
```

The `tui.effects` array accepts npm package specifiers. OpenCode will automatically install and load the package at startup.

### 3. Run OpenCode

```bash
bun dev
# or if using the compiled binary from the fork:
opencode
```

## Effects

All effects run in a single post-process pipeline on every frame. Order: glitch -> chromatic aberration -> scanlines -> noise -> bloom -> flicker -> vignette.

| Effect | Description |
|---|---|
| **Scanlines** | Darkens every nth row to simulate CRT scanlines |
| **Flicker** | Sinusoidal brightness oscillation simulating CRT refresh |
| **Chromatic Aberration** | Shifts R/B color channels horizontally on foreground text |
| **Noise** | Random static via xorshift32 PRNG applied to all cells |
| **Glitch** | Random horizontal row shifts with optional color channel swaps |
| **Bloom** | Brightens pixels above a luminance threshold for a glow effect |
| **Vignette** | Darkens corners using precomputed distance-based attenuation |

## Configuration

The effect parameters are exposed via the `cyberpunkConfig` export. You can import and modify them before or after registration:

```ts
import { cyberpunkConfig } from "opencode-cyberpunk"

// Disable glitch entirely
cyberpunkConfig.glitch.enabled = false

// Stronger scanlines
cyberpunkConfig.scanlines.strength = 0.2

// More aggressive chromatic aberration
cyberpunkConfig.chromatic.strength = 2
```

### Default values

```ts
{
  scanlines:  { enabled: true, strength: 0.12, step: 2 },
  flicker:    { enabled: true, speed: 8.0, min: 0.96, max: 1.0 },
  chromatic:  { enabled: true, strength: 1 },
  noise:      { enabled: true, strength: 0.03 },
  glitch:     { enabled: true, chance: 0.3, maxLines: 3, minDuration: 0.05, maxDuration: 0.15, maxShift: 8, colorGlitchChance: 0.3 },
  vignette:   { enabled: true, strength: 0.35 },
  bloom:      { enabled: true, threshold: 0.7, strength: 0.15 },
}
```

## How it works

OpenCode's TUI is built on [OpenTUI](https://github.com/anomalyco/opentui), which renders to an `OptimizedBuffer` containing typed arrays (`Float32Array` for RGBA colors, `Uint32Array` for characters and attributes). The `CliRenderer` supports post-process functions that run on the buffer every frame before output.

This plugin registers a single pipeline function that applies all effects in sequence, operating directly on the buffer's typed arrays for maximum performance. No shaders, no GPU -- pure CPU cell manipulation at 60fps.

## Writing your own effects

The `tui.effects` system is designed for anyone to create visual effect plugins. A plugin is an npm package that exports a `register` function:

```ts
// my-effect/src/index.ts
export default function register(ctx: {
  postProcessFns: ((buffer: any, deltaTime: number) => void)[]
  cleanups: (() => void)[]
}): (() => void) | void {
  function myEffect(buffer: any, deltaTime: number) {
    const fg = buffer.buffers.fg as Float32Array
    // ... manipulate the buffer
  }

  ctx.postProcessFns.push(myEffect)

  return () => {
    const idx = ctx.postProcessFns.indexOf(myEffect)
    if (idx !== -1) ctx.postProcessFns.splice(idx, 1)
  }
}
```

Then add `"my-effect"` to `tui.effects` in your `opencode.json`.

## License

MIT
