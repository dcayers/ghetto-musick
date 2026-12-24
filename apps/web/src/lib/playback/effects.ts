/**
 * What the effects laid over a song are doing at any second of it.
 *
 * Pure arithmetic, no audio. `audio-graph.ts` owns the nodes and pushes what
 * is worked out here into them, so "the filter is at 632 Hz halfway through
 * the clip" is tested without a browser, and a seek into the middle of a clip
 * is the same calculation as playing up to it.
 *
 * Positions are the song's own: seconds from the start of its audio. An
 * effect stays on the same bar of the music wherever the song sits in the set.
 */

/** Everything the player needs to know about one effect clip on a set item. */
interface EffectClip {
  /** What the player reports as sounding, so a view can light the clip up. */
  readonly id: string;
  /** The occurrence of the song it is laid over. */
  readonly setItemId: string;
  /** Seconds from the start of the song's audio, not of the set. */
  readonly startSeconds: number;
  readonly durationSeconds: number;
}

/** 0 lets everything through and 1 nothing. Moves in a straight line. */
export interface FilterParams {
  readonly mode: "highpass" | "lowpass";
  readonly from: number;
  readonly to: number;
}

export interface EchoParams {
  /** The time between repeats, as a fraction of a beat at the song's tempo. */
  readonly beats: number;
  /** How loud each repeat is beside the one before, 0 to 0.9. */
  readonly feedback: number;
  readonly mix: number;
}

export interface ReverbParams {
  readonly mix: number;
  readonly decaySeconds: number;
}

/** -26 dB is a kill: the band is silent, not merely quiet. */
export interface EqParams {
  readonly lowDb: number;
  readonly midDb: number;
  readonly highDb: number;
}

/** A multiple of the song's level. Moves in a straight line. */
export interface GainParams {
  readonly from: number;
  readonly to: number;
}

/**
 * One effect clip, as Play takes it (`setSetEffects` in `state/playback.ts`).
 *
 * The API's shape without the fields the player has no use for, so an effect
 * as the API sends it can be passed in unchanged.
 */
export type PlaybackEffect =
  | (EffectClip & { readonly kind: "filter"; readonly params: FilterParams })
  | (EffectClip & { readonly kind: "echo"; readonly params: EchoParams })
  | (EffectClip & { readonly kind: "reverb"; readonly params: ReverbParams })
  | (EffectClip & { readonly kind: "eq"; readonly params: EqParams })
  | (EffectClip & { readonly kind: "gain"; readonly params: GainParams });

/**
 * One echo. The song is sent into it while `send` is 1; at 0 nothing more
 * goes in and what is already going round rings on.
 */
export interface EchoSettings {
  readonly id: string;
  readonly send: number;
  readonly delaySeconds: number;
  readonly feedback: number;
  readonly wet: number;
}

/** One reverb, sent to in the same way. */
export interface ReverbSettings {
  readonly id: string;
  readonly send: number;
  readonly decaySeconds: number;
  readonly wet: number;
}

export interface EqBand {
  readonly db: number;
  /** Silence the band outright, which no amount of a shelf's gain does. */
  readonly killed: boolean;
}

/** Where every control on one deck stands at one moment. */
export interface EffectSettings {
  /**
   * The song's own level, before anything else. Turning this down does not
   * cut an echo short: it stops feeding it, as closing the channel fader does
   * on a mixer whose echo comes after the fader.
   */
  readonly gain: number;
  /** Filter cutoffs in hertz; null while that filter is out of the way. */
  readonly highpassHz: number | null;
  readonly lowpassHz: number | null;
  readonly low: EqBand;
  readonly mid: EqBand;
  readonly high: EqBand;
  readonly echoes: readonly EchoSettings[];
  readonly reverbs: readonly ReverbSettings[];
}

const FLAT: EqBand = { db: 0, killed: false };

/** A deck with nothing done to it. */
export const NO_EFFECTS: EffectSettings = {
  gain: 1,
  highpassHz: null,
  lowpassHz: null,
  low: FLAT,
  mid: FLAT,
  high: FLAT,
  echoes: [],
  reverbs: [],
};

/** Half a second a beat, 120 BPM, for a song whose tempo is not known. */
export const UNKNOWN_BEAT_SECONDS = 0.5;

export function secondsPerBeat(bpm: number | null | undefined): number {
  return bpm !== null && bpm !== undefined && bpm > 0 ? 60 / bpm : UNKNOWN_BEAT_SECONDS;
}

/** The bottom and top of hearing, which a filter's sweep runs between. */
export const FILTER_LOW_HZ = 20;
export const FILTER_HIGH_HZ = 20_000;
/** Above any rate a browser plays at, so a filter set to it is shut. */
export const FILTER_SHUT_HZ = 96_000;

/**
 * The cutoff an amount means.
 *
 * Exponential, because pitch is: every tenth of the knob moves the cutoff by
 * the same musical interval (an octave, near enough). On a straight hertz
 * scale the first tenth of a high-pass would take out all of the bass and
 * most of the voice, and the other nine would do almost nothing.
 *
 * An amount of 1 lets nothing through. For a high-pass that takes a cutoff
 * past the top of hearing, not at it, or the hiss would still leak.
 */
export function filterHz(mode: FilterParams["mode"], amount: number): number {
  const closed = Math.min(1, Math.max(0, amount));
  const octaves = FILTER_HIGH_HZ / FILTER_LOW_HZ;
  if (mode === "lowpass") return FILTER_HIGH_HZ / octaves ** closed;
  return closed === 1 ? FILTER_SHUT_HZ : FILTER_LOW_HZ * octaves ** closed;
}

