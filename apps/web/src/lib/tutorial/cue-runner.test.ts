import { describe, expect, it } from "vitest";

import type { CueAudio, CueSession } from "./cue-audio.js";
import { deckControl, sliderPlace } from "./cue-engine.js";
import type { CueControl } from "./cue-engine.js";
import { SLIDER_REST, createCueRunner } from "./cue-runner.js";
import type { CueRunner } from "./cue-runner.js";
import { CUE_OPTIONS_KEY, CUE_TAKES_KEY, cueChange, loadCueTakes, summaryOfTake } from "./cue-takes.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { COUNT_IN } from "./lesson-runner.js";
import { NOT_SEEN, READY } from "./step-status.js";
import type { StorageLike } from "./takes.js";

/**
 * Whole cueing takes, start to scorecard, with no deck and no sound: MIDI
 * bytes go in the way a real deck's would, and the audio clock is a number
 * the test moves. What comes out is what the page shows and what storage keeps.
 */

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

/** A sound engine that makes no sound: a clock, and a record of what it was asked to play. */
function silentAudio() {
  const log = {
    clicks: [] as number[],
    sessions: [] as CueSession[],
    stopped: 0,
    presses: [] as { role: string; time: number; heard: number }[],
    rates: [] as { rate: number; base: number; until: number }[],
    on: { music: true, mine: true },
    closed: false,
  };
  let time = 10;
  const audio: CueAudio = {
    get currentTime() {
      return time;
    },
    resume: async () => {},
    // No output delay: a message stamped at t ms is heard at t / 1000 on the audio clock.
    heardTime: (perfMs) => perfMs / 1000,
    startSession: (session) => void log.sessions.push(session),
    stopSession: () => void log.stopped++,
    setOn: ({ music, mine }) => void (log.on = { music, mine }),
    press: (role, at, heard) => void log.presses.push({ role, time: at, heard }),
    setRate: (rate, base, until) => void log.rates.push({ rate, base, until }),
    click: (at) => void log.clicks.push(at),
    close: () => void (log.closed = true),
  };
  return { audio, log, at: (seconds: number) => void (time = seconds) };
}

function rig({ storage = memory(), lessonId, random = () => 0.4 }: { storage?: StorageLike; lessonId?: string; random?: () => number } = {}) {
  const sound = silentAudio();
  let now = 10_000;
  const runner = createCueRunner({
    profile: RANE_ONE,
    storage,
    createAudio: async () => sound.audio,
    ...(lessonId ? { lessonId } : {}),
    now: () => now,
    today: () => new Date(Date.UTC(2026, 0, 1, 12, 0, 0, Math.round(now))),
    random,
  });
  /** Move both clocks to a moment, in ms, and run a frame. */
  const frame = (ms: number) => {
    now = ms;
    sound.at(ms / 1000);
    return runner.tick(ms);
  };
  return { runner, storage, sound, frame, now: () => now };
}
type Rig = ReturnType<typeof rig>;

/** The first message a control sends, from the deck's own map. */
function messageFor(role: CueControl, deck: string) {
  const message = RANE_ONE.map.controls.find((c) => c.id === deckControl(role, deck))?.messages[0];
  if (!message || message.number === null) throw new Error(`No message for ${role}`);
  return { channel: message.channel, number: message.number };
}

function button(runner: CueRunner, role: CueControl, on: boolean, stamp: number, deck = runner.getSnapshot().deckId) {
  const { channel, number } = messageFor(role, deck);
  runner.onMidi([(on ? 0x90 : 0x80) | (channel - 1), number, on ? 127 : 0], stamp);
}

/** The tempo slider: two control changes, the coarse half first. */
function slider(runner: CueRunner, pct: number, stamp: number) {
  const { channel, number } = messageFor("deck.tempo", runner.getSnapshot().deckId);
  const value = Math.round(sliderPlace(pct) * 16383);
  runner.onMidi([0xb0 | (channel - 1), number, value >> 7], stamp);
  runner.onMidi([0xb0 | (channel - 1), number + 32, value & 0x7f], stamp);
}

/** The platter's tick counter. */
function platter(runner: CueRunner, ticks: number, stamp: number) {
  const control = RANE_ONE.map.controls.find((c) => c.id === deckControl("deck.platter", runner.getSnapshot().deckId));
  const message = control?.messages.find((m) => m.type === "cc");
  if (!message || message.number === null) throw new Error("No platter counter");
  runner.onMidi([0xb0 | (message.channel - 1), message.number, Math.round(ticks) & 0x7f], stamp);
}

