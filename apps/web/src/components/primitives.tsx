import type { ReactNode } from "react";
import {
  TECHNIQUE_COLOR,
  waveformPeaks,
  type TechniqueSpec,
  type TrackSource,
} from "../lib/workspace-data.js";

/**
 * Shared display primitives.
 *
 * Artwork, BPM, key, energy, and waveforms appear in the library, on graph
 * nodes, in the timeline, and in the inspector. §19 forbids each surface
 * rendering its own — defining them once is what keeps a track recognisable as
 * the same track wherever it appears.
 */

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

/* ------------------------------------------------------------------ text -- */

/**
 * Truncates with the full value available on hover.
 *
 * §15 asks for ellipsis truncation with tooltips. `title` is deliberate rather
 * than a custom tooltip: it needs no portal, survives inside SVG and canvas
 * chrome, and never traps focus.
 */
export function Truncate({
  children,
  className,
  title,
}: {
  children: string;
  className?: string;
  title?: string;
}) {
  return (
    <span className={cx("block truncate", className)} title={title ?? children}>
      {children}
    </span>
  );
}

/* -------------------------------------------------------------- metadata -- */

export function Bpm({
  value,
  decimals = 0,
  className,
}: {
  value: number | null;
  decimals?: number;
  className?: string;
}) {
  if (value === null) {
    return <span className="text-ink-subtle font-mono text-num tabular-nums">—</span>;
  }
  return (
    // `text-num`, not `text-body`. The value and the em dash that stands in for
    // it have to be the same role by construction: both are 12px at the desk so
    // the split never showed, but the booth ladder sizes num at 22–32px and
    // body at 20–28px, which made an unknown BPM render ~14% *larger* than the
    // digits it replaces and broke the column it sits in.
    <span
      className={cx("text-bpm font-mono text-num tabular-nums", className)}
      title={`${value.toFixed(1)} BPM`}
    >
      {value.toFixed(decimals)}
    </span>
  );
}

export function CamelotKey({ value, className }: { value: string | null; className?: string }) {
  if (!value) return <span className="text-ink-subtle font-mono text-num tabular-nums">—</span>;
  return (
    // Same role as the em dash above, for the reason given in `Bpm`.
    <span
      className={cx("text-key font-mono text-num tabular-nums", className)}
      title={`Camelot ${value}`}
    >
      {value}
    </span>
  );
}

/** Energy 1–5 mapped to the semantic scale — cool at the bottom, hot at the top. */
export function energyColor(level: number): string {
  const clamped = Math.max(1, Math.min(5, Math.round(level)));
  return `var(--color-energy-${clamped})`;
}

/**
 * Energy as filled dots.
 *
 * §17 forbids encoding meaning by colour alone, so the dot *count* is the
 * signal and the colour reinforces it; a screen reader gets "Energy 3 of 5".
 */
export function EnergyDots({
  value,
  max = 5,
  size = "var(--spacing-dot)",
}: {
  value: number | null;
  max?: number;
  // A CSS length rather than a number so the booth density step reaches the
  // dots through the token, without a prop at every call site.
  size?: string;
}) {
  const filled = value === null ? 0 : Math.max(0, Math.min(max, Math.round(value)));
  const color = filled > 0 ? energyColor(filled) : undefined;

  return (
    <span
      className="inline-flex shrink-0 items-center gap-dot-gap"
      role="img"
      aria-label={value === null ? "Energy unknown" : `Energy ${filled} of ${max}`}
    >
      {Array.from({ length: max }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          className="rounded-full"
          style={{
            width: size,
            height: size,
            // The unfilled step is the denominator in "3 of 5", so it is a
            // legend entry with its own name rather than a borrowed border.
            background: index < filled ? color : "var(--color-energy-empty)",
          }}
        />
      ))}
    </span>
  );
}

/* -------------------------------------------------------------- artwork -- */

const ARTWORK_PATTERNS = 5;

/**
 * Deterministic album-style artwork.
 *
 * Real artwork needs local files or a provider payload, and ADR-0007 keeps
 * Spotify images out of our storage. §5 asks for varied thumbnails rather than
 * plain gradient blocks, so this picks one of five geometric treatments from
 * the id — enough visual variety that a DJ recognises a track by its tile,
 * which is the actual job.
 */
