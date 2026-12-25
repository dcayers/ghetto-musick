import { describe, expect, it } from "vitest";

import { setClock } from "./set-clock.js";
import { setListRows } from "./set-list.js";
import { secondsPerBar } from "./timeline-layout.js";
import {
  ACTIVE_SET,
  TRACKS,
  TRANSITIONS,
  type WorkspaceSet,
  type WorkspaceTrack,
  type WorkspaceTransition,
} from "./workspace-data.js";

const BASE_TRACK = TRACKS[0]!;
const BASE_TX = TRANSITIONS[0]!;

function track(id: string, overrides: Partial<WorkspaceTrack> = {}): WorkspaceTrack {
  return {
    ...BASE_TRACK,
    id,
    title: id,
    artist: "Artist",
    bpm: 124,
    keySignature: "8A",
    durationSeconds: 300,
    source: "local",
    ...overrides,
  };
}

function tx(from: string, to: string, overrides: Partial<WorkspaceTransition> = {}): WorkspaceTransition {
  return {
    ...BASE_TX,
    id: `${from}->${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    technique: "blend",
    bars: 16,
    warnings: [],
    ...overrides,
  };
}

function set(...trackIds: string[]): WorkspaceSet {
  return {
    id: "set",
    name: "Set",
    items: trackIds.map((trackId, index) => ({ id: `item-${index}`, trackId, notes: null })),
    targetBpm: null,
    targetKey: null,
  };
}

const codes = (row: { warnings: readonly { code: string }[] } | undefined) =>
  row?.warnings.map((warning) => warning.code) ?? [];

describe("setListRows", () => {
  it("is one row per set item, in set order, keyed by the item", () => {
    const tracks = [track("a"), track("b"), track("c")];
    const rows = setListRows(set("c", "a", "b"), tracks, []);
    expect(rows.map((row) => [row.position, row.track.id, row.itemId])).toEqual([
      [1, "c", "item-0"],
      [2, "a", "item-1"],
      [3, "b", "item-2"],
    ]);
  });

  it("gives a track played twice two rows", () => {
    const rows = setListRows(set("a", "b", "a"), [track("a"), track("b")], []);
    expect(rows.map((row) => row.itemId)).toEqual(["item-0", "item-1", "item-2"]);
  });

  it("reads the two halves of a split song as one song that plays on", () => {
    const { items, ...rest } = set("a", "a", "b");
    const halves = [
      { ...items[0]!, inSeconds: null, outSeconds: 70 },
      { ...items[1]!, inSeconds: 70, outSeconds: null },
      items[2]!,
    ];
    const rows = setListRows(
      { ...rest, items: halves },
      [track("a"), track("b")],
      [tx("a", "b", { bars: null })],
    );
    expect(rows.map((row) => [row.startSeconds, row.playedNote, row.transitionOut.kind])).toEqual([
      [0, "plays 1:10 of 5:00", "same"],
      [70, "plays 3:50 of 5:00", "planned"],
      [300, null, "end"],
    ]);
    expect(rows[0]!.transitionOut).toMatchObject({ text: "Plays on" });
    // Neither a repeat nor a mix that is missing.
    expect(rows.map(codes)).toEqual([[], [], []]);
  });

  it("skips an item whose track the store does not hold, and keeps the set index", () => {
    const rows = setListRows(set("a", "ghost", "b"), [track("a"), track("b")], []);
    expect(rows.map((row) => [row.position, row.setIndex, row.track.id])).toEqual([
      [1, 0, "a"],
      [2, 2, "b"],
    ]);
  });

  describe("start times", () => {
    it("starts at zero and adds each length when nothing overlaps", () => {
      const tracks = [track("a", { durationSeconds: 300 }), track("b", { durationSeconds: 240 }), track("c")];
      const rows = setListRows(set("a", "b", "c"), tracks, []);
      expect(rows.map((row) => row.startSeconds)).toEqual([0, 300, 540]);
    });

    it("brings the next track in early by the planned mix's overlap", () => {
      const tracks = [track("a", { durationSeconds: 300 }), track("b")];
      const rows = setListRows(set("a", "b"), tracks, [tx("a", "b", { bars: 16 })]);
      // Counted at the tempo of the track being mixed out of.
      expect(rows[1]?.startSeconds).toBeCloseTo(300 - 16 * secondsPerBar(tracks[0]!.bpm));
    });

    it("overlaps nothing for a mix with no length yet", () => {
      const tracks = [track("a", { durationSeconds: 300 }), track("b")];
      const rows = setListRows(set("a", "b"), tracks, [tx("a", "b", { bars: null })]);
      expect(rows[1]?.startSeconds).toBe(300);
    });

    it("counts an unknown length at the set's median and marks every later start approximate", () => {
      const tracks = [
        track("a", { durationSeconds: 200 }),
        track("b", { durationSeconds: null }),
        track("c", { durationSeconds: 400 }),
        track("d"),
      ];
      const rows = setListRows(set("a", "b", "c", "d"), tracks, []);
      // The median of 200, 400 and 300 is 300.
      expect(rows.map((row) => row.startSeconds)).toEqual([0, 200, 500, 900]);
      // b's own start is exact: it rests only on a's known length.
      expect(rows.map((row) => row.startApproximate)).toEqual([false, false, true, true]);
    });

    it("caps a mix at half the shorter track, as the Timeline view does", () => {
      const tracks = [track("a", { durationSeconds: 10 }), track("b")];
      const rows = setListRows(set("a", "b"), tracks, [tx("a", "b", { bars: 64 })]);
      expect(rows[1]?.startSeconds).toBe(5);
    });

    it("starts the next track where a trimmed one goes out, as the Timeline view does", () => {
      const tracks = [track("a"), track("b"), track("c")];
      const whole = set("a", "ghost", "b", "c");
      const [first, ghost, ...rest] = whole.items;
      // Plays from 0:30 to 3:30 of its five minutes.
      const trimmed = {
        ...whole,
        items: [{ ...first!, inSeconds: 30, outSeconds: 210 }, ghost!, ...rest],
      };
      const planned = [tx("b", "c")];

      const starts = setListRows(trimmed, tracks, planned).map((row) => row.startSeconds);
      expect(starts.slice(0, 2)).toEqual([0, 180]);
      expect(starts).toEqual(
        setClock(trimmed, tracks, planned).slots.map((slot) => slot.startSeconds),
      );
    });

    it("states the same start times as the set clock the Timeline view lays out", () => {
      const rows = setListRows(ACTIVE_SET, TRACKS, TRANSITIONS);
      const clock = setClock(ACTIVE_SET, TRACKS, TRANSITIONS);
      expect(rows.map((row) => row.startSeconds)).toEqual(
        clock.slots.map((slot) => slot.startSeconds),
      );
      const last = rows[rows.length - 1]!;
      expect(Math.round(last.startSeconds + last.track.durationSeconds!)).toBe(clock.totalSeconds);
    });
  });

  describe("how much of each track plays", () => {
    const played = (
      points: { inSeconds?: number; outSeconds?: number },
      durationSeconds: number | null = 109,
    ) => {
      const whole = set("a", "b");
      const [first, second] = whole.items;
      const [row] = setListRows(
        { ...whole, items: [{ ...first!, ...points }, second!] },
        [track("a", { durationSeconds }), track("b")],
        [],
      );
      return [row!.playedSeconds, row!.playedNote];
    };

    it("is all of it, with nothing to say, until it is trimmed", () => {
      expect(played({})).toEqual([109, null]);
    });

    it("is the part between its points, over the whole", () => {
      expect(played({ outSeconds: 50 })).toEqual([50, "plays 0:50 of 1:49"]);
      expect(played({ inSeconds: 30, outSeconds: 50 })).toEqual([20, "plays 0:20 of 1:49"]);
    });

    it("says nothing of points that take nothing off", () => {
      expect(played({ inSeconds: 0, outSeconds: 109 })).toEqual([109, null]);
    });

    it("is not known when the end of the song is not", () => {
      expect(played({}, null)).toEqual([null, null]);
      expect(played({ inSeconds: 30 }, null)).toEqual([null, null]);
      expect(played({ inSeconds: 30, outSeconds: 50 }, null)).toEqual([20, "plays 0:20"]);
    });
  });

  describe("the transition into the next track", () => {
    it("is the planned transition between the two tracks, in that direction", () => {
      const planned = tx("a", "b", { technique: "filter-sweep", bars: 32 });
      const rows = setListRows(set("a", "b"), [track("a"), track("b")], [tx("b", "a"), planned]);
      expect(rows[0]?.transitionOut).toEqual({ kind: "planned", transition: planned });
    });

    it("is missing when the graph has no edge for the pair", () => {
      const rows = setListRows(set("a", "b"), [track("a"), track("b")], [tx("b", "a")]);
      expect(rows[0]?.transitionOut).toEqual({ kind: "missing" });
    });

    it("is the end of the set on the last row, not a gap", () => {
      const rows = setListRows(set("a", "b"), [track("a"), track("b")], [tx("a", "b")]);
      expect(rows[1]?.transitionOut).toEqual({ kind: "end" });
    });

    it("joins the rows either side of a track the store does not hold", () => {
      const planned = tx("a", "b");
      const rows = setListRows(set("a", "ghost", "b"), [track("a"), track("b")], [planned]);
      expect(rows[0]?.transitionOut).toEqual({ kind: "planned", transition: planned });
    });
  });

  describe("warnings", () => {
    it("says nothing about a clean pair", () => {
      const rows = setListRows(set("a", "b"), [track("a"), track("b")], [tx("a", "b")]);
      expect(rows.map(codes)).toEqual([[], []]);
    });

    it("flags a missing file as an error, with the domain's message", () => {
      const rows = setListRows(set("a"), [track("a", { source: "missing" })], []);
      expect(rows[0]?.warnings).toEqual([
        {
          code: "missing-file",
          severity: "error",
          label: "File missing",
          message: "a: the local file is missing",
        },
      ]);
    });

    it("notes a streaming-only track without calling it an error", () => {
      const rows = setListRows(set("a"), [track("a", { source: "streaming" })], []);
      expect(rows[0]?.warnings.map((warning) => [warning.code, warning.severity, warning.label])).toEqual([
        ["streaming-only", "notice", "Streaming only"],
      ]);
    });

    it("names Spotify on a song whose only audio is there, in place of streaming only", () => {
      const onSpotify = track("a", { source: "streaming", streamingProvider: "spotify" });
      const rows = setListRows(set("a"), [onSpotify], []);
      expect(rows[0]?.warnings).toEqual([
        {
          code: "spotify",
          severity: "notice",
          label: "Spotify",
          message:
            "a: on Spotify, with no file here. Play needs Spotify to sound it, and a Serato export leaves it out.",
        },
      ]);
    });

    it("says which of those Play will skip, from what Play's plan says of each item", () => {
      const tracks = [
        track("a", { source: "streaming", streamingProvider: "spotify" }),
        track("b", { source: "streaming", streamingProvider: "spotify" }),
        track("c"),
      ];
      const sounds = new Map([
        ["item-0", { medium: "spotify", silentBecause: null } as const],
        ["item-1", { medium: null, silentBecause: "Spotify is not connected" } as const],
        ["item-2", { medium: "file", silentBecause: null } as const],
      ]);
      const rows = setListRows(set("a", "b", "c"), tracks, [], sounds);
      expect(rows.map((row) => row.warnings.map((warning) => [warning.code, warning.label]))).toEqual([
        [["spotify", "Spotify"]],
        [["spotify-skipped", "Spotify · skipped"]],
        [],
      ]);
      expect(rows[1]?.warnings[0]?.message).toBe(
        "b: on Spotify, with no file here. Play will skip it: Spotify is not connected.",
      );
    });

    it("does not name Spotify on a song with a file here, which is what Play uses", () => {
      const both = track("a", { source: "local", streamingProvider: "spotify" });
      expect(codes(setListRows(set("a"), [both], [])[0])).toEqual([]);
    });

    it("puts a tempo jump and a key clash on the outgoing row", () => {
      const tracks = [track("a", { bpm: 100, keySignature: "8A" }), track("b", { bpm: 128, keySignature: "2B" })];
      const rows = setListRows(set("a", "b"), tracks, [tx("a", "b")]);
      expect(codes(rows[0])).toEqual(["tempo-jump", "key-clash"]);
      expect(codes(rows[1])).toEqual([]);
    });

    it("does not judge a pair whose tempo or key is unknown", () => {
      const tracks = [track("a", { bpm: null, keySignature: null }), track("b", { bpm: 170, keySignature: "3B" })];
      const rows = setListRows(set("a", "b"), tracks, [tx("a", "b")]);
      expect(codes(rows[0])).toEqual([]);
    });

    it("flags a near repeat on the later occurrence", () => {
      const rows = setListRows(set("a", "b", "a"), [track("a"), track("b")], [tx("a", "b"), tx("b", "a")]);
      expect(rows.map(codes)).toEqual([[], [], ["duplicate-track"]]);
    });

    it("leaves a missing transition to the transition column", () => {
      const rows = setListRows(set("a", "b"), [track("a"), track("b")], []);
      expect(codes(rows[0])).toEqual([]);
      expect(rows[0]?.transitionOut.kind).toBe("missing");
    });

    it("orders errors before warnings before notices", () => {
      const tracks = [
        track("a", { source: "missing", bpm: 100 }),
        track("b", { bpm: 140 }),
      ];
      const rows = setListRows(set("a", "b", "a"), tracks, []);
      expect(rows[2]?.warnings.map((warning) => warning.severity)).toEqual(["error", "warning"]);
      expect(codes(rows[0])).toEqual(["missing-file", "tempo-jump"]);
    });
  });
});
