import { describe, expect, it } from "vitest";
import {
  CORRECTION_INTERVAL_SECONDS,
  CUE_AHEAD_SECONDS,
  PlaybackEngine,
  STALL_SECONDS,
  type Deck,
  type DeckFailure,
} from "./engine.js";
import { NO_EFFECTS, filterHz, type EffectSettings, type PlaybackEffect } from "./effects.js";
import { gainAt, type PlaybackEntry, type PlaybackPlan } from "./plan.js";
import { transitionStyle } from "./transition-styles.js";

/** A deck that is a plain record of what it was told. */
class FakeDeck implements Deck {
  url: string | null = null;
  position = 0;
  paused = true;
  ready = true;
  ended = false;
  lengthSeconds: number | null = null;
  volume = 1;
  readonly calls: string[] = [];

  constructor(readonly report: (failure: "source" | "blocked") => void) {}

  load(url: string): void {
    if (this.url === url) return;
    this.url = url;
    this.position = 0;
    this.paused = true;
    this.ended = false;
    this.calls.push(`load ${url}`);
  }
  clear(): void {
    this.url = null;
    this.paused = true;
    this.calls.push("clear");
  }
  play(): void {
    this.paused = false;
    this.calls.push("play");
  }
  pause(): void {
    this.paused = true;
    this.calls.push("pause");
  }
  seek(seconds: number): void {
    this.position = seconds;
    this.calls.push(`seek ${seconds}`);
  }
  setVolume(volume: number): void {
    this.volume = volume;
  }
}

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
    medium: over.silentBecause == null ? "file" : null,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    beatSeconds: 0.5,
    effects: [],
    mixOut: null,
    silentBecause: null,
    ...over,
  };
}

function planOf(...entries: PlaybackEntry[]): PlaybackPlan {
  return { entries, totalSeconds: Math.max(0, ...entries.map((e) => e.endSeconds)) };
}

/** A deck with effects and a speed, keeping every setting it was sent. */
class FakeEffectDeck extends FakeDeck {
  effects: EffectSettings = NO_EFFECTS;
  rate = 1;
  /** Each change of the effects, and whether it was to take hold at once. */
  readonly sent: Array<{ effects: EffectSettings; atOnce: boolean }> = [];

  setEffects(effects: EffectSettings, atOnce: boolean): void {
    this.effects = effects;
    this.sent.push({ effects, atOnce });
  }
  setRate(rate: number): void {
    this.rate = rate;
  }
}

function harness<D extends FakeDeck = FakeDeck>(
  Make: new (report: (failure: "source" | "blocked") => void) => D = FakeDeck as never,
) {
  const decks: D[] = [];
  const failures: Array<[string, DeckFailure]> = [];
  const measured: Array<[string, number]> = [];
  const ended: number[] = [];
  const engine = new PlaybackEngine({
    createDeck: (report) => {
      const deck = new Make(report);
      decks.push(deck);
      return deck;
    },
    urlFor: (trackId) => `/audio/${trackId}`,
    onFailure: (trackId, failure) => failures.push([trackId, failure]),
    onMeasured: (trackId, seconds) => measured.push([trackId, seconds]),
    onEnded: (position) => ended.push(position),
    // Synchronous, so a test reads the failure on the next line.
    defer: (callback) => callback(),
  });
  const holding = (trackId: string) => decks.find((deck) => deck.url === `/audio/${trackId}`);
  return { engine, decks, failures, measured, ended, holding };
}

/** Two tracks of 100 s with a 10 s mix between them. */
const MIXED = planOf(
  entry(0, 0, 100, { fadeOutSeconds: 10 }),
  entry(1, 90, 190, { fadeInSeconds: 10 }),
);

