import { describe, expect, it } from "vitest";

import { partBox } from "./deck-profile.js";
import { createDeckState, messageOf } from "./deck-state.js";
import type { ControlState, DeckMessage, DeckState } from "./deck-state.js";
import { RANE_ONE } from "./decks/rane-one.js";
import * as port from "./deck-lesson-engine.js";
import type { Channel, FindItem, FindRound, MixerRound, Random } from "./deck-lesson-engine.js";
import { CLOSE_UPS, DECK_LESSONS, actionOf, deckLessonById, nameOf, partsOf, roleOf, whereOf } from "./deck-lessons.js";
import type { FindArea, FindLesson, MixerLesson, MixerSet } from "./deck-lessons.js";

/**
 * The "Know your deck" lessons must say and score exactly what the spike's
 * do, as `transition-parity.test.ts` holds the transition engine to.
 *
 * This file reaches out of the app into docs/spikes/midi-probe on purpose.
 * The spike stays the developer tool for trying lessons against a real deck,
 * so its JavaScript modules and this port must not drift apart. Both are fed
 * the same MIDI bytes and asked for the same rounds, and compared as JSON.
 *
 * If the spike's words or scoring change on purpose, port the change into
 * `deck-lessons.ts` and `deck-lesson-engine.ts` so these pass again; do not
 * loosen the comparison.
 */

interface SpikeLessons {
  DECK_LESSONS: readonly unknown[];
  roleOf(part: string): string;
  partsOf(role: string): string[];
  nameOf(part: string): string;
  whereOf(part: string): string;
  actionOf(part: string): unknown;
}
type SpikeEngine = Omit<typeof port, "createFindRound" | "createMixerRound"> & {
  createFindRound(parts: readonly string[], deck: unknown): FindRound;
  createMixerRound(set: MixerSet, channel: Channel, deck: unknown, rand: Random): MixerRound;
};
interface SpikeDeck {
  createDeckState(map: unknown): { handle(message: DeckMessage, now: number): readonly ControlState[] | null };
  messageOf(data: Uint8Array): DeckMessage;
}

// Worked out at run time, so neither TypeScript nor Vite tries to pull the spike into the app.
const spikeUrl = (name: string) => new URL(`../../../../../docs/spikes/midi-probe/${name}`, import.meta.url).href;
const lessons = (await import(/* @vite-ignore */ spikeUrl("deck-lessons.js"))) as SpikeLessons;
const engine = (await import(/* @vite-ignore */ spikeUrl("deck-lesson-engine.js"))) as SpikeEngine;
const spikeDeck = (await import(/* @vite-ignore */ spikeUrl("deck-state.js"))) as SpikeDeck;

const find = deckLessonById("find") as FindLesson;
const mixer = deckLessonById("mixer") as MixerLesson;
const allParts = [...new Set(RANE_ONE.map.controls.flatMap((c) => (c.part === null ? [] : [c.part])))];
const json = (value: unknown): string => JSON.stringify(value);

/** A repeatable random number, the spike's own checks' one. */
function seeded(seed: number): Random {
  let x = seed >>> 0;
  return () => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return x / 2 ** 32;
  };
}

describe("the lessons as data", () => {
  it("are the spike's, word for word", () => {
    expect(json(DECK_LESSONS)).toBe(json(lessons.DECK_LESSONS));
  });

  it("name, place and work every control as the spike does", () => {
    expect(allParts.length).toBeGreaterThan(80);
    for (const part of allParts) {
      expect(nameOf(part)).toBe(lessons.nameOf(part));
      expect(whereOf(part)).toBe(lessons.whereOf(part));
      expect(whereOf(part)).not.toBe("");
      expect(actionOf(part)).toEqual(lessons.actionOf(part));
      expect(roleOf(part)).toBe(lessons.roleOf(part));
      expect(partsOf(roleOf(part))).toEqual(lessons.partsOf(roleOf(part)));
    }
  });

  it("only ask for controls that are in the map, and inside the close-up they are shown in", () => {
    const boxOf = (area: FindArea, part: string) =>
      area.id === "front" ? CLOSE_UPS.front.box : area.id === "deck" || area.id === "pads" ? (part.startsWith("deck2.") ? CLOSE_UPS.deck2.box : CLOSE_UPS.deck1.box) : CLOSE_UPS.mixer.box;
    for (const area of find.areas) {
      for (const part of port.areaParts(area)) {
        expect(allParts).toContain(part);
        const drawn = RANE_ONE.layout.parts[part];
        if (!drawn) throw new Error(`"${part}" is not on the picture`);
        const inner = partBox(drawn);
        const outer = boxOf(area, part);
        const inside = inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
        expect(inside, `${part} inside its close-up`).toBe(true);
      }
    }
  });
});

