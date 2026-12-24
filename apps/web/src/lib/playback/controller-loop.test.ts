import { describe, expect, it } from "vitest";

import {
  TRACKS,
  TRANSITIONS,
  type WorkspaceSetItem,
  type WorkspaceTransition,
} from "../workspace-data.js";
import { TransportController } from "./controller.js";
import type { LoopRegion } from "./loop.js";
import {
  buildPlan,
  songSecondsAt,
  soundingAt,
  type PlaybackEntry,
  type PlaybackPlan,
} from "./plan.js";

/** The transport going round a loop. What it asks of the engine, on a clock of its own. */

function entry(index: number, start: number, end: number, over: Partial<PlaybackEntry> = {}): PlaybackEntry {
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
    medium: "file",
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    beatSeconds: 0.5,
    effects: [],
    mixOut: null,
    silentBecause: null,
    ...over,
  };
}
const silent = { medium: null, silentBecause: "its file is missing" } as const;
const planOf = (...entries: PlaybackEntry[]): PlaybackPlan => ({
  entries,
  totalSeconds: Math.max(0, ...entries.map((e) => e.endSeconds)),
});
const TWO = planOf(entry(0, 0, 100), entry(1, 100, 200));
const region = (startSeconds: number, endSeconds: number) => ({ startSeconds, endSeconds });

function harness(plan: PlaybackPlan = TWO) {
  let nowMs = 0;
  const said: string[] = [];
  const failures: string[] = [];
  const syncs: Array<{ at: number; playing: boolean; jumped: boolean; plan: PlaybackPlan }> = [];
  const engine = { heardAt: null as number | null, isTooSoon: false };
  let resets = 0;
  const controller = new TransportController({
    engine: {
      sync: (heard, at, playing, _now, jumped = false) =>
        syncs.push({ at, playing, jumped, plan: heard }),
      reset: () => {
        resets += 1;
      },
      get heardAt() {
        return engine.heardAt;
      },
      get isTooSoon() {
        return engine.isTooSoon;
      },
    },
    now: () => nowMs,
    startTicking: () => () => undefined,
    announce: (message) => said.push(message),
    announceFailure: (message) => failures.push(message),
    onChange: () => undefined,
  });
  controller.setPlan(plan, "Friday");
  return {
    controller,
    engine,
    said,
    failures,
    syncs,
    resets: () => resets,
    pass: (seconds: number) => {
      nowMs += seconds * 1000;
      controller.tick();
    },
    /** Time that no tick has seen yet. */
    wait: (seconds: number) => {
      nowMs += seconds * 1000;
    },
    at: () => controller.snapshot().positionSeconds,
    loop: () => controller.snapshot().loop,
    status: () => controller.snapshot().status,
  };
}

describe("setting a loop", () => {
  it("is on, and no longer than the set", () => {
    const { controller, loop } = harness();
    expect(controller.setLoop(region(180, 260))).toBeNull();
    expect(loop()).toEqual({
      ...region(180, 200),
      isOn: true,
      refusal: null,
      isApproximate: false,
    });
  });

  it("keeps the one there was when the new one is refused", () => {
    const { controller, loop } = harness();
    controller.setLoop(region(80, 96));
    expect(controller.setLoop(region(80, 80.2))).toMatch(/at least a beat/);
    expect(loop()).toMatchObject(region(80, 96));
  });

  it("stays off when one that is off is moved", () => {
    const { controller, loop } = harness();
    controller.setLoop(region(80, 96));
    controller.turnLoop(false);
    controller.setLoop(region(80, 112));
    expect(loop()).toMatchObject({ endSeconds: 112, isOn: false });
    controller.setLoop(region(80, 104), true);
    expect(loop()).toMatchObject({ endSeconds: 104, isOn: true });
  });
});