export function Artwork({
  seed,
  size = "var(--spacing-artwork)",
  className,
  rounded = "card",
}: {
  seed: string;
  // A CSS length, for the same reason EnergyDots takes one.
  size?: string;
  className?: string;
  rounded?: "card" | "control";
}) {
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  const hue = hash % 360;
  const hue2 = (hue + 40 + (hash % 60)) % 360;
  const pattern = hash % ARTWORK_PATTERNS;

  const base = `oklch(0.52 0.15 ${hue})`;
  const accent = `oklch(0.72 0.16 ${hue2})`;
  const deep = `oklch(0.26 0.08 ${hue})`;

  return (
    <span
      aria-hidden="true"
      className={cx(
        // `block`, because the size below is all that sizes the artwork: a
        // span is inline by default, an inline box ignores width and height,
        // and the SVG inside then falls back to its 300px default. Without it
        // the artwork is only the right size where the parent is a flex row.
        "relative block shrink-0 overflow-hidden",
        rounded === "card" ? "rounded-md" : "rounded",
        className,
      )}
      style={{ width: size, height: size, background: deep }}
    >
      {/* The viewBox stays 40×40 and the element fills the wrapper: a CSS
          length cannot be handed to the SVG width attribute. */}
      <svg viewBox="0 0 40 40" className="block h-full w-full">
        <rect width="40" height="40" fill={deep} />
        {pattern === 0 && (
          <>
            <rect width="40" height="40" fill={base} opacity={0.9} />
            <circle cx="20" cy="20" r="11" fill="none" stroke={accent} strokeWidth="3" />
          </>
        )}
        {pattern === 1 && (
          <>
            <path d="M0 0 L40 0 L0 40 Z" fill={base} />
            <path d="M40 40 L40 8 L8 40 Z" fill={accent} opacity={0.75} />
          </>
        )}
        {pattern === 2 && (
          <>
            <rect width="40" height="40" fill={base} opacity={0.85} />
            {[8, 16, 24, 32].map((x, index) => (
              <rect
                key={x}
                x={x - 2}
                y={index % 2 === 0 ? 6 : 14}
                width="4"
                height={index % 2 === 0 ? 28 : 20}
                fill={accent}
                opacity={0.85}
              />
            ))}
          </>
        )}
        {pattern === 3 && (
          <>
            <rect width="40" height="20" fill={base} />
            <rect y="20" width="40" height="20" fill={accent} opacity={0.7} />
            <circle cx="20" cy="20" r="6" fill={deep} />
          </>
        )}
        {pattern === 4 && (
          <>
            <rect width="40" height="40" fill={base} opacity={0.8} />
            <path d="M0 30 Q10 14 20 24 T40 16 L40 40 L0 40 Z" fill={accent} opacity={0.8} />
          </>
        )}
      </svg>
    </span>
  );
}

/* ------------------------------------------------------------- waveform -- */

/**
 * The fill for a waveform, from the track's energy.
 *
 * Precedence is the whole point. `muted` wins over energy, because peaks with
 * no local file behind them must read as invented rather than measured. An
 * explicit `color` at the call site wins over both, and that is the only way
 * a waveform turns violet — selection stays the one thing violet means.
 *
 * `energy` is 1–5, matching WorkspaceTrack.energy and the five-dot control.
 * Null is not an energy: it renders the neutral resting hue, never energy-1,
 * because a lowest step standing in for unknown is what §17 forbids.
 */
export function waveformTint(energy: number | null, muted: boolean): string {
  if (muted) return "var(--color-waveform-muted)";
  if (energy === null) return "var(--color-waveform)";
  return energyColor(energy);
}

/**
 * Compact waveform preview.
 *
 * SVG rather than canvas: a library row is ~32 bars, and at that size the DOM
 * cost is below a canvas context per row.
 *
 * The peaks themselves are a PRNG seeded from the track id — there is no
 * analysis pass in the product yet — so this is aria-hidden and carries no
 * caption of its own. The row already states BPM, key and energy, and a
 * per-row disclaimer would be noise; the honest statement belongs on the
 * inspector's detail waveform, which is large enough to be mistaken for real.
 */
export function Waveform({
  trackId,
  bars = 32,
  energy = null,
  className,
  color,
  muted = false,
}: {
  trackId: string;
  bars?: number;
  energy?: number | null;
  className?: string;
  color?: string;
  muted?: boolean;
}) {
  const peaks = waveformPeaks(trackId, bars);
  const fill = color ?? waveformTint(energy, muted);

  return (
    <svg
      viewBox={`0 0 ${bars * 2} 20`}
      preserveAspectRatio="none"
      className={cx("h-4 w-full", className)}
      aria-hidden="true"
    >
      {peaks.map((peak, index) => (
        <rect
          key={index}
          x={index * 2}
          y={10 - peak * 9}
          width={1.2}
          height={Math.max(1, peak * 18)}
          rx={0.6}
          fill={fill}
          opacity={muted ? 0.62 : 0.62 + peak * 0.34}
        />
      ))}
    </svg>
  );
}