/** The time, in ms, at which a beat of the run that has just started is heard. */
function clockOf(r: Rig) {
  const session = r.sound.log.sessions[r.sound.log.sessions.length - 1];
  if (!session) throw new Error("Nothing is playing");
  return (beat: number) => (session.beatZero + (beat * 60) / session.bpm) * 1000;
}

type Hand = { beat: number; act: (stamp: number) => void };

/** Run frames every 16 ms through a take, doing what the hands do at their beats. */
function run(r: Rig, hands: readonly Hand[], { to, each }: { to?: number; each?: (beat: number, stamp: number) => void } = {}) {
  const timeOf = clockOf(r);
  const queue = [...hands].sort((a, b) => a.beat - b.beat);
  const end = timeOf(to ?? r.runner.length() + 1);
  for (let ms = r.now(); ms < end; ms += 16) {
    for (let next = queue[0]; next && timeOf(next.beat) <= ms; next = queue[0]) {
      queue.shift();
      next.act(timeOf(next.beat));
    }
    const beat = r.frame(ms);
    if (beat === null) return;
    each?.(beat, ms);
  }
}

const presses = (r: Rig, lateBeats = 0): Hand[] => {
  const { lesson } = r.runner.getSnapshot();
  if (lesson.kind !== "presses") throw new Error("Not a lesson of presses");
  return lesson.hits.flatMap((hit) => [
    { beat: hit.beat + lateBeats, act: (stamp: number) => button(r.runner, hit.control, true, stamp) },
    { beat: hit.beat + lateBeats + 0.2, act: (stamp: number) => button(r.runner, hit.control, false, stamp) },
  ]);
};

function summaryOf(r: Rig) {
  const { takes, shownId, lesson } = r.runner.getSnapshot();
  const take = takes.find((t) => t.id === shownId);
  if (!take) throw new Error("No take on show");
  return summaryOfTake(take, lesson);
}

