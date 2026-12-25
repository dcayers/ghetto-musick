import { describe, expect, it } from "vitest";

import {
  TransportController,
  type TransportEngine,
  type TransportSnapshot,
} from "./playback/controller.js";
import type { PlaybackEntry, PlaybackMedium, PlaybackPlan } from "./playback/plan.js";
import { afterTick, placeAt, tickOf, type Glide } from "./playhead-glide.js";

function entry(
  index: number,
  start: number,
  end: number,
  medium: PlaybackMedium | null = "file",
): PlaybackEntry {
  return {
    index,
    setItemId: `item-${index}`,
    trackId: `t${index}`,
    title: `Track ${index}`,
    artist: "",
    startSeconds: start,
    endSeconds: end,
    inSeconds: 0,
    audioSeconds: end - start,
    soundFromSeconds: start,
    soundUntilSeconds: end,
    medium,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    beatSeconds: 0.5,
    effects: [],
    mixOut: null,
    silentBecause: medium === null ? "it has no audio file" : null,
  };
}
const planOf = (...entries: PlaybackEntry[]): PlaybackPlan => ({
  entries,
  totalSeconds: Math.max(0, ...entries.map(({ endSeconds }) => endSeconds)),
});
const FILES = planOf(entry(0, 0, 100), entry(1, 100, 200));

const FRAME_MS = 1000 / 60;

/**
 * The transport itself, with a clock and ticks made by hand, and a line drawn
 * at every frame of the time that passes.
 */
function harness(plan: PlaybackPlan) {
  let nowMs = 1000;
  let tick: (() => void) | null = null;
  let glide: Glide | null = null;
  let said!: TransportSnapshot;
  const engine = {
    waiting: false,
    /** Set to have the engine start to wait once the clock has come this far. */
    waitsFrom: Number.POSITIVE_INFINITY,
    sync: ((_, position) => {
      if (position >= engine.waitsFrom) engine.waiting = true;
    }) as TransportEngine["sync"],
    reset: () => undefined,
  };
  const transport = new TransportController({
    engine,
    now: () => nowMs,
    startTicking: (run) => {
      tick = run;
      return () => (tick = null);
    },
    announce: () => undefined,
    announceFailure: () => undefined,
    onChange: (snapshot) => {
      said = snapshot;
      glide = afterTick(glide, tickOf(snapshot, nowMs));
    },
  });
  transport.setPlan(plan, "Friday");

  const place = () => placeAt(glide!, nowMs);
  /** Lets time pass, and answers where the line was at every frame of it. */
  const run = (seconds: number, { everyMs = (): number => 50 } = {}) => {
    const end = nowMs + seconds * 1000;
    let nextTick = nowMs + everyMs();
    let nextFrame = nowMs + FRAME_MS;
    const frames: { atMs: number; seconds: number; said: number }[] = [];
    while (Math.min(nextTick, nextFrame) <= end) {
      nowMs = Math.min(nextTick, nextFrame);
      if (nowMs === nextTick) {
        tick?.();
        nextTick += everyMs();
      } else {
        frames.push({ atMs: nowMs, seconds: place(), said: said.positionSeconds });
        nextFrame += FRAME_MS;
      }
    }
    nowMs = end;
    return frames;
  };
  return { transport, engine, place, run, now: () => nowMs, said: () => said };
}

