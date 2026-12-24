import { describe, expect, it } from "vitest";

import type { Deck } from "./playback/engine.js";
import { SongClocks } from "./song-clocks.js";

/** A deck as a record of what it was told, which plays when the test says so. */
function fakeDeck() {
  const told: string[] = [];
  const deck = {
    position: 0,
    paused: true,
    ready: true,
    ended: false,
    load: (url: string) => void told.push(`load ${url}`),
    clear: () => void told.push("clear"),
    play: () => undefined,
    pause: () => undefined,
    seek: () => undefined,
    setVolume: () => undefined,
  };
  return { deck, told };
}

describe("a song played from a file", () => {
  const twoDecks = () => {
    const clocks = new SongClocks(() => 0);
    const made = [fakeDeck(), fakeDeck()];
    let next = 0;
    const create = clocks.watching(() => made[next++]!.deck as Deck);
    const decks = [create(() => undefined), create(() => undefined)] as const;
    return { clocks, made, decks };
  };

  it("is where the deck that plays it is", () => {
    const { clocks, made, decks } = twoDecks();
    decks[0].load("a");
    decks[1].load("b");
    Object.assign(made[0]!.deck, { paused: false, position: 12.34 });
    expect(clocks.inFile("a")).toBe(12.34);
    // Loaded for later, and not running yet.
    expect(clocks.inFile("b")).toBeNull();
    // The deck is still told everything.
    expect(made[0]!.told).toEqual(["load a"]);
  });

  it("is where the running one is when two hold the same file", () => {
    const { clocks, made, decks } = twoDecks();
    decks[0].load("a");
    decks[1].load("a");
    Object.assign(made[1]!.deck, { paused: false, position: 40 });
    expect(clocks.inFile("a")).toBe(40);
  });

  it("is nowhere while it loads, and once the deck has let go of it", () => {
    const { clocks, made, decks } = twoDecks();
    decks[0].load("a");
    Object.assign(made[0]!.deck, { paused: false, ready: false });
    expect(clocks.inFile("a")).toBeNull();
    made[0]!.deck.ready = true;
    expect(clocks.inFile("a")).toBe(0);
    decks[0].clear();
    expect(clocks.inFile("a")).toBeNull();
    expect(made[0]!.told).toEqual(["load a", "clear"]);
  });
});

describe("a song on Spotify", () => {
  const seen = (progressMs: number | null, over: object = {}) => ({
    isPlaying: true,
    progressMs,
    item: { spotifyId: "sp-a" },
    ...over,
  });
  /** A clock the test moves, and a look that takes as long as it is told. */
  const world = async () => {
    const time = { ms: 0 };
    const clocks = new SongClocks(() => time.ms);
    await clocks.playing("a", Promise.resolve({ spotifyId: "sp-a" }));
    const look = <T extends ReturnType<typeof seen>>(answer: T, tookMs = 100) =>
      clocks.looking(async () => {
        time.ms += tookMs;
        return answer;
      });
    return { time, clocks, look };
  };

  it("is not known until it has been asked, and is carried on from the answer", async () => {
    const { time, clocks, look } = await world();
    expect(clocks.onSpotifyNow("a")).toBeNull();
    time.ms = 2000;
    await look(seen(1500));
    // Right half-way through the hundred milliseconds it took.
    expect(clocks.onSpotifyNow("a")).toBeCloseTo(1.55);
    time.ms += 3000;
    expect(clocks.onSpotifyNow("a")).toBeCloseTo(4.55);
    expect(clocks.onSpotifyNow("b")).toBeNull();
  });

  it("hands the answer on as it is", async () => {
    const { look } = await world();
    const answer = seen(1500);
    expect(await look(answer)).toBe(answer);
  });

  it("is not known once it was told something else, or is doing something else", async () => {
    const { clocks, look } = await world();
    await look(seen(1500));
    clocks.stopping();
    expect(clocks.onSpotifyNow("a")).toBeNull();

    await clocks.playing("a", Promise.resolve({ spotifyId: "sp-a" }));
    expect(clocks.onSpotifyNow("a")).toBeNull();
    await look(seen(1500));
    await look(seen(1700, { isPlaying: false }));
    expect(clocks.onSpotifyNow("a")).toBeNull();
    await look(seen(1700, { item: { spotifyId: "another" } }));
    expect(clocks.onSpotifyNow("a")).toBeNull();
  });

  it("does not take a place from an answer that a command overtook", async () => {
    const { clocks } = await world();
    let answer: (value: ReturnType<typeof seen>) => void = () => undefined;
    const looking = clocks.looking(() => new Promise<ReturnType<typeof seen>>((r) => (answer = r)));
    await clocks.playing("a", Promise.resolve({ spotifyId: "sp-a" }));
    answer(seen(60_000));
    await looking;
    expect(clocks.onSpotifyNow("a")).toBeNull();
  });

  it("keeps to the last good answer when one was slow to come", async () => {
    const { time, clocks, look } = await world();
    await look(seen(1000));
    time.ms = 5000;
    await look(seen(9000), 2000);
    expect(clocks.onSpotifyNow("a")).toBeCloseTo(1 + 6.95);
  });

  it("passes on a start that failed", async () => {
    const { clocks } = await world();
    await expect(clocks.playing("b", Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(clocks.onSpotifyNow("b")).toBeNull();
  });
});
