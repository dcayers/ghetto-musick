import { describe, expect, it } from "vitest";
import {
  EMPTY_PLAN,
  buildPlan,
  comingSkips,
  comingSkipsMessage,
  cutNotice,
  gainAt,
  goOf,
  hasAudio,
  heardSeconds,
  nextAudible,
  needsProcessing,
  nextThrough,
  playBlocker,
  playBlockerFix,
  playability,
  runOf,
  samePlace,
  settle,
  silentReason,
  skippedMessage,
  songSecondsAt,
  soundAt,
  soundingAt,
  soundingNow,
  stepTarget,
  type PlaybackPlan,
  type SpotifyAccess,
} from "./plan.js";
import { NO_EFFECTS, filterHz, type PlaybackEffect } from "./effects.js";
import { SWEEP_AMOUNT } from "./transition-styles.js";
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

  it("says how long the whole song is, and nothing where the library does not know", () => {
    const tracks = [track("a"), track("b", { duration: null }), track("c", { duration: 0 })];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, []);
    // The layout reads 0 as not known too, and assumes a length for both.
    expect(plan.entries.map((entry) => entry.audioSeconds)).toEqual([100, null, null]);
    expect(plan.entries[2]!.endSeconds - plan.entries[2]!.startSeconds).toBe(100);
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

describe("heardSeconds", () => {
  it("is the clock's own time where something is sounding throughout", () => {
    const plan = buildPlan(setOf("a", "b"), [track("a"), track("b")], [mix("a", "b", 5)]);
    expect(heardSeconds(plan, 40, 150)).toBe(110);
  });

  it("leaves out what is skipped", () => {
    const tracks = [track("a"), track("b", { source: "missing" }), track("c")];
    const plan = buildPlan(setOf("a", "b", "c"), tracks, []);
    expect(heardSeconds(plan, 95, 200)).toBe(5);
    expect(heardSeconds(plan, 95, 210)).toBe(15);
    expect(heardSeconds(plan, 120, 180)).toBe(0);
  });
});

describe("samePlace", () => {
  const planWith = (seconds: number | null, trim = {}) => {
    const set = setOf("a", "b", "c");
    const items = set.items.map((item, index) => (index === 1 ? { ...item, ...trim } : item));
    return buildPlan(
      { ...set, items },
      [track("a"), track("b", { duration: seconds }), track("c")],
      [],
    );
  };
  // The middle song is assumed to be as long as the others: 100 to 200.
  const before = planWith(null);

  it("stays in its song, the same way into it", () => {
    for (const after of [planWith(60), planWith(300)]) {
      expect(samePlace(before, after, 0)).toBe(0);
      expect(samePlace(before, after, 42)).toBe(42);
      expect(samePlace(before, after, 130)).toBe(130);
    }
    expect(samePlace(before, planWith(60), 200)).toBe(160);
    expect(samePlace(before, planWith(300), 215)).toBe(415);
  });

  it("keeps its distance from the end where the song turned out not to go so far", () => {
    // Eight seconds before the song after it.
    expect(samePlace(before, planWith(60), 192)).toBe(152);
    // Never before the song's own start.
    expect(samePlace(before, planWith(20), 125)).toBe(100);
  });

  it("goes by the song's own time when it is trimmed", () => {
    // In at 80 with no length known: half the assumed length is taken to follow.
    const trimmed = planWith(null, { inSeconds: 80 });
    const known = planWith(300, { inSeconds: 80 });
    expect(samePlace(trimmed, known, 110)).toBe(110);
    expect(samePlace(trimmed, known, trimmed.entries[2]!.startSeconds + 5)).toBe(325);
  });

  it("leaves a place past the end of the set as far past it", () => {
    expect(samePlace(before, before, 350)).toBe(350);
    expect(samePlace(before, planWith(60), 350)).toBe(310);
  });

  it("stays in the song that is heard where a mix is a cut", () => {
    const cutAt = (seconds: number) =>
      buildPlan(
        setOf("a", "b"),
        [track("a", { duration: seconds }), track("b", { source: "streaming" })].map((each) =>
          each.id === "b" ? { ...each, streamingProvider: "spotify" as const } : each,
        ),
        [mix("a", "b", 16)],
        new Map(),
        "ready",
      );
    const [short, long] = [cutAt(100), cutAt(110)];
    const [a, b] = short.entries;
    // Up to the cut the first is heard, though the second has come in.
    const heard = a!.soundUntilSeconds - 1;
    expect(heard).toBeGreaterThan(b!.startSeconds);
    expect(samePlace(short, long, heard)).toBe(heard);
    // And from there on the second, which now comes in ten seconds later.
    expect(samePlace(short, long, a!.soundUntilSeconds + 1)).toBe(a!.soundUntilSeconds + 11);
  });

  it("leaves a place alone when its song has gone", () => {
    // Only the first song is left.
    const after = buildPlan(setOf("a"), [track("a")], []);
    expect(samePlace(before, after, 130)).toBe(130);
    expect(samePlace(EMPTY_PLAN, after, 30)).toBe(30);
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

/* ------------------------------------------------------------- Spotify -- */

/** A track the library knows by its Spotify id, with no file here. */
function onSpotify(id: string, over: { source?: TrackSource | null } = {}): WorkspaceTrack {
  return {
    ...track(id, { source: over.source === undefined ? "streaming" : over.source }),
    streamingProvider: "spotify",
  };
}

const NOTHING_LEARNED = new Map<string, string>();

describe("playability", () => {
  it("has Spotify play a Spotify track once the connection allows it", () => {
    expect(playability(onSpotify("a"), NOTHING_LEARNED, "ready")).toEqual({
      medium: "spotify",
      silentBecause: null,
    });
  });

  it("says what is wrong with the connection when it does not", () => {
    const reasons = (["checking", "disconnected", "reconnect", "permission"] as const).map(
      (access) => playability(onSpotify("a"), NOTHING_LEARNED, access),
    );
    expect(reasons.map((reason) => reason.medium)).toEqual([null, null, null, null]);
    expect(reasons.map((reason) => reason.silentBecause)).toEqual([
      "FlowGraph is still checking the Spotify connection",
      "Spotify is not connected",
      "Spotify has to be connected again",
      "Spotify has to be connected again to allow playback",
    ]);
  });

  it("treats a Spotify track as a plain streaming entry where there is no Spotify to use", () => {
    expect(silentReason(onSpotify("a"), NOTHING_LEARNED, "unconfigured")).toBe(
      "streaming only, so there is no file to play",
    );
    // The default, so everything written before Spotify playback still holds.
    expect(silentReason(onSpotify("a"), NOTHING_LEARNED)).toBe(
      "streaming only, so there is no file to play",
    );
  });

  it("plays the file when a track has both a file and a Spotify id", () => {
    expect(playability(onSpotify("a", { source: "local" }), NOTHING_LEARNED, "ready").medium).toBe(
      "file",
    );
  });

  it("falls back to Spotify when the file has gone missing", () => {
    expect(playability(onSpotify("a", { source: "missing" }), NOTHING_LEARNED, "ready").medium).toBe(
      "spotify",
    );
  });

  it("does not send a streaming entry from another service to Spotify", () => {
    const tidal = { ...track("a", { source: "streaming" }), streamingProvider: "tidal" };
    expect(playability(tidal, NOTHING_LEARNED, "ready")).toEqual({
      medium: null,
      silentBecause: "streaming only, so there is no file to play",
    });
  });

  it("keeps what was learned by trying ahead of everything but the demo", () => {
    const learned = new Map([["a", "Spotify could not find this track"]]);
    expect(silentReason(onSpotify("a"), learned, "ready")).toBe("Spotify could not find this track");
  });
});

/** a (file), b (Spotify), c (file): 100 s each, a 10 s mix planned out of each. */
function fileSpotifyFile(spotify: SpotifyAccess = "ready"): PlaybackPlan {
  const tracks = [track("a"), onSpotify("b"), track("c")];
  return buildPlan(
    setOf("a", "b", "c"),
    tracks,
    [mix("a", "b", 5), mix("b", "c", 5)],
    NOTHING_LEARNED,
    spotify,
  );
}

describe("buildPlan with a Spotify track", () => {
  it("leaves the set clock exactly as it was", () => {
    const withSpotify = fileSpotifyFile();
    const allLocal = threeLocal();
    expect(withSpotify.totalSeconds).toBe(allLocal.totalSeconds);
    expect(withSpotify.entries.map((entry) => [entry.startSeconds, entry.endSeconds])).toEqual(
      allLocal.entries.map((entry) => [entry.startSeconds, entry.endSeconds]),
    );
  });

  it("cuts at the middle of each planned mix instead of blending", () => {
    const [a, b, c] = fileSpotifyFile().entries;
    // a ends at 100 and b comes in at 90: the mix is 90–100, its middle 95.
    expect([a!.soundFromSeconds, a!.soundUntilSeconds]).toEqual([0, 95]);
    expect([b!.soundFromSeconds, b!.soundUntilSeconds]).toEqual([95, 185]);
    expect([c!.soundFromSeconds, c!.soundUntilSeconds]).toEqual([185, 280]);
    expect([a!.medium, b!.medium, c!.medium]).toEqual(["file", "spotify", "file"]);
  });

  it("fades nothing on either side of a cut", () => {
    const [a, b, c] = fileSpotifyFile().entries;
    expect([a!.fadeInSeconds, a!.fadeOutSeconds]).toEqual([0, 0]);
    expect([b!.fadeInSeconds, b!.fadeOutSeconds]).toEqual([0, 0]);
    expect([c!.fadeInSeconds, c!.fadeOutSeconds]).toEqual([0, 0]);
  });

  it("never has two tracks sounding at once, and no gap between them", () => {
    const plan = fileSpotifyFile();
    for (let position = 0; position < plan.totalSeconds; position += 0.5) {
      expect(soundingAt(plan, position)).toHaveLength(1);
    }
  });

  it("brings the incoming track in that far into itself, at full level", () => {
    const plan = fileSpotifyFile();
    const [before] = soundingAt(plan, 94.9);
    expect(before!.entry.trackId).toBe("a");
    expect(before!.gain).toBe(1);

    const [after] = soundingAt(plan, 95);
    expect(after!.entry.trackId).toBe("b");
    // b came in at 90 on the set clock, so at 95 it is five seconds in.
    expect(after!.offsetSeconds).toBe(5);
    expect(after!.gain).toBe(1);
  });

  it("cuts between two Spotify tracks too", () => {
    const tracks = [onSpotify("a"), onSpotify("b")];
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)], NOTHING_LEARNED, "ready");
    const [a, b] = plan.entries;
    expect(a!.soundUntilSeconds).toBe(95);
    expect(b!.soundFromSeconds).toBe(95);
  });

  it("still blends two files that sit beside a Spotify track", () => {
    const tracks = [track("a"), track("b"), onSpotify("c")];
    const plan = buildPlan(
      setOf("a", "b", "c"),
      tracks,
      [mix("a", "b", 5), mix("b", "c", 5)],
      NOTHING_LEARNED,
      "ready",
    );
    const [a, b] = plan.entries;
    expect(a!.fadeOutSeconds).toBe(10);
    expect(b!.fadeInSeconds).toBe(10);
    // And b's other side, into Spotify, is a cut.
    expect(b!.fadeOutSeconds).toBe(0);
    expect(b!.soundUntilSeconds).toBe(185);
  });

  it("plays a Spotify track whole, unfaded, beside a track that makes no sound", () => {
    const tracks = [onSpotify("a"), track("b", { source: "streaming" })];
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)], NOTHING_LEARNED, "ready");
    const [a] = plan.entries;
    expect([a!.soundFromSeconds, a!.soundUntilSeconds]).toEqual([0, 100]);
    expect(a!.fadeOutSeconds).toBe(0);
  });

  it("lets a file fade alone beside a Spotify track that cannot be played", () => {
    const [a, b] = fileSpotifyFile("disconnected").entries;
    expect(b!.medium).toBeNull();
    expect(b!.silentBecause).toBe("Spotify is not connected");
    // As beside any silent track: the plan's fade, on the side that is heard.
    expect(a!.fadeOutSeconds).toBe(10);
    expect(a!.soundUntilSeconds).toBe(100);
  });

  it("joins tracks with no planned mix end to start, as it does for files", () => {
    const tracks = [onSpotify("a"), onSpotify("b")];
    const plan = buildPlan(setOf("a", "b"), tracks, [], NOTHING_LEARNED, "ready");
    const [a, b] = plan.entries;
    expect(a!.soundUntilSeconds).toBe(100);
    expect(b!.soundFromSeconds).toBe(100);
  });
});

