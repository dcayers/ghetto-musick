import { heardTime, scheduleClick } from "./audio-clock.js";
import { eqDb, faderGain, filterSetting, makeLoop } from "./loops.js";
import type { FilterSetting } from "./loops.js";
import { EQ_CENTRE } from "./transition-engine.js";
import type { Side } from "./transition-engine.js";

/**
 * The sound of a transition lesson: two tracks made in the page
 * (`loops.ts`), each through a bass shelf, a treble shelf, a filter and a
 * channel gain into one output. It is a small mixer of the page's own, set
 * every frame to the example's moves or to the player's real faders, EQs and
 * filters, so the blend that is heard is the blend that was made.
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

/** What the page's mixer is set to now: gains, shelf gains in dB, and filters. */
export interface BlendLevels {
  readonly master: number;
  readonly channels: Readonly<Record<Side, { readonly gain: number; readonly lowDb: number; readonly highDb: number; readonly filter: FilterSetting }>>;
}

export interface BlendAudio {
  /** The audio clock, in seconds. */
  readonly currentTime: number;
  resume(): Promise<void>;
  /** The audio-clock time of the sound leaving the speakers at a moment of `performance.now()`. */
  heardTime(perfMs: number): number;
  /** Start both tracks looping from `time` on the audio clock, silent until mixed. Replaces any already playing. */
  startTracks(time: number, bpm: number): void;
  stopTracks(): void;
  /** Whether the tracks are heard at all: off for someone blending their own tracks in their DJ software. */
  setTracksOn(on: boolean): void;
  /** Set one side's channel of the page's mixer. */
  mix(side: Side, channel: ChannelMix): void;
  /** One metronome click at a time on the audio clock. */
  click(time: number, accent: boolean): void;
  /** What the page's mixer is set to, or null while no tracks are playing. */
  levels(): BlendLevels | null;
  close(): void;
}

const MASTER = 0.8;
const SIDES: readonly Side[] = ["out", "in"];

interface Channel {
  readonly source: AudioBufferSourceNode;
  readonly low: BiquadFilterNode;
  readonly high: BiquadFilterNode;
  readonly filter: BiquadFilterNode;
  readonly gain: GainNode;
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

export async function createBlendAudio(): Promise<BlendAudio> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  let tracks: { readonly master: GainNode; readonly channels: Record<Side, Channel> } | null = null;
  let tracksOn = true;

  const stopTracks = () => {
    if (!tracks) return;
    for (const side of SIDES) tracks.channels[side].source.stop();
    tracks.master.disconnect();
    tracks = null;
  };

  return {
    get currentTime() {
      return ctx.currentTime;
    },
    resume: () => ctx.resume(),
    heardTime: (perfMs) => heardTime(ctx, perfMs),

    startTracks(time, bpm) {
      stopTracks();
      const master = ctx.createGain();
      master.gain.value = tracksOn ? MASTER : 0;
      master.connect(ctx.destination);
      const channel = (side: Side): Channel => {
        const data = makeLoop(ctx.sampleRate, bpm, side);
        const buffer = ctx.createBuffer(1, data.length, ctx.sampleRate);
        buffer.copyToChannel(data, 0);
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.loop = true;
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
        source.connect(low).connect(high).connect(filter).connect(gain).connect(master);
        source.start(time);
        return { source, low, high, filter, gain };
      };
      tracks = { master, channels: { out: channel("out"), in: channel("in") } };
    },

    stopTracks,

    setTracksOn(on) {
      tracksOn = on;
      tracks?.master.gain.setTargetAtTime(on ? MASTER : 0, ctx.currentTime, 0.02);
    },

    mix(side, channel) {
      if (!tracks) return;
      const ch = tracks.channels[side];
      ch.gain.gain.setTargetAtTime(faderGain(channel.fader), ctx.currentTime, 0.015);
      ch.low.gain.setTargetAtTime(eqDb(channel.low, EQ_CENTRE), ctx.currentTime, 0.015);
      ch.high.gain.setTargetAtTime(eqDb(channel.high, EQ_CENTRE), ctx.currentTime, 0.015);
      setFilter(ch.filter, filterSetting(channel.filter, EQ_CENTRE), ctx.currentTime);
    },

    click: (time, accent) => scheduleClick(ctx, time, accent, 0.25),

    levels() {
      if (!tracks) return null;
      const of = (side: Side) => {
        const ch = tracks?.channels[side];
        const off = filterSetting(EQ_CENTRE, EQ_CENTRE);
        const filter: FilterSetting = { type: ch?.filter.type === "highpass" ? "highpass" : "lowpass", frequency: ch?.filter.frequency.value ?? off.frequency };
        return { gain: ch?.gain.gain.value ?? 0, lowDb: ch?.low.gain.value ?? 0, highDb: ch?.high.gain.value ?? 0, filter };
      };
      return { master: tracks.master.gain.value, channels: { out: of("out"), in: of("in") } };
    },

    close() {
      stopTracks();
      void ctx.close();
    },
  };
}