describe("a take of button presses", () => {
  it("is scored, shown and kept, with the page's sound acting on each press", async () => {
    const r = rig({ lessonId: "loops" });
    await r.runner.start("take");
    expect(r.runner.getSnapshot().mode).toBe("take");
    expect(r.sound.log.sessions[0]).toMatchObject({ sound: "loops", bpm: 100 });
    run(r, presses(r, 0.05)); // 30 ms late

    const { mode, takes, shownId, result } = r.runner.getSnapshot();
    expect(mode).toBe("idle");
    expect(takes).toHaveLength(1);
    expect(shownId).toBe(takes[0]?.id);
    expect(result).toBe(takes[0]?.result);
    expect(summaryOf(r).complete).toBe(true);
    expect(summaryOf(r).stats[0]?.value).toBe("30 ms late");
    expect(r.sound.log.stopped).toBe(1);
    // The sound was told the beat each press was heard on, not when the message was dealt with.
    expect(r.sound.log.presses.map((p) => p.role)).toEqual(["deck.loop", "deck.loopHalve", "deck.loopHalve", "deck.loop"]);
    expect(r.sound.log.presses.map((p) => Math.round(p.heard * 100) / 100)).toEqual([16.05, 24.05, 28.05, 32.05]);
    // Four clicks in the count-in, and none through the lesson.
    expect(r.sound.log.clicks).toHaveLength(COUNT_IN);
    // Another visit finds the take again, and shows it.
    const again = rig({ storage: r.storage, lessonId: "loops" });
    expect(again.runner.getSnapshot()).toMatchObject({ shownId, result: JSON.parse(JSON.stringify(result)) as unknown });
    expect(again.runner.live.presses).toHaveLength(8);
  });

  it("takes a held button repeating itself as one press, and ignores the other deck", async () => {
    const r = rig({ lessonId: "hot-cues" });
    await r.runner.start("take");
    const repeats = [0.1, 0.2, 0.3].map((beat): Hand => ({ beat, act: (stamp) => button(r.runner, "deck.pad1", true, stamp) }));
    const other: Hand = { beat: 2, act: (stamp) => button(r.runner, "deck.pad1", true, stamp, "2") };
    // The first pad is held for a beat, sending "down" again and again.
    const hands = presses(r).filter((hand) => hand.beat !== 0.2);
    run(r, [...hands, ...repeats, other, { beat: 1, act: (stamp) => button(r.runner, "deck.pad1", false, stamp) }]);
    const summary = summaryOf(r);
    expect(summary.stats.find((s) => s.key === "right")?.value).toBe("28 of 28");
    expect(summary.stats.find((s) => s.key === "extra")?.value).toBe("none");
  });

  it("does not keep a take in which nothing came through, and says when the pads were in another mode", async () => {
    const r = rig({ lessonId: "hot-cues" });
    await r.runner.start("take");
    const { channel } = messageFor("deck.pad1", "1");
    const known = new Set(RANE_ONE.map.controls.flatMap((c) => c.messages.filter((m) => m.type === "note" && m.channel === channel).map((m) => m.number)));
    const unknown = Array.from({ length: 128 }, (_, n) => n).find((n) => !known.has(n)) ?? 0;
    run(r, [4, 8, 12].map((beat) => ({ beat, act: (stamp) => r.runner.onMidi([0x90 | (channel - 1), unknown, 127], stamp) })));
    const snap = r.runner.getSnapshot();
    expect(snap.takes).toHaveLength(0);
    expect(snap.shownId).toBeNull();
    expect(snap.result).not.toBeNull();
    expect(snap.heard).toEqual({ unknownNotes: 3 });
  });

  it("reads from the platter how long the deck took to start", async () => {
    const r = rig({ lessonId: "start" });
    await r.runner.start("take");
    let spinning = false;
    let speed = 0;
    let ticks = 0;
    const { lesson } = r.runner.getSnapshot();
    if (lesson.kind !== "presses") throw new Error("start is a lesson of presses");
    const motor = lesson.hits.map((hit): Hand => ({ beat: hit.beat, act: () => void (spinning = !spinning) }));
    run(r, [...presses(r), ...motor], {
      each: (_beat, stamp) => {
        speed = Math.max(0, Math.min(2000, speed + (spinning ? 80 : -80))); // 0.4 s from still to playing speed
        ticks += (speed * 16) / 1000;
        if (speed > 0) platter(r.runner, ticks, stamp);
      },
    });
    const motorRow = summaryOf(r).stats.find((s) => s.key === "motor");
    expect(motorRow?.value).toMatch(/^up to speed about 0\.[34]\d s after the press$/);
    expect(summaryOf(r).complete).toBe(true);
  });

  it("compares a take with the one before it at the same tempo", async () => {
    const r = rig({ lessonId: "loops" });
    for (const late of [0.15, 0.05]) {
      await r.runner.start("take");
      run(r, presses(r, late));
    }
    const { takes, lesson } = r.runner.getSnapshot();
    const [first, second] = takes;
    if (!first || !second) throw new Error("Two takes were played");
    expect(r.runner.live.compare?.id).toBe(first.id);
    r.runner.showTake(first.id);
    expect(r.runner.live.compare).toBeNull();
    const before = summaryOfTake(first, lesson);
    const [stat] = summaryOfTake(second, lesson).stats;
    expect(stat && cueChange(stat, before)).toBe("60 ms closer");
    r.runner.forgetTakes();
    expect(r.runner.getSnapshot()).toMatchObject({ takes: [], shownId: null, result: null });
    expect(loadCueTakes(r.storage).file["rane-one"]?.loops).toEqual([]);
  });
});

