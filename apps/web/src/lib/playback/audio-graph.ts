/**
 * Effects on a deck, through Web Audio.
 *
 * Three layers, from the inside out:
 *
 *  - `EffectChain` — the nodes one song passes through. It is handed settings
 *    (`effects.ts`) and puts them on the nodes. It decides nothing.
 *  - `createGraphDeck` — a deck whose `<audio>` element plays into a chain.
 *  - `AudioOutput` — the app's one `AudioContext`, and what happens when the
 *    browser has none or will not start it.
 *
 * ## The chain
 *
 *     source → level → filter → EQ → ┬──────────────────────→ fader → speakers
 *                                    ├→ send → echo   → wet ──┤
 *                                    └→ send → reverb → wet ──┘
 *
 * Echoes and reverbs hang off the side, one branch per clip, made shortly
 * before the clip and taken away when its tail has gone. Nothing in the
 * song's own path is ever connected or disconnected while it plays, which is
 * what would click. With nothing laid over the song every node on that path
 * passes sound through untouched.
 *
 * The song's own level comes first and the fader last. Fading a deck out
 * takes its echoes with it; turning the song's level down leaves them ringing.
 */

import {
  EQ_KILL_DB,
  type EchoSettings,
  type EffectSettings,
  type EqBand,
  type ReverbSettings,
} from "./effects.js";
import { createAudioDeck, deckOver, type Deck, type DeckFactory } from "./engine.js";

/* ------------------------------------------------------------- controls -- */

/**
 * How fast a control follows, as a time constant: it is 95% of the way there
 * after three of these. Settings arrive every 50 ms, and a step in level is
 * heard as a click where a slope this short is not.
 */
export const SMOOTHING_SECONDS = 0.015;

/** One node parameter, moved without clicks and only when it has to move. */
class Control {
  private target: number;

  constructor(
    private readonly param: AudioParam,
    private readonly context: BaseAudioContext,
    initial: number,
  ) {
    param.value = initial;
    this.target = param.value;
  }

  set(value: number, atOnce: boolean): void {
    const target = Math.min(this.param.maxValue, Math.max(this.param.minValue, value));
    // Setting a value again at once still matters: it ends a glide to it.
    if (target === this.target && !atOnce) return;
    this.target = target;
    const now = this.context.currentTime;
    if (atOnce) this.param.setValueAtTime(target, now);
    else this.param.setTargetAtTime(target, now, SMOOTHING_SECONDS);
  }
}

interface FaderNode {
  readonly node: GainNode;
  readonly level: Control;
}

function gainNode(context: BaseAudioContext, initial: number): FaderNode {
  const node = context.createGain();
  return { node, level: new Control(node.gain, context, initial) };
}

/* -------------------------------------------------------------- filters -- */

/** Below any sound a speaker makes: where a high-pass waits out of the way. */
const HIGHPASS_REST_HZ = 10;

/**
 * Two filters in a row, falling away at 24 dB an octave.
 *
 * One alone falls at 12, which is too gentle for either job here. A sweep
 * would leave the bass audible long after it should have gone, and a killed
 * EQ band would be quiet rather than silent.
 */
class SteepFilter {
  readonly input: BiquadFilterNode;
  readonly output: BiquadFilterNode;
  private readonly cutoffs: readonly Control[];
  private readonly restHz: number;
  private used = false;

  constructor(
    context: BaseAudioContext,
    type: "highpass" | "lowpass",
    /** Resonance at the cutoff for each of the two, in dB. */
    resonance: readonly [number, number],
  ) {
    const nyquist = context.sampleRate / 2;
    // At these two values the Web Audio spec has the filter pass everything
    // through unchanged, which is how a song with no filter clip is played.
    const open = type === "highpass" ? 0 : nyquist;
    this.restHz = type === "highpass" ? HIGHPASS_REST_HZ : nyquist;
    const [first, second] = resonance.map((q) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.Q.value = q;
      return node;
    }) as [BiquadFilterNode, BiquadFilterNode];
    this.cutoffs = [first, second].map((node) => new Control(node.frequency, context, open));
    first.connect(second);
    this.input = first;
    this.output = second;
  }

  /** Null takes the filter out of the way. */
  set(hz: number | null, atOnce: boolean): void {
    if (hz === null && !this.used) return;
    this.used = true;
    for (const cutoff of this.cutoffs) cutoff.set(hz ?? this.restHz, atOnce);
  }
}

