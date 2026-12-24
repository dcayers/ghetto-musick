/**
 * What an edge or a clip in hand snaps to besides the beat: the song's hot
 * cues, the cursor, the mixes over the song, where the song comes in and goes
 * out, and the other effects on it.
 *
 * Every point is in the song's own time, as effects and trims are, so it stays
 * on its music while a trim moves the clocks. Pure: what is near the pointer
 * and what wins is tested without one.
 */

import { EFFECT_LABEL, snapStep, type EffectSpan } from "./set-effects.js";
import type { EffectKind } from "./set-effects-api.js";
import type { SongCue } from "./song-cues.js";
import type { Beats, GridLine, Snap } from "./song-grid.js";

export interface SnapPoint {
  /** Seconds into the song. */
  readonly seconds: number;
  /** What is there, for beside the readout: "at cue 2", "start of the mix". */
  readonly text: string;
}

/** A point, with the song whose time it is in. */
export interface Snapped extends SnapPoint {
  readonly itemId: string;
}

const AT_CURSOR = "at the cursor";

/**
 * As a point is said when what is in hand could only come near it: a mix is
 * whole bars long, and the cursor can be between two.
 */
export function nearestBarText({ text }: SnapPoint): string {
  return `nearest bar to the ${text === AT_CURSOR ? "cursor" : text}`;
}

/** The song being worked on, as the set plays it. */
export interface SnapSong {
  readonly itemId: string;
  readonly title: string;
  /** When it comes in, on the set's clock. */
  readonly startSeconds: number;
  readonly inSeconds: number;
  readonly playedSeconds: number;
  /** Its hot cues, played or not. None while they are not known. */
  readonly cues?: readonly SongCue[];
  /** How long the mix into it lasts, and the mix out of it. Zero for none. */
  readonly mixInSeconds: number;
  readonly mixOutSeconds: number;
}

/** What there is to snap to, over the whole timeline. */
export interface SnapSource {
  /** On the set's clock. Null while it is moving, or is only the start of the set. */
  readonly cursorSeconds: number | null;
  readonly effects: readonly (EffectSpan & {
    readonly id: string;
    readonly setItemId: string;
    readonly kind: EffectKind;
  })[];
}

/* ------------------------------------------------------------- setting -- */

/** What everything on the timeline snaps to, as it is chosen in the toolbar. */
export type SnapMode = "bars" | "beats" | "off";

export interface SnapSetting {
  readonly mode: SnapMode;
  /** The last of the two that was on: what turning it on again goes back to. */
  readonly last: Exclude<SnapMode, "off">;
}

export const SNAP_MODES: readonly SnapMode[] = ["bars", "beats", "off"];

const LINE = { bars: "bar", beats: "beat" } as const;

/** As it is before anything was chosen: what the timeline has always done. */
export const DEFAULT_SNAP: SnapSetting = { mode: "beats", last: "beats" };

export const isSnapMode = (value: unknown): value is SnapMode =>
  SNAP_MODES.includes(value as SnapMode);

/** The setting with another one chosen. */
export const snapChosen = ({ last }: SnapSetting, mode: SnapMode): SnapSetting => ({
  mode,
  last: mode === "off" ? last : mode,
});

/** Off, or back on to whichever was on last. */
export const snapToggled = (setting: SnapSetting): SnapSetting =>
  snapChosen(setting, setting.mode === "off" ? setting.last : "off");

/** What is in hand snaps to. Alt does the opposite of the setting while it is held. */
export function snapFor({ mode, last }: SnapSetting, isAltHeld: boolean): Snap {
  if (mode === "off") return isAltHeld ? LINE[last] : "free";
  return isAltHeld ? "free" : LINE[mode];
}

/** What one press of an arrow key goes by. There has to be something, so off is a beat. */
export const stepLineFor = ({ mode }: SnapSetting): GridLine =>
  mode === "bars" ? "bar" : "beat";

export const SNAP_LABEL: Readonly<Record<SnapMode, string>> = {
  bars: "Bars",
  beats: "Beats",
  off: "Off",
};

/** As it is said when it changes. */
export const snapSentence = (mode: SnapMode): string =>
  mode === "off" ? "Snap off." : `Snap to ${mode}.`;

/* ------------------------------------------------------------- points -- */

/** How far a point reaches, in pixels. */
const REACH_PX = 6;
/** The narrowest beat a pointer can be asked to choose between. */
const AIMABLE_BEAT_PX = 3;
/** The share of the way to the next beat that a point may claim. */
const BEAT_SHARE = 0.75;

/**
 * How near something has to be to be taken instead of the beat.
 *
 * Zoomed in to where two beats can be told apart, it stops short of the next
 * one. Otherwise the beats either side of every effect and every mix could
 * only be reached by placing freely.
 */
