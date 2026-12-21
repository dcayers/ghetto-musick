/**
 * The Timeline view's geometry: where each track sits on the time axis.
 *
 * Pure, so the arithmetic that decides what the DJ reads as "this track starts
 * at 12:20" is tested on its own, without a DOM.
 *
 * ## The model
 *
 * A set plays end to end, and every planned mix overlaps two tracks. Track
 * `i + 1` therefore starts `overlap` seconds before track `i` ends:
 *
 *     start(0)     = 0
 *     start(i + 1) = start(i) + duration(i) − overlap(i)
 *
 * The List view and the bottom panel read the same layout through
 * `set-clock.ts`, so every surface states the same start times and total, and
 * the ruler's last tick is the total in each header.
 *
 * A card is drawn from the moment its track starts to the moment the next
 * one comes in. The mix itself belongs to the transition, whose chip is
 * centred on the overlap — the chip, not the card, is the object that says
 * "both of these are playing now".
 *
 * ## Unknown lengths
 *
 * A track with no duration still has to occupy *some* width, or the cards
 * after it would sit at a time that is simply wrong and the card itself would
 * vanish. It is laid out at an **assumed** length — the median of the set's
 * known durations, or `FALLBACK_SECONDS` when none is known — and flagged, so
 * the view can draw it as provisional and mark every time after it as
 * approximate. The assumption is never shown as the track's length.
 */

/** Seconds per bar, at the ~124 BPM the estimate is pitched at. */
export const SECONDS_PER_BAR = 1.94;

/** The stand-in length when no track in the set has a known duration. */
export const FALLBACK_SECONDS = 360;

export interface TimelineEntryInput {
  readonly durationSeconds: number | null;
  /**
   * Bars of the planned mix into the next entry. Null when there is no
   * transition, when its length is not set, or on the last entry.
   */
  readonly mixBarsToNext: number | null;
}

export interface TimelineSlot {
  /** When the track comes in, in seconds from the start of the set. */
  readonly startSeconds: number;
  /** The length laid out — the real one, or the assumed one. */
  readonly durationSeconds: number;
  /** True when `durationSeconds` is an assumption, not the track's length. */
  readonly assumed: boolean;
  /** Seconds the mix into the next track overlaps this one. 0 on the last. */
  readonly overlapSeconds: number;
  /** When the next track comes in, or this track's end on the last one. */
  readonly handoverSeconds: number;
}

export interface TimelineLayout {
  readonly slots: readonly TimelineSlot[];
  readonly totalSeconds: number;
  /** The stand-in length used for unknown durations, or null when none was needed. */
  readonly assumedSeconds: number | null;
  /**
   * The first moment the layout stops being exact: the start of the first
   * assumed-length track. Every time after it rests on the assumption. Null
   * when every length is known.
   */
  readonly approximateFrom: number | null;
}

