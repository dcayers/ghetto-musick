import { describe, expect, it } from "vitest";

import type { BlendAudio, ChannelMix, SharedMix, TrackSound } from "./blend-audio.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { COUNT_IN } from "./lesson-runner.js";
import { eqDb, faderGain } from "./loops.js";
import { TAKES_KEY } from "./takes.js";
import type { StorageLike } from "./takes.js";
import { DEGREES_PER_SECOND_AT_33 } from "./scratch-engine.js";
import { CUT_IN_KEY } from "./takes.js";
import { EQ_CENTRE, laneRole, spinExample, summariseTransition } from "./transition-engine.js";
import type { ButtonKey, LaneKey, Side, Transition } from "./transition-engine.js";
import { TRANSITION_TEMPOS, barCount, createTransitionRunner } from "./transition-runner.js";
import type { TransitionRunner } from "./transition-runner.js";
import { TRANSITION_OPTIONS_KEY, TRANSITION_TAKES_KEY, loadTransitionTakes, transitionChange } from "./transition-takes.js";
import { TRANSITIONS } from "./transitions.js";

/**
 * A whole transition take, start to scorecard, with no mixer and no sound:
 * MIDI bytes go in the way a real mixer's would, and the audio clock is a
 * number the test moves. What comes out is what the page shows and what
 * storage keeps.
 */

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

/** A sound engine that makes no sound: a clock, and a record of what it was asked to play. */
function silentAudio() {
  const log = {
    clicks: [] as number[],
    started: [] as { time: number; bpm: number }[],
    sound: null as TrackSound | null,
    presses: [] as { control: ButtonKey; on: boolean; time: number }[],
    shared: null as SharedMix | null,
    spins: [] as { side: Side; speed: number }[],
    stopped: 0,
    tracksOn: true,
    playing: false,
    mix: { out: null, in: null } as Record<Side, ChannelMix | null>,
  };
  let time = 10;
  const spinning = { out: false, in: false };
  const audio: BlendAudio = {
    get currentTime() {
      return time;
    },
    resume: async () => {},
    // No output delay: a message stamped at t ms is heard at t / 1000 on the audio clock.
    heardTime: (perfMs) => perfMs / 1000,
    startTracks: (at, bpm, how) => {
      log.started.push({ time: at, bpm });
      log.sound = how;
      log.playing = true;
    },
    stopTracks: () => {
      log.stopped++;
      log.playing = false;
    },
    setTracksOn: (on) => void (log.tracksOn = on),
    mix: (side, channel) => void (log.mix[side] = channel),
    mixShared: (shared) => void (log.shared = shared),
    press: (control, on, at) => void log.presses.push({ control, on, time: at }),
    spin: (side, speed) => {
      log.spins.push({ side, speed });
      spinning[side] = speed > 0;
    },
    isSpinning: (side) => spinning[side],
    click: (at) => void log.clicks.push(at),
    levels: () => null,
    close: () => {},
  };
  return { audio, log, at: (seconds: number) => void (time = seconds) };
}

function rig({ storage = memory(), lessonId }: { storage?: StorageLike; lessonId?: string } = {}) {
  const sound = silentAudio();
  let now = 0;
  const runner = createTransitionRunner({
    profile: RANE_ONE,
    storage,
    createAudio: async () => sound.audio,
    ...(lessonId ? { lessonId } : {}),
    now: () => now,
    today: () => new Date(Date.UTC(2026, 0, 1, 12, 0, 0, now)),
  });
  return { runner, storage, sound, setNow: (ms: number) => void (now = ms) };
}
type Rig = ReturnType<typeof rig>;

type Hand = (beat: number) => number;
type Hands = Partial<Record<LaneKey, Hand>>;

const cc = (channel: number, number: number, value: number) => [0xb0 | (channel - 1), number, value & 0x7f];

/** One lane's control change, addressed through the deck profile as the runner resolves it. */
function send(runner: TransitionRunner, key: LaneKey, value7: number, stamp: number) {
  const { side, role } = laneRole(key);
  const address = runner.blend[side][role];
  // The crossfader's lane runs from the outgoing track's end, whichever deck that is; the mixer's own 0 is the left.
  const across = key === "crossfader" && runner.blend.out.deck.silentEnd === 0 ? 127 - value7 : value7;
  runner.onMidi(cc(address.channel, address.number, across), stamp);
}