describe("the playhead between two ticks", () => {
  it("is where the clock is, at every frame, and has not drifted after ten minutes", () => {
    const { transport, run, now } = harness(planOf(entry(0, 0, 4000)));
    transport.play();
    const beganMs = now();
    // Until a tick has shown that the clock goes, it stands where it began.
    expect(run(0.049).every(({ seconds }) => seconds === 0)).toBe(true);
    run(0.1);
    // Ticks are a little early or late, and now and then a good deal.
    let count = 0;
    const everyMs = () => [50, 47, 53, 50, 71, 44][count++ % 6]!;
    for (const seconds of [10, 590]) {
      for (const frame of run(seconds, { everyMs })) {
        expect(Math.abs(frame.seconds - (frame.atMs - beganMs) / 1000)).toBeLessThan(1e-6);
      }
    }
  });

  it("stops where it is paused, and goes back at once with Stop", () => {
    const { transport, run, place, said } = harness(FILES);
    transport.play();
    run(3.02);
    transport.pause();
    expect(place()).toBe(said().positionSeconds);
    expect(new Set(run(1).map(({ seconds }) => seconds))).toEqual(new Set([place()]));
    transport.play();
    run(1);
    transport.stop();
    expect(place()).toBe(0);
    expect(run(0.2).every(({ seconds }) => seconds === 0)).toBe(true);
  });

  it("is where it was put at once, and runs on from there when the clock does", () => {
    const { transport, run, place, now } = harness(FILES);
    transport.play();
    run(3.02);
    for (const to of [150, 20]) {
      transport.seek(to);
      const putAt = now();
      expect(place()).toBe(to);
      for (const { atMs, seconds } of run(1)) {
        // Never past the clock, and never a tick behind it.
        const clock = to + (atMs - putAt) / 1000;
        expect(seconds).toBeLessThanOrEqual(clock + 1e-9);
        expect(seconds).toBeGreaterThan(clock - 0.051);
      }
    }
  });

  it("never goes past the end of a loop, nor of the set", () => {
    const { transport, run } = harness(FILES);
    transport.setLoop({ startSeconds: 10, endSeconds: 14.03 });
    transport.playFrom(10);
    const round = run(20);
    expect(Math.max(...round.map(({ seconds }) => seconds))).toBeLessThanOrEqual(14.03);
    expect(Math.min(...round.map(({ seconds }) => seconds))).toBe(10);
    // It goes back when the clock does.
    for (const { seconds, said } of round) {
      if (seconds < 14.03) expect(Math.abs(seconds - said)).toBeLessThan(0.101);
    }
    transport.clearLoop();
    transport.seek(198.99);
    expect(Math.max(...run(1.2).map(({ seconds }) => seconds))).toBeLessThanOrEqual(200);
  });

  it("stands still while a song waits for Spotify, from its very start", () => {
    const { transport, engine, run, said } = harness(
      planOf(entry(0, 0, 100), entry(1, 100, 200, "spotify"), entry(2, 200, 300)),
    );
    for (const start of [100, 200]) {
      engine.waitsFrom = start;
      transport.playFrom(start - 1.02);
      const before = run(1);
      expect(before.at(-1)!.seconds).toBeGreaterThan(start - 0.06);
      const waiting = run(2);
      const held = said().positionSeconds;
      expect(held).toBeLessThan(start + 0.051);
      // Up to the start of it, and then where the clock says, and nowhere past that.
      for (const { seconds } of waiting) {
        if (seconds > start) expect(seconds).toBe(held);
      }
      expect(waiting.at(-1)!.seconds).toBe(held);

      engine.waitsFrom = Number.POSITIVE_INFINITY;
      engine.waiting = false;
      const after = run(1);
      expect(after.at(-1)!.seconds).toBeGreaterThan(held + 0.85);
      for (const { seconds, said: told } of after) {
        expect(seconds).toBeGreaterThanOrEqual(told);
        expect(seconds).toBeLessThan(told + 0.101);
      }
    }
  });

  it("is no more than a tick ahead when the clock stops with nothing to tell of it", () => {
    // Spotify is asked in the middle of a song too, when that song was edited.
    const { transport, engine, run, said } = harness(planOf(entry(0, 0, 100, "spotify")));
    transport.play();
    run(3.02);
    engine.waitsFrom = 0;
    const places = run(1);
    const held = said().positionSeconds;
    const ahead = places.filter(({ seconds }) => seconds > held);
    expect(Math.max(...places.map(({ seconds }) => seconds))).toBeLessThanOrEqual(held + 0.05);
    expect(ahead.length).toBeLessThanOrEqual(3);
    expect(places.at(-1)!.seconds).toBe(held);
  });

  it("does not run on into a song that is passed over", () => {
    const { transport, run } = harness(
      planOf(entry(0, 0, 10), entry(1, 10, 20, null), entry(2, 20, 30)),
    );
    transport.playFrom(9.03);
    const places = run(2).map(({ seconds }) => seconds);
    expect(places.some((seconds) => seconds > 10 && seconds < 20)).toBe(false);
    expect(places.at(-1)!).toBeGreaterThan(20);
  });

  it("goes on through an edit, which is said between two ticks", () => {
    const { transport, run } = harness(FILES);
    transport.play();
    run(3.02);
    transport.setPlan(planOf(entry(0, 0, 100), entry(1, 100, 180)), "Friday");
    const places = run(0.5);
    for (const [index, { atMs, seconds }] of places.entries()) {
      if (index === 0) continue;
      const before = places[index - 1]!;
      expect(seconds - before.seconds).toBeCloseTo((atMs - before.atMs) / 1000, 6);
    }
  });

  it("does not run on for long when nothing is heard of the clock", () => {
    const { transport, run } = harness(FILES);
    transport.play();
    run(3);
    const left = run(5, { everyMs: () => Number.POSITIVE_INFINITY });
    expect(left.at(-1)!.seconds).toBeCloseTo(3.1, 6);
  });

  it("stands still while two songs that are not in the set are heard", () => {
    const { transport, run, said } = harness(FILES);
    transport.seek(42);
    const pair = planOf(entry(0, 0, 60), entry(1, 30, 90));
    transport.hear({
      transitionId: "mix",
      from: "A",
      into: "B",
      plan: pair,
      startSeconds: 20,
      endSeconds: 70,
      outgoingZeroSeconds: 0,
      inSet: false,
      blocker: null,
      note: null,
    });
    expect(said().status).toBe("playing");
    expect(run(1).every(({ seconds }) => seconds === 42)).toBe(true);
  });
});
