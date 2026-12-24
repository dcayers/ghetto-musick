import { describe, expect, it } from "vitest";
import {
  auditionOf,
  auditionWindow,
  clipPlan,
  type Audition,
  type AuditionSource,
} from "./audition.js";
import { buildPlan, soundingAt, type PlaybackEntry, type SpotifyAccess } from "./plan.js";
import type { PlaybackEffect } from "./effects.js";
import {
  TRACKS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "../workspace-data.js";

function track(id: string, over: Partial<WorkspaceTrack> = {}): WorkspaceTrack {
  return {
    ...TRACKS[0]!,
    id,
    title: `Title ${id}`,
    artist: `Artist ${id}`,
    bpm: 120,
    durationSeconds: 100,
    source: "local",
    isDemo: false,
    ...over,
  };
}

const SPOTIFY: Partial<WorkspaceTrack> = { source: "streaming", streamingProvider: "spotify" };

function setOf(...trackIds: string[]): WorkspaceSet {
  return {
    id: "set-1",
    name: "Friday",
    targetBpm: null,
    targetKey: null,
    items: trackIds.map((trackId, index) => ({ id: `item-${index}`, trackId, notes: null })),
  } as unknown as WorkspaceSet;
}

/** A planned mix of `bars` bars. At 120 BPM a bar is two seconds. */
function mix(
  from: string,
  to: string,
  bars: number | null,
  over: Partial<WorkspaceTransition> = {},
): WorkspaceTransition {
  return {
    id: `${from}>${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars,
    ...over,
  } as unknown as WorkspaceTransition;
}

function source(
  set: WorkspaceSet,
  tracks: WorkspaceTrack[],
  transitions: WorkspaceTransition[],
  over: { unplayable?: Map<string, string>; spotify?: SpotifyAccess; effects?: PlaybackEffect[] } = {},
): AuditionSource {
  const unplayable = over.unplayable ?? new Map<string, string>();
  const spotify = over.spotify ?? "unconfigured";
  return {
    set,
    tracks,
    transitions,
    unplayable,
    spotify,
    plan: buildPlan(set, tracks, transitions, unplayable, spotify, over.effects),
  };
}

const heardIn = (audition: Audition, seconds: number) =>
  soundingAt(audition.plan, seconds).map(({ entry }) => entry.trackId);

describe("auditionWindow", () => {
  /** Two songs of 100 s with a 10 s mix, 90 to 100 on the clock. */
  const pair = (
    first: Partial<WorkspaceTrack> = {},
    second: Partial<WorkspaceTrack> = {},
    bars = 5,
  ): [PlaybackEntry, PlaybackEntry] => {
    const { entries } = buildPlan(
      setOf("a", "b"),
      [track("a", first), track("b", second)],
      [mix("a", "b", bars)],
    );
    return [entries[0]!, entries[1]!];
  };

  it("runs from four bars before the mix to four bars after it", () => {
    // Four bars at 120 BPM are eight seconds.
    expect(auditionWindow(...pair())).toEqual({ startSeconds: 82, endSeconds: 108 });
  });

  it("counts the bars before at the outgoing tempo and those after at the incoming", () => {
    const [outgoing, incoming] = pair({ bpm: 160 }, { bpm: 96 }, 4);
    // Four bars at 160 are the mix, 6 s, and the lead-in, 6 s; at 96 they are 10 s.
    expect(incoming.startSeconds).toBe(94);
    expect(auditionWindow(outgoing, incoming)).toEqual({ startSeconds: 88, endSeconds: 110 });
  });

  it("takes eight seconds where a tempo is unknown", () => {
    const [outgoing, incoming] = pair({ bpm: null }, { bpm: null });
    const { startSeconds, endSeconds } = auditionWindow(outgoing, incoming);
    expect(incoming.startSeconds - startSeconds).toBe(8);
    expect(endSeconds - outgoing.endSeconds).toBe(8);
  });

  it("does not start before the outgoing song or run past the incoming one", () => {
    // Ten-second songs with the longest mix they have room for: 5 to 10.
    const [outgoing, incoming] = pair({ durationSeconds: 10 }, { durationSeconds: 10 });
    expect([incoming.startSeconds, incoming.endSeconds]).toEqual([5, 15]);
    expect(auditionWindow(outgoing, incoming)).toEqual({ startSeconds: 0, endSeconds: 15 });
  });

  it("surrounds the handover when the mix has no length", () => {
    const { entries } = buildPlan(setOf("a", "b"), [track("a"), track("b")], [mix("a", "b", null)]);
    expect(auditionWindow(entries[0]!, entries[1]!)).toEqual({ startSeconds: 92, endSeconds: 108 });
  });
});

describe("clipPlan", () => {
  it("lets nothing be heard outside the window, and leaves the clock and the fades alone", () => {
    const plan = buildPlan(
      setOf("a", "b", "c"),
      [track("a"), track("b"), track("c")],
      [mix("a", "b", 5), mix("b", "c", 5)],
    );
    const clipped = clipPlan(plan, { startSeconds: 82, endSeconds: 108 });

    expect(clipped.entries.map((entry) => entry.trackId)).toEqual(["a", "b"]);
    expect(clipped.totalSeconds).toBe(108);
    const [a, b] = clipped.entries;
    expect([a!.soundFromSeconds, a!.soundUntilSeconds]).toEqual([82, 100]);
    expect([b!.soundFromSeconds, b!.soundUntilSeconds]).toEqual([90, 108]);
    // The same places on the same clock, faded over the same stretch.
    expect([a!.startSeconds, a!.endSeconds, a!.fadeOutSeconds]).toEqual([0, 100, 10]);
    expect([b!.startSeconds, b!.endSeconds, b!.fadeInSeconds]).toEqual([90, 190, 10]);
  });
});

describe("auditionOf", () => {
  const TRIO = [track("a"), track("b"), track("c")];

  it("is a window of the set, on the set's clock, when the set plays the mix", () => {
    const second = mix("b", "c", 5);
    const audition = auditionOf(
      second,
      source(setOf("a", "b", "c"), TRIO, [mix("a", "b", 5), second]),
    )!;

    expect(audition).toMatchObject({
      transitionId: "b>c",
      from: "Title b",
      into: "Title c",
      inSet: true,
      startSeconds: 172,
      endSeconds: 198,
      outgoingZeroSeconds: 90,
      blocker: null,
      note: null,
    });
    expect(heardIn(audition, 173)).toEqual(["b"]);
    expect(heardIn(audition, 185)).toEqual(["b", "c"]);
    expect(heardIn(audition, 195)).toEqual(["c"]);
  });

  it("brings the effects laid over the set's songs, and the technique", () => {
    const echo: PlaybackEffect = {
      id: "echo",
      setItemId: "item-0",
      kind: "echo",
      startSeconds: 85,
      durationSeconds: 5,
      params: { beats: 0.5, feedback: 0.4, mix: 0.6 },
    };
    const out = mix("a", "b", 5, { technique: "echo-out" });
    const audition = auditionOf(out, source(setOf("a", "b"), TRIO, [out], { effects: [echo] }))!;

    expect(audition.plan.entries[0]!.effects).toEqual([echo]);
    expect(audition.plan.entries[0]!.mixOut?.transitionId).toBe("a>b");
  });

  it("plays two songs that are not neighbours in the set as a set of two", () => {
    const apart = mix("a", "c", 5);
    const audition = auditionOf(
      apart,
      source(setOf("a", "b", "c"), TRIO, [mix("a", "b", 5), mix("b", "c", 5), apart]),
    )!;

    expect(audition).toMatchObject({
      inSet: false,
      startSeconds: 82,
      endSeconds: 108,
      outgoingZeroSeconds: 0,
      into: "Title c",
    });
    expect(audition.plan.entries.map((entry) => entry.trackId)).toEqual(["a", "c"]);
  });

  it("plays a pair neither of whose songs is in the set", () => {
    const audition = auditionOf(mix("b", "c", 5), source(setOf(), TRIO, [mix("b", "c", 5)]))!;
    expect(audition.inSet).toBe(false);
    expect(heardIn(audition, 95)).toEqual(["b", "c"]);
  });

  it("plays the transition asked for, not another one the set uses for the same two songs", () => {
    const used = mix("a", "b", 5);
    const other = mix("a", "b", 2, { id: "other", technique: "echo-out" });
    const audition = auditionOf(other, source(setOf("a", "b"), TRIO, [used, other]))!;

    expect(audition.inSet).toBe(false);
    // Four seconds of it, 96 to 100, and its own technique.
    expect(audition.startSeconds).toBe(88);
    expect(audition.plan.entries[0]!.mixOut?.style.name).toBe("Echo out");
  });

  it("is null when one of its songs has left the library", () => {
    const gone = mix("a", "ghost", 5);
    expect(auditionOf(gone, source(setOf("a"), TRIO, [gone]))).toBeNull();
  });

  describe("what cannot be heard", () => {
    const only = (first: Partial<WorkspaceTrack>, second: Partial<WorkspaceTrack>, spotify?: SpotifyAccess) =>
      auditionOf(
        mix("a", "b", 5),
        source(
          setOf("a", "b"),
          [track("a", first), track("b", second)],
          [mix("a", "b", 5)],
          spotify === undefined ? {} : { spotify },
        ),
      )!;

    it("plays the one song it can and names the one that will be missing", () => {
      const audition = only({}, { source: "missing" });
      expect(audition.blocker).toBeNull();
      expect(audition.note).toBe("Only Title a can be heard. Title b: its file is missing.");
      expect(heardIn(audition, 95)).toEqual(["a"]);

      expect(only({ source: "streaming" }, {}).note).toBe(
        "Only Title b can be heard. Title a: streaming only, so there is no file to play.",
      );
    });

    it("says of each song why, when neither can be played", () => {
      const audition = only({ source: "missing" }, { source: "streaming" });
      expect(audition.blocker).toBe(
        "Neither song can be played. Title a: its file is missing. Title b: streaming only, so there is no file to play.",
      );
      expect(audition.note).toBeNull();
    });

    it("says a reason that covers both once", () => {
      expect(only({ isDemo: true }, { isDemo: true }).blocker).toBe(
        "Neither song can be played: the demo has no audio files.",
      );
      // One about "its file" is about one song, whoever else shares it.
      expect(only({ source: "missing" }, { source: "missing" }).blocker).toBe(
        "Neither song can be played. Title a: its file is missing. Title b: its file is missing.",
      );
    });

    it("says how to put Spotify right when that is all that is wrong", () => {
      expect(only(SPOTIFY, SPOTIFY, "disconnected").blocker).toBe(
        "Neither song can be played: Spotify is not connected. Open Import from Spotify, in the library, to connect it.",
      );
      expect(only(SPOTIFY, SPOTIFY, "checking").blocker).toBe(
        "Neither song can be played: FlowGraph is still checking the Spotify connection.",
      );
    });
  });

  describe("what to expect of it", () => {
    const noteOf = (
      first: Partial<WorkspaceTrack>,
      second: Partial<WorkspaceTrack>,
      bars: number | null = 5,
    ) =>
      auditionOf(
        mix("a", "b", bars),
        source(
          setOf("a", "b"),
          [track("a", first), track("b", second)],
          [mix("a", "b", bars)],
          { spotify: "ready" },
        ),
      )!;

    it("says a mix with a Spotify song on either side is a cut, and plays it as one", () => {
      for (const audition of [noteOf(SPOTIFY, {}), noteOf({}, SPOTIFY), noteOf(SPOTIFY, SPOTIFY)]) {
        expect(audition.note).toBe(
          "Plays as a cut: Spotify does not allow its audio to be blended.",
        );
        // At the middle of the mix, and never the two together.
        expect(heardIn(audition, 94.9)).toEqual(["a"]);
        expect(heardIn(audition, 95.1)).toEqual(["b"]);
      }
    });

    it("says when the mix has no length to hear", () => {
      const said = "This mix has no length yet, so one song starts where the other ends.";
      expect(noteOf({}, {}, null).note).toBe(said);
      expect(noteOf(SPOTIFY, {}, null).note).toBe(said);
    });

    it("says nothing of a mix that plays as planned", () => {
      expect(noteOf({}, {}).note).toBeNull();
    });
  });
});

describe("hearing a mix of trimmed songs", () => {
  const TRACKS_AB = [track("a"), track("b")];
  const trimmed = (...points: { inSeconds?: number; outSeconds?: number }[]): WorkspaceSet => {
    const set = setOf("a", "b");
    return { ...set, items: set.items.map((item, index) => ({ ...item, ...points[index] })) };
  };

  it("is the mix over the end of what plays", () => {
    const blend = mix("a", "b", 5);
    const audition = auditionOf(
      blend,
      source(trimmed({ inSeconds: 20, outSeconds: 80 }, { inSeconds: 30 }), TRACKS_AB, [blend]),
    )!;
    // 60 s play, the last 10 of them mixed, and 8 s heard either side.
    expect(audition).toMatchObject({ startSeconds: 42, endSeconds: 68, outgoingZeroSeconds: -20 });
    expect(soundingAt(audition.plan, 55).map((sound) => sound.offsetSeconds)).toEqual([75, 35]);
  });

  it("does not start before the outgoing song comes in, or go on after the next goes out", () => {
    const blend = mix("a", "b", 5);
    const short = trimmed({ inSeconds: 85 }, { outSeconds: 15 });
    const audition = auditionOf(blend, source(short, TRACKS_AB, [blend]))!;
    // 15 s each: the mix is clamped to half of that.
    expect(audition).toMatchObject({ startSeconds: 0, endSeconds: 22.5 });
  });

  it("keeps the trims for another transition between the same two neighbours", () => {
    const used = mix("a", "b", 5);
    const other = mix("a", "b", 2, { id: "other", technique: "echo-out" });
    const audition = auditionOf(
      other,
      source(trimmed({ outSeconds: 60 }, { inSeconds: 30 }), TRACKS_AB, [used, other]),
    )!;
    expect(audition.inSet).toBe(false);
    expect(audition.plan.entries[0]!.endSeconds).toBe(60);
    expect(audition.plan.entries[1]!.inSeconds).toBe(30);
  });
});
