import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { serializeRecords, type SeratoRecord } from "@flowgraph/serato";
import { buildSeratoMp3, cueEntry, type SeratoFileFixture } from "@flowgraph/serato/fixtures";

/**
 * A real `_Serato_` directory, written with the parser's own encoder.
 *
 * Not a stub the import is told to trust: these are the bytes Serato writes,
 * produced by `serializeRecords`, so the end-to-end run exercises the actual
 * TLV parse rather than a shortcut around it. If the format understanding
 * regresses, this fails.
 *
 * A fixture rather than the machine's real library because an end-to-end test
 * that reads `~/Music/_Serato_` asserts whatever happens to be installed —
 * it would pass on the author's laptop, fail in CI, and mean nothing either
 * way. `SERATO_ROOTS` is what lets the API be pointed here.
 */

const text = (tag: string, value: string): SeratoRecord => ({
  tag,
  value: { type: tag.startsWith("p") ? "path" : "text", value },
});

const track = (children: SeratoRecord[]): SeratoRecord => ({
  tag: "otrk",
  value: { type: "container", children },
});

/**
 * Modelled on the library ADR-0010 recorded: mostly streaming, one local file.
 *
 * The proportions matter. An all-local fixture would never exercise the
 * provider-id matching that most of a real library depends on, and the
 * streaming path is the one that was wrong the first time.
 *
 * `key` is what Serato's database holds and `camelot` is what the app shows.
 * They differ on the local file, as they did in that library: its key came
 * from the file's own tag as a musical key, and the streaming entries' keys
 * were Camelot codes.
 */
export const FIXTURE_TRACKS = [
  { title: "Strobe", artist: "deadmau5", bpm: "128.00", key: "Am", camelot: "8A", local: true },
  { title: "Innerbloom", artist: "RUFUS DU SOL", bpm: "122.00", key: "9A", camelot: "9A", local: false },
  { title: "Opus", artist: "Eric Prydz", bpm: "126.00", key: "10A", camelot: "10A", local: false },
  { title: "Losing It", artist: "FISHER", bpm: "125.00", key: "11A", camelot: "11A", local: false },
] as const;

export function writeFixtureLibrary(root: string): string {
  const seratoRoot = join(root, "_Serato_");
  mkdirSync(join(seratoRoot, "Subcrates"), { recursive: true });

  const records: SeratoRecord[] = [text("vrsn", "2.0/Serato Scratch LIVE Database")];

  for (const [index, entry] of FIXTURE_TRACKS.entries()) {
    records.push(
      track([
        text("ttyp", entry.local ? "mp3" : "streaming"),
        // A streaming entry's path slot holds a provider id, not a path —
        // the correction ADR-0010 needed, and the case the import must not
        // resolve against the filesystem.
        text(
          "pfil",
          entry.local
            ? `Users/dj/Music/${entry.title}.mp3`
            : `fixtureSpotifyId${index}.spotify`,
        ),
        text("tsng", entry.title),
        text("tart", entry.artist),
        text("tgen", "Melodic House"),
        text("tbpm", entry.bpm),
        text("tkey", entry.key),
        text("tlen", "5:08"),
      ]),
    );
  }

  writeFileSync(join(seratoRoot, "database V2"), serializeRecords(records));
  return seratoRoot;
}

/**
 * Two songs whose audio is really on disk, for the steps that press Play.
 *
 * The library above lists one local track whose file does not exist, and the
 * export step depends on the path it is listed under, so these are not added
 * to it. They are a library of their own that a file of tests swaps in while
 * it imports, and swaps out again.
 *
 * Each song is a low tone and a high one together. That is enough to tell a
 * filter from no filter, and one song from the other.
 */
export const AUDIO_TRACKS = [
  { title: "Low Road", artist: "Tone", bpm: "120.00", key: "8A", seconds: 20, lowHz: 110, highHz: 5000 },
  { title: "High Road", artist: "Tone", bpm: "120.00", key: "9A", seconds: 20, lowHz: 180, highHz: 7000 },
] as const;

const SAMPLE_RATE = 44_100;