/** A button or switch by its id in the map, going on or off. */
function button(runner: TransitionRunner, controlId: string, on: boolean, stamp: number) {
  const key = RANE_ONE.map.controls.find((c) => c.id === controlId)?.messages[0]?.key ?? "";
  const [, kind, channel, number] = /^(note|cc) ch(\d+) (?:n|cc)(\d+)$/.exec(key) ?? [];
  if (!kind || !channel || !number) throw new Error(`${controlId} is not a button`);
  runner.onMidi([(kind === "note" ? 0x90 : 0xb0) | (Number(channel) - 1), Number(number), on ? 127 : 0], stamp);
}
const press = (runner: TransitionRunner, control: ButtonKey, on: boolean, stamp: number) => {
  const [side, name] = control.split(".") as [Side, keyof TransitionRunner["blend"]["out"]["buttons"]];
  button(runner, runner.blend[side].buttons[name].controlId, on, stamp);
};

interface Extra {
  /** Presses to make instead of the example's: [beat, control, on]. */
  presses?: readonly (readonly [beat: number, control: ButtonKey, on: boolean])[];
  /** How much of the example's pull to make. */
  pull?: number;
  settle?: boolean;
}

/** The example's presses as hands make them: a button goes down and up, a paddle stays where it is put. */
const examplePresses = (lesson: Transition): NonNullable<Extra["presses"]> =>
  (lesson.presses ?? []).flatMap((p) => (p.control.endsWith(".paddle") ? [[p.at, p.control, p.on] as const] : [[p.at, p.control, true] as const, [p.at + 0.2, p.control, false] as const]));

/** Put every control of the lesson where the hands have it before the count-in, as a player sets up. */
function setUp(r: Rig, hands: Hands = {}) {
  const { lesson } = r.runner.getSnapshot();
  for (const key of lesson.laneKeys) send(r.runner, key, Math.round((hands[key] ?? ((b) => lesson.at(key, b)))(-COUNT_IN) * 127), 0);
  // The button with the lesson's effect on it is lit.
  if (lesson.effect) button(r.runner, "fx.1", true, 0);
}

/**
 * Play a take as MIDI: each lane is the example's unless `hands` says
 * otherwise, sampled every 5 ms and sent when its 7-bit value changes.
 */
async function playTake(r: Rig, hands: Hands = {}, { settle = true, presses, pull = 1 }: Extra = {}) {
  const { runner, sound } = r;
  const { lesson, bpm } = runner.getSnapshot();
  const beatSec = 60 / bpm;
  if (settle) setUp(r, hands);
  const startedAt = sound.audio.currentTime;
  await runner.start("take");
  expect(runner.getSnapshot().mode).toBe("take");
  const beatZero = startedAt + 0.2 + COUNT_IN * beatSec;
  const stampOf = (beat: number) => (beatZero + beat * beatSec) * 1000;

  const last = new Map<LaneKey, number>();
  if (settle) for (const key of lesson.laneKeys) last.set(key, Math.round((hands[key] ?? ((b) => lesson.at(key, b)))(-COUNT_IN) * 127));
  const toPress = [...(presses ?? examplePresses(lesson))].sort((a, b) => a[0] - b[0]);
  const spin = lesson.spins?.[0];
  for (let beat = -COUNT_IN + 0.01; beat <= lesson.beats + 0.2; beat += 0.005 / beatSec) {
    const stamp = stampOf(beat);
    r.setNow(stamp);
    sound.at(stamp / 1000);
    for (const key of lesson.laneKeys) {
      const hand = hands[key] ?? ((b: number) => lesson.at(key, b));
      const value = Math.round(Math.min(1, Math.max(0, hand(beat))) * 127);
      if (value !== last.get(key)) {
        send(runner, key, value, stamp);
        last.set(key, value);
      }
    }
    for (let next = toPress[0]; next && next[0] <= beat; next = toPress[0]) {
      press(runner, next[1], next[2], stamp);
      toPress.shift();
    }
    if (spin) {
      // The motor turns the record until it is pulled back, and the hand keeps it there.
      const forward = Math.min(beat, spin.from) * beatSec * DEGREES_PER_SECOND_AT_33;
      const { platter, ticksPerDegree } = runner.blend.out;
      const ticks = Math.round((forward - spinExample(spin, beat) * pull) * ticksPerDegree);
      runner.onMidi(cc(platter.channel, platter.number, ticks), stamp);
    }
    if (runner.tick(stamp) === null) break;
  }
  // The take ends itself a little after the last beat.
  const end = stampOf(lesson.beats + 0.5);
  sound.at(end / 1000);
  runner.tick(end);
}

const shift =
  (lesson: Transition, key: LaneKey, by: number): Hand =>
  (b) =>
    lesson.at(key, b - by);

function summaryOf(r: Rig) {
  const { result, lesson } = r.runner.getSnapshot();
  if (!result) throw new Error("no result");
  return summariseTransition(result, lesson);
}

