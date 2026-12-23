import { describe, expect, it } from "vitest";

import { summariseFind, summariseMixer } from "./deck-lesson-engine.js";
import { DECK_ROUNDS_KEY, MAX_ROUNDS, createDeckLessonRunner, loadDeckRounds, pictureOf } from "./deck-lesson-runner.js";
import type { DeckLessonRunner, FindTurn, MixerTurn, SavedRound } from "./deck-lesson-runner.js";
import { RANE_ONE } from "./decks/rane-one.js";
import { TAKES_KEY } from "./takes.js";
import type { StorageLike } from "./takes.js";

/**
 * Whole rounds, start to saved, with no deck: MIDI bytes go in the way a
 * real one's would. What comes out is what the page shows and what storage
 * keeps.
 */

function memory(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value), removeItem: (key) => void data.delete(key) };
}

function rig({ storage = memory(), lessonId }: { storage?: StorageLike; lessonId?: string } = {}) {
  let now = 1000;
  let seed = 7;
  const runner: DeckLessonRunner = createDeckLessonRunner({
    profile: RANE_ONE,
    storage,
    ...(lessonId ? { lessonId } : {}),
    now: () => now,
    today: () => new Date(Date.UTC(2026, 0, 1, 12, 0, 0, now)),
    random: () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 2 ** 32;
    },
  });
  const at = new Map<string, number>();
  const send = (...bytes: number[]) => runner.onMidi(Uint8Array.from(bytes), now);
  const control = (part: string) => {
    const c = runner.deckState.byPart.get(part)?.[0];
    if (!c) throw new Error(`No control on "${part}"`);
    return c;
  };
  const address = (part: string, index = 0): [number, number] => {
    const [, kind, ch, n] = control(part).keys[index]?.match(/^(note|cc) ch(\d+) (?:n|cc)(\d+)$/) ?? [];
    return [(kind === "note" ? 0x90 : 0xb0) + Number(ch) - 1, Number(n)];
  };
  const value = (part: string, v: number) => {
    at.set(part, v);
    now += 5;
    send(...address(part), v);
    if (control(part).keys.length > 1) send(...address(part, 1), 0);
  };
  const slide = (part: string, to: number) => {
    let v = at.get(part) ?? 60;
    while (v !== to) value(part, (v += Math.sign(to - v)));
  };
  const press = (part: string) => {
    now += 5;
    send(...address(part), 127);
    now += 80;
    send(...address(part), 0);
  };
  /** The right small move for a control of the mixer. */
  const work = (part: string) => {
    const { cat, top } = control(part);
    if (cat === "switch") value(part, at.get(part) ? 0 : top);
    else if (cat === "button") press(part);
    else slide(part, (at.get(part) ?? 60) + 20);
  };
  const findTurn = (): FindTurn => {
    const { turn } = runner.getSnapshot();
    if (turn?.kind !== "find") throw new Error("No control is being asked for");
    return turn;
  };
  const mixerTurn = (): MixerTurn => {
    const { turn } = runner.getSnapshot();
    if (turn?.kind !== "mixer") throw new Error("No setting is being asked for");
    return turn;
  };
  const playMixer = (off = 0) => {
    runner.start();
    while (runner.getSnapshot().mode === "round") {
      for (const p of mixerTurn().ask.places) {
        const to = Math.round((p.at + (p.at > 0.5 ? -off : off)) * 127);
        slide(p.part, to < 64 ? to + 30 : to - 30);
        slide(p.part, to);
      }
      runner.go();
      expect(mixerTurn().answered).toBe(true);
      runner.go();
    }
  };
  return { runner, storage, send, value, slide, press, work, findTurn, mixerTurn, playMixer, wait: (ms: number) => void (now += ms), now: () => now };
}

const roundsOf = (runner: DeckLessonRunner): readonly SavedRound[] => runner.getSnapshot().rounds;

