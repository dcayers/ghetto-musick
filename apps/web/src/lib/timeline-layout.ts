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
 * A track is drawn for as long as it plays, on one of two deck lanes
 * (`timeline-lanes.ts`), so a planned mix is a real overlap between the tail
 * of one clip and the head of the next. The mix itself belongs to the
 * transition, whose block spans exactly that overlap (`timeline-mix.ts`).
 *
 * ## In and out points
 *
 * A set can bring a track in late or take it out early (ADR-0018). `duration`
 * above is then the stretch between the two points, not the whole song, and
 * this is the only place that works it out: every start, total, mix and
 * playhead follows from it. `playedStretch` says how odd points are read.
 *
 * ## Unknown lengths
 *
 * A track with no duration still has to occupy *some* width, or the cards
 * after it would sit at a time that is simply wrong and the card itself would
 * vanish. It is laid out at an **assumed** length — the median of the set's
 * known durations, or `FALLBACK_SECONDS` when none is known — and flagged, so
 * the view can draw it as provisional and mark every time after it as
 * approximate. The assumption is never shown as the track's length.
 *
 * An out point settles it. Where the track stops is then known, whatever is
 * left in the file after that, so nothing about it is assumed. So does opening
 * the file, to play it or to draw it: its real length is put on the track in
 * the page (`state/learned-lengths.ts`), and the layout follows from that.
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
  /**
   * Which track it is, for one the set plays in more than one place or in
   * parts. Null or absent is one that nothing else in the set is.
   */
  readonly trackId?: string | null;
  /** The whole track's length, however much of it plays. */
  readonly durationSeconds: number | null;
  /** Where in its own audio the track comes in. Null or absent is its start. */
  readonly inSeconds?: number | null;
  /** Where it goes out. Null or absent is its end. */
  readonly outSeconds?: number | null;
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
  /** How long it plays for: from its in point to its out point. */
  readonly durationSeconds: number;
  /** Where in its own audio it comes in. 0 when it has no in point. */
  readonly inSeconds: number;
  /** The whole song's length, the assumed one where it is not known. */
  readonly audioSeconds: number;
  /** True when `durationSeconds` rests on an assumed length. */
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

/** The part of a track that the set plays, in the track's own time. */
export interface PlayedStretch {
  readonly inSeconds: number;
  readonly outSeconds: number;
  /** The whole audio the stretch is part of. */
  readonly audioSeconds: number;
  /** True when where it ends is an assumption. */
  readonly assumed: boolean;
}

/**
 * What a track's in and out points come to, for a track of this length.
 *
 * The points are kept as they were set, and the song's length can change after
 * that: a file is replaced by a shorter edit, or the library learns a length
 * it did not have. So a point can end up outside the audio. An out point past
 * the end is the end. An in point that leaves nothing to play is the start:
 * the song plays whole, which shows on the timeline and can be put right
 * there, where a clip with no length could be neither seen nor taken hold of.
 *
 * With no length known, an in point is the one thing known to be inside the
 * audio, so it always counts. Half of the assumed length is still taken to
 * follow it, or a late one would leave a track that plays for no time at all.
 */
export function playedStretch(
  { durationSeconds, inSeconds, outSeconds }: Omit<TimelineEntryInput, "mixBarsToNext">,
  assumedSeconds: number,
): PlayedStretch {
  const from = Math.max(0, inSeconds ?? 0);
  if (durationSeconds !== null && durationSeconds > 0) {
    const until = Math.min(durationSeconds, outSeconds ?? durationSeconds);
    return {
      inSeconds: from < until ? from : 0,
      outSeconds: until,
      audioSeconds: durationSeconds,
      assumed: false,
    };
  }
  const isEndKnown = outSeconds !== null && outSeconds !== undefined && outSeconds > from;
  const until = isEndKnown ? outSeconds : Math.max(assumedSeconds, from + assumedSeconds / 2);
  return {
    inSeconds: from,
    outSeconds: until,
    audioSeconds: Math.max(assumedSeconds, until),
    assumed: !isEndKnown,
  };
}

/**
 * The longest a mix between two tracks can be, in seconds.
 *
 * A mix cannot be longer than either track it joins: a 64-bar blend into a
 * 90-second interlude would otherwise start the interlude before the track it
 * follows. Half of the shorter one, so every track keeps a stretch of its own
 * between the mix into it and the mix out of it. It is what plays that counts:
 * a song trimmed to a minute has a minute to mix in.
 */
export function longestOverlap(ownSeconds: number, nextSeconds: number): number {
  return Math.min(ownSeconds, nextSeconds) / 2;
}