describe("the small sums", () => {
  it("agree", () => {
    expect(port.CENTRE).toBe(engine.CENTRE);
    expect(port.WITHIN).toBe(engine.WITHIN);
    expect(port.RATINGS).toEqual(engine.RATINGS);
    for (let off = -0.3; off <= 0.3; off += 0.01) {
      expect(port.ratingOf(off)).toBe(engine.ratingOf(off));
      for (const part of ["ch1.fader", "mixer.crossfader", "ch2.low"]) expect(port.missText(part, off)).toBe(engine.missText(part, off));
    }
    for (const part of allParts) expect(port.twinOf(part)).toBe(engine.twinOf(part));
    for (const setting of mixer.sets.flatMap((s) => s.settings)) {
      for (const channel of [1, 2] as const) {
        expect(port.placesOf(setting, channel)).toEqual(engine.placesOf(setting, channel));
        for (const text of [setting.words, setting.sound, setting.tip]) {
          expect(port.fill(text, channel)).toBe(engine.fill(text, channel));
          expect(port.fill(text, channel)).not.toMatch(/[{}]|undefined/);
        }
      }
    }
  });

  it("choose the same rounds, whatever was missed before", () => {
    for (const area of find.areas) {
      for (let seed = 0; seed < 40; seed++) {
        const rounds: { items: FindItem[] }[] = [];
        for (let i = 0; i < 4; i++) {
          const mine = port.pickFindRound(area, find.size, rounds, seeded(seed + i));
          expect(mine).toEqual(engine.pickFindRound(area, find.size, rounds, seeded(seed + i)));
          rounds.push({ items: mine.map((part, k) => ({ part, ms: 1000 * k, wrongs: [], hinted: false, skipped: false, first: (seed + k) % 3 > 0 })) });
        }
        for (const part of port.areaParts(area)) expect(port.lastTimeFor(part, rounds, 3)).toBe(engine.lastTimeFor(part, rounds, 3));
      }
    }
    for (let seed = 0; seed < 100; seed++) expect(port.wordsOrder(["a", "b", "c", "d"], seeded(seed))).toEqual(engine.wordsOrder(["a", "b", "c", "d"], seeded(seed)));
  });
});