describe("PlaybackEngine", () => {
  it("makes no deck until it is first asked to play", () => {
    const { engine, decks } = harness();
    expect(decks).toHaveLength(0);
    engine.reset();
    expect(decks).toHaveLength(0);
  });

  it("loads the sounding track at its place and starts it", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);

    const deck = holding("t0")!;
    expect(deck.calls).toEqual(["load /audio/t0", "seek 30", "play"]);
    expect(deck.volume).toBe(1);
  });

  it("loads without starting when the transport is paused", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, false, 0);

    expect(holding("t0")!.calls).toEqual(["load /audio/t0", "seek 30"]);
    expect(holding("t0")!.paused).toBe(true);
  });

  it("leaves a deck alone while it keeps time", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.position = 30.4;
    deck.calls.length = 0;

    engine.sync(MIXED, 30.5, true, 0.5);

    expect(deck.calls).toEqual([]);
  });

  it("pulls a drifting deck back, but not more than once a second", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.calls.length = 0;

    // A second behind, but it was only just started: give it time.
    deck.position = 30;
    engine.sync(MIXED, 31, true, 0.5);
    expect(deck.calls).toEqual([]);

    engine.sync(MIXED, 32, true, CORRECTION_INTERVAL_SECONDS);
    expect(deck.calls).toEqual(["seek 32"]);
  });

  it("does not correct a deck that is still buffering", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.ready = false;
    deck.calls.length = 0;

    engine.sync(MIXED, 35, true, 5);

    expect(deck.calls).toEqual([]);
  });

  it("moves a deck at once when the position was jumped", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.calls.length = 0;

    engine.sync(MIXED, 60, true, 0.1, true);

    expect(deck.calls).toEqual(["seek 60"]);
  });

  it("cues the next track on the idle deck shortly before it comes in", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 90 - CUE_AHEAD_SECONDS - 1, true, 0);
    expect(holding("t1")).toBeUndefined();

    engine.sync(MIXED, 90 - CUE_AHEAD_SECONDS, true, 1);
    const cued = holding("t1")!;
    expect(cued.calls).toEqual(["load /audio/t1", "seek 0"]);
    expect(cued.paused).toBe(true);
    expect(cued.volume).toBe(0);
  });

  it("starts the cued deck when its track comes in, and fades the two", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 85, true, 0);
    const incoming = holding("t1")!;
    const outgoing = holding("t0")!;
    incoming.calls.length = 0;

    engine.sync(MIXED, 90.05, true, 5.05);

    // Already loaded at its start, so it is not seeked or loaded again.
    expect(incoming.calls).toEqual(["play"]);
    expect(incoming.volume).toBeLessThan(0.05);
    expect(outgoing.volume).toBeGreaterThan(0.99);

    // Halfway through the mix, with both decks keeping time.
    incoming.position = 5;
    outgoing.position = 95;
    engine.sync(MIXED, 95, true, 10);
    expect(incoming.volume).toBeCloseTo(Math.SQRT1_2, 10);
    expect(outgoing.volume).toBeCloseTo(Math.SQRT1_2, 10);
    expect(incoming.calls).toEqual(["play"]);
  });

  it("has the first song ready again before a mix that repeats starts over", () => {
    const { engine, holding } = harness();
    // Heard from 82 to 108, round and round.
    const round: PlaybackPlan = {
      ...planOf(
        entry(0, 0, 100, { fadeOutSeconds: 10, soundFromSeconds: 82 }),
        entry(1, 90, 190, { fadeInSeconds: 10, soundUntilSeconds: 108 }),
      ),
      totalSeconds: 108,
      repeatFromSeconds: 82,
    };
    engine.sync(round, 99, true, 0);
    const outgoing = holding("t0")!;
    const incoming = holding("t1")!;

    // Its song is over: let go of, which is what fades it, and only then
    // loaded for the next time round.
    outgoing.calls.length = 0;
    engine.sync(round, 101, true, 2);
    expect(outgoing.calls).toEqual(["clear"]);
    engine.sync(round, 101.05, true, 2.05);
    expect(outgoing.calls).toEqual(["clear", "load /audio/t0", "seek 82"]);
    // And left alone until then.
    engine.sync(round, 107.9, true, 8.9);
    expect(outgoing.calls).toHaveLength(3);

    incoming.position = 18;
    incoming.calls.length = 0;
    engine.sync(round, 82, true, 9, true);
    // Straight into the first song, with the second ready for its own start.
    expect(outgoing.calls.slice(3)).toEqual(["play"]);
    expect(incoming.calls).toEqual(["clear"]);
    engine.sync(round, 82.05, true, 9.05);
    expect(incoming.calls).toEqual(["clear", "load /audio/t1", "seek 0"]);
  });

  it("moves a deck loaded for later when an edit moves where its song comes in", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 88, true, 0);
    const incoming = holding("t1")!;
    incoming.calls.length = 0;
    // The mix becomes a cut at its middle.
    const cut = planOf(
      entry(0, 0, 100, { soundUntilSeconds: 95 }),
      entry(1, 90, 190, { soundFromSeconds: 95 }),
    );
    engine.sync(cut, 88, true, 0.1, true);
    expect(incoming.calls).toEqual(["seek 5"]);
  });

  it("does not go back to the start of what plays once", () => {
    const { engine, holding } = harness();
    engine.sync({ ...MIXED, totalSeconds: 108 }, 105, true, 0);
    expect(holding("t0")).toBeUndefined();
  });

  it("lets go of a deck when its track has finished", () => {
    const { engine, holding, decks } = harness();
    engine.sync(MIXED, 95, true, 0);
    const outgoing = holding("t0")!;

    engine.sync(MIXED, 101, true, 6);

    expect(outgoing.url).toBeNull();
    expect(decks.filter((deck) => deck.url !== null)).toHaveLength(1);
  });

  it("pauses every sounding deck with the transport, and keeps its place", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 95, true, 0);
    holding("t0")!.position = 95;
    holding("t1")!.position = 5;

    engine.sync(MIXED, 95, false, 1);

    expect(holding("t0")!.paused).toBe(true);
    expect(holding("t1")!.paused).toBe(true);
    expect(holding("t0")!.calls.at(-1)).toBe("pause");
  });

  it("resumes from where the transport is, not where the deck stopped", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    engine.sync(MIXED, 30, false, 1);
    const deck = holding("t0")!;
    deck.calls.length = 0;

    // Seeked while paused.
    engine.sync(MIXED, 50, false, 2, true);
    expect(deck.calls).toEqual(["seek 50"]);

    engine.sync(MIXED, 50, true, 3);
    expect(deck.calls).toEqual(["seek 50", "play"]);
  });

  it("does not restart a file that ended before the library said it would", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    // The file is 80 s long; the library says 100.
    deck.position = 80;
    deck.ended = true;
    deck.paused = true;
    deck.ready = false;
    deck.calls.length = 0;

    engine.sync(MIXED, 85, true, 60);

    expect(deck.calls).toEqual([]);
  });

  it("plays an ended file again when the position moves back into it", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.position = 80;
    deck.ended = true;
    deck.paused = true;
    deck.calls.length = 0;

    engine.sync(MIXED, 20, true, 60, true);

    expect(deck.calls).toEqual(["seek 20", "play"]);
  });

  it("gives up on a track whose audio never arrives", () => {
    const { engine, holding, failures } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;
    deck.ready = false;

    engine.sync(MIXED, 31, true, 1);
    engine.sync(MIXED, 30 + STALL_SECONDS, true, STALL_SECONDS);
    expect(failures).toEqual([]);

    engine.sync(MIXED, 32 + STALL_SECONDS, true, 1 + STALL_SECONDS);
    expect(failures).toEqual([["t0", "stalled"]]);
    expect(deck.url).toBeNull();
  });

  it("reports a file that would not load against the track holding the deck", () => {
    const { engine, holding, failures } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;

    deck.report("source");

    expect(failures).toEqual([["t0", "source"]]);
    expect(deck.url).toBeNull();
  });

  it("keeps the file when the browser only refused to start it", () => {
    const { engine, holding, failures } = harness();
    engine.sync(MIXED, 30, true, 0);
    const deck = holding("t0")!;

    deck.report("blocked");

    expect(failures).toEqual([["t0", "blocked"]]);
    expect(deck.url).toBe("/audio/t0");
  });

  it("ignores a failure from a deck that holds nothing", () => {
    const { engine, decks, failures } = harness();
    engine.sync(MIXED, 30, true, 0);
    engine.reset();

    decks[0]!.report("source");

    expect(failures).toEqual([]);
  });

  it("loads a different file when the order changes under it", () => {
    const { engine, holding } = harness();
    engine.sync(MIXED, 30, true, 0);
    const swapped = planOf(entry(0, 0, 100, { trackId: "other" }), entry(1, 100, 200));

    engine.sync(swapped, 30, true, 1, true);

    expect(holding("t0")).toBeUndefined();
    // The same deck, let go of and loaded afresh.
    expect(holding("other")!.calls.slice(-4)).toEqual([
      "clear",
      "load /audio/other",
      "seek 30",
      "play",
    ]);
  });

  it("silences and frees both decks on reset", () => {
    const { engine, decks } = harness();
    engine.sync(MIXED, 95, true, 0);

    engine.reset();

    expect(decks.every((deck) => deck.url === null && deck.paused)).toBe(true);
  });

  it("never plays a track the plan marks silent", () => {
    const { engine, decks } = harness();
    const gappy = planOf(entry(0, 0, 100, { silentBecause: "streaming only" }), entry(1, 100, 200));

    engine.sync(gappy, 50, true, 0);

    expect(decks.some((deck) => deck.url === "/audio/t0")).toBe(false);
  });
});

