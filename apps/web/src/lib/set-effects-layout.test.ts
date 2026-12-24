import { describe, expect, it } from "vitest";

import { DEFAULT_PARAMS } from "./set-effects.js";
import type { SetEffect } from "./set-effects-api.js";
import {
  MIN_EFFECT_WIDTH,
  dragged,
  heldMoment,
  placeEffects,
  type EffectSong,
} from "./set-effects-layout.js";
import { timeScale, type TimelineClip } from "./timeline-lanes.js";

/** Two five-minute songs at 120 BPM, the second coming in half a minute early. */
const clip = (itemId: string, position: number, startSeconds: number): TimelineClip => ({
  itemId,
  trackId: `track-${itemId}`,
  position,
  deck: position % 2 === 0 ? "a" : "b",
  startSeconds,
  durationSeconds: 300,
  assumed: false,
});
const clips = [clip("one", 0, 0), clip("two", 1, 270), clip("three", 2, 540)];
const songs: EffectSong[] = clips.map((song) => ({ ...song, bpm: 120, title: song.itemId }));

const effect = (
  id: string,
  setItemId: string,
  startSeconds: number,
  durationSeconds: number,
): SetEffect => ({
  id,
  setId: "s1",
  setItemId,
  kind: "echo",
  params: DEFAULT_PARAMS.echo,
  startSeconds,
  durationSeconds,
  createdAt: "",
  updatedAt: "",
});

describe("placing effects", () => {
  const scale = timeScale(4);

  it("puts one over the stretch of its song it covers, wherever the song is", () => {
    const { placed } = placeEffects([effect("e", "two", 60, 16)], clips, scale);
    expect(placed[0]).toMatchObject({
      box: { x: (270 + 60) * 4, width: 64 },
      span: { x: (270 + 60) * 4, width: 64 },
      row: 0,
      isCut: false,
    });
  });

  it("follows the song when it moves on the set's clock", () => {
    const later = [clip("two", 0, 1000)];
    const { placed } = placeEffects([effect("e", "two", 60, 16)], later, scale);
    expect(placed[0]!.box.x).toBe(1060 * 4);
    expect(placed[0]!.clip.deck).toBe("a");
  });

  it("stacks each deck on its own", () => {
    const { placed, rows } = placeEffects(
      [
        effect("a1", "one", 280, 16),
        effect("a2", "one", 284, 16),
        // At the same moment of the set, on the other deck.
        effect("b1", "two", 10, 16),
      ],
      clips,
      scale,
    );
    expect(rows).toEqual({ a: 2, b: 1 });
    expect(placed.map((entry) => entry.row)).toEqual([0, 1, 0]);
  });

  it("widens one too thin to press, and stacks by what is drawn", () => {
    const far = timeScale(0.2);
    const { placed, rows } = placeEffects(
      [effect("x", "one", 10, 16), effect("y", "one", 40, 16)],
      clips,
      far,
    );
    expect(placed[0]).toMatchObject({ box: { x: 2, width: MIN_EFFECT_WIDTH }, span: { width: 3 } });
    // They do not overlap in time. Drawn this wide they would on screen.
    expect(rows.a).toBe(2);
  });

  it("keeps a widened one inside the end of its song", () => {
    const { placed } = placeEffects([effect("x", "one", 299, 1)], clips, timeScale(1));
    expect(placed[0]!.box).toEqual({ x: 300 - MIN_EFFECT_WIDTH, width: MIN_EFFECT_WIDTH });
  });

  it("draws one that hangs past its song as far as the song goes", () => {
    const { placed } = placeEffects([effect("x", "one", 290, 60)], clips, scale);
    expect(placed[0]).toMatchObject({ isCut: true, box: { x: 1160, width: 40 } });
  });

  it("leaves out one whose song is not on the timeline", () => {
    expect(placeEffects([effect("x", "gone", 0, 8)], clips, scale).placed).toEqual([]);
  });
});

describe("dragging a clip", () => {
  const origin = effect("e", "one", 60, 16);
  // Held ten seconds in from its start.
  const body = { part: "body" as const, origin, offsetSeconds: 10 };

  it("keeps the point that was taken hold of under the pointer", () => {
    expect(dragged(body, { seconds: 110.1, deck: "a" }, songs, "one", false)).toEqual({
      setItemId: "one",
      startSeconds: 100,
      durationSeconds: 16,
    });
  });

  it("moves to the song under the pointer, and tells two at one moment apart by deck", () => {
    expect(dragged(body, { seconds: 290, deck: "b" }, songs, "one", false)).toMatchObject({
      setItemId: "two",
      startSeconds: 10,
    });
    expect(dragged(body, { seconds: 290, deck: "a" }, songs, "one", false)).toMatchObject({
      setItemId: "one",
      startSeconds: 280,
    });
  });

  it("stays on the song it was last on while it is between two", () => {
    expect(dragged(body, { seconds: 400, deck: "a" }, songs, "one", false)).toMatchObject({
      setItemId: "one",
      startSeconds: 284,
    });
    expect(dragged(body, { seconds: 400, deck: "a" }, songs, "three", false)).toMatchObject({
      setItemId: "three",
      startSeconds: 0,
    });
  });

  it("stretches the edge that is held, on its own song whatever the pointer is over", () => {
    const end = { part: "end" as const, origin, offsetSeconds: 0 };
    expect(dragged(end, { seconds: 90.1, deck: "b" }, songs, "one", false)).toEqual({
      setItemId: "one",
      startSeconds: 60,
      durationSeconds: 30,
    });
    const start = { part: "start" as const, origin, offsetSeconds: 0 };
    expect(dragged(start, { seconds: 50.13, deck: "a" }, songs, "one", true)).toMatchObject({
      startSeconds: 50.13,
    });
  });

  it("holds a clip that runs past its song by the edge that is drawn", () => {
    const hanging = effect("e", "two", 290, 60);
    expect(heldMoment("end", hanging, songs[1]!)).toBe(570);
    expect(heldMoment("body", hanging, songs[1]!)).toBe(560);
  });
});