/** Two decks, the app's and the spike's, hearing the same bytes at the same times, and a round on each. */
function pair() {
  const deck: DeckState = createDeckState(RANE_ONE.map);
  const spike = spikeDeck.createDeckState(RANE_ONE.map);
  let now = 1000;
  let rounds: { hear(mine: readonly ControlState[] | null, message: DeckMessage): unknown; spike(owners: readonly ControlState[] | null, message: DeckMessage): unknown; state(): [unknown, unknown] } | null = null;
  const events: unknown[] = [];

  const send = (...bytes: number[]) => {
    const data = Uint8Array.from(bytes);
    const message = messageOf(data);
    const owners = deck.handle(message, now);
    const other = spikeDeck.messageOf(data);
    const spikeOwners = spike.handle(other, now);
    if (!rounds) return;
    const event = rounds.hear(owners, message);
    expect(event).toEqual(rounds.spike(spikeOwners, other));
    if (event) events.push(event);
    const [a, b] = rounds.state();
    expect(json(a)).toBe(json(b));
  };

  const at = new Map<string, number>();
  const control = (part: string): ControlState => {
    const c = deck.byPart.get(part)?.[0];
    if (!c) throw new Error(`No control on "${part}"`);
    return c;
  };
  const address = (c: ControlState, index = 0): [number, number] => {
    const [, kind, ch, n] = c.keys[index]?.match(/^(note|cc) ch(\d+) (?:n|cc)(\d+)$/) ?? [];
    return [(kind === "note" ? 0x90 : 0xb0) + Number(ch) - 1, Number(n)];
  };
  const value = (part: string, v: number) => {
    const c = control(part);
    at.set(part, v);
    now += 5;
    send(...address(c), v);
    if (c.keys.length > 1) send(...address(c, 1), 0);
  };
  const slide = (part: string, to: number) => {
    let v = at.get(part) ?? 60;
    while (v !== to) value(part, (v += Math.sign(to - v)));
  };
  const press = (part: string) => {
    const note = address(control(part));
    now += 5;
    send(...note, 127);
    now += 80;
    send(...note, 0);
  };
  const turn = (deckNumber: number, ticks: number) => {
    const c = control(`deck${deckNumber}.platter`);
    for (let i = 0; i < Math.abs(ticks); i += 2) {
      const tick = ((((at.get(c.id) ?? 0) + (ticks > 0 ? 2 : -2)) % 128) + 128) % 128;
      at.set(c.id, tick);
      now += 1;
      send(0xe0 + deckNumber - 1, i % 128, 64);
      send(0xb0 + deckNumber - 1, 6, tick);
    }
  };
  /** A paddle as the unit sends it: the FX Depth value, the six lit notes, then its own note. */
  const paddle = (n: number, depth = 54) => {
    const six = (on: boolean) => [1, 2, 3, 4, 5, 6].forEach((i) => send(i <= 3 ? 0x98 : 0x99, i - 1, on && (i === 1 || i === 4) ? 127 : 0));
    send(0xbf, 4, depth);
    six(true);
    send(0x98 + n - 1, 16, 127);
    now += 100;
    send(0x98 + n - 1, 16, 0);
    six(false);
  };
  /** The right small move for any part. */
  const work = (part: string) => {
    if (part.endsWith(".paddle")) return paddle(part.startsWith("ch1") ? 1 : 2);
    const c = control(part);
    if (c.cat === "platter") {
      turn(part.startsWith("deck1") ? 1 : 2, 200);
      return turn(part.startsWith("deck1") ? 1 : 2, -200);
    }
    if (c.cat === "encoder") {
      for (let i = 0; i < 3; i++) send(...address(c), 65);
      return;
    }
    if (c.cat === "switch") return value(part, at.get(part) ? 0 : c.top);
    if (c.cat === "button") return press(part);
    return slide(part, (at.get(part) ?? 60) + 20);
  };

  const findRound = (parts: readonly string[]) => {
    const mine = port.createFindRound(parts, deck);
    const theirs = engine.createFindRound(parts, spike);
    rounds = {
      hear: (owners, message) => mine.hear(owners, message, now),
      spike: (owners, message) => theirs.hear(owners, message, now),
      state: () => [
        [mine.phase, mine.lit, mine.items],
        [theirs.phase, theirs.lit, theirs.items],
      ],
    };
    const both = (act: (round: FindRound) => void) => {
      act(mine);
      act(theirs);
      expect(json([mine.phase, mine.lit, mine.items])).toBe(json([theirs.phase, theirs.lit, theirs.items]));
    };
    return { mine, both };
  };
  const mixerRound = (set: MixerSet, channel: Channel, seed: number) => {
    const mine = port.createMixerRound(set, channel, deck, seeded(seed));
    const theirs = engine.createMixerRound(set, channel, spike, seeded(seed));
    expect(json(mine.asks)).toBe(json(theirs.asks));
    const state = (round: MixerRound) => [round.phase, round.lit, round.index, round.status(), round.items];
    rounds = {
      hear: (owners, message) => mine.hear(owners, message),
      spike: (owners, message) => theirs.hear(owners, message),
      state: () => [state(mine), state(theirs)],
    };
    const both = (act: (round: MixerRound) => void) => {
      act(mine);
      act(theirs);
      expect(json(state(mine))).toBe(json(state(theirs)));
    };
    return { mine, both };
  };
  return { send, value, slide, press, turn, paddle, work, findRound, mixerRound, events, now: () => now, wait: (ms: number) => void (now += ms) };
}