describe("PlaybackEngine beside Spotify", () => {
  /** A file, then a Spotify track, then a file; cuts at 95 and 185. */
  const WITH_SPOTIFY = planOf(
    entry(0, 0, 100, { soundUntilSeconds: 95 }),
    entry(1, 90, 190, { medium: "spotify", soundFromSeconds: 95, soundUntilSeconds: 185 }),
    entry(2, 180, 280, { soundFromSeconds: 185 }),
  );

  it("loads nothing for a track that Spotify plays", () => {
    const { engine, decks, holding } = harness();
    engine.sync(WITH_SPOTIFY, 120, true, 0);

    expect(holding("t1")).toBeUndefined();
    expect(decks.every((deck) => deck.url === null)).toBe(true);
  });

  it("lets go of the file at the cut, with no fade before it", () => {
    const { engine, holding } = harness();
    engine.sync(WITH_SPOTIFY, 94.9, true, 0);
    expect(holding("t0")!.volume).toBe(1);

    engine.sync(WITH_SPOTIFY, 95, true, 0.1);
    expect(holding("t0")).toBeUndefined();
  });

  it("cues the file that follows a Spotify track where it will come in", () => {
    const { engine, holding } = harness();
    // Eight seconds before the cut at 185. The file came in at 180 on the
    // set clock, so it is cued five seconds into itself, silent and held.
    engine.sync(WITH_SPOTIFY, 178, true, 0);

    const deck = holding("t2")!;
    expect(deck.calls).toEqual(["load /audio/t2", "seek 5"]);
    expect(deck.volume).toBe(0);
    expect(deck.paused).toBe(true);
  });

  it("starts that file at the cut", () => {
    const { engine, holding } = harness();
    engine.sync(WITH_SPOTIFY, 178, true, 0);
    engine.sync(WITH_SPOTIFY, 185, true, 7);

    const deck = holding("t2")!;
    expect(deck.calls).toContain("play");
    expect(deck.volume).toBe(1);
  });
});