/** Flat to the cutoff: each of the pair is 3 dB down there, 6 together. */
const FLAT_RESONANCE = [-3.01, -3.01] as const;
/** The slight ring at the cutoff that makes a sweep sound like a sweep. */
const SWEEP_RESONANCE = [-3.01, 4] as const;

/* ------------------------------------------------------------------- EQ -- */

/** Where the bands meet. The usual split of a club mixer. */
export const EQ_LOW_HZ = 250;
export const EQ_HIGH_HZ = 2500;
/** Halfway between the two, as pitch is counted. */
const EQ_MID_HZ = Math.sqrt(EQ_LOW_HZ * EQ_HIGH_HZ);
const EQ_MID_Q = 0.5;

/**
 * Three bands, each of which can be silenced.
 *
 * The shelves and the peak do the decibels. They cannot do a kill: the most
 * they take out is what they are set to, and set lower still they spread into
 * the bands beside them. So a killed band is also filtered out, steeply, at
 * the frequencies where the bands meet.
 */
class Equaliser {
  readonly input: BiquadFilterNode;
  readonly output: GainNode;
  private readonly low: Control;
  private readonly mid: Control;
  private readonly high: Control;
  private readonly lowKill: SteepFilter;
  private readonly highKill: SteepFilter;
  /** The song with its middle, and the same without. One is open at a time. */
  private readonly withMid: Control;
  private readonly withoutMid: Control;

  constructor(context: BaseAudioContext) {
    const band = (type: "lowshelf" | "peaking" | "highshelf", hz: number) => {
      const node = context.createBiquadFilter();
      node.type = type;
      node.frequency.value = hz;
      return { node, gain: new Control(node.gain, context, 0) };
    };
    const low = band("lowshelf", EQ_LOW_HZ);
    const mid = band("peaking", EQ_MID_HZ);
    mid.node.Q.value = EQ_MID_Q;
    const high = band("highshelf", EQ_HIGH_HZ);
    this.low = low.gain;
    this.mid = mid.gain;
    this.high = high.gain;
    this.lowKill = new SteepFilter(context, "highpass", FLAT_RESONANCE);
    this.highKill = new SteepFilter(context, "lowpass", FLAT_RESONANCE);

    low.node.connect(mid.node);
    mid.node.connect(high.node);
    high.node.connect(this.lowKill.input);
    this.lowKill.output.connect(this.highKill.input);
    const banded = this.highKill.output;

    this.output = context.createGain();
    const whole = gainNode(context, 1);
    banded.connect(whole.node);
    whole.node.connect(this.output);
    this.withMid = whole.level;

    const edges = gainNode(context, 0);
    const below = new SteepFilter(context, "lowpass", FLAT_RESONANCE);
    below.set(EQ_LOW_HZ, true);
    const above = new SteepFilter(context, "highpass", FLAT_RESONANCE);
    above.set(EQ_HIGH_HZ, true);
    for (const edge of [below, above]) {
      banded.connect(edge.input);
      edge.output.connect(edges.node);
    }
    edges.node.connect(this.output);
    this.withoutMid = edges.level;

    this.input = low.node;
  }

