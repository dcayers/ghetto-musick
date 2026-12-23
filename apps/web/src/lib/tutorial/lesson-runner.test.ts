import { describe, expect, it } from "vitest";

import { resolveDeck } from "./deck-profile.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { COUNT_IN, createLessonRunner } from "./lesson-runner.js";
import type { LessonRunner } from "./lesson-runner.js";
import { LESSONS } from "./lessons.js";
import type { ScratchAudio } from "./scratch-audio.js";
import { GUESS_CUT_IN, summarise } from "./scratch-engine.js";
import { TAKES_KEY, loadTakes, takesOf } from "./takes.js";
import type { StorageLike } from "./takes.js";

/**
 * A whole take, start to scorecard, with no deck and no sound: MIDI bytes go
 * in the way a real deck's would, and the audio clock is a number the test
 * moves. What comes out is what the page shows and what storage keeps.
 */

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

/** A sound engine that makes no sound: a clock, and a list of what it was asked to play. */
function silentAudio() {
  const log = { clicks: [] as number[], gates: 0, scheduled: 0, records: 0 };
  let time = 10;
  const audio: ScratchAudio = {
    get currentTime() {
      return time;
    },
    resume: async () => {},
    // No output delay: a message stamped at t ms is heard at t / 1000 on the audio clock.
    heardTime: (perfMs) => perfMs / 1000,
    setRecord: () => void log.records++,
    setGate: () => void log.gates++,
    scheduleGate: (events) => void (log.scheduled += events.length),
    click: (at) => void log.clicks.push(at),
    close: () => {},
  };
  return { audio, log, at: (seconds: number) => void (time = seconds) };
}

function rig({ storage = memory(), lessonId }: { storage?: StorageLike; lessonId?: string } = {}) {
  const sound = silentAudio();
  let now = 0;
  const runner = createLessonRunner({
    profile: RANE_ONE,
    storage,
    createAudio: async () => sound.audio,
    ...(lessonId ? { lessonId } : {}),
    now: () => now,
    today: () => new Date(Date.UTC(2026, 0, 1, 12, 0, 0, now)),
  });
  return { runner, storage, sound, setNow: (ms: number) => void (now = ms) };
}

const cc = (channel: number, number: number, value: number) => [0xb0 | (channel - 1), number, value & 0x7f];

/**
 * Play the lesson's own example on a deck, as MIDI: the platter's wrapping
 * tick counter every 2 ms, and the crossfader whenever the example's moves.
 * `stroke` scales the size of the hand's movement.
 */
async function playExample(r: ReturnType<typeof rig>, deckId: string, { stroke = 1, still = false }: { stroke?: number; still?: boolean } = {}) {
  const { runner, sound } = r;
  const deck = resolveDeck(RANE_ONE, deckId);
  const { lesson, bpm } = runner.getSnapshot();
  const beatSec = 60 / bpm;
  const startedAt = sound.audio.currentTime;
  await runner.start("take");
  expect(runner.getSnapshot().mode).toBe("take");
  const beatZero = startedAt + 0.15 + COUNT_IN * beatSec;
  const stampOf = (beat: number) => (beatZero + beat * beatSec) * 1000;

  const faderAt = (beat: number) => (lesson.faderOpen(beat) ? runner.exampleFaderAt(1) : runner.exampleFaderAt(0));
  let lastFader: number | null = null;
  for (let beat = -1; beat <= lesson.beats + 0.2; beat += 0.002 / beatSec) {
    const stamp = stampOf(beat);
    r.setNow(stamp);
    sound.at(stamp / 1000);
    const degrees = still || beat < 0 || beat > lesson.beats ? 0 : lesson.position(beat) * stroke;
    runner.onMidi(cc(deck.platter.channel, deck.platter.number, Math.round(degrees * deck.ticksPerDegree)), stamp);
    if (lesson.fader) {
      const value = Math.round(faderAt(Math.max(beat, 0)) * 127);
      if (value !== lastFader) runner.onMidi(cc(deck.crossfader.channel, deck.crossfader.number, value), stamp);
      lastFader = value;
    }
    runner.tick(stamp);
  }
  // The take ends itself a little after the last beat.
  const end = stampOf(lesson.beats + 0.5);
  sound.at(end / 1000);
  runner.tick(end);
}

