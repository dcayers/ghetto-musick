/**
 * A mix on the timeline: where its block sits, and how its length is edited.
 *
 * Pure, like the clock it reads. The block spans the overlap between two
 * clips; dragging an edge or pressing a key changes the transition's bars, and
 * the clock turns those bars back into an overlap.
 */

import { longestOverlap, secondsPerBar, type TimelineLayout } from "./timeline-layout.js";
import type { Box } from "./timeline-lanes.js";
import type { PlaybackMedium } from "./playback/plan.js";
import { formatDuration } from "./workspace-data.js";

/** What the API accepts for a mix length (`transitionBarsSchema`). */
export const MIN_BARS = 1;
export const MAX_BARS = 128;

/**
 * The lengths a drag holds on to. Dance music is phrased in these, so they are
 * what a DJ is nearly always aiming for.
 */
export const BAR_STOPS: readonly number[] = [4, 8, 16, 32];

/* ---------------------------------------------------------------- span -- */

/** The mix between clip `position` and the one after it. */
export interface MixSpan {
  readonly position: number;
  /** When the incoming track starts. */
  readonly startSeconds: number;
  /** When the outgoing track ends. The same moment when nothing overlaps. */
  readonly endSeconds: number;
  readonly secondsPerBar: number;
  /** The most whole bars these two tracks have room for. */
  readonly longestBars: number;
}

/** One span per pair of neighbours. `bpms` are the tracks' tempos, in order. */
export function mixSpans(
  layout: TimelineLayout,
  bpms: readonly (number | null)[],
): MixSpan[] {
  return layout.slots.slice(0, -1).map((slot, position) => {
    const next = layout.slots[position + 1]!;
    const perBar = secondsPerBar(bpms[position]);
    // A hair over, so 45 seconds of room at 1.875 seconds a bar is 24 bars and
    // not 23 for a rounding error.
    const room = longestOverlap(slot.durationSeconds, next.durationSeconds) / perBar + 1e-6;
    return {
      position,
      startSeconds: slot.handoverSeconds,
      endSeconds: slot.handoverSeconds + slot.overlapSeconds,
      secondsPerBar: perBar,
      longestBars: Math.max(MIN_BARS, Math.min(MAX_BARS, Math.floor(room))),
    };
  });
}

export function mixCentre(span: MixSpan): number {
  return (span.startSeconds + span.endSeconds) / 2;
}

/* -------------------------------------------------------------- length -- */

/** How close a drag comes to a stop, in pixels, before it takes it. */
const STOP_PULL_PX = 8;

/**
 * The most of the distance to the next stop that a stop may claim, so the
 * lengths halfway between two of them can still be reached when the timeline
 * is zoomed out and a bar is less than a pixel.
 */
const STOP_REACH = 0.375;

export const clampBars = (bars: number, longest: number): number =>
  Math.max(MIN_BARS, Math.min(longest, MAX_BARS, bars));

/**
 * The length a drag means: whole bars, with 4, 8, 16 and 32 holding on harder
 * than the rest.
 */
export function snapBars(raw: number, pxPerBar: number, longest: number): number {
  let best: number | null = null;
  BAR_STOPS.forEach((stop, index) => {
    if (stop > longest) return;
    const neighbour =
      raw < stop ? (BAR_STOPS[index - 1] ?? 0) : (BAR_STOPS[index + 1] ?? stop * 2);
    const reach = Math.min(
      pxPerBar > 0 ? STOP_PULL_PX / pxPerBar : Number.POSITIVE_INFINITY,
      Math.abs(neighbour - stop) * STOP_REACH,
    );
    if (Math.abs(raw - stop) > reach) return;
    if (best === null || Math.abs(raw - stop) < Math.abs(raw - best)) best = stop;
  });
  return clampBars(best ?? Math.round(raw), longest);
}

/**
 * The whole number of bars that brings an edge nearest to something it was
 * dragged to, and whether that is exactly there. Null when the two tracks have
 * no room for a mix that reaches it.
 */
export function barsReaching(
  overlapSeconds: number,
  perBar: number,
  longest: number,
): { readonly bars: number; readonly isExact: boolean } | null {
  const raw = overlapSeconds / perBar;
  const bars = clampBars(Math.round(raw), longest);
  const off = Math.abs(bars - raw);
  // Half a bar is as far as rounding goes. Further is the clamp's doing.
  return off > 0.5 + 1e-6 ? null : { bars, isExact: off * perBar < 0.01 };
}

/**
 * The next length up or down from the keyboard: one bar, or the next stop.
 *
 * Null when there is nowhere left to go that way. A length that is not set
 * counts up from nothing, and one longer than the tracks have room for counts
 * from what is drawn, so the first press always changes something visible.
 */
export function stepBars(
  bars: number | null,
  direction: -1 | 1,
  stride: "bar" | "stop",
  longest: number,
): number | null {
  const from = Math.min(bars ?? 0, longest);
  if (direction === 1 && from >= longest) return null;
  if (direction === -1 && from <= MIN_BARS) return null;
  if (stride === "bar") return clampBars(from + direction, longest);
  // The ends count as stops, so the last press lands on them.
  const stops = [MIN_BARS, ...BAR_STOPS, 64, longest]
    .filter((stop) => stop <= longest)
    .sort((a, b) => a - b);
  return direction === 1
    ? (stops.find((stop) => stop > from) ?? null)
    : (stops.reverse().find((stop) => stop < from) ?? null);
}