/** The median of the known durations — robust to one 20-minute edit in the set. */
export function assumedDuration(known: readonly number[]): number {
  const sorted = known.filter((value) => value > 0).sort((a, b) => a - b);
  if (sorted.length === 0) return FALLBACK_SECONDS;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[middle]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

export function layoutTimeline(entries: readonly TimelineEntryInput[]): TimelineLayout {
  const known = entries
    .map((entry) => entry.durationSeconds)
    .filter((value): value is number => value !== null && value > 0);
  const needsAssumption = known.length < entries.length;
  const stand = needsAssumption ? assumedDuration(known) : null;

  const durations = entries.map((entry) =>
    entry.durationSeconds !== null && entry.durationSeconds > 0
      ? { seconds: entry.durationSeconds, assumed: false }
      : { seconds: stand ?? FALLBACK_SECONDS, assumed: true },
  );

  const slots: TimelineSlot[] = [];
  let start = 0;
  let approximateFrom: number | null = null;

  entries.forEach((entry, index) => {
    const own = durations[index]!;
    const next = durations[index + 1];
    if (own.assumed && approximateFrom === null) approximateFrom = start;

    // A mix cannot be longer than either track it joins: a 64-bar blend into
    // a 90-second interlude would otherwise start the interlude before the
    // track it follows. Clamped to half of the shorter one so every card
    // keeps a visible body of its own.
    const bars = next ? entry.mixBarsToNext : null;
    const overlap =
      bars === null || bars <= 0 || next === undefined
        ? 0
        : Math.min(bars * SECONDS_PER_BAR, own.seconds / 2, next.seconds / 2);

    const handover = start + own.seconds - overlap;
    slots.push({
      startSeconds: start,
      durationSeconds: own.seconds,
      assumed: own.assumed,
      overlapSeconds: overlap,
      handoverSeconds: handover,
    });
    start = handover;
  });

  return {
    slots,
    totalSeconds: Math.round(start),
    assumedSeconds: stand,
    approximateFrom,
  };
}

/* ------------------------------------------------------------- scaling -- */

/**
 * Narrowest readable scale: a five-minute track is 90px, an hour 1,080px.
 * Below it the lane scrolls sideways rather than crushing the cards.
 */
export const MIN_PX_PER_SECOND = 0.3;
/** Widest: a lone track does not become a 1,200px slab. */
export const MAX_PX_PER_SECOND = 1.5;

/**
 * Pixels per second that fit the set into `availablePx`, within the bounds
 * above. Below the floor the lane scrolls sideways instead of crushing cards.
 */
export function fitScale(totalSeconds: number, availablePx: number): number {
  if (totalSeconds <= 0 || availablePx <= 0) return MIN_PX_PER_SECOND;
  return Math.min(MAX_PX_PER_SECOND, Math.max(MIN_PX_PER_SECOND, availablePx / totalSeconds));
}

/** Gap left between two adjacent cards, so the hairlines never touch. */
export const CARD_GAP = 4;

export interface CardBox {
  readonly x: number;
  readonly width: number;
}

/**
 * A card's box: from its start to the next track's entry, minus the gap.
 *
 * Positions are rounded once, from the *time*, rather than accumulated from
 * rounded widths — accumulating would drift a long set's last card off its
 * ruler tick by a pixel per track.
 */
export function cardBox(slot: TimelineSlot, pxPerSecond: number, isLast: boolean): CardBox {
  const x = Math.round(slot.startSeconds * pxPerSecond);
  const end = Math.round(slot.handoverSeconds * pxPerSecond);
  const width = Math.max(1, end - x - (isLast ? 0 : CARD_GAP));
  return { x, width };
}

/** Centre of the mix into the next track — where its chip sits. */
export function mixCentreX(slot: TimelineSlot, pxPerSecond: number): number {
  return Math.round((slot.handoverSeconds + slot.overlapSeconds / 2) * pxPerSecond);
}

/** Total lane width for a layout at a scale. */
export function laneWidth(layout: TimelineLayout, pxPerSecond: number): number {
  return Math.round(layout.totalSeconds * pxPerSecond);
}

/* --------------------------------------------------------------- ruler -- */

/** Candidate tick steps, in seconds. A ruler reads in round minutes. */
const TICK_STEPS = [30, 60, 120, 300, 600, 900, 1200, 1800, 3600] as const;

/**
 * Ruler ticks from 0 to the total, at the smallest round step that leaves at
 * least `minSpacingPx` between labels. The total itself is always the last
 * tick, so the ruler ends where the set does — dropping the penultimate round
 * tick if it would crowd the total's label.
 */
export function rulerTicks(
  totalSeconds: number,
  pxPerSecond: number,
  minSpacingPx = 64,
): number[] {
  if (totalSeconds <= 0 || pxPerSecond <= 0) return [0];
  const step: number =
    TICK_STEPS.find((candidate) => candidate * pxPerSecond >= minSpacingPx) ?? 3_600;

  const ticks: number[] = [];
  for (let at = 0; at < totalSeconds; at += step) ticks.push(at);
  const last = ticks[ticks.length - 1]!;
  if (ticks.length > 1 && (totalSeconds - last) * pxPerSecond < minSpacingPx) ticks.pop();
  ticks.push(totalSeconds);
  return ticks;
}