export function snapReach(pxPerSecond: number, beats: Beats, atSeconds = 0): number {
  if (pxPerSecond <= 0) return 0;
  const beatPx = snapStep(beats, atSeconds) * pxPerSecond;
  const px = beatPx < AIMABLE_BEAT_PX ? REACH_PX : Math.min(REACH_PX, beatPx * BEAT_SHARE);
  return px / pxPerSecond;
}

type PlainSong = Omit<SnapSong, "mixInSeconds" | "mixOutSeconds">;

/** What a cue is said to be when something is put on it. */
export const atCueText = ({ pad }: SongCue): string => `at cue ${pad}`;

function cuePoints({ cues = [] }: PlainSong): SnapPoint[] {
  return cues.map((cue) => ({ seconds: cue.seconds, text: atCueText(cue) }));
}

function cursorPoints(song: PlainSong, cursorSeconds: number | null): SnapPoint[] {
  if (cursorSeconds === null) return [];
  return [{ seconds: song.inSeconds + cursorSeconds - song.startSeconds, text: AT_CURSOR }];
}

function effectPoints(
  song: PlainSong,
  effects: SnapSource["effects"],
  except: readonly string[],
): SnapPoint[] {
  return effects
    .filter((effect) => effect.setItemId === song.itemId && !except.includes(effect.id))
    .flatMap(({ kind, startSeconds, durationSeconds }) => [
      { seconds: startSeconds, text: `start of ${EFFECT_LABEL[kind]}` },
      { seconds: startSeconds + durationSeconds, text: `end of ${EFFECT_LABEL[kind]}` },
    ]);
}

/**
 * Everything on a song for an effect to snap to, the likeliest to be meant
 * first: two at one moment are one place, and the first gives it its name.
 * `except` is what is in hand, one effect or several, which is not somewhere to
 * put itself.
 */
export function snapPoints(
  song: SnapSong,
  { cursorSeconds, effects }: SnapSource,
  except: string | readonly string[] | null = null,
): SnapPoint[] {
  const { inSeconds, mixInSeconds, mixOutSeconds } = song;
  const outSeconds = inSeconds + song.playedSeconds;
  const mix = (startSeconds: number, length: number): SnapPoint[] =>
    length <= 0
      ? []
      : [
          { seconds: startSeconds, text: "start of the mix" },
          { seconds: startSeconds + length, text: "end of the mix" },
        ];
  return [
    ...cuePoints(song),
    ...cursorPoints(song, cursorSeconds),
    ...mix(inSeconds, mixInSeconds),
    ...mix(outSeconds - mixOutSeconds, mixOutSeconds),
    { seconds: inSeconds, text: `where ${song.title} comes in` },
    { seconds: outSeconds, text: `where ${song.title} goes out` },
    ...effectPoints(song, effects, except === null ? [] : [except].flat()),
  ];
}

/**
 * The same for an edge that moves the clocks: the end of a mix, or of the song
 * itself. The song's ends and its mixes are what such an edge changes, and
 * they go with it, so only what is laid over the music is left.
 */
export function edgeSnapPoints(
  song: PlainSong,
  { cursorSeconds, effects }: SnapSource,
): SnapPoint[] {
  return [
    ...cuePoints(song),
    ...cursorPoints(song, cursorSeconds),
    ...effectPoints(song, effects, []),
  ];
}

/**
 * The points within reach of a moment, nearest first. Ties keep their order,
 * and two within a millisecond are one: a cursor put on a cue has been to the
 * set's clock and back, and is a hair to one side of it.
 */
export function pointsNear(
  points: readonly SnapPoint[],
  seconds: number,
  reachSeconds: number,
): SnapPoint[] {
  const away = (point: SnapPoint) => Math.abs(point.seconds - seconds);
  return points
    .filter((point) => away(point) <= reachSeconds)
    .sort((a, b) => Math.round(away(a) * 1000) - Math.round(away(b) * 1000));
}

/**
 * The first of the points near one that the thing in hand can really be put
 * at. `place` puts it there, or answers null where it would not hold: past the
 * end of the song, or on top of its own other edge.
 */
export function snapTo<T>(
  points: readonly SnapPoint[],
  place: (point: SnapPoint) => T | null,
): { readonly placed: T; readonly point: SnapPoint } | null {
  for (const point of points) {
    const placed = place(point);
    if (placed !== null) return { placed, point };
  }
  return null;
}

/** A readout with what the thing in hand is snapped to after it. */
export function withSnap(readout: string, text: string | null | undefined): string {
  return text == null ? readout : `${readout} · ${text}`;
}
