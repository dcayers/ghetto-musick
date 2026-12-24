import { describe, expect, it } from "vitest";

import { gapsIn, sameSong, sameSongAfter } from "./same-song.js";
import { ACTIVE_SET, TRACKS, TRANSITIONS, type WorkspaceSet } from "./workspace-data.js";

const part = (trackId: string, inSeconds: number, outSeconds: number) => ({
  trackId,
  inSeconds,
  durationSeconds: outSeconds - inSeconds,
});

describe("sameSong", () => {
  it("is nothing between two songs", () => {
    expect(sameSong(part("a", 0, 70), part("b", 70, 100), "Opus")).toBeNull();
  });

  it("says that a song that was split plays on", () => {
    // As the clock adds them up, which is not to the last decimal.
    expect(sameSong(part("a", 10.1, 70.2), part("a", 70.2, 100), "Opus")).toEqual({
      text: "Plays on",
      sentence: "Opus plays on. There is no mix to plan between two parts of one song.",
    });
  });

  it("says where it goes to when it is anywhere else", () => {
    expect(sameSong(part("a", 0, 70), part("a", 130.5, 200), "Opus")?.text).toBe("Cuts to 2:10.5");
    expect(sameSong(part("a", 0, 70), part("a", 0, 70), "Opus")?.text).toBe("Cuts to 0:00");
  });
});

describe("sameSongAfter", () => {
  const [one, two] = TRACKS;
  const set: WorkspaceSet = {
    ...ACTIVE_SET,
    items: [
      { id: "first", trackId: one!.id, notes: null, inSeconds: null, outSeconds: 70 },
      { id: "second", trackId: one!.id, notes: null, inSeconds: 70, outSeconds: null },
      { id: "other", trackId: two!.id, notes: null, inSeconds: null, outSeconds: null },
    ],
  };

  it("is about the item that is asked for and the one after it", () => {
    const after = (itemId?: string) => sameSongAfter(set, TRACKS, [], itemId)?.text;
    expect([after("first"), after("second"), after("other"), after(undefined)]).toEqual([
      "Plays on",
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("gapsIn", () => {
  const of = (...trackIds: string[]): WorkspaceSet => ({
    ...ACTIVE_SET,
    items: trackIds.map((trackId, at) => ({ id: `${at}`, trackId, notes: null })),
  });
  const mixes = [{ ...TRANSITIONS[0]!, sourceTrackId: "a", targetTrackId: "b" }];

  it("counts neighbours that have no mix", () => {
    expect(gapsIn(of("a", "b", "c"), mixes)).toBe(1);
    expect(gapsIn(of("b", "a"), mixes)).toBe(1);
    expect([gapsIn(of("a", "b"), mixes), gapsIn(of("a"), mixes), gapsIn(of(), mixes)]).toEqual([0, 0, 0]);
  });

  it("does not count two parts of one song, which have none to plan", () => {
    expect(gapsIn(of("a", "a", "b"), mixes)).toBe(0);
    expect(gapsIn(of("a", "a", "c"), mixes)).toBe(1);
  });
});
