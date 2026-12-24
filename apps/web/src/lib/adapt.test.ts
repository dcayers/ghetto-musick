import { describe, expect, it } from "vitest";

import { adaptGraph, adaptTrack, adaptTransition, mergeTracks } from "./adapt.js";
import type { GraphDetail, TransitionDto } from "./graph-api.js";
import { TRACKS, hotCuesFor, stemsFor } from "./workspace-data.js";

/**
 * Fixtures are annotated with the generated types, not cast to them.
 *
 * That is load-bearing rather than tidiness. These objects are the real wire
 * shape, nulls included, so annotating them makes the compiler check the
 * generated client against reality: a fixture setting `bpm: null` stops
 * compiling the moment `openapi.json` stops describing `bpm` as nullable.
 * A regression in the contract therefore fails the build here, instead of
 * reaching a consumer that trusted `bpm: number` and crashed on real data.
 *
 * Casting instead — which this file used to do, while the document did
 * understate nullability — silences exactly that signal.
 */
type TrackDto = GraphDetail["nodes"][number]["track"];

/**
 * These tests exist to make one class of change loud.
 *
 * The adapter is where an API that stores less than the UI renders meets the UI
 * that renders it, and its whole discipline is "map what exists, null what does
 * not". That discipline is invisible at runtime — a fabricated genre looks
 * exactly like a real one — so it has to be asserted rather than reviewed. When
 * the schema grows a column, the matching assertion here should fail and be
 * rewritten, which is the point.
 */

const trackDto: TrackDto = {
  id: "01a07040-ab56-7000-8000-000000000001",
  workspaceId: "01a07040-0000-7000-8000-000000000000",
  title: "Awake",
  artist: "Solomun",
  bpm: 124,
  keySignature: "6A",
  timeSignature: null,
  tags: ["opener"],
  album: null,
  genre: null,
  durationSeconds: null,
  energy: null,
  source: null,
  streamingProvider: null,
  version: 1,
  createdAt: "2026-09-05T00:00:00.000Z",
  updatedAt: "2026-09-05T00:00:00.000Z",
};

const transitionDto: TransitionDto = {
  id: "01a07046-79b2-7000-8000-000000000001",
  workspaceId: "01a07040-0000-7000-8000-000000000000",
  fromTrackId: "01a07040-ab56-7000-8000-000000000001",
  toTrackId: "01a07040-ab91-7000-8000-000000000002",
  technique: "long-blend",
  notes: null,
  tags: [],
  bars: 32,
  score: 0.633,
  scoreAlgorithm: 1,
  createdAt: "2026-09-05T00:00:00.000Z",
  updatedAt: "2026-09-05T00:00:00.000Z",
};