describe("playing round a loop", () => {
  it("starts at its start, or at the cursor inside it", () => {
    const { controller, at } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    expect(at()).toBe(80);
    controller.stop();
    // Stop goes back to where Play started, which was the loop's start.
    expect(at()).toBe(80);
    controller.seek(90);
    controller.play();
    expect(at()).toBe(90);
    controller.stop();
    controller.seek(120);
    controller.play();
    expect(at()).toBe(80);
  });

  it("goes back by as much as it is over, however late the tick", () => {
    const { controller, pass, at, syncs } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    pass(15.9);
    pass(0.25);
    expect(at()).toBeCloseTo(80.15, 9);
    expect(syncs.at(-1)).toMatchObject({ jumped: true, playing: true });
    // A page that was held up for three passes and a bit.
    pass(16 * 3 + 2);
    expect(at()).toBeCloseTo(82.15, 9);
  });

  it("does not run late, pass after pass", () => {
    const { controller, pass, at } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    for (let tick = 0; tick < 16 * 10 * 20 + 40; tick += 1) pass(0.05);
    expect(at()).toBeCloseTo(82, 6);
  });

  it("gives the engine the plan as the loop has it, the same one at every step", () => {
    const { controller, pass, syncs } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    pass(1);
    pass(1);
    const plans = new Set(syncs.map(({ plan }) => plan));
    expect(plans.size).toBe(1);
    expect([...plans][0]).toMatchObject({
      isRegion: true,
      repeatFromSeconds: 80,
      totalSeconds: 96,
    });
  });

  it("goes by the engine's clock while that has one", () => {
    const { controller, engine, pass, at, syncs } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    engine.heardAt = 95.99;
    pass(0.05);
    expect(at()).toBe(95.99);
    // It has gone round already, so nobody is told to jump.
    engine.heardAt = 80.04;
    pass(3);
    expect(at()).toBe(80.04);
    expect(syncs.at(-1)).toMatchObject({ jumped: false });
  });

  it("plays into it from before, and past it without going back", () => {
    const { controller, pass, at } = harness();
    controller.setLoop(region(80, 96));
    controller.playFrom(78);
    pass(3);
    expect(at()).toBeCloseTo(81);
    pass(16);
    expect(at()).toBeCloseTo(81);
    controller.seek(120);
    pass(5);
    expect(at()).toBeCloseTo(125);
  });

  it("goes to the end of the set once it is turned off", () => {
    const { controller, pass, at, status } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    pass(10);
    controller.turnLoop(false);
    expect(at()).toBeCloseTo(90);
    pass(20);
    expect(at()).toBeCloseTo(110);
    pass(100);
    expect(status()).toBe("stopped");
  });

  it("goes to its start when it is turned on behind the playhead, and when its end is moved behind it", () => {
    const { controller, pass, at } = harness();
    controller.setLoop(region(80, 96), false);
    controller.playFrom(120);
    controller.turnLoop(true);
    expect(at()).toBe(80);
    pass(12);
    controller.setLoop(region(80, 90));
    expect(at()).toBe(80);
    pass(3);
    // And stays where it is when it is still inside.
    controller.setLoop(region(80, 88));
    expect(at()).toBeCloseTo(83);
  });

  it("pauses and goes on where it was", () => {
    const { controller, pass, at } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    pass(18);
    controller.pause();
    expect(at()).toBeCloseTo(82);
    controller.play();
    pass(1);
    expect(at()).toBeCloseTo(83);
  });

  it("has come round when it is stopped between the end of a pass and the next tick", () => {
    const stops: Array<[string, (controller: TransportController) => void]> = [
      ["pause", (controller) => controller.pause()],
      ["interrupted", (controller) => controller.interrupted("Paused in Spotify.")],
      ["hold", (controller) => controller.hold("Spotify is gone.")],
    ];
    for (const [name, stop] of stops) {
      const { controller, pass, wait, at } = harness();
      controller.setLoop(region(80, 96));
      controller.play();
      pass(15.99);
      wait(0.03);
      stop(controller);
      expect(at(), name).toBeCloseTo(80.02);
      controller.play();
      pass(1);
      expect(at(), name).toBeCloseTo(81.02);
    }
  });

  it("stays in the loop when it is moved at that moment", () => {
    const { controller, pass, wait, at } = harness();
    controller.setLoop(region(80, 96));
    controller.play();
    pass(15.99);
    wait(0.03);
    controller.setLoop(region(80, 95));
    expect(at()).toBeCloseTo(80.02);
  });

  it("goes on from where it was paused, past the loop too, and from a stop at the loop's start", () => {
    const { controller, pass, at, said } = harness();
    controller.setLoop(region(80, 96));
    controller.playFrom(120);
    pass(5);
    controller.pause();
    controller.play();
    expect(at()).toBe(125);
    expect(said.at(-1)).toBe("Playing from 2:05.");
    pass(1);
    expect(at()).toBe(126);
    // Put somewhere while paused, that is where it goes on.
    controller.pause();
    controller.seek(40);
    controller.play();
    expect(at()).toBe(40);
    // Which is before the loop, so it plays into it.
    pass(57);
    expect(at()).toBe(81);
    controller.stop();
    controller.seek(120);
    controller.play();
    expect(at()).toBe(80);
  });

  it("comes round when a song in it runs out early", () => {
    const { controller, pass, at } = harness();
    controller.setLoop(region(80, 100));
    controller.play();
    pass(10);
    controller.songEnded(100);
    expect(at()).toBe(80);
  });

  it("stops, and says why, when it is past the end of the audio the song really has", () => {
    const { controller, pass, failures, status } = harness();
    controller.setLoop(region(80, 100));
    controller.play();
    pass(0.05);
    controller.songEnded(100);
    // Once can be a song that was edited under the playhead.
    expect(status()).toBe("playing");
    pass(0.55);
    controller.songEnded(100);
    expect(status()).toBe("stopped");
    expect(failures).toEqual(["Nothing in the loop can be played. Move the loop, or turn it off."]);
  });

  it("gives the loop another go once it has been moved", () => {
    const { controller, pass, status } = harness();
    controller.setLoop(region(80, 100));
    controller.play();
    pass(0.05);
    controller.songEnded(100);
    controller.setLoop(region(60, 90));
    pass(0.05);
    controller.songEnded(100);
    expect(status()).toBe("playing");
  });

  it("goes on round one that has a little of the song in it", () => {
    const { controller, pass, status } = harness();
    controller.setLoop(region(80, 100));
    controller.play();
    for (let time = 0; time < 5; time += 1) {
      pass(1.5);
      controller.songEnded(100);
    }
    expect(status()).toBe("playing");
  });
});

