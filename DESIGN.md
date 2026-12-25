---
name: FlowGraph
description: A night-chart interface for planning DJ sets as a graph — dark, dense, and legible under booth conditions.
colors:
  canvas: "#08080c"
  surface: "#0e0e14"
  surface-raised: "#14141c"
  surface-card: "#191922"
  surface-hover: "#20202b"
  surface-overlay: "#1c1c27"
  surface-selected: "#1e1830"
  border-quiet: "#3a3a48"
  border: "#73738a"
  border-strong: "#88889a"
  meter-track: "#2e2e3c"
  grid: "#17171f"
  ink: "#f2f2f7"
  ink-muted: "#9d9dae"
  ink-subtle: "#8a8a9c"
  accent: "#7c5cff"
  accent-hover: "#8f73ff"
  accent-muted: "#2a2145"
  accent-soft: "#16122a"
  accent-text: "#9b86ff"
  accent-strong: "#6a49f2"
  bpm: "#6ea8fe"
  key: "#f472b6"
  energy-1: "#22b8f0"
  energy-2: "#4ade80"
  energy-3: "#a3e635"
  energy-4: "#f5a524"
  energy-5: "#fb7185"
  energy-empty: "#73738a"
  energy: "#a78bfa"
  waveform: "#8b72e8"
  waveform-active: "#b7a7ff"
  waveform-muted: "#57506f"
  tx-blend: "#22d3ee"
  tx-effect: "#c084fc"
  tx-filter: "#9ae86b"
  tx-energy: "#fb923c"
  tx-cut: "#e879f9"
  tx-default: "#94a3b8"
  fx-filter: "#5eead4"
  fx-echo: "#fda4af"
  fx-reverb: "#93c5fd"
  fx-eq: "#fef08a"
  fx-level: "#ddb892"
  ok: "#34d399"
  warn: "#fbbf24"
  danger: "#f87171"
  info: "#38bdf8"
  lesson-example: "#ffd24d"
  lesson-you: "#5fd0ff"
typography:
  wordmark:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: "1.4"
    letterSpacing: "normal"
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "1.25rem"
    fontWeight: 600
    lineHeight: "1.4"
    letterSpacing: "normal"
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 500
    lineHeight: "1.25"
    letterSpacing: "normal"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: "1.4"
    letterSpacing: "normal"
  num:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.75rem"
    fontWeight: 400
    lineHeight: "1.2"
    letterSpacing: "normal"
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "0.6875rem"
    fontWeight: 400
    lineHeight: "1.3"
    letterSpacing: "normal"
  meta:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "0.625rem"
    fontWeight: 400
    lineHeight: "1.3"
    letterSpacing: "normal"
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, Segoe UI, system-ui, sans-serif"
    fontSize: "0.625rem"
    fontWeight: 500
    lineHeight: "1.2"
    letterSpacing: "0.025em"
rounded:
  control: "6px"
  card: "8px"
  panel: "10px"
  full: "9999px"
spacing:
  hair: "1px"
  xs: "2px"
  sm: "4px"
  md: "6px"
  lg: "8px"
  xl: "12px"
  # Target and object sizes. Desk value first, booth value second — these are
  # the tokens the density switch moves, so a literal at a call site is
  # invisible to the booth scene.
  target: "32px / 48px"
  target-lg: "40px / 72px"
  cluster: "8px / 16px"
  dot: "6px / 14px"
  dot-gap: "3px / 6px"
  artwork: "40px / 64px"
  artwork-lg: "72px / 112px"
  toast-max: "380px / 544px"
components:
  button-primary:
    backgroundColor: "{colors.accent-strong}"
    textColor: "#ffffff"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "8px 12px"
  button-primary-hover:
    backgroundColor: "{colors.accent}"
  button-outline:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "4px 8px"
  icon-button:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.control}"
    size: "28px"
  icon-button-active:
    backgroundColor: "{colors.accent-muted}"
    textColor: "{colors.accent-text}"
    rounded: "{rounded.control}"
    size: "28px"
  input:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.control}"
    padding: "4px 8px"
  pill:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    typography: "{typography.section}"
    rounded: "{rounded.full}"
    padding: "1px 6px"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.panel}"
  track-node:
    backgroundColor: "{colors.surface-card}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    padding: "8px 10px"
    width: "240px"
    height: "104px"
  track-node-selected:
    backgroundColor: "{colors.surface-selected}"
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
    width: "240px"
    height: "104px"
---

# Design System: FlowGraph

## Overview

**Creative North Star: "The Night Chart"**

FlowGraph is a navigational chart read in low light. The graph is terrain, transitions are routes, and a set is the course plotted through them. Charts do not decorate — they encode. Every hue in this system is a legend entry with exactly one meaning, and every mark that carries information carries it at least twice, so that meaning survives a dark room, a greyscale print, and a glance stolen mid-mix.

This is an instrument, not an app. The chrome recedes and the data dominates. Nothing animates for its own sake, nothing eases in on load, and no surface asks for attention it has not earned. The interface builds trust by being predictable rather than charming: the same track reads identically in the library, on the canvas, in the timeline, and in the inspector, because a DJ recognises material by its shape and must never have to re-learn it per panel.

Density is the point, not a compromise. Body text runs at 12px, labels at 11px, section headers at 10px uppercase, and numerics are monospaced and tab-aligned because they are read down a column and compared. What holds this together is strict rhythm — a three-step radius scale, a five-step tonal surface ramp, hairline borders — rather than generous whitespace. The system earns its density by never letting two things mean the same thing in two different ways.

**Key Characteristics:**

- Five stepped near-black surfaces carry all depth; shadow appears only when something physically lifts off the plane.
- Violet is selection and nothing else. It never signals importance, quality, or category.
- Functional hues form a legend: BPM, key, energy, and each transition family own one hue apiece.
- Every meaning is double-encoded — count, shape, dash pattern, or label alongside the hue.
- Outlined over filled: a 1px border on near-black is the default surface treatment.
- Controls are quiet at rest and firm up on hover; the interface is calm until reached for.

## Colors

A near-black ground with one violet voice and a functional legend of signal hues borrowed from the data itself.

### Primary

- **Signal Violet** (`#7c5cff`): Selection, and only selection. It marks the node you picked, the path you committed to, the set a track belongs to, and the brand mark — nothing else. Its scarcity is what makes a selected node findable across a thousand-node canvas.
- **Violet Lift** (`#8f73ff`): A lighter violet retained for accent washes. **Not** a button hover: white on it is 3.46:1, so a filled button hovering here got *less* legible.
- **Violet Text** (`#9b86ff`): The accent as text. `#7c5cff` is 3.45:1 on `accent-muted` and under 4.5 on every panel surface.
- **Violet Fill** (`#6a49f2`): The accent under white text, which `#7c5cff` cannot carry at 4.35:1.
- **Violet Shadow** (`#2a2145`): A near-black violet used as the *fill* behind an active icon button or view toggle. At roughly 1.3:1 against the panel it is deliberately too weak to carry state alone, which is why it always ships with a `ring-accent/70` outline.
- **Violet Ash** (`#16122a`): The quietest violet tint, for the faintest accent washes.

### Secondary

The metadata legend. These are not accents — they are the colors of specific data fields, and using them for anything else breaks the legend.

- **Beacon Blue** (`#6ea8fe`): BPM, everywhere it appears. Monospaced and tab-aligned.
- **Key Rose** (`#f472b6`): Camelot key, everywhere it appears.
- **Energy Ramp** (`#22b8f0` → `#4ade80` → `#a3e635` → `#f5a524` → `#fb7185`): Energy 1–5, cool at the bottom and hot at the top. A scale, never a single hue — rendering every waveform one color throws away the signal a DJ actually scans for.
- **Waveform Violet** (`#8b72e8`), **Waveform Lit** (`#b7a7ff`), **Waveform Dim** (`#57506f`): The three waveform states — at rest, on a selected track, and where no local file exists so the peaks would be invented.
- **Bar Line** (`rgb(242 242 247 / 0.16)`): A song's bar lines under its waveform on the Timeline, and at half strength its beats. See-through, because a clip has four grounds: at rest, hovered, selected, and the tint of a mix.

### Tertiary

The transition legend. Five families, five hues, each paired with a dash pattern and a written label.

- **Blend Cyan** (`#22d3ee`): Long blends and blends. Solid stroke.
- **Effect Orchid** (`#c084fc`): Echo out, reverb tail, acapella over. Dash `2 4`.
- **Filter Green** (`#9ae86b`): Filter sweeps. Dash `6 3`. Moved off `#a3e635`, which was also energy-3.
- **Energy Orange** (`#fb923c`): Loop builds and genre flips. Dash `10 4`. Moved off `#fbbf24`, which was also energy-4 *and* warn.
- **Cut Fuchsia** (`#e879f9`): Backspins and cuts. Dash `1 5`. Moved off `#fb7185`, which was also energy-5.
- **Unmapped Slate** (`#94a3b8`): The fallback for a technique with no spec. Lifted from `#64748b` (4.20:1), because this is the colour an unlabelled technique renders in and the label must stay readable.

The effect legend. Five kinds of effect clip on the Timeline, five hues, each paired with an icon and the kind's name. Paler than the transition hues on purpose: a clip is a filled block and a mix an outlined one, and black text has to sit on the solid hue, which is how a clip is lit while it sounds (11:1 at the least).

- **Filter Mint** (`#5eead4`): Filter. A funnel.
- **Echo Blush** (`#fda4af`): Echo. Bars rising and falling.
- **Reverb Sky** (`#93c5fd`): Reverb. Waves.
- **EQ Straw** (`#fef08a`): EQ. Three faders.
- **Level Sand** (`#ddb892`): Level. A speaker.

### Neutral

- **Chart Black** (`#08080c`): The canvas. The deepest ground, and the reason the interface can sit beside a mixer without blinding anyone.
- **Panel Black** (`#0e0e14`): Panel bodies and the top bar.
- **Raised Black** (`#14141c`): Inputs, control groups, and the waveform bed.
- **Card Black** (`#191922`): Track nodes and cards at rest.
- **Hover Black** (`#20202b`): The lift on hover.
- **Overlay Black** (`#1c1c27`): Popovers, menus, and tooltips.
- **Selected Violet-Black** (`#1e1830`): A selected row or node. A violet *tint* on the surface, never a saturated fill — a selected row must still read as a row.
- **Quiet Hairline** (`#3a3a48`): A rule or outline *inside* a region the layout has already separated — a panel header's underline, a section divider, a tab strip's edge, the neutral pill. Conveys nothing; no control depends on it to be identified, so SC 1.4.11 does not reach it. 1.44–1.79:1 across the surface ramp.
- **Hairline** (`#73738a`) and **Hairline Strong** (`#88889a`): The default border and its hover/emphasis step. Hairline is every boundary that identifies an interactive control, and every boundary separating a floating or differently-grounded surface from what is behind it — 3.49:1 at its worst pairing (`surface-hover`) and 4.33:1 on the canvas. Hairline Strong is 1.33:1 above it, perceptible on a 1px line, and deliberately just under Ink Subtle so a hovered outline never outshouts the quietest text.

  > **Why these moved.** They were `#21212c` (1.21:1) and `#2e2e3c` (1.44:1). "Outlined over filled" is the whole surface strategy and the five surface steps are 1.04–1.24:1 against the canvas, so the 1px border was the *only* thing identifying every outline button, input, pill, well and track node — and it failed non-text contrast everywhere at once. Lifting one token to 3:1 would have turned the instrument into a wireframe, so the token split by job instead. Chroma drops as luminance rises (9% saturation at hue 240) so a brighter line does not read as tinted and cannot be mistaken for the accent or a legend hue.

- **Meter Track** (`#2e2e3c`): The unfilled remainder of a *measured* bar — the suggestion score meter's trough, the stem slider's track. Its own name because a trough has the opposite requirement to a border: it must stay *below* whatever fill sits in it. Painting `Hairline Strong` here after the retone put an #88889a trough under a #9d9dae fill at 1.30:1 and the bar length stopped being readable at all.
- **Energy Empty** (`#73738a`): The unfilled step of a *counted* mark — the denominator in "3 of 5", for energy dots and rating stars alike. Same value as Hairline, a separate name because it is a legend entry: a future border change must not silently rewrite a count. Where Meter Track must sit below its fill, this must clear 3:1 in its own right, because the empty shape is half the count.
- **Grid** (`#17171f`): The canvas dot grid.
- **Ink** (`#f2f2f7`), **Ink Muted** (`#9d9dae`), **Ink Subtle** (`#8a8a9c`): Primary text, secondary text, and labels or disabled values. Ink Subtle was `#6e6e80` and measured 3.23:1 on `surface-hover` — below AA at every size it is used.