  set(low: EqBand, mid: EqBand, high: EqBand, atOnce: boolean): void {
    // Two clips that both cut a band add up, which past the kill point would
    // only spread the cut into its neighbours.
    this.low.set(Math.max(EQ_KILL_DB, low.db), atOnce);
    this.mid.set(Math.max(EQ_KILL_DB, mid.db), atOnce);
    this.high.set(Math.max(EQ_KILL_DB, high.db), atOnce);
    this.lowKill.set(low.killed ? EQ_LOW_HZ : null, atOnce);
    this.highKill.set(high.killed ? EQ_HIGH_HZ : null, atOnce);
    this.withMid.set(mid.killed ? 0 : 1, atOnce);
    this.withoutMid.set(mid.killed ? 1 : 0, atOnce);
  }
}

/* ----------------------------------------------------- echo and reverb -- */

/** An echo or a reverb hanging off the side of the chain. */
interface Branch<T> {
  set(settings: T, atOnce: boolean): void;
  /** Fades out what is still ringing. */
  hush(): void;
  disconnect(): void;
}

/** Longer than a beat of anything a DJ plays. */
const LONGEST_DELAY_SECONDS = 4;

class Echo implements Branch<EchoSettings> {
  private readonly send: FaderNode;
  private readonly wet: FaderNode;
  private readonly delay: DelayNode;
  private readonly time: Control;
  private readonly feedback: FaderNode;

  constructor(
    context: BaseAudioContext,
    private readonly from: AudioNode,
    to: AudioNode,
    settings: EchoSettings,
  ) {
    this.send = gainNode(context, 0);
    this.delay = context.createDelay(LONGEST_DELAY_SECONDS);
    this.time = new Control(this.delay.delayTime, context, settings.delaySeconds);
    this.feedback = gainNode(context, settings.feedback);
    this.wet = gainNode(context, settings.wet);
    from.connect(this.send.node);
    this.send.node.connect(this.delay);
    this.delay.connect(this.feedback.node);
    this.feedback.node.connect(this.delay);
    this.delay.connect(this.wet.node);
    this.wet.node.connect(to);
  }

  set({ send, delaySeconds, feedback, wet }: EchoSettings, atOnce: boolean): void {
    this.send.level.set(send, atOnce);
    this.time.set(delaySeconds, atOnce);
    this.feedback.level.set(feedback, atOnce);
    this.wet.level.set(wet, atOnce);
  }

  hush(): void {
    this.wet.level.set(0, false);
  }

  disconnect(): void {
    this.from.disconnect(this.send.node);
    // The loop as well: a delay that feeds itself is never collected.
    for (const node of [this.send.node, this.delay, this.feedback.node, this.wet.node]) {
      node.disconnect();
    }
  }
}

class Reverb implements Branch<ReverbSettings> {
  private readonly send: FaderNode;
  private readonly wet: FaderNode;
  private readonly room: ConvolverNode;

  constructor(
    private readonly context: BaseAudioContext,
    private readonly from: AudioNode,
    to: AudioNode,
    settings: ReverbSettings,
  ) {
    this.send = gainNode(context, 0);
    this.room = context.createConvolver();
    // `reverbImpulse` sets its own level. The browser's way of doing it makes
    // a long room louder than a short one.
    this.room.normalize = false;
    this.room.buffer = impulseFor(context, settings.decaySeconds);
    this.wet = gainNode(context, settings.wet);
    from.connect(this.send.node);
    this.send.node.connect(this.room);
    this.room.connect(this.wet.node);
    this.wet.node.connect(to);
  }

  set({ send, decaySeconds, wet }: ReverbSettings, atOnce: boolean): void {
    const impulse = impulseFor(this.context, decaySeconds);
    // Changing it starts the room afresh, so only for a different length.
    if (this.room.buffer !== impulse) this.room.buffer = impulse;
    this.send.level.set(send, atOnce);
    this.wet.level.set(wet, atOnce);
  }

  hush(): void {
    this.wet.level.set(0, false);
  }

  disconnect(): void {
    this.from.disconnect(this.send.node);
    for (const node of [this.send.node, this.room, this.wet.node]) node.disconnect();
  }
}