describe("the tempo lesson", () => {
  it("waits for the slider when its place is not known, and starts by itself once it is at rest", async () => {
    const r = rig({ lessonId: "tempo" });
    expect(r.runner.stepStatuses()[0]).toEqual({ text: NOT_SEEN, state: "unknown" });
    await r.runner.start("take");
    expect(r.runner.getSnapshot()).toMatchObject({ mode: "idle", waiting: true });
    expect(r.sound.log.sessions).toHaveLength(0);

    // Half of a 14-bit pair is not a place yet.
    const { channel, number } = messageFor("deck.tempo", "1");
    r.runner.onMidi([0xb0 | (channel - 1), number, 70], 10_100);
    r.frame(10_110);
    r.frame(10_110 + SLIDER_REST + 50);
    await Promise.resolve();
    expect(r.runner.getSnapshot().waiting).toBe(true);

    // It moves for a while: still waiting. Then it rests, and the take starts.
    let ms = 11_000;
    for (let i = 0; i <= 20; i++, ms += 50) {
      slider(r.runner, 2 - i / 20, ms);
      r.frame(ms);
    }
    expect(r.runner.getSnapshot().waiting).toBe(true);
    for (const end = ms + SLIDER_REST + 20; ms < end; ms += 16) r.frame(ms);
    await Promise.resolve();
    await Promise.resolve();
    expect(r.runner.getSnapshot()).toMatchObject({ mode: "take", waiting: false });
    expect(r.sound.log.sessions).toHaveLength(1);
  });

  it("can be stopped while it waits", async () => {
    const r = rig({ lessonId: "tempo" });
    await r.runner.start("take");
    r.runner.pickLesson("start"); // refused: a turn has been asked for
    expect(r.runner.getSnapshot().lesson.id).toBe("tempo");
    r.runner.stop();
    expect(r.runner.getSnapshot()).toMatchObject({ mode: "idle", waiting: false });
    slider(r.runner, 0, 10_200);
    for (let ms = 10_200; ms < 12_000; ms += 16) r.frame(ms);
    await Promise.resolve();
    expect(r.runner.getSnapshot().mode).toBe("idle");
  });

  it("follows the slider's fine half and the record, and is complete once matched", async () => {
    const r = rig({ lessonId: "tempo", random: () => 0.4 });
    slider(r.runner, 0, 10_000);
    expect(r.runner.stepStatuses()[0]).toEqual({ text: READY, state: "met" });
    await r.runner.start("take");
    // random() of 0.4 puts the match 3.5% above the slider, so the player's track starts slow.
    const goal = 3.5;
    expect(r.sound.log.sessions[0]?.rate).toBeCloseTo(1 / 1.035, 4);

    let ticks = 0;
    let finished = false;
    run(r, [{ beat: 9.5, act: (stamp) => slider(r.runner, goal, stamp) }], {
      each: (beat, stamp) => {
        const match = r.runner.match(beat);
        // Too early to call it matched before beat 8.
        if (beat < 7.9) expect(r.runner.getSnapshot().canFinish).toBe(false);
        // Once the tempo is right, push the record on lightly until the beats meet.
        if (match && beat > 11 && match.gapMs < -8) {
          ticks += 2;
          platter(r.runner, ticks, stamp);
        }
        if (beat > 24 && !finished) {
          finished = true;
          expect(match?.tempoRating).toBe(0);
          r.runner.finish();
        }
      },
    });
    const { takes, mode } = r.runner.getSnapshot();
    expect(mode).toBe("idle");
    const [take] = takes;
    if (take?.kind !== "tempo") throw new Error("A tempo take was played");
    expect(take.goal).toBe(goal);
    expect(take.aids).toEqual({ see: true, guide: false, sameKick: false });
    // One step of the 14-bit slider is a thousandth of a percent: a 7-bit reading could not be this close.
    expect(Math.abs(take.result.tempo ?? 1)).toBeLessThan(0.002);
    expect(Math.abs(take.result.apartMs ?? 999)).toBeLessThan(30);
    expect(take.result.worst ?? 0).toBeGreaterThan(0.25);
    expect(summaryOf(r).complete).toBe(true);
    // The track was told to catch up, then to hold.
    expect(r.sound.log.rates.some(({ rate, base }) => rate > base + 0.01)).toBe(true);
    expect(r.runner.live.drift.length).toBeGreaterThan(100);
  });
});

describe("the example", () => {
  it("plays its own presses on the beat, lights them, and keeps no take", async () => {
    const r = rig({ lessonId: "loops" });
    await r.runner.start("demo");
    const timeOf = clockOf(r);
    const lit = new Set<string>();
    run(r, [], { each: (beat) => r.runner.examplePresses(beat).forEach((part) => lit.add(part)) });
    expect(r.sound.log.presses.map((p) => Math.round(p.time * 1000))).toEqual([16, 24, 28, 32].map((beat) => Math.round(timeOf(beat))));
    expect([...lit]).toEqual([r.runner.partOf("deck.loop"), r.runner.partOf("deck.loopHalve")]);
    expect(r.runner.getSnapshot()).toMatchObject({ mode: "idle", takes: [] });
  });

  it("of the tempo lesson ends matched, needs no slider, and is shorter than a take", async () => {
    const r = rig({ lessonId: "tempo" });
    await r.runner.start("demo");
    expect(r.runner.length()).toBe(64);
    let last = r.runner.match(0);
    run(r, [], { each: (beat) => void (last = r.runner.match(beat) ?? last) });
    expect(last?.rating).toBe(0);
    expect(r.runner.getSnapshot().mode).toBe("idle");
  });
});