describe("a take, from count-in to scorecard", () => {
  for (const lesson of LESSONS) {
    it(`${lesson.name}: the example played back on the deck is a complete take, and is kept`, async () => {
      const r = rig({ lessonId: lesson.id });
      await playExample(r, "1");
      const snapshot = r.runner.getSnapshot();
      expect(snapshot.mode).toBe("idle");
      expect(snapshot.result).not.toBeNull();
      if (!snapshot.result) return;
      const summary = summarise(snapshot.result);
      expect(summary.headline, summary.focus).not.toMatch(/No scratch/);
      expect(summary.complete, `${summary.headline} ${summary.focus}`).toBe(true);
      expect(snapshot.result.matched).toBe(snapshot.result.expected);
      expect(Boolean(snapshot.result.fader)).toBe(Boolean(lesson.fader));

      expect(snapshot.takes).toHaveLength(1);
      expect(snapshot.shownId).toBe(snapshot.takes[0]?.id);
      expect(snapshot.takes[0]).toMatchObject({ lesson: lesson.id, deck: "1", bpm: 60 });
      expect(Boolean(snapshot.takes[0]?.faderTrace)).toBe(Boolean(lesson.fader));
      // Kept under this deck profile and this lesson, and nowhere else.
      const kept = loadTakes(r.storage).file;
      expect(Object.keys(kept)).toEqual([RANE_ONE.id]);
      expect(takesOf(kept, RANE_ONE.id, lesson.id)).toHaveLength(1);
    });
  }

  it("plays on deck 2 with the crossfader's silent end on the other side", async () => {
    const r = rig({ lessonId: "chirp" });
    r.runner.setDeck("2");
    expect(r.runner.getSnapshot().cal).toEqual({ closedEnd: 0, cutIn: GUESS_CUT_IN, guess: true });
    await playExample(r, "2");
    const { result, takes } = r.runner.getSnapshot();
    expect(result && summarise(result).complete).toBe(true);
    expect(takes[0]?.deck).toBe("2");
  });

  it("does not hear the other deck's platter", async () => {
    const r = rig({ lessonId: "baby" });
    // Deck 1 is chosen; the hands are on deck 2.
    await playExample({ ...r, runner: r.runner }, "2");
    const snapshot = r.runner.getSnapshot();
    expect(snapshot.result && summarise(snapshot.result).headline).toMatch(/No scratch/);
    expect(snapshot.takes).toHaveLength(0);
  });

  it("shows a take with no scratch in it, and does not keep it", async () => {
    const r = rig({ lessonId: "baby" });
    await playExample(r, "1", { still: true });
    const snapshot = r.runner.getSnapshot();
    expect(snapshot.result?.made.length ?? 0).toBeLessThan(2);
    expect(snapshot.takes).toHaveLength(0);
    expect(r.storage.getItem(TAKES_KEY)).toBeNull();
  });

  it("does not ask for perfection: a short stroke in time still completes", async () => {
    const r = rig({ lessonId: "baby" });
    await playExample(r, "1", { stroke: 0.6 });
    const { result } = r.runner.getSnapshot();
    if (!result) throw new Error("no result");
    const summary = summarise(result);
    expect(summary.complete).toBe(true);
    expect(summary.stats.find((s) => s.key === "stroke")?.rating).toBeGreaterThan(0);
    // One thing to work on, not a list.
    expect(summary.focus).not.toBe("");
  });

  it("keeps the take before on the graph, and compares at the same tempo", async () => {
    const r = rig({ lessonId: "baby" });
    await playExample(r, "1");
    r.sound.at(r.sound.audio.currentTime + 5);
    await playExample(r, "1", { stroke: 0.8 });
    const { takes, shownId } = r.runner.getSnapshot();
    expect(takes).toHaveLength(2);
    expect(shownId).toBe(takes[1]?.id);
    expect(r.runner.live.compare).toEqual(takes[0]?.trace);
    r.runner.showTake(takes[0]?.id ?? -1);
    expect(r.runner.getSnapshot().shownId).toBe(takes[0]?.id);
    expect(r.runner.live.compare).toBeNull();
  });

  it("says so when the browser will not save a take, and still shows it", async () => {
    const full: StorageLike = {
      getItem: () => null,
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      removeItem: () => {},
    };
    const r = rig({ storage: full, lessonId: "baby" });
    await playExample(r, "1");
    const snapshot = r.runner.getSnapshot();
    expect(snapshot.takes).toHaveLength(1);
    expect(snapshot.takesNote).toMatch(/would not save/);
  });

  it("forgets one lesson's takes and leaves the others", async () => {
    const r = rig({ lessonId: "baby" });
    await playExample(r, "1");
    r.runner.pickLesson("chirp");
    r.sound.at(r.sound.audio.currentTime + 5);
    await playExample(r, "1");
    r.runner.forgetTakes();
    expect(r.runner.getSnapshot().takes).toHaveLength(0);
    expect(r.runner.getSnapshot().result).toBeNull();
    r.runner.pickLesson("baby");
    // Coming back to a lesson shows its latest take.
    expect(r.runner.getSnapshot().takes).toHaveLength(1);
    expect(r.runner.getSnapshot().shownId).toBe(r.runner.getSnapshot().takes[0]?.id);
  });
});