describe("PlaybackEngine and effects", () => {
  const SWEEP: PlaybackEffect = {
    id: "sweep",
    setItemId: "item-0",
    kind: "filter",
    startSeconds: 40,
    durationSeconds: 20,
    params: { mode: "highpass", from: 0, to: 1 },
  };
  const ECHO: PlaybackEffect = {
    id: "echo",
    setItemId: "item-0",
    kind: "echo",
    startSeconds: 45,
    durationSeconds: 10,
    params: { beats: 1, feedback: 0.5, mix: 0.7 },
  };

  const WITH_EFFECTS = planOf(entry(0, 0, 100, { effects: [SWEEP, ECHO] }));

  /** Plays on in 50 ms steps, with the deck keeping time, as the transport does. */
  function play(
    { engine, holding }: ReturnType<typeof harness<FakeEffectDeck>>,
    plan: PlaybackPlan,
    from: number,
    to: number,
    each: () => void = () => undefined,
  ) {
    for (let step = 0; from + step * 0.05 <= to; step += 1) {
      const position = from + step * 0.05;
      engine.sync(plan, position, true, position);
      const deck = holding("t0");
      if (deck) deck.position += 0.05 * deck.rate;
      each();
    }
  }

  it("moves a filter with the clock", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(WITH_EFFECTS, 39, true, 0);
    const deck = rig.holding("t0")!;
    expect(deck.effects.highpassHz).toBeNull();

    const cutoffs: number[] = [];
    play(rig, WITH_EFFECTS, 40, 59, () => cutoffs.push(deck.effects.highpassHz!));
    expect(cutoffs[0]).toBeCloseTo(filterHz("highpass", 0), 6);
    expect(cutoffs.at(-1)).toBeCloseTo(filterHz("highpass", 0.95), 6);
    expect(cutoffs).toEqual([...cutoffs].sort((a, b) => a - b));

    rig.engine.sync(WITH_EFFECTS, 60, true, 60);
    expect(deck.effects.highpassHz).toBeNull();
  });

  it("applies two effects that overlap", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(WITH_EFFECTS, 50, true, 0);
    const { effects } = rig.holding("t0")!;
    expect(effects.highpassHz).toBeCloseTo(filterHz("highpass", 0.5), 6);
    expect(effects.echoes).toEqual([
      { id: "echo", send: 1, delaySeconds: 0.5, feedback: 0.5, wet: 0.7 },
    ]);
  });

  it("eases into each step while playing, and jumps with a seek", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(WITH_EFFECTS, 30, true, 0);
    const deck = rig.holding("t0")!;
    // Just put on: there is nothing to ease from.
    expect(deck.sent.at(-1)!.atOnce).toBe(true);

    deck.position = 30.05;
    rig.engine.sync(WITH_EFFECTS, 30.05, true, 0.05);
    expect(deck.sent.at(-1)!.atOnce).toBe(false);

    // Into the middle of both clips.
    rig.engine.sync(WITH_EFFECTS, 50, true, 0.1, true);
    expect(deck.position).toBe(50);
    expect(deck.sent.at(-1)).toMatchObject({
      atOnce: true,
      effects: { highpassHz: expect.closeTo(filterHz("highpass", 0.5), 6) },
    });
    // And back out, to where neither is.
    rig.engine.sync(WITH_EFFECTS, 10, true, 0.15, true);
    expect(deck.sent.at(-1)).toEqual({ atOnce: true, effects: NO_EFFECTS });
  });

  it("resumes with the settings of where the transport is", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(WITH_EFFECTS, 50, true, 0);
    const deck = rig.holding("t0")!;
    deck.position = 50;
    const playing = deck.effects;
    rig.engine.sync(WITH_EFFECTS, 50, false, 1);
    expect(deck.effects).toEqual(playing);

    // Moved while paused, and then played from there.
    rig.engine.sync(WITH_EFFECTS, 55, false, 2, true);
    expect(deck.sent.at(-1)).toMatchObject({
      atOnce: true,
      effects: { highpassHz: expect.closeTo(filterHz("highpass", 0.75), 6) },
    });
    rig.engine.sync(WITH_EFFECTS, 55, true, 3);
    expect(deck.paused).toBe(false);
    expect(deck.effects.highpassHz).toBeCloseTo(filterHz("highpass", 0.75), 6);
  });

  it("hears an edit without moving the deck", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(planOf(entry(0, 0, 100)), 50, true, 0);
    const deck = rig.holding("t0")!;
    deck.position = 50;
    deck.calls.length = 0;

    // An edit arrives as a jump to the same place.
    rig.engine.sync(WITH_EFFECTS, 50, true, 0.05, true);
    expect(deck.calls).toEqual([]);
    expect(deck.effects.highpassHz).toBeCloseTo(filterHz("highpass", 0.5), 6);
    // Eased into: dragging a knob sends one of these for every step.
    expect(deck.sent.at(-1)!.atOnce).toBe(false);
  });

  it("cues the next song with the settings it will come in with", () => {
    const onSecond = planOf(
      entry(0, 0, 100),
      entry(1, 100, 200, {
        effects: [{ ...SWEEP, startSeconds: 0, params: { mode: "highpass", from: 0.5, to: 0 } }],
      }),
    );
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(onSecond, 95, true, 0);
    const cued = rig.holding("t1")!;
    expect(cued.volume).toBe(0);
    expect(cued.effects.highpassHz).toBeCloseTo(filterHz("highpass", 0.5), 6);
  });

  it("plays the song without them on a deck that has no effects", () => {
    const rig = harness();
    rig.engine.sync(WITH_EFFECTS, 50, true, 0);
    expect(rig.holding("t0")!.volume).toBe(1);
    expect(rig.holding("t0")!.paused).toBe(false);
  });

  it("still turns the level up and down on a deck that has no effects", () => {
    const level = (from: number) =>
      planOf(entry(0, 0, 100, { effects: [{ ...SWEEP, kind: "gain", params: { from, to: from } }] }));
    const rig = harness();
    rig.engine.sync(level(0.25), 50, true, 0);
    expect(rig.holding("t0")!.volume).toBe(0.25);
    // There is nothing above the file's own level to turn it up to.
    rig.engine.sync(level(1.5), 50, true, 0.05);
    expect(rig.holding("t0")!.volume).toBe(1);
  });

  it("makes new decks when the kind of deck has changed, where the old ones were", () => {
    const rig = harness(FakeEffectDeck);
    rig.engine.sync(WITH_EFFECTS, 50, true, 0);
    const [first] = rig.decks;
    rig.engine.replaceDecks();
    expect(first!.url).toBeNull();

    rig.engine.sync(WITH_EFFECTS, 50.05, true, 0.05);
    expect(rig.decks).toHaveLength(4);
    expect(rig.holding("t0")!.calls).toEqual(["load /audio/t0", "seek 50.05", "play"]);
  });
});