describe("a round of find the control", () => {
  it("asks, answers, waits for the player, and is kept", () => {
    const { runner, storage, work, findTurn, wait, press, send } = rig();
    let calls = 0;
    runner.subscribe(() => calls++);
    expect(runner.getSnapshot()).toMatchObject({ mode: "idle", groupId: "mixer", turn: null, rounds: [], shownId: null });

    runner.start();
    expect(runner.getSnapshot().mode).toBe("round");
    expect(findTurn()).toMatchObject({ number: 1, size: 8, answered: false, lit: false, note: null });

    // The first is found with the hint, after a press the map has no name for.
    send(0x94, 54, 127);
    expect(findTurn().note).toEqual({ type: "unknown" });
    runner.hint();
    expect(findTurn().lit).toBe(true);

    for (let n = 1; n <= 8; n++) {
      const { part } = findTurn().item;
      expect(findTurn().number).toBe(n);
      wait(2000);
      if (n === 2) {
        runner.skip();
        expect(findTurn()).toMatchObject({ answered: true, item: { skipped: true, ms: null } });
      } else {
        if (n === 3) {
          press("deck1.cue");
          expect(findTurn()).toMatchObject({ answered: false, lit: true, note: { type: "wrong", part: "deck1.cue" } });
        }
        // Not yet: the main button does nothing until the control is found.
        runner.go();
        expect(findTurn()).toMatchObject({ number: n, answered: false });
        work(part);
        expect(findTurn()).toMatchObject({ number: n, answered: true, note: { type: "found", part } });
      }
      runner.go();
    }

    const snap = runner.getSnapshot();
    expect(snap).toMatchObject({ mode: "idle", turn: null, roundsNote: "" });
    expect(snap.rounds).toHaveLength(1);
    const [round] = snap.rounds;
    if (round?.lesson !== "find") throw new Error("No round was kept");
    expect(snap.shownId).toBe(round.id);
    expect(round.group).toBe("mixer");
    const sum = summariseFind(round);
    expect(sum).toMatchObject({ first: 5, of: 8, complete: false, focus: { why: "skipped", part: round.items[1]?.part } });
    expect(sum.typicalMs).toBeGreaterThanOrEqual(2000);
    expect(calls).toBeGreaterThan(16);

    // Kept: another visit finds it, and asks again for what was missed.
    const again = rig({ storage });
    expect(roundsOf(again.runner)).toEqual(snap.rounds);
    again.runner.start();
    const asked = new Set<string>();
    while (again.runner.getSnapshot().mode === "round") {
      asked.add(again.findTurn().item.part);
      again.runner.skip();
      again.runner.go();
    }
    for (const item of round.items) if (!item.first) expect(asked).toContain(item.part);
    expect(roundsOf(again.runner)).toHaveLength(2);
  });

  it("says nothing new, and draws nothing new, while a wrong control keeps moving", () => {
    const { runner, slide, findTurn } = rig();
    runner.pickGroup("deck");
    runner.start();
    let calls = 0;
    runner.subscribe(() => calls++);
    slide("ch1.high", 100);
    slide("ch1.high", 20);
    expect(findTurn().item.wrongs).toEqual(["ch1.high"]);
    expect(calls).toBe(1);
  });

  it("gives nothing away on the picture until the control may be lit", () => {
    const { runner, value, now } = rig();
    runner.pickGroup("pads");
    runner.start();
    const { part } = (runner.getSnapshot().turn as FindTurn).item;
    expect(pictureOf(runner.getSnapshot())).toMatchObject({ focus: null, targets: [], ring: null });
    // The close-up is of the deck the prompt names.
    expect(pictureOf(runner.getSnapshot()).closeUp.box.x).toBe(part.startsWith("deck1.") ? 92 : 847);

    // A resting knob that twitches does not light up; one that is turned does.
    const knob = runner.deckState.byPart.get("ch1.low")?.[0];
    if (!knob) throw new Error("No bass EQ");
    for (let i = 0; i < 40; i++) value("ch1.low", 72 + (i % 2) * 3);
    expect(runner.isHot(knob, now())).toBe(false);
    for (let v = 73; v < 95; v++) value("ch1.low", v);
    expect(runner.isHot(knob, now())).toBe(true);
    expect(runner.isHot(knob, now() + 400)).toBe(false);

    expect(pictureOf(runner.getSnapshot())).toMatchObject({ focus: [part], ring: { part, found: false } });
    runner.skip();
    expect(pictureOf(runner.getSnapshot()).ring).toEqual({ part, found: false });
  });
});

describe("a round of read the mixer", () => {
  it("shows the place, then asks in words only, and is kept", () => {
    const { runner, storage, slide, mixerTurn } = rig({ lessonId: "mixer" });
    runner.setChannel(2);
    runner.start();
    const { size } = mixerTurn();
    expect(size).toBe(12);

    // Nothing is known of the fader until it moves, so it cannot be checked.
    expect(mixerTurn()).toMatchObject({ channel: 2, lit: true, status: { unknown: ["ch2.fader"], ready: false } });
    runner.go();
    expect(mixerTurn().answered).toBe(false);
    slide("ch2.high", 90);
    expect(mixerTurn().note).toMatchObject({ type: "other", part: "ch2.high" });

    for (let n = 1; n <= size; n++) {
      const turn = mixerTurn();
      expect(turn).toMatchObject({ number: n, answered: false, item: null });
      expect(turn.lit).toBe(n <= size / 2);
      const picture = pictureOf(runner.getSnapshot());
      expect(picture.focus).toEqual(turn.ask.places.map((p) => p.part));
      expect(picture.targets).toHaveLength(turn.lit ? turn.ask.places.length : 0);
      for (const p of turn.ask.places) {
        const to = Math.round(p.at * 127);
        slide(p.part, to < 64 ? to + 30 : to - 30);
        slide(p.part, to);
      }
      runner.tick();
      expect(mixerTurn().status.ready).toBe(true);
      runner.go();
      expect(mixerTurn()).toMatchObject({ number: n, answered: true, lit: true });
      expect(mixerTurn().item?.key).toBe(turn.ask.key);
      runner.go();
    }

    const snap = runner.getSnapshot();
    expect(snap.mode).toBe("idle");
    const [round] = snap.rounds;
    if (round?.lesson !== "mixer") throw new Error("No round was kept");
    expect(round).toMatchObject({ group: "faders", channel: 2, id: snap.shownId });
    expect(summariseMixer(round)).toMatchObject({ complete: true, near: 6, of: 6, focus: { landed: true } });
    expect(roundsOf(rig({ storage, lessonId: "mixer" }).runner)).toEqual(snap.rounds);
  });

  it("tells the page once when a setting becomes ready", () => {
    const { runner, slide, mixerTurn } = rig({ lessonId: "mixer" });
    runner.start();
    expect(mixerTurn().status.ready).toBe(false);
    slide("ch1.fader", 100);
    // The move itself was worth a word; the rest is noticed at the next frame.
    let calls = 0;
    runner.tick();
    runner.getSnapshot();
    runner.subscribe(() => calls++);
    slide("ch1.fader", 64);
    runner.tick();
    expect(calls).toBe(0);
    expect(mixerTurn().status.ready).toBe(true);
  });
});