export function layoutTimeline(entries: readonly TimelineEntryInput[]): TimelineLayout {
  // Whole lengths, not played ones: what is being guessed is how long a song
  // is, and a trim says nothing about that. Each song once, for the same
  // reason: cut in two it is still one, and says no more about the others.
  const isFirst = (entry: TimelineEntryInput, at: number): boolean =>
    entry.trackId === null ||
    entry.trackId === undefined ||
    entries.findIndex(({ trackId }) => trackId === entry.trackId) === at;
  const stand = assumedDuration(
    entries
      .filter(isFirst)
      .map((entry) => entry.durationSeconds)
      .filter((value): value is number => value !== null),
  );
  const stretches = entries.map((entry) => playedStretch(entry, stand));

  const slots: TimelineSlot[] = [];
  let start = 0;
  let approximateFrom: number | null = null;

  entries.forEach((entry, index) => {
    const own = stretches[index]!;
    const next = stretches[index + 1];
    const seconds = own.outSeconds - own.inSeconds;
    if (own.assumed && approximateFrom === null) approximateFrom = start;

    const bars = next ? entry.mixBarsToNext : null;
    const overlap =
      bars === null || bars <= 0 || next === undefined
        ? 0
        : Math.min(
            bars * secondsPerBar(entry.bpm),
            longestOverlap(seconds, next.outSeconds - next.inSeconds),
          );

    const handover = start + seconds - overlap;
    slots.push({
      startSeconds: start,
      durationSeconds: seconds,
      inSeconds: own.inSeconds,
      audioSeconds: own.audioSeconds,
      assumed: own.assumed,
      overlapSeconds: overlap,
      handoverSeconds: handover,
    });
    start = handover;
  });

  return {
    slots,
    totalSeconds: Math.round(start),
    assumedSeconds: stretches.some((stretch) => stretch.assumed) ? stand : null,
    approximateFrom,
  };
}

/** Total lane width for a layout at a scale. */
export function laneWidth(layout: TimelineLayout, pxPerSecond: number): number {
  return Math.round(layout.totalSeconds * pxPerSecond);
}

/* --------------------------------------------------------------- ruler -- */

/**
 * What there can be from one time on the ruler to the next, in seconds. It
 * reads in round minutes until it is zoomed in far enough for a mix to be
 * edited bar by bar, and in seconds once there are beats to work on.
 */
const LABEL_STEPS = [
  1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1200, 1800, 3600,
] as const;
/** The same between two times. Half a second is a beat at 120 BPM. */
const BETWEEN_STEPS = [0.5, ...LABEL_STEPS] as const;

/** From one time to the next: the widest of them, "1:02:30", with air around it. */
const LABEL_APART_PX = 64;
/**
 * What the last time needs before it. It is written back from the set's end and
 * not about it, so that it is not cut off there.
 */
const LAST_APART_PX = LABEL_APART_PX + 10;
/** The least from one tick to the next. Closer, they are a texture and not a scale. */
const TICK_APART_PX = 24;

export interface RulerTicks {
  /** Ticks with their times. */
  readonly labels: readonly number[];
  /** Ticks between those, with nothing written at them. */
  readonly between: readonly number[];
}

/**
 * The ruler's ticks from 0 to the total, at the smallest round steps there is
 * room for. The total itself is always the last with a time, so the ruler ends
 * where the set does: the round time before it is left out where the two would
 * collide.
 *
 * `within` is the stretch that is drawn, for a ruler too long to draw whole.
 * What is in it is the same whichever stretch that is.
 */
export function rulerTicks(
  totalSeconds: number,
  pxPerSecond: number,
  within: { readonly from: number; readonly to: number } = { from: 0, to: totalSeconds },
): RulerTicks {
  if (totalSeconds <= 0 || pxPerSecond <= 0) return { labels: [0], between: [] };
  const step: number =
    LABEL_STEPS.find((candidate) => candidate * pxPerSecond >= LABEL_APART_PX) ?? 3600;
  const shortest = BETWEEN_STEPS.find(
    (candidate) => step % candidate === 0 && candidate * pxPerSecond >= TICK_APART_PX,
  );
  const isIn = (seconds: number) => seconds >= within.from && seconds <= within.to;

  // Counted in whole steps, so that no error builds up along the set.
  const roundTimes = (by: number): number[] => {
    const times: number[] = [];
    const last = Math.min(within.to, totalSeconds);
    for (let at = Math.max(0, Math.ceil(within.from / by)); at * by <= last; at += 1) {
      times.push(at * by);
    }
    return times;
  };
  const hasRoom = (seconds: number) =>
    seconds === 0 || (totalSeconds - seconds) * pxPerSecond >= LAST_APART_PX;
  const labels = roundTimes(step).filter(hasRoom);
  if (isIn(totalSeconds)) labels.push(totalSeconds);
  return {
    labels,
    between:
      shortest === undefined
        ? []
        : roundTimes(shortest).filter((at) => !(at % step === 0 && hasRoom(at)) && at < totalSeconds),
  };
}