describe("the example", () => {
  it("clicks through the count-in and loops until stopped, without recording anything", async () => {
    const r = rig({ lessonId: "baby" });
    const { runner, sound } = r;
    const start = sound.audio.currentTime;
    await runner.start("demo");
    const beatZero = start + 0.15 + COUNT_IN;
    expect(runner.tick(start * 1000)).toBeCloseTo(-COUNT_IN - 0.15, 5);
    // Two and a half times round the eight beats.
    for (let t = start; t <= beatZero + 20; t += 0.016) {
      sound.at(t);
      runner.tick(t * 1000);
    }
    expect(runner.getSnapshot().mode).toBe("demo");
    expect(runner.loopBeat(runner.beatAt((beatZero + 20) * 1000) ?? 0)).toBeCloseTo(4, 5);
    // A click for each count-in beat and each beat since, scheduled on the audio clock a little ahead.
    expect(sound.log.clicks.length).toBeGreaterThanOrEqual(COUNT_IN + 20);
    expect(sound.log.clicks[0]).toBeCloseTo(beatZero - COUNT_IN, 5);
    expect(sound.log.clicks[COUNT_IN]).toBeCloseTo(beatZero, 5);
    runner.stop();
    expect(runner.getSnapshot().mode).toBe("idle");
    expect(runner.tick((beatZero + 21) * 1000)).toBeNull();
    expect(runner.getSnapshot().takes).toHaveLength(0);
  });

  it("makes no click when clicks are off", async () => {
    const r = rig({ lessonId: "baby" });
    await r.runner.setSound({ clicks: false, exampleSound: false });
    const start = r.sound.audio.currentTime;
    await r.runner.start("demo");
    for (let t = start; t <= start + 8; t += 0.016) {
      r.sound.at(t);
      r.runner.tick(t * 1000);
    }
    expect(r.sound.log.clicks).toHaveLength(0);
    expect(r.sound.log.scheduled).toBe(0);
  });

  it("schedules the example's fader cuts on the audio clock in a lesson with a fader", async () => {
    const r = rig({ lessonId: "chirp" });
    const start = r.sound.audio.currentTime;
    await r.runner.start("demo");
    for (let t = start; t <= start + 8; t += 0.016) {
      r.sound.at(t);
      r.runner.tick(t * 1000);
    }
    expect(r.sound.log.scheduled).toBeGreaterThan(0);
  });

  it("says why when the sound cannot start, and stays idle", async () => {
    const runner = createLessonRunner({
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

describe("step targets and the crossfader", () => {
  const targetsOf = (runner: LessonRunner) => runner.stepTargets();

  it("resolves a lesson's roles to the chosen deck's own parts", () => {
    const { runner } = rig({ lessonId: "chirp" });
    expect(targetsOf(runner).map((t) => t.part)).toEqual(["ch1.fader", "mixer.crossfader"]);
    runner.setDeck("2");
    expect(targetsOf(runner).map((t) => t.part)).toEqual(["ch2.fader", "mixer.crossfader"]);
  });

  it("rests the crossfader just inside where the sound starts, on the side the deck is heard", () => {
    const { runner } = rig({ lessonId: "chirp" });
    // Deck 1 is silent at the right-hand end (1): the sound starts 5% in, and the hand rests 12% inside that.
    expect(targetsOf(runner)[1]?.at).toBeCloseTo(1 - GUESS_CUT_IN - 0.12, 10);
    expect(runner.cutInPlace()).toBeCloseTo(0.95, 10);
    runner.setDeck("2");
    expect(targetsOf(runner)[1]?.at).toBeCloseTo(GUESS_CUT_IN + 0.12, 10);
    expect(runner.cutInPlace()).toBeCloseTo(0.05, 10);
  });

  it("asks for the silent end in a lesson that starts shut, met anywhere in the silent stretch", () => {
    const { runner } = rig({ lessonId: "transformer" });
    const shut = targetsOf(runner).find((t) => t.part === "mixer.crossfader");
    expect(shut?.at).toBe(1);
    expect(shut?.within).toBeCloseTo(GUESS_CUT_IN * 0.99, 10);
  });

  it("does not know whether the crossfader is open until it has moved", () => {
    const { runner } = rig({ lessonId: "chirp" });
    expect(runner.getSnapshot().crossfaderOpen).toBeNull();
    runner.onMidi(cc(16, 8, 64), 0);
    expect(runner.getSnapshot().crossfaderOpen).toBe(true);
    runner.onMidi(cc(16, 8, 127), 1);
    expect(runner.getSnapshot().crossfaderOpen).toBe(false);
  });

  it("takes the player's word for where the sound starts, and goes back to the guess when asked", () => {
    const { runner, storage } = rig({ lessonId: "chirp" });
    runner.onMidi(cc(16, 8, 102), 0); // 102 / 127 along: nearer the right-hand end
    runner.setCutInHere();
    const shown = runner.getSnapshot().cal;
    expect(shown.closedEnd).toBe(1);
    expect(shown.cutIn).toBeCloseTo(1 - 102 / 127, 10);
    expect(shown.guess).toBeUndefined();
    // Kept for the next visit, for this deck only.
    const again = createLessonRunner({ profile: RANE_ONE, storage, createAudio: async () => silentAudio().audio, lessonId: "chirp" });
    expect(again.getSnapshot().cal.cutIn).toBeCloseTo(1 - 102 / 127, 10);
    again.setDeck("2");
    expect(again.getSnapshot().cal.guess).toBe(true);
    runner.useGuessedCutIn();
    expect(runner.getSnapshot().cal).toEqual({ closedEnd: 1, cutIn: GUESS_CUT_IN, guess: true });
  });

  it("will not change lesson, deck or tempo while a take is running", async () => {
    const r = rig({ lessonId: "baby" });
    await r.runner.start("take");
    r.runner.pickLesson("chirp");
    r.runner.setDeck("2");
    r.runner.setBpm(90);
    expect(r.runner.getSnapshot()).toMatchObject({ deckId: "1", bpm: 60 });
    expect(r.runner.getSnapshot().lesson.id).toBe("baby");
    r.runner.stop();
    r.runner.setBpm(90);
    expect(r.runner.getSnapshot().bpm).toBe(90);
  });
});
