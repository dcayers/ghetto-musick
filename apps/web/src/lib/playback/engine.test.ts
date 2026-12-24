import { describe, expect, it } from "vitest";
import {
  CORRECTION_INTERVAL_SECONDS,
  CUE_AHEAD_SECONDS,
  PlaybackEngine,
  STALL_SECONDS,
  type Deck,
  type DeckFailure,
} from "./engine.js";
import type { PlaybackEntry, PlaybackPlan } from "./plan.js";

/** A deck that is a plain record of what it was told. */
class FakeDeck implements Deck {
  url: string | null = null;
  position = 0;
  paused = true;
  ready = true;
  ended = false;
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
    trackId: `t${index}`,
    title: `Track ${index}`,
    artist: "",
    startSeconds: start,
    endSeconds: end,
    soundFromSeconds: start,
    soundUntilSeconds: end,
    medium: over.silentBecause == null ? "file" : null,
    fadeInSeconds: 0,
    fadeOutSeconds: 0,
    silentBecause: null,
    ...over,
  };
}

function planOf(...entries: PlaybackEntry[]): PlaybackPlan {
  return { entries, totalSeconds: Math.max(0, ...entries.map((e) => e.endSeconds)) };
}

function harness() {
  const decks: FakeDeck[] = [];
  const failures: Array<[string, DeckFailure]> = [];
  const engine = new PlaybackEngine({
    createDeck: (report) => {
      const deck = new FakeDeck(report);
      decks.push(deck);
      return deck;
    },
    urlFor: (trackId) => `/audio/${trackId}`,
    onFailure: (trackId, failure) => failures.push([trackId, failure]),
    // Synchronous, so a test reads the failure on the next line.
    defer: (callback) => callback(),
  });
  const holding = (trackId: string) => decks.find((deck) => deck.url === `/audio/${trackId}`);
  return { engine, decks, failures, holding };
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
