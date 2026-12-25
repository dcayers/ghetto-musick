/**
 * What Play does with a set, worked out before any sound is made.
 *
 * Pure, like the clock it is built on: which track is sounding at a moment,
 * how loud, and where the player goes when nothing is. The audio side
 * (`engine.ts`) only carries out what this says.
 *
 * ## The model
 *
 * Positions are the set clock's (`set-clock.ts`), so "1:42" on the transport
 * is the same 1:42 the Timeline view's ruler shows. Each track sounds from the
 * moment it comes in until it goes out; a planned mix is the stretch where two
 * are sounding, and it is played as an equal-power crossfade across exactly
 * that overlap. A track plays from its in point to its out point (ADR-0018),
 * or from end to end without them, at its own tempo — there is no beat-matching
 * yet, so this is a way to hear the order and roughly how two tracks sit
 * together, not a rendering of the mix.
 *
 * ## Effects and techniques
 *
 * Both are heard on tracks played from a file (ADR-0016). Effects are also heard
 * on a track that Spotify plays in this tab, once the DJ has turned that on
 * (ADR-0014, amendment on effects). A technique never is.
 * The plan carries them: each entry has the effect clips laid over it, and the
 * technique of the mix out of it where that technique has a sound of its own
 * (`transition-styles.ts`). `soundAt` puts the two together. Between two files
 * a technique may hand over at the middle of the mix instead of fading.
 *
 * ## Tracks on Spotify
 *
 * A track the library knows by its Spotify id is played by the listener's own
 * Spotify, which FlowGraph only instructs (`spotify-remote.ts`, ADR-0014).
 * Spotify's developer policy forbids blending its audio with anything else,
 * its own tracks included, so a planned mix with a Spotify track on either
 * side is played as a **cut** at the middle of the mix: the outgoing track
 * stops there and the incoming one starts there, that far into itself. The
 * middle is where an equal-power crossfade has the two tracks level, so the
 * cut is the same mix with no width, and the set clock is left untouched.
 *
 * ## Tracks with no audio
 *
 * A track with neither a local file nor a Spotify id that can be used makes
 * no sound. Minutes of silence in its place would tell the DJ nothing, so the
 * player **skips** it: when nothing is sounding it jumps to the next track
 * that has audio, and says which ones it passed.
 *
 * A planned mix is still played on the side that can be heard. The track
 * before a silent one fades out across the mix, and the track after one fades
 * in across it: the fade is where the plan says the mix is, and a track that
 * ran to its last second at full level and then stopped dead read as the
 * transition being ignored.
 */