describe("PlaybackEngine and techniques", () => {
  /** A mix from 80 to 100 with its middle at 90, both songs at 120 BPM. */
  function mixed(technique: string): PlaybackPlan {
    const style = transitionStyle(technique)!;
    return planOf(
      entry(0, 0, 100, {
        soundUntilSeconds: style.outgoing === "stop" ? 90 : 100,
        fadeOutSeconds: style.outgoing === "fade" ? 20 : 0,
        mixOut: { transitionId: "tx", style, startSeconds: 80, seconds: 20 },
      }),
      entry(1, 80, 180, {
        soundFromSeconds: style.incoming === "start" ? 90 : 80,
        fadeInSeconds: style.incoming === "fade" ? 20 : 0,
      }),
    );
  }

  /** Both decks at a moment reached by playing up to it, keeping time. */
  function decksAt(technique: string, seconds: number) {
    const rig = harness(FakeEffectDeck);
    const plan = mixed(technique);
    for (let position = 85; position < seconds - 1e-9; position += 0.05) {
      rig.engine.sync(plan, position, true, position);
      for (const deck of rig.decks) if (!deck.paused) deck.position += 0.05 * deck.rate;
    }
    rig.engine.sync(plan, seconds, true, seconds);
    return { a: rig.holding("t0"), b: rig.holding("t1"), rig, plan };
  }

  it("cut: one song stops where the other starts, ten seconds into itself", () => {
    const before = decksAt("cut", 89.9);
    expect([before.a!.volume, before.a!.paused]).toEqual([1, false]);
    expect([before.b!.volume, before.b!.paused]).toEqual([0, true]);

    const after = decksAt("cut", 90);
    expect(after.a).toBeUndefined();
    expect([after.b!.volume, after.b!.paused, after.b!.position]).toEqual([1, false, 10]);
  });

  it("filter sweep: a crossfade, closing a high-pass on the outgoing song only", () => {
    const { a, b, plan } = decksAt("filter-sweep", 95);
    expect(a!.volume).toBeCloseTo(gainAt(plan.entries[0]!, 95), 10);
    expect(b!.volume).toBeCloseTo(gainAt(plan.entries[1]!, 95), 10);
    expect(a!.effects.highpassHz).toBeCloseTo(filterHz("highpass", 0.6), 6);
    expect(b!.effects).toEqual(NO_EFFECTS);
  });

  it.each([
    ["echo-out", "echoes"],
    ["reverb-tail", "reverbs"],
  ] as const)("%s: the song is cut and its tail rings under the next one", (technique, branch) => {
    const before = decksAt(technique, 89);
    expect(before.a!.effects.gain).toBe(1);
    expect(before.a!.effects[branch][0]!.send).toBe(1);
    expect(before.b!.paused).toBe(true);

    const after = decksAt(technique, 92);
    // Kept on the deck, with nothing going in and the tail coming out.
    expect(after.a!.volume).toBe(1);
    expect(after.a!.effects.gain).toBe(0);
    expect(after.a!.effects[branch][0]).toMatchObject({ send: 0 });
    expect(after.a!.effects[branch][0]!.wet).toBeGreaterThan(0.5);
    expect([after.b!.volume, after.b!.paused]).toEqual([1, false]);

    // And no longer than the song it came from.
    after.rig.engine.sync(after.plan, 100, true, 100);
    expect(after.rig.holding("t0")).toBeUndefined();
  });

  it("echo out: is a plain cut on a deck that has no echo", () => {
    const rig = harness();
    const plan = mixed("echo-out");
    rig.engine.sync(plan, 89, true, 0);
    expect(rig.holding("t0")!.volume).toBe(1);
    rig.engine.sync(plan, 90, true, 1);
    expect(rig.holding("t0")!.volume).toBe(0);
    expect(rig.holding("t1")!.volume).toBe(1);
  });

  it("backspin: slows the song to a groan without being pulled back into time", () => {
    const { a, b } = decksAt("backspin", 89.95);
    expect(a!.rate).toBeLessThan(0.2);
    // Nearly half a second behind the clock, which would be drift otherwise.
    expect(a!.position).toBeLessThan(89.6);
    expect(a!.calls.filter((call) => call.startsWith("seek"))).toEqual(["seek 85"]);
    expect(b!.paused).toBe(true);

    const after = decksAt("backspin", 90);
    expect(after.a).toBeUndefined();
    expect([after.b!.volume, after.b!.rate]).toEqual([1, 1]);
  });

  it("puts the speed right when it is seeked out of a backspin", () => {
    const { a, rig, plan } = decksAt("backspin", 89.8);
    rig.engine.sync(plan, 20, true, 90, true);
    expect(a!.rate).toBe(1);
    expect(a!.position).toBe(20);
  });
});