/**
 * The sound of a room: noise dying away to a thousandth (-60 dB) over
 * `decaySeconds`, different in each ear so that it sounds wide. As loud, once
 * it has filled, as the song sent into it, whatever its length.
 *
 * The noise is the same every time. A set should not sound different on two
 * plays, and a test can say what is in it.
 */
export function reverbImpulse(
  sampleRate: number,
  decaySeconds: number,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const length = Math.max(1, Math.round(sampleRate * decaySeconds));
  // mulberry32: small, quick, and even enough for noise.
  let seed = 0x5eed;
  const noise = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * 2 - 1;
  };
  const channel = () => {
    const samples = new Float32Array(length);
    const fall = 10 ** (-3 / length);
    let level = 1;
    let energy = 0;
    for (let index = 0; index < length; index += 1) {
      const sample = noise() * level;
      samples[index] = sample;
      energy += sample * sample;
      level *= fall;
    }
    const scale = 1 / Math.sqrt(energy);
    return samples.map((sample) => sample * scale);
  };
  return [channel(), channel()];
}

/** Steps a reverb's length moves in, so that dragging it does not make a hundred. */
const DECAY_STEP_SECONDS = 0.1;
/** Impulses kept, of up to four megabytes each. */
const IMPULSES_KEPT = 6;
const impulses = new WeakMap<BaseAudioContext, Map<number, AudioBuffer>>();

function impulseFor(context: BaseAudioContext, decaySeconds: number): AudioBuffer {
  const steps = Math.max(1, Math.round(decaySeconds / DECAY_STEP_SECONDS));
  const made = impulses.get(context) ?? new Map<number, AudioBuffer>();
  impulses.set(context, made);
  const held = made.get(steps);
  if (held !== undefined) {
    // Moved to the end, which is the last to be let go of.
    made.delete(steps);
    made.set(steps, held);
    return held;
  }
  const channels = reverbImpulse(context.sampleRate, steps * DECAY_STEP_SECONDS);
  const buffer = context.createBuffer(2, channels[0].length, context.sampleRate);
  channels.forEach((samples, index) => buffer.copyToChannel(samples, index));
  made.set(steps, buffer);
  if (made.size > IMPULSES_KEPT) made.delete(made.keys().next().value!);
  return buffer;
}

/* ---------------------------------------------------------------- chain -- */

/** How long a branch is left to fade before it is taken away. */
const HUSH_SECONDS = SMOOTHING_SECONDS * 6;

/** The nodes one song passes through, and the settings on them. */
export class EffectChain {
  private readonly song: Control;
  private readonly highpass: SteepFilter;
  private readonly lowpass: SteepFilter;
  private readonly eq: Equaliser;
  private readonly fader: FaderNode;
  private readonly echoes = new Map<string, Echo>();
  private readonly reverbs = new Map<string, Reverb>();
  private leaving: Array<{ branch: Branch<never>; at: number }> = [];

  constructor(
    private readonly context: BaseAudioContext,
    source: AudioNode,
    output: AudioNode,
  ) {
    const song = gainNode(context, 1);
    this.song = song.level;
    this.highpass = new SteepFilter(context, "highpass", SWEEP_RESONANCE);
    this.lowpass = new SteepFilter(context, "lowpass", SWEEP_RESONANCE);
    this.eq = new Equaliser(context);
    // Down until a song is put on: a deck never sounds before it is told to.
    this.fader = gainNode(context, 0);

    source.connect(song.node);
    song.node.connect(this.highpass.input);
    this.highpass.output.connect(this.lowpass.input);
    this.lowpass.output.connect(this.eq.input);
    this.eq.output.connect(this.fader.node);
    this.fader.node.connect(output);
  }

  setFader(level: number, atOnce: boolean): void {
    this.fader.level.set(level, atOnce);
  }