/** One song of a library that `swapInAudioLibrary` writes. */
interface LibraryEntry {
  readonly title: string;
  readonly artist: string;
  readonly bpm: string;
  readonly key: string;
  readonly seconds: number;
  readonly lowHz?: number;
  readonly highHz?: number;
  /** Level of the second half beside the first. 1 when it is not said. */
  readonly secondHalf?: number;
  /** The file's contents, in place of the tones. */
  readonly bytes?: Buffer;
  /**
   * The beat grid and hot cues Serato wrote into the file. Serato's tags are
   * only read out of an MP3 or an AIFF, so the song is then an MP3: a silent
   * one, because there is no encoder here to make a tone with.
   */
  readonly serato?: SeratoFileFixture;
  /** Listed by its id at a streaming service, with no file written. */
  readonly streaming?: boolean;
  /** Listed without a length, as Serato has a file it has not read yet. */
  readonly lengthMissing?: boolean;
}

/**
 * Songs for the steps that look at waveforms: one loud for its first half and
 * at a fifth of that for its second, one whose file is not audio, and one that
 * is streamed and so has no file. Two minutes each, so that a clip of the
 * timeline is wide enough to show them.
 */
export const SHAPED_TRACKS: readonly LibraryEntry[] = [
  { title: "Loud Then Quiet", artist: "Tone", bpm: "120.00", key: "8A", seconds: 120, lowHz: 110, highHz: 880, secondHalf: 0.2 },
  { title: "Not Really Audio", artist: "Noise", bpm: "120.00", key: "9A", seconds: 120, bytes: Buffer.from("not a wav") },
  { title: "Only Streamed", artist: "Cloud", bpm: "120.00", key: "10A", seconds: 120, streaming: true },
];

/**
 * Songs for a set that is part Spotify and part files: one that Spotify plays,
 * one with a file, and one with a file whose length the library does not list,
 * which is then taken to be as long as the others are.
 */
export const SPOTIFY_AND_FILES = [
  { title: "Only Streamed", artist: "Cloud", bpm: "120.00", key: "10A", seconds: 60, streaming: true },
  { title: "On Disk", artist: "Tone", bpm: "120.00", key: "8A", seconds: 60, lowHz: 110, highHz: 5000 },
  { title: "No Length", artist: "Tone", bpm: "120.00", key: "9A", seconds: 20, lowHz: 180, highHz: 7000, lengthMissing: true },
] as const satisfies readonly LibraryEntry[];

/**
 * Songs for the steps about beat grids and hot cues: one that Serato has
 * analysed, one that it has not, and one that is streamed and has no file.
 *
 * The first beat is not at 0:00, as it hardly ever is, so that a beat of the
 * grid and a beat counted from the tempo are different times. Three cues are on
 * the grid, and the one on pad 4 is half a beat off it: an edge that comes to
 * that one was brought there by the cue and not by a beat.
 */
export const CUED_TRACKS = [
  {
    title: "Marked Up",
    artist: "Tone",
    bpm: "120.00",
    key: "8A",
    seconds: 120,
    serato: {
      beatGrid: [{ positionSeconds: 0.3, bpm: 120 }],
      markers2: [
        cueEntry({ index: 0, positionMs: 300, color: "#cc0000" }),
        cueEntry({ index: 1, positionMs: 32_300, color: "#cc8800", name: "Drop" }),
        cueEntry({ index: 3, positionMs: 61_050, color: "#0000cc" }),
        cueEntry({ index: 4, positionMs: 90_300, color: "#00cc00", name: "Way out" }),
      ],
    },
  },
  { title: "Plain", artist: "Tone", bpm: "120.00", key: "9A", seconds: 60, lowHz: 180, highHz: 7000 },
  { title: "Only Streamed", artist: "Cloud", bpm: "120.00", key: "10A", seconds: 60, streaming: true },
] as const satisfies readonly LibraryEntry[];

/**
 * A song at a tempo that is not a round one, with a cue a hundredth of a second
 * after a beat, which is where a DJ who sets one by ear puts it. The beat is
 * the 75th, at 33.559.
 */
export const OFF_BEAT_TRACK = {
  title: "Nearly There",
  artist: "Tone",
  bpm: "133.99",
  key: "8A",
  seconds: 60,
  serato: {
    beatGrid: [{ positionSeconds: 0.422, bpm: 133.99 }],
    markers2: [cueEntry({ index: 0, positionMs: 33_569, color: "#cc0000" })],
  },
} as const satisfies LibraryEntry;

/**
 * A song by a drummer and not a machine: Serato has a marker at every bar of
 * it, each a few milliseconds from where a steady tempo would have it.
 */