import { resolvedSetItems, setClock } from "../set-clock.js";
import {
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../workspace-data.js";
import {
  clipSounds,
  combineSettings,
  effectName,
  effectSettingsAt,
  secondsPerBeat,
  type EffectSettings,
  type PlaybackEffect,
} from "./effects.js";
import { transitionStyle, type OutgoingShape, type TransitionStyle } from "./transition-styles.js";

/** What makes a track's sound: an audio file here, or the listener's Spotify. */
export type PlaybackMedium = "file" | "spotify";

/**
 * Whether Spotify can be told to play, as far as the connection says.
 *
 *  - `unconfigured` — this install has no Spotify app, or there is nobody
 *    signed in to ask. A Spotify track is then just a streaming entry.
 *  - `checking`     — the connection has not been read yet.
 *  - `disconnected` — configured, and no account is connected.
 *  - `reconnect`    — Spotify has stopped honouring the connection.
 *  - `permission`   — connected before playback existed, so without the
 *    permission to control it.
 */
export type SpotifyAccess =
  | "ready"
  | "unconfigured"
  | "checking"
  | "disconnected"
  | "reconnect"
  | "permission";

/**
 * How long the transport is given to move on from a song that ran out before
 * the plan's end for it, before it is told again.
 *
 * It moves at once, so it is only still there because the DJ went back, and
 * then it is moved on as it was the first time. It is not told at every step:
 * a mix played round and round may have nothing in it that can be heard.
 */
export const MOVE_ON_SECONDS = 0.5;

/**
 * Who put the clock where it is.
 *
 *  - `press` — the DJ did: Play, a place on the ruler, Next, a mix to hear.
 *  - `edit`  — the set was changed under it, by the DJ or by what was found out
 *              about a song in it. There can be many of these in a row.
 *  - `set`   — it was moved, and nobody pressed Play. A song ran out, or a loop
 *              was put behind the playhead.
 *  - `clock` — it went on by itself, round a loop as well.
 *
 * What the DJ presses for is sent to Spotify at once. For all else Spotify may
 * have to be asked first, and only this tells the two apart: the place does not.
 */
export type MovedBy = "press" | "edit" | "set" | "clock";

/** The value of a track's `streamingProvider` for a Spotify track. */
const SPOTIFY = "spotify";

/**
 * Why a Spotify track is silent for the moment it takes to read the
 * connection. Named because it is the one reason that is not yet an answer:
 * what marks a song as skipped (`track-source.ts`) waits for a real one.
 */
export const SPOTIFY_CHECKING = "FlowGraph is still checking the Spotify connection";

/** Why a Spotify track is silent, by what is wrong with the connection. */
const SPOTIFY_BLOCKED: Readonly<Record<Exclude<SpotifyAccess, "ready" | "unconfigured">, string>> = {
  checking: SPOTIFY_CHECKING,
  disconnected: "Spotify is not connected",
  reconnect: "Spotify has to be connected again",
  permission: "Spotify has to be connected again to allow playback",
};

const DEMO_SILENT = "the demo has no audio files";

/** The mix out of a track, when its technique has a sound of its own. */
export interface StyledMix {
  readonly transitionId: string;
  readonly style: TransitionStyle;
  /** Where the overlap begins on the set clock, and how long it lasts. */
  readonly startSeconds: number;
  readonly seconds: number;
}

export interface PlaybackEntry {
  /** Position in the running order, which is also the layout slot. */
  readonly index: number;
  /** The occurrence of the track in the set, which is what effects sit on. */
  readonly setItemId: string;
  readonly trackId: string;
  readonly title: string;
  readonly artist: string;
  /** When the track comes in, in seconds from the start of the set. */
  readonly startSeconds: number;
  /** When it goes out — past the next one's start during a mix. */
  readonly endSeconds: number;
  /**
   * Where in its own audio it comes in. A file is played from here and the
   * Spotify app is told to start here, and everything counted in the song's
   * own time, its effects included, is counted from this much further on.
   */
  readonly inSeconds: number;
  /** The whole song's length, however much of it plays; null when the library has none. */
  readonly audioSeconds: number | null;
  /**
   * When the track starts and stops being heard. The same as its start and
   * end, except where the mix hands over at its middle: at a cut both tracks
   * give up their half, and after an echo out only the incoming one does.
   */
  readonly soundFromSeconds: number;
  readonly soundUntilSeconds: number;
  /** What plays it; null when nothing can. */
  readonly medium: PlaybackMedium | null;
  /** Seconds of fade at the start, shared with the previous track's fade out. */
  readonly fadeInSeconds: number;
  /** Seconds of fade at the end, shared with the next track's fade in. */
  readonly fadeOutSeconds: number;
  /** A beat of this track, which is what an echo is timed in. */
  readonly beatSeconds: number;
  /**
   * The effects laid over it, and those of its other half that ring into it.
   * Empty where they are not heard.
   */
  readonly effects: readonly PlaybackEffect[];
  /** Null where the mix out of it is a plain crossfade, or there is none. */
  readonly mixOut: StyledMix | null;
  /**
   * Why this track makes no sound, as a clause that follows its title and a
   * colon; null when it can be played.
   */
  readonly silentBecause: string | null;
}

export interface PlaybackPlan {
  readonly entries: readonly PlaybackEntry[];
  /** The end of the last track. */
  readonly totalSeconds: number;
  /**
   * Where the clock goes back to at the end, when this is played round and
   * round. The engine loads what is heard there before it is needed.
   */
  readonly repeatFromSeconds?: number;
  /**
   * That is a loop the DJ set on the Timeline (`loop.ts`), and not a mix heard
   * on its own. Files in it are looped on the audio clock.
   */
  readonly isRegion?: true;
  /** Effects are heard on the songs that Spotify plays, too. */
  readonly hasSpotifyEffects?: true;
}

export const EMPTY_PLAN: PlaybackPlan = { entries: [], totalSeconds: 0 };

export interface Playability {
  readonly medium: PlaybackMedium | null;
  /** Why the track makes no sound; null exactly when `medium` is not. */
  readonly silentBecause: string | null;
}

const silent = (silentBecause: string): Playability => ({ medium: null, silentBecause });

type PlayableTrack = Pick<WorkspaceTrack, "id" | "source" | "isDemo" | "streamingProvider">;

/**
 * What can play a track, or why nothing can.
 *
 * `unplayable` holds what was learned by trying: a file that has gone since
 * the import, or a format this browser will not decode.
 *
 * A file comes first. A track with both a file and a Spotify id is played
 * from the file: that is the copy the DJ will play out, and the only one that
 * can be blended.
 */
export function playability(
  track: PlayableTrack,
  unplayable: ReadonlyMap<string, string>,
  spotify: SpotifyAccess = "unconfigured",
): Playability {
  if (track.isDemo) return silent(DEMO_SILENT);
  const learned = unplayable.get(track.id);
  if (learned !== undefined) return silent(learned);
  if (track.source === "local") return { medium: "file", silentBecause: null };
  if (track.streamingProvider === SPOTIFY && spotify !== "unconfigured") {
    if (spotify === "ready") return { medium: "spotify", silentBecause: null };
    return silent(SPOTIFY_BLOCKED[spotify]);
  }
  if (track.source === "streaming") return silent("streaming only, so there is no file to play");
  if (track.source === "missing") return silent("its file is missing");
  return silent("it has no audio file");
}

/** Why a track cannot be played, or null when it can. */
export function silentReason(
  track: PlayableTrack,
  unplayable: ReadonlyMap<string, string>,
  spotify: SpotifyAccess = "unconfigured",
): string | null {
  return playability(track, unplayable, spotify).silentBecause;
}

export function buildPlan(
  set: WorkspaceSet,
  tracks: readonly WorkspaceTrack[],
  transitions: readonly WorkspaceTransition[],
  unplayable: ReadonlyMap<string, string> = new Map(),
  spotify: SpotifyAccess = "unconfigured",
  effects: readonly PlaybackEffect[] = [],
  hasSpotifyEffects = false,
): PlaybackPlan {
  const resolved = resolvedSetItems(set, tracks);
  const { slots } = setClock(set, tracks, transitions);
  const kinds = resolved.map(({ track }) => playability(track, unplayable, spotify));

  /** True when the mix between two neighbours has to be a cut. */
  const cutBetween = (a: PlaybackMedium | null, b: PlaybackMedium | null): boolean =>
    a !== null && b !== null && (a === SPOTIFY || b === SPOTIFY);

  /**
   * The mix out of an item, where its technique is more than a crossfade.
   *
   * Only between two files: a style shapes both decks, and Spotify's audio is
   * never ours to shape (ADR-0014). Beside a silent track there is nothing to
   * hand over to, so the plan's fade is played as it was.
   */
  const mixes = resolved.map(({ track }, index): StyledMix | null => {
    const next = resolved[index + 1];
    const { handoverSeconds, overlapSeconds } = slots[index]!;
    if (!next || overlapSeconds <= 0) return null;
    if (kinds[index]!.medium !== "file" || kinds[index + 1]!.medium !== "file") return null;
    const transition = transitionBetween(transitions, track.id, next.track.id);
    const style = transitionStyle(transition?.technique);
    return transition && style
      ? { transitionId: transition.id, style, startSeconds: handoverSeconds, seconds: overlapSeconds }
      : null;
  });

  const entries = resolved.map(({ item, track }, index): PlaybackEntry => {
    // The occurrence, not the track: a track played twice is two items, and an
    // effect belongs to one of them.
    const setItemId = item.id;
    const slot = slots[index]!;
    const { medium, silentBecause } = kinds[index]!;
    const start = slot.startSeconds;
    const end = start + slot.durationSeconds;
    const overlapIn = slots[index - 1]?.overlapSeconds ?? 0;
    const overlapOut = slot.overlapSeconds;
    const mixIn = mixes[index - 1]?.style ?? null;
    const mixOut = mixes[index]!;
    const cutIn =
      cutBetween(kinds[index - 1]?.medium ?? null, medium) || mixIn?.incoming === "start";
    const cutOut =
      cutBetween(medium, kinds[index + 1]?.medium ?? null) || mixOut?.style.outgoing === "stop";
    const ringsOut = mixOut?.style.outgoing === "ring";
    // Only a file is faded: its level is ours to set, and Spotify's is not.
    // The fades are the plan's whether or not the other side of the mix can
    // be heard, so a file beside a silent track still fades alone.
    const fades = medium === "file";
    const takesEffects = fades || (medium === "spotify" && hasSpotifyEffects);
    return {
      index,
      setItemId,
      trackId: track.id,
      title: track.title,
      artist: track.artist,
      startSeconds: start,
      endSeconds: end,
      inSeconds: slot.inSeconds,
      // As the layout reads it: a length of 0 is a length nobody has read.
      audioSeconds: track.durationSeconds || null,
      soundFromSeconds: cutIn ? start + overlapIn / 2 : start,
      soundUntilSeconds: cutOut ? end - overlapOut / 2 : end,
      medium,
      fadeInSeconds: fades && !cutIn ? overlapIn : 0,
      fadeOutSeconds: fades && !cutOut && !ringsOut ? overlapOut : 0,
      beatSeconds: secondsPerBeat(track.bpm),
      effects: takesEffects ? effects.filter((effect) => effect.setItemId === setItemId) : [],
      mixOut,
      silentBecause,
    };
  });

  return ringingThrough({
    entries,
    totalSeconds: entries.reduce((end, entry) => Math.max(end, entry.endSeconds), 0),
    ...(hasSpotifyEffects ? { hasSpotifyEffects } : {}),
  });
}

/**
 * The plan with every echo and reverb of a song that was split heard over all
 * of it. The halves are played as one go of the song, so what rings on when its
 * clip is over rings on past the cut, as it did before there was one, and one
 * that begins at the cut is set up before it.
 *
 * Only as far as its own half plays: what lies past the cut on the first half
 * is audio that half no longer has.
 */
function ringingThrough(plan: PlaybackPlan): PlaybackPlan {
  const heardOn = (entry: PlaybackEntry) =>
    entry.effects.flatMap((effect): PlaybackEffect[] => {
      if (effect.kind !== "echo" && effect.kind !== "reverb") return [];
      const startSeconds = Math.max(effect.startSeconds, entry.inSeconds);
      const endSeconds = Math.min(
        effect.startSeconds + effect.durationSeconds,
        songSecondsAt(entry, entry.endSeconds),
      );
      return endSeconds > startSeconds
        ? [{ ...effect, startSeconds, durationSeconds: endSeconds - startSeconds }]
        : [];
    });
  const entries = plan.entries.map((entry) => {
    const beside = runOf(plan, entry).filter((other) => other !== entry).flatMap(heardOn);
    return beside.length === 0 ? entry : { ...entry, effects: [...entry.effects, ...beside] };
  });
  return { ...plan, entries };
}

export function isAudible(entry: PlaybackEntry): boolean {
  return entry.silentBecause === null;
}

/** True when at least one track in the plan can make sound. */
export function hasAudio(plan: PlaybackPlan): boolean {
  return plan.entries.some(isAudible);
}

/**
 * Why Play cannot start, as words that follow "Play — "; null when it can.
 */
export function playBlocker(plan: PlaybackPlan): string | null {
  if (plan.entries.length === 0) return "add tracks first";
  if (hasAudio(plan)) return null;
  if (plan.entries.every((entry) => entry.silentBecause === DEMO_SILENT)) return DEMO_SILENT;
  // A set of Spotify tracks is one fix away from playing, and that fix is the
  // thing to say: "no local file" would send the DJ looking for files.
  const blocked = new Set<string>(Object.values(SPOTIFY_BLOCKED));
  const spotify = plan.entries.find(
    (entry) => entry.silentBecause !== null && blocked.has(entry.silentBecause),
  );
  if (spotify) return lowerFirst(spotify.silentBecause!);
  return "none of this set's tracks has a local file to play";
}

/**
 * What the DJ can do about a set that only the Spotify connection is
 * stopping; null when Play can start, and when nothing done here would let it.
 *
 * This is why Play stays pressable for such a set. A set with no audio at all
 * is disabled, and its name says why. A set of Spotify tracks is one step
 * from playing, and a greyed-out button cannot show a sighted DJ which step:
 * pressing it says so.
 */
export function playBlockerFix(plan: PlaybackPlan): string | null {
  const blocker = playBlocker(plan);
  if (blocker === null) return null;
  if (blocker === SPOTIFY_BLOCKED.checking) return "Press Play again in a moment.";
  return spotifyFix(blocker);
}

/** What to do about a reason that connecting Spotify would put right; null for any other. */
export function spotifyFix(reason: string): string | null {
  const connection: readonly string[] = [
    SPOTIFY_BLOCKED.disconnected,
    SPOTIFY_BLOCKED.reconnect,
    SPOTIFY_BLOCKED.permission,
  ];
  return connection.includes(reason)
    ? "Open Import from Spotify, in the library, to connect it."
    : null;
}

/** "Spotify is not connected" reads as a clause after "Play — " either way. */
function lowerFirst(text: string): string {
  return text.startsWith("Spotify") || text.startsWith("FlowGraph") ? text : text.toLowerCase();
}

/**
 * Said once when Play starts, when the set has a mix that will be a cut.
 *
 * Without it a DJ who planned a 16-bar blend and hears a cut takes it for the
 * transition being ignored. A cut between two files is one the DJ asked for,
 * so it is not mentioned.
 */
export function cutNotice(plan: PlaybackPlan): string | null {
  const cuts = plan.entries.some((entry, index) => {
    const next = plan.entries[index + 1];
    return (
      next !== undefined &&
      (entry.medium === SPOTIFY || next.medium === SPOTIFY) &&
      entry.soundUntilSeconds < entry.endSeconds &&
      next.soundFromSeconds > next.startSeconds
    );
  });
  return cuts
    ? "Mixes with a Spotify track play as a cut: Spotify does not allow its audio to be blended."
    : null;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * A track's level at a moment, 0 to 1.
 *
 * Equal-power: the two sides of a mix are `sin` and `cos` of the same angle,
 * so their powers sum to one and the middle of a blend does not dip the way a
 * straight-line fade does.
 */
export function gainAt(entry: PlaybackEntry, positionSeconds: number): number {
  let gain = 1;
  if (entry.fadeInSeconds > 0) {
    const progress = (positionSeconds - entry.startSeconds) / entry.fadeInSeconds;
    if (progress < 1) gain *= Math.sin((clamp01(progress) * Math.PI) / 2);
  }
  if (entry.fadeOutSeconds > 0) {
    const remaining = (entry.endSeconds - positionSeconds) / entry.fadeOutSeconds;
    if (remaining < 1) gain *= Math.sin((clamp01(remaining) * Math.PI) / 2);
  }
  return gain;
}

/** What the technique of the mix out of a track is doing to it, if anything. */
function shapeAt(entry: PlaybackEntry, positionSeconds: number): OutgoingShape | null {
  const mix = entry.mixOut;
  if (mix === null || mix.style.shape === null || positionSeconds < mix.startSeconds) return null;
  return mix.style.shape({
    secondsIn: positionSeconds - mix.startSeconds,
    mixSeconds: mix.seconds,
    beatSeconds: entry.beatSeconds,
  });
}

/**
 * Where in its own audio a track is, at a moment on the set's clock.
 *
 * The one place the two are turned into each other, so a file, the Spotify app
 * and the effects laid over a song all agree about where in it they are.
 */
export function songSecondsAt(entry: PlaybackEntry, positionSeconds: number): number {
  return entry.inSeconds + positionSeconds - entry.startSeconds;
}

/** Where every control of the deck playing a track stands at a moment. */
export interface TrackSound {
  /** Seconds into the track's own audio. */
  readonly offsetSeconds: number;
  /** The fader, after everything else: `gainAt`. */
  readonly level: number;
  /** Playback speed: 1 is the track's own. */
  readonly rate: number;
  /** The track's effects and the technique's, together. */
  readonly effects: EffectSettings;
}

/**
 * What a track sounds like at a moment of the set: its place, its fader, its
 * speed, and everything laid over it.
 *
 * All of it from the clock, and nothing remembered between two calls, so a
 * seek into the middle of a clip gives what playing up to it would have.
 */
export function soundAt(entry: PlaybackEntry, positionSeconds: number): TrackSound {
  const shape = shapeAt(entry, positionSeconds);
  const offsetSeconds = songSecondsAt(entry, positionSeconds) - (shape?.lagSeconds ?? 0);
  const laidOver = effectSettingsAt(entry.effects, offsetSeconds, entry.beatSeconds);
  return {
    offsetSeconds,
    level: gainAt(entry, positionSeconds),
    rate: shape?.rate ?? 1,
    effects: shape === null ? laidOver : combineSettings([laidOver, shape.effects]),
  };
}

export interface Sounding {
  readonly entry: PlaybackEntry;
  /** Seconds into the track's own audio. */
  readonly offsetSeconds: number;
  readonly gain: number;
}

/** The audible tracks sounding at a moment, in running order. */
export function soundingAt(plan: PlaybackPlan, positionSeconds: number): Sounding[] {
  return plan.entries
    .filter(
      (entry) =>
        isAudible(entry) &&
        positionSeconds >= entry.soundFromSeconds &&
        positionSeconds < entry.soundUntilSeconds,
    )
    .map((entry) => ({
      entry,
      offsetSeconds: songSecondsAt(entry, positionSeconds),
      gain: gainAt(entry, positionSeconds),
    }));
}

/* ------------------------------------------------------- carrying on -- */

/** Two times closer than this are the same one: points are kept to the millisecond. */
const SAME_SECONDS = 0.0015;

/**
 * Whether a track comes in exactly where the one before it in the set went
 * out, in the same song: the two halves of one that was split. What plays it
 * then has nothing to do at that point, and must not be told to start it.
 *
 * Only where nothing happens between them. A mix there is one that has to be
 * played, and a song that jumps to another place in itself has to be sent there.
 */
function carriesOn(before: PlaybackEntry | undefined, entry: PlaybackEntry): boolean {
  return (
    before !== undefined &&
    before.medium !== null &&
    before.medium === entry.medium &&
    before.trackId === entry.trackId &&
    before.soundUntilSeconds === before.endSeconds &&
    entry.soundFromSeconds === entry.startSeconds &&
    Math.abs(entry.startSeconds - before.endSeconds) < SAME_SECONDS &&
    Math.abs(songSecondsAt(before, before.endSeconds) - entry.inSeconds) < SAME_SECONDS
  );
}

/** The entries that are one go of a song, first to last. Nearly always just the one. */
export function runOf(plan: PlaybackPlan, entry: PlaybackEntry): readonly PlaybackEntry[] {
  const { entries } = plan;
  const at = entries.indexOf(entry);
  if (at === -1) return [entry];
  let [first, last] = [at, at];
  while (carriesOn(entries[first - 1], entries[first]!)) first -= 1;
  while (last + 1 < entries.length && carriesOn(entries[last], entries[last + 1]!)) last += 1;
  return entries.slice(first, last + 1);
}

/**
 * What one go of a song is known by, to whatever plays it: the track, and
 * which time it is that the set plays it.
 *
 * Not its place in the set. That changes when a song before it is split, and
 * what is playing would be stopped and started again for it.
 */
export function goOf(plan: PlaybackPlan, entry: PlaybackEntry): string {
  const [first] = runOf(plan, entry);
  let time = 0;
  for (const [at, other] of plan.entries.entries()) {
    if (other === first) break;
    if (other.trackId === entry.trackId && !carriesOn(plan.entries[at - 1], other)) time += 1;
  }
  return `${time}:${entry.trackId}`;
}

/** The first audible track that starts being heard at or after a moment. */
export function nextAudible(plan: PlaybackPlan, positionSeconds: number): PlaybackEntry | null {
  return (
    plan.entries.find(
      (entry) => isAudible(entry) && entry.soundFromSeconds >= positionSeconds,
    ) ?? null
  );
}

/**
 * As `nextAudible`, over the tracks one medium has to be told to play: not
 * one that carries on from the one before it.
 */
export function nextThrough(
  plan: PlaybackPlan,
  positionSeconds: number,
  medium: PlaybackMedium,
): PlaybackEntry | null {
  return (
    plan.entries.find(
      (entry, at) =>
        entry.medium === medium &&
        entry.soundFromSeconds >= positionSeconds &&
        !carriesOn(plan.entries[at - 1], entry),
    ) ?? null
  );
}

/**
 * How long there is something to hear between two moments, which is how long
 * it takes to get from one to the other: the player jumps over the rest.
 */
export function heardSeconds(plan: PlaybackPlan, from: number, until: number): number {
  let at = from;
  let heard = 0;
  for (const entry of plan.entries) {
    if (!isAudible(entry)) continue;
    const start = Math.max(at, entry.soundFromSeconds);
    const end = Math.min(until, entry.soundUntilSeconds);
    if (end <= start) continue;
    heard += end - start;
    at = end;
  }
  return heard;
}

/**
 * Where a place in one plan is in another plan of the same set, when what
 * changed is how long a song turned out to be.
 *
 * It stays in its song, the same way into it. A place the song turned out not
 * to have keeps its distance from the song's end instead: it was put there for
 * the mix, which is counted from the end.
 *
 * Its song is the one that is heard there. Where a mix is played as a cut, the
 * next one has come in on the set's clock before anything of it is heard.
 */
export function samePlace(before: PlaybackPlan, after: PlaybackPlan, seconds: number): number {
  const was =
    soundingAt(before, seconds).at(-1)?.entry ??
    before.entries.findLast((entry) => entry.startSeconds <= seconds);
  const is = after.entries.find((entry) => entry.setItemId === was?.setItemId);
  if (was === undefined || is === undefined) return seconds;
  // Past the end of the set, where a cursor is kept for an edit to be undone.
  if (seconds > was.endSeconds) return seconds + is.endSeconds - was.endSeconds;
  // How far the song's own 0:00 has moved.
  const moved = is.startSeconds - is.inSeconds - (was.startSeconds - was.inSeconds);
  const place = seconds + moved;
  const kept = place <= is.endSeconds ? place : is.endSeconds - (was.endSeconds - seconds);
  return Math.max(is.startSeconds, kept);
}

/** The effects and the technique that can be heard at a moment. */
export interface SoundingNow {
  /** Ids of the effect clips under the playhead, in running order. */
  readonly effectIds: readonly string[];
  /** The transition whose technique is sounding, when it has its own sound. */
  readonly transitionId: string | null;
  /** What to call them, for the transport strip: "Echo", "Filter sweep". */
  readonly names: readonly string[];
}

export const NOTHING_SOUNDING: SoundingNow = { effectIds: [], transitionId: null, names: [] };

/**
 * True for an effect that takes the Web Audio of this page: all but a change of
 * level. What Spotify plays has that of another window, or it is not in the plan.
 */
function takesGraph(effect: PlaybackEffect, entry: PlaybackEntry): boolean {
  return effect.kind !== "gain" && entry.medium !== "spotify";
}

/**
 * Names what is being done to the sound at a moment.
 *
 * `processed` is false in a browser without Web Audio, and what cannot be
 * heard there is left out: the strip must not name an echo nobody can hear.
 */
export function soundingNow(
  plan: PlaybackPlan,
  positionSeconds: number,
  processed: boolean,
): SoundingNow {
  const effectIds: string[] = [];
  const names: string[] = [];
  let transitionId: string | null = null;
  for (const { entry } of soundingAt(plan, positionSeconds)) {
    const mix = entry.mixOut;
    const { offsetSeconds } = soundAt(entry, positionSeconds);
    for (const effect of entry.effects) {
      if (!clipSounds(effect, offsetSeconds) || (takesGraph(effect, entry) && !processed)) continue;
      effectIds.push(effect.id);
      names.push(effectName(effect));
    }
    if (
      mix !== null &&
      (processed || !mix.style.needsGraph) &&
      mix.style.sounds({
        secondsIn: positionSeconds - mix.startSeconds,
        mixSeconds: mix.seconds,
        beatSeconds: entry.beatSeconds,
      })
    ) {
      transitionId = mix.transitionId;
      names.push(mix.style.name);
    }
  }
  return effectIds.length === 0 && transitionId === null
    ? NOTHING_SOUNDING
    : { effectIds, transitionId, names: [...new Set(names)] };
}

/** True when some of the set can only be heard through Web Audio. */
export function needsProcessing(plan: PlaybackPlan): boolean {
  return plan.entries.some(
    (entry) =>
      entry.effects.some((effect) => takesGraph(effect, entry)) ||
      entry.mixOut?.style.needsGraph === true,
  );
}

export interface Settled {
  /** Where the player is after skipping; null when there is nothing left to play. */
  readonly positionSeconds: number | null;
  /** The silent tracks passed over on the way, in running order. */
  readonly skipped: readonly PlaybackEntry[];
}

/**
 * Moves a position to where there is something to hear.
 *
 * A position where an audible track is sounding stays put. Otherwise it jumps
 * to the next audible track's start; with none left the set is over. `skipped`
 * is every silent track that comes in between the two, which is what the
 * player announces — a jump with no explanation reads as a fault.
 */
export function settle(plan: PlaybackPlan, positionSeconds: number): Settled {
  if (soundingAt(plan, positionSeconds).length > 0) {
    return { positionSeconds, skipped: [] };
  }
  const next = nextAudible(plan, positionSeconds);
  const until = next ? next.soundFromSeconds : Number.POSITIVE_INFINITY;
  const skipped = plan.entries.filter(
    (entry) =>
      !isAudible(entry) &&
      entry.index < (next ? next.index : plan.entries.length) &&
      // Came in before the jump's target and has not wholly passed already.
      entry.startSeconds < until &&
      entry.endSeconds > positionSeconds,
  );
  return { positionSeconds: next ? next.soundFromSeconds : null, skipped };
}

/** How far into a track "previous" still means "this track's start". */
export const RESTART_WINDOW_SECONDS = 3;

/**
 * Where the previous and next buttons go, over audible tracks only.
 *
 * Next is the following audible track's start, or null at the last one.
 * Previous is the start of the track playing now — or of the one before it
 * when this one has only just begun, as every player's back button works.
 */
export function stepTarget(
  plan: PlaybackPlan,
  positionSeconds: number,
  direction: -1 | 1,
): number | null {
  // Where a track starts being heard, which at a cut is past where it comes
  // in: "next" should land on the next track, not on the last of this one.
  const audible = plan.entries.filter(isAudible);
  if (direction === 1) {
    return (
      audible.find((entry) => entry.soundFromSeconds > positionSeconds)?.soundFromSeconds ?? null
    );
  }
  const started = audible.filter((entry) => entry.soundFromSeconds <= positionSeconds);
  const current = started[started.length - 1];
  if (!current) return audible[0]?.soundFromSeconds ?? null;
  if (
    positionSeconds - current.soundFromSeconds > RESTART_WINDOW_SECONDS ||
    started.length === 1
  ) {
    return current.soundFromSeconds;
  }
  return started[started.length - 2]!.soundFromSeconds;
}

export interface ComingSkips {
  /** The silent tracks that follow what is sounding now, in running order. */
  readonly skipped: readonly PlaybackEntry[];
  /** True when nothing audible follows them, so skipping them ends the set. */
  readonly endsSet: boolean;
}

/**
 * What the player will pass over once the track sounding now has finished.
 *
 * Known from the first second, and said then: a DJ who learns that the next
 * track has no audio only when the music stops takes the stop for a fault.
 * Empty while nothing is sounding, and when the next track can be played.
 */
export function comingSkips(plan: PlaybackPlan, positionSeconds: number): ComingSkips {
  const sounding = soundingAt(plan, positionSeconds);
  const last = sounding[sounding.length - 1];
  if (!last) return { skipped: [], endsSet: false };
  const next = plan.entries.find((entry) => entry.index > last.entry.index && isAudible(entry));
  const skipped = plan.entries.filter(
    (entry) => entry.index > last.entry.index && entry.index < (next ? next.index : plan.entries.length),
  );
  return { skipped, endsSet: skipped.length > 0 && next === undefined };
}

/** One sentence for the tracks about to be passed over, or null when there are none. */
export function comingSkipsMessage(coming: ComingSkips): string | null {
  const { skipped } = coming;
  if (skipped.length === 0) return null;
  if (skipped.length === 1) {
    const [only] = skipped;
    return `Will skip ${only!.title}: ${only!.silentBecause}.`;
  }
  return `Will skip ${skipped.length} tracks with no audio to play.`;
}

/** One sentence for the tracks a jump passed over, or null when there were none. */
export function skippedMessage(skipped: readonly PlaybackEntry[]): string | null {
  if (skipped.length === 0) return null;
  if (skipped.length === 1) {
    const [only] = skipped;
    return `Skipped ${only!.title}: ${only!.silentBecause}.`;
  }
  return `Skipped ${skipped.length} tracks with no audio to play.`;
}