describe("a loop with a song on Spotify in it that is over too soon", () => {
  const streamed = { medium: "spotify" } as const;
  const plan = planOf(entry(0, 0, 100, streamed), entry(1, 100, 200));

  it("stops in the middle of a pass when Spotify may not play again for long, and says why", () => {
    const { controller, engine, pass, failures, status, at } = harness(plan);
    controller.setLoop(region(80, 100));
    controller.playFrom(90);
    pass(6);
    expect(status()).toBe("playing");
    engine.isTooSoon = true;
    pass(0.05);
    expect(status()).toBe("stopped");
    expect(at()).toBe(90);
    expect(failures).toEqual([expect.stringMatching(/^The loop has stopped\. A song in it is over/)]);
  });

  it("stops at the end of the first whole pass, and says why", () => {
    const { controller, pass, failures, status } = harness(plan);
    controller.setLoop(region(80, 100));
    controller.play();
    pass(6);
    controller.songEnded(100);
    expect(status()).toBe("stopped");
    expect(failures).toEqual([
      "The loop has stopped. A song in it is over sooner than your library says, and what is left " +
        "is under 10 seconds, which is too short with a Spotify song in it. " +
        "Move the loop, or turn it off.",
    ]);
  });

  it("does not count a pass that was begun in the middle, paused in or moved in", () => {
    const { controller, pass, at, status } = harness(plan);
    controller.setLoop(region(80, 100));
    controller.playFrom(95);
    pass(5);
    expect(at()).toBe(80);
    pass(2);
    controller.pause();
    controller.play();
    pass(1);
    controller.songEnded(100);
    pass(1);
    controller.seek(97);
    pass(3);
    expect(at()).toBe(80);
    expect(status()).toBe("playing");
    for (let time = 0; time < 5; time += 1) pass(20);
    expect(status()).toBe("playing");
    pass(9);
    controller.songEnded(100);
    expect(status()).toBe("stopped");
  });

  it("goes on round what can still be heard, when that is long enough", () => {
    const { controller, pass, failures, loop, status } = harness(plan);
    controller.setLoop(region(88, 110));
    controller.play();
    pass(1);
    // Found out without an edit: a file that would not load.
    controller.correctPlan(planOf(entry(0, 0, 100, streamed), entry(1, 100, 200, silent)), "Friday");
    expect(failures).toEqual([]);
    for (let tick = 0; tick < 40; tick += 1) pass(1);
    // Twelve seconds of it are heard.
    expect(status()).toBe("playing");
    expect(loop()?.refusal).toBeNull();
  });
});

