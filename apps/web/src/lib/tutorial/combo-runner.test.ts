import { describe, expect, it } from "vitest";

import type { BlendAudio, ChannelMix } from "./blend-audio.js";
import type { Chain, Routine } from "./combo-engine.js";
import { CHAINS, ROUTINES } from "./combo-lessons.js";
import { createComboRunner, isComboAddress } from "./combo-runner.js";
import type { ComboRunner } from "./combo-runner.js";
import { COMBO_OPTIONS_KEY, COMBO_TAKES_KEY, MAX_ALL_COMBO_TAKES, MAX_COMBO_TAKES, comboChange, loadComboTakes, withComboTakes } from "./combo-takes.js";
import type { ComboTake } from "./combo-takes.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { COUNT_IN } from "./lesson-runner.js";
import type { ScratchAudio } from "./scratch-audio.js";
import type { StorageLike } from "./takes.js";
import { laneRole } from "./transition-engine.js";
import type { LaneKey, Side } from "./transition-engine.js";

/**
 * A whole "put it together" take, start to scorecard, with no deck and no
 * sound: MIDI bytes in, the audio clock a number the test moves.
 */

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

function rig({ storage = memory(), lessonId }: { storage?: StorageLike; lessonId?: string } = {}) {
  let time = 10;
  let now = 0;
  const log = {
    clicks: 0,
    record: { gain: 0, loudest: 0 },
    cuts: [] as (readonly [number, 0 | 1])[],
    mix: {} as Partial<Record<Side, ChannelMix>>,
    playing: false,
    tracksOn: true,
  };
  const clock = {
    get currentTime() {
      return time;
    },
    resume: async () => {},
    heardTime: (perfMs: number) => perfMs / 1000,
    click: () => void log.clicks++,
    close: () => {},
  };
  const scratch: ScratchAudio = Object.assign(Object.create(clock) as typeof clock, {
    setRecord: (_: number, __: number, gain: number) => {
      log.record = { gain, loudest: Math.max(gain, log.record.loudest) };
    },
    setGate: () => {},
    scheduleGate: (events: readonly (readonly [number, 0 | 1])[]) => void log.cuts.push(...events),
  });
  const blend: BlendAudio = Object.assign(Object.create(clock) as typeof clock, {
    startTracks: () => void (log.playing = true),
    stopTracks: () => void (log.playing = false),
    setTracksOn: (on: boolean) => void (log.tracksOn = on),
    mix: (side: Side, channel: ChannelMix) => void (log.mix[side] = channel),
    mixShared: () => {},
    press: () => {},
    spin: () => {},
    isSpinning: () => false,
    levels: () => null,
  });
  const runner = createComboRunner({
    profile: RANE_ONE,
    storage,
    createScratchAudio: async () => scratch,
    createBlendAudio: async () => blend,
    ...(lessonId ? { lessonId } : {}),
    now: () => now,
    today: () => new Date(Date.UTC(2026, 0, 1, 12, 0, 0, now)),
  });
  const at = (seconds: number) => {
    time = seconds;
    now = seconds * 1000;
  };
  return { runner, storage, log, at, time: () => time };
}
type Rig = ReturnType<typeof rig>;

const cc = (channel: number, number: number, value: number) => [0xb0 | (channel - 1), number, value & 0x7f];

function send(runner: ComboRunner, key: LaneKey, place: number, stamp: number) {
  const { side, role } = laneRole(key);
  const address = runner.blend[side][role];
  runner.onMidi(cc(address.channel, address.number, Math.round(place * 127)), stamp);
}

const runOf = (r: Rig) => {
  const { run } = r.runner.getSnapshot();
  if (!run) throw new Error("no lesson");
  return run;
};

interface Hands {
  /** Moves nothing at all. */
  still?: boolean;
  /** Where the hands put a control, when not where the example has it. */
  lane?: (key: LaneKey, beat: number, example: number) => number;
  /** Seen on every pass, with the beat. */
  watch?: (beat: number) => void;
  mode?: "demo" | "take";
}