describe("find the control, against the spike's engine", () => {
  it("finds every control there is, first time", () => {
    for (const part of find.areas.flatMap(port.areaParts)) {
      const r = pair();
      const { mine, both } = r.findRound([part]);
      both((round) => round.start(r.now()));
      r.work(part);
      expect(mine.item()?.first, part).toBe(true);
    }
  });

  it("agrees through wrong moves, hints, skips, putting back, twitches and a running motor", () => {
    const r = pair();
    const parts = ["ch1.mid", "deck1.cue", "ch1.pfl", "deck1.pad3", "fx.depth", "deck1.platter", "deck1.scroll", "deck1.startStop", "mixer.main"];
    const { mine, both } = r.findRound(parts);
    const next = () => both((round) => round.next(r.now()));
    both((round) => round.start(r.now()));
    r.wait(1500);
    r.slide("ch1.high", 90);
    r.slide("ch1.high", 60);
    r.slide("ch1.mid", 90);
    next();
    r.slide("ch1.mid", 60);
    both((round) => round.hint());
    r.press("deck2.cue");
    r.press("deck1.cue");
    next();
    both((round) => round.skip(r.now()));
    next();
    r.press("deck1.modeRoll");
    r.press("deck1.modeHotCue");
    r.press("deck1.pad3");
    next();
    r.paddle(1, 90);
    r.paddle(2, 20);
    for (let i = 0; i < 100; i++) r.value("fx.depth", 72 + (i % 2) * 3);
    r.slide("fx.depth", 100);
    next();
    r.turn(1, 4000);
    r.turn(1, -40);
    r.turn(1, -100);
    next();
    r.press("deck2.shift");
    r.send(0x94, 54, 127); // no control in the map sends this
    r.press("deck1.scroll");
    next();
    r.press("deck1.startStop");
    next();
    r.press("deck1.startStop");
    r.slide("mixer.main", 75);
    next();
    expect(mine.phase).toBe("done");
    expect(r.events.map((e) => (e as { type: string }).type)).toEqual(expect.arrayContaining(["found", "wrong", "again", "putback"]));

    const sum = port.summariseFind(mine);
    expect(json(sum)).toBe(json(engine.summariseFind(mine)));
    const before = { items: mine.items.map((i): FindItem => ({ ...i, ms: 9000, skipped: false, first: false })) };
    const was = port.summariseFind(before);
    expect(json(was)).toBe(json(engine.summariseFind(before)));
    for (const stat of sum.stats) expect(port.changeSince(stat, was)).toEqual(engine.changeSince(stat, was));
  });
});

describe("read the mixer, against the spike's engine", () => {
  const hands: Record<string, (at: number, shown: boolean) => number> = {
    exact: (at) => at,
    "9% out from words": (at, shown) => (shown ? at : at + (at > 0.5 ? -0.09 : 0.09)),
    "20% out from words": (at, shown) => (shown ? at : at + (at > 0.5 ? -0.2 : 0.2)),
  };

  it("asks, checks and adds up the same", () => {
    let seed = 1;
    for (const set of mixer.sets) {
      for (const channel of [1, 2] as const) {
        let was: port.MixerSummary | null = null;
        for (const [name, aim] of Object.entries(hands)) {
          for (const hinted of [false, true]) {
            const r = pair();
            const { mine, both } = r.mixerRound(set, channel, seed++);
            both((round) => round.start(r.now()));
            while (mine.phase !== "done") {
              const { places, shown } = mine.ask();
              if (hinted && !shown) both((round) => round.hint());
              for (const p of places) {
                const to = Math.max(0, Math.min(127, Math.round(aim(p.at, shown) * 127)));
                r.slide(p.part, to < 64 ? to + 30 : to - 30); // away first, so that every setting is a move
                r.slide(p.part, to);
              }
              both((round) => expect(round.check(r.now()), `${set.id}, ${name}`).not.toBeNull());
              both((round) => round.next(r.now()));
            }
            const sum = port.summariseMixer(mine);
            expect(json(sum)).toBe(json(engine.summariseMixer(mine)));
            for (const stat of sum.stats) expect(port.changeSince(stat, was)).toEqual(engine.changeSince(stat, was));
            expect(sum.complete).toBe(!hinted && name !== "20% out from words");
            was = sum;
          }
        }
      }
    }
  });

  it("does not check a control it has not seen, or one that only twitched", () => {
    const set = mixer.sets[0];
    if (!set) throw new Error("No sets");
    const r = pair();
    const { mine, both } = r.mixerRound(set, 1, 1);
    both((round) => round.start(r.now()));
    expect(mine.status()).toEqual({ unknown: ["ch1.fader"], moved: false, ready: false });
    for (let i = 0; i < 50; i++) r.value("ch1.fader", 63 + (i % 2));
    r.slide("ch1.high", 90);
    both((round) => expect(round.check(r.now())).toBeNull());
    r.slide("ch1.fader", 90);
    expect(mine.status().ready).toBe(true);
  });
});