  set(settings: EffectSettings, atOnce: boolean): void {
    this.song.set(settings.gain, atOnce);
    this.highpass.set(settings.highpassHz, atOnce);
    this.lowpass.set(settings.lowpassHz, atOnce);
    this.eq.set(settings.low, settings.mid, settings.high, atOnce);
    const { context, fader } = this;
    const from = this.eq.output;
    this.setBranches(this.echoes, settings.echoes, atOnce, (echo) => {
      return new Echo(context, from, fader.node, echo);
    });
    this.setBranches(this.reverbs, settings.reverbs, atOnce, (reverb) => {
      return new Reverb(context, from, fader.node, reverb);
    });

    const now = context.currentTime;
    this.leaving = this.leaving.filter(({ branch, at }) => {
      if (now < at) return true;
      branch.disconnect();
      return false;
    });
  }

  private setBranches<T extends { readonly id: string }, B extends Branch<T>>(
    held: Map<string, B>,
    wanted: readonly T[],
    atOnce: boolean,
    make: (settings: T) => B,
  ): void {
    for (const settings of wanted) {
      let branch = held.get(settings.id);
      if (!branch) {
        branch = make(settings);
        held.set(settings.id, branch);
      }
      branch.set(settings, atOnce);
    }
    const ids = new Set(wanted.map(({ id }) => id));
    for (const [id, branch] of held) {
      if (ids.has(id)) continue;
      held.delete(id);
      branch.hush();
      this.leaving.push({ branch, at: this.context.currentTime + HUSH_SECONDS });
    }
  }

  /**
   * Silences every echo and reverb at once. What is still going round belongs
   * to the place the song was, and it has just been moved.
   */
  flush(): void {
    const branches = [
      ...this.echoes.values(),
      ...this.reverbs.values(),
      ...this.leaving.map(({ branch }) => branch),
    ];
    for (const branch of branches) branch.disconnect();
    this.echoes.clear();
    this.reverbs.clear();
    this.leaving = [];
  }
}

/* ----------------------------------------------------------------- deck -- */

/** How long a deck takes to fall silent before its file is let go of. */
export const RELEASE_MS = 60;

/** A deck that plays its `<audio>` element through an effect chain, into `output`. */
export function createGraphDeck(
  context: AudioContext,
  onFailure: (failure: "source" | "blocked") => void,
  output: AudioNode = context.destination,
): Deck {
  const audio = new Audio();
  const chain = new EffectChain(
    context,
    context.createMediaElementSource(audio),
    output,
  );
  // The element itself stays at full level: the chain's fader is the fader.
  const file = deckOver(audio, onFailure);
  let releasing: ReturnType<typeof setTimeout> | null = null;

  const letGo = () => {
    if (releasing !== null) clearTimeout(releasing);
    releasing = null;
    file.clear();
    chain.flush();
  };

  return {
    load(url) {
      if (releasing !== null) letGo();
      file.load(url);
    },
    clear() {
      chain.setFader(0, false);
      // Pausing an element stops it mid-wave, which clicks. The fader is
      // given a moment to close first, and the next file does not wait for it.
      if (file.paused) letGo();
      else releasing ??= setTimeout(letGo, RELEASE_MS);
    },
    play: () => file.play(),
    pause: () => file.pause(),
    seek(seconds) {
      file.seek(seconds);
      chain.flush();
    },
    setVolume: (level, atOnce = false) => chain.setFader(level, atOnce),
    setRate: (rate) => file.setRate(rate),
    setEffects: (settings, atOnce) => chain.set(settings, atOnce),
    get position() {
      return file.position;
    },
    get paused() {
      return file.paused;
    },
    get ready() {
      return file.ready;
    },
    get ended() {
      return file.ended;
    },
    get lengthSeconds() {
      return file.lengthSeconds ?? null;
    },
  };
}

/* --------------------------------------------------------------- output -- */

/**
 * How long the browser may take to start the context before it is taken to
 * have refused. Longer than a wireless speaker takes to wake up.
 */
export const START_PATIENCE_MS = 5000;