/** Play the lesson that is open as its example does, as MIDI, until it ends itself. */
async function play(r: Rig, { still = false, lane = (_, __, example) => example, watch, mode = "take" }: Hands = {}) {
  const { runner } = r;
  const run = runOf(r);
  const beatSec = 60 / runner.getSnapshot().bpm;
  const last = new Map<string, number>();
  const move = (beat: number, stamp: number) => {
    if (still || mode === "demo") return;
    if (run.kind === "routine") {
      const { platter, crossfader, ticksPerDegree } = runner.resolved;
      runner.onMidi(cc(platter.channel, platter.number, Math.round((beat < 0 || beat > run.beats ? 0 : run.position(beat)) * ticksPerDegree)), stamp);
      const across = Math.round(runner.exampleFaderAt(run.faderOpen(Math.max(0, beat)) ? 1 : 0) * 127);
      if (last.get("x") !== across) runner.onMidi(cc(crossfader.channel, crossfader.number, across), stamp);
      last.set("x", across);
      return;
    }
    for (const key of run.laneKeys) {
      const value = Math.round(lane(key, beat, run.at(key, Math.max(0, beat))) * 127);
      if (last.get(key) !== value) send(runner, key, value / 127, stamp);
      last.set(key, value);
    }
  };
  move(-COUNT_IN, 0);
  const beatZero = r.time() + 0.2 + COUNT_IN * beatSec;
  await runner.start(mode);
  expect(runner.getSnapshot().mode).toBe(mode);
  for (let beat = -COUNT_IN + 0.01; beat < run.beats + 1; beat += 0.004 / beatSec) {
    const seconds = beatZero + beat * beatSec;
    r.at(seconds);
    move(beat, seconds * 1000);
    if (runner.tick(seconds * 1000) === null) break;
    watch?.(beat);
  }
  expect(runner.getSnapshot().mode).toBe("idle");
}

const OWN = "own?technique=blend&bars=8&bpm=118";

describe("the example, played on the deck", () => {
  for (const { id, name } of [...ROUTINES, ...CHAINS, { id: OWN, name: "a planned blend" }]) {
    for (const deck of ["1", "2"]) {
      it(`${name}, deck ${deck}: is a complete take, and is kept`, async () => {
        const r = rig({ lessonId: id });
        r.runner.setDeck(deck);
        await play(r);
        const { summary, takes, shownId } = r.runner.getSnapshot();
        expect(summary?.complete, `${summary?.headline} ${summary?.focus}`).toBe(true);
        expect(takes).toHaveLength(1);
        expect(takes[0]).toMatchObject({ deck, lesson: runOf(r).id });
        expect(shownId).toBe(takes[0]?.id);
        expect(r.log.playing).toBe(false);
        // Opened again later, the take is there and scores the same.
        const again = rig({ storage: r.storage, lessonId: id }).runner.getSnapshot();
        expect(again.summary).toEqual(summary);
      });
    }
  }
});

describe("a take that is not the example", () => {
  it("one in which nothing came through is shown and not kept", async () => {
    for (const id of ["first-four", "blend-blend"]) {
      const r = rig({ lessonId: id });
      await play(r, { still: true });
      const { summary, takes, shownId } = r.runner.getSnapshot();
      expect(summary?.complete).toBe(false);
      expect(takes).toHaveLength(0);
      expect(shownId).toBeNull();
      expect(r.storage.getItem(COMBO_TAKES_KEY)).toBeNull();
    }
  });

  it("is kept with what to work on, and the next one is compared with it", async () => {
    const r = rig({ lessonId: "blend-sweep" });
    // The second transition's fader never comes up.
    const chain = runOf(r) as Chain;
    const late = chain.legs[1]?.key("in.fader");
    await play(r, { lane: (key, beat, example) => (key === late && beat > (chain.legs[1]?.start ?? 0) ? 0 : example) });
    const first = r.runner.getSnapshot();
    expect(first.summary?.complete).toBe(false);
    expect(first.summary?.focus).toBeTruthy();
    r.at(r.time() + 5);
    await play(r);
    const { takes, summary } = r.runner.getSnapshot();
    expect(takes).toHaveLength(2);
    expect(summary?.complete).toBe(true);
    expect(r.runner.live.compare?.id).toBe(first.shownId);
  });

  it("stopped part way is not kept", async () => {
    const r = rig({ lessonId: "first-four" });
    await r.runner.start("take");
    r.runner.stop();
    expect(r.runner.getSnapshot()).toMatchObject({ mode: "idle", takes: [], summary: null });
  });
});

