import { type HTMLAttributes, type ReactNode } from "react";
import {
  Button,
  type PressEvent,
  Radio,
  RadioGroup,
  Slider,
  SliderTrack,
  SliderThumb,
  ToggleButton,
  Tooltip,
  TooltipTrigger,
} from "react-aria-components";
import { ChevronDown, Cloud, CloudOff, Star, X } from "lucide-react";
import { cx, energyColor, PeakBars, Waveform, waveformTint } from "./primitives.js";
import { spotifyWord, type SpotifyNote } from "../lib/track-source.js";
import { useWaveform } from "../lib/waveform-hook.js";
import { useWorkspace } from "../state/workspace.js";
import {
  formatDuration,
  peaksAreInvented,
  waveformLabel,
  waveformPeaks,
  type CueStatus,
  type TrackSource,
} from "../lib/workspace-data.js";

/**
 * Shared controls.
 *
 * Every panel draws from this so the surfaces stay consistent — cohesion comes
 * from repetition, and the fastest way to lose it is each panel inventing its
 * own chip, section header, and slider.
 */

/* -------------------------------------------------------------- Waveform -- */

export interface WaveformCue {
  seconds: number;
  color: string;
  label: string;
}

/**
 * Seek steps. Five seconds is a couple of bars at club tempo — enough to walk
 * onto a cue marker without hunting; thirty carries from one section of a
 * track to the next.
 */
const SEEK_STEP_SECONDS = 5;
const SEEK_PAGE_SECONDS = 30;

/** Bars of the made-up shape. The real one has as many as fit. */
const PLACEHOLDER_BARS = 128;

/**
 * Large waveform with cue markers — the inspector's centrepiece.
 *
 * Cue positions are a fraction of duration, so markers stay aligned at any
 * width without a layout pass. Where a duration and a callback exist the bed
 * is a scrub track, reachable by pointer and by key alike; without a duration
 * a position maps to no timestamp, so it is a picture instead.
 */
