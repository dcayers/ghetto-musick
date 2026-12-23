import { heardTime, scheduleClick } from "./audio-clock.js";
import { createLoopTrack } from "./cue-engine.js";
import type { LoopTrack } from "./cue-engine.js";
import { COUNT_IN } from "./lesson-runner.js";
import { makeLoop } from "./loops.js";
import type { LoopName } from "./loops.js";

/**
 * The sound of a cueing or timing lesson: tracks made in the page
 * (`loops.ts`), and what the player's own presses do to them.
 *
 *   start     a track that is already going, and a second one each Start/Stop
 *             press starts or stops
 *   hot-cues  the same first track, and a note for each pad
 *   loops     one long track that the loop buttons loop
 *   tempo     a steady track, and the player's, whose speed the runner sets
 *
 * Where a press starts or loops a track, the track is placed as if it had
 * acted at the beat the press was heard on, so what comes after is exactly as
 * early or late as the press was.
 *
 * It plays through the computer's own output. Nothing is ever sent to the deck.
 */

export type CueSound = "start" | "hot-cues" | "loops" | "tempo";

/** Everything the sound of one run needs to know at its start. */
export interface CueSession {
  readonly sound: CueSound;
  readonly bpm: number;
  /** Audio-clock time of beat 0; the tracks come in a count-in before it. */
  readonly beatZero: number;
  /** The tempo lesson: give the player's track the same kick as the steady one. */
  readonly sameKick: boolean;
  /** The tempo lesson: how fast the player's track runs to begin with, 1 being the steady one's speed. */
  readonly rate: number;
}

export interface CueAudio {
  /** The audio clock, in seconds. */
  readonly currentTime: number;
  resume(): Promise<void>;
  /** The audio-clock time of the sound leaving the speakers at a moment of `performance.now()`. */
  heardTime(perfMs: number): number;
  /** Start a lesson's tracks. Replaces any already playing. */
  startSession(session: CueSession): void;
  stopSession(): void;
  /** Whether the tracks are heard, and the player's own deck over them (its second track, or its pads). */
  setOn(on: { readonly music: boolean; readonly mine: boolean }): void;
  /** A button went down: `time` is when the sound can act on it, `heard` the beat it belongs to. */
  press(role: string, time: number, heard: number): void;
  /** The tempo lesson: run the player's track at `rate` until `until`, then at `base`. */
  setRate(rate: number, base: number, until: number): void;
  /** One metronome click at a time on the audio clock. */
  click(time: number, accent: boolean): void;
  close(): void;
}

const LOOP_BEATS = 4; // what Loop On/Off gives in the page
const LEVEL = 0.4;
const EDGE = 0.004; // seconds up and down, so starting mid-sound does not click
/** One note for each pad: a D chord and up. */
const PAD_NOTES: readonly number[] = [293.66, 369.99, 440, 587.33, 659.25, 739.99, 880, 987.77];

interface Voice {
  readonly source: AudioBufferSourceNode;
  stop(time: number): void;
}

interface Playing {
  readonly session: CueSession;
  readonly music: GainNode;
  readonly mine: GainNode;
  readonly sources: Set<AudioBufferSourceNode>;
  press(role: string, time: number, heard: number): void;
  /** The tempo lesson's second track. */
  readonly own: Voice | null;
}