describe("what the page shows as it plays", () => {
  it("a chain: the channels swap roles, and the gap says what to turn back until it is", async () => {
    const chain = CHAINS.find((c) => c.gaps[0]?.resets.length);
    const gap = chain?.gaps[0];
    if (!chain || !gap) throw new Error("no chain has anything to turn back");
    const r = rig({ lessonId: chain.id });
    const words = (beat: number | null) => r.runner.rolesAt(beat).map((role) => role.words);
    expect(words(null)).toEqual(["GOING OUT", "COMING IN"]);
    expect(words(gap.from + 1)).toEqual(["IN NEXT", "OUT NEXT"]);
    expect(words(gap.to + 1)).toEqual(["COMING IN", "GOING OUT"]);

    const said = new Set<string>();
    let targetsInGap = 0;
    let targetsInLeg = 0;
    await play(r, {
      watch: (beat) => {
        const targets = r.runner.stepTargets(beat).length;
        if (beat > gap.from + 0.1 && beat < gap.to - 0.1) {
          said.add(r.runner.placeAt(beat).doing.split(":")[0] ?? "");
          targetsInGap = Math.max(targetsInGap, targets);
        } else if (beat < gap.from - 0.1 || beat > gap.to + 0.1) targetsInLeg = Math.max(targetsInLeg, targets);
      },
    });
    expect([...said]).toEqual(["get ready", "ready"]);
    expect(targetsInGap).toBeGreaterThan(0);
    expect(targetsInLeg).toBe(0);
  });

  it("a routine names the part it is in and counts down to the next", () => {
    const r = rig({ lessonId: "first-four" });
    const run = runOf(r) as Routine;
    const [first, second] = run.parts;
    if (!first || !second) throw new Error("a routine has two parts at least");
    expect(r.runner.placeAt(-1.5).text).toBe("Count-in 3");
    expect(r.runner.placeAt(first.end - 1.5).doing).toBe(`${first.name} · ${second.name.toLowerCase()} in 2`);
    expect(run.steps[r.runner.placeAt(second.start).step]).toMatchObject({ part: 1 });
    expect(r.runner.placeAt(run.beats).text).toBe("Done");
  });

  it("before starting, every target is a part of the picture", () => {
    for (const { id } of [...ROUTINES, ...CHAINS]) {
      const { runner } = rig({ lessonId: id });
      const targets = runner.stepTargets(null);
      expect(targets.length).toBeGreaterThan(0);
      for (const t of [...targets, ...runner.guideTargets(3)]) expect(RANE_ONE.layout.parts[t.part], t.part).toBeDefined();
      for (const part of runner.focus()) expect(RANE_ONE.layout.parts[part], part).toBeDefined();
    }
  });
});

describe("the example", () => {
  it("a routine sounds its scratches, cuts them where the fader shuts, and ends itself", async () => {
    const r = rig({ lessonId: "first-four" });
    await play(r, { mode: "demo" });
    expect(r.log.record).toEqual({ gain: 0, loudest: 1 });
    expect(r.log.cuts).toHaveLength((runOf(r) as Routine).faderStretches.length * 2);
    expect(r.runner.getSnapshot().takes).toHaveLength(0);
  });

  it("with every sound turned off, nothing is heard", async () => {
    const r = rig({ lessonId: "first-four" });
    r.runner.setOptions({ clicks: false, exampleSound: false, tracks: false, countInClicks: false });
    await play(r, { mode: "demo" });
    expect(r.log.record.loudest).toBe(0);
    r.runner.pickLesson("blend-blend");
    await play(r, { mode: "demo" });
    expect(r.log).toMatchObject({ clicks: 0, tracksOn: false });
  });

  it("keeps each track on its own channel all the way through a chain", async () => {
    const r = rig({ lessonId: "blend-blend" });
    const chain = runOf(r) as Chain;
    const heard = new Map<number, number | undefined>();
    await play(r, { mode: "demo", watch: (beat) => void heard.set(Math.round(beat), r.log.mix.in?.fader) });
    expect(heard.get(0)).toBeCloseTo(chain.at("in.fader", 0), 1);
    // Up in the gap: the track that came in is the one playing.
    expect(heard.get((chain.gaps[0]?.from ?? 0) + 2)).toBeCloseTo(1, 1);
  });
});

