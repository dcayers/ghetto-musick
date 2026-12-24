import { describe, expect, it } from "vitest";

import { effectSettingsAt, type PlaybackEffect } from "./playback/effects.js";
import type { SetEffect } from "./set-effects-api.js";
import { DEFAULT_PARAMS } from "./set-effects.js";
import { setClock } from "./set-clock.js";
import { cutAt, splitEffect, splitSentence, splitSongs, type SplitSong } from "./timeline-split.js";
import { ACTIVE_SET, TRACKS, TRANSITIONS } from "./workspace-data.js";

/** 120 BPM, so a beat is half a second. Plays 0:10 to 1:50 of itself, from the start of the set. */
const song = (over: Partial<SplitSong> = {}): SplitSong => ({
  itemId: "one",
  title: "Opus",
  bpm: 120,
  startSeconds: 0,
  durationSeconds: 100,
  inSeconds: 10,
  audioSeconds: 110,
  assumed: false,
  mixIn: null,
  mixOut: null,
  ...over,
});

/** Two songs with ten seconds of each other: 0:00 to 1:40, and 1:30 to 3:10. */
const mixed = (): readonly SplitSong[] => [
  song({ mixOut: { title: "Strobe", seconds: 10 } }),
  song({
    itemId: "two",
    title: "Strobe",
    startSeconds: 90,
    inSeconds: 0,
    mixIn: { title: "Opus", seconds: 10 },
  }),
];

const where = (...args: Parameters<typeof cutAt>) => {
  const cut = cutAt(...args);
  return "reason" in cut ? cut.reason : `${cut.song.itemId} at ${cut.atSeconds}`;
};

describe("cutAt", () => {
  it("cuts the song under the cursor, in the song's own time", () => {
    expect(where([song()], 30)).toBe("one at 40");
    expect(where(mixed(), 150)).toBe("two at 60");
  });

  it("keeps the cut to the millisecond", () => {
    expect(where([song()], 30.12345)).toBe("one at 40.123");
  });

  it("does not cut closer than a beat to either end of what plays", () => {
    expect(where([song()], 0.5)).toBe("one at 10.5");
    expect(where([song()], 0.4)).toBe("Opus cannot be split less than a beat after it comes in.");
    expect(where([song()], 99.5)).toBe("one at 109.5");
    expect(where([song()], 99.6)).toBe("Opus cannot be split less than a beat before it goes out.");
    expect(where([song({ bpm: null })], 0.4)).toBe(
      "Opus cannot be split less than half a second after it comes in.",
    );
  });

  it("cuts a song of unknown length only where the second half ends where it is drawn to", () => {
    // Drawn at five minutes, from its start.
    const guessed = song({ assumed: true, inSeconds: 0, durationSeconds: 300, audioSeconds: 300 });
    expect(where([guessed], 150)).toBe("one at 150");
    expect(where([guessed], 250)).toBe(
      "The library has no length for Opus, so a second half from here would be drawn longer than what is left of it. Move the cursor to 2:30 or earlier, or set where the song goes out first.",
    );
    // From further in, by its own time and not by the set's.
    const later = { ...guessed, startSeconds: 100, inSeconds: 60, durationSeconds: 240 };
    expect(where([later], 190)).toBe("one at 150");
    expect(where([later], 190.1)).toMatch(/Move the cursor to 3:10 or earlier/);
    // A place that is not a round tenth is never given as later than it is.
    const odd = { ...guessed, durationSeconds: 299.5, audioSeconds: 299.5 };
    expect(where([odd], 200)).toMatch(/Move the cursor to 2:29\.7 or earlier/);
    // Nor one where the second half would be too short for the mix at its end.
    const long = { ...guessed, mixOut: { title: "Strobe", seconds: 80 } };
    expect(where([long], 200)).toMatch(/Move the cursor to 2:20 or earlier/);
    expect(where([long], 140)).toBe("one at 140");
    expect(where([long], 145)).toMatch(/^Splitting Opus here would shorten its mix with Strobe/);
    // It comes in so late that there is nowhere before the middle.
    const last = { ...guessed, inSeconds: 200, durationSeconds: 150, audioSeconds: 350 };
    expect(where([last], 20)).toBe(
      "The library has no length for Opus, so a second half from here would be drawn longer than what is left of it. Set where the song goes out first.",
    );
  });

  it("does not cut inside a mix, and says which of the two it was asked about", () => {
    expect(where(mixed(), 95)).toBe(
      "The cursor is in Opus and Strobe, where they are mixed. Move it out of the mix to split one of them.",
    );
    expect(where(mixed(), 95, { selectedItemId: "two" })).toBe(
      "Strobe cannot be split inside its mix with Opus. Move the cursor out of the mix.",
    );
    expect(where(mixed(), 95, { itemId: "one" })).toBe(
      "Opus cannot be split inside its mix with Strobe. Move the cursor out of the mix.",
    );
  });

  it("does not leave a half too short for the mix at its end, and says where there is room", () => {
    expect(where(mixed(), 80)).toBe("one at 90");
    expect(where(mixed(), 85)).toBe(
      "Splitting Opus here would shorten its mix with Strobe: the second half has to be twice as long as the mix. Move the cursor to 1:20 or earlier.",
    );
    expect(where(mixed(), 110)).toBe("two at 20");
    expect(where(mixed(), 105)).toBe(
      "Splitting Strobe here would shorten its mix with Opus: the first half has to be twice as long as the mix. Move the cursor to 1:50 or later.",
    );
  });

  it("says so when no place in the song leaves its mixes alone", () => {
    const both = song({
      mixIn: { title: "Strobe", seconds: 30 },
      mixOut: { title: "Animals", seconds: 40 },
    });
    expect(where([both], 45)).toMatch(/There is no room in this song for that\.$/);
  });

  it("does not cut a song that was asked for by name with the cursor in another", () => {
    expect(where(mixed(), 30, { itemId: "two" })).toBe(
      "The cursor is not in Strobe. Move it to where the song should be cut.",
    );
    expect(where(mixed(), 0, { itemId: "one" })).toBe(
      "The cursor is at the start of Opus. Move it to where the song should be cut.",
    );
  });

  it("says so where the cursor is in no song", () => {
    expect(where([song()], 100)).toMatch(/^The cursor is between two songs, or at an end/);
    expect(where([], 0)).toBe("There is no song to split.");
  });
});