### Status

- **Ok** (`#34d399`), **Warn** (`#fbbf24`), **Danger** (`#f87171`), **Info** (`#38bdf8`): Save state, validation, missing files, and AI provenance. Always paired with a word or a glyph.

### Named Rules

**The One Voice Rule.** Violet means selection. It does not mean important, primary, recommended, new, or on-brand. If a surface needs emphasis and is not selected, it gets a border weight or an ink step — not the accent.

Scarcity is the mechanism, so where selection and set membership appear together the *fill* is spent on selection alone. On the minimap a selected node is the single filled violet block, a set member is a violet ring over Card Black, and a track merely on the canvas is the same hollow block over a hairline: filled-versus-outlined survives a 6px block and a greyscale print, where a 2px stroke hue does not. Filling both would put forty violet blocks on the map of a forty-track set with the selection lost among them.

**The Legend Rule.** Every functional hue is an entry in a legend with exactly one referent. BPM is blue; key is rose; energy is the five-step ramp; each transition family owns its hue. Reusing a legend hue for decoration corrupts the legend for every screen at once.

No two legend entries share a value. Four once did — `#fbbf24` meant energy-4, tx-energy *and* warn — so a node showing four amber energy dots beside an amber dashed edge had one colour standing for two things at once. Hue *windows* still overlap between legends, and that is not a defect: an energy ramp running cool to hot must cross every categorical hue there is. What holds the legends apart is that they never share a rendering role — energy is dots and a waveform tint, technique is a stroke with a dash and a word, status is a pill carrying a word.

**The Text-Fill Rule.** `accent` is a fill, a border and a ring; `accent-text` is the accent as *text*; `accent-strong` is the accent under *white* text. Three tokens because one hex cannot clear 4.5:1 in all three jobs — the brand violet is 3.45:1 as a label on its own muted fill, and white on it is 4.35:1. Same voice, three legible forms.

**The Ring-Over-Fill Rule.** `accent-muted` is ~1.3:1 against the panel — too weak to carry state. Any active or selected control that fills with it must also carry a `ring-accent/70` outline, because an outline is either present or absent and survives greyscale where the fill does not.

## Typography

**Display Font:** none — this system has no display type.
**Body Font:** the platform UI stack, declared (`-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`). On the macOS target this is SF Pro Text.
**Numeric Font:** the platform monospace stack, declared (`ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`) — SF Mono on macOS.

> **Decided, not defaulted.** Both stacks are declared in `theme.css`'s `@theme` block. They previously were not, which meant Tailwind's preflight owned the product's typeface — a devDependency holding a design decision, and one whose value changed between v3 and v4. No webfont is loaded and none should be: SF is optically sized, ships real tabular figures, and gets the system's small-size tracking applied automatically, and a webfont would trade that for FOUT and bytes in a tool whose Principle 5 is "degrade deliberately."

**Character:** Neutral on purpose. The personality comes from scale, weight, and alignment rather than from letterforms: everything is small, deliberately leaded, and set at 400–600 weight, and every number is monospaced and tab-aligned so columns compare cleanly. `font-synthesis-weight: none` prevents faux-bold. `-webkit-font-smoothing: antialiased` was deliberately **removed** — greyscale antialiasing thins apparent stem weight, which is mild on light grounds and pronounced for light-on-dark, and this product is 10–13px light-on-dark read across a dark room.

### Hierarchy

Every role is a token (`--text-*`), not a literal. That is what makes the density mode possible and what keeps a role identical across the four surfaces that must agree on it.

- **Wordmark** (600, 20px/1.4): The FlowGraph mark on the top bar and the sign-in heading. Identity, not content — **it is the one role the density switch does not touch**, because identity does not scale. Held apart from Headline for exactly that reason: without the split, opening booth view reflowed the wordmark behind the overlay to 48px, and the toast renders at `z-60` above the booth's `z-50`, so the reflow was not even fully hidden.
- **Headline** (600, 20px/1.4 at the desk; 32→48px fluid in the booth): The largest content role. At the desk it appears nowhere on the working surfaces. In the booth it carries **the technique** — the instruction the DJ is about to execute — which is Principle 2 made literal on the one surface where it can be.
- **Title** (500, 13px/1.25 at the desk; 24→36px fluid in the booth): Panel headers, track titles, the booth's up-next track. The largest type inside a working surface.
- **Body** (400, 12px/1.4): Controls, menu items, library rows, form inputs. The default.
- **Numeric** (400, 12px mono, `tabular-nums`): BPM, key, durations, positions, counts. Always monospaced, always tab-aligned — including the em dash that stands in for an unknown value, because a proportional dash breaks the column it sits in.
- **Label** (400, 11px/1.3): Artist names, metadata fields, inspector values, secondary rows.
- **Section** (500, 10px, `0.025em`, uppercase): Collapsible headers and field labels. The only uppercase in the system.
- **Meta** (400, 10px/1.3): Units, durations, footnotes, counter badges.
- **Node Title / Node Label** (13px / 11px): The canvas's own two roles, held separate because node geometry is fixed at 240×104 and the drop-under-cursor arithmetic depends on it. **These never scale with density.**

### Named Rules

**The Tabular Rule.** Any number a user compares against another number is monospaced and `tabular-nums`. BPM, key, duration, and set position are all read down a column; proportional digits make that column lie.

**The Ceiling Rule.** No **desk** surface uses type above 13px. The 20px Wordmark exists only for the mark itself and the sign-in screen. The booth is exempt **by scene, not by component**: it is read in a dark room at arm's length under divided attention, where size and contrast are accessibility requirements rather than preferences, and its whole ladder is given below. A 39px technique line in booth view is the rule working, not a breach of it.

**The Token Rule.** No literal font size. Every size is a `--text-*` role. A literal is invisible to the density mode and drifts from the role it was meant to match, which is how one track title came to render seven different ways.

### Density

The scale has two settings, selected by `data-density` on the root element.

- **Default** — the desk. The scale above.
- **`booth`** — a *fluid* ladder, not one step up. A booth display is anything from a 13" laptop lid propped beside the mixer to the venue's 1080p monitor, and a single fixed step either wastes the second or overruns the first. Every clamp is the line through (1024px, min) and (1920px, max):

| Role | Booth | At 1440px |
|---|---|---|
| Headline | `clamp(2rem, 0.857rem + 1.786vw, 3rem)` — 32 → 48px | 39.4px |
| Title | `clamp(1.5rem, 0.643rem + 1.339vw, 2.25rem)` — 24 → 36px | 29.6px |
| Numeric | `clamp(1.375rem, 0.661rem + 1.116vw, 2rem)` — 22 → 32px | 26.7px |
| Body | `clamp(1.25rem, 0.679rem + 0.893vw, 1.75rem)` — 20 → 28px | 23.7px |
| Label | `clamp(1rem, 0.429rem + 0.893vw, 1.5rem)` — 16 → 24px | 19.7px |
| Section / Meta | `clamp(0.8125rem, 0.455rem + 0.558vw, 1.125rem)` — 13 → 18px | 15.3px |

  Size is only half of it. The ink ramp opens (`ink-muted` → `#c2c2d0`, `ink-subtle` → `#a9afbd`, keeping its steps), the three border tokens step up together (`#4a4a5c` / `#8c8c9e` / `#a6a6b8`) because a 1px line at 3.49:1 subtends 0.92 arcmin at 800mm, and both contrast *and* stroke width move — `--border-width-control` goes 1px → 2px and the focus ring 2px → 3px. Targets go with them: 48px minimum, 72px for the one primary action, 16px between targets, and the energy dot grows 6 → 14px because at 6px the five dots smear into one bar and the *count* is the signal.

Booth density is a switch on one interface, not a second interface. PRODUCT.md records whether the booth deserves a dedicated view as an open decision, and this must not pre-empt it.

**Excluded from the switch, on purpose:** `--text-wordmark`, because identity does not scale; and `--text-node-title` / `--text-node-label`, because node type lives in a fixed 240×104 box the drop-under-cursor arithmetic depends on — the canvas's booth lever is its zoom floor, not its type.

> **Recorded drift.** The node's *metrics* are not excluded. `Bpm`, `CamelotKey` and the node's pills ride on Numeric and Meta, which are shared with five other surfaces, so the inert desk behind the booth overlay does re-lay-out at booth sizes while it is covered. The box stays 240×104 either way, which is the part The Fixed-Node Rule protects; the cost is one invisible layout pass on open and one on close. Giving the node a private numeric scale would mean a second set of roles for three shared primitives, and that trade has not been made.

## Layout

The shell **is** the viewport. `body` sets `overflow: hidden` and `overscroll-behavior: none`; the document never scrolls, and every panel owns its own overflow. Nothing outside a panel ever moves.

Three layout regimes, selected by `matchMedia` rather than CSS alone, because they differ in *behavior* and each slot must mount exactly once (three mounted graph canvases would be three React Flow instances):

- **Wide (≥ 80rem / 1280px):** Three columns plus a timeline row — library, graph, inspector — laid out on a CSS grid with `gap-px`, so the hairline gaps *are* the dividers. Each side panel has a draggable resizer and collapses to a restore rail rather than to zero width, because a rail in a zero-width column is a rail nobody can press.
- **Medium (48–80rem / 768–1280px):** Graph dominant, with rails on both sides. Library and inspector open as scrimmed overlay drawers, dismissable by Escape or by the scrim (a real `Button`, so it is reachable without a pointer). Drawer state is deliberately local, not the persisted `panels[key].visible` — peeking at a panel on a tablet must not rewrite the desktop layout.
- **Compact (< 48rem / 768px):** One surface at a time, as tabs: Library, Graph, Inspector, Set. All panels stay force-mounted and are hidden rather than unmounted, so switching tabs never discards the graph viewport or a scrolled library.

**The set is never drawn twice.** When the main area itself shows the set (the Timeline view), the shell is handed no set panel: the wide and medium layouts drop the bottom row, and the compact layout drops the Set tab and names its main tab for the view it shows — Graph, Timeline or List. Switching back restores the row at the size it had; the panel's height and collapsed state are untouched.

**Spacing rhythm.** Tight and consistent: 1px hairlines, 2px micro-gaps, 4px and 6px control gaps, 8px panel padding, 12px for panel headers and roomier blocks. Panel headers are a fixed 40px; the top bar is 56px. Track nodes are fixed at 240×104px so the canvas can place a dropped track under the cursor and reason about overlap without measuring.

### Named Rules

**The Viewport Rule.** The document never scrolls. If content overflows, the owning panel scrolls — never the page, never the body.

**The Fixed-Node Rule.** Graph nodes have fixed dimensions. A node whose height depends on how many badges it happens to carry makes edge anchors drift as data changes.

## Elevation & Depth

**Shadow is physics, not decoration.** Depth comes from the five-step tonal ramp — Chart Black → Panel Black → Raised Black → Card Black → Hover Black — and a shadow appears only as evidence that an element is genuinely being held above the plane right now. If nothing is lifting it, it casts nothing. Panels, cards, inputs, pills, and the React Flow controls and minimap all sit flat at rest with `box-shadow: none`.

### Shadow Vocabulary

- **Dragging** (`shadow-2xl shadow-black/60`, with `opacity-90`): A node under the cursor. The strongest lift in the system, because it is the only moment an element is literally in the air.
- **Simplified dragging** (`shadow-lg shadow-black/60`): The same event at low zoom, where the chip is smaller.
- **Popover / menu** (`shadow-2xl`): Menus and select popovers, which float over everything.
- **Tooltip** (`shadow-lg`): The lightest floating surface.

### Named Rules

**The Grounded Rule.** Anything at rest casts nothing. A shadow on a static panel is a claim that it is floating, and it isn't.

> **A selected node no longer casts.** This vocabulary used to carve out `shadow-lg shadow-black/40` for a selected node and `shadow-md shadow-black/30` for a group member. Both are gone: a selected node is picked, not picked *up*, and the only thing on the canvas genuinely held above the plane is the one under the cursor. Selection is carried by the border, the violet tint and the ring — three signals, none of them a shadow. A group member is the same violet border over Raised Black, with the ring and the tint being what the primary has that it does not.

## Shapes

A tight three-step radius scale and hairline borders. Corners are gently rounded, never soft: 6px on controls (`--radius-control`), 8px on cards and track nodes (`--radius-card`), 10px on panels (`--radius-panel`). The only fully round shapes are semantic — energy dots, source dots, slider thumbs, and pills, where the pill silhouette itself says "this is a small labelled status."

