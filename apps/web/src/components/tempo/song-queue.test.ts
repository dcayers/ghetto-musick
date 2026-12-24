import { describe, expect, it } from "vitest";

import { nextInQueue, placeInQueue, queueFrom } from "./song-queue.js";

const song = (id: string, bpm: number | null = null) => ({ id, bpm });
const library = [song("a"), song("b"), song("c"), song("d"), song("timed", 128)];
const without = ["a", "b", "c", "d"];

/** Every song that comes up from one on, when each is skipped. */
function walk(from: ReturnType<typeof song>, among = without, tracks = library) {
  const queue = queueFrom(from, among);
  const seen = [from.id];
  for (let next = nextInQueue(queue, from.id, tracks); next !== null;) {
    seen.push(next);
    if (seen.length > 20) throw new Error("it goes round for ever");
    next = nextInQueue(queue, next, tracks);
  }
  return seen;
}

describe("going through the songs with no tempo", () => {
  it("takes them in the library's order, each once", () => {
    expect(walk(song("a"))).toEqual(["a", "b", "c", "d"]);
  });

  it("comes round to the ones before it when it began in the middle", () => {
    expect(walk(song("c"))).toEqual(["c", "d", "a", "b"]);
  });

  it("goes from a song that has a tempo to the first that has none", () => {
    expect(walk(song("timed", 128))).toEqual(["timed", "a", "b", "c", "d"]);
  });

  it("begins with a song that the library's filters hide", () => {
    const queue = queueFrom(song("d"), ["a", "b"]);
    expect(walk(song("d"), ["a", "b"])).toEqual(["d", "a", "b"]);
    expect(placeInQueue(queue, "d")).toBe("1 of 3 without a tempo");
  });

  it("passes over a song that has got a tempo meanwhile, or has gone", () => {
    const queue = queueFrom(song("a"), without);
    expect(nextInQueue(queue, "a", [song("a"), song("b", 120), song("d")])).toBe("d");
  });

  it("has nothing after the only one", () => {
    expect(nextInQueue(queueFrom(song("a"), ["a"]), "a", [song("a")])).toBeNull();
    expect(nextInQueue(queueFrom(song("a"), without), "a", [song("a", 128)])).toBeNull();
  });

  it("keeps the count and the order when a saved song leaves the library's list", () => {
    const queue = queueFrom(song("a"), without);
    const readAgain = [song("d"), song("new"), song("c"), song("b", 124), song("a", 128)];
    expect(nextInQueue(queue, "b", readAgain)).toBe("c");
    expect(placeInQueue(queue, "c")).toBe("3 of 4 without a tempo");
  });

  it("says no place for a song that has a tempo, nor for one on its own", () => {
    expect(placeInQueue(queueFrom(song("timed", 128), without), "timed")).toBeNull();
    expect(placeInQueue(queueFrom(song("a"), ["a"]), "a")).toBeNull();
  });
});
