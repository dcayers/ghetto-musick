// `no-inline`: the worklet ships as a file of its own. Left to itself the build
// folds a file this small into a `data:` address, which a page with a content
// security policy would refuse to load as a module.
import workletUrl from "./scratch-worklet.js?url&no-inline";

import { makeAhh } from "./sample.js";
import { DEGREES_PER_SECOND_AT_33 } from "./scratch-engine.js";

/**
 * The sound of a lesson: clicks on the audio clock, and a sample played the
 * way a record plays it (`scratch-worklet.js`).
 *
 * Everything that has to land on time is scheduled on the audio clock rather
 * than fired from a frame callback, and `heardTime` puts a hand movement on
 * that same clock, so a click and the stroke played against it can be
 * compared to the millisecond.
 */
export interface ScratchAudio {
  /** The audio clock, in seconds. */
  readonly currentTime: number;
  resume(): Promise<void>;
  /**
   * The audio-clock time of the sound leaving the speakers at a given moment
   * of `performance.now()`. Any delay the browser does not know about, such
   * as wireless speakers, shows up as playing late.
   */
  heardTime(perfMs: number): number;
  /** Where the record is, in degrees from its start, and how fast it is moving. */
  setRecord(degrees: number, degreesPerSecond: number, gain: number): void;
  /** Open or shut the sound's crossfader now, dropping any cuts still scheduled. */
  setGate(open: boolean): void;
  /** Schedule crossfader changes on the audio clock: [time, 1 open or 0 shut]. */
  scheduleGate(events: readonly (readonly [time: number, value: 0 | 1])[]): void;
  /** One metronome click at a time on the audio clock. */
  click(time: number, accent: boolean): void;
  close(): void;
}

export async function createScratchAudio(): Promise<ScratchAudio> {
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.audioWorklet.addModule(workletUrl);
  const node = new AudioWorkletNode(ctx, "scratch", { numberOfInputs: 0, outputChannelCount: [2] });
  node.connect(ctx.destination);
  node.port.postMessage({ sample: makeAhh(ctx.sampleRate) });

  return {
    get currentTime() {
      return ctx.currentTime;
    },
    resume: () => ctx.resume(),
    heardTime(perfMs) {
      const stamp = ctx.getOutputTimestamp();
      if (stamp.contextTime !== undefined && stamp.performanceTime !== undefined && stamp.performanceTime > 0) {
        return stamp.contextTime + (perfMs - stamp.performanceTime) / 1000;
      }
      return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0) + (perfMs - performance.now()) / 1000;
    },
    setRecord(degrees, degreesPerSecond, gain) {
      node.port.postMessage({
        position: (degrees / DEGREES_PER_SECOND_AT_33) * ctx.sampleRate,
        velocity: degreesPerSecond / DEGREES_PER_SECOND_AT_33,
        gain,
      });
    },
    setGate(open) {
      node.port.postMessage({ fader: open ? 1 : 0, clearFaderEvents: true });
    },
    scheduleGate(events) {
      if (events.length) node.port.postMessage({ faderEvents: events });
    },
    click(time, accent) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = accent ? 1600 : 1100;
      gain.gain.setValueAtTime(0.0001, time);
      gain.gain.exponentialRampToValueAtTime(0.3, time + 0.002);
      gain.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
      osc.connect(gain).connect(ctx.destination);
      osc.start(time);
      osc.stop(time + 0.06);
    },
    close() {
      void ctx.close();
    },
  };
}