describe("PlaybackEngine and a file's real length", () => {
  /** A file the plan has a hundred seconds for, over at 80. */
  function over(deck: FakeDeck, at = 80): void {
    deck.position = at;
    deck.ended = true;
    deck.paused = true;
  }

  it("reports it once it is known, for the song that is on and the one cued", () => {
    const { engine, holding, measured } = harness();
    engine.sync(MIXED, 85, true, 0);
    expect(measured).toEqual([]);
    holding("t0")!.lengthSeconds = 99.5;
    holding("t1")!.lengthSeconds = 101;
    engine.sync(MIXED, 85.05, true, 0.05);
    engine.sync(MIXED, 85.1, true, 0.1);
    expect(measured).toEqual([
      ["t0", 99.5],
      ["t1", 101],
    ]);
    // An estimate the browser has corrected.
    holding("t0")!.lengthSeconds = 98;
    engine.sync(MIXED, 85.15, true, 0.15);
    expect(measured.at(-1)).toEqual(["t0", 98]);
  });

  it("moves on to the start of the mix when a file runs out before it", () => {
    const { engine, holding, ended } = harness();
    engine.sync(MIXED, 70, true, 0);
    over(holding("t0")!);
    engine.sync(MIXED, 80, true, 10);
    expect(ended).toEqual([90]);
    // Once, however many steps pass before the transport has moved.
    engine.sync(MIXED, 80.05, true, 10.05);
    expect(ended).toEqual([90]);
  });

  it("moves on again when the DJ goes back past its end", () => {
    const { engine, holding, ended } = harness();
    engine.sync(MIXED, 70, true, 0);
    over(holding("t0")!);
    engine.sync(MIXED, 80, true, 10);
    // Moved on into the mix, where the deck is still held. Back from there.
    engine.sync(MIXED, 90, true, 10.05, true);
    engine.sync(MIXED, 92, true, 12.05);
    engine.sync(MIXED, 84, true, 12.1, true);
    expect(ended).toEqual([90, 90]);
  });

  it("leaves a mix alone when the outgoing file runs out inside it", () => {
    const { engine, holding, ended } = harness();
    engine.sync(MIXED, 88, true, 0);
    engine.sync(MIXED, 91, true, 3);
    over(holding("t0")!, 92);
    engine.sync(MIXED, 92, true, 4);
    expect(ended).toEqual([]);
  });

  it("moves to its own end when what follows makes no sound", () => {
    const { engine, holding, ended } = harness();
    const plan = planOf(entry(0, 0, 100), entry(1, 90, 190, { silentBecause: "its file is missing" }));
    engine.sync(plan, 70, true, 0);
    over(holding("t0")!);
    engine.sync(plan, 80, true, 10);
    // The transport says what it skips from there.
    expect(ended).toEqual([100]);
  });

  it("does not hurry the last moment of a song, which a deck may reach first", () => {
    const { engine, holding, ended } = harness();
    const plan = planOf(entry(0, 0, 100), entry(1, 100, 200));
    engine.sync(plan, 95, true, 0);
    over(holding("t0")!, 100);
    engine.sync(plan, 99.8, true, 4.8);
    expect(ended).toEqual([]);
  });

  it("waits for the plan that knows the length before moving on", () => {
    const { engine, holding, ended, measured } = harness();
    engine.sync(MIXED, 70, true, 0);
    const deck = holding("t0")!;
    over(deck);
    deck.lengthSeconds = 80;
    engine.sync(MIXED, 80, true, 10);
    expect(measured).toEqual([["t0", 80]]);
    expect(ended).toEqual([]);
    engine.sync(MIXED, 80.05, true, 10.05);
    expect(ended).toEqual([90]);
  });

  it("says so again for a file that was played over again", () => {
    const { engine, holding, ended } = harness();
    engine.sync(MIXED, 70, true, 0);
    const deck = holding("t0")!;
    over(deck);
    engine.sync(MIXED, 80, true, 10);
    engine.sync(MIXED, 20, true, 11, true);
    deck.ended = false;
    over(deck);
    engine.sync(MIXED, 80, true, 71);
    expect(ended).toEqual([90, 90]);
  });
});