export function DetailWaveform({
  trackId,
  durationSeconds,
  energy = null,
  source = null,
  cues = [],
  positionSeconds,
  onSeek,
}: {
  trackId: string;
  /** Null when the running time is unknown — the scrub track is inert. */
  durationSeconds: number | null;
  energy?: number | null;
  /** Drives the dimming, exactly as it does on the node and the timeline card. */
  source?: TrackSource | null;
  cues?: WaveformCue[];
  positionSeconds?: number;
  onSeek?: (seconds: number) => void;
}) {
  const hasFile = !peaksAreInvented(source);
  // Ahead of whatever else is waiting: this is the track the DJ just opened.
  const drawn = useWaveform(trackId, hasFile, "first");
  const peaks = hasFile && drawn.state.status === "ready" ? drawn.state.peaks : null;
  const bars = peaks === null ? PLACEHOLDER_BARS : (drawn.bars ?? PLACEHOLDER_BARS);
  // Not the selection violet. The inspector's waveform is not a selection, so
  // it carries the track's own energy — energy renders as dots *and* a
  // waveform tint, and this surface was rendering only half the legend.
  //
  // `muted` was hardcoded false here, which meant the largest waveform in the
  // product painted a streaming track's invented peaks in a full-strength
  // energy hue — the one call site where that reads most like a measurement.
  const color = waveformTint(energy, !hasFile || drawn.state.status === "failed");
  // Says whether the shape is the file's. "Waveform" on its own claims it is.
  const name = waveformLabel(hasFile ? drawn.state.status : "unread", cues.length);

  const duration = durationSeconds ?? 0;
  const canSeek = onSeek !== undefined && durationSeconds !== null;
  const position = Math.min(Math.max(positionSeconds ?? 0, 0), duration);

  function seek(seconds: number) {
    if (onSeek === undefined || durationSeconds === null) return;
    onSeek(Math.max(0, Math.min(duration, seconds)));
  }

  /*
   * The scrub track is the wrapper, not the svg.
   *
   * It was an `onClick` on an `<svg role="img">` with no `tabIndex` and no key
   * handling — the one interactive element in the product a keyboard could not
   * reach, against a product requirement for full keyboard workflows. What it
   * is, is a slider, so it says so and carries the value pair a slider owes a
   * reader. A div takes focus in every engine; a focusable SVG still does not.
   */
  const scrub: HTMLAttributes<HTMLDivElement> = canSeek
    ? {
        role: "slider",
        tabIndex: 0,
        "aria-label": `Cursor position. ${name}`,
        "aria-valuemin": 0,
        "aria-valuemax": Math.round(duration),
        "aria-valuenow": Math.round(position),
        // A bare second count is read as "83"; the text says what it is.
        "aria-valuetext": `${formatDuration(position)} of ${formatDuration(duration)}`,
        onKeyDown: (event) => {
          let next: number;
          switch (event.key) {
            case "ArrowLeft":
            case "ArrowDown":
              next = position - SEEK_STEP_SECONDS;
              break;
            case "ArrowRight":
            case "ArrowUp":
              next = position + SEEK_STEP_SECONDS;
              break;
            case "PageDown":
              next = position - SEEK_PAGE_SECONDS;
              break;
            case "PageUp":
              next = position + SEEK_PAGE_SECONDS;
              break;
            case "Home":
              next = 0;
              break;
            case "End":
              next = duration;
              break;
            default:
              return;
          }
          // Otherwise the same keys scroll the inspector out from under the
          // waveform being scrubbed.
          event.preventDefault();
          seek(next);
        },
        onClick: (event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const ratio = (event.clientX - rect.left) / rect.width;
          seek(Math.max(0, Math.min(1, ratio)) * duration);
        },
      }
    : { role: "img", "aria-label": name };

  return (
    // The name and the role live here rather than on the svg, so the cue
    // markers layered over it sit inside the named object instead of beside
    // it. Every cue is also a row in the Hot Cues section below.
    <div {...scrub} className={cx("rounded-card relative", canSeek && "cursor-pointer")}>
      <svg
        ref={drawn.ref}
        viewBox={`0 0 ${bars * 2} 64`}
        preserveAspectRatio="none"
        className="bg-surface-raised rounded-card h-[72px] w-full"
        aria-hidden="true"
        data-peaks={peaks === null ? "placeholder" : "real"}
      >
        {peaks === null ? (
          waveformPeaks(trackId, bars).map((peak, index) => (
            <rect
              key={index}
              x={index * 2}
              y={32 - peak * 30}
              width={1.3}
              height={Math.max(2, peak * 60)}
              rx={0.6}
              fill={color}
              opacity={0.58 + peak * 0.38}
            />
          ))
        ) : (
          <PeakBars
            peaks={peaks}
            bars={bars}
            spanSeconds={durationSeconds}
            height={64}
            color={color}
          />
        )}
      </svg>

      {cues.map((cue) => (
        <div
          key={`${cue.label}-${cue.seconds}`}
          className="pointer-events-none absolute top-0 h-[72px] w-px"
          style={{
            left: `${(cue.seconds / Math.max(1, durationSeconds ?? 1)) * 100}%`,
            background: cue.color,
          }}
          title={cue.label}
        >
          <span
            className="absolute -top-px -left-[3px] size-[7px] rounded-sm"
            style={{ background: cue.color }}
          />
        </div>
      ))}

      {positionSeconds !== undefined && durationSeconds !== null && (
        <div
          aria-hidden="true"
          className="bg-ink pointer-events-none absolute top-0 h-[72px] w-px"
          style={{ left: `${(positionSeconds / Math.max(1, durationSeconds)) * 100}%` }}
        />
      )}
    </div>
  );
}

/** Re-exported so panels have one import site for waveforms. */
export { Waveform };

/* ------------------------------------------------------------- Sections -- */

/**
 * Collapsible inspector section.
 *
 * Open state lives in the store keyed by `id` so it survives selection changes
 * — §9 requires expansion state to be preserved, and the inspector remounts
 * per track.
 */