describe("moving around a plan with a cut", () => {
  it("sends Next to where the next track is heard, not to where it comes in", () => {
    const plan = fileSpotifyFile();
    // At 90 the Spotify track has come in on the clock and a is still on.
    expect(stepTarget(plan, 50, 1)).toBe(95);
    expect(stepTarget(plan, 92, 1)).toBe(95);
    expect(stepTarget(plan, 95, 1)).toBe(185);
  });

  it("sends Previous to the start of what is heard", () => {
    const plan = fileSpotifyFile();
    expect(stepTarget(plan, 120, -1)).toBe(95);
    // Just into b: back to a.
    expect(stepTarget(plan, 96, -1)).toBe(0);
  });

  it("finds the next track by where it is heard", () => {
    const plan = fileSpotifyFile();
    expect(nextAudible(plan, 92)!.trackId).toBe("b");
    expect(nextThrough(plan, 0.1, "file")!.trackId).toBe("c");
    expect(nextThrough(plan, 0, "spotify")!.trackId).toBe("b");
    expect(nextThrough(plan, 186, "file")).toBeNull();
  });

  it("stays put anywhere in a plan with no silence in it", () => {
    const plan = fileSpotifyFile();
    for (const position of [0, 94.9, 95, 184.9, 185, 279]) {
      expect(settle(plan, position)).toEqual({ positionSeconds: position, skipped: [] });
    }
  });
});

