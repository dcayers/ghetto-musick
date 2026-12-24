import { describe, expect, it } from "vitest";

import { boothCues, playedIndex } from "./booth.js";
import { buildPlan, soundingNow } from "./playback/plan.js";
import type { AuditionNow } from "./playback/controller.js";
import { setClock } from "./set-clock.js";
import type { SetEffect } from "./set-effects-api.js";
import { effectsByItem } from "./song-effects.js";
import { TRACKS, type WorkspaceSet, type WorkspaceTransition } from "./workspace-data.js";

const track = (id: string) => ({
  ...TRACKS[0]!,
  id,
  title: id,
  bpm: 120,
  durationSeconds: 100,
  source: "local" as const,
  isDemo: false,
});

/** The second place is a track that has left the library, so the plan has no entry for it. */
const set: WorkspaceSet = {
  id: "set",
  name: "Friday",
  items: [
    { id: "i1", trackId: "a", notes: "" },
    { id: "i2", trackId: "gone", notes: "" },
    { id: "i3", trackId: "b", notes: "" },
  ],
  targetBpm: null,
  targetKey: null,
};
/** Ten seconds of mix, from 90 to 100. */
const transitions = [
  { id: "a>b", sourceTrackId: "a", targetTrackId: "b", technique: "blend", bars: 5 },
] as unknown as WorkspaceTransition[];
const plan = buildPlan(set, [track("a"), track("b")], transitions);

const at = (
  positionSeconds: number,
  over: { status?: "playing" | "paused" | "stopped"; audition?: AuditionNow } = {},
) =>
  playedIndex(
    { status: over.status ?? "playing", plan, positionSeconds, audition: over.audition ?? null },
    set,
  );

describe("where Play is in the running order", () => {
  it("is the song that is on, counted in the set and not in the plan", () => {
    expect(at(10)).toBe(0);
    expect(at(150)).toBe(2);
  });

  it("is the outgoing song until the mix is over", () => {
    expect(at(95)).toBe(0);
    expect(at(100)).toBe(2);
  });

  it("is held while paused, and nowhere once stopped", () => {
    expect(at(150, { status: "paused" })).toBe(2);
    expect(at(150, { status: "stopped" })).toBeNull();
  });

  it("is nowhere while a mix is being heard on its own", () => {
    expect(at(10, { audition: {} as AuditionNow })).toBeNull();
  });
});

describe("cues", () => {
  const fx = (id: string, setItemId: string, startSeconds: number, durationSeconds: number) =>
    ({
      id,
      setItemId,
      kind: "filter",
      startSeconds,
      durationSeconds,
      params: { mode: "highpass", from: 0, to: 0.7 },
    }) as unknown as SetEffect;
  const effects = [
    fx("fx-1", "i1", 60, 24),
    {
      ...fx("fx-2", "i1", 90, 8),
      kind: "echo",
      params: { beats: 0.5, feedback: 0.5, mix: 0.5 },
    } as unknown as SetEffect,
  ];
  const library = [track("a"), track("b")];
  /** The set with a place in it trimmed. */
  const trimmed = (
    itemId: string,
    points: { readonly inSeconds?: number; readonly outSeconds?: number },
  ): WorkspaceSet => ({
    ...set,
    items: set.items.map((item) => (item.id === itemId ? { ...item, ...points } : item)),
  });
  const cues = (
    itemId: string,
    from: readonly SetEffect[] = effects,
    of: WorkspaceSet = set,
    sounding: readonly string[] = [],
  ) => boothCues(effectsByItem(from, of, library, transitions).get(itemId) ?? [], 120, sounding);

  it("say when, what and for how long", () => {
    const [first, second] = cues("i1");
    expect(first).toMatchObject({ at: "1:00", line: "High-pass closing", length: "12 bars" });
    expect(second).toMatchObject({ at: "1:30", line: "Echo ½ beat", length: "4 bars" });
  });

  it("mark the one that is sounding, and no other", () => {
    const sounding = (ids: readonly string[]) =>
      cues("i1", effects, set, ids).map((cue) => cue.isSounding);
    expect(sounding(["fx-2"])).toEqual([false, true]);
    expect(sounding([])).toEqual([false, false]);
  });

  it("leave out one that a trim has cut out", () => {
    const early = cues("i1", effects, trimmed("i1", { outSeconds: 88 }));
    expect(early.map(({ id }) => id)).toEqual(["fx-1"]);
    const late = cues("i1", effects, trimmed("i1", { inSeconds: 85 }));
    expect(late.map(({ id }) => id)).toEqual(["fx-2"]);
  });

  it("call one that a trim cuts into for the part that is heard", () => {
    const [late] = cues("i1", effects, trimmed("i1", { inSeconds: 70 }));
    expect(late).toMatchObject({ id: "fx-1", at: "1:10", length: "7 bars" });
    const [, early] = cues("i1", effects, trimmed("i1", { outSeconds: 94 }));
    expect(early).toMatchObject({ id: "fx-2", at: "1:30", length: "2 bars" });
  });

  it("are lit at their moment on the set's clock when the song has an in point", () => {
    // The second song comes in half a minute into its own audio.
    const of = trimmed("i3", { inSeconds: 30 });
    const own = [fx("whole", "i3", 60, 8), fx("cut", "i3", 26, 8)];
    const start = setClock(of, library, transitions).slots[1]!.startSeconds;
    const played = buildPlan(of, library, transitions, new Map(), "unconfigured", own);
    const litAt = (intoClip: number) =>
      cues("i3", own, of, soundingNow(played, start + intoClip, true).effectIds)
        .filter((cue) => cue.isSounding)
        .map(({ id }) => id);

    // Named by what the deck reads: a minute into the song, and as it comes in.
    expect(cues("i3", own, of).map(({ id, at }) => [id, at])).toEqual([
      ["cut", "0:30"],
      ["whole", "1:00"],
    ]);
    // Heard that long into the clip, less the half a minute that is not played.
    expect(litAt(0.1)).toEqual(["cut"]);
    expect(litAt(4.1)).toEqual([]);
    expect(litAt(29.9)).toEqual([]);
    expect(litAt(30.1)).toEqual(["whole"]);
    expect(litAt(38.1)).toEqual([]);
  });
});
