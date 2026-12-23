import { heardTime, scheduleClick } from "./audio-clock.js";
import { crossfaderGain, eqDb, faderGain, filterSetting, makeLoop, makeRiff, makeRoom, newTrack, pressLoop, trackPlace } from "./loops.js";
import type { FilterSetting, Track } from "./loops.js";
import { EQ_CENTRE } from "./transition-engine.js";
import type { ButtonKey, CutIns, EffectKind, Side } from "./transition-engine.js";

/**
 * The sound of a transition lesson: two tracks made in the page
 * (`loops.ts`), each through a bass shelf, a treble shelf, a filter, a
 * channel gain and a crossfader gain into one output. It is a small mixer of
 * the page's own, set every frame to the example's moves or to the player's
 * real faders, EQs and filters, so the blend that is heard is the blend that
 * was made. It also follows the lesson's buttons and records: a loop, a hot
 * cue, a stop, an effect switched on by its paddle, a record pulled back.
 *
 * The real mixer's sound is not touched or read: this plays through the
 * computer's own output, and nothing is ever sent to the deck.
 */

/** One channel of the page's mixer, as places 0 to 1 along each control's scale. */
export interface ChannelMix {
  readonly fader: number;
  readonly low: number;
  readonly high: number;
  /** The one-knob filter: off at the centre, low-pass to the left, high-pass to the right. */
  readonly filter: number;
}

/** The controls that belong to neither channel. */
export interface SharedMix {
  /** From the outgoing track's end (0) to the incoming track's (1). */
  readonly crossfader: number;
  /** How far in from its silent end of the crossfader each track starts to be heard. */
  readonly cutIn: CutIns;
  /** The effect's level, 0 to 1. */
  readonly depth: number;
}

/** How a lesson's tracks are to sound. */
export interface TrackSound {
  /** The effect the paddles switch on. */
  readonly effect: EffectKind | null;
  /** Lay a tune over the outgoing track. */
  readonly riff: boolean;
  /** The output level, 0 to 1. */
  readonly level: number;
}

/** What the page's mixer is set to now: gains, shelf gains in dB, and filters. */
export interface BlendLevels {
  readonly master: number;
  readonly channels: Readonly<
    Record<
      Side,
      {
        readonly gain: number;
        readonly lowDb: number;
        readonly highDb: number;
        readonly filter: FilterSetting;
        /** The crossfader's gain for this side. */
        readonly cross: number;
        /** The effect's level, or null for a lesson with none. */
        readonly wet: number | null;
        readonly track: Track;
        readonly spinning: boolean;
      }
    >
  >;
}

export interface BlendAudio {
  /** The audio clock, in seconds. */
  readonly currentTime: number;
  resume(): Promise<void>;
  /** The audio-clock time of the sound leaving the speakers at a moment of `performance.now()`. */
  heardTime(perfMs: number): number;
  /** Start both tracks looping from `time` on the audio clock, silent until mixed. Replaces any already playing. */
  startTracks(time: number, bpm: number, sound: TrackSound): void;
  stopTracks(): void;
  /** Whether the tracks are heard at all: off for someone blending their own tracks in their DJ software. */
  setTracksOn(on: boolean): void;
  /** Set one side's channel of the page's mixer. */
  mix(side: Side, channel: ChannelMix): void;
  /** Set the crossfader and the effect's level. */
  mixShared(shared: SharedMix): void;
  /** A button or paddle going down (on) or up, heard at `time` on the audio clock. */
  press(control: ButtonKey, on: boolean, time: number): void;
  /** A record going backwards at `speed` times its playing speed; 0 lets it play on from where it is. */
  spin(side: Side, speed: number): void;
  /** Whether a side's record is being heard backwards. */
  isSpinning(side: Side): boolean;
  /** One metronome click at a time on the audio clock. */
  click(time: number, accent: boolean): void;
  /** What the page's mixer is set to, or null while no tracks are playing. */
  levels(): BlendLevels | null;
  close(): void;
}

const SIDES: readonly Side[] = ["out", "in"];