describe("a transition take, from count-in to scorecard", () => {
  for (const lesson of TRANSITIONS) {
    for (const outDeck of ["1", "2"]) {
      it(`${lesson.name}, deck ${outDeck} going out: the example played on the mixer is a complete take, and is kept`, async () => {
        const r = rig({ lessonId: lesson.id });
        r.runner.setOutDeck(outDeck);
        await playTake(r);
        const snapshot = r.runner.getSnapshot();
        expect(snapshot.mode).toBe("idle");
        const summary = summaryOf(r);
        expect(summary.complete, `${summary.headline} ${summary.focus}`).toBe(true);
        expect(summary.stats.every((s) => s.rating === 0)).toBe(true);
        expect(summary.focus).toBe(lesson.nextStep);

        expect(snapshot.takes).toHaveLength(1);
        expect(snapshot.shownId).toBe(snapshot.takes[0]?.id);
        expect(snapshot.takes[0]).toMatchObject({ lesson: lesson.id, bpm: 100, decks: { out: outDeck, in: outDeck === "1" ? "2" : "1" } });
        expect(Object.keys(snapshot.takes[0]?.lanes ?? {})).toEqual([...lesson.laneKeys]);
        // What was pressed and pulled is kept too, only in a lesson that asks for it.
        expect(snapshot.takes[0]?.presses?.filter((p) => p.on).length).toBe(lesson.presses?.filter((p) => p.on).length);
        expect(Object.keys(snapshot.takes[0]?.platters ?? {})).toEqual((lesson.spins ?? []).map((s) => s.control));
        // Kept under this deck profile and this lesson, in the transition takes' own file.
        const kept = loadTransitionTakes(r.storage).file;
        expect(Object.keys(kept)).toEqual([RANE_ONE.id]);
        expect(kept[RANE_ONE.id]?.[lesson.id]).toHaveLength(1);
        expect(r.storage.getItem(TAKES_KEY)).toBeNull();
        // The tracks stop with the take.
        expect(r.sound.log.playing).toBe(false);
      });
    }
  }

  it("the first real take's numbers complete: the swap a beat early is close enough", async () => {
    const r = rig({ lessonId: "blend" });
    const { lesson } = r.runner.getSnapshot();
    await playTake(r, {
      "in.fader": shift(lesson, "in.fader", 0.97),
      "out.low": shift(lesson, "out.low", -1.115),
      "in.low": shift(lesson, "in.low", -1.065),
      "out.fader": shift(lesson, "out.fader", -0.77),
    });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(true);
    expect(summary.stats.find((s) => s.key === "swapTiming")).toMatchObject({ value: "1 beat early", rating: 1 });
    expect(summary.focus).toMatch(/Wait for the first beat of bar 9/);
    expect(r.runner.getSnapshot().takes).toHaveLength(1);
  });

  it("a swap 2 beats late does not complete, and is told to swap sooner", async () => {
    const r = rig({ lessonId: "blend" });
    const { lesson } = r.runner.getSnapshot();
    await playTake(r, { "out.low": shift(lesson, "out.low", 2), "in.low": shift(lesson, "in.low", 2) });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    expect(summary.stats.find((s) => s.key === "swapTiming")).toMatchObject({ value: "2 beats late", rating: 2 });
    expect(summary.focus).toMatch(/sooner/);
    // Not complete is still a take: it is kept, to compare the next one with.
    expect(r.runner.getSnapshot().takes).toHaveLength(1);
  });

  it("a control that never moved reads not moved, with what to do about it", async () => {
    const r = rig({ lessonId: "long-blend" });
    const { lesson } = r.runner.getSnapshot();
    await playTake(r, { "in.high": () => lesson.startAt("in.high") });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    expect(summary.stats.find((s) => s.key === "inHighTiming")).toMatchObject({ value: "not moved", missing: true });
    expect(summary.focus).toMatch(/high EQ up to the middle/);
  });

  it("shows a take in which nothing moved, and does not keep it", async () => {
    const r = rig({ lessonId: "blend" });
    const { lesson } = r.runner.getSnapshot();
    const still: Hands = {};
    for (const key of lesson.laneKeys) still[key] = () => lesson.startAt(key);
    await playTake(r, still);
    const summary = summaryOf(r);
    expect(summary.headline).toBe("Nothing moved on the mixer during that take.");
    expect(summary.focus).toMatch(/Nothing came through/);
    expect(r.runner.getSnapshot().takes).toHaveLength(0);
    expect(r.runner.getSnapshot().shownId).toBeNull();
    expect(r.storage.getItem(TRANSITION_TAKES_KEY)).toBeNull();
  });

  it("starts each lane from where its control was last seen, and without that still scores what moved", async () => {
    const r = rig({ lessonId: "blend" });
    setUp(r);
    await r.runner.start("take");
    expect(r.runner.live.lanes["out.fader"]).toEqual([{ beat: -COUNT_IN, value: 1, seed: true }]);
    expect(r.runner.live.lanes["in.low"]).toEqual([{ beat: -COUNT_IN, value: 0, seed: true }]);
    r.runner.stop();

    // A mixer nobody has touched since the page opened: no seeds, only the moves themselves.
    const cold = rig({ lessonId: "blend" });
    await playTake(cold, {}, { settle: false });
    const summary = summaryOf(cold);
    expect(summary.complete, `${summary.headline} ${summary.focus}`).toBe(true);
  });

  it("does not hear the other lesson's controls, or a take played with the decks the other way round", async () => {
    const r = rig({ lessonId: "blend" });
    setUp(r);
    // The page has deck 1 going out; the hands bring deck 1's fader up as if it were coming in.
    r.runner.setOutDeck("2");
    const hands = r.runner.blend;
    r.runner.setOutDeck("1");
    expect(hands.out.channelFader.controlId).toBe(r.runner.blend.in.channelFader.controlId);
    const { lesson } = r.runner.getSnapshot();
    const swapped: Hands = {
      "in.fader": (b) => lesson.at("out.fader", b),
      "out.fader": (b) => lesson.at("in.fader", b),
      "in.low": (b) => lesson.at("out.low", b),
      "out.low": (b) => lesson.at("in.low", b),
    };
    await playTake(r, swapped);
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    // The high EQs are not lanes of the blend, so moving one records nothing.
    expect(Object.keys(r.runner.getSnapshot().takes[0]?.lanes ?? {})).not.toContain("out.high");
  });

  it("keeps the take before on the graph, and compares the next at the same tempo", async () => {
    const r = rig({ lessonId: "blend" });
    const { lesson } = r.runner.getSnapshot();
    await playTake(r, { "out.low": shift(lesson, "out.low", 2), "in.low": shift(lesson, "in.low", 2) });
    r.sound.at(r.sound.audio.currentTime + 5);
    await playTake(r);
    const { takes, shownId } = r.runner.getSnapshot();
    expect(takes).toHaveLength(2);
    expect(shownId).toBe(takes[1]?.id);
    expect(r.runner.live.compare?.["out.low"]?.length).toBe(takes[0]?.lanes["out.low"]?.length);
    // Each number is compared with the take before at this tempo.
    const [first, second] = takes;
    if (!first || !second) throw new Error("takes missing");
    const before = summariseTransition(first.result, lesson);
    const after = summariseTransition(second.result, lesson);
    const swap = after.stats.find((s) => s.key === "swapTiming");
    expect(swap && transitionChange(swap, before)).toBe("2 beats closer");
    const fade = after.stats.find((s) => s.key === "inFaderTiming");
    expect(fade && transitionChange(fade, before)).toBe("");
    // A take at the other tempo has nothing before it to compare with.
    r.runner.setBpm(124);
    r.sound.at(r.sound.audio.currentTime + 5);
    await playTake(r);
    expect(r.runner.getSnapshot().takes).toHaveLength(3);
    expect(r.runner.live.compare).toBeNull();
    r.runner.showTake(first.id);
    expect(r.runner.getSnapshot().shownId).toBe(first.id);
    expect(r.runner.live.compare).toBeNull();
    expect(r.runner.live.lanes["out.low"]?.length).toBe(first.lanes["out.low"]?.length);
  });

  it("finds its takes again after the page is reloaded, and none of another lesson's", async () => {
    const r = rig({ lessonId: "blend" });
    await playTake(r);
    const again = createTransitionRunner({ profile: RANE_ONE, storage: r.storage, createAudio: async () => silentAudio().audio, lessonId: "blend" });
    expect(again.getSnapshot().takes).toHaveLength(1);
    expect(again.getSnapshot().takes[0]?.result.moves.every((m) => m.done)).toBe(true);
    again.pickLesson("long-blend");
    expect(again.getSnapshot().takes).toHaveLength(0);
    again.pickLesson("blend");
    // Coming back to a lesson shows its latest take.
    expect(again.getSnapshot().shownId).toBe(again.getSnapshot().takes[0]?.id);
  });

  it("says so when the browser will not save a take, and still shows it", async () => {
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    const r = rig({ storage: full, lessonId: "blend" });
    await playTake(r);
    expect(r.runner.getSnapshot().takes).toHaveLength(1);
    expect(r.runner.getSnapshot().takesNote).toMatch(/would not save/);
  });

  it("forgets one lesson's takes and leaves the other's", async () => {
    const r = rig({ lessonId: "blend" });
    await playTake(r);
    r.runner.pickLesson("long-blend");
    r.sound.at(r.sound.audio.currentTime + 5);
    await playTake(r);
    r.runner.forgetTakes();
    expect(r.runner.getSnapshot().takes).toHaveLength(0);
    expect(r.runner.getSnapshot().result).toBeNull();
    r.runner.pickLesson("blend");
    expect(r.runner.getSnapshot().takes).toHaveLength(1);
  });
});