describe("a loop with nothing to hear in it", () => {
  const plan = planOf(entry(0, 0, 100), entry(1, 100, 200, silent), entry(2, 200, 300));

  it("does not play, and says why", () => {
    const { controller, failures, status } = harness(plan);
    controller.setLoop(region(120, 140));
    controller.play();
    expect(status()).toBe("stopped");
    expect(failures).toEqual(["Nothing in the loop can be played. Move the loop, or turn it off."]);
  });

  it("stops when that comes to be while it plays", () => {
    const { controller, said, failures, status } = harness();
    controller.setLoop(region(120, 140));
    controller.play();
    said.length = 0;
    controller.setPlan(planOf(entry(0, 0, 100), entry(1, 100, 200, silent)), "Friday");
    expect(status()).toBe("stopped");
    expect(failures).toHaveLength(1);
    expect(said).toEqual([]);
  });

  it("says once what it passes over, and not at every pass", () => {
    const { controller, pass, said, at } = harness(plan);
    controller.setLoop(region(90, 210));
    controller.play();
    for (let tick = 0; tick < 60; tick += 1) pass(1);
    expect(said.filter((each) => each.includes("Track 1"))).toHaveLength(1);
    expect(at()).toBeCloseTo(90);
  });
});

describe("a loop when the set is edited", () => {
  const shorter = planOf({ ...entry(1, 0, 100), index: 0 });

  it("goes with its music, and so does the playhead in it", () => {
    const { controller, pass, at, loop, status } = harness();
    controller.setLoop(region(120, 136));
    controller.play();
    pass(5);
    controller.setPlan(shorter, "Friday");
    expect(loop()).toMatchObject({ ...region(20, 36), isOn: true });
    expect(at()).toBeCloseTo(25);
    expect(status()).toBe("playing");
    controller.setPlan(TWO, "Friday");
    expect(loop()).toMatchObject(region(120, 136));
    expect(at()).toBeCloseTo(125);
    controller.stop();
    expect(at()).toBe(120);
  });

  const THREE = planOf(entry(0, 0, 100), entry(1, 100, 200), entry(2, 200, 300));
  const withoutOne = planOf(entry(0, 0, 100), { ...entry(2, 100, 200), index: 1 });

  it("is gone with its song and is back with it, and the playhead with it", () => {
    const { controller, pass, at, loop, status } = harness(THREE);
    controller.setLoop(region(120, 136));
    const was = loop();
    controller.play();
    pass(5);
    controller.setPlan(withoutOne, "Friday");
    expect(loop()).toBeNull();
    expect(status()).toBe("playing");
    // The song after it is played, and not round and round.
    expect(at()).toBe(100);
    pass(40);
    expect(at()).toBe(140);
    controller.setPlan(THREE, "Friday");
    expect(loop()).toEqual(was);
    expect(at()).toBeCloseTo(125);
    controller.stop();
    expect(at()).toBe(120);
  });

  it("is back with its song while nothing plays, and off when it was off", () => {
    const { controller, at, loop } = harness(THREE);
    // Its last bars, up to where the next song comes in.
    controller.setLoop(region(184, 200), false);
    controller.seek(190);
    controller.setPlan(withoutOne, "Friday");
    expect(loop()).toBeNull();
    expect(at()).toBe(190);
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject({ ...region(184, 200), isOn: false });
    expect(at()).toBe(190);
  });

  it("stays in the second part of a split song when the two are joined, and the playhead too", () => {
    const parts = planOf(
      entry(0, 0, 100),
      entry(1, 100, 150, { audioSeconds: 100 }),
      entry(2, 150, 200, { trackId: "t1", inSeconds: 50, audioSeconds: 100 }),
      entry(3, 200, 300),
    );
    const joined = planOf(entry(0, 0, 100), entry(1, 100, 200), entry(3, 200, 300, { index: 2 }));
    const { controller, pass, at, loop } = harness(parts);
    controller.setLoop(region(160, 176));
    controller.play();
    pass(5);
    controller.setPlan(joined, "Friday");
    expect(loop()).toMatchObject(region(160, 176));
    expect(at()).toBeCloseTo(165);
    pass(13);
    expect(at()).toBeCloseTo(162);
    // The join undone, and done again.
    controller.setPlan(parts, "Friday");
    expect(loop()).toMatchObject(region(160, 176));
    controller.setPlan(joined, "Friday");
    expect(loop()).toMatchObject(region(160, 176));
    expect(at()).toBeCloseTo(162);
  });

  it("is as long as it was once the half of it that was taken out is back", () => {
    const { controller, loop } = harness(THREE);
    controller.setLoop(region(90, 110));
    controller.setPlan(withoutOne, "Friday");
    expect(loop()).toMatchObject(region(90, 100));
    // Turned off meanwhile, which is not a new loop.
    controller.turnLoop(false);
    // And back behind a song that is longer now.
    controller.setPlan(
      planOf(entry(0, 0, 130), entry(1, 130, 230), entry(2, 230, 330)),
      "Friday",
    );
    expect(loop()).toMatchObject({ isOn: false });
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject({ ...region(90, 110), isOn: false });
  });

  it("comes back a step at a time, as it went", () => {
    const { controller, pass, at, loop } = harness(THREE);
    controller.setLoop(region(90, 110));
    controller.play();
    pass(4);
    controller.setPlan(withoutOne, "Friday");
    expect(loop()).toMatchObject(region(90, 100));
    expect(at()).toBeCloseTo(94);
    // And then the song that the rest of it is in.
    const onlyLast = planOf({ ...entry(2, 0, 100), index: 0 });
    controller.setPlan(onlyLast, "Friday");
    expect(loop()).toBeNull();
    expect(at()).toBe(0);
    pass(3);
    controller.setPlan(withoutOne, "Friday");
    expect(loop()).toMatchObject(region(90, 100));
    expect(at()).toBeCloseTo(94);
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject(region(90, 110));
    expect(at()).toBeCloseTo(94);

    // Both at once, as when the set is read again.
    controller.setPlan(withoutOne, "Friday");
    controller.setPlan(onlyLast, "Friday");
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject(region(90, 110));
    expect(at()).toBeCloseTo(94);
  });

  it("is back after a stop too, with the cursor where Play had started", () => {
    const { controller, pass, at, loop } = harness(THREE);
    controller.setLoop(region(120, 136));
    controller.play();
    pass(5);
    controller.setPlan(withoutOne, "Friday");
    pass(4);
    controller.stop();
    expect(at()).toBe(100);
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject(region(120, 136));
    expect(at()).toBe(120);

    // Not when the cursor was put somewhere since.
    controller.play();
    pass(5);
    controller.setPlan(withoutOne, "Friday");
    controller.stop();
    controller.seek(100.5);
    controller.setPlan(THREE, "Friday");
    expect(at()).toBe(100.5);
  });

  /**
   * Any loop, and any few edits. What is asked of it is worked out here from
   * what is heard, a sample every half second, and not from how it is done.
   */
  it.each([
    ["files", "stopped"],
    ["files and songs on Spotify", "playing"],
  ] as const)("keeps to its own music through any edits, over %s, while %s", (over, how) => {
    let seed = 11;
    /** The same numbers every time. */
    const upTo = (count: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * count);
    };
    const isMixed = over !== "files";
    const songs = ["a", "b", "c", "d", ...[1, 2, 3, 4, 5, 6].map((n) => `new-${n}`)].map(
      (id, at) => ({
        ...TRACKS[0]!,
        id,
        title: id,
        bpm: 120,
        durationSeconds: 100,
        isDemo: false,
        ...(isMixed && at % 3 > 0
          ? { source: "streaming" as const, streamingProvider: "spotify" as const }
          : { source: "local" as const }),
      }),
    );
    type Edited = { items: WorkspaceSetItem[]; mixes: WorkspaceTransition[] };
    const planned = ({ items, mixes }: Edited) =>
      buildPlan(
        { id: "set", name: "Friday", targetBpm: null, targetKey: null, items },
        songs,
        mixes,
        new Map(),
        "ready",
      );
    /** The middle of each half second of a stretch. */
    const momentsOf = ({ startSeconds, endSeconds }: LoopRegion) =>
      Array.from(
        { length: Math.round((endSeconds - startSeconds) * 2) },
        (_, at) => startSeconds + 0.25 + at / 2,
      );
    const placeIn = (entry: PlaybackEntry, seconds: number) =>
      `${entry.trackId} ${songSecondsAt(entry, seconds).toFixed(2)}`;
    const heardIn = (plan: PlaybackPlan, stretch: LoopRegion) =>
      momentsOf(stretch).map((at) => soundingAt(plan, at).map(({ entry }) => placeIn(entry, at)));
    /**
     * The songs that are heard in a loop, as far as they lie in it. Where a mix
     * is played as a cut that is more than what is heard of each.
     */
    const musicIn = (plan: PlaybackPlan, loop: LoopRegion) => {
      const moments = momentsOf(loop);
      const songs = new Set(moments.flatMap((at) => soundingAt(plan, at).map((it) => it.entry)));
      return [...songs].flatMap((song) =>
        moments
          .filter((at) => at > song.startSeconds && at < song.endSeconds)
          .map((at) => placeIn(song, at)),
      );
    };
    const show = (it: LoopRegion | null) =>
      it === null ? "none" : `${it.startSeconds} to ${it.endSeconds}`;
    const kinds = [
      ...["remove", "trim its start", "trim its end", "split", "split and join"],
      ...["move", "insert", "mix"],
    ];

    const wrong: string[] = [];
    let kept = 0;
    for (let run = 0; run < 1500; run += 1) {
      const { controller, loop, pass, at: position, status } = harness(planOf());
      const mixOf = (sourceTrackId: string, targetTrackId: string, id: string) =>
        ({
          ...TRANSITIONS[0]!,
          ...{ id, sourceTrackId, targetTrackId, technique: "blend", bars: 8 },
        }) as WorkspaceTransition;
      let now: Edited = {
        items: ["a", "b", "c", "d"].map((id) => ({ id: `item-${id}`, trackId: id, notes: null })),
        mixes: upTo(3) === 0 ? [mixOf("b", "c", "first")] : [],
      };
      controller.setPlan(planned(now), "Friday");
      const from = upTo(isMixed ? 330 : 370);
      const length = isMixed ? 20 + upTo(25) : 4 + upTo(40);
      if (controller.setLoop(region(from, Math.min(from + length, 384))) !== null) continue;
      if (how === "playing") {
        controller.play();
        pass(1 + upTo(3));
      }
      const steps = [{ now, loop: loop() }];
      const edits: string[] = [];
      /** All that has been in the loop since the DJ made it. */
      const music = new Set(musicIn(planned(now), loop()!));

      /** Makes an edit, and looks at where it leaves the loop. */
      const edit = (next: Edited, name: string) => {
        const was = { loop: loop(), at: position(), plan: planned(now) };
        const isIn = (it: LoopRegion) =>
          position() >= it.startSeconds - 0.002 && position() < it.endSeconds;
        const wasIn = was.loop !== null && was.loop.refusal === null && isIn(was.loop);
        const plan = planned(next);
        controller.setPlan(plan, "Friday");
        now = next;
        edits.push(name);
        steps.push({ now, loop: loop() });
        const is = loop();
        const say = (what: string) =>
          wrong.push(`${from}, ${edits.join(", ")}: ${show(was.loop)}, now ${show(is)}: ${what}`);
        if (is !== null) {
          kept += 1;
          const other = heardIn(plan, is).filter((songs) => !songs.some((song) => music.has(song)));
          if (other.length > 0) say(`round ${other[0]!.join(" and ")}`);
          // What a mix has laid over it is in it from now on.
          for (const song of musicIn(plan, is)) music.add(song);
        } else if (was.loop !== null) {
          const mine = new Set(musicIn(was.plan, was.loop));
          const left = heardIn(plan, { startSeconds: 0, endSeconds: plan.totalSeconds })
            .flat()
            .filter((song) => mine.has(song));
          if (left.length > 0) say(`gone, and ${left[0]} is not`);
        }
        if (how === "playing" && wasIn && is !== null) {
          if (!isIn(is) || status() !== "playing") say(`${status()} at ${position()}`);
          pass(0.5);
        }
      };

      for (let count = 1 + upTo(3); count > 0 && now.items.length > 0; count -= 1) {
        const items = [...now.items];
        const at = upTo(items.length);
        const item = items[at]!;
        const kind = kinds[upTo(kinds.length)]!;
        const id = `item-new-${steps.length}`;
        let { mixes } = now;
        if (kind === "remove") items.splice(at, 1);
        if (kind === "trim its start") items[at] = { ...item, inSeconds: upTo(50) };
        if (kind === "trim its end") items[at] = { ...item, outSeconds: 55 + upTo(40) };
        if (kind.startsWith("split")) {
          items.splice(at, 1, { ...item, outSeconds: 52 }, { ...item, id, inSeconds: 52 });
        }
        if (kind === "split and join") {
          edit({ items: [...items], mixes }, `split ${at}`);
          items.splice(at, 2, item);
        }
        if (kind === "move") items.splice(upTo(items.length), 0, items.splice(at, 1)[0]!);
        if (kind === "insert") {
          items.splice(at, 0, { id, trackId: `new-${steps.length}`, notes: null });
        }
        if (kind === "mix") mixes = [...mixes, mixOf("a", "b", id)];
        edit({ items, mixes }, `${kind} ${at}`);
      }
      // All the way back, and all the way forward again.
      for (const { now: then, loop: was } of [...steps.slice(0, -1).reverse(), ...steps.slice(1)]) {
        controller.setPlan(planned(then), "Friday");
        const is = loop();
        const isSame =
          is === null || was === null
            ? is === was
            : Math.abs(is.startSeconds - was.startSeconds) < 0.002 &&
              Math.abs(is.endSeconds - was.endSeconds) < 0.002;
        if (isSame) continue;
        wrong.push(`${from}, ${edits.join(", ")}, undone: ${show(is)}, was ${show(was)}`);
        break;
      }
    }
    expect(wrong).toEqual([]);
    expect(kept).toBeGreaterThan(1500);
  });

  it("is not put back over one that was set since, or where the playhead was moved to", () => {
    const { controller, pass, at, loop } = harness(THREE);
    controller.setLoop(region(120, 136));
    controller.play();
    pass(5);
    controller.setPlan(withoutOne, "Friday");
    controller.seek(150);
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject(region(120, 136));
    expect(at()).toBe(150);

    controller.setPlan(withoutOne, "Friday");
    controller.setLoop(region(20, 36));
    controller.setPlan(THREE, "Friday");
    expect(loop()).toMatchObject(region(20, 36));

    controller.setLoop(region(120, 136));
    controller.setPlan(withoutOne, "Friday");
    controller.clearLoop();
    controller.setPlan(THREE, "Friday");
    expect(loop()).toBeNull();
  });

  it("is not put back into another set", () => {
    const { controller, loop } = harness(THREE);
    controller.setLoop(region(120, 136));
    controller.setPlan(withoutOne, "Friday");
    controller.open(0);
    controller.setPlan(THREE, "Saturday");
    controller.setPlan(withoutOne, "Saturday");
    controller.setPlan(THREE, "Saturday");
    expect(loop()).toBeNull();
  });

  it("is kept, and not played round, when Spotify has come into it and it is too short", () => {
    const { controller, pass, at, loop } = harness();
    controller.setLoop(region(120, 124));
    controller.play();
    const streamed = planOf(entry(0, 0, 100), entry(1, 100, 200, { medium: "spotify" }));
    controller.setPlan(streamed, "Friday");
    expect(loop()).toMatchObject({ isOn: true, isApproximate: true });
    expect(loop()?.refusal).toMatch(/at least 10 seconds/);
    pass(8);
    expect(at()).toBeCloseTo(128);
  });

  it("is gone when its song turns out to be over before it", () => {
    const { controller, loop } = harness();
    controller.setLoop(region(180, 196));
    controller.correctPlan(planOf(entry(0, 0, 100), entry(1, 100, 180)), "Friday");
    expect(loop()).toBeNull();
  });

  it("is gone with the end of the set it was in", () => {
    const { controller, loop } = harness();
    controller.setLoop(region(180, 196));
    controller.setPlan(planOf(entry(0, 0, 100)), "Friday");
    expect(loop()).toBeNull();
  });

  it("is given back with its set, whatever the plan was before", () => {
    const { controller, loop } = harness();
    controller.setLoop(region(120, 136));
    const kept = loop();
    controller.open(0);
    controller.setPlan(planOf(entry(0, 0, 50)), "Saturday");
    expect(loop()).toBeNull();
    controller.open(30, kept);
    controller.setPlan(TWO, "Friday");
    expect(loop()).toEqual(kept);
  });
});