const effect = (over: Partial<SetEffect> = {}): SetEffect =>
  ({
    id: "fx",
    setId: "s1",
    setItemId: "one",
    kind: "echo",
    params: DEFAULT_PARAMS.echo,
    startSeconds: 20,
    durationSeconds: 10,
    createdAt: "",
    updatedAt: "",
    ...over,
  }) as SetEffect;

describe("splitEffect", () => {
  it("leaves one before the cut on the first half and puts one after it on the second", () => {
    expect(splitEffect(effect(), 30)).toMatchObject({ first: { startSeconds: 20 }, second: null });
    expect(splitEffect(effect(), 20)).toMatchObject({ first: null, second: { startSeconds: 20 } });
  });

  it("does not cut a sliver off one that only a rounding puts across the cut", () => {
    // From beat to beat at 128 BPM, cut on a beat: each kept to the millisecond.
    const beat = 60 / 128;
    const ms = (seconds: number) => Math.round(seconds * 1000) / 1000;
    for (let at = 1; at < 40; at += 1) {
      const startSeconds = ms(at * beat);
      const endSeconds = ms((at + 4) * beat);
      const one = effect({ startSeconds, durationSeconds: ms(endSeconds - startSeconds) });
      expect(splitEffect(one, ms(at * beat + 0.0004))).toMatchObject({ first: null });
      expect(splitEffect(one, ms((at + 4) * beat - 0.0004))).toMatchObject({ second: null });
    }
  });

  it("cuts one that runs across it in two, with the same settings", () => {
    expect(splitEffect(effect(), 24)).toEqual({
      first: { startSeconds: 20, durationSeconds: 4, params: DEFAULT_PARAMS.echo },
      second: { startSeconds: 24, durationSeconds: 6, params: DEFAULT_PARAMS.echo },
    });
  });

  it.each<[string, Partial<SetEffect>]>([
    ["a filter", { kind: "filter", params: { mode: "highpass", from: 0.1, to: 0.9 } }],
    ["a level", { kind: "gain", params: { from: 1, to: 0 } }],
  ])("keeps the sweep of %s where it was at every moment of it", (_name, over) => {
    const whole = effect(over);
    const { first, second } = splitEffect(whole, 23.3);
    const halves = [
      { ...whole, ...first, id: "a" },
      { ...whole, ...second, id: "b" },
    ] as unknown as PlaybackEffect[];
    for (let at = 20; at < 30; at += 0.25) {
      const was = effectSettingsAt([whole as unknown as PlaybackEffect], at, 0.5);
      const is = effectSettingsAt(halves, at, 0.5);
      expect(is.gain).toBeCloseTo(was.gain, 2);
      expect(Math.log2(is.highpassHz ?? 1)).toBeCloseTo(Math.log2(was.highpassHz ?? 1), 1);
    }
  });
});