describe("what the picture asks for", () => {
  it("asks for HOT CUE until it was the last mode button pressed on that deck", () => {
    const r = rig({ lessonId: "hot-cues" });
    const hotCue = r.runner.partOf("deck.modeHotCue");
    expect(r.runner.targets(null).targets).toEqual([{ part: hotCue }]);
    button(r.runner, "deck.modeHotCue", true, 10_010);
    expect(r.runner.stepStatuses()[0]).toEqual({ text: READY, state: "met" });
    expect(r.runner.targets(null).targets).toEqual([]);
    r.runner.setDeck("2");
    expect(r.runner.stepStatuses()[0]?.state).toBe("unknown");
  });

  it("asks for a turning platter to be stopped", () => {
    const r = rig({ lessonId: "start" });
    expect(r.runner.stepStatuses()[0]?.state).toBe("");
    for (let i = 0; i < 40; i++) platter(r.runner, i * 20, 10_000 + i * 10);
    expect(r.runner.stepStatuses()[0]?.state).toBe("wanted");
    expect(r.runner.targets(null).targets).toEqual([{ part: r.runner.partOf("deck.startStop") }]);
    for (let ms = 10_440; ms < 10_800; ms += 16) r.frame(ms);
    expect(r.runner.stepStatuses()[0]).toEqual({ text: "Stopped.", state: "met" });
  });

  it("points at the next press from a bar before it, and asks again when the same button comes twice", async () => {
    const r = rig({ lessonId: "loops" });
    await r.runner.start("take");
    expect(r.runner.targets(10).targets).toEqual([]);
    expect(r.runner.targets(12.5).targets).toEqual([{ part: r.runner.partOf("deck.loop") }]);
    expect(r.runner.targets(24.2).key).not.toBe(r.runner.targets(27).key);
    expect(r.runner.targets(24.2).targets).toEqual(r.runner.targets(27).targets);
    r.runner.setOptions({ guide: false });
    expect(r.runner.targets(12.5).targets).toEqual([]);
  });

  it("keeps the tempo lesson's answer to itself unless asked", async () => {
    const r = rig({ lessonId: "tempo" });
    slider(r.runner, 0, 10_000);
    await r.runner.start("take");
    expect(r.runner.targets(4).targets).toEqual([]);
    r.runner.setOptions({ answer: true });
    expect(r.runner.targets(4).targets[0]).toMatchObject({ part: r.runner.partOf("deck.tempo") });
    expect(r.runner.targets(4).targets[0]?.at).toBeCloseTo(sliderPlace(3.5), 6);
  });

  it("shows the chosen deck, or only its buttons", () => {
    const r = rig({ lessonId: "start" });
    const whole = r.runner.view();
    r.runner.pickLesson("hot-cues");
    const buttons = r.runner.view();
    expect(buttons.w).toBe(whole.w);
    expect(buttons.h).toBeLessThan(whole.h / 2);
    r.runner.setDeck("2");
    expect(r.runner.view().x).toBeGreaterThan(whole.x + whole.w / 2);
  });
});

describe("what is kept", () => {
  it("remembers the options, and starts from the defaults when they cannot be read", () => {
    const storage = memory();
    rig({ storage }).runner.setOptions({ mine: false, answer: true });
    expect(rig({ storage }).runner.getSnapshot().options).toMatchObject({ music: true, mine: false, answer: true });
    storage.data.set(CUE_OPTIONS_KEY, "not json");
    expect(rig({ storage }).runner.getSnapshot().options).toMatchObject({ mine: true, answer: false });
  });

  it("leaves out saved takes it does not recognise", () => {
    const storage = memory();
    storage.data.set(CUE_TAKES_KEY, JSON.stringify({ "rane-one": { loops: [{ id: 1, lesson: "loops" }, null, 5] } }));
    expect(rig({ storage, lessonId: "loops" }).runner.getSnapshot().takes).toEqual([]);
  });

  it("closes the sound with the page", async () => {
    const r = rig();
    await r.runner.start("demo");
    r.runner.dispose();
    expect(r.sound.log.closed).toBe(true);
    expect(r.frame(12_000)).toBeNull();
  });
});