describe("PlaybackEngine: cueing past songs that are skipped", () => {
  const MISSING = { silentBecause: "its file is missing" };
  /** A song, two hundred seconds that are skipped, a song. */
  const GAP = planOf(entry(0, 0, 100), entry(1, 100, 300, MISSING), entry(2, 300, 400));

  it("loads the next song as early as when it follows directly", () => {
    const { engine, holding } = harness();
    engine.sync(GAP, 100 - CUE_AHEAD_SECONDS - 1, true, 0);
    expect(holding("t2")).toBeUndefined();
    engine.sync(GAP, 100 - CUE_AHEAD_SECONDS, true, 1);
    expect(holding("t2")!.calls).toEqual(["load /audio/t2", "seek 0"]);
  });

  it("has nothing left to put right when it comes in", () => {
    const { engine, holding } = harness();
    engine.sync(GAP, 95, true, 0);
    const deck = holding("t2")!;
    deck.calls.length = 0;
    engine.sync(GAP, 300, true, 5, true);
    expect(deck.calls).toEqual(["play"]);
  });

  it("counts the same way to where a repeated mix starts over", () => {
    const { engine, holding } = harness();
    // The second song is silent, so it starts over when the first is out.
    const round: PlaybackPlan = {
      ...planOf(entry(0, 0, 100, { soundFromSeconds: 60 }), entry(1, 100, 300, MISSING)),
      totalSeconds: 300,
      repeatFromSeconds: 60,
    };
    engine.sync(round, 95, true, 0);
    engine.sync(round, 100, true, 5);
    engine.sync(round, 100.05, true, 5.05);
    expect(holding("t0")!.calls.slice(-2)).toEqual(["load /audio/t0", "seek 60"]);
  });
});

