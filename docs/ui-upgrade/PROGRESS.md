# UI/UX upgrade: milestone log (U0–U11)

Testing policy during development:

- Run type checks and quick screenshot checks only.
- Log heavy and full suites in `docs/HEAVY_TESTS.md` under "UI upgrade", and run them once development is complete.

## U0: audit (done)

See `U0-audit.md`. It records the baseline `45f8f2b`, the tag `pre-ui-upgrade`, the before screenshots and the
creative direction.

## U1: design system and shell (done)

- **Tokens and themes** (`style.css`):
  - Three themes: cinematic dark (default), professional light and high-contrast control room.
  - A light-theme remap of pale status text shades.
  - Glass, edge, glow, skeleton and motion utilities.
  - The low and offline quality presets drop the backdrop blur.
- **Preferences** (`lib/preferences.ts`): theme, motion, quality, `introSeen`, basemap and external-tile consent.
  - They are persisted in localStorage.
  - They are mirrored on `<html>` as `data-theme`, `data-quality` and `.reduce-motion`.
- **Fonts:** Space Grotesk, Inter and JetBrains Mono, all self-hosted through `@fontsource-variable` under the SIL OFL.
- **Components** (`components/ui.tsx`):
  - Restyled: Card, Stat, Button, PageHeader and Empty, now on glass with the display font.
  - New: Skeleton, ErrorNote, Kbd, IconButton, Segmented and Drawer (focus management, Esc and backdrop close).
- **Charts:** chrome colours per theme (`CHROMES` in `lib/palette.ts`). Charts re-render when the theme changes.
- **Shell** (`components/Shell.tsx` and `main.tsx`):
  - Navigation follows the specification. It has a collapsible Project Studio group, phase alarm badges and a skip
    link.
  - Header context shows simulated time, API state and alarms now. The header also has an unacknowledged-alarms pill
    and tools for search, disabled audio, theme cycling, settings and fullscreen.
  - The Ctrl+K command palette covers screens, projects, scenarios (their latest run), assets, "hour N" and commands.
  - The settings and help drawer covers theme, motion, quality, external-tile consent, the audio notice, shortcuts and
    data-honesty notes.
  - Global keys: Space, ← → and Home/End move through the timeline.
  - Mobile has a bottom navigation bar.
- **Signature timeline** (`components/Timeline.tsx`):
  - Day and night are shaded from simulated irradiance.
  - Rainfall bars, detector-alarm spans coloured by severity, and injected-event markers.
  - Day labels, a hover tooltip and pointer scrubbing.
  - Shift+drag selects a range, and playback loops over it.
  - Speeds 0.5–8×, a keyboard slider (arrows and PgUp/PgDn), and a badge when a comparison is synced.
- **Not in U1:**
  - Forecast boundary. Runs contain only simulated steps, and forecasts are a separate overlay, which U6 adds to the
    timeline.
  - The cinematic intro (U4) and basemaps (U2).