it("says where the song was split and where the other half is", () => {
  expect(splitSentence("Opus", 70, 2)).toBe(
    "Opus is split at 1:10. The second half comes in there, at position 3 of the set.",
  );
});

describe("splitSongs", () => {
  const [one, two] = TRACKS;
  const songs = splitSongs(
    {
      ...ACTIVE_SET,
      items: [one!, two!].map(({ id }, at) => ({
        id: `item-${at}`,
        trackId: id,
        notes: null,
        inSeconds: at === 1 ? 5 : null,
        outSeconds: null,
      })),
    },
    TRACKS.map((track) => ({ ...track, bpm: 120, durationSeconds: 100 })),
    [{ ...TRANSITIONS[0]!, sourceTrackId: one!.id, targetTrackId: two!.id, bars: 4 }],
    () => null,
  );

  it("has each song where it plays, with the mixes either side of it", () => {
    expect(songs).toMatchObject([
      { itemId: "item-0", startSeconds: 0, mixIn: null, mixOut: { title: two!.title, seconds: 8 } },
      {
        itemId: "item-1",
        startSeconds: 92,
        inSeconds: 5,
        durationSeconds: 95,
        mixIn: { title: one!.title, seconds: 8 },
        mixOut: null,
      },
    ]);
  });
});

it("moves nothing after a song of unknown length, wherever that lets itself be cut", () => {
  const [one, two, three] = TRACKS;
  const lengths = new Map([[one!.id, 200], [three!.id, 100]]);
  const tracks = [one!, two!, three!].map((track) => ({
    ...track,
    bpm: 120,
    durationSeconds: lengths.get(track.id) ?? null,
  }));
  const mix = (from: string, to: string, bars: number) => ({
    ...TRANSITIONS[0]!,
    id: `${from}-${to}`,
    sourceTrackId: from,
    targetTrackId: to,
    bars,
  });
  // Sixteen seconds into it and forty out of it. It is drawn at 2:30.
  const transitions = [mix(one!.id, two!.id, 8), mix(two!.id, three!.id, 20)];
  const item = (id: string, trackId: string, inSeconds: number | null, outSeconds: number | null) =>
    ({ id, trackId, notes: null, inSeconds, outSeconds });
  const setOf = (...middle: readonly ReturnType<typeof item>[]) => ({
    ...ACTIVE_SET,
    items: [item("first", one!.id, null, null), ...middle, item("last", three!.id, null, null)],
  });

  for (const inSeconds of [null, 20]) {
    const whole = setOf(item("it", two!.id, inSeconds, null));
    const before = setClock(whole, tracks, transitions);
    const songs = splitSongs(whole, tracks, transitions, () => null);
    const cuts = Array.from({ length: 700 }, (_, tenth) => 184 + tenth / 4).flatMap((seconds) => {
      const cut = cutAt(songs, seconds, { itemId: "it" });
      return "reason" in cut ? [] : [cut.atSeconds];
    });
    expect(cuts.length).toBeGreaterThan(50);
    for (const at of cuts) {
      const halves = setOf(item("it", two!.id, inSeconds, at), item("rest", two!.id, at, null));
      const after = setClock(halves, tracks, transitions);
      expect(after.slots.at(-1)!.startSeconds, `cut at ${at}`).toBeCloseTo(
        before.slots.at(-1)!.startSeconds,
        3,
      );
    }
  }
});

it("moves nothing after a song of a known length either, with one in the set that is a guess", () => {
  const [one, two, three] = TRACKS;
  const lengths = new Map([[one!.id, 300], [three!.id, 200]]);
  const tracks = [one!, two!, three!].map((track) => ({
    ...track,
    durationSeconds: lengths.get(track.id) ?? null,
  }));
  const item = (id: string, trackId: string, trim = {}) => ({
    ...{ id, trackId, notes: null, inSeconds: null, outSeconds: null },
    ...trim,
  });
  const rest = [item("guess", two!.id), item("last", three!.id)];
  const clock = (...first: readonly ReturnType<typeof item>[]) =>
    setClock({ ...ACTIVE_SET, items: [...first, ...rest] }, tracks, []);
  const whole = clock(item("it", one!.id));
  const halves = clock(
    item("it", one!.id, { outSeconds: 150 }),
    item("more", one!.id, { inSeconds: 150 }),
  );
  // Its length is one song's, however many clips play it.
  expect([whole.assumedSeconds, halves.assumedSeconds]).toEqual([250, 250]);
  expect(halves.totalSeconds).toBe(whole.totalSeconds);
});
