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
 * A track is drawn for its whole length, on one of two deck lanes
 * (`timeline-lanes.ts`), so a planned mix is a real overlap between the tail
 * of one clip and the head of the next. The mix itself belongs to the
 * transition, whose block spans exactly that overlap (`timeline-mix.ts`).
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

/**
 * Seconds per bar when the outgoing track's tempo is not known, pitched at
 * ~124 BPM.
 */
export const SECONDS_PER_BAR = 1.94;

/**
 * How long one 4/4 bar lasts at a tempo.
 *
 * Every mix length in the product comes through here: the transition
 * inspector's "≈ 0:29", the overlap on the timeline, and the set's total. They
 * used to be worked out twice, the inspector from the track's tempo and the
 * clock from the fixed estimate above, so a 16-bar mix out of a 134 BPM track
 * read 0:29 in one place and took 0:31 off the set in another.
 *
 * A mix is counted at the tempo of the track it mixes out of. The estimate
 * stands in only when that tempo is unknown.
 */
export function secondsPerBar(bpm: number | null | undefined): number {
  return bpm !== null && bpm !== undefined && bpm > 0 ? (4 * 60) / bpm : SECONDS_PER_BAR;
}

/** The stand-in length when no track in the set has a known duration. */
export const FALLBACK_SECONDS = 360;

export interface TimelineEntryInput {
  readonly durationSeconds: number | null;
  /**
   * The track's tempo, which sets how long a bar of the mix out of it lasts.
   * Null or absent when unknown; the mix is then counted at the estimate.
   */
  readonly bpm?: number | null;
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

/**
 * The longest a mix between two tracks can be, in seconds.
 *
 * A mix cannot be longer than either track it joins: a 64-bar blend into a
 * 90-second interlude would otherwise start the interlude before the track it
 * follows. Half of the shorter one, so every track keeps a stretch of its own
 * between the mix into it and the mix out of it.
 */
export function longestOverlap(ownSeconds: number, nextSeconds: number): number {
  return Math.min(ownSeconds, nextSeconds) / 2;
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

    const bars = next ? entry.mixBarsToNext : null;
    const overlap =
      bars === null || bars <= 0 || next === undefined
        ? 0
        : Math.min(bars * secondsPerBar(entry.bpm), longestOverlap(own.seconds, next.seconds));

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

/** Total lane width for a layout at a scale. */
export function laneWidth(layout: TimelineLayout, pxPerSecond: number): number {
  return Math.round(layout.totalSeconds * pxPerSecond);
}

/* --------------------------------------------------------------- ruler -- */

/**
 * Candidate tick steps, in seconds. A ruler reads in round minutes until it is
 * zoomed in far enough for a mix to be edited bar by bar.
 */
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600] as const;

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