describe("presses, cuts and a record pulled back", () => {
  it("a paddle switched on two beats late is said to be, and one never pressed is not done", async () => {
    const r = rig({ lessonId: "echo-out" });
    await playTake(r, {}, { presses: [[14, "out.paddle", true], [24, "out.paddle", false]] });
    expect(summaryOf(r).stats.find((s) => s.key === "echoOnTiming")).toMatchObject({ value: "2 beats late", rating: 2 });
    r.sound.at(r.sound.audio.currentTime + 5);
    await playTake(r, {}, { presses: [] });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    expect(summary.stats.find((s) => s.key === "echoOnTiming")).toMatchObject({ missing: true });
    expect(summary.focus).toMatch(/push the outgoing channel's FX paddle up/);
  });

  it("hears the incoming deck's paddle, and says it was the wrong one", async () => {
    const r = rig({ lessonId: "echo-out" });
    await playTake(r, {}, { presses: [[12, "in.paddle", true], [24, "in.paddle", false]] });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    expect(r.runner.getSnapshot().result?.presses?.[0]).toMatchObject({ done: false, otherDeck: true });
  });

  it("plays the player's presses on its own tracks as they arrive, once each", async () => {
    const r = rig({ lessonId: "loop-build" });
    const { lesson } = r.runner.getSnapshot();
    await playTake(r);
    expect(r.sound.log.presses.filter((p) => p.on).map((p) => p.control)).toEqual((lesson.presses ?? []).map((p) => p.control));
    expect(r.sound.log.sound).toMatchObject({ riff: lesson.riff ?? false, level: lesson.riff ? 0.7 : 0.8 });
  });

  it("starts a take knowing a paddle was left on", async () => {
    const r = rig({ lessonId: "echo-out" });
    press(r.runner, "out.paddle", true, 0);
    await r.runner.start("take");
    expect(r.runner.live.presses).toEqual([{ beat: -COUNT_IN, control: "out.paddle", on: true, seed: true }]);
    expect(r.sound.log.presses).toMatchObject([{ control: "out.paddle", on: true }]);
  });

  it("a short pull is said to be short, and the page's track goes backwards with the hand and on again after", async () => {
    const r = rig({ lessonId: "backspin" });
    await playTake(r, {}, { pull: 0.2 });
    const summary = summaryOf(r);
    expect(summary.complete).toBe(false);
    expect(r.sound.log.spins.some((s) => s.side === "out" && s.speed > 0.5)).toBe(true);
    expect(r.sound.log.spins.at(-1)?.speed).toBe(0);
  });

  it("judges a cut from where the player showed the sound starts, and from a guess before that", async () => {
    const storage = memory();
    const r = rig({ storage, lessonId: "cut" });
    await r.runner.start("demo");
    r.runner.tick(r.sound.audio.currentTime * 1000);
    expect(r.sound.log.shared?.cutIn).toEqual({ out: 0.05, in: 0.05 });
    expect(r.runner.cutInsShown()).toBe(false);
    r.runner.stop();
    storage.setItem(CUT_IN_KEY, JSON.stringify({ [RANE_ONE.id]: { "1": { closedEnd: 1, cutIn: 0.2 }, "2": { closedEnd: 0, cutIn: 0.1 } } }));
    await r.runner.start("demo");
    r.runner.tick(r.sound.audio.currentTime * 1000);
    expect(r.sound.log.shared?.cutIn).toEqual({ out: 0.2, in: 0.1 });
    expect(r.runner.cutInsShown()).toBe(true);
  });

  it("turns the crossfader round with the mixer's reverse switch, and for deck 2 going out", () => {
    const { runner } = rig({ lessonId: "cut" });
    const crossfader = () => runner.guideTargets(0).find((t) => t.part === "mixer.crossfader")?.at;
    expect(crossfader()).toBe(0);
    runner.setOutDeck("2");
    expect(crossfader()).toBe(1);
    button(runner, "front.xfReverse", true, 0);
    expect(crossfader()).toBe(0);
  });

  it("says how a paddle and a record stand before a take", () => {
    const r = rig({ lessonId: "echo-out" });
    const paddle = () => r.runner.stepTargets().flatMap((t) => ("own" in t ? [t.own] : []))[0];
    expect(paddle()).toMatchObject({ state: "unknown" });
    press(r.runner, "out.paddle", true, 0);
    expect(paddle()).toMatchObject({ state: "wanted", text: "Switch this paddle off." });
    press(r.runner, "out.paddle", false, 0);
    expect(paddle()).toMatchObject({ state: "wanted", text: expect.stringMatching(/No FX button was lit/) as string });
    button(r.runner, "fx.2", true, 0);
    press(r.runner, "out.paddle", true, 0);
    press(r.runner, "out.paddle", false, 0);
    expect(paddle()).toEqual({ state: "met", text: "Ready. FX 2 was lit." });

    const flip = rig({ lessonId: "genre-flip" });
    const records = () => flip.runner.stepTargets().flatMap((t) => ("own" in t && t.part.endsWith("startStop") ? [t.own.state] : []));
    expect(records()).toEqual(["wanted", "wanted"]);
    for (const side of ["out", "in"] as const) {
      const { platter } = flip.runner.blend[side];
      for (let i = 0; i < 10; i++) flip.runner.onMidi(cc(platter.channel, platter.number, i * 10), 0);
    }
    expect(records()).toEqual(["met", "met"]);
    flip.setNow(400);
    expect(records()).toEqual(["wanted", "wanted"]);
  });

  it("outlines what to press just before its beat, until it is pressed, and counts it in", async () => {
    const r = rig({ lessonId: "echo-out" });
    const { lesson } = r.runner.getSnapshot();
    expect(barCount(lesson, 8.5).doing).toMatch(/^in 4: echo on/);
    expect(barCount(lesson, 12.2).doing).toMatch(/^now: echo on/);
    await r.runner.start("take");
    expect([9, 10.5, 14.9, 15.1].map((beat) => r.runner.dueParts(beat).length)).toEqual([0, 1, 1, 0]);
    expect(r.runner.dueParts(11)).toEqual([r.runner.partOf("out.paddle")]);
    r.runner.live.presses.push({ beat: 12, control: "out.paddle", on: true });
    expect(r.runner.dueParts(12.5)).toEqual([]);
    r.runner.stop();
    await r.runner.start("demo");
    expect(r.runner.examplePressed(11.9).size).toBe(0);
    expect([...r.runner.examplePressed(13)]).toEqual(["ch1.paddleLock"]);
    expect(r.runner.examplePressed(24.1).size).toBe(0);
  });

  it("shows the mixer alone when the lesson stays on it, and the deck or the front edge when it does not", () => {
    const { runner } = rig({ lessonId: "backspin" });
    const mixer = RANE_ONE.mixerView;
    const platter = RANE_ONE.layout.parts["deck1.platter"];
    if (!mixer || platter?.shape !== "platter") throw new Error("no picture");
    expect(runner.view().x).toBeLessThan(platter.x - platter.r);
    expect(runner.view().w).toBeGreaterThan(mixer.w);
    runner.pickLesson("blend");
    expect(runner.view()).toMatchObject({ x: mixer.x, y: mixer.y });
    expect(runner.view().h).toBeGreaterThan(mixer.h); // down to Deck Contour
  });
});

describe("the example, and the page's own mixer", () => {
  /** Run the clock from where it is to a beat of the lesson, ticking every 16 ms. */
  function runTo(r: Rig, beatZero: number, beatSec: number, beat: number) {
    for (let t = r.sound.audio.currentTime; t <= beatZero + beat * beatSec; t += 0.016) {
      r.sound.at(t);
      r.setNow(t * 1000);
      if (r.runner.tick(t * 1000) === null) return;
    }
  }

  it("plays the two tracks from a bar before bar 1, follows the example's moves, and ends by itself", async () => {
    const r = rig({ lessonId: "blend" });
    const { runner, sound } = r;
    const beatSec = 60 / 100;
    const start = sound.audio.currentTime;
    await runner.start("demo");
    const beatZero = start + 0.2 + COUNT_IN * beatSec;
    expect(sound.log.started).toEqual([{ time: start + 0.2, bpm: 100 }]);
    expect(runner.tick(start * 1000)).toBeCloseTo(-COUNT_IN - 0.2 / beatSec, 5);

    // Through the count-in the outgoing track plays alone, with its bass; the incoming one is down, bass out.
    runTo(r, beatZero, beatSec, -1);
    expect(sound.log.mix.out).toEqual({ fader: 1, low: EQ_CENTRE, high: EQ_CENTRE, filter: EQ_CENTRE });
    expect(sound.log.mix.in).toEqual({ fader: 0, low: 0, high: EQ_CENTRE, filter: EQ_CENTRE });
    expect(faderGain(sound.log.mix.in?.fader ?? 1)).toBe(0);
    expect(eqDb(sound.log.mix.in?.low ?? 1, EQ_CENTRE)).toBe(-30);

    // Halfway up the incoming fader at the start of bar 3.
    runTo(r, beatZero, beatSec, 8);
    expect(sound.log.mix.in?.fader).toBeCloseTo(0.5, 1);
    // After bar 9 the basses have swapped.
    runTo(r, beatZero, beatSec, 34);
    expect(sound.log.mix.out?.low).toBe(0);
    expect(sound.log.mix.in?.low).toBe(EQ_CENTRE);
    expect(runner.guideTargets(34).find((t) => t.part === "ch1.low")).toMatchObject({ at: 0, within: 0.08 });
    // And the outgoing fader is on its way down in bar 15.
    runTo(r, beatZero, beatSec, 58);
    expect(sound.log.mix.out?.fader).toBeCloseTo(0.375, 1);

    // It stops a beat after the last bar, with nothing recorded.
    runTo(r, beatZero, beatSec, lessonBeats(runner) + 2);
    expect(runner.getSnapshot().mode).toBe("idle");
    expect(sound.log.playing).toBe(false);
    expect(runner.getSnapshot().takes).toHaveLength(0);
    // Clicks in the count-in only, unless asked to keep going.
    expect(sound.log.clicks).toHaveLength(COUNT_IN);
    expect(sound.log.clicks[0]).toBeCloseTo(beatZero - COUNT_IN * beatSec, 5);
  });

  const lessonBeats = (runner: TransitionRunner) => runner.getSnapshot().lesson.beats;

  it("in a take, the page's mixer follows the real faders, EQs and filters", async () => {
    const r = rig({ lessonId: "blend" });
    setUp(r);
    const beatSec = 60 / 100;
    const start = r.sound.audio.currentTime;
    await r.runner.start("take");
    const beatZero = start + 0.2 + COUNT_IN * beatSec;
    runTo(r, beatZero, beatSec, 2);
    expect(r.sound.log.mix.in).toEqual({ fader: 0, low: 0, high: EQ_CENTRE, filter: EQ_CENTRE });
    // The example is at beat 2, but the hand has pushed the incoming fader to the top and cut its highs.
    send(r.runner, "in.fader", 127, (beatZero + 2 * beatSec) * 1000);
    r.runner.onMidi(cc(r.runner.blend.in.highEq.channel, r.runner.blend.in.highEq.number, 0), (beatZero + 2 * beatSec) * 1000);
    // The blend has no filter moves, but the player's own filter is still heard.
    send(r.runner, "in.filter", 127, (beatZero + 2 * beatSec) * 1000);
    runTo(r, beatZero, beatSec, 2.1);
    expect(r.sound.log.mix.in).toEqual({ fader: 1, low: 0, high: 0, filter: 1 });
    r.runner.stop();
    expect(r.sound.log.playing).toBe(false);
  });

  it("sweeps the filters in the filter sweep's example, on the mixer and on the picture", async () => {
    const r = rig({ lessonId: "filter-sweep" });
    const beatSec = 60 / 100;
    const beatZero = r.sound.audio.currentTime + 0.2 + COUNT_IN * beatSec;
    await r.runner.start("demo");
    runTo(r, beatZero, beatSec, 8);
    expect(r.sound.log.mix.out).toMatchObject({ low: EQ_CENTRE, filter: EQ_CENTRE });
    expect(r.sound.log.mix.in).toMatchObject({ low: EQ_CENTRE, filter: 1 });
    runTo(r, beatZero, beatSec, 32);
    expect(r.sound.log.mix.out?.filter).toBeCloseTo(0.75, 1);
    expect(r.sound.log.mix.in?.filter).toBeCloseTo(0.75, 1);
    runTo(r, beatZero, beatSec, 49);
    expect(r.sound.log.mix.out?.filter).toBe(1);
    expect(r.sound.log.mix.in?.filter).toBe(EQ_CENTRE);
    expect(r.runner.guideTargets(49).find((t) => t.part === "ch1.filter")).toEqual({ part: "ch1.filter", at: 1, within: 0.08 });
  });

  it("turns the page's tracks off for someone blending in their DJ software, and remembers it", async () => {
    const storage = memory();
    const r = rig({ storage, lessonId: "blend" });
    expect(r.runner.getSnapshot().options).toEqual({ tracks: true, countInClicks: true, clickThrough: false, guide: true });
    r.runner.setOptions({ tracks: false, countInClicks: false });
    const start = r.sound.audio.currentTime;
    await r.runner.start("demo");
    runTo(r, start + 0.2 + COUNT_IN * 0.6, 0.6, 6);
    expect(r.sound.log.tracksOn).toBe(false);
    expect(r.sound.log.clicks).toHaveLength(0);
    // Turned back on mid-example, it is heard again.
    r.runner.setOptions({ tracks: true });
    runTo(r, start + 0.2 + COUNT_IN * 0.6, 0.6, 7);
    expect(r.sound.log.tracksOn).toBe(true);
    r.runner.stop();
    expect(JSON.parse(storage.getItem(TRANSITION_OPTIONS_KEY) ?? "{}")).toMatchObject({ tracks: true, countInClicks: false });
    const again = createTransitionRunner({ profile: RANE_ONE, storage, createAudio: async () => silentAudio().audio });
    expect(again.getSnapshot().options.countInClicks).toBe(false);
  });

  it("clicks through the transition when asked", async () => {
    const r = rig({ lessonId: "blend" });
    r.runner.setOptions({ clickThrough: true });
    const start = r.sound.audio.currentTime;
    await r.runner.start("demo");
    runTo(r, start + 0.2 + COUNT_IN * 0.6, 0.6, 70);
    // The count-in and every beat of the 16 bars, and none after the last.
    expect(r.sound.log.clicks).toHaveLength(COUNT_IN + 64);
  });

  it("says why when the sound cannot start, and stays idle", async () => {
    const runner = createTransitionRunner({
      profile: RANE_ONE,
      storage: null,
      createAudio: async () => {
        throw new Error("no audio device");
      },
    });
    await runner.start("demo");
    expect(runner.getSnapshot().mode).toBe("idle");
    expect(runner.getSnapshot().audioError).toMatch(/no audio device/);
  });
});

describe("setting up, and the picture", () => {
  it("resolves the steps' targets to the chosen decks' own parts", () => {
    const { runner } = rig({ lessonId: "blend" });
    expect(runner.stepTargets().map((t) => [t.index, t.part])).toEqual([
      [0, "ch1.fader"],
      [0, "ch1.low"],
      [1, "ch2.fader"],
      [1, "ch2.low"],
      [2, "front.deckContour"],
      [3, "mixer.crossfader"],
    ]);
    runner.setOutDeck("2");
    expect(runner.stepTargets().map((t) => t.part)).toEqual(["ch2.fader", "ch2.low", "ch1.fader", "ch1.low", "front.deckContour", "mixer.crossfader"]);
    expect(runner.getSnapshot()).toMatchObject({ outDeckId: "2", inDeckId: "1" });
    expect(runner.partOf("in.fader")).toBe("ch1.fader");
    expect(runner.partOf("crossfader")).toBe("mixer.crossfader");
  });

  it("draws the example's moves on the lesson's own controls, beat by beat", () => {
    const { runner } = rig({ lessonId: "long-blend" });
    const at = (beat: number, part: string) => runner.guideTargets(beat).find((t) => t.part === part)?.at;
    expect(runner.guideTargets(0).map((t) => t.part)).toEqual(["ch2.fader", "ch2.high", "ch1.low", "ch2.low", "ch1.high", "ch1.fader"]);
    expect(at(16, "ch2.fader")).toBe(0.5);
    expect(at(40, "ch2.high")).toBeCloseTo(EQ_CENTRE / 2, 10);
    expect(at(88, "ch1.high")).toBeCloseTo(EQ_CENTRE / 2, 10);
    // Before bar 1 and after the last bar it rests where the example starts and ends.
    expect(at(-3, "ch2.fader")).toBe(0);
    expect(at(500, "ch1.fader")).toBe(0);
  });

  it("counts the bars and beats from 1, and says what is moving", () => {
    const blend = TRANSITIONS[0];
    if (!blend) throw new Error("no lesson");
    expect(barCount(blend, -4)).toEqual({ text: "Count-in 1", doing: "" });
    expect(barCount(blend, -0.5)).toEqual({ text: "Count-in 4", doing: "" });
    expect(barCount(blend, 0)).toEqual({ text: "Bar 1 of 16 · beat 1", doing: "now: incoming fader up" });
    expect(barCount(blend, 17.5)).toEqual({ text: "Bar 5 of 16 · beat 2", doing: "" });
    expect(barCount(blend, 32)).toEqual({ text: "Bar 9 of 16 · beat 1", doing: "now: outgoing bass out, incoming bass in" });
    expect(barCount(blend, 63.9)).toEqual({ text: "Bar 16 of 16 · beat 4", doing: "now: outgoing fader down" });
    expect(barCount(blend, 64)).toEqual({ text: "Done", doing: "" });
  });

  it("offers the steady and the club tempo, and will not change lesson, decks or tempo mid-take", async () => {
    expect(TRANSITION_TEMPOS.map((t) => t.bpm)).toEqual([100, 124]);
    const r = rig({ lessonId: "blend" });
    r.runner.setBpm(90);
    expect(r.runner.getSnapshot().bpm).toBe(100);
    await r.runner.start("take");
    r.runner.pickLesson("long-blend");
    r.runner.setOutDeck("2");
    r.runner.setBpm(124);
    expect(r.runner.getSnapshot()).toMatchObject({ outDeckId: "1", bpm: 100 });
    expect(r.runner.getSnapshot().lesson.id).toBe("blend");
    r.runner.stop();
    r.runner.setBpm(124);
    expect(r.runner.getSnapshot().bpm).toBe(124);
  });
});