describe("playBlocker with Spotify tracks", () => {
  const allSpotify = (access: SpotifyAccess) =>
    buildPlan(setOf("a", "b"), [onSpotify("a"), onSpotify("b")], [], NOTHING_LEARNED, access);

  it("lets a set of Spotify tracks play", () => {
    expect(playBlocker(allSpotify("ready"))).toBeNull();
    expect(hasAudio(allSpotify("ready"))).toBe(true);
  });

  it("names the Spotify problem, which is the one thing to fix", () => {
    expect(playBlocker(allSpotify("disconnected"))).toBe("Spotify is not connected");
    expect(playBlocker(allSpotify("permission"))).toBe(
      "Spotify has to be connected again to allow playback",
    );
    expect(playBlocker(allSpotify("checking"))).toBe(
      "FlowGraph is still checking the Spotify connection",
    );
  });

  it("says there is no file where there is no Spotify to use", () => {
    expect(playBlocker(allSpotify("unconfigured"))).toBe(
      "none of this set's tracks has a local file to play",
    );
  });
});

describe("cutNotice", () => {
  it("says a planned mix will be a cut, and why", () => {
    expect(cutNotice(fileSpotifyFile())).toBe(
      "Mixes with a Spotify track play as a cut: Spotify does not allow its audio to be blended.",
    );
  });

  it("says nothing for a set of files", () => {
    expect(cutNotice(threeLocal())).toBeNull();
  });

  it("says nothing when no mix was planned beside the Spotify track", () => {
    const tracks = [track("a"), onSpotify("b")];
    expect(cutNotice(buildPlan(setOf("a", "b"), tracks, [], NOTHING_LEARNED, "ready"))).toBeNull();
  });

  it("says nothing when the Spotify track cannot be played", () => {
    expect(cutNotice(fileSpotifyFile("disconnected"))).toBeNull();
  });
});

