import { describe, expect, it } from "vitest";
import {
  buildPlan,
  comingSkips,
  comingSkipsMessage,
  gainAt,
  hasAudio,
  nextAudible,
  playBlocker,
  settle,
  silentReason,
  skippedMessage,
  soundingAt,
  stepTarget,
  type PlaybackPlan,
} from "./plan.js";
import { setClock } from "../set-clock.js";
import {
  TRACKS,
  type TrackSource,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../workspace-data.js";

/** A library track; the demo fixture supplies every field a test does not care about. */
function track(
  id: string,
  over: { source?: TrackSource | null; duration?: number | null; bpm?: number; isDemo?: boolean } = {},
): WorkspaceTrack {
  return {
    ...TRACKS[0]!,
    id,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    bpm: over.bpm ?? 120,
    durationSeconds: over.duration === undefined ? 100 : over.duration,
    source: over.source === undefined ? "local" : over.source,
    isDemo: over.isDemo ?? false,
  };
}

function setOf(...trackIds: string[]): WorkspaceSet {
  return {
    id: "set-1",
    name: "Friday",
    targetBpm: 120,
    targetKey: "",
    items: trackIds.map((trackId, index) => ({ id: `item-${index}`, trackId })),
  } as unknown as WorkspaceSet;
}

/** A planned mix of `bars` bars. At 120 BPM a bar is two seconds. */
function mix(from: string, to: string, bars: number): WorkspaceTransition {
  return {
    id: `${from}>${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars,
  } as unknown as WorkspaceTransition;
}

/** Three local tracks, 100 s each, with a 10 s mix out of each. */
function threeLocal(unplayable = new Map<string, string>()): PlaybackPlan {
  const tracks = [track("a"), track("b"), track("c")];
  return buildPlan(setOf("a", "b", "c"), tracks, [mix("a", "b", 5), mix("b", "c", 5)], unplayable);
}

describe("buildPlan", () => {
  it("lays tracks out on the set clock", () => {
    const tracks = [track("a"), track("b"), track("c")];
    const set = setOf("a", "b", "c");
    const transitions = [mix("a", "b", 5), mix("b", "c", 5)];
    const plan = buildPlan(set, tracks, transitions);
    const clock = setClock(set, tracks, transitions);

    expect(plan.entries.map((entry) => entry.startSeconds)).toEqual(
      clock.slots.map((slot) => slot.startSeconds),
    );
    expect(plan.entries.map((entry) => [entry.startSeconds, entry.endSeconds])).toEqual([
      [0, 100],
      [90, 190],
      [180, 280],
    ]);
    // The transport ends where every header says the set does.
    expect(plan.totalSeconds).toBe(clock.totalSeconds);
  });

  it("fades both sides of a mix across exactly its overlap", () => {
    const [a, b, c] = threeLocal().entries;
    expect([a!.fadeInSeconds, a!.fadeOutSeconds]).toEqual([0, 10]);
    expect([b!.fadeInSeconds, b!.fadeOutSeconds]).toEqual([10, 10]);
    expect([c!.fadeInSeconds, c!.fadeOutSeconds]).toEqual([10, 0]);
  });

  it("has no fade where there is no planned mix", () => {
    const plan = buildPlan(setOf("a", "b"), [track("a"), track("b")], []);
    expect(plan.entries.map((entry) => [entry.fadeInSeconds, entry.fadeOutSeconds])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(plan.entries[1]!.startSeconds).toBe(100);
  });

  it("plays its own side of a mix with a track that makes no sound", () => {
    const tracks = [track("a"), track("b", { source: "streaming" }), track("c")];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, [mix("a", "b", 5), mix("b", "c", 5)]);
    const [a, b, c] = plan.entries;

    // The mix is where the plan says it is, whoever can be heard in it.
    expect(a!.fadeOutSeconds).toBe(10);
    expect(c!.fadeInSeconds).toBe(10);
    // A track that makes no sound has nothing to fade.
    expect([b!.fadeInSeconds, b!.fadeOutSeconds]).toEqual([0, 0]);
    // The clock still counts the streaming track: the views show it there.
    expect(c!.startSeconds).toBe(180);
  });

  it("leaves out an item whose track is not held, as the clock does", () => {
    const plan = buildPlan(setOf("a", "ghost", "b"), [track("a"), track("b")], []);
    expect(plan.entries.map((entry) => entry.trackId)).toEqual(["a", "b"]);
    expect(plan.entries.map((entry) => entry.index)).toEqual([0, 1]);
  });

  it("is empty for an empty set", () => {
    const plan = buildPlan(setOf(), [track("a")], []);
    expect(plan).toEqual({ entries: [], totalSeconds: 0 });
  });
});

describe("silentReason", () => {
  const none = new Map<string, string>();

  it("plays a track with a local file", () => {
    expect(silentReason(track("a"), none)).toBeNull();
  });

  it.each([
    ["streaming", "streaming only, so there is no file to play"],
    ["missing", "its file is missing"],
    [null, "it has no audio file"],
  ] as const)("does not play a %s track", (source, reason) => {
    expect(silentReason(track("a", { source }), none)).toBe(reason);
  });

  it("does not play a demo track, whatever its source says", () => {
    expect(silentReason(track("a", { isDemo: true }), none)).toBe("the demo has no audio files");
  });

  it("does not play a local track that was tried and failed", () => {
    const failed = new Map([["a", "its file is not on this computer right now"]]);
    expect(silentReason(track("a"), failed)).toBe("its file is not on this computer right now");
    expect(silentReason(track("b"), failed)).toBeNull();
  });
});

describe("playBlocker", () => {
  it("lets a set with any audible track play", () => {
    const tracks = [track("a", { source: "streaming" }), track("b")];
    expect(playBlocker(buildPlan(setOf("a", "b"), tracks, []))).toBeNull();
  });

  it("asks for tracks when the set is empty", () => {
    expect(playBlocker(buildPlan(setOf(), [], []))).toBe("add tracks first");
  });

  it("says so when nothing in the set has a file", () => {
    const tracks = [track("a", { source: "streaming" }), track("b", { source: "missing" })];
    const plan = buildPlan(setOf("a", "b"), tracks, []);
    expect(hasAudio(plan)).toBe(false);
    expect(playBlocker(plan)).toBe("none of this set's tracks has a local file to play");
  });

  it("names the demo when that is the whole reason", () => {
    const tracks = [track("a", { isDemo: true }), track("b", { isDemo: true })];
    expect(playBlocker(buildPlan(setOf("a", "b"), tracks, []))).toBe("the demo has no audio files");
  });
});

describe("soundingAt", () => {
  it("is one track at full level outside a mix", () => {
    const sounding = soundingAt(threeLocal(), 50);
    expect(sounding.map((s) => [s.entry.trackId, s.offsetSeconds, s.gain])).toEqual([["a", 50, 1]]);
  });

  it("is both tracks during a mix, each at its own place", () => {
    const sounding = soundingAt(threeLocal(), 95);
    expect(sounding.map((s) => [s.entry.trackId, s.offsetSeconds])).toEqual([
      ["a", 95],
      ["b", 5],
    ]);
  });

  it("crossfades at equal power", () => {
    const plan = threeLocal();
    for (const position of [90.5, 93, 95, 97, 99.5]) {
      const [out, into] = soundingAt(plan, position);
      expect(out!.gain ** 2 + into!.gain ** 2).toBeCloseTo(1, 10);
    }
    // Halfway, both sit at the same level.
    const [out, into] = soundingAt(plan, 95);
    expect(out!.gain).toBeCloseTo(Math.SQRT1_2, 10);
    expect(into!.gain).toBeCloseTo(Math.SQRT1_2, 10);
  });

  it("starts the incoming track from silence and ends the outgoing one in it", () => {
    const [, b] = threeLocal().entries;
    expect(gainAt(b!, 90)).toBe(0);
    expect(gainAt(b!, 100)).toBe(1);
    expect(gainAt(b!, 180)).toBe(1);
    expect(gainAt(b!, 190)).toBeCloseTo(0, 10);
  });

  it("never lists a track that makes no sound", () => {
    const tracks = [track("a", { source: "streaming" }), track("b")];
    const plan = buildPlan(setOf("a", "b"), tracks, []);
    expect(soundingAt(plan, 50)).toEqual([]);
    expect(soundingAt(plan, 150).map((s) => s.entry.trackId)).toEqual(["b"]);
  });

  it("is empty at and past the end", () => {
    const plan = threeLocal();
    expect(soundingAt(plan, plan.totalSeconds)).toEqual([]);
  });

  it("fades out alone across a mix into a track with no audio", () => {
    const tracks = [track("a"), track("b", { source: "streaming" })];
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)]);

    // Before the mix: full level.
    expect(soundingAt(plan, 89).map((s) => [s.entry.trackId, s.gain])).toEqual([["a", 1]]);
    // Halfway through it: the outgoing track only, on its way down.
    const [halfway, ...others] = soundingAt(plan, 95);
    expect(others).toEqual([]);
    expect(halfway!.entry.trackId).toBe("a");
    expect(halfway!.gain).toBeCloseTo(Math.SQRT1_2, 10);
    expect(soundingAt(plan, 99.9)[0]!.gain).toBeLessThan(0.02);
  });

  it("fades in alone across a mix out of a track with no audio", () => {
    const tracks = [track("a", { source: "streaming" }), track("b")];
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)]);

    expect(soundingAt(plan, 90)[0]!.gain).toBe(0);
    expect(soundingAt(plan, 95)[0]!.gain).toBeCloseTo(Math.SQRT1_2, 10);
    expect(soundingAt(plan, 100)[0]!.gain).toBe(1);
  });
});

describe("settle", () => {
  it("stays put where something is sounding", () => {
    expect(settle(threeLocal(), 42)).toEqual({ positionSeconds: 42, skipped: [] });
  });

  it("jumps a silent opening track and names it", () => {
    const tracks = [track("a", { source: "streaming" }), track("b")];
    const plan = buildPlan(setOf("a", "b"), tracks, []);
    const settled = settle(plan, 0);

    expect(settled.positionSeconds).toBe(100);
    expect(settled.skipped.map((entry) => entry.trackId)).toEqual(["a"]);
  });

  it("jumps from the end of one audible track to the start of the next", () => {
    const tracks = [
      track("a"),
      track("b", { source: "streaming" }),
      track("c", { source: "missing" }),
      track("d"),
    ];
    const plan = buildPlan(setOf("a", "b", "c", "d"), tracks, []);
    const settled = settle(plan, 100);

    expect(settled.positionSeconds).toBe(300);
    expect(settled.skipped.map((entry) => entry.trackId)).toEqual(["b", "c"]);
  });

  it("does not name a silent track that had already gone by", () => {
    const tracks = [track("a", { source: "streaming" }), track("b"), track("c", { source: "streaming" }), track("d")];
    const plan = buildPlan(setOf("a", "b", "c", "d"), tracks, []);
    expect(settle(plan, 250).skipped.map((entry) => entry.trackId)).toEqual(["c"]);
  });

  it("ends the set when nothing audible is left", () => {
    const tracks = [track("a"), track("b", { source: "streaming" })];
    const plan = buildPlan(setOf("a", "b"), tracks, []);
    const settled = settle(plan, 100);

    expect(settled.positionSeconds).toBeNull();
    expect(settled.skipped.map((entry) => entry.trackId)).toEqual(["b"]);
  });

  it("keeps playing an audible track while a silent one overlaps its end", () => {
    const tracks = [track("a"), track("b", { source: "streaming" }), track("c")];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, [mix("a", "b", 5), mix("b", "c", 5)]);
    // The streaming track has "come in" at 90, but A is still sounding.
    expect(settle(plan, 95)).toEqual({ positionSeconds: 95, skipped: [] });
    expect(settle(plan, 100).positionSeconds).toBe(180);
  });
});

describe("nextAudible", () => {
  it("finds the next track with audio at or after a moment", () => {
    const plan = threeLocal();
    expect(nextAudible(plan, 0)?.trackId).toBe("a");
    expect(nextAudible(plan, 1)?.trackId).toBe("b");
    expect(nextAudible(plan, 181)).toBeNull();
  });
});

describe("comingSkips", () => {
  const STREAMING = "streaming only, so there is no file to play";

  it("is empty when the next track can be played", () => {
    const coming = comingSkips(threeLocal(), 10);
    expect(coming).toEqual({ skipped: [], endsSet: false });
    expect(comingSkipsMessage(coming)).toBeNull();
  });

  it("names the silent track after the one playing, from its first second", () => {
    const tracks = [track("a"), track("b", { source: "streaming" }), track("c")];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, [mix("a", "b", 5)]);
    const coming = comingSkips(plan, 0);

    expect(coming.skipped.map((entry) => entry.trackId)).toEqual(["b"]);
    expect(coming.endsSet).toBe(false);
    expect(comingSkipsMessage(coming)).toBe(`Will skip Title b: ${STREAMING}.`);
  });

  it("still says so while the mix into the silent track is on", () => {
    const tracks = [track("a"), track("b", { source: "streaming" })];
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)]);

    // 95 is inside the planned mix: only the outgoing track can be heard.
    expect(comingSkips(plan, 95).skipped.map((entry) => entry.trackId)).toEqual(["b"]);
  });

  it("says when skipping them ends the set", () => {
    const tracks = [track("a"), track("b", { source: "streaming" }), track("c", { source: "missing" })];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, []);
    const coming = comingSkips(plan, 50);

    expect(coming.skipped.map((entry) => entry.trackId)).toEqual(["b", "c"]);
    expect(coming.endsSet).toBe(true);
    expect(comingSkipsMessage(coming)).toBe("Will skip 2 tracks with no audio to play.");
  });

  it("looks past the incoming track during a mix of two audible ones", () => {
    const tracks = [track("a"), track("b"), track("c", { source: "streaming" })];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, [mix("a", "b", 5)]);

    // In the a→b mix, what follows is what follows b.
    expect(comingSkips(plan, 95).skipped.map((entry) => entry.trackId)).toEqual(["c"]);
    // Before it, b is next and can be played.
    expect(comingSkips(plan, 50).skipped).toEqual([]);
  });

  it("is empty on the last track, and while nothing is sounding", () => {
    const plan = threeLocal();
    expect(comingSkips(plan, 250)).toEqual({ skipped: [], endsSet: false });
    expect(comingSkips(plan, plan.totalSeconds)).toEqual({ skipped: [], endsSet: false });
  });
});

describe("stepTarget", () => {
  const plan = threeLocal();

  it("goes to the next track's start, and nowhere from the last", () => {
    expect(stepTarget(plan, 10, 1)).toBe(90);
    expect(stepTarget(plan, 95, 1)).toBe(180);
    expect(stepTarget(plan, 200, 1)).toBeNull();
  });

  it("goes back to the start of the track that is playing", () => {
    expect(stepTarget(plan, 150, -1)).toBe(90);
    expect(stepTarget(plan, 50, -1)).toBe(0);
  });

  it("goes back a whole track when this one has only just begun", () => {
    expect(stepTarget(plan, 91, -1)).toBe(0);
    expect(stepTarget(plan, 182, -1)).toBe(90);
  });

  it("passes over tracks that make no sound", () => {
    const tracks = [track("a"), track("b", { source: "streaming" }), track("c")];
    const gappy = buildPlan(setOf("a", "b", "c"), tracks, []);
    expect(stepTarget(gappy, 10, 1)).toBe(200);
    expect(stepTarget(gappy, 201, -1)).toBe(0);
  });
});

describe("skippedMessage", () => {
  const tracks = [
    track("a", { source: "streaming" }),
    track("b", { source: "missing" }),
    track("c"),
  ];
  const plan = buildPlan(setOf("a", "b", "c"), tracks, []);

  it("says nothing when nothing was skipped", () => {
    expect(skippedMessage([])).toBeNull();
  });

  it("names one skipped track and why", () => {
    expect(skippedMessage([plan.entries[0]!])).toBe(
      "Skipped Title a: streaming only, so there is no file to play.",
    );
  });

  it("counts several", () => {
    expect(skippedMessage(plan.entries.slice(0, 2))).toBe(
      "Skipped 2 tracks with no audio to play.",
    );
  });
});