export interface AudioOutputOptions {
  /** Makes the context, or answers null where there is no Web Audio. */
  readonly createContext: () => AudioContext | null;
  /**
   * The context that decks were made on is gone for good, so they have to be
   * made again. Called at most once, and never from inside another call on
   * this object.
   */
  readonly onLost: () => void;
}

/**
 * The app's one `AudioContext`, and the decks that play through it.
 *
 * Made on the first press of Play and not before: a browser starts a context
 * only in answer to a gesture. Suspended whenever nothing is playing, which
 * also holds an echo where it is through a pause.
 *
 * Where there is no Web Audio, or it will not start, the decks are plain
 * audio elements. The set is still played, without its effects.
 */
export class AudioOutput {
  private context: AudioContext | null = null;
  /** What every deck plays through, so that all of them can be shut off at a moment. */
  private decks: GainNode | null = null;
  private refused = false;
  private started = false;
  private resuming = false;
  private patience: ReturnType<typeof setTimeout> | null = null;
  private resting: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly options: AudioOutputOptions) {}

  /** False once it is known that effects cannot be heard here. */
  get processes(): boolean {
    return !this.refused;
  }

  /** What the context is doing, or null while there is none. */
  get state(): AudioContextState | null {
    return this.context?.state ?? null;
  }

  /** The context and the way out of its decks, for what is played beside them. Null without one. */
  get stage(): { readonly context: AudioContext; readonly decks: GainNode } | null {
    const { context } = this;
    if (context === null || this.refused) return null;
    if (this.decks === null) {
      this.decks = context.createGain();
      this.decks.connect(context.destination);
    }
    return { context, decks: this.decks };
  }

  /** Makes sure sound is getting through. Called at every step while playing. */
  run(): void {
    if (this.refused) return;
    if (this.resting !== null) clearTimeout(this.resting);
    this.resting = null;
    if (this.context === null) {
      try {
        this.context = this.options.createContext();
      } catch {
        // Some browsers have the constructor and throw from it.
      }
      if (this.context === null) {
        this.refuse();
        return;
      }
    }
    if (this.context.state === "running") {
      this.started = true;
      this.stopWaiting();
      return;
    }
    if (!this.started) {
      this.patience ??= setTimeout(() => {
        if (this.context?.state !== "running") this.refuse();
      }, START_PATIENCE_MS);
    }
    if (this.resuming) return;
    this.resuming = true;
    this.context
      .resume()
      .catch(() => {
        // Before it has ever run, this is the browser saying no. After, it is
        // an interruption (a phone call), and the next step asks again.
        if (!this.started) this.refuse();
      })
      .finally(() => {
        this.resuming = false;
      });
  }

  /** Lets the context sleep, after `delayMs` for a last fade to be heard. */
  rest(delayMs = 0): void {
    this.stopWaiting();
    if (this.context === null || this.resting !== null) return;
    const sleep = () => {
      this.resting = null;
      // A start still being waited for is over: the browser may never answer
      // it now, and the next Play has to be free to ask again.
      this.resuming = false;
      this.context?.suspend().catch(() => undefined);
    };
    if (delayMs > 0) this.resting = setTimeout(sleep, delayMs);
    else sleep();
  }

  readonly createDeck: DeckFactory = (onFailure) => {
    const { stage } = this;
    if (stage !== null) {
      try {
        return createGraphDeck(stage.context, onFailure, stage.decks);
      } catch {
        this.refuse();
      }
    }
    return createAudioDeck(onFailure);
  };

  private stopWaiting(): void {
    if (this.patience !== null) clearTimeout(this.patience);
    this.patience = null;
  }

  private refuse(): void {
    if (this.refused) return;
    this.refused = true;
    this.stopWaiting();
    if (this.context === null) return;
    this.context.close().catch(() => undefined);
    this.context = null;
    this.decks = null;
    queueMicrotask(this.options.onLost);
  }
}