describe("playBlockerFix", () => {
  const allSpotify = (access: SpotifyAccess) =>
    buildPlan(setOf("a", "b"), [onSpotify("a"), onSpotify("b")], [], NOTHING_LEARNED, access);

  it("says where to connect when the connection is what stops the set", () => {
    for (const access of ["disconnected", "reconnect", "permission"] as const) {
      expect(playBlockerFix(allSpotify(access))).toBe(
        "Open Import from Spotify, in the library, to connect it.",
      );
    }
  });

  it("says to wait while the connection is still being checked", () => {
    expect(playBlockerFix(allSpotify("checking"))).toBe("Press Play again in a moment.");
  });

  it("has nothing to offer a set that can play", () => {
    expect(playBlockerFix(allSpotify("ready"))).toBeNull();
    expect(playBlockerFix(threeLocal())).toBeNull();
  });

  it("has nothing to offer a set that no step here would make play", () => {
    expect(playBlockerFix(allSpotify("unconfigured"))).toBeNull();
    expect(playBlockerFix(buildPlan(setOf(), [], []))).toBeNull();
  });
});

describe("effects in the plan", () => {
  const tracks = [track("a"), track("b", { bpm: 150 }), track("a2")];

  function effect(over: Partial<PlaybackEffect> & { id: string; setItemId: string }): PlaybackEffect {
    return {
      kind: "gain",
      startSeconds: 20,
      durationSeconds: 10,
      params: { from: 1, to: 0 },
      ...over,
    } as PlaybackEffect;
  }

  it("has none until it is given some", () => {
    const [a] = buildPlan(setOf("a", "b"), tracks, []).entries;
    expect(a!.effects).toEqual([]);
    expect(soundAt(a!, 50)).toEqual({ offsetSeconds: 50, level: 1, rate: 1, effects: NO_EFFECTS });
  });

  it("lays an effect over one occurrence of a song and not the other", () => {
    const plan = buildPlan(setOf("a", "b", "a"), tracks, [], new Map(), "unconfigured", [
      effect({ id: "second-time", setItemId: "item-2" }),
      effect({ id: "elsewhere", setItemId: "another-set" }),
    ]);
    expect(plan.entries.map((entry) => entry.effects.map(({ id }) => id))).toEqual([
      [],
      [],
      ["second-time"],
    ]);
  });

  it("finds the right item when one before it is not held", () => {
    const plan = buildPlan(setOf("ghost", "a"), tracks, [], new Map(), "unconfigured", [
      effect({ id: "x", setItemId: "item-1" }),
    ]);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({ setItemId: "item-1", effects: [{ id: "x" }] });
  });

  it("places an effect in the song's own time, wherever the song is in the set", () => {
    const plan = buildPlan(setOf("a", "b"), tracks, [mix("a", "b", 5)], new Map(), "unconfigured", [
      effect({ id: "x", setItemId: "item-1" }),
    ]);
    const b = plan.entries[1]!;
    // "b" comes in at 90, so its 25th second is the set's 115th.
    expect(b.startSeconds).toBe(90);
    expect(soundAt(b, 115).effects.gain).toBeCloseTo(0.5, 10);
    expect(soundingNow(plan, 109.9, true).effectIds).toEqual([]);
    expect(soundingNow(plan, 110, true)).toEqual({
      effectIds: ["x"],
      transitionId: null,
      names: ["Level"],
    });
    expect(soundingNow(plan, 120, true).effectIds).toEqual([]);
  });

  it("times an echo at the tempo of the song it is on", () => {
    const [, b] = buildPlan(setOf("a", "b"), tracks, [], new Map(), "unconfigured", [
      effect({
        id: "x",
        setItemId: "item-1",
        kind: "echo",
        params: { beats: 1, feedback: 0.5, mix: 0.5 },
      }),
    ]).entries;
    expect(soundAt(b!, 125).effects.echoes[0]!.delaySeconds).toBeCloseTo(0.4, 10);
  });

  it("puts nothing on a song Spotify plays, or one that makes no sound", () => {
    const streamed = {
      ...track("s", { source: "streaming" as const }),
      streamingProvider: "spotify",
    };
    const plan = buildPlan(
      setOf("s", "m"),
      [streamed, track("m", { source: "missing" })],
      [],
      new Map(),
      "ready",
      [effect({ id: "x", setItemId: "item-0" }), effect({ id: "y", setItemId: "item-1" })],
    );
    expect(plan.entries.map((entry) => entry.medium)).toEqual(["spotify", null]);
    expect(plan.entries.map((entry) => entry.effects)).toEqual([[], []]);
    expect(soundingNow(plan, 25, true).effectIds).toEqual([]);
  });

  it("lays effects over a song on Spotify once they are heard there, and nothing else", () => {
    const streamed = tracks.map((each) =>
      each.id === "a" || each.id === "b"
        ? { ...each, source: "streaming" as const, streamingProvider: "spotify" as const }
        : each,
    );
    const build = (hasSpotifyEffects: boolean) =>
      buildPlan(
        setOf("a", "b"),
        streamed,
        [],
        new Map(),
        "ready",
        [
          effect({
            id: "reverb",
            setItemId: "item-0",
            kind: "reverb",
            params: { mix: 0.5, decaySeconds: 2 },
          }),
        ],
        hasSpotifyEffects,
      );
    const off = build(false);
    const on = build(true);
    expect(off.hasSpotifyEffects).toBeUndefined();
    expect(on.hasSpotifyEffects).toBe(true);
    expect(on.entries.map((entry) => entry.effects.map(({ id }) => id))).toEqual([["reverb"], []]);
    // The songs come and go as they did: still no fade, and still a cut.
    const without = ({ entries }: PlaybackPlan) => entries.map((entry) => ({ ...entry, effects: [] }));
    expect(without(on)).toEqual(without(off));
    // It is not this page's Web Audio that they go through.
    expect(soundingNow(on, 25, false).names).toEqual(["Reverb"]);
    expect(needsProcessing(on)).toBe(false);
  });

  it("names nothing a browser without Web Audio cannot play", () => {
    const plan = buildPlan(setOf("a"), tracks, [], new Map(), "unconfigured", [
      effect({ id: "level", setItemId: "item-0" }),
      effect({
        id: "reverb",
        setItemId: "item-0",
        kind: "reverb",
        params: { mix: 0.5, decaySeconds: 2 },
      }),
    ]);
    expect(needsProcessing(plan)).toBe(true);
    expect(soundingNow(plan, 25, true).names).toEqual(["Level", "Reverb"]);
    expect(soundingNow(plan, 25, false)).toEqual({
      effectIds: ["level"],
      transitionId: null,
      names: ["Level"],
    });
  });
});