describe("choosing and keeping", () => {
  it("changes nothing during a round, and keeps nothing of one that is stopped", () => {
    const { runner, storage } = rig();
    runner.pickLesson("no such lesson");
    expect(runner.getSnapshot().lesson.id).toBe("find");
    runner.start();
    runner.pickLesson("mixer");
    runner.pickGroup("deck");
    runner.setChannel(2);
    expect(runner.getSnapshot()).toMatchObject({ lesson: { id: "find" }, groupId: "mixer", channel: 1, mode: "round" });
    runner.stop();
    expect(runner.getSnapshot()).toMatchObject({ mode: "idle", turn: null, rounds: [] });
    expect((storage as ReturnType<typeof memory>).data.size).toBe(0);
  });

  it("files rounds by profile, lesson and group, and remembers each lesson's group", () => {
    const { runner, storage, playMixer } = rig();
    runner.pickGroup("effects");
    runner.pickLesson("mixer");
    runner.pickGroup("channel");
    playMixer(0.2);
    playMixer();
    const [first, second] = roundsOf(runner);
    expect(roundsOf(runner)).toHaveLength(2);
    expect(runner.getSnapshot().shownId).toBe(second?.id);
    runner.showRound(first?.id ?? 0);
    expect(runner.getSnapshot().shownId).toBe(first?.id);

    runner.pickGroup("faders");
    expect(runner.getSnapshot()).toMatchObject({ rounds: [], shownId: null });
    playMixer();
    const stored = JSON.parse(storage.getItem(DECK_ROUNDS_KEY) ?? "{}") as Record<string, Record<string, SavedRound[]>>;
    expect(stored[RANE_ONE.id]?.mixer?.map((r) => r.group)).toEqual(["channel", "channel", "faders"]);
    expect(storage.getItem(TAKES_KEY)).toBeNull();

    runner.forgetRounds();
    expect(roundsOf(runner)).toEqual([]);
    runner.pickGroup("channel");
    expect(roundsOf(runner)).toHaveLength(2);
    runner.pickLesson("find");
    expect(runner.getSnapshot().groupId).toBe("effects");
  });

  it("keeps the newest rounds of each group", () => {
    const { runner, storage } = rig();
    for (let i = 0; i < MAX_ROUNDS + 3; i++) {
      runner.start();
      while (runner.getSnapshot().mode === "round") {
        runner.skip();
        runner.go();
      }
    }
    const ids = roundsOf(runner).map((r) => r.id);
    expect(ids).toHaveLength(MAX_ROUNDS);
    expect(new Set(ids).size).toBe(MAX_ROUNDS);
    expect(loadDeckRounds(storage).file[RANE_ONE.id]?.find).toHaveLength(MAX_ROUNDS);
  });

  it("leaves out saved rounds it cannot read, and says so when the browser refuses", () => {
    const storage = memory();
    const good = { id: 1, at: "2026-01-01T12:00:00.000Z", lesson: "find", group: "mixer", items: [{ part: "ch1.low", ms: 900, wrongs: [], hinted: false, skipped: false, first: true }] };
    const mixerHalf = { ...good, lesson: "mixer", channel: 1, items: [{ key: "up", shown: true, hinted: false, ms: 5, places: [{ part: "ch1.fader", at: 1, now: 1 }] }] };
    storage.setItem(DECK_ROUNDS_KEY, JSON.stringify({ [RANE_ONE.id]: { find: [good, { ...good, items: [] }, { ...good, items: [{}] }, null, 3], mixer: [mixerHalf] } }));
    expect(loadDeckRounds(storage).file[RANE_ONE.id]).toEqual({ find: [good], mixer: [] });

    const refuses = {
      getItem: () => {
        throw new Error("private");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {},
    };
    const { runner } = rig({ storage: refuses });
    expect(runner.getSnapshot().roundsNote).toMatch(/saved rounds/);
    runner.start();
    while (runner.getSnapshot().mode === "round") {
      runner.skip();
      runner.go();
    }
    // Still there for this visit.
    expect(roundsOf(runner)).toHaveLength(1);
    expect(runner.getSnapshot().roundsNote).toMatch(/would not save the rounds/);
  });
});