Borders do the structural work. Almost every element is a 1px `Hairline` over a near-black fill rather than a filled block, so the canvas stays dark and the ink stays legible. Border *weight* and *color* carry state where other systems would change fill: `Hairline` at rest, `Hairline Strong` on hover, `Signal Violet` on selection — on **controls**. Structure inside an already-separated region takes `Quiet Hairline` instead.

Dashed borders mean provisional. An AI-suggested node is `border-dashed border-accent/50` — dashed reads as unconfirmed at any zoom and in any palette, and the Sparkles pill is its second cue.

Scrollbars are chrome, not content: 10px, thumb in `Hairline Strong` with a 3px transparent inset, brightening to `Ink Subtle` on hover.

### Named Rules

**The Ten-Pixel Ceiling.** Nothing rounds past 10px. Oversized panel rounding is what makes an instrument look like a consumer app.

**The Border Bucket Rule.** A boundary is *quiet* when it is a rule or outline inside a region the layout has already separated — a header underline, a section divider, a tab strip's edge, the neutral pill. Everything that **floats**, and everything that **identifies a control**, is border-grade and takes the default `Hairline`: every popover, menu, tooltip, the toast, the floating canvas clusters, the restore rail, the sign-in card, every input, every outline button, every track node. Two tests, in order: does a control depend on this line to be found? does this line separate two near-identical near-blacks that nothing else separates? Either yes means border-grade. A border token is an *outline* value and never a fill — a trough takes `Meter Track`, an unfilled count step takes `Energy Empty`.

## Components

### Buttons

- **Shape:** 6px radius (`--radius-control`). Icon buttons are a 28px square grid cell.
- **Primary:** Signal Violet fill with white text, 6px radius, 12px × 8px padding, 12px medium. Hovers to Violet Lift. Rare by design — it is the only filled accent surface in the product, so it should mark a single committed action per screen.

  > **Drift resolved.** Two button sites use it, and both are the pattern: the sign-in submit (`sign-in.tsx:105`) and the empty-state actions "Create a graph" / "Try again" (`main.tsx:138`) — each the one committed action on an otherwise empty screen. The top-bar **Play** control was a third, and was the fault: the single filled accent surface in the workspace, the loudest thing on screen, neither a selection nor the primary action, driving no audio. It has been demoted to the same outline treatment Export uses (`top-nav.tsx:300`), and the control itself stays because the roadmap is meant to remain visible. The emphasis was the false claim, not the button.

  Non-button accent fills are a separate, legitimate case: the slider's filled track (`ui.tsx:385`), a selected mini-toggle (`ui.tsx:423`), the selected set-position badge (`set-timeline.tsx:460`, `timeline/track-clip.tsx:281`), and the resizer's active state (`workspace-layout.tsx:632`). These are all selection or direct manipulation, so they are consistent with The One Voice Rule.
- **Outline (default):** Raised Black fill, 1px Hairline border, Ink text, 8px × 4px padding, 12px. Hovers to Hairline Strong. This is the workhorse.
- **Icon button:** 28px square, transparent at rest with Ink Muted glyph. Hover fills Hover Black and lifts the glyph to Ink. **Active** fills Violet Shadow with an Accent glyph *and* a `ring-accent/70` outline — the fill alone is too weak to survive greyscale.
- **Danger:** hover only — `bg-danger/15` with Danger text. Never a resting state.
- **Disabled:** `opacity-40`, never a color change.
- **Focus:** a 2px Signal Violet outline at 2px offset, driven by React Aria's `data-focus-visible` so it is keyboard-only. Pointer users get no ring; keyboard users always do. The ring is global (`theme.css`) and covers every focusable thing — buttons, rows, cards, nodes, menu items, checkboxes — *except* text fields, which carry their own indicator (see Inputs / Fields). One focused thing, one violet line.

### Chips / Pills

- **Style:** Fully round, 1px border, **transparent fill**, 6px × 1px padding, 10px medium. Tone sets border and text color together at 40–50% alpha: neutral, ok, warn, danger, accent, info.
- **State:** Pills are read-only status marks, not controls. The `#N` set-position pill and the AI pill are the two that carry meaning rather than status.

### Cards / Containers

- **Panel:** Panel Black fill, 1px Hairline border, 10px radius, with a fixed 40px header (13px medium title, bottom hairline). A `flush` variant drops both border and radius for surfaces that butt directly against the grid.
- **Track node:** Card Black, 1px Hairline, 8px radius, fixed 240×104px on *all three* render branches (full, simplified chip, and "track unavailable"), 10px × 8px padding. Hover raises to Hover Black with a Hairline Strong border. Selection is a *triple* signal — Accent border, Selected Violet-Black fill, and a `ring-accent/60` — because set membership already paints a violet bar, and the two states must not be confusable. A translucent border composites over the node's *own* background, and the surface ramp is 1.04–1.24:1 against the canvas, so every alpha here is set by measurement: `accent/85` for a group member and for an AI-suggested node's dashed border, `danger/65` for a missing file, each clearing 3:1 against both the canvas and its own fill.
- **Shadow strategy:** flat at rest; see Elevation & Depth.

### Inputs / Fields

- **Style:** Raised Black fill, 1px Hairline border, 6px radius, 8px × 4px padding, 12px. Placeholder in Ink Subtle.
- **Focus:** the border *is* the focus indicator, and the only one: the global ring skips text fields (every `input` that takes typing, and `textarea`) in `theme.css`, so a focused field never shows a violet line inside a violet line. The border turns Signal Violet and thickens inward to the ring's width — 2px at the desk, 3px in the booth — as an inset shadow, so the text does not move. The thickness is what carries it: violet over the Hairline border is a hue change at 1.06:1, invisible in greyscale, while the inner band is violet on Raised Black at 4.21:1 (3.88:1 on Overlay Black, the lowest surface a field sits on; `theme.test.ts` guards all four). It shows on any focus, pointer included — a field shows its caret wherever focus came from, and the border says where typing will land.

  Because the global ring is unlayered, it outranks a field's `outline-none` utility; the exception therefore lives beside the ring, not at each field. A new field gets it for free. A checkbox, radio or range input is not a text field and keeps the ring.
- **Numeric fields:** `tabular-nums`, with an em dash placeholder rather than `0`, because absence must not read as a value.

### Navigation

- **Top bar:** 56px, Panel Black, bottom hairline. The wordmark sits left at 20px semibold with a violet `Waypoints` glyph and a right border separator. Left and right regions both take `flex-1 basis-0` so the centre view switcher lands on the true centre of the bar rather than drifting as the set name grows.
- **View switcher:** a segmented `ToggleButtonGroup` in a Raised Black well with a 1px border and 2px inset. Every option shows its label, so the label cannot be what distinguishes the active one — the active option gets Violet Shadow fill, Accent text, semibold, *and* a ring.
- **Set switcher:** the set name beside the save state is a menu trigger (`set-switcher.tsx`). It lists every set in the workspace with its track count in Numeric, the open one a `menuitemradio` with `aria-checked` and an Accent tick, because the open set is a selection. "New set…" and "Rename set…" follow under a quiet rule and open a one-field dialog. While a switch waits for the previous set's writes, the trigger reads "Opening <name>…" rather than going quiet. Which set is open belongs to the store (`switchSet`), so any other surface that switches sets stays in step with the bar.
- **Save state:** a Pill carrying a **word** — "Saved", "Saving…", "Unsaved" — inside a `role="status" aria-live="polite"` region. Never a bare colored dot.

### Transition Edge (signature component)

The system's most distinctive object, and the clearest expression of the North Star. A bezier stroke drawn at one of three weights:

- **Selected** (4px, opacity 1, 11px arrowhead) with a halo rather than a color change — the technique hue must stay readable while selected.
- **In the active set** (3px, opacity 1, 10px arrowhead).
- **Alternative** (1.5px, opacity 0.45, 8px arrowhead). Thinned and quietened but **never hidden**: the alternatives are the point of the graph, and a route you cannot see is a route you cannot take.

Technique is triple-encoded — hue names the family, the dash pattern separates families that sit near each other on the color wheel, and the label spells it out. Any one alone is a guess. The accessible name carries the same information plus endpoints, bar count, AI provenance, and — critically — the words "alternative route", because the quieter stroke is otherwise the only thing on screen that says so.