describe("techniques in the plan", () => {
  /** Two local songs with a ten-second mix from 90 to 100, middle at 95. */
  function mixed(technique: string, over: { b?: Parameters<typeof track>[1] } = {}): PlaybackPlan {
    return buildPlan(
      setOf("a", "b"),
      [track("a"), track("b", over.b)],
      [{ ...mix("a", "b", 5), technique }],
    );
  }

  it("leaves the set clock alone, whatever the technique", () => {
    const clock = (technique: string) => {
      const { entries, totalSeconds } = mixed(technique);
      return [totalSeconds, ...entries.map((entry) => [entry.startSeconds, entry.endSeconds])];
    };
    for (const technique of ["cut", "filter-sweep", "echo-out", "reverb-tail", "backspin", "custom"]) {
      expect(clock(technique), technique).toEqual(clock("blend"));
    }
  });

  it.each(["blend", "long-blend", "loop-build", "genre-flip", "acapella-over", "custom", "new"])(
    "crossfades a %s",
    (technique) => {
      const [a, b] = mixed(technique).entries;
      expect(a).toMatchObject({ mixOut: null, fadeOutSeconds: 10, soundUntilSeconds: 100 });
      expect(b).toMatchObject({ fadeInSeconds: 10, soundFromSeconds: 90 });
      expect(soundAt(a!, 95).level).toBeCloseTo(Math.SQRT1_2, 10);
      expect(soundAt(a!, 95).effects).toBe(NO_EFFECTS);
    },
  );

  it.each(["cut", "backspin"])("stops one song and starts the other at the middle of a %s", (technique) => {
    const plan = mixed(technique);
    const [a, b] = plan.entries;
    expect([a!.soundUntilSeconds, b!.soundFromSeconds]).toEqual([95, 95]);
    expect([a!.fadeOutSeconds, b!.fadeInSeconds]).toEqual([0, 0]);
    expect(soundingAt(plan, 94.9).map(({ entry, gain }) => [entry.trackId, gain])).toEqual([["a", 1]]);
    expect(
      soundingAt(plan, 95).map(({ entry, gain, offsetSeconds }) => [entry.trackId, gain, offsetSeconds]),
    ).toEqual([["b", 1, 5]]);
  });

  it.each(["echo-out", "reverb-tail"])("rings the outgoing song on under the next one: %s", (technique) => {
    const plan = mixed(technique);
    expect(soundingAt(plan, 94.9).map(({ entry }) => entry.trackId)).toEqual(["a"]);
    // Both decks are held to the end of the mix: one full, one only ringing.
    expect(soundingAt(plan, 95).map(({ entry, gain }) => [entry.trackId, gain])).toEqual([
      ["a", 1],
      ["b", 1],
    ]);
    const [a] = plan.entries;
    expect(soundAt(a!, 94).effects.gain).toBe(1);
    expect(soundAt(a!, 95).effects.gain).toBe(0);
    // Not past the end of the song.
    expect(soundingAt(plan, 100).map(({ entry }) => entry.trackId)).toEqual(["b"]);
  });

  it("closes a filter over a sweep's crossfade", () => {
    const [a, b] = mixed("filter-sweep").entries;
    expect(soundAt(a!, 95).level).toBeCloseTo(Math.SQRT1_2, 10);
    expect(soundAt(a!, 95).effects.highpassHz).toBeCloseTo(filterHz("highpass", SWEEP_AMOUNT / 2), 6);
    // Nothing before the mix, and nothing on the song coming in.
    expect(soundAt(a!, 89).effects).toBe(NO_EFFECTS);
    expect(soundAt(b!, 95).effects).toBe(NO_EFFECTS);
  });

  it("slows a backspin down and accounts for the time it loses", () => {
    const [a] = mixed("backspin").entries;
    expect(soundAt(a!, 93.9)).toMatchObject({ rate: 1, offsetSeconds: expect.closeTo(93.9, 10) });
    const late = soundAt(a!, 94.99);
    expect(late.rate).toBeLessThan(0.15);
    expect(late.offsetSeconds).toBeCloseTo(94.55, 2);
  });

  it("adds a technique to the effects already on the song", () => {
    const plan = buildPlan(
      setOf("a", "b"),
      [track("a"), track("b")],
      [{ ...mix("a", "b", 5), technique: "echo-out" }],
      new Map(),
      "unconfigured",
      [
        {
          id: "level",
          setItemId: "item-0",
          kind: "gain",
          startSeconds: 80,
          durationSeconds: 20,
          params: { from: 0.5, to: 0.5 },
        },
        {
          id: "echo",
          setItemId: "item-0",
          kind: "echo",
          startSeconds: 80,
          durationSeconds: 20,
          params: { beats: 0.5, feedback: 0.3, mix: 0.4 },
        },
      ],
    );
    const { effects } = soundAt(plan.entries[0]!, 92);
    expect(effects.gain).toBe(0.5);
    expect(effects.echoes.map(({ id }) => id)).toEqual(["echo", "mix:echo"]);
    expect(soundingNow(plan, 92, true)).toEqual({
      effectIds: ["level", "echo"],
      transitionId: "a>b",
      names: ["Level", "Echo", "Echo out"],
    });
  });

  it("names a technique only while it can be heard", () => {
    const plan = mixed("echo-out");
    expect(soundingNow(plan, 89, true).names).toEqual([]);
    expect(soundingNow(plan, 90, true).names).toEqual(["Echo out"]);
    expect(soundingNow(plan, 99, true).names).toEqual(["Echo out"]);
    expect(soundingNow(plan, 101, true).names).toEqual([]);
    expect(soundingNow(plan, 95, false)).toEqual({ effectIds: [], transitionId: null, names: [] });
    // Slowing a song down takes no Web Audio.
    expect(soundingNow(mixed("backspin"), 94.5, false).names).toEqual(["Backspin"]);
    expect(needsProcessing(mixed("backspin"))).toBe(false);
    expect(needsProcessing(plan)).toBe(true);
  });

  it("needs a mix with a length to play a technique in", () => {
    const plan = buildPlan(
      setOf("a", "b"),
      [track("a"), track("b")],
      [{ ...mix("a", "b", 5), bars: null, technique: "echo-out" }],
    );
    expect(plan.entries[0]!.mixOut).toBeNull();
    expect(plan.entries[1]!.startSeconds).toBe(100);
  });

  it("fades beside a silent song as before, whatever the technique", () => {
    const [a] = mixed("echo-out", { b: { source: "missing" } }).entries;
    expect(a).toMatchObject({ mixOut: null, fadeOutSeconds: 10, soundUntilSeconds: 100 });
  });

  it("does not blame Spotify for a cut the DJ planned", () => {
    expect(cutNotice(mixed("cut"))).toBeNull();
    expect(cutNotice(mixed("backspin"))).toBeNull();
  });

  it("cuts a mix with a Spotify song whatever its technique, and shapes neither side", () => {
    const streamed = {
      ...track("s", { source: "streaming" as const }),
      streamingProvider: "spotify",
    };
    const plan = buildPlan(
      setOf("a", "s"),
      [track("a"), streamed],
      [{ ...mix("a", "s", 5), technique: "echo-out" }],
      new Map(),
      "ready",
    );
    const [a, s] = plan.entries;
    expect([a!.soundUntilSeconds, s!.soundFromSeconds]).toEqual([95, 95]);
    expect([a!.mixOut, s!.mixOut]).toEqual([null, null]);
    expect(soundAt(a!, 94).effects).toBe(NO_EFFECTS);
    expect(cutNotice(plan)).toContain("Spotify");
  });
});

