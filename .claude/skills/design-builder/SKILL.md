---
name: design-builder
description: >-
  Combined UI/UX build skill for this charting platform. Orchestrates four design skills —
  impeccable (mode, process, craft floor, polish/harden/layout), ui-ux-pro-max (searchable UX
  rules, palettes, type, stack, design-system), frontend-design (subject-grounded direction,
  anti-default calibration), and tasteskill / design-taste-frontend (anti-slop copy and template
  tells). Use when building, redesigning, restyling or polishing any page, screen, toolbar,
  panel, dialog, screener, heatmap, landing page or chart chrome — "design this", "make this look
  better", "improve the UI/UX", "this looks generic". For a read-only review use design-reviewer.
---

# Design Builder

One builder, four sources, one order of work. This file decides **which source answers which
question** and how they are weighed; the rules live in the source skills — load those files
rather than working from memory.

| Source | Answers | Load |
|---|---|---|
| **impeccable** | Mode? Process? Quality floor? Which polish command? | `~/.agents/skills/impeccable/SKILL.md` (Setup, Modes, Commands), `reference/craft-floor.md` (always, right before editing), plus the command reference you run |
| **ui-ux-pro-max** | Right pattern / rule / palette / type / stack for *this* concern? | `~/.agents/skills/ui-ux-pro-max/SKILL.md`, then `python3 ~/.agents/skills/ui-ux-pro-max/scripts/search.py …` — one query per concern |
| **frontend-design** | Visual direction for the subject; generated-design defaults to avoid | `~/.agents/skills/frontend-design/SKILL.md` (whole file) |
| **tasteskill** | Copy/composition reading as templated/AI-made? Marketing house rules? | `~/.agents/skills/design-taste-frontend/references/copy-tells.md` always; full house rules + layout only on Persuade |

## Precedence (when sources disagree)

1. The user's words.
2. This repo's system: `CLAUDE.md`, `docs/PLAN.md`, `packages/ui/src/tokens.css`, existing components. Source skills fill gaps — they never override brand or token rules.
3. **The mode** (impeccable):

| Mode | Surfaces | frontend-design | tasteskill | ui-ux-pro-max | Motion |
|---|---|---|---|---|---|
| **Operate** | chart workspace, toolbars, panels, screener, heatmap, symbol page, settings, paper trading, alerts | subject grounding + defaults-to-avoid only; **no** new fonts/palette without ask | copy + template tells only; **skip** house rules, photos, dealt moments, gate | primary: `--domain ux`, `--stack nextjs` / `react`, `--domain chart` | feedback only (press, open/close, state); no entrance choreography |
| **Read** | docs, help, changelog | typography sections | copy tells | `--domain typography`, `ux` | light |
| **Persuade** | marketing / landing / pricing | full | full house rules + gate | `--design-system` for direction | one orchestrated moment |
| **Experience** | portfolio / showcase | full | where it fits | `--design-system` | delight allowed |

4. On Operate, scanability and chart readability beat delight. On Persuade, distinctiveness beats convention unless it costs comprehension.

## Workflow

**1. Context and mode.** From the project root:

```bash
~/.agents/skills/impeccable/scripts/impeccable context --target <file-or-route>
```

If the launcher fails, say so once and read `CLAUDE.md`, `packages/ui/src/tokens.css`, and any `DESIGN.md` / `PRODUCT.md` directly. Name the mode in one line.

**2. Plan before code.** Refinement vs redesign (impeccable "How to design"). For a new surface use impeccable `shape` / `reference/new-work.md`. Answer each open concern with **one** ui-ux-pro-max query, e.g.

```bash
P=~/.agents/skills/ui-ux-pro-max/scripts/search.py
python3 $P "financial dashboard trading terminal dense" --domain product
python3 $P "data dense toolbar icon density" --domain ux
python3 $P "filter drawer apply reset" --domain ux
python3 $P "empty state first entry" --domain ux
python3 $P "form validation inline error" --domain ux
python3 $P "candlestick chart tooltip legend" --domain chart
python3 $P "table sticky header pagination" --stack nextjs
```

Use `--design-system` only when there is **no** visual system yet, or on Persuade. Do **not** replace this project's oklch tokens with a search-result hex palette unless the user asked for a rebrand.

Check the plan against frontend-design's defaults list and tasteskill's template tells.

**3. Build.** Read `impeccable/reference/craft-floor.md` immediately before editing. Use project tokens and components. Cover loading, empty, error, partial, long content, permission-denied, and success. Write copy last; check against `copy-tells.md`.

**4. Verify by looking.** Render at Operate: 1440 and 1024 (+390 if mobile); Persuade: 1440, 1024, 768, 390 — light and dark (`[data-theme="light"]`). Static scans:

```bash
~/.agents/skills/impeccable/scripts/impeccable detect <dir-or-file> --json
node ~/.agents/skills/design-taste-frontend/scripts/copy-lint.mjs <files> --json --kind software
```

Finish with impeccable `polish` (always), plus `harden` / `adapt` / `clarify` / `layout` / `typeset` as needed.

**5. Hand-off.** For a second opinion, run `design-reviewer`. Report mode, states checked, and what was not verified.

## Never

- Arm the tasteskill gate, add photographs or "dealt moments" on Operate surfaces.
- Introduce a new font, palette or radius scale without being asked — propose it instead.
- Use TradingView's name, logo, colors, icons or copy (original brand only).
- Use accent color for up/down; market semantics are `--color-up` / `--color-down`.
- Pass CSS tokens to the chart renderer without resolving to rgba (`apps/web/src/lib/css-color.ts`).
- Add entrance animation to app chrome; add motion without `prefers-reduced-motion`.
- Ship a screen checked in only one state, theme or width without saying so.

---

## Project profile: charting platform (`tradingview-clone`)

These rules outrank the source skills inside this repo:

- **Default mode is Operate** for anything under `apps/web` that is the chart product (workspace, screener, heatmap, symbol, alerts, paper). Landing/marketing only → Persuade.
- **Tokens live in `packages/ui/src/tokens.css`** (Tailwind v4 `@theme`, oklch). Dark is default; light via `[data-theme="light"]`. Semantic names only: `bg`, `surface`, `surface-raised`, `border`, `fg`, `fg-muted`, `accent`, `up`, `down`. No raw Tailwind palette colours (`bg-gray-200`). Chart colors must be resolved to rgba before the renderer.
- **UI package is thin today** (`packages/ui`: tokens + button). Prefer extending `@repo/ui` over one-off styles in pages. Follow `tailwind-design-system` for new primitives.
- **App talks to charts via `ChartCore`** — never import lightweight-charts from app code. Drawing/tool UX follows chart-core conventions in `CLAUDE.md`.
- **Density:** trading terminal, not marketing SaaS. Tight chrome, high information density, keyboard-first where shortcuts already exist (`lib/shortcuts.ts`). Prefer precise details over decorative cards.
- **ui-ux-pro-max stack:** `--stack nextjs` (and `--domain chart` for viz). Product search keywords: `financial dashboard`, `trading`, `fintech`. Preferred style family: **Dark Mode (OLED) + Data-Dense Dashboard** — treat search palettes as *inspiration only*; keep existing oklch tokens unless rebranding.
- **Brand:** original only. Never mimic TradingView trade dress. Placeholder palette until brand is chosen — a rebrand is a one-file token change.
- **Verify** on the running Next app (`pnpm --filter @repo/web` / local URL). Use Cursor IDE browser or Playwright; finish with `design-reviewer` when the surface is non-trivial.