/* ------------------------------------------------------------ technique -- */

/**
 * The technique's edge styling, in miniature.
 *
 * Colour *and* dash, matching what the canvas draws, so a technique is
 * recognisable from the edge alone and survives greyscale. It lives here
 * rather than beside its first caller because the inspector's Select, the
 * timeline's transition block, and the canvas must not drift into three
 * different swatches for the same route.
 */
export function TechniqueMark({
  spec,
  width = 18,
  height = 6,
}: {
  spec: TechniqueSpec;
  width?: number;
  height?: number;
}) {
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className="shrink-0"
    >
      <line
        x1={1}
        y1={height / 2}
        x2={width - 1}
        y2={height / 2}
        strokeWidth={2}
        strokeLinecap="round"
        stroke={TECHNIQUE_COLOR[spec.family]}
        strokeDasharray={spec.dash ?? undefined}
      />
    </svg>
  );
}

/* --------------------------------------------------------------- status -- */

const SOURCE_LABEL: Record<TrackSource, string> = {
  local: "Local file available",
  streaming: "Streaming only — no local file",
  missing: "Local file missing",
};

/**
 * Local-availability indicator.
 *
 * Shape carries the meaning, not just colour (§17): a filled disc is local, a
 * ring is streaming, a slashed ring is missing.
 */
export function SourceDot({ source }: { source: TrackSource | null }) {
  // Null is "no file record", which is not one of the three states — the
  // honest mark for it is no mark.
  if (source === null) return null;
  return (
    <span
      role="img"
      aria-label={SOURCE_LABEL[source]}
      title={SOURCE_LABEL[source]}
      className={cx(
        "inline-block size-[7px] shrink-0 rounded-full border",
        source === "local" && "border-ok bg-ok",
        source === "streaming" && "border-ink-subtle bg-transparent",
        source === "missing" && "border-danger bg-danger/25",
      )}
    />
  );
}

/* --------------------------------------------------------------- layout -- */

/**
 * A workspace panel.
 *
 * `flush` drops the border and rounding for surfaces that butt directly against
 * the grid — §2 asks for fewer nested shells around the canvas, and a panel
 * inside a panel inside a rounded rectangle is exactly what made the previous
 * build read as boxed.
 */
export function Panel({
  title,
  actions,
  children,
  className,
  flush = false,
  headerId,
  wrapActions = false,
}: {
  title?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  flush?: boolean;
  headerId?: string;
  /**
   * Let the actions drop to a second row rather than squeeze the title. The
   * title keeps a 12rem basis; the actions wrap only when they and that
   * basis no longer share one line. Source order — and so tab order — is
   * unchanged.
   */
  wrapActions?: boolean;
}) {
  return (
    <section
      className={cx(
        "bg-surface flex min-h-0 min-w-0 flex-col",
        !flush && "border-border-quiet rounded-panel border",
        className,
      )}
    >
      {(title || actions) && (
        <header
          className={cx(
            "border-border-quiet flex shrink-0 items-center border-b px-3",
            wrapActions
              ? "min-h-10 flex-wrap gap-x-2 gap-y-1 py-1.5"
              : "h-10 justify-between gap-2",
          )}
        >
          <h2
            id={headerId}
            className={cx("text-ink min-w-0 text-title font-medium", wrapActions && "flex-[1_1_12rem]")}
          >
            {title}
          </h2>
          {actions && (
            <div className={cx("flex shrink-0 items-center gap-1", wrapActions && "ml-auto")}>
              {actions}
            </div>
          )}
        </header>
      )}
      {children}
    </section>
  );
}

export function EmptyState({
  title,
  hint,
  icon,
  actions,
}: {
  title: string;
  // Explicitly admits undefined: under exactOptionalPropertyTypes an optional
  // property is not the same as one that may be passed as undefined.
  hint?: string | undefined;
  icon?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
      {icon && <div className="text-ink-subtle mb-1">{icon}</div>}
      <p className="text-ink-muted text-title">{title}</p>
      {hint && <p className="text-ink-subtle max-w-[52ch] text-body leading-relaxed">{hint}</p>}
      {actions && <div className="mt-2 flex flex-wrap justify-center gap-2">{actions}</div>}
    </div>
  );
}