describe("trimmed songs in the plan", () => {
  type Points = { inSeconds?: number; outSeconds?: number };
  const trimmed = (trackIds: string[], ...points: Points[]): WorkspaceSet => {
    const set = setOf(...trackIds);
    return { ...set, items: set.items.map((item, index) => ({ ...item, ...points[index] })) };
  };
  const effect = (id: string, startSeconds: number, durationSeconds: number): PlaybackEffect => ({
    id,
    setItemId: "item-0",
    kind: "echo",
    startSeconds,
    durationSeconds,
    params: { beats: 0.5, feedback: 0.4, mix: 0.6 },
  });

  it("starts a song at its in point and ends it at its out point", () => {
    const plan = buildPlan(
      trimmed(["a", "b"], { inSeconds: 20, outSeconds: 70 }, { inSeconds: 5 }),
      [track("a"), track("b")],
      [],
    );
    const [a, b] = plan.entries;
    expect(a).toMatchObject({ startSeconds: 0, endSeconds: 50, inSeconds: 20 });
    expect(b).toMatchObject({ startSeconds: 50, endSeconds: 145, inSeconds: 5 });
    expect(plan.totalSeconds).toBe(145);

    expect(soundAt(a!, 0).offsetSeconds).toBe(20);
    expect(soundAt(a!, 49).offsetSeconds).toBe(69);
    expect(soundingAt(plan, 49.9).map(({ entry }) => entry.trackId)).toEqual(["a"]);
    expect(soundingAt(plan, 50)).toMatchObject([{ entry: { trackId: "b" }, offsetSeconds: 5 }]);
  });

  it("mixes over the end of what plays, fading over the same music it is cut from", () => {
    // Out at 60 with 10 s of mix: the fade is over 50 to 60 of the song.
    const plan = buildPlan(
      trimmed(["a", "b"], { outSeconds: 60 }, { inSeconds: 30 }),
      [track("a"), track("b")],
      [mix("a", "b", 5)],
    );
    const [a, b] = plan.entries;
    expect(b).toMatchObject({ startSeconds: 50, fadeInSeconds: 10 });
    expect(a).toMatchObject({ endSeconds: 60, fadeOutSeconds: 10 });
    expect(songSecondsAt(a!, 55)).toBe(55);
    expect(songSecondsAt(b!, 55)).toBe(35);
    expect(gainAt(a!, 55)).toBeCloseTo(gainAt(b!, 55));
    expect(gainAt(a!, 45)).toBe(1);
  });

  it("plays effects where they are in the song, and not those outside what plays", () => {
    const before = effect("before", 5, 10);
    const inside = effect("inside", 30, 10);
    const after = effect("after", 80, 10);
    const plan = buildPlan(
      trimmed(["a", "b"], { inSeconds: 20, outSeconds: 70 }),
      [track("a"), track("b")],
      [],
      undefined,
      undefined,
      [before, inside, after],
    );
    const [a] = plan.entries;
    // 30 in the song is 10 on the clock.
    const sends = (at: number) =>
      soundAt(a!, at).effects.echoes.map(({ id, send }) => [id, send]);
    expect(sends(9)).toEqual([["inside", 0]]);
    expect(sends(12)).toEqual([["inside", 1]]);

    const named = new Set<string>();
    for (let at = 0; at < plan.totalSeconds; at += 0.25) {
      for (const id of soundingNow(plan, at, true).effectIds) named.add(id);
    }
    expect([...named]).toEqual(["inside"]);
    expect(soundingNow(plan, 12, true).effectIds).toEqual(["inside"]);
  });

  it("steps to where a song comes in on the clock, whatever its trim", () => {
    const plan = buildPlan(
      trimmed(["a", "b", "c"], { inSeconds: 40 }, { inSeconds: 20, outSeconds: 50 }),
      [track("a"), track("b"), track("c")],
      [],
    );
    expect(stepTarget(plan, 10, 1)).toBe(60);
    expect(stepTarget(plan, 61, 1)).toBe(90);
    expect(nextAudible(plan, 61)?.trackId ?? null).toBe("c");
  });

  it("trims one of two copies of a song and plays the other whole", () => {
    const plan = buildPlan(trimmed(["a", "a"], { inSeconds: 90 }), [track("a")], []);
    expect(plan.entries.map((entry) => [entry.inSeconds, entry.endSeconds])).toEqual([
      [90, 10],
      [0, 110],
    ]);
  });
});