export const HAND_PLAYED_BARS = Array.from(
  { length: 30 },
  (_, bar) => 0.3117 + bar * 1.93548 + 0.009 * Math.sin(bar * 2.4),
);
export const HAND_PLAYED_TRACK = {
  title: "Played by Hand",
  artist: "Tone",
  bpm: "124.00",
  key: "8A",
  seconds: 60,
  serato: {
    beatGrid: HAND_PLAYED_BARS.map((positionSeconds, bar) =>
      bar === HAND_PLAYED_BARS.length - 1
        ? { positionSeconds, bpm: 124 }
        : { positionSeconds, beatsUntilNext: 4 },
    ),
  },
} as const satisfies LibraryEntry;

/** A song with no length and no file to read one from, so that it stays a guess. */
export const UNKNOWN_LENGTH_TRACK = {
  title: "No Telling",
  artist: "Cloud",
  bpm: "120.00",
  key: "8A",
  seconds: 0,
  streaming: true,
  lengthMissing: true,
} as const satisfies LibraryEntry;

/** Silence as MPEG audio: whole frames of 1,152 samples, with nothing in them. */
function silentMp3Frames(seconds: number): Buffer {
  // MPEG 1 Layer III, 32 kbit/s, 44.1 kHz, one channel, which is 104 bytes.
  const frame = Buffer.alloc(104);
  frame.writeUInt32BE(0xfffb10c0, 0);
  return Buffer.concat(new Array(Math.ceil((seconds * SAMPLE_RATE) / 1152)).fill(frame));
}

/** A 16-bit mono WAV of these frequencies together, each a quarter of full level. */
export function toneWav(
  seconds: number,
  frequencies: readonly number[],
  secondHalf = 1,
): Buffer {
  const samples = seconds * SAMPLE_RATE;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); // PCM
  wav.writeUInt16LE(1, 22); // one channel
  wav.writeUInt32LE(SAMPLE_RATE, 24);
  wav.writeUInt32LE(SAMPLE_RATE * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index += 1) {
    const time = index / SAMPLE_RATE;
    const level = frequencies.reduce((sum, hz) => sum + Math.sin(2 * Math.PI * hz * time) / 4, 0);
    const share = index < samples / 2 ? 1 : secondHalf;
    wav.writeInt16LE(Math.round(level * share * 32_767), 44 + index * 2);
  }
  return wav;
}

/**
 * Swaps the library for these songs, with their files written next to it.
 * Returns what puts the first library back.
 */
export function swapInAudioLibrary(
  seratoRoot: string,
  tracks: readonly LibraryEntry[] = AUDIO_TRACKS,
): () => void {
  const database = join(seratoRoot, "database V2");
  const before = readFileSync(database);
  const folder = join(dirname(seratoRoot), "Audio");
  mkdirSync(folder, { recursive: true });

  const records: SeratoRecord[] = [text("vrsn", "2.0/Serato Scratch LIVE Database")];
  for (const entry of tracks) {
    const type = entry.serato === undefined ? "wav" : "mp3";
    const file = join(folder, `${entry.title}.${type}`);
    if (entry.serato !== undefined) {
      writeFileSync(
        file,
        Buffer.concat([buildSeratoMp3(entry.serato), silentMp3Frames(entry.seconds)]),
      );
    } else if (!entry.streaming) {
      const tones = [entry.lowHz, entry.highHz].filter((hz) => hz !== undefined);
      writeFileSync(file, entry.bytes ?? toneWav(entry.seconds, tones, entry.secondHalf));
    }
    records.push(
      track([
        text("ttyp", entry.streaming ? "streaming" : type),
        // As Serato stores a path: from the root of the volume, without the
        // leading separator. A streaming entry has a provider's id there.
        text(
          "pfil",
          entry.streaming
            ? `fixtureId${entry.title.replaceAll(" ", "")}.spotify`
            : file.replace(/^\/+/, ""),
        ),
        text("tsng", entry.title),
        text("tart", entry.artist),
        text("tbpm", entry.bpm),
        text("tkey", entry.key),
        ...(entry.lengthMissing
          ? []
          : [
              text(
                "tlen",
                `${Math.floor(entry.seconds / 60)}:${String(entry.seconds % 60).padStart(2, "0")}`,
              ),
            ]),
      ]),
    );
  }
  writeFileSync(database, serializeRecords(records));
  return () => writeFileSync(database, before);
}