export function Section({
  id,
  title,
  children,
  aside,
}: {
  id: string;
  title: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  const open = useWorkspace((state) => state.openSections[id] ?? true);
  const toggleSection = useWorkspace((state) => state.toggleSection);
  const contentId = `section-${id}`;

  return (
    <section className="border-border-quiet border-b last:border-b-0">
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        <Button
          onPress={() => toggleSection(id)}
          aria-expanded={open}
          aria-controls={contentId}
          className="text-ink-muted hover:text-ink flex min-w-0 items-center gap-1.5 text-section font-medium uppercase"
        >
          <ChevronDown
            size={13}
            aria-hidden="true"
            className={cx("shrink-0 transition-transform", !open && "-rotate-90")}
          />
          {title}
        </Button>
        {/* No add control. `onAdd` / `addLabel` were left behind when the hot
            cues section stopped offering "Add hot cue" — FlowGraph has no
            endpoint that writes a marker — and nothing passed them afterwards.
            A prop no caller supplies is the same dead surface the inspector's
            `isLoading` was, and eslint flags neither. */}
        <div className="flex shrink-0 items-center gap-1.5">{aside}</div>
      </div>
      {open && (
        <div id={contentId} className="px-3 pb-3">
          {children}
        </div>
      )}
    </section>
  );
}

/** Label/value row used throughout the inspector's metadata block. */
export function Field({
  label,
  children,
  aside,
}: {
  label: string;
  children: ReactNode;
  aside?: ReactNode;
}) {
  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)] items-baseline gap-2 py-[3px]">
      <dt className="text-ink-subtle text-label">{label}</dt>
      <dd className="text-ink flex min-w-0 flex-wrap items-baseline justify-end gap-x-1.5 gap-y-1 text-right text-label">
        <span className="min-w-0 flex-1 truncate">{children}</span>
        <span className="shrink-0">{aside}</span>
      </dd>
    </div>
  );
}

/* --------------------------------------------------------------- Inputs -- */

/**
 * Rating as filled stars — a read-only mark, not a control.
 *
 * It was five `Button`s inside a `role="img"`, which is two faults at once:
 * `img` collapses its own subtree, so the buttons were unreachable by anything
 * but a pointer, and none of them wrote anywhere — FlowGraph has no endpoint
 * that stores a rating. So there is no write path here and no `onChange` to
 * pass: the mark states what it is and why it cannot be changed. Honest and
 * inert beats a control that looks like it works.
 */
export function StarRating({
  value,
  max = 5,
  label = "Rating",
  unavailableReason,
}: {
  /** Null renders an unrated control rather than a zero-star rating. */
  value: number | null;
  max?: number;
  /** Accessible name for the whole mark. */
  label?: string;
  /** Why this cannot be changed. Required, not optional — a control that
   *  silently writes nowhere is worse than one that says so. */
  unavailableReason: string;
}) {
  const filled = value ?? 0;

  return (
    <span
      role="img"
      // `value` is nullable, and the old name interpolated it unguarded: every
      // unrated track announced "null of 5 stars" — a zero standing in for
      // unknown, on the one control whose own docstring forbids it.
      aria-label={`${label}: ${value === null ? "not rated" : `${value} of ${max}`}. ${unavailableReason}`}
      title={unavailableReason}
      // One target rather than five. Five 11px stars 12px apart cannot clear
      // SC 2.5.8 at all — 24px circles around them intersect, so the spacing
      // exception is unavailable — but a single mark carrying the reason can,
      // which is why the row grows to the target height while the glyphs stay
      // at 11px.
      className="inline-flex min-h-target items-center gap-px"
    >
      {Array.from({ length: max }, (_, index) => (
        <Star
          key={index}
          size={11}
          aria-hidden="true"
          // Filled in ink, not amber. `warn` is a status hue with one referent
          // — something needs attention — and a five-star track does not. A
          // rating is a *count*, like energy: the filled-versus-hollow shape is
          // the signal and the number is in the accessible name, so it needs
          // no hue at all, and borrowing one corrupts the legend it came from.
          className={index < filled ? "fill-ink-muted text-ink-muted" : undefined}
          // The same token EnergyDots uses, and deliberately: both are counted
          // marks whose empty step is the denominator in "3 of 5", so both need
          // an unfilled shape that is visible in its own right rather than a
          // borrowed border at 1.31:1. The token is documented for counted
          // marks generally, not for energy alone — a *measured* bar has the
          // opposite requirement and takes `--color-meter-track`.
          // It is declared outside `@theme`, so it is a `var()` here exactly as
          // it is in EnergyDots.
          style={index < filled ? undefined : { color: "var(--color-energy-empty)" }}
        />
      ))}
    </span>
  );
}