/** At and below this an EQ band is silent. The contract's lowest value. */
export const EQ_KILL_DB = -26;

/** How quiet a tail has to be before it counts as gone: a thousandth, -60 dB. */
const TAIL_FLOOR = 1e-3;

/** How long an echo rings after the last sound went into it. */
export function echoTailSeconds(delaySeconds: number, feedback: number): number {
  const repeats = feedback > 0 ? Math.log(TAIL_FLOOR) / Math.log(Math.min(feedback, 0.99)) : 0;
  return delaySeconds * (1 + repeats);
}

/**
 * How early an echo or reverb is set up before its clip begins, with nothing
 * sent into it yet. A long reverb takes the browser a moment to prepare, and
 * a clip that is due now is too late to start.
 */
export const EFFECT_LEAD_SECONDS = 2;

/** True while the clip itself is under the playhead; its tail does not count. */
export function clipSounds(
  effect: Pick<PlaybackEffect, "startSeconds" | "durationSeconds">,
  songSeconds: number,
): boolean {
  return (
    songSeconds >= effect.startSeconds &&
    songSeconds < effect.startSeconds + effect.durationSeconds
  );
}

/** Where a straight line from `from` to `to` across the clip has got to. */
function along(
  effect: Pick<PlaybackEffect, "startSeconds" | "durationSeconds">,
  { from, to }: { readonly from: number; readonly to: number },
  songSeconds: number,
): number {
  const progress =
    effect.durationSeconds > 0
      ? Math.min(1, Math.max(0, (songSeconds - effect.startSeconds) / effect.durationSeconds))
      : 1;
  return from + (to - from) * progress;
}

function band(db: number): EqBand {
  return { db: Math.max(EQ_KILL_DB, db), killed: db <= EQ_KILL_DB };
}

/** What one effect is doing, or null when it is doing nothing yet or any more. */
function settingsOf(
  effect: PlaybackEffect,
  songSeconds: number,
  beatSeconds: number,
): Partial<EffectSettings> | null {
  const sounds = clipSounds(effect, songSeconds);

  if (effect.kind === "echo" || effect.kind === "reverb") {
    const { id } = effect;
    const send = sounds ? 1 : 0;
    const delaySeconds = effect.kind === "echo" ? effect.params.beats * beatSeconds : 0;
    const tail =
      effect.kind === "echo"
        ? echoTailSeconds(delaySeconds, effect.params.feedback)
        : effect.params.decaySeconds;
    const end = effect.startSeconds + effect.durationSeconds + tail;
    if (songSeconds < effect.startSeconds - EFFECT_LEAD_SECONDS || songSeconds >= end) return null;
    return effect.kind === "echo"
      ? {
          echoes: [
            { id, send, delaySeconds, feedback: effect.params.feedback, wet: effect.params.mix },
          ],
        }
      : { reverbs: [{ id, send, decaySeconds: effect.params.decaySeconds, wet: effect.params.mix }] };
  }

  if (!sounds) return null;
  switch (effect.kind) {
    case "filter": {
      const { params } = effect;
      const hz = filterHz(params.mode, along(effect, params, songSeconds));
      return params.mode === "highpass" ? { highpassHz: hz } : { lowpassHz: hz };
    }
    case "eq":
      return {
        low: band(effect.params.lowDb),
        mid: band(effect.params.midDb),
        high: band(effect.params.highDb),
      };
    case "gain":
      return { gain: along(effect, effect.params, songSeconds) };
  }
}

function bothBands(a: EqBand, b: EqBand | undefined): EqBand {
  return b === undefined ? a : { db: a.db + b.db, killed: a.killed || b.killed };
}

/**
 * Several things done to one song at once, as one set of controls.
 *
 * Each combination is what the two would do one after the other. Levels
 * multiply and EQ decibels add. Of two high-passes the higher cutoff wins,
 * since the lower one is asked to remove what has already gone. Echoes and
 * reverbs stay separate, side by side.
 */
export function combineSettings(
  parts: ReadonlyArray<Partial<EffectSettings>>,
): EffectSettings {
  return parts.reduce<EffectSettings>(
    (all, part) => ({
      gain: all.gain * (part.gain ?? 1),
      highpassHz:
        part.highpassHz == null
          ? all.highpassHz
          : Math.max(part.highpassHz, all.highpassHz ?? part.highpassHz),
      lowpassHz:
        part.lowpassHz == null
          ? all.lowpassHz
          : Math.min(part.lowpassHz, all.lowpassHz ?? part.lowpassHz),
      low: bothBands(all.low, part.low),
      mid: bothBands(all.mid, part.mid),
      high: bothBands(all.high, part.high),
      echoes: part.echoes ? [...all.echoes, ...part.echoes] : all.echoes,
      reverbs: part.reverbs ? [...all.reverbs, ...part.reverbs] : all.reverbs,
    }),
    NO_EFFECTS,
  );
}

/** Where every control stands at a second of the song, from all its effects. */
export function effectSettingsAt(
  effects: readonly PlaybackEffect[],
  songSeconds: number,
  beatSeconds: number,
): EffectSettings {
  const parts = effects.flatMap((effect) => settingsOf(effect, songSeconds, beatSeconds) ?? []);
  return parts.length === 0 ? NO_EFFECTS : combineSettings(parts);
}

/** What the transport strip calls an effect while it sounds. */
export function effectName(effect: PlaybackEffect): string {
  switch (effect.kind) {
    case "filter":
      return effect.params.mode === "highpass" ? "High-pass" : "Low-pass";
    case "echo":
      return "Echo";
    case "reverb":
      return "Reverb";
    case "eq":
      return "EQ";
    case "gain":
      return "Level";
  }
}