describe("a song that was split", () => {
  /** Track 0 cut at its thirtieth second, and then track 1. */
  const halves = (cut: number, end = 100): PlaybackPlan =>
    planOf(
      entry(0, 0, cut, { trackId: "t0" }),
      entry(1, cut, end, { trackId: "t0", inSeconds: cut }),
      entry(2, end, end + 100, { trackId: "t1" }),
    );
  const WHOLE = planOf(entry(0, 0, 100, { trackId: "t0" }), entry(1, 100, 200, { trackId: "t1" }));

  /** The clock and every deck that is playing, a twentieth of a second at a time. */
  function run(
    h: ReturnType<typeof harness>,
    plan: PlaybackPlan,
    from: number,
    until: number,
  ): void {
    for (let tick = Math.round(from * 20); tick <= Math.round(until * 20); tick += 1) {
      h.engine.sync(plan, tick / 20, true, tick / 20);
      for (const deck of h.decks) if (!deck.paused) deck.position += 1 / 20;
    }
  }

  it("plays through the cut without the deck being told anything", () => {
    const h = harness();
    run(h, halves(30), 25, 29);
    const deck = h.holding("t0")!;
    const told = deck.calls.length;
    run(h, halves(30), 29, 35);
    expect(deck.calls.slice(told)).toEqual([]);
    expect(deck.paused).toBe(false);
    expect(h.holding("t0")).toBe(deck);
  });

  it("goes on playing while it is being split, before the cursor or after it", () => {
    for (const cut of [30, 60]) {
      const h = harness();
      run(h, WHOLE, 40, 45);
      const deck = h.holding("t0")!;
      const told = deck.calls.length;
      run(h, halves(cut), 45, 70);
      expect(deck.calls.slice(told)).toEqual([]);
    }
  });

  it("goes on playing while a song before it is split", () => {
    const h = harness();
    run(h, WHOLE, 110, 112);
    const deck = h.holding("t1")!;
    const told = deck.calls.length;
    run(h, halves(30), 112, 115);
    expect(deck.calls.slice(told)).toEqual([]);
  });

  it("cues the song after a short second half as early as after a whole song", () => {
    const h = harness();
    const plan = halves(97);
    h.engine.sync(plan, 100 - CUE_AHEAD_SECONDS + 1, true, 0);
    expect(h.holding("t1")?.paused).toBe(true);
    expect(h.holding("t0")?.paused).toBe(false);
  });

  it("moves on to the next song, not to the second half, where the file runs out early", () => {
    const h = harness();
    const plan = halves(60);
    h.engine.sync(plan, 50, true, 0);
    Object.assign(h.holding("t0")!, { position: 50, ended: true, paused: true });
    h.engine.sync(plan, 50.1, true, 0.1);
    expect(h.ended).toEqual([100]);
  });

  it("goes to the other deck where the second part is somewhere else in the song", () => {
    const h = harness();
    const plan = planOf(
      entry(0, 0, 30, { trackId: "t0" }),
      entry(1, 30, 80, { trackId: "t0", inSeconds: 50 }),
    );
    run(h, plan, 28, 29.9);
    const [first] = h.decks.filter((deck) => !deck.paused);
    expect(h.decks.filter((deck) => deck.url === "/audio/t0")).toHaveLength(2);
    run(h, plan, 30, 31);
    const [second] = h.decks.filter((deck) => !deck.paused);
    expect(second).not.toBe(first);
    expect(second!.position).toBeCloseTo(51, 0);
  });
});