export async function createCueAudio(): Promise<CueAudio> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  let playing: Playing | null = null;
  let on = { music: true, mine: true };

  /** One of the practice loops, repeated to last `bars` bars. */
  const loopBuffer = (which: LoopName, bpm: number, bars = 2): AudioBuffer => {
    const two = makeLoop(ctx.sampleRate, bpm, which);
    const buffer = ctx.createBuffer(1, two.length * (bars / 2), ctx.sampleRate);
    for (let i = 0; i < bars / 2; i++) buffer.copyToChannel(two, 0, i * two.length);
    return buffer;
  };

  const startSession = (session: CueSession) => {
    stopSession();
    const { bpm, beatZero } = session;
    const beatSec = 60 / bpm;
    const sources = new Set<AudioBufferSourceNode>();
    const bus = (heard: boolean): GainNode => {
      const gain = ctx.createGain();
      gain.gain.value = heard ? 1 : 0;
      gain.connect(ctx.destination);
      return gain;
    };
    const music = bus(on.music);
    const mine = bus(on.mine);

    const play = (buffer: AudioBuffer, out: GainNode, { at, offset = 0, loop = "all" }: { at: number; offset?: number; loop?: "all" | "none" | { start: number; end: number } }): Voice => {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = loop !== "none";
      if (typeof loop === "object") {
        source.loopStart = loop.start;
        source.loopEnd = loop.end;
      }
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(LEVEL, at + EDGE);
      source.connect(gain).connect(out);
      source.start(at, offset);
      sources.add(source);
      source.onended = () => sources.delete(source);
      return {
        source,
        stop(time) {
          gain.gain.setValueAtTime(LEVEL, time);
          gain.gain.linearRampToValueAtTime(0, time + EDGE);
          source.stop(time + EDGE + 0.002);
        },
      };
    };

    const countIn = beatZero - COUNT_IN * beatSec;
    const beatOf = (time: number) => (time - beatZero) / beatSec;
    let press: Playing["press"] = () => {};
    let own: Voice | null = null;

    if (session.sound === "loops") {
      const buffer = loopBuffer("in", bpm, 16);
      const track: LoopTrack = createLoopTrack();
      let voice = play(buffer, music, { at: countIn, loop: "none" });
      // The track starts with the count-in, so beat 0 is a bar into it.
      const placeOf = (beat: number) => Math.max(0, (beat + COUNT_IN) * beatSec);
      press = (role, time, heard) => {
        const now = beatOf(time);
        if (role === "deck.loop") track.toggle(heard, now, LOOP_BEATS);
        else if (role === "deck.loopHalve" && track.loop()) track.halve(now);
        else return;
        const loop = track.loop();
        voice.stop(time);
        voice = play(buffer, music, {
          at: time,
          offset: placeOf(track.at(now)),
          loop: loop ? { start: placeOf(loop.start), end: placeOf(loop.start + loop.length) } : "none",
        });
      };
    } else {
      play(loopBuffer("out", bpm), music, { at: countIn });
    }

    if (session.sound === "start") {
      const buffer = loopBuffer("in", bpm);
      let deck: Voice | null = null;
      press = (_role, time, heard) => {
        if (deck) {
          deck.stop(time);
          deck = null;
        } else {
          deck = play(buffer, mine, { at: time, offset: Math.max(0, beatOf(time) - heard) * beatSec });
        }
      };
    } else if (session.sound === "hot-cues") {
      press = (role, time) => {
        const hz = PAD_NOTES[Number(role.slice(-1)) - 1];
        if (hz === undefined) return;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, time);
        gain.gain.linearRampToValueAtTime(0.3, time + 0.003);
        gain.gain.exponentialRampToValueAtTime(0.0005, time + 0.35);
        gain.connect(mine);
        for (const [type, ratio] of [["triangle", 1], ["sine", 2]] as const) {
          const osc = ctx.createOscillator();
          osc.type = type;
          osc.frequency.value = hz * ratio;
          osc.connect(gain);
          osc.start(time);
          osc.stop(time + 0.36);
        }
      };
    } else if (session.sound === "tempo") {
      own = play(loopBuffer(session.sameKick ? "in" : "tick", bpm), music, { at: beatZero });
      own.source.playbackRate.value = session.rate;
    }

    playing = { session, music, mine, sources, press, own };
  };

  const stopSession = () => {
    if (!playing) return;
    playing.music.disconnect();
    playing.mine.disconnect();
    for (const source of playing.sources) source.stop();
    playing = null;
  };

  return {
    get currentTime() {
      return ctx.currentTime;
    },
    resume: () => ctx.resume(),
    heardTime: (perfMs) => heardTime(ctx, perfMs),
    startSession,
    stopSession,

    setOn(next) {
      on = { music: next.music, mine: next.mine };
      playing?.music.gain.setTargetAtTime(on.music ? 1 : 0, ctx.currentTime, 0.02);
      playing?.mine.gain.setTargetAtTime(on.mine ? 1 : 0, ctx.currentTime, 0.02);
    },

    press: (role, time, heard) => playing?.press(role, time, heard),

    setRate(rate, base, until) {
      const speed = playing?.own?.source.playbackRate;
      if (!speed) return;
      const now = ctx.currentTime;
      // Catch up for a moment, then hold, so a late frame cannot make it run on.
      speed.cancelScheduledValues(now);
      speed.setValueAtTime(rate, now);
      speed.setValueAtTime(base, Math.max(now, until));
    },

    click: (time, accent) => scheduleClick(ctx, time, accent, 0.25),

    close() {
      stopSession();
      void ctx.close();
    },
  };
}
