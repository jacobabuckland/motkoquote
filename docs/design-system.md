# Motko design system

One document, replacing the earlier design direction, design rules and design
inventory (retired 25 Dec 2026 by Jacob). Historical specs in `docs/specs/` still
mention the old files; leave them.

## What it is for

UK sole traders and small firms use motko one-handed, in a van or on site, in
bright sun, with dirty hands. The app lets them say or type what happened, then
shows what motko did, what needs them, and where their money is. It is bold,
fast and high contrast. The identity is **racing green van livery and hi-vis**.

Light only. No dark mode.

## Colour

All colour lives in `src/app/globals.css`. Components use the Tailwind names
(`bg-canvas`, `text-ink-2`, `bg-hivis`), never hex, never palette-scale classes.

| Token | Value | Use |
|---|---|---|
| `canvas` | `#FFFFFF` | App background, pure white |
| `surface` | `#F1F4F2` | Grouped rows, quiet panels |
| `surface-press` | `#E3E8E5` | Pressed state |
| `ink` | `#0B0F0D` | Main text, dark sheets (19.3:1 on white) |
| `ink-2` | `#46504B` | Supporting text (8.4:1) |
| `ink-3` | `#5F6A64` | Metadata (5.6:1). Nothing lighter for text |
| `green` | `#004225` | Brand blocks, primary buttons |
| `green-press` | `#003019` | Pressed green |
| `on-green-2` | `#B9CFC4` | Supporting text on green (7.1:1) |
| `hivis` | `#D8FF2E` | The accent |
| `hivis-soft` | `#F0FFB3` | Large "needs you" panels, ink text on top |
| `paid` / `paid-soft` | `#00653A` / `#DDF5E7` | Paid and signed |
| `red` / `red-ink` / `red-soft` | `#C81E1E` / `#A31616` / `#FDE8E8` | Overdue, declined, errors, destructive |
| `line` | `#DCE2DE` | Dividers |
| `line-control` | `#7B8680` | Input borders (3.8:1) |

### Hi-vis is strict

- It means one of two things: **"talk to motko"** or **"this needs you"**.
- It is always a fill with `ink` on top, or text on green or ink. Never hi-vis
  text or thin hi-vis lines on white (1.15:1).
- One dominant hi-vis element per screen.

There is no amber. "Your move" is hi-vis; overdue is red.

## Type

- **Display and money:** Archivo 800, width 112, tracking about `-0.02em`
  (`.display`).
- **Everything else:** Hanken Grotesk 400/500/600/700.

| Role | Size / line | Use |
|---|---|---|
| Hero money | `clamp(44px, 15vw, 68px)` / 1.0 | Biggest figure on a screen |
| Title | 32 / 36 | Screen titles |
| Heading | 22 / 28 | Sections, customer names |
| Body large | 18 / 26 | Assistant messages, key rows |
| Body | 16 / 24 | Default |
| Label | 14 / 20, 600 | Chips, metadata |

Nothing is smaller than 14px. Money always goes through `<Money>` with tabular
figures. No tiny uppercase tracked labels: sentence-case headings with real size
contrast.

## Shape, depth, space

- Radius: 28 hero blocks and sheets, 20 cards, 14 inputs, full pill for buttons
  and chips.
- Depth is **blocks of colour**. Shadows only on things that float: sheets,
  toasts, the composer.
- Do not put everything in a bordered card. Use full-width rows with dividers or
  one surface group. Never nest cards.
- 20px gutters, 32 to 40px between sections, 12 to 16px within a group.
- Primary buttons 56px, secondary 48px. Every touch target at least 48px.

## Icons and motion

- `lucide-react`, imported per icon, one stroke weight. No emoji.
- Motion explains change: sheets rise, new cards settle. 150 to 300ms, no
  bounce, no looping decoration. The one signature moment is the listening
  state.
- Haptics through `src/lib/haptics.ts` on send, confirm and mic start/stop.
- Reduced motion is honoured by the single global `@media
  (prefers-reduced-motion: reduce)` block in `globals.css`. Do not add a second.

## Structure

Three tabs in a full-width white bottom bar: **motko** (`/dashboard`), **Jobs**,
**Money**. Settings is the business monogram at the top right. On Jobs and Money
a round hi-vis mic opens the assistant listening. The bar hides on screens that
own their own action (job pages, the quote editor, intake, setup, sign-in,
customer pages) and while the keyboard is open. Visibility lives in
`src/lib/floating-nav.ts`.

## Customer pages, PDFs, emails

The customer is judging the tradesperson. The trade's logo, name and
`brand_color` lead; motko steps back to the "made with motko" mark. Documents use
literal colours (PDF and email cannot read CSS variables) and a 12pt print
minimum.

## Guards that stay

Safe-area and notch tests, `theme-token-resolution`, `no-off-token-colour`,
`pending-controls-keep-their-contrast`, `brand-colour-contrast`,
`the-documents-use-the-apps-palette`, `toast-position`. They catch bugs, not
taste.

## Voice of the interface

Plain, foreman-like. UK English. The product name is **motko**. Buttons say what
happens ("Send quote"). Errors say what happened, whether any money or message
has gone, and what to do next.