export function LevelSlider({
  label,
  value,
  onChange,
  isDisabled = false,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  isDisabled?: boolean;
}) {
  return (
    <Slider
      value={value}
      onChange={onChange}
      isDisabled={isDisabled}
      minValue={0}
      maxValue={1}
      step={0.01}
      aria-label={label}
      className="flex-1"
    >
      {/* `bg-meter-track`, not a border token. This was `bg-border-strong`,
          which the retone lifted to #88889a — putting a trough *brighter* than
          the `bg-accent` fill inside it (1.25:1), so the one control that
          communicates a value by fill length stopped communicating the amount.
          A trough is a surface, and it has to stay below whatever sits in it. */}
      <SliderTrack className="bg-meter-track relative h-1 w-full rounded-full data-[disabled]:opacity-40">
        {({ state }) => (
          <>
            <div
              className="bg-accent absolute h-1 rounded-full"
              style={{ width: `${state.getThumbPercent(0) * 100}%` }}
            />
            <SliderThumb className="border-accent bg-ink top-1/2 size-3 rounded-full border" />
          </>
        )}
      </SliderTrack>
    </Slider>
  );
}

/** The steps of the energy scale, lowest first. */
const ENERGY_STEPS = [1, 2, 3, 4, 5] as const;

/**
 * What each step is called, for the names a screen reader and a tooltip read.
 *
 * Only the two ends get a word. The middle steps are positions on a scale the
 * DJ defines for their own library, and naming them would be FlowGraph's
 * opinion of their music.
 */
function energyStepLabel(step: number): string {
  if (step === 1) return "Energy 1 of 5, lowest";
  if (step === ENERGY_STEPS.length) return "Energy 5 of 5, peak";
  return `Energy ${step} of ${ENERGY_STEPS.length}`;
}

/**
 * The energy rating as a control: five dots to pick from, and a way back to
 * unrated.
 *
 * The same five dots `EnergyDots` draws everywhere else, so the control and
 * the mark it changes cannot disagree about what "3" looks like: the count is
 * the value, and every filled dot takes the colour of the level.
 *
 * A radio group, because that is what it is — one choice out of five — and it
 * brings the keyboard with it: Tab reaches the group once, the arrow keys step
 * the rating. A radio cannot be unchecked, though, and "not rated" is a real
 * state, so clearing is its own button beside the group rather than a second
 * meaning for a click on the selected dot.
 *
 * Each dot sits in a target of the full control height. The dot is the
 * picture; the target is what the pointer hits.
 */