describe("a transition from the player's own set", () => {
  it("opens from an address, at the tempo it was planned at", () => {
    const { runner } = rig({ lessonId: OWN });
    expect(runner.getSnapshot()).toMatchObject({ kind: "own", bpm: 118, address: OWN });
    expect((runOf({ runner } as Rig) as Chain).legs[0]?.lesson.bars).toBe(8);
    runner.setBpm(100);
    expect(runner.getSnapshot().bpm).toBe(118);
  });

  it("one that cannot be made says why, and another can be made after it", () => {
    const { runner } = rig({ lessonId: "own?technique=yodel&bars=8&bpm=118" });
    expect(runner.getSnapshot().run).toBeNull();
    expect(runner.getSnapshot().made?.problem).toBeTruthy();
    expect(runner.getSnapshot().takes).toEqual([]);
    expect(runner.placeAt(0).text).toBe("");
    runner.pickRecipe({ technique: "blend", bars: 8, bpm: 118 });
    expect(runner.getSnapshot().run).not.toBeNull();
  });

  it("only its own addresses are taken", () => {
    expect(["own", OWN, "first-four", "blend-sweep"].every(isComboAddress)).toBe(true);
    expect(["", "blend", "crab", "owner", "mixer"].some(isComboAddress)).toBe(false);
  });
});

describe("what is kept", () => {
  it("nothing changes while a lesson is being played", async () => {
    const { runner } = rig({ lessonId: "blend-blend" });
    await runner.start("take");
    const before = runner.getSnapshot();
    runner.pickLesson("first-four");
    runner.pickRecipe({ technique: "blend", bars: 8, bpm: 118 });
    runner.setDeck("2");
    runner.setBpm(124);
    expect(runner.getSnapshot()).toBe(before);
  });

  it("odd storage is set aside, and the hands' sound always starts off", () => {
    const storage = memory();
    storage.setItem(COMBO_OPTIONS_KEY, JSON.stringify({ handsSound: true, clicks: false, guide: "yes" }));
    storage.setItem(COMBO_TAKES_KEY, JSON.stringify({ [RANE_ONE.id]: { "routine:first-four": [{ id: 1, kind: "routine" }] } }));
    const { runner } = rig({ storage, lessonId: "first-four" });
    expect(runner.getSnapshot().options).toMatchObject({ handsSound: false, clicks: false, guide: true });
    expect(runner.getSnapshot().takes).toEqual([]);
    expect(loadComboTakes(null).file).toEqual({});
  });

  it("the oldest takes go first, per lesson and over all of them", () => {
    const take = (id: number) => ({ id }) as ComboTake;
    let file = {};
    for (let lesson = 0; lesson < 8; lesson++) {
      file = withComboTakes(file, "p", `l${lesson}`, Array.from({ length: 25 }, (_, i) => take(lesson * 100 + i)));
    }
    const kept = (file as Record<string, Record<string, ComboTake[]>>).p ?? {};
    expect(kept.l7).toHaveLength(MAX_COMBO_TAKES);
    expect(kept.l7?.[0]?.id).toBe(705);
    expect(Object.values(kept).flat()).toHaveLength(MAX_ALL_COMBO_TAKES);
    expect(kept.l0).toEqual([]);
  });

  it("a change is worth a word only when it is big enough", () => {
    const cell = (unit: string, distance: number) => ({ key: "a", label: "", value: "", rating: 0 as const, unit, distance });
    const before = (unit: string, distance: number) => ({ columns: [cell(unit, distance)] }) as never;
    expect(comboChange(cell("ms", 10), before("ms", 40))).toBe("30 ms closer");
    expect(comboChange(cell("ms", 38), before("ms", 40))).toBe("");
    expect(comboChange(cell("beats", 2), before("beats", 1))).toBe("1 beat further");
    expect(comboChange(cell("%", 5), before("%", 25))).toBe("20% more of it there");
    expect(comboChange(cell("ms", 10), null)).toBe("");
  });
});