describe("a song that was split", () => {
  type Points = { inSeconds?: number; outSeconds?: number };
  /** Songs of 100 s, by "track" and where it comes in and goes out. */
  function setWith(...items: readonly [string, Points?][]): WorkspaceSet {
    return {
      ...setOf(),
      items: items.map(([trackId, points], at) => ({
        id: `item-${at}`,
        trackId,
        notes: null,
        inSeconds: null,
        outSeconds: null,
        ...points,
      })),
    };
  }
  const tracks = [track("a"), track("b"), track("c")];
  const echo = (id: string, setItemId: string, startSeconds: number, durationSeconds: number) =>
    ({
      id,
      setItemId,
      kind: "echo",
      startSeconds,
      durationSeconds,
      params: { beats: 1, feedback: 0.5, mix: 0.5 },
    }) as PlaybackEffect;
  const goes = (plan: PlaybackPlan) => plan.entries.map((entry) => goOf(plan, entry));

  it("is one go of the song, however many cuts are in it", () => {
    const plan = buildPlan(
      setWith(
        ["a"],
        ["b", { outSeconds: 30 }],
        ["b", { inSeconds: 30, outSeconds: 60.5 }],
        ["b", { inSeconds: 60.5 }],
        ["c"],
      ),
      tracks,
      [mix("a", "b", 5), mix("b", "c", 5)],
    );
    expect(goes(plan)).toEqual(["0:a", "0:b", "0:b", "0:b", "0:c"]);
    expect(runOf(plan, plan.entries[2]!).map(({ index }) => index)).toEqual([1, 2, 3]);
    expect(runOf(plan, plan.entries[0]!).map(({ index }) => index)).toEqual([0]);
  });

  it("keeps the set as long as it was, and the mixes either side of it", () => {
    const whole = buildPlan(setWith(["a"], ["b"], ["c"]), tracks, [mix("a", "b", 5), mix("b", "c", 5)]);
    const split = buildPlan(
      setWith(["a"], ["b", { outSeconds: 30 }], ["b", { inSeconds: 30 }], ["c"]),
      tracks,
      [mix("a", "b", 5), mix("b", "c", 5)],
    );
    expect(split.totalSeconds).toBe(whole.totalSeconds);
    const levels = (plan: PlaybackPlan) =>
      Array.from({ length: plan.totalSeconds }, (_, at) =>
        soundingAt(plan, at).map(({ entry, offsetSeconds, gain }) => [
          entry.trackId,
          offsetSeconds,
          gain,
        ]),
      );
    expect(levels(split)).toEqual(levels(whole));
  });

  it("is another go where it comes in anywhere else, or is played again later", () => {
    const jumps = buildPlan(setWith(["a", { outSeconds: 30 }], ["a", { inSeconds: 31 }]), tracks, []);
    expect(goes(jumps)).toEqual(["0:a", "1:a"]);
    const again = buildPlan(
      setWith(["a", { outSeconds: 30 }], ["b"], ["a", { inSeconds: 30 }]),
      tracks,
      [],
    );
    expect(goes(again)).toEqual(["0:a", "0:b", "1:a"]);
  });

  it("does not change what the songs after it are known by", () => {
    const before = buildPlan(setWith(["a"], ["b"], ["a"]), tracks, []);
    const after = buildPlan(
      setWith(["a", { outSeconds: 30 }], ["a", { inSeconds: 30 }], ["b"], ["a"]),
      tracks,
      [],
    );
    expect(goes(before)).toEqual(["0:a", "0:b", "1:a"]);
    expect(goes(after)).toEqual(["0:a", "0:a", "0:b", "1:a"]);
  });

  it("is not something to get ready for: the song after it is", () => {
    const plan = buildPlan(
      setWith(["a", { outSeconds: 95 }], ["a", { inSeconds: 95 }], ["b"]),
      tracks,
      [],
    );
    expect(nextThrough(plan, 94, "file")!.trackId).toBe("b");
    // On the way to it, the first half is.
    expect(nextThrough(plan, 0, "file")!.index).toBe(0);
  });

  it("goes on ringing past the cut as it did before there was one", () => {
    const whole = buildPlan(setWith(["a"]), tracks, [], undefined, undefined, [
      echo("e1", "item-0", 20, 9),
      echo("e2", "item-0", 32, 4),
    ]);
    const split = buildPlan(
      setWith(["a", { outSeconds: 30 }], ["a", { inSeconds: 30 }]),
      tracks,
      [],
      undefined,
      undefined,
      [echo("e1", "item-0", 20, 9), echo("e2", "item-1", 32, 4)],
    );
    const settings = (plan: PlaybackPlan, at: number) =>
      [...soundAt(soundingAt(plan, at)[0]!.entry, at).effects.echoes].sort((x, y) =>
        x.id.localeCompare(y.id),
      );
    for (let at = 15; at < 60; at += 0.25) expect(settings(split, at)).toEqual(settings(whole, at));
    // Set up before the cut, and still ringing after it.
    expect(settings(split, 30.5).map(({ id, send }) => [id, send])).toEqual([
      ["e1", 0],
      ["e2", 0],
    ]);
    expect(soundingNow(split, 30.5, true).effectIds).toEqual([]);
  });

  it("does not hear on one half what is past the cut on the other", () => {
    const plan = buildPlan(
      setWith(["a", { outSeconds: 30 }], ["a", { inSeconds: 30 }]),
      tracks,
      [],
      undefined,
      undefined,
      // Trimmed off the first half by the cut, all of it and the end of it.
      [echo("gone", "item-0", 40, 9), echo("cut", "item-0", 25, 20)],
    );
    const at = (seconds: number) => soundAt(soundingAt(plan, seconds)[0]!.entry, seconds).effects;
    expect(at(29).echoes).toEqual([expect.objectContaining({ id: "cut", send: 1 })]);
    expect(at(31).echoes).toEqual([expect.objectContaining({ id: "cut", send: 0 })]);
    expect(at(42).echoes).toEqual([]);
  });
});