export function EnergyRating({
  value,
  onChange,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const color = value === null ? undefined : energyColor(value);

  return (
    <span className="inline-flex items-center gap-0.5">
      <RadioGroup
        aria-label="Energy"
        orientation="horizontal"
        // An empty string is React Aria's "nothing selected". `null` would
        // make the group uncontrolled, and it would then keep showing a
        // rating the store had already put back.
        value={value === null ? "" : String(value)}
        onChange={(next) => onChange(Number(next))}
        className="inline-flex items-center"
      >
        {ENERGY_STEPS.map((step) => {
          const filled = value !== null && step <= value;
          return (
            <Radio
              key={step}
              value={String(step)}
              aria-label={energyStepLabel(step)}
              className="group rounded-control grid h-target w-6 cursor-pointer place-items-center"
            >
              <span
                aria-hidden="true"
                className={cx(
                  "size-2.5 rounded-full transition-transform group-hover:scale-125",
                  // The ring is what an unfilled dot shows on hover: there is
                  // no fill to brighten, and a dot that does not answer the
                  // pointer does not read as something to press.
                  !filled && "group-hover:ring-ink-muted group-hover:ring-1",
                )}
                style={{ background: filled ? color : "var(--color-energy-empty)" }}
              />
            </Radio>
          );
        })}
      </RadioGroup>
      {/* Always in the layout, so rating a track does not shift the dots under
          the pointer; inert while there is nothing to clear. */}
      <IconButton
        icon={X}
        size={13}
        label="Clear the energy rating"
        isDisabled={value === null}
        onPress={() => onChange(null)}
      />
    </span>
  );
}

/** Small square toggle — the S/M buttons on each stem. */
export function MiniToggle({
  label,
  description,
  isSelected,
  onChange,
  isDisabled = false,
  tone = "accent",
}: {
  label: string;
  description: string;
  isSelected: boolean;
  onChange: (value: boolean) => void;
  isDisabled?: boolean;
  tone?: "accent" | "warn";
}) {
  return (
    <Hint label={description}>
      <ToggleButton
        isSelected={isSelected}
        onChange={onChange}
        isDisabled={isDisabled}
        // The visible glyph is one letter, so the accessible name has to carry
        // the meaning — "S" tells a screen-reader user nothing.
        aria-label={description}
        className={cx(
          "border-border text-ink-subtle rounded-control grid size-5 shrink-0 place-items-center border text-meta font-medium disabled:opacity-40",
          isSelected && tone === "accent" && "border-accent bg-accent-strong text-white",
          isSelected && tone === "warn" && "border-warn bg-warn text-black",
        )}
      >
        {label}
      </ToggleButton>
    </Hint>
  );
}

/* --------------------------------------------------------------- Chrome -- */

/**
 * Hover/focus tooltip.
 *
 * React Aria's `Button` does not forward `title`, and §17 requires a tooltip
 * that *accompanies* rather than replaces the accessible name — so the label is
 * set with `aria-label` on the control and repeated visually here. RAC's
 * tooltip also appears on keyboard focus, which `title` never does.
 */
export function Hint({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TooltipTrigger delay={400} closeDelay={0}>
      {children}
      <Tooltip
        offset={6}
        className="border-border bg-surface-overlay text-ink rounded-control z-50 border px-2 py-1 text-label shadow-lg"
      >
        {label}
      </Tooltip>
    </TooltipTrigger>
  );
}

export function IconButton({
  icon: Icon,
  label,
  onPress,
  isActive,
  isDisabled,
  size = 15,
  iconClassName,
  tone = "default",
}: {
  icon: typeof Star;
  label: string;
  onPress?: (event: PressEvent) => void;
  isActive?: boolean;
  isDisabled?: boolean;
  size?: number;
  /** For glyphs that carry state in their shape — a filled star, say. */
  iconClassName?: string;
  tone?: "default" | "danger";
}) {
  return (
    <Hint label={label}>
      <Button
        {...(onPress ? { onPress } : {})}
        {...(isDisabled !== undefined ? { isDisabled } : {})}
        aria-label={label}
        {...(isActive !== undefined ? { "aria-pressed": isActive } : {})}
        className={cx(
          // The active ring is not decoration. §17 forbids signalling state by
          // hue alone, and `bg-accent-muted` is ~1.3:1 against the panel — an
          // outline that is present or absent survives greyscale.
          "rounded-control grid size-7 shrink-0 place-items-center transition-colors disabled:opacity-40",
          isActive
            ? "bg-accent-muted text-accent-text ring-accent/70 ring-1"
            : tone === "danger"
              ? "text-ink-muted hover:bg-danger/15 hover:text-danger"
              : "text-ink-muted hover:bg-surface-hover hover:text-ink",
        )}
      >
        <Icon size={size} aria-hidden="true" className={iconClassName} />
      </Button>
    </Hint>
  );
}

export type PillTone = "neutral" | "ok" | "warn" | "danger" | "accent" | "info";

export function Pill({
  children,
  tone = "neutral",
  className,
  title,
}: {
  children: ReactNode;
  tone?: PillTone;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-meta font-medium whitespace-nowrap",
        tone === "neutral" && "border-border-quiet text-ink-muted",
        tone === "ok" && "border-ok/40 text-ok",
        tone === "warn" && "border-warn/40 text-warn",
        tone === "danger" && "border-danger/40 text-danger",
        tone === "accent" && "border-accent/50 text-accent-text",
        tone === "info" && "border-info/40 text-info",
        className,
      )}
    >
      {children}
    </span>
  );
}