describe("adaptTrack", () => {
  it("carries the fields the API actually stores", () => {
    const track = adaptTrack(trackDto);

    expect(track).toMatchObject({
      id: trackDto.id,
      title: "Awake",
      artist: "Solomun",
      bpm: 124,
      keySignature: "6A",
      tags: ["opener"],
      // The library's "Added" order reads this; it is the row's own date.
      addedAt: trackDto.createdAt,
    });
  });

  it("carries the DJ's energy rating, and leaves an unrated track unrated", () => {
    expect(adaptTrack({ ...trackDto, energy: 4 }).energy).toBe(4);
    // Null stays null. An energy derived from the id would sit beside the
    // user's real ratings looking like one of them.
    expect(adaptTrack(trackDto).energy).toBeNull();
  });

  it("says which of the tempo and the key the DJ set by hand, and where a bar starts", () => {
    const by = (bpm: boolean, keySignature: boolean) =>
      adaptTrack({ ...trackDto, setByHand: { bpm, keySignature }, firstBeatSeconds: 0.42 });
    expect(by(true, true).provenance).toEqual({ bpm: "manual", keySignature: "manual" });
    expect(by(true, false).provenance).toEqual({ bpm: "manual" });
    expect(by(false, true).provenance).toEqual({ keySignature: "manual" });
    expect(by(false, false).provenance).toEqual({});
    expect(by(true, false).firstBeatSeconds).toBe(0.42);
    expect(adaptTrack(trackDto).firstBeatSeconds).toBeNull();
    // The same object for the same answer: the workspace compares rows by it,
    // to leave alone what a second reading of the library did not change.
    expect(by(true, false).provenance).toBe(by(true, false).provenance);
    expect(adaptTrack(trackDto).provenance).toBe(by(false, false).provenance);
  });

  it("leaves every field without a column null rather than deriving one", () => {
    const track = adaptTrack(trackDto);

    // Not a style preference: a year or rating derived from the id would sit
    // beside the user's real titles looking like their own metadata. This list
    // shrinks as the schema grows — `genre`, `durationSeconds`, and `source`
    // left it when the Serato import landed, and `energy` when it got a column.
    expect(track.year).toBeNull();
    expect(track.rating).toBeNull();
    expect(track.hasStems).toBe(false);
    expect(track.provenance).toEqual({});
  });

  /**
   * The same discipline, one step further out.
   *
   * `adaptTrack` nulls what the schema does not hold, but two generators sit
   * downstream of it and will happily invent hot cues and stem levels from a
   * track id. Labelling their output "Placeholder" was not enough: four
   * markers the DJ never set, at timestamps derived from a hash, occupy the
   * place their real cues will occupy. The gate is `isDemo`, and it is
   * asserted here because nothing at runtime distinguishes a generated cue
   * from a read one by looking at it.
   */
  it("does not let the cue and stem generators speak for a library track", () => {
    const live = adaptTrack({ ...trackDto, durationSeconds: 508, source: "local" });

    expect(live.isDemo).toBe(false);
    // A duration is the only other thing hotCuesFor needs, so this track would
    // have produced four cues before the gate.
    expect(hotCuesFor(live)).toEqual([]);
    expect(stemsFor(live)).toEqual([]);

    // And the gate is a gate, not an off switch: the demo snapshot is what
    // these generators exist to populate, and it still gets them.
    const demo = TRACKS.find((candidate) => candidate.durationSeconds !== null);
    expect(demo?.isDemo).toBe(true);
    expect(hotCuesFor(demo!)).toHaveLength(4);
    expect(stemsFor(demo!)).toHaveLength(4);
  });

  it("carries the metadata the Serato import supplies", () => {
    const imported: TrackDto = {
      ...trackDto,
      album: "Nobody Is Not Loved",
      genre: "Melodic House",
      durationSeconds: 508,
      source: "local",
    };
    const track = adaptTrack(imported);

    expect(track.album).toBe("Nobody Is Not Loved");
    expect(track.genre).toBe("Melodic House");
    expect(track.durationSeconds).toBe(508);
    expect(track.source).toBe("local");
  });

  it("passes a streaming track's state through as streaming, not missing", () => {
    // Most of a real Serato library is streaming (ADR-0010). Rendering those
    // as missing files would put a warning on five tracks in six.
    const streaming: TrackDto = { ...trackDto, source: "streaming" };

    expect(adaptTrack(streaming).source).toBe("streaming");
  });

  it("gives two adapted tracks the same absences, not id-derived variety", () => {
    const first = adaptTrack(trackDto);
    const second = adaptTrack({ ...trackDto, id: "01a07040-ffff-7000-8000-00000000000f" });

    expect(second.energy).toBe(first.energy);
    expect(second.genre).toBe(first.genre);
  });

  it("preserves a null tempo and key rather than substituting a number", () => {
    const track = adaptTrack({ ...trackDto, bpm: null, keySignature: null });

    expect(track.bpm).toBeNull();
    expect(track.keySignature).toBeNull();
  });
});