- **The word is never dimmed and never covered.** An alternative is signalled by its stroke; fading the label too pushes three of the six technique hues under AA, and the label is the greyscale-survivable half of the encoding. The natural bezier midpoint is frequently *inside* an opaque node, so a solver walks candidate anchors along the curve and staggers siblings, with node clearance as a hard constraint and label-on-label as the soft one. A label that travels far enough to look detached grows a hairline leader back to its stroke. Raising the label's `z-index` is refused: it would swap edge-label occlusion for node-title occlusion, and the node title is the other thing the DJ reads at a glance.
- **The label is the plan in one line** (`edge-plan.ts`). From the left: the place the open set plays it, "2 → 3", in Ink behind a quiet rule (both places when the set plays the pair twice, and nothing on an alternative route), the AI spark where it was suggested, the technique in its hue, then the length, "16 bars", or `— bars` a step quieter while none is set. They are the words on the mix's own block in the Timeline, so an edge and its block read as the same thing. The place is Ink and not Accent because a whole set of them can be on the canvas, and among them the one selected edge has to stay findable. Below 0.45 zoom, where nodes drop to a chip, the length goes and the place stays: finding the set's path is what the DJ has zoomed out to do.
- **The selected edge can be heard and opened.** Beside its label are two small buttons, "Hear this mix" and "Edit in timeline" (a clock, the Timeline's glyph in the view switcher). They stand off the label, on whichever side the solver finds room, one above the other where there is only a narrow gap, so that their arriving never slides the word out from under a second click. E and a double-click open the Timeline too.
- **One tab stop per transition, and two more on the selected one.** The label chip is the control; React Flow's edge `<g>` keeps its accessible name but not its tab index, so a keyboard user hears each transition once and crosses a nine-edge graph in nine stops rather than eighteen. The two buttons are the next two stops, and only the selected edge has them.
- **The legend is also where a technique is picked up.** Open, each technique's name in it drags onto an edge to give the edge that technique. The edge the drag is over is underlaid in the hue it would take, with its label outlined in the same; its own stroke and word stay as they are until the drop, because a new word would resize the label under the pointer that is aiming at it. The inspector's Technique picker is the same edit from the keyboard.
- **The code has a key on the canvas.** A collapsible legend sits beside the minimap (above it on a narrow canvas): collapsed it is one chip carrying the strokes in miniature, expanded it lists each hue-and-dash pair with its family and techniques, then the three route weights. It is *derived* from `TECHNIQUES`, `TECHNIQUE_COLOR` and `techniqueSpec`'s fallback (`lib/technique-legend.ts`) and drawn with `TechniqueMark`, so it cannot describe a stroke the canvas does not paint. Rows split by dash, not only by family: Custom is Blend Cyan on an even dash. The keys and gestures that drive the canvas are listed behind `?` and the keyboard button in the framing cluster. `?` opens the same list over the Timeline, the List and the booth, wherever the focus is but in a field, a menu or a dialog (`components/shortcut-reference.tsx`).
- **Effects on a node.** A node whose song has effects in the open set carries a pill in its footer: one mark a kind, in the palette's order, and the count. Hover and focus say what they are; pressing it opens the first in the Timeline. Below 0.45 zoom the marks are drawn on the chip and are not a control. A kind whose every effect a trim has cut out is struck through and out of its hue, and the pill opens the first that is played. A node with none is unchanged.
- **Playing.** What can be heard is marked in ink, never violet: an outline standing 5px off the node, a casing round the edge with the label's border in ink, a 4px bar at the front of a List row. Each is a line that is there or not, so it survives greyscale, and each can be on the selected thing without hiding the selection.
- **An unmapped technique is its own legend entry.** A technique with no spec renders in Unmapped Slate with the raw id as its label, not as an anonymous Blend Cyan — two different things sharing one legend entry is the Legend Rule's exact failure mode.

### Timeline View

The set against the clock, and the place to work on its mixes: what the main area shows when the view switcher is on Timeline (`timeline-view.tsx`, with its parts in `components/timeline/`). It reads as an audio editor does. The two decks are two tracks, the clips on them overlap where they are mixed, and the mix is a block over that overlap whose length and technique are changed by hand. The bottom panel answers "what follows what"; this answers "what is playing at 34:00", so a clip's position and width come from time, not from its index. **Main path only** — the reference's branches and alternate-path lane are deferred, and nothing stands in for them.

- **Top to bottom:** the header (set name, track count and length, then the set controls), a strip of check chips, the technique and effect palettes with the follow and zoom controls, the overview when the set does not fit the window, the time ruler, the overlay curve, then Deck A and its effects, the mixes, and Deck B and its effects. The lanes' names and the curve's axis sit in a gutter held at the left edge while the rest pans.
- **Lanes are data** (`lib/timeline-lanes.ts`). The gutter, the lane beds and every clip's vertical position come from one list, so adding a lane is adding a row to `EDITOR_LANES`. Tracks alternate between the decks, as they do in a booth. A song straight after itself, which is what a split leaves, stays on the deck it was on: nobody loads a song onto the other deck to let it play on, and splitting one leaves every later clip where it was. Every horizontal position comes from one `TimeScale` (seconds to pixels and back at the current zoom), rounded once from the time, never accumulated from rounded widths, so a mix's block is flush with both clips' edges at any zoom.
- **The time model** (`lib/timeline-layout.ts`, pure and unit-tested). Each mix overlaps two tracks, so a track comes in `bars × seconds per bar` before the one before it ends, at the outgoing track's tempo (1.94s a bar when that is unknown). The List view and the bottom panel's header read the same layout through `lib/set-clock.ts`, so every surface states the same times, and the ruler's last tick is the header's total. **The ruler has as many times as fit**, 64px apart or more, from one an hour down to one a second, with ticks between them 24px apart or more, down to half seconds. A time never touches the next, and the total at the end takes the place of one that would. A track counts for as long as it plays: from its in point to its out point, or to that end of the audio where it has none (ADR-0018). A mix is clamped to half of the shorter of what the two play, so every track keeps a stretch of its own and two clips on one deck never meet. **A clip is drawn for the stretch it plays**, under the mix into the next one.
- **A song's beats are its own** (`lib/song-grid.ts`, pure and unit-tested). Everything here that counts beats or bars inside a song asks one module: what an edge snaps to, what an arrow key moves by, and every bar and beat in the words. With Serato's beat grid from the song's file it uses that, each stretch of tempo by its own. Without one it counts from 0:00 at the track's tempo, and without a tempo it goes by the half second. It says "bar 32 beat 1" only from a grid; from a tempo alone it says how many bars in, because nobody knows where bar 1 is. The grid is asked for once for each song that has a file, and the timeline is whole before it comes: what the DJ has placed is stored in seconds and stays where it is, and only what the next edit snaps to changes. How long a mix is stays bars of the outgoing song's tempo.
- **Unknown lengths are drawn as assumptions, never as values.** A track with no duration is laid out at the median of the set's known lengths, each song counted once however many clips play it (6:00 if none is known), so the clips after it still sit somewhere sensible. Its clip is **dashed** (provisional, as everywhere), its length reads `—`, and its accessible name says "length unknown, drawn at an assumed 5:08". Every time from its start onward — ruler ticks, comes-in times, the total — is prefixed `≈`, because all of it rests on the guess. An out point makes how long it plays known, and all of that goes.
- **Clips** show position, title, artist, waveform, BPM, key, energy dots and length, each through the shared primitives. The title and the readings stick to the left edge of what is on screen, so a clip wider than the window still says what it is. The waveform is the song's own at the timeline's scale, seen through the clip, so a trim slides the clip over the shape and never squeezes it. Zoomed in, a bar of it is two pixels wide and comes from a finer shape of the same file (ADR-0017); until that has been read, the coarse one is drawn stretched, at the same heights. **What stands in for a waveform never looks like one read from the music**: once a song is over 3,000px wide, a placeholder's bars would be as wide as a beat and stand among the beat lines, so a song with no shape to show, streamed or not yet read, has a plain quiet band there instead. A trimmed clip says how much it plays, "1:55 of 5:08", where there is room, and always in its name. Selection is the panel card's triple signal — Accent border, Selected Violet-Black tint, ring — and the curve's point for the selected track grows and takes an Ink stroke. **It is one place in the set that is selected, not a song:** a song played twice lights the clip that was pressed. Picked in the library or on the graph, where there is no one place to mean, it lights every clip of it.
- **The title has first call on a clip's width** (`lib/timeline-clip-face.ts`). Twenty songs in one window are clips 40px wide, and what each shows goes by its own width, not the window's. From 160px the title is beside the number with the artist under it. From 72 it has a line of its own over the waveform. From 52 it goes over three lines where the waveform was. Narrower than that a line holds four letters, so it is written **down** the clip, as on the spine of a record, with the tempo and the key beside it from 34. The length goes under 164 and the energy under 128. Hovering a clip or tabbing to it brings up all of it: title, artist, BPM, key, how much of the song plays and when it comes in. The accessible name has the same at every width.
- **Hot cues are on the clip** (`cue-marks.tsx`). Each is a 2px tick over the waveform where it is in the song, so a trim slides them with the music, and one in what is trimmed away is not drawn. From 160px each has its pad's number at the top, on the pad's own colour; from 72 there are only the ticks; under that the waveform is gone and so are they. Cues under 5px apart are one tick, and its number is the first with a plus, "3+". The colour comes from the DJ's own file and is never what says which cue it is: the number does, and the tooltip and the name have it at every width, "Cue 2, Drop: 0:55.9, bar 32 beat 1". A tick has a 1px casing of Chart Black, so it is one over a waveform of any hue, and a pad colour under 3:1 on the clip is mixed with white until it has it (`lineColor`). A press on one takes the cursor there and selects the clip. A drag that starts on one is the clip's, and the trim grips are above them. They are not tab stops, which would be eight for every song: the keys and the clip's menu have them all.
- **Bar lines and beat lines** are behind the waveform's ink, 14px apart or more. Where a bar is narrower than that, there is a line for every second bar, or every fourth, and so on by twos, the same all along the clip. Where a beat is 14px or wider, the beats inside a bar have lines too. They are counted from bar 1, so the ones that stay are where the phrases start, and nothing moves as the timeline is zoomed. **The order is by weight and not by hue**, so it reads in greyscale: the line every sixteen bars is 2px wide, a bar's is 1px, and a beat's is 1px in half as much ink. How many are between two wide ones shows how far apart they are, and the clip's tooltip says it: "A line every 2 bars, a wider one every 16", and close in, "A faint line every beat, a line every bar, a wider one every 16". Bars are only there for a song whose bars are known, from its file or, dashed, from a first beat set by hand (ADR-0019), because bars counted from 0:00 would show the DJ bars that are not in the music. A song that has only a tempo gets its beats, dashed and all of one weight, and the tooltip says what they are: "Beats counted from 0:00 at its tempo". They are what its edges snap to. In a song whose file has several tempo markers there is a line in full at every one of them that is on a line's beat, at the same place an edge lands. A song with no tempo has no lines. All of them are one CSS background on one element (`grid-lines.tsx`), in `--color-bar-line`, about 1.6:1 on every ground a clip has: what the edges snap to can be seen, and it does not read as something to press.
- **A press on a clip selects it, wherever it lands.** What is not the clip is a round button with an edge of its own, in the top right corner, and only where the title is still readable beside it: the `…` for the clip's menu from 90px, "Add an effect" and "Remove" from 208. Nothing that takes a song out of the set is ever the first button to appear, or what is under the middle of a clip.
- **Everything a clip can do is in one menu, and every clip has it.** The `…` on a wide clip, a right-click or Shift+F10 on any, its edges included, and for a finger the `…` in the toolbar, which is always there and is for whatever is selected, a song or an effect. It never sits over the lanes, because beside a narrow clip is the next clip. Each item names its key. Delete removes the *selected* song and focus goes on to the next one without selecting it, so holding or repeating the key takes out one song and not five; on a focused song that is not selected it says how to select it. The inspector's "This clip" removes it as well. **When a key or a menu takes away what had the focus, it goes on to something**: from the clip or its menu to the next song, or to the empty set when that was the last; from the inspector's "Remove from the set" to that same clip; and from an effect's menu, or from the inspector of several, to the song it was taken off, or along with the effect to the song it was moved to. It goes once the menu has closed, because an open one keeps it (`timeline/after-menu.ts`).
- **The cursor** is a line across the ruler and the lanes with its time at the top, and it is there whether or not anything plays: it is where Play starts. A press on the ruler places it and a drag along the ruler carries it, silently while stopped, and as a seek once it is let go while playing; it lands on a hot cue of the song under it, or on the beat, and Alt places it freely. `,` and `.` take it to the hot cue before and after it, in whichever song that is, past the ones a trim has cut away; when there is none that way it stays and says so. While the set plays, `,` also goes past a cue that was reached less than a second ago, as Previous does with a song, or it would only ever go back to the same one. **It has two looks, told apart without colour.** While the set is playing or paused it is the playhead, a full Ink line with its time in a filled chip, to the second, because tenths that run are a blur; paused, it has the tenth too from 20 px/s, where a tenth can be seen. **It moves with every frame** (`lib/playhead-glide.ts`, pure and unit-tested). The transport says where it is twenty times a second, which close in would be a step of four pixels, so in between the line is drawn where it was last said to be plus the time since. It goes on like that only while the clock is seen to go, and never past the next place where it may jump or wait: the end of a loop or of the set, and, in a set with a song that is not played from a file, the start and the end of every song. Under reduced motion it moves with the transport and no oftener. Stopped, it is quiet: an `ink-muted` line with its time in an outlined chip on the panel's own ground, to the tenth, because it was put there by hand. The chip, the ruler's value, what is announced and the transport strip all give that one time and the one song, and at the very end of the set all of them give its length as the header does. It is never violet, because it is not a selection. Stop takes it back to where Play started, so play, listen, stop, adjust and play again hears the same stretch; Stop again, or Home, takes it to the start. It belongs to the open set, and is where it was left after a look at another view or another set. A mix heard on its own leaves it alone, and then both lines show. An edit that moves the clocks under it keeps it on its music. The transport strip, which elsewhere is there only while something plays or is paused, is there over the Timeline while stopped too, with what song the cursor is in.
- **Following.** While the set plays and is wider than the window, the view pages on as the playhead leaves it, with the playhead near the left of the new page. It never does so under a drag. Scrolling the playhead out of sight stops it, and so does a jump the DJ asks for, such as `Z`, `0`, a zoom about the pointer or a mix picked somewhere else: what they asked to see is not taken away again a moment later. The "Follow the playhead" button beside the zoom controls, which is lit while it is on, turns it back on and goes there. Starting Play turns it back on too, unless the DJ turned it off with that button.
- **Snapping.** An effect or its edges, a mix's edges and a clip's edges are pulled to what is already there before they are pulled to the beat: the song's hot cues, except for a mix's edge; the cursor while it stands still, the edges of other effects on the song, and, for an effect, where the mixes over the song start and end and where the song comes in and goes out. The nearest within a few pixels wins. While it holds, a dashed Ink line runs down the lanes there and what is in hand says where it is: "at cue 2", "at the cursor", "start of the mix". The cursor on its way along the ruler has the same line and the same words when a cue has caught it. A mix is whole bars long, so its edge takes the nearest bar and says that when the bar is not exactly there: "nearest bar to the cursor". Alt lets go of all of it (`lib/timeline-snap.ts`).
- **What to snap to is the DJ's to choose** (`snap-control.tsx`). A magnet beside the zoom buttons turns snapping off and on, and the menu next to it says and sets which line: Bars, Beats or Off. The magnet is pressed, in the filled and ringed look of an active icon button, while anything snaps, and `N` does what it does, in the middle of a drag too, going back to whichever of Bars or Beats was used last. In Beats, which is where it starts, everything is as described here. In Bars, clips' edges, effects, the cursor, the loop and what is pasted land on the bar lines of the song they are in. In both, cues, edges and the cursor pull as before. With it Off nothing pulls, and Alt then snaps for as long as it is held. The arrow keys step by a bar in Bars, and by a beat in Beats and in Off. A mix is whole bars in all three, and a song with no beat grid keeps to its beats or half seconds in Bars, because nobody knows where its bars are. The choice is kept in the browser, and a change is said: "Snap to bars."
- **A loop** (`lib/playback/loop.ts` and `lib/timeline-loop.ts`, pure and unit-tested; `use-loop.ts`, `loop-band.tsx`) is a stretch of the set that Play goes round and round, to hear a mix or an effect again and again while adjusting it. Shift with a drag along the ruler draws one, and `I` and `O` start and end it at the cursor: exactly there while it stands, on the nearest line while it runs. After the first of the two, a dashed bracket on the ruler and a message say which is still to come. The loop button above the timeline (`loop-menu.tsx`) has both, "Loop from here" and "Loop to here", for a finger, which has neither Shift nor keys, and takes a first end back. On a phone the timeline's buttons are in a row of their own under the chips. A menu chosen from with a pointer gives the keyboard back, so Space afterwards plays. **A first end goes when an edit puts other music under it**, and that is said; one that leaves the music there leaves it. It is a band along the foot of the ruler with a handle at each end, outside the band so that a short one has both. **In Ink, never violet**: it is not a selection, and every other hue here names a technique. On, the band is filled over a solid line and its handles are solid; off, it is a dashed outline with open handles. Both ends snap as the cursor does, and to where songs come in and go out and to the cursor as well, and a readout gives the times and the length while one is held. `L` turns it on and off. The transport has it in every view it is shown in, "Loop 1:20 to 1:52", with a button to turn it and one to clear it. Cleared there by key, the focus goes to the ruler, or to Play where the timeline is not on screen.
- **How a loop plays.** From a stop, Play starts at its start, or at the cursor when that is inside it, and goes back at its end until Pause or Stop, which mean what they always do. From a pause Play goes on where it was, wherever that is. A place past its end plays on to the end of the set. It is a way of listening and no part of the set: it is not saved, is not a step to undo, and is kept for each set while the page is open. It stays on its music when an edit moves the clocks, and so does the playhead in it. **An edit never brings music into it that was not in it.** It ends with the song heard at its end, so putting another song in after that, or moving the next one, does not stretch it. With another song put between two that it runs over, or one of the two moved away, it keeps to the song it starts in, up to where that goes out. When a song in it is taken out it is round what is left, whichever song that is, and gone when nothing is, never round the next song. Undo brings it back as it was, after any edit. Files are looped on the audio clock, so a loop on bar lines stays on them (ADR-0016). **Echo and reverb tails are cut at the jump**, because what rang on would be heard over the start, where the set does not have it. A loop shorter than a beat is refused, and so is one with Spotify in it that is too short for Spotify to be told to play at most six times a minute: ten seconds to hear for each Spotify song in it, and longer when their starts are close together. More than six of them that start within a minute are refused at any length. Each says why and what to do: "Only 2 seconds of this loop can be heard, because Night Drive has no audio to play." Beside a loop with Spotify in it the transport says that it is approximate, and it stops the loop with a reason when one of its songs turns out to be too short, rather than be silent for more than two seconds (ADR-0014). **A mix heard on its own goes by the same rule**, but is not refused: with its loop on and too short to repeat, it plays once and says so, and one that an edit has made too short says it as it ends. A loop further on changes nothing before the playhead is at its start, and no message speaks of it until then. When Spotify cannot say what it is doing, the loop is paused, and when one of the set's songs is on there the message says that it may still be playing, because FlowGraph has not stopped it. **"Pause it there, then press Play." is the only message after which Play starts a file without having heard from Spotify**, so nothing else is said when a file has to wait for it, and those words are not used for anything else.
- **A set gives way to the listener's own music.** When it comes to a Spotify song by itself, after a file, and something else is on in Spotify at that moment, it is held at the start of that song and says what to press: "Spotify is playing something else. Press Play to play Night Drive there." The file before it plays to its end. That press starts the song, and no press is ever asked about. The message goes as soon as that press would do something else: after Stop or Next, or when the song is taken out. An edit, or a loop pulled back behind the playhead, is no press of Play either, and leaves the listener's music on in the same way. When Spotify cannot say what is on, the set goes on: it does not stop for a question (ADR-0014). **A set that is over leaves their music on too.** Only Pause and Stop are the DJ's word that Spotify may be paused. At the end of a set, or when an edit or another set ends it, only our own song is. When that could not be found out, the song that may play on is named: "Spotify may still be playing Night Drive, and could not be asked. Pause it there." When Spotify has gone on to something else by itself, that is said once too.
- **A set that plays is heard.** While Spotify plays a song that is edited, the song goes on where it was until the edits have paused, and then moves once. A key held on the edge of a clip is one play and not fifty. When the song is over where it was, it goes on from its new place at once, with the key still down. Spotify is told to play at most six times a minute without a press, and that is one budget for edits, a loop's passes and corrections together. When it is used up the DJ is told once what comes first: how many seconds until the edit is heard or the loop goes on, that the next song or the next pass of the loop comes before that, or in how many seconds the set is paused because the song is over in Spotify. Each says what to press to hear it now. **What a message says is true at that moment**: a song with three seconds left is not called over. The set never plays in silence: when nothing more may be sent it is held where it is, says why, and Play goes on from there. **Presses are quick and never lost.** The first is carried out at once, more in a row are two a second, and the last one is always where the music ends up. A song that was pressed for starts at its start: the clock waits for Spotify, for 8 seconds at the most, and then the set is held and says so (ADR-0014).
- **Trimming by hand.** Drag a clip's left edge to change where it comes in and its right edge to change where it goes out. The other edge stays where it is on screen with the music under it, and the clocks move instead. The edge lands on the beat, or on the half second when the tempo is unknown, and Alt during the drag places it freely; it stops at the ends of the audio and a bar short of the other edge. What it comes to is over it while it is held ("in 0:32 · plays 3:10"), and every time on the page answers to it. Letting go is one undo step and Escape lets go without it. **An edge is never left held by nobody** (`timeline/use-hold.ts`), because the zoom and every menu wait for one that is: if the set changes and takes the handle away, or changes what is being dragged, by undo or by the server's answer to a song just added, it is let go as Escape would, and says so where the song is still there to drag again. An effect in hand is let go of in the same way, and goes on being held when all that has changed is that its song has been saved. While one is held Delete removes nothing and the cursor's keys move nothing, and both say to let go first. Delete waits for an effect, the cursor and a selection box in hand as well. Only the finger or the button that took hold of it moves it. A mix's edge and the cursor on the ruler are held in the same way, and **one thing is held at a time**: a clip's edge, a mix's, the cursor, an end of the loop, an effect or the box that selects effects, whichever was first, and a second finger on another takes hold of nothing (`timeline/hand.ts`). Left and Right on a focused clip move where it comes in by a beat, or a bar in Bars, with Shift where it goes out, and the clip's menu has all four with Reset trim. With the key held down on a song that Spotify is playing, the song plays on where it was and follows a moment after the key is let go. When Spotify may not be told that soon, a message says in how many seconds it will be heard (ADR-0014). For a song with hot cues it has "Come in at a cue" and "Go out at a cue" too, each opening on every cue with its name and its time. One that cannot be gone to is still in the list and says why, "it goes out before this", because a pad that was missing would be looked for. The arrow keys go to those as well, so the reason is read out, and choosing one says it and leaves the menu open.
- **The grips are inside the clip's edges**, 8px each (6 on a clip under 72px), so neither a mix's own grips nor the next clip is ever under one. The right one starts below the corner buttons. They show on the selected clip and under the pointer; under 72px on the selected one alone, or a row of thin clips would be a row of grips. A clip under 28px has no room for them between which to press: it gets them just outside its edges, in whatever is free on its deck and no more. The next clip keeps all of its own width, and a grip with nowhere to go is left out, for the keys or a closer zoom. A narrow effect's grips are the same.
- **What is trimmed away is hinted at.** Beside the selected clip the rest of its song is drawn in place, dashed and faint, with nothing to press. It is why pulling an edge back out is pulling it towards something. In a set that is fitted whole it stops at the edge of the window, with no line there: past the end of the set there is nothing to scroll to. While an edge is held all of it is there again.
- **Splitting a song** (`lib/timeline-split.ts`, pure and unit-tested; `use-split.ts`). `S`, or "Split at the cursor" in the clip's menu and beside "Remove from the set" in the inspector, cuts the song under the cursor in two: the first half goes out there and the second, a set item of its own, comes in there and keeps the old out point. It cuts exactly at the cursor when nothing plays and on the nearest beat when something does. What is selected and what has the focus stay as they were, on the first half, which keeps the song's notes. Where it does not cut it says why and where it would: inside a mix, less than a beat from either end of what plays, in a mix where neither song is the selected one, or where a half would be shorter than twice the mix at its end, which would cut that mix down. A song of unknown length is not cut past the middle of the length it is drawn at, because a second half from there would be drawn longer than what is left; it says so, and that setting where the song goes out first gets round it. So no split moves a later song. A split is one step to undo.
- **Effects stay on their music under a split.** One after the cut goes with the second half, and one across it is cut in two there. A filter or a level that moves is cut at the value it had reached, so the two parts are the sweep that was drawn; the whole sweep in each would jump back at the cut and run twice as fast.
- **Joining a split song** (`lib/timeline-join.ts`, pure and unit-tested; `use-join.ts`) is the inverse. `J` with the cursor in either part or where they meet, or "Join with the next part" in the first part's menu and beside "Split at the cursor" in the inspector, where it is only while the next song of the set is the same one. The first part is the clip that stays: it keeps its place, its in point and its notes, with the second's on a new line, and takes the second's out point and effects. What was selected or had the focus on the second goes to it. Of three parts, the cursor in the middle one joins it with the next. Where two parts meet that cannot be joined, it joins the one that comes in there with the part after it, if that can be. Two parts are one song only where the second is next to the first and comes in exactly where it goes out, so what is heard and every later song stay where they were; anything else is refused with what to do, such as "The second part comes in at 2:10, not where the first goes out. Trim it to 1:52 first." The time to trim to is given to the thousandth where it falls between two tenths, or typing it would never bring the parts together. A mix that a short part had cut down gets the length it was planned at, and that is said. One step to undo, which gives back the same two parts, each with its own notes and effects. The button in the inspector goes with the second part, so the focus goes to the clip.
- **A step is done whole or not at all.** Every step goes to the server as one list (`POST /v1/sets/{setId}/edits`, ADR-0020; `state/set-saving.ts`), and there is no other way to change the songs or the effects of a set: a trim is a list of one, and a split, a join, a song put back with its effects, a paste or a group is a longer one. The server does all of a list or none of it, so a song is in one part or in two there as well as on screen, and nothing has to be put right afterwards.
- **What another window did is never lost unseen.** Every change, a single trim or move as much as a split, says how what it is about was last seen: where a song comes in and goes out, its notes, what comes after it and which effects are on it. A song that is moved, added or put back names the two that it goes between, and an effect the song that it goes on. If the server has any of that differently, none of the list is done, the set is shown as it is there, and one message says what stood in the way and what to press: "Could not join Opus: another window has put an effect on the second part of Opus since. The set is shown as it is there now. Press J again to join." What to press is left out where that would not work, and what was done here since that cannot stand any more is counted and named in the message. It goes when the same thing is done after all. What this does not cover is under "Known limits of saving a set" below.
- **An edit that is taken back is named on a card that stays** (`state/taken-back.ts`). It is gone from the screen by then, so a notice that fades is not enough: "Could not trim Opus: another window has changed the set too, so it no longer fits. The set is shown as it is there now. Do it again if you still want that." What was taken back for the same reason is on one card, which says how many edits there were and names them all: "Could not make 3 of your changes: trim Opus twice and split Strobe. Another window has changed the set too, so they no longer fit. The set is shown as it is there now." There are two of these cards at the most, each with its own reason, and a third makes one of them all, so there is always a place for another failure and none of these is ever pushed out by one. An edit leaves the card when the same is done again and saved, which is not read aloud. A DJ who is signed out is told that once, with everything that was waiting, and the rest is not sent to be refused one by one.
- **A set holds 500 effects at the most, and says how to go on when it is full.** "Could not undo Remove Opus from the set: there is no room for 2 more effects on Opus, because a set can hold at most 500. The set is shown as it is there now. Take 2 effects off other songs to make room, and Undo will try it again." The undo that waits for room stays the next one while effects are taken off for it, or Undo would put those back first and fill the set again. A split says "Take an effect off to make room, then press S again to split."
- **What is dragged is a song, not a place.** The order can change under a held clip or card, when an undo that waited is carried out or an answer brings another window's songs. The song in hand is the one that is moved, to where it is let go in the order as it is by then. If it has gone from the set, letting go does nothing.
- **A server that does not answer is asked again until it does.** The step stays on screen, the badge says "Unsaved", and the same request goes out again after a second, and then up to every thirty. It is never done twice: each step has a key that it keeps however often it is sent, and the server does a key once and answers a repeat with the set as it is. So nothing here works out whether a step was done, and one that gets there late does nothing. What is done meanwhile is shown at once and waits behind it, leaving the page asks first, and another set is only opened once this one is saved. After five seconds the message is "Your last changes to Friday are not saved yet", and Friday stays open. A server that says no is not asked again: the step is taken back and the message has its reason. Only an answer with a reason is a no. One that is cut short or empty leaves open what was done, so the request is sent again. "Undo will try it again" is only said when that is what Undo does next. A step that would be refused at any other time too, because its song has left the library for instance, is dropped with a message that says so, and the next Undo takes back the step before it.
- **Known limits of saving a set**, left as they are because each needs an answer that got lost or a second window at the same moment. The server knows a step's key for 24 hours: an effect added just before the connection went, whose request only goes out again more than a day later, can be there twice, and of a song or a trim it is said then that another window did it. A step that was refused is not remembered: when the first request for an effect got lost on the way, the second was refused because the set was full, and the first arrives after room was made, the effect is on the server and is not on screen until the next change is saved or the set is opened again. A set's name is saved without a key and without a look at what it was: a first new name that arrives late can replace a second one, so that the server has another name than the screen, and a new name given here replaces the one that another window has just given. And taking a song out takes along what is on it there and then, also an effect that another window has just added or changed; Undo brings that back as the other window left it.
- **`J`, `S` and Undo wait their turn.** Pressed while the step before is still being saved, they are carried out as soon as it is, on the set as it is by then, or refused with what holds then. After a second a message says so: "That is done as soon as your last change is saved." Undo calls off a `J` or an `S` that still waits.
- **A song that comes back does so with its effects**, in the one step that Undo makes of "Remove from the set". An effect keeps its id on screen whatever row it gets on the server, so it stays selected and one that rings is not cut.
- **Two effects that meet at a join stay two.** An effect that was cut by the split is not made one again, because each part may have been changed since, and nobody could say which settings the one should have. They go on sounding as they did before the join. An effect that went on past the end of its part is heard there once the song goes on, as it is when the edge is pulled back out, and the message counts those.
- **Nothing is offered between two parts of one song**, because the server keeps no mix from a song to itself and none is needed: the clips butt together, with no "Add a mix" and nowhere to drop a technique. Where the other views name the way into the next song they say what happens there instead (`lib/same-song.ts`): "Plays on", or "Cuts to 2:10" where the second part comes in somewhere else. Play goes through a cut that plays on as if it were not there: a file stays on its deck and is told nothing, its echo and reverb ring over the cut, and Spotify is not told to play again.
- **Transition blocks** span exactly the time both tracks are playing, so a block's width *is* its length, and the same span is tinted across both decks. Technique is triple-encoded as on the canvas: hue, dash, and the word, then the bar count. Zoomed out, sixteen bars is a sliver that can be neither read nor grabbed, so the label and the two grips are allowed past the block's edges into the lane beside it; `mixControls` decides per mix between one line, two lines, and the bar count alone, from the distance to its neighbours, so two mixes never overlap. A grip that is not on the block's own edge is hard against its label, so it is plain which mix it belongs to. What does not fit stays in the tooltip and the accessible name. **Delete with a mix selected asks first**: it opens the question that "Remove transition" in the inspector asks, there, with the focus on Cancel, and brings the inspector back if it was put away. A mix is not only this set's. It is an edge in the graph, and in every set that plays the two songs in a row. The answer gives the focus back to the mix, or to where one can be added.
- **Length by hand.** Dragging either edge outwards lengthens the mix in whole bars, with 4, 8, 16 and 32 holding on harder than the rest, and says "16 bars ≈ 0:29" while it is held. The edge follows the pointer, and every time on the page answers to it, the total included. Nothing is saved until it is let go, which is one undo step; Escape lets go without it. Left and Right on a focused block do the same a bar at a time, and with Shift go to the next of those four. A mix with no length yet is drawn as none: the songs meet end to end under a label that is as wide as its words, and the first bar is counted from there.
- **Technique by hand.** Dragging a chip from the palette onto a mix gives it that technique; pressing a chip gives it to the selected mix; and each mix has a menu, which is the way to do it by keyboard or touch. The menu also has "Hear this mix", so trying a technique and hearing it are one press apart; it reads "Stop" while the mix is on, and says why when it cannot be heard. Under that it adds an effect over the whole mix, to either of its songs. Two neighbours with no transition get a **dashed slot** that offers to add one, by the same drop or the same menu.
- **Effects** are clips under the deck their song is on, over the stretch of the song they cover (`effect-clip.tsx`). They belong to the song: they move with it when the set is reordered and go when it is removed. Each kind is triple-encoded as a technique is, by hue, icon and word, then one line of what it does ("High-pass closing", "Bass out"). The line goes first as a clip narrows, then the word; the icon stays, and the name and tooltip always have all of it. Behind the label is the shape of the effect itself, so a filter's sweep or a fade can be read across the clip. Clips that overlap stack in rows in the order they were made, and the lane grows to hold them; an empty lane is one row, so the first clip moves nothing.
- **A clip is never too thin to press.** Zoomed out, eight bars is five pixels, so a clip is drawn at least 26px wide and only the stretch it really covers takes the hue. One that runs past its song, because the library had the length wrong, is drawn to the song's end with a dashed Ink edge.
- **Effects stay on their music under a trim.** One that the in or the out point falls across is drawn up to it, with the same dashed edge. One left wholly outside is kept at the end it is off, muted, with a stroke through its icon and the reason in its name, its tooltip and the inspector: "Not played: Opus comes in at 0:32, after this ends". Both can still be changed, and dragging one inwards brings it back into what plays.
- **Effects by hand.** Drag a chip onto a song or its lane, press it to add it to the selected song at the cursor, or use the song's "Add an effect" menu, which does the same; where the cursor is not over that song, it starts exactly where the song comes in, which a cue can have put a little off the beat. Dropped on a mix's block, a chip is laid over exactly the mix, on the song going out, or with Shift held on the one coming in, and the block lights as it does for a technique. Drag a clip to move it, on to another song too; drag an edge to stretch it; press Alt first to copy it. Everything lands on the beat, or on the half second when the tempo is unknown, and Alt during the drag places freely. The clip is drawn, stacked and heard where it is held, with its place and length over it in bars, and nothing is saved until it is let go: one gesture, one undo step, and Escape lets go without it. The arrow keys move it a beat, or a bar in Bars, with Shift they stretch it, Delete removes it, ⌘D or Ctrl+D duplicates it to right after itself, and each clip's menu, from its button where it is wide enough for one and from a right-click, Shift+F10 or the toolbar where it is not, has all of these.
- **Several effects at once** (`lib/timeline-group.ts`, pure and unit-tested). Shift or ⌘/Ctrl with a click adds an effect to the selection or takes it out, and starts no drag; Shift+Enter is the same by keyboard. A box drawn from the empty part of an effects lane selects what it touches, on both decks. It is a violet outline with a faint violet wash, because it is a selection, and what it touches is lit while it is drawn. With Shift it adds; Escape puts the selection back; over nothing, it lets go. A finger pans there instead. ⌘A or Ctrl+A takes every effect on the selected song, and pressed again every effect in the set. Escape lets go of all of them. A plain press is always one effect. "Move to" another song takes the ones that are not on it already, and leaves and does not count the ones that are. Each change is said to a reader as a count, in a status line of its own and not as a message: the clips are lit and the inspector gives the number, and a message for every press would lie over it.
- **A group is one thing to act on and one step to undo.** Dragging one takes them all, each on its own song, as far apart as they were: the one in hand is what snaps and what the readout is about, and all of them stop where the first comes to an end of what its song plays. The arrow keys, Delete, duplicate, the menu's items and the inspector's buttons are for all of them, and the menu counts them ("Duplicate 3 effects"). Stretching is for one, so an edge that is dragged, or Shift with an arrow, selects that one alone. If the server refuses any of a group, all of it goes back and one message says so. The inspector shows how many, on which songs and of which kinds, in place of settings that only one can have.
- **Copy, cut and paste** are ⌘/Ctrl with C, X and V while the keyboard is in the editor, and "Paste effects here" in a clip's menu once there is something to paste. A paste goes on the song under the cursor, in a mix the selected one of the two or else the one coming in, and where the cursor is over none on the selected song, where it comes in. The first effect starts at the cursor and the rest keep their distance; one that would run past where the song goes out is cut short there, one that would start after it is left out, and what is said counts both. The copies stay for the whole visit, for other songs and other sets. The computer's own clipboard is never read or written, and text is still text: in a field, or selected on the page, the keys are the browser's.
- **Sounding and planned only.** While Play is sounding an effect its clip is lit: the hue turns solid and the label black, which is a change of fill and so survives greyscale. An effect is heard on a song that Play plays from a file on this computer, and on one that Spotify plays in the FlowGraph tab once the DJ has turned that on (ADR-0014). On any other song it cannot be heard. Its clip is then drawn quieter, without its shape, under a muted speaker (a stroke through the icon where that does not fit), and the tooltip, the accessible name and the inspector give the reason. Where the reason is that effects on Spotify songs are off, and they could be on, the inspector has "Turn them on" beside it.
- **On Spotify.** A clip whose song is on Spotify has the `SpotifyMark` at the end of its bottom row wherever the title is beside the number (160px and up). The energy and the length give way to it, each needing that much more width (`sourceMark` in `timeline-clip-face.ts`): both are in the tooltip, and the length is the clip's own width. "Spotify · skipped" is longer, so under 192px a skipped song has the struck-through cloud in its tag. Narrower clips, down to a spine, have the cloud beside or under their number, so a set seen whole still shows which songs rest on Spotify. The clip's name ends "on Spotify", or "on Spotify, which Play will skip", and its tooltip has the full sentence. The checks strip counts them: "2 on Spotify", and "· 1 skipped" with the cloud struck through when Play will pass any over.
- **Plays as a cut.** When Spotify is playing either side, Play cannot blend them (ADR-0014). The block carries a scissors glyph and the words where they fit, its shape is one line instead of two crossing, and a neutral chip in the checks strip gives the count and the reasons. The planned length is still shown and still edited: the plan is right, and this is only about hearing it here.
- **Zoom.** The set fits the window until a zoom is chosen, and goes as close as 72 px/s, where a beat at 120 BPM is 36px and one at 180 is still 24. A laptop's window has five to eight bars in it there, by which side panels are open, so the DJ who places an effect on a beat still sees where in the phrase it is, and closer would show nothing more, because nothing snaps finer than a beat. **Fit has a floor**: the set's middle clip is never under 36px, which is a number and a title down the clip. It is counted in the width of a clip and not in pixels a second, because that is what can or cannot be read, and a set of ninety-second edits needs four times the scale of a set of six-minute songs. Twenty songs fit a laptop's window at it; forty scroll, and the Fit button then says so: "Zoom all the way out (0). The set is too long to show whole, so it scrolls". **And a ceiling**, 5 px/s, at which a set of four or five minutes fills the window and one song on its own is still not a wall. A very short track raises the floor until the mixes either side of it have room, to at most twice what it was. The buttons, `+`, `−` and `0`, a pinch on a trackpad, and Ctrl or ⌘ with the wheel all zoom about something: the pointer, or what is selected, or the cursor when it is in sight, or the middle. What is under the pointer stays under it however many steps are taken, because every step is about the same moment and not about the pixel the last one was rounded to. The wheel without the key scrolls. Anywhere on the editor, the browser is kept from zooming the page. Fit is one of them, for the sets that still scroll at it. What is selected is kept wholly in the window, clear of the gutter, for as long as it fits there. The zoom and the stretch on screen are kept for each set, and each lone pair, until the page is reloaded, so another view or another set and back shows the same place at the same size. They are not part of the plan (`state/timeline-editor.ts`).
- **Zoom to what is selected.** `Z`, or the button between the two others, fills the window with the selected song, mix or effects, and leaves a little room at each side. Pressed again, or with nothing selected, it goes to the loop. `0` goes back to the whole set. **The zoom buttons say what they do in the music's terms**: "Zoom in (+). Beats show from here" on the step that brings them, and where one is off, why: "Zoom in (+). This is as close as it goes", "Zoom out (−). The whole set is showing", "Zoom to what is selected (Z). Select a song, a mix or an effect first, or set a loop". A button that is off has no tooltip of its own, so the box round it has the sentence as its title.
- **The overview** (`set-overview.tsx`; `lib/timeline-overview.ts`, pure and unit-tested) is a strip 32px high over the ruler that always shows all of the set, and is there only when the lanes do not: a set that fits has none. On it are the songs on their two decks, outlined as their clips are and dashed where the length is not known; the mixes between them; the loop along the foot, solid when it is on and dashes when it is off; and the cursor or the playhead. The mixes are `ink-muted` and not in their technique's hue, because three pixels have room for neither the dash nor the word that a hue always comes with. **A frame in Ink is round what the lanes are showing.** It is not violet, because it is not a selection. A press on the strip brings that moment to the middle of the window; a drag of the frame moves along the set, and a drag from anywhere else brings it to the pointer first; a drag of either end zooms, between the same limits as every other zoom, with the other end where it was. The two ends have their grips outside the frame, as the loop's handles are, so that a narrow one has both, and it is never drawn under 6px. Escape puts back what was in the window, and the zoom. Nothing on the strip touches the cursor, the selection or the set, and it is no way to move a song. Going somewhere on it while the set plays is leaving the playhead, as a scroll is. It takes its height from the lanes, so it neither comes nor goes while anything is in hand: zoomed out to the whole set by an end of the frame, it is there until that is let go of. To the keyboard it is one slider, "In view", before the ruler, whose value is what is in view and of how much ("20:15 to 21:10 of ≈1:02:33"). The arrow keys move along by a quarter of the window, Page Up and Page Down by all of it, Home and End to the ends, and `+`, `−` and `0` zoom as they do everywhere. When one of those leaves nothing to go along, the ruler gets the focus. Only the frame is drawn again as the lanes scroll, and nothing on the lanes that a scroll would not draw.
- **Only what is in the window is drawn** (`lib/timeline-in-view.ts`, pure and unit-tested; `in-view.ts`). A four-hour set is a million pixels wide at the closest zoom. The ruler's ticks, the grid's lines, a wide song's waveform and the hot cues are drawn for the window and a margin of 384px or more on both sides, in steps of 512px, so scrolling redraws one of them now and then and not all of them at every frame. Clips, mixes and effects are always all there, because they are what the keyboard and a screen reader move through; what is written on them sticks to the part that is on screen, a mix's label included. While a pinch, the wheel or the overview is zooming, the songs further than half a window's width away are left as they were and drawn once it is over: nobody can see them. On the songs and the mixes that are seen, and in the toolbar, the words, the buttons and the menus are kept too, and only what goes by the scale is drawn at every step: where each thing is and how wide, the waveforms, the lines, the cues and the grips. What there is room for is still decided at every step, so a clip that gets too narrow for a button loses it there and then. A zoom over ten songs then takes one frame a step instead of two or three (`as-it-was.tsx`). Whatever is put in one of those kept places (`KeptInZoom`) has to name what it is drawn from, or it is late until the zoom is over. The functions it is given need no naming: anything pressed, by pointer, key or menu, ends the zoom first, so a press works with what there is by then.
- **Moving tracks.** A clip dragged along the timeline, or a track dragged in from the library, is placed by the pointer's time alone. An **Ink** line marks where it would go, with the position it would have; not violet, because it is not a selection. A drag that would change nothing shows no mark.
- **Arriving at a mix.** Selecting a transition anywhere else brings the timeline to it: scrolled to the middle, zoomed until its label and both edges fit, and focused. A press on the timeline itself moves nothing, because the DJ is already there, and neither does coming back to the view with the same one still selected.
- **One pair on its own.** The graph holds transitions the set does not play. Selecting one shows just its two tracks and their mix, edited the same way, under a line that says which pair it is, why it is not in the set, and a way back. The line takes the place of the checks, which are about the set.
- **Check chips** are `validateSet`'s own output over the live order — the same entries the API builds at publish time, so this strip and a published version's validation agree. BPM and Key are Ok with a tick, or Warn with a glyph and a count; the issue count opens a list of each issue with its position. **There is no duration rule** (§10.5's tolerance needs a target length the set does not have), so the Duration chip is neutral and states the length without a tick. No new rule was invented for this view. The two halves of a split song are neither a repeat nor a mix that is missing.
- **One set of behaviours.** Reorder, remove and the announcements after each come from `set-lane.tsx`, which the bottom panel shares; undo is the store's. The view keeps no set state of its own.
- **Keyboard and reader.** The running order is an `ol` named "Running order"; each clip's name opens with its position and ends with its deck and when it comes in, with what a trimmed one plays before that. Tab moves clip → remove → add an effect → trim → its effects, each with its menu → mix → its menu → next clip, the order the set plays in, back and forth between the decks. A clip keeps focus through Alt+Arrow and is scrolled back into view at its new time; a press moves it one place however long it is held, because each move is saved and is a step to undo. The ruler is a slider named "Cursor", whose value is its time and the song under it; its ticks are hidden from the tree, because the header and every clip's name state the same times in words. On the ruler, or with focus on nothing in particular, Left and Right move the cursor by a beat of the song under it, or a bar in Bars, or by a second where there is none; Home and End take it to the ends from anywhere in the editor but the rows of chips, which go to their own; `,` and `.` go from hot cue to hot cue wherever the focus is; `S` splits the song under it, `J` joins two parts of it again, and `I`, `O` and `L` are the loop's, with the focus in the editor or on nothing in particular; the loop's handles are sliders named "Loop start" and "Loop end", whose value is the time and the bar ("1:20, bar 41"), which the arrow keys move and Escape on either clears; each move is announced, with the cue, the bar and the beat where it has landed on them. Space plays from the cursor and pauses, from anywhere it does not already press, pick or type something, and Shift+Space plays from the start of what is selected. A button on the transport or in the timeline's own toolbar gives the keyboard back after a pointer press, so Space afterwards plays and does not press it again. The curve keeps its text twin.
- **Set controls live in its header.** Booth, publish and history, the overlay metric, and add-selected-to-set — the same controls the bottom panel carries, because the panel is hidden while this view is open. **The name comes first on a narrow screen:** the title keeps a 12rem basis and the controls wrap to a second row, right-aligned, rather than squeeze it (`Panel`'s `wrapActions`). At 375px the name and the count share the first row and the controls take the second; from tablet width up it is one row. Source order, and so tab order, does not change. Each palette is one row that scrolls on a phone and wraps everywhere else, beside its own name, because "Echo out" is a mix and "Echo" is an effect.

### Set List (the List view)

The open set as a table (`set-list.tsx`), shown in the main area when the view switcher is on List. It is for scanning a set before a gig, and it is the set timeline's keyboard and screen-reader equivalent: the same set, the same store actions, read as rows.

- **One row per set item, in set order.** Items, not tracks, because a set may play a track twice. There is no column sorting: order is the set's, and a sorted set is a different set.
- **Columns:** position, start, title, artist, BPM, key, energy, length, into next, warnings, and a remove control. Every cell reuses the shared primitives (`Bpm`, `CamelotKey`, `EnergyDots`, `TechniqueMark`, `formatDuration`), so a track reads in the table exactly as it does in the library and on the timeline. Column headers take Section; numbers are Numeric, right-aligned so they compare down the column.
- **Start is elapsed time from 0:00**, from the set clock (`lib/set-clock.ts`) — the Timeline view's own time model, so the two views state the same start for the same track and the same total. Each planned mix brings the next track in early by its overlap, capped at half the shorter track. A track with no length is counted at the set's median length, its length cell stays an em dash, and every start after it reads `≈`, as on the Timeline.
- **Into next is the timeline's transition block in a row's height**: the technique's hue, dash and word, the bar count, and the transition's warning count, as a control that opens the transition in the inspector. A gap is a dashed "No transition" control that says how to plan one; the last row says "End of set", which is not a gap, and neither is a song that goes into another part of itself: "Plays on", or "Cuts to 2:10", as quiet text.
- **Warnings are the domain's own.** `validateSet` from `@flowgraph/domain` (missing file, a near repeat, a tempo jump past the pitch tolerance, a harmonically distant key), plus the track's streaming-only state, which the library, the node and the Serato export already act on, said by name where the service is known: "Spotify", or "Spotify · skipped" with the cloud struck through where Play will pass the song over. Each is a pill with a glyph and a short word; the domain's full sentence is the tooltip and what a reader hears. Errors take Danger, warnings Warn, and streaming-only is a neutral notice, because nothing is wrong with it. A missing transition is not repeated here — the column beside it already says so. Pair issues sit on the outgoing row, beside the transition they describe.
- **Selection is the store's.** Choosing a row selects its track, so the inspector, the canvas and the timeline follow; arrow keys walk the selection down the set, as they do in the library. The selected row is a Selected Violet-Black tint and its position badge fills with Accent Strong — the timeline card's badge — so the state survives greyscale.
- **Keyboard:** Alt+↑ / Alt+↓ moves the focused track and Delete or Backspace removes it, through `reorderSet` and `removeSetItem`, so undo covers both and the list keeps no copy of the set. The keys are visible in the panel header at `md` and up and are the table's description for a screen reader. Focus stays in the table after either edit. Escape clears the selection through the store, as in the library — a click on the selected row keeps it selected, so Escape is the way out. It is taken only from inside the table and only when something is selected, so a menu, popover or the command palette over the list still closes on its own Escape first.
- **Narrow screens** fold the artist under the title instead of giving it a column; below that the table scrolls sideways inside its own panel (the Viewport Rule).

### Booth View (signature component)

The set at reading distance. Entered from the timeline's header, left with `Escape` — deliberately not a fourth item in the planning view switcher, so it cannot be reached by accident mid-planning.

- **One card, one question.** Now playing, the transition into the next track, and the next track. The library, graph, inspector and filters are all gone.
- **The transition is the centrepiece**, not a detail behind a click. The hierarchy here is the inverse of the desk's: the technique takes **Headline** — the largest role the booth has, 39px at 1440 — the bar count takes Numeric beside it, the up-next track takes Title beneath, the now-playing track takes Body, and the eyebrows take Section. Warnings sit in `warn` under the route line. This is the one surface where Principle 2 is literally true, because the technique *is* the instruction the DJ is about to execute, so it is the largest thing on the screen. Between two parts of one song there is no technique, and "Plays on" or "Cuts to 2:10" stands in its place, with no warning under it.
- **Alternates are counted, never hidden.** Three routes show; past that the row folds behind a control that says how many more there are, because Principle 1 means a route you cannot see is a route you cannot take.
- **Cues.** The effects on the song that is on, and on the next, are read out in order: when, mark, what, how long. Four, then a control for the rest. A cue that is sounding turns solid in its hue with black text, as its clip does.
- **Following.** While FlowGraph plays the set the booth follows it, and "Played it", Undo and the other routes are not offered. During a mix it stays on the outgoing song until the mix is over.
- **Sets `data-density="booth"`** on the root for its lifetime and removes it on exit, so the desk is never affected.
- **Two actions.** "Played it" advances. Alternates appear only when the current track has more than one authored route out, and taking one re-labels the card "Up next — branch" with the violet selection treatment — because a branch *is* a chosen path, which is exactly what violet means.
- **"Played it" can be taken back.** An outlined "Undo — back to *track*" sits *beside* "Played it", in the left column of a three-column row whose empty right column keeps the primary action centred. Never below it: the card above changes height from track to track and the column re-centres after every press, so a control below "Played it" lands where it just was, and a quick second press undoes the first. Cmd-Z and Shift-Cmd-Z step the same history. In the booth the chord steps *only* the booth's history, never the plan's: rewriting a plan nobody can see, mid-set, is the one place an undo does harm. Undoing a step that followed a branch puts the branch back too.
- **Position is session-local.** There is no `played` column in the schema, and the view does not pretend otherwise. Leaving the booth resets the position and its history; nothing about it reaches the desk's Undo.

### Tutorial mode (lesson stage)

A lesson on its own page (`/tutorial`), outside the workspace shell: the steps, a picture of the deck, a graph of the take against time, the scorecard and the takes. The scene is practice at the decks (PRODUCT.md), with both hands busy. There are five groups of lessons on the one page. A scratch lesson shows one deck and the mixer, with a trace of the record against the clicks. A transition lesson shows the mixer, and whatever else it uses, with each fader and knob drawn against the bars. The other groups use the same stage, showing the part of the deck they are about.

- **The lessons are picked in two steps: a "Group" row** (Know your deck, Cueing and timing, Scratching, Transitions, Put it together), then the lessons of that group, so a transition is never mistaken for a scratch. A transition's label carries its length in bars.

- **Two legend entries, and only two.** **Lesson Example** (`#ffd24d`) is the example's movement; **Lesson You** (`#5fd0ff`) is the player's own. They appear together on the deck picture and on the trace, so each is also told apart by shape or by word: the example's marker is thick with a ring, the player's is a plain line; on the trace the fader lanes are labelled "fader" and "you", and an earlier take is dashed. In a transition lesson the example on the mixer is a tick beside each fader and knob that moves as the example does, and the player's is the control's own cap or pointer; on the graph the example is the thicker line. There a dash already means the incoming track's knob, so the earlier take is a thin line in **Ink Muted** instead. The step the example has reached carries a rule down its side in Lesson Example, and heavier words. "In place" and "on target" take **Ok**. Neither hue is used for anything else, and the Legend Rule's uniqueness test covers both.
- **Ratings are a word and a mark, never a colour alone.** On target / close / to work on carry ● / ◐ / ○ in the takes table and a labelled pill on the scorecard. "To work on" is neutral, not danger: nothing went wrong, and the scorecard names one focus, not a list of faults.
- **Violet still means selection** (the One Voice Rule): the chosen lesson, deck, tempo and take. The primary button is whichever of "Watch the example" and "Your turn" comes next.
- **The deck picture is a schematic of our own**, drawn in the deck profile's own drawing units and scaled to fit. Its labels are part of the drawing and scale with it, so they are not type roles; everything outside the picture is.
- **Which channel is which is said in words.** A transition lesson runs with the decks either way round, so "GOING OUT" and "COMING IN" are written over the two channels in **Ink Muted**. They take no hue: the two colours above already mean the example and the player.
- **The bar and beat are text, in the Headline role and the mono face** ("Bar 9 of 16 · beat 1"), above the graph, with the move being made beside it. It is read at a glance mid-take and needs no exemption.
- **One recorded exemption from the Ceiling Rule:** the count-in numeral on the trace, and on a transition's graph, is drawn at 5.5× the Label role. It is the one thing read from standing distance mid-take. Whether the rest of the practice scene should take booth sizes is an open product decision (PRODUCT.md) and is not assumed here.
- **The page owns its scroll** (the Viewport Rule), and the takes table scrolls sideways inside its own frame instead of widening the page.
- **Nothing sounds until a button is pressed**, and the option that makes a scratch sound from the player's hands starts off on every visit, because the DJ software is usually already making that sound. A transition lesson plays two practice tracks of FlowGraph's own through the player's faders, EQs and filters; one option turns them off, for blending real tracks in the DJ software.

### Status Toast

The one visible channel for things that happened. Bottom-right of the shell, over the canvas so it is readable from any panel without moving layout.

- **Style:** Overlay Black, 1px hairline, 8px radius, `shadow-lg` — it genuinely floats, so it genuinely casts.
- **Severity carries a word.** A failure is prefixed with a literal "Failed" in Danger and takes a `border-danger/50`; the hue only reinforces the word, never replaces it.
- **Dismissal encodes intent.** An informational message clears itself after 6s. A failure never does — a failure that fades is one the DJ can miss. Neither does a message offering an undo, because an offer needs time to be taken.
- **One card for one thing.** A failure that repeats does not add a card: the one that is up stays in its place and its word becomes "Failed 4 times", because a card that did not change would leave the DJ wondering whether the press did anything. An ordinary message takes the place of the one before it, unless both were said in the same moment.
- **A failure can carry its way on.** A Play that found no Spotify device has its actions under the sentence, inside the card, in the same violet text buttons as Undo, and says below them what the app is doing about it and how to stop it. When a device turns up that the app will not start on by itself, its sentence takes the place of the failure's and the card is a notice, not a failure: nothing is wrong any more, it only needs a press. A button that goes away when it is pressed leaves the keyboard on the one beside it.
- **Failures stack; the recovery does not.** Up to three messages, oldest first, in a column that owns its own overflow. When there is a fourth, what is only told goes first and then the oldest failure, but never a card that names edits that were taken back. Three standing failures plus an offer are reachable and must not walk off the top of a short display taking its Dismiss buttons with it. The undo offer is anchored *outside* that scroller, because a recovery control that can scroll out of reach is not a recovery. The card is capped by `min(--spacing-toast-max, 100vw − gutters)`: the token is 544px under booth density and the toast renders above the booth overlay, which on a phone would otherwise overflow the left edge of a document that cannot scroll.
- **It never speaks twice, and it never stays silent.** The visible message text is `aria-hidden`; the always-mounted `sr-only` live region beside it is what announces — two nodes carrying the same sentence would say it twice. The region speaks *every* message it has not yet spoken, not only the newest: once the channel became a stack, "announce the newest" stopped being the same sentence as "announce all of them", and an unspoken message existed nowhere in the accessibility tree at all. The cards' controls stay out of `aria-hidden`, because a focusable subtree hidden from the tree is an Undo a reader lands on and is never told about.

### Set Tempo Dialog

Where the DJ says what no import did: a song's tempo, its key and where its first beat is (`components/tempo/`, ADR-0019). Tap is the largest thing in it and has the focus as it opens, because songs are counted by hand far more often than typed in.

- **Taps fill an empty field and only offer themselves to a full one**, in a button beside it: "Use your taps 127.6". What was there is as good as the taps or better. Taps that come to under 40 or over 250 BPM are not offered at all, and the line under Tap says to tap once on every beat. A key that is held down is one tap.
- **The focus never leaves it.** A button that turns itself off by being pressed, as Halve does at 40, hands the focus to Tap in the same moment.
- **All of them in one sitting.** A library from Spotify has no tempos, so where the Library counts the songs without one it also has "Set tempos one by one…", which starts at the first. The dialog then stays where it is and the songs change in it, with "3 of 155 without a tempo" across from its title. The list and the count are settled as it opens, in the order the Library shows, so that a song which is saved and leaves the Library's list moves neither. "Save and next" goes on, "Skip" goes on without saving, and Enter in a field, which saves and closes for one song, saves and goes on here. A song that could not be saved stays in front with the reason. Escape and Cancel leave at once, and what was saved is kept.
- **Any one song is a way in too.** While other songs have no tempo, "Save and next" is there whichever song it was opened for. A song from the middle of the list goes on to the end, and then comes round to the ones before it, each once.
- **What happened is said in it**, on a line under the song and not in a toast behind it: "Saved Locket: 144 BPM. The music is paused." Music that was started from the dialog is paused when it goes on, or the next song would be tapped to the last one's beat. A set that was playing before it opened plays on, and the line says so. Nothing starts by itself.

### Command Palette

Every action the workspace can take right now, by name, behind ⌘K (Ctrl+K off Apple platforms). An accelerator for the DJ who knows what they want, not a second home for features: it performs nothing itself.

- **It lists only what is registered.** Each command is registered by the component that already does it — the canvas registers framing, the export button registers export — and disappears when that component unmounts (`lib/commands.ts`). With the graph view off there is no "Fit graph to view" to choose. Commands whose owner is not always mounted but which can always act — undo and redo, the library's, Publish — are registered by the palette itself, so they do not vanish with a collapsed panel or another view. A blocked command (Undo with nothing to undo, Publish while an edit saves) stays listed, at `opacity-40`, with its reason in words beside it at full ink — the reason is information, not a control.
- **Keys come from the reference.** A command that has a chord prints the same `kbd` chips the `?` reference does, from the same entries in `lib/shortcuts.ts`.
- **Overlay Black, Hairline, 10px, `shadow-2xl`** — the shortcut reference's dialog chrome, top-aligned so the field does not move as results change. The field is a standard input whose border is its focus indicator, like every text field.
- **The highlight is a tint, the match is a weight.** The active row takes Raised Black like every menu; matched letters go semibold in Ink. Neither is violet: nothing in the list is selected.
- **Tracks appear only once something is typed**, six per section, so an empty palette is a short menu and not a five-thousand-row scroll.
- **It opens from inside text fields.** The chord types nothing, and the library search is where a DJ's hands are. It does not open over another dialog or menu, or in the booth.

### Track Metadata Primitives (signature component)

Artwork, BPM, key, energy, waveform, and source are defined once and reused in the library, on nodes, in the timeline, and in the inspector. That single definition is what keeps a track recognisable as the same track wherever it appears.

- **EnergyDots:** the dot *count* is the signal, the hue reinforces it. Announced as "Energy 3 of 5".
- **EnergyRating:** the same five dots as a control, in the track inspector's Energy row — track metadata that only FlowGraph writes, because the DJ is its only source (Serato has no such field, so a re-import never touches it). A horizontal radio group named "Energy": one tab stop, the arrow keys step the rating, each dot sits in a 24px × target-height hit area (`--spacing-target`, so the booth step reaches it) around a 10px dot, and every filled dot takes the hue of the level, as in `EnergyDots`. A radio cannot be unchecked and "not rated" is a real state, so clearing is a separate icon button beside the group, always in the layout and disabled while there is nothing to clear. The count is also written beside it ("4 of 5", "Not rated"). The write is optimistic — the node, the library row, the waveform tint and the set's energy curve move with the click — and a refused write puts the last saved rating back and says so. It is not an undo step: history holds the plan, not the library.
- **SourceDot:** shape carries meaning — a filled disc is local, a ring is streaming, a slashed ring is missing. A null source renders **no mark**, because "no file record" is not one of the three states and the honest mark for it is nothing.
- **SpotifyMark:** a song whose only audio is on Spotify says so in a word, in place of the ring: a neutral pill with a cloud and "Spotify". Which songs Play needs Spotify for is the first thing to know before pressing Play, and a 7px ring said neither the service nor what Play would do. In the set's views the mark is read from Play's own plan (`usePlanSounds`), so where Play will pass the song over (Spotify not connected, or to be connected again) the cloud is struck through and the word is "Spotify · skipped", and the tooltip gives the reason in Play's own words. Shape and words change, never the hue: it stays neutral because the plan is fine and this is about hearing it here. While the connection is still being read the song is not called skipped. The library, the graph and a pair that is not in the set have no plan to ask, so there the mark names the service and no more. A song with a file here as well plays from the file and has no mark. Three forms, by room: the word; the cloud in the pill's outline (a set card, a library row); the cloud alone (beside the number on a narrow clip). It is the word and not Spotify's logo, which may not be drawn this small and would read as an endorsement.
- **Waveform:** SVG bars filled from the track's energy — energy's second rendering role, and the one the legend was missing. Muted where no local file exists, on one shared predicate so the library row, the node, the timeline card and the inspector cannot answer it four ways. A track whose local file has been read shows its **real shape**, in two strokes of the one hue: the peaks behind at half strength and the average power in front at full, so a drop looks heavier than a breakdown whose peaks are as high. Clips, set cards and the inspector have the file read while they are on screen and draw one bar for every 3px; library rows and graph nodes show a shape already read and never start a read (ADR-0017). Everything else shows a **placeholder**, a PRNG seeded from the track id, in the same box, so nothing moves when the real one replaces it. The one exception is a clip zoomed in on the timeline, which has a plain band until then (see Clips). The caption under the inspector's large waveform says which it is, and why where it is a placeholder, and the accessible name leads with the word **placeholder** for as long as it is one. Never "preview", "approximate" or "sample" — each claims a relationship to real audio that does not exist.

  > **Recorded drift.** A track with unknown energy falls back to Waveform Violet, and every imported track starts unrated — energy is the DJ's own 1–5 rating, given in the inspector, not something an import or an analysis pass fills in — so on a freshly imported library every waveform at rest is violet until its track is rated. The value is a committed legend entry and the fallback is honest (the lowest energy step standing in for unknown is exactly what "render absence honestly" forbids), but the effect is that violet-at-rest is common on live data while the One Voice Rule reserves violet for selection. Resolving it means choosing a non-violet resting hue, which is a palette decision this pass did not take.
- **Artwork:** five deterministic geometric treatments keyed off the track id, so a track's tile is stable across every surface and reload.

## Do's and Don'ts

### Do:

- **Do** reserve Signal Violet (`#7c5cff`) for selection and set membership. Everything else earns emphasis through border weight or an ink step.
- **Do** pair every functional hue with a second cue — a count, a shape, a dash pattern, or a written label.
- **Do** add a `ring-accent/70` outline whenever `accent-muted` fills an active control. The fill is ~1.3:1 and cannot carry state alone.
- **Do** keep radii on the three-step scale: 6px controls, 8px cards, 10px panels.
- **Do** monospace and `tabular-nums` every number a user compares against another number.
- **Do** render absence honestly — an em dash, an unfilled control, or no mark at all. Never a zero standing in for unknown.
- **Do** let panels own their overflow. The document never scrolls.
- **Do** keep alternative routes visible at reduced weight rather than hiding them.

### Don't:

- **Don't** nest shells. A panel inside a panel inside a rounded rectangle is what made the previous build read as boxed; use the `flush` variant where surfaces meet the grid.
- **Don't** round past 10px. No 16px cards, no pill-shaped containers.
- **Don't** encode any meaning by color alone — not transition type, not energy, not save state, not file availability.
- **Don't** add decorative motion. Transitions are ~120ms and touch color, opacity, and transform only. Nothing eases in on load, and nothing animates to attract attention.
- **Don't** put a shadow on anything at rest. Shadow is reserved for elements genuinely lifted off the plane.
- **Don't** introduce type above 13px inside a working surface **at the desk**. The booth is an exempt *scene* with its own ladder, not a per-component exception.
- **Don't** paint a border token as a fill. A trough takes `Meter Track`, an unfilled count step takes `Energy Empty`; a border value is an outline and is tuned against the surface behind it, not against whatever sits inside it.
- **Don't** reuse a legend hue (BPM blue, key rose, an energy step, a technique family) for decoration — it corrupts the legend everywhere at once.
- **Don't** invent a saturated fill for a selected row. Selection is a violet *tint*; a selected row must still read as a row.