/** "16 bars", and "1 bar". */
export function barCount(bars: number): string {
  return `${bars} bar${bars === 1 ? "" : "s"}`;
}

/** "16 bars ≈ 0:29": the unit a DJ plans in, and what it takes off the clock. */
export function mixLengthText(bars: number, perBar: number): string {
  return `${barCount(bars)} ≈ ${formatDuration(bars * perBar)}`;
}

/* ----------------------------------------------------------------- cut -- */

/**
 * Why Play makes a cut of a mix, or null when it blends it.
 *
 * The rule is `buildPlan`'s: a mix is a cut when both sides can be heard and
 * Spotify is playing one of them (ADR-0014). Said on the block because the
 * planned length is still true, still shown and still editable — it is only
 * not what the DJ will hear here.
 */
export function cutReason(
  from: { readonly title: string; readonly medium: PlaybackMedium | null },
  to: { readonly title: string; readonly medium: PlaybackMedium | null },
): string | null {
  if (from.medium === null || to.medium === null) return null;
  const spotify = [from, to].filter((side) => side.medium === "spotify");
  if (spotify.length === 0) return null;
  const who =
    spotify.length === 2
      ? "both tracks are played by Spotify"
      : `${spotify[0]!.title} is played by Spotify`;
  return `Plays as a cut: ${who}, which does not allow its audio to be blended`;
}

/* ------------------------------------------------------------ controls -- */

/** How much of a mix's label fits: one line, two lines, or the bar count alone. */
export type MixLabelSize = "full" | "stacked" | "compact";

export interface MixControl {
  readonly size: MixLabelSize;
  /** The press target: the whole block, or the label where that is wider. */
  readonly body: Box;
  /** Left edges of the two resize handles; null where there is no room for them. */
  readonly handles: { readonly startX: number; readonly endX: number } | null;
}

/** The narrowest label: a mark, a bar count and the menu, one above the other. */
export const COMPACT_LABEL_WIDTH = 28;
export const MIX_HANDLE_WIDTH = 14;
/** Kept clear between two mixes' controls. */
const CONTROL_GAP = 4;

/**
 * Lays out each mix's controls around its block.
 *
 * The block is drawn at exactly the overlap, and zoomed out that is a sliver:
 * sixteen bars of an hour-long set is six pixels. A sliver can be neither read
 * nor grabbed, so the label and the handles are allowed past the block's
 * edges, into the lane beside it, which holds nothing else. How far is decided
 * by the distance to the neighbouring mixes, so two of them never land on top
 * of each other, and to the ends of the lane, past which there is nowhere to
 * scroll: a first song trimmed to a few bars puts its mix right beside one.
 */
export function mixControls(
  blocks: readonly Box[],
  labels: readonly { readonly full: number; readonly stacked: number }[],
  lane: { readonly from: number; readonly to: number } = {
    from: Number.NEGATIVE_INFINITY,
    to: Number.POSITIVE_INFINITY,
  },
): MixControl[] {
  const centre = (box: Box) => box.x + box.width / 2;
  return blocks.map((block, index) => {
    const at = centre(block);
    const previous = blocks[index - 1];
    const next = blocks[index + 1];
    const room =
      Math.min(
        // The next one is centred on its own block and is as wide as this, so
        // half the distance is each one's. An end of the lane takes no share.
        previous ? at - centre(previous) : Number.POSITIVE_INFINITY,
        next ? centre(next) - at : Number.POSITIVE_INFINITY,
        (at - lane.from) * 2,
        (lane.to - at) * 2,
      ) - CONTROL_GAP;
    // Blocks never overlap, so whatever fits inside its own is always clear.
    const available = Math.max(room, block.width);
    const label = labels[index]!;
    const handles = MIX_HANDLE_WIDTH * 2;

    const size: MixLabelSize =
      label.full + handles <= available
        ? "full"
        : label.stacked + handles <= available
          ? "stacked"
          : "compact";
    const labelWidth = size === "full" ? label.full : size === "stacked" ? label.stacked : COMPACT_LABEL_WIDTH;

    // Room for the label between two handles sitting on the block's own edges.
    if (block.width >= labelWidth + handles) {
      return {
        size,
        body: block,
        handles: {
          startX: block.x - MIX_HANDLE_WIDTH / 2,
          endX: block.x + block.width - MIX_HANDLE_WIDTH / 2,
        },
      };
    }
    const left = Math.min(block.x, Math.round(at - labelWidth / 2));
    const right = Math.max(block.x + block.width, left + labelWidth);
    return {
      size,
      body: { x: left, width: right - left },
      handles:
        labelWidth + handles <= available
          ? { startX: left - MIX_HANDLE_WIDTH, endX: right }
          : null,
    };
  });
}

/** All of a mix's controls together: the label, the block and both handles. */
export function mixExtent({ body, handles }: MixControl): Box {
  if (handles === null) return body;
  const left = Math.min(body.x, handles.startX);
  return {
    x: left,
    width: Math.max(body.x + body.width, handles.endX + MIX_HANDLE_WIDTH) - left,
  };
}