/** How loud each effect is with its depth full up, and how far that turns the track itself down. */
const WET: Readonly<Record<EffectKind, number>> = { echo: 0.9, reverb: 3.2 };
const DUCK: Readonly<Record<EffectKind, number>> = { echo: 0.25, reverb: 0.7 };

interface Voice {
  readonly source: AudioBufferSourceNode;
  readonly fade: GainNode;
}

interface Effect {
  on: boolean;
  readonly wet: GainNode;
  set(depth: number): void;
}

interface Channel {
  readonly low: BiquadFilterNode;
  readonly high: BiquadFilterNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
  readonly cross: GainNode;
  /** The track, twice over, so a loop can start anywhere in it and still run on. */
  readonly samples: Float32Array<ArrayBuffer>;
  readonly forward: AudioBuffer;
  /** Made the first time a record is pulled back. */
  backward: AudioBuffer | null;
  /** Once through the track, in seconds. */
  readonly seconds: number;
  voice: Voice | null;
  /** Where the track is playing, in beats since the tracks were started. */
  track: Track;
  spinning: boolean;
  readonly effect: Effect | null;
}

interface Tracks {
  readonly master: GainNode;
  readonly level: number;
  readonly startAt: number;
  readonly beatSec: number;
  readonly channels: Record<Side, Channel>;
}

/**
 * Move a filter to a setting.
 *
 * Within one type it glides. When the type changes (the knob crossing its
 * centre) it jumps: "off" is a low-pass at 20 kHz, and a high-pass gliding
 * down from there would cut the track out for some 50 ms on the way.
 */
export function setFilter(filter: Pick<BiquadFilterNode, "type" | "frequency">, setting: FilterSetting, time: number): void {
  if (filter.type === setting.type) {
    filter.frequency.setTargetAtTime(setting.frequency, time, 0.015);
    return;
  }
  filter.type = setting.type;
  filter.frequency.cancelScheduledValues(time);
  filter.frequency.setValueAtTime(setting.frequency, time);
}

const wrap = (x: number, n: number): number => ((x % n) + n) % n;