describe("adaptTransition", () => {
  it("renames the endpoints from direction of travel to edge roles", () => {
    const transition = adaptTransition(transitionDto);

    expect(transition.sourceTrackId).toBe(transitionDto.fromTrackId);
    expect(transition.targetTrackId).toBe(transitionDto.toTrackId);
  });

  it("carries the stored score through as confidence", () => {
    expect(adaptTransition(transitionDto).confidence).toBe(0.633);
  });

  it("keeps an unscored transition unscored", () => {
    // Null is not zero. A zero confidence renders as a red 0%, which claims the
    // pairing was scored and found bad.
    expect(adaptTransition({ ...transitionDto, score: null }).confidence).toBeNull();
  });

  it("carries the planned bar length through", () => {
    expect(adaptTransition(transitionDto).bars).toBe(32);
  });

  it("keeps an undecided bar length null rather than zero", () => {
    // Zero would render as "0 bars" — a claim that the mix is instant, which
    // is a cut, not an absent value.
    expect(adaptTransition({ ...transitionDto, bars: null }).bars).toBeNull();
  });

  it("maps absent notes to the empty string the inspector edits", () => {
    expect(adaptTransition(transitionDto).notes).toBe("");
    expect(adaptTransition({ ...transitionDto, notes: "duck the mids" }).notes).toBe(
      "duck the mids",
    );
  });

  it("marks every stored transition as manually authored", () => {
    // There is no AI write path, so anything the API returns was authored by a
    // person. This assertion should fail the day suggestions can be persisted.
    expect(adaptTransition(transitionDto).origin).toBe("manual");
  });
});

describe("adaptGraph", () => {
  const detail: GraphDetail = {
    graph: {
      id: "01a07041-eafd-7000-8000-000000000001",
      workspaceId: "01a07040-0000-7000-8000-000000000000",
      name: "Untitled graph",
      version: 3,
      createdAt: "2026-09-05T00:00:00.000Z",
      updatedAt: "2026-09-05T00:00:00.000Z",
    },
    nodes: [
      {
        id: "01a07042-0000-7000-8000-000000000001",
        trackId: trackDto.id,
        x: 45,
        y: 84,
        track: trackDto,
      },
    ],
    transitions: [transitionDto],
  };

  it("keeps the version, which is the token every layout write is checked against", () => {
    expect(adaptGraph(detail).graphVersion).toBe(3);
  });

  it("returns the tracks its own nodes carry, so the canvas can render alone", () => {
    const adapted = adaptGraph(detail);

    expect(adapted.nodeTracks.map((track) => track.id)).toEqual([trackDto.id]);
    expect(adapted.nodes[0]).toEqual({
      id: detail.nodes[0]?.id,
      trackId: trackDto.id,
      x: 45,
      y: 84,
    });
  });
});

describe("mergeTracks", () => {
  const graphTrack = adaptTrack(trackDto);
  const libraryTrack = adaptTrack({ ...trackDto, title: "Awake (library copy)" });
  const other = adaptTrack({ ...trackDto, id: "01a07040-ab91-7000-8000-000000000002" });

  it("prefers the first list on a collision", () => {
    const merged = mergeTracks([graphTrack], [libraryTrack]);

    expect(merged).toHaveLength(1);
    expect(merged[0]?.title).toBe("Awake");
  });

  it("appends the ids the first list does not have, in order", () => {
    expect(mergeTracks([graphTrack], [libraryTrack, other]).map((track) => track.id)).toEqual([
      graphTrack.id,
      other.id,
    ]);
  });

  it("returns the second list whole when the first is empty", () => {
    expect(mergeTracks([], [libraryTrack, other])).toHaveLength(2);
  });

  it("collapses repeats inside the first list too", () => {
    // A set's inline tracks repeat whenever it plays a track twice. Screening
    // only the second list let those through, and the library rendered the
    // track twice under one React key.
    const merged = mergeTracks([graphTrack, other, graphTrack], []);

    expect(merged.map((track) => track.id)).toEqual([graphTrack.id, other.id]);
  });

  it("keeps ids unique however the repeat is split across the two lists", () => {
    const merged = mergeTracks([graphTrack, graphTrack], [other, other, libraryTrack]);

    expect(new Set(merged.map((track) => track.id)).size).toBe(merged.length);
  });
});