/**
 * Says a song's only audio is on Spotify, and whether Play will pass it over.
 *
 * The ring that used to say "streaming" was seven pixels of outline, and said
 * neither which service nor what Play would do. This is the word, with the
 * cloud the set's views already use for a song with no file here. A song Play
 * will skip has the cloud struck through and says so: the shape and the words
 * change, never the hue alone (§17), and the hue stays neutral because the
 * plan is fine and this is about hearing it here.
 *
 * The word and not Spotify's own mark: a logo this small is outside what its
 * guidelines allow, and nothing here is endorsed by Spotify.
 *
 * `form="tag"` is the same mark where there is no room for the word: the
 * cloud in the pill's outline, so it still reads as a mark on the song and
 * not as a stray glyph. `form="glyph"` is the cloud alone, for the few places
 * narrower than that.
 */
export function SpotifyMark({
  note,
  form = "word",
  isNamed = false,
}: {
  note: SpotifyNote;
  form?: "word" | "tag" | "glyph";
  /** True where what holds the mark already says the note in its own name. */
  isNamed?: boolean;
}) {
  const Icon = note.isSkipped ? CloudOff : Cloud;
  const word = spotifyWord(note);
  if (form !== "word") {
    return (
      <span
        {...(isNamed
          ? { "aria-hidden": true }
          : { role: "img", "aria-label": `${word}. ${note.sentence}` })}
        title={`${word}. ${note.sentence}`}
        data-spotify-mark={note.isSkipped ? "skipped" : "plays"}
        className={cx(
          "text-ink-muted inline-flex shrink-0 items-center",
          form === "tag" && "border-border-quiet rounded-full border px-1 py-px",
        )}
      >
        <Icon size={11} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      {...(isNamed ? { "aria-hidden": true } : {})}
      data-spotify-mark={note.isSkipped ? "skipped" : "plays"}
      className="inline-flex shrink-0"
    >
      <Pill title={note.sentence}>
        <Icon size={10} aria-hidden="true" />
        <span aria-hidden="true">{word}</span>
        <span className="sr-only">
          {word}. {note.sentence}
        </span>
      </Pill>
    </span>
  );
}

/**
 * A hot cue's origin, as a pill.
 *
 * One definition rather than one per inspector. The track inspector held it
 * privately, so the transition inspector's bound-cue row rendered a marker
 * generated from `hash(trackId)` with no mark at all — the last surface in the
 * product still asserting a Serato origin for a value nothing read.
 *
 * `placeholder` marks a demo track's generated marker and `imported` a cue the
 * Serato import read from the file's tags. The other two are the approval
 * step §9 asks for once FlowGraph suggests markers of its own, so they stay
 * rather than being collapsed away.
 */
const CUE_STATUS: Readonly<Record<CueStatus, { label: string; tone: PillTone }>> = {
  imported: { label: "Imported", tone: "neutral" },
  suggested: { label: "Suggested", tone: "info" },
  approved: { label: "Approved", tone: "ok" },
  placeholder: { label: "Placeholder", tone: "neutral" },
};

export function CueStatusPill({ status }: { status: CueStatus }) {
  const spec = CUE_STATUS[status];
  return <Pill tone={spec.tone}>{spec.label}</Pill>;
}