export async function createBlendAudio(): Promise<BlendAudio> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  let tracks: Tracks | null = null;
  let tracksOn = true;

  const bufferOf = (data: Float32Array<ArrayBuffer>): AudioBuffer => {
    const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
    buffer.copyToChannel(data, 0);
    return buffer;
  };

  /**
   * An effect on a channel, taken after its faders: `on` is its paddle. While
   * it is on the track feeds it, and what it has been fed rings on when the
   * track goes; switching it off ends the ringing.
   *   echo    repeats every half beat, each quieter, without the low bass
   *   reverb  a big room. Turning the depth up also turns the track itself
   *           down, so it dissolves into the room.
   */
  const addEffect = (kind: EffectKind, from: AudioNode, dry: GainNode, to: AudioNode, beatSec: number): Effect => {
    const send = ctx.createGain();
    send.gain.value = 0;
    const wet = ctx.createGain();
    wet.gain.value = 0;
    const thin = ctx.createBiquadFilter();
    thin.type = "highpass";
    thin.frequency.value = 130;
    from.connect(send).connect(thin);
    if (kind === "echo") {
      const delay = ctx.createDelay(2);
      delay.delayTime.value = beatSec / 2;
      const again = ctx.createGain();
      again.gain.value = 0.8; // about two bars until it is gone
      thin.connect(delay).connect(wet);
      delay.connect(again).connect(delay);
    } else {
      const room = ctx.createConvolver();
      room.buffer = bufferOf(makeRoom(ctx.sampleRate, 7));
      thin.connect(room).connect(wet);
    }
    wet.connect(to);
    const effect: Effect = {
      on: false,
      wet,
      set(depth) {
        const now = ctx.currentTime;
        send.gain.setTargetAtTime(effect.on ? 1 : 0, now, 0.005);
        wet.gain.setTargetAtTime(effect.on ? depth * WET[kind] : 0, now, effect.on ? 0.01 : 0.04);
        dry.gain.setTargetAtTime(effect.on ? 1 - DUCK[kind] * depth : 1, now, 0.015);
      },
    };
    return effect;
  };

  const endVoice = (ch: Channel, when: number) => {
    if (!ch.voice) return;
    ch.voice.fade.gain.setValueAtTime(1, when);
    ch.voice.fade.gain.linearRampToValueAtTime(0, when + 0.004);
    ch.voice.source.stop(when + 0.01);
    ch.voice = null;
  };

  /** Swap what a channel is playing at `when`, with a fade of a few milliseconds so the join does not click. */
  const play = (ch: Channel, when: number, buffer: AudioBuffer, offset: number, loop?: readonly [start: number, end: number]) => {
    endVoice(ch, when);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    if (loop) [source.loopStart, source.loopEnd] = loop;
    const fade = ctx.createGain();
    fade.gain.setValueAtTime(0, when);
    fade.gain.linearRampToValueAtTime(1, when + 0.004);
    source.connect(fade).connect(ch.low);
    source.start(when, offset);
    ch.voice = { source, fade };
  };

  const beatOf = (t: Tracks, time: number): number => (time - t.startAt) / t.beatSec;

  /** Start the track from where its plain-data twin says it is. */
  const playTrack = (t: Tracks, ch: Channel, when: number) => {
    const beats = ch.seconds / t.beatSec; // in one time through
    const at = trackPlace(ch.track, beatOf(t, when));
    const { loop } = ch.track;
    if (!loop) {
      play(ch, when, ch.forward, wrap(at, beats) * t.beatSec, [0, ch.seconds]);
      return;
    }
    const start = wrap(loop.start, beats);
    play(ch, when, ch.forward, (start + at - loop.start) * t.beatSec, [start * t.beatSec, (start + loop.length) * t.beatSec]);
  };

  /** The motor lets the record run down over about a second. */
  const brake = (ch: Channel, when: number) => {
    if (!ch.voice) return;
    const { source, fade } = ch.voice;
    source.playbackRate.setValueAtTime(1, when);
    source.playbackRate.linearRampToValueAtTime(0, when + 1);
    fade.gain.setValueAtTime(1, when + 0.97);
    fade.gain.linearRampToValueAtTime(0, when + 1);
    source.stop(when + 1.01);
    ch.voice = null;
  };

  const stopTracks = () => {
    if (!tracks) return;
    for (const side of SIDES) tracks.channels[side].voice?.source.stop();
    tracks.master.disconnect();
    tracks = null;
  };

  return {
    get currentTime() {
      return ctx.currentTime;
    },
    resume: () => ctx.resume(),
    heardTime: (perfMs) => heardTime(ctx, perfMs),

    startTracks(time, bpm, sound) {
      stopTracks();
      const beatSec = 60 / bpm;
      const master = ctx.createGain();
      master.gain.value = tracksOn ? sound.level : 0;
      master.connect(ctx.destination);
      const channel = (side: Side): Channel => {
        const once = makeLoop(ctx.sampleRate, bpm, side);
        if (sound.riff && side === "out") makeRiff(ctx.sampleRate, bpm).forEach((v, i) => (once[i] = (once[i] ?? 0) + v));
        const samples = new Float32Array(once.length * 2);
        samples.set(once);
        samples.set(once, once.length);
        const low = ctx.createBiquadFilter();
        low.type = "lowshelf";
        low.frequency.value = 220;
        const high = ctx.createBiquadFilter();
        high.type = "highshelf";
        high.frequency.value = 3000;
        const filter = ctx.createBiquadFilter();
        const off = filterSetting(EQ_CENTRE, EQ_CENTRE);
        filter.type = off.type;
        filter.frequency.value = off.frequency;
        filter.Q.value = 1;
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const cross = ctx.createGain();
        const dry = ctx.createGain();
        low.connect(high).connect(filter).connect(gain).connect(cross).connect(dry).connect(master);
        return {
          low,
          high,
          filter,
          gain,
          cross,
          samples,
          forward: bufferOf(samples),
          backward: null,
          seconds: once.length / ctx.sampleRate,
          voice: null,
          track: newTrack(0),
          spinning: false,
          effect: sound.effect ? addEffect(sound.effect, cross, dry, master, beatSec) : null,
        };
      };
      tracks = { master, level: sound.level, startAt: time, beatSec, channels: { out: channel("out"), in: channel("in") } };
      for (const side of SIDES) playTrack(tracks, tracks.channels[side], time);
    },

    stopTracks,

    setTracksOn(on) {
      tracksOn = on;
      tracks?.master.gain.setTargetAtTime(on ? tracks.level : 0, ctx.currentTime, 0.02);
    },

    mix(side, channel) {
      if (!tracks) return;
      const ch = tracks.channels[side];
      ch.gain.gain.setTargetAtTime(faderGain(channel.fader), ctx.currentTime, 0.015);
      ch.low.gain.setTargetAtTime(eqDb(channel.low, EQ_CENTRE), ctx.currentTime, 0.015);
      ch.high.gain.setTargetAtTime(eqDb(channel.high, EQ_CENTRE), ctx.currentTime, 0.015);
      setFilter(ch.filter, filterSetting(channel.filter, EQ_CENTRE), ctx.currentTime);
    },

    mixShared({ crossfader, cutIn, depth }) {
      if (!tracks) return;
      for (const side of SIDES) {
        const ch = tracks.channels[side];
        ch.cross.gain.setTargetAtTime(crossfaderGain(crossfader, side, cutIn[side]), ctx.currentTime, 0.003);
        ch.effect?.set(depth);
      }
    },

    press(control, on, time) {
      if (!tracks) return;
      const [side, button] = control.split(".") as [Side, string];
      const ch = tracks.channels[side];
      if (button === "paddle") {
        if (ch.effect) ch.effect.on = on;
        return;
      }
      if (!on) return;
      const now = beatOf(tracks, time);
      if (button === "loop" || button === "loopHalve" || button === "loopDouble") {
        const before = ch.track.loop;
        ch.track = pressLoop(ch.track, button, now);
        if (ch.track.loop?.length !== before?.length) playTrack(tracks, ch, time);
      } else if (button === "pad1") {
        // The first hot cue: the track jumps to the start of its phrase and plays from there.
        ch.track = newTrack(now);
        playTrack(tracks, ch, time);
      } else if (button === "startStop") {
        ch.track = { ...ch.track, from: now, place: trackPlace(ch.track, now), running: !ch.track.running };
        if (ch.track.running) playTrack(tracks, ch, time);
        else brake(ch, time);
      }
    },

    spin(side, speed) {
      if (!tracks) return;
      const ch = tracks.channels[side];
      const now = ctx.currentTime;
      if (speed > 0) {
        if (ch.spinning) {
          ch.voice?.source.playbackRate.setTargetAtTime(speed, now, 0.01);
          return;
        }
        const at = trackPlace(ch.track, beatOf(tracks, now)) * tracks.beatSec;
        ch.backward ??= bufferOf(ch.samples.slice().reverse());
        play(ch, now, ch.backward, ch.seconds * 2 - wrap(at, ch.seconds) - 0.001);
        ch.voice?.source.playbackRate.setValueAtTime(speed, now);
        ch.spinning = true;
      } else if (ch.spinning) {
        ch.spinning = false;
        playTrack(tracks, ch, now);
      }
    },

    isSpinning: (side) => tracks?.channels[side].spinning ?? false,

    click: (time, accent) => scheduleClick(ctx, time, accent, 0.25),

    levels() {
      if (!tracks) return null;
      const { master, channels } = tracks;
      const of = (side: Side) => {
        const ch = channels[side];
        const filter: FilterSetting = { type: ch.filter.type === "highpass" ? "highpass" : "lowpass", frequency: ch.filter.frequency.value };
        return {
          gain: ch.gain.gain.value,
          lowDb: ch.low.gain.value,
          highDb: ch.high.gain.value,
          filter,
          cross: ch.cross.gain.value,
          wet: ch.effect?.wet.gain.value ?? null,
          track: ch.track,
          spinning: ch.spinning,
        };
      };
      return { master: master.gain.value, channels: { out: of("out"), in: of("in") } };
    },

    close() {
      stopTracks();
      void ctx.close();
    },
  };
}
