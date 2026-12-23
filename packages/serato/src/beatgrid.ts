/**
 * `Serato BeatGrid` — where the beats are. ADR-0010 §2.
 *
 * The payload of the `GEOB` frame of that name:
 *
 *     01 00                      version
 *     [uint32]                   number of markers
 *     [float32][uint32]  × n-1   position in seconds, beats until the next marker
 *     [float32][float32]         the last marker: position in seconds, BPM
 *     [1 byte]                   footer, meaning unknown
 *
 * All big-endian. A grid is a list of anchors, not a list of beats: a track at
 * one steady tempo has a single marker (the first downbeat and the tempo), and
 * a track whose tempo moves has one marker per section, each saying how many
 * beats run to the next. Only the last marker carries a BPM, because the
 * tempo of every earlier section follows from two positions and a beat count.
 *
 * The layout is the community's (Holzhaus, `serato-tags`), not Serato's, and
 * the position's unit is not written down there. Seconds was confirmed against
 * a file Serato DJ Pro had analysed: its one marker read 0.422, three
 * milliseconds from the cue point the DJ had put on the first beat, and its
 * BPM matched the tempo in the same file's `Serato Autotags`.
 *
 * Pure: bytes in, data out, no filesystem.
 */

export interface SeratoBeatGridMarker {
  /**
   * Where the marker is, in milliseconds from the start of the audio.
   *
   * Fractional. Serato stores seconds as a 32-bit float, which resolves about
   * 0.03 ms five minutes in, so the value is rounded to a microsecond: that
   * drops the float's noise and nothing Serato actually recorded.
   */
  readonly positionMs: number;
  /**
   * Tempo from this marker to the next, or to the end of the track for the
   * last one.
   *
   * Stored by Serato on the last marker and derived here for the others, from
   * the beat count and the distance to the next marker. Not rounded: a
   * hundredth of a BPM is a 25 ms drift over five minutes, which is audible.
   */
  readonly bpm: number;
  /** Whole beats from this marker to the next. Null on the last marker. */
  readonly beatsUntilNext: number | null;
}

const HEADER_SIZE = 6;
const MARKER_SIZE = 8;
/** A grid with a marker every bar of a three-hour set is under this. */
const MAX_MARKERS = 16_384;

const toMs = (seconds: number): number => Math.round(seconds * 1_000_000) / 1000;

/**
 * Parses a `Serato BeatGrid` payload.
 *
 * Returns an empty list for a grid with no markers, which is what Serato
 * writes for a file it has loaded and not gridded. Returns null when the bytes
 * are not a grid this parser understands — an unknown version, a marker count
 * the payload is too short for, a tempo that is not a positive number, or
 * markers that do not run forwards. Null is "could not read", never "no grid":
 * half a grid would put beats in the wrong place with nothing to say so.
 */
export function parseBeatGrid(payload: Uint8Array): SeratoBeatGridMarker[] | null {
  if (payload.length < HEADER_SIZE) return null;
  if (payload[0] !== 0x01 || payload[1] !== 0x00) return null;

  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const count = view.getUint32(2, false);
  if (count === 0) return [];
  if (count > MAX_MARKERS) return null;
  if (payload.length < HEADER_SIZE + count * MARKER_SIZE) return null;

  const positions: number[] = [];
  const beats: number[] = [];
  for (let i = 0; i < count; i += 1) {
    const offset = HEADER_SIZE + i * MARKER_SIZE;
    const seconds = view.getFloat32(offset, false);
    if (!Number.isFinite(seconds)) return null;
    positions.push(toMs(seconds));
    if (i < count - 1) beats.push(view.getUint32(offset + 4, false));
  }

  const lastBpm = view.getFloat32(HEADER_SIZE + (count - 1) * MARKER_SIZE + 4, false);
  if (!Number.isFinite(lastBpm) || lastBpm <= 0) return null;

  const markers: SeratoBeatGridMarker[] = [];
  for (let i = 0; i < count; i += 1) {
    const positionMs = positions[i]!;
    if (i === count - 1) {
      markers.push({ positionMs, bpm: lastBpm, beatsUntilNext: null });
      continue;
    }

    const beatsUntilNext = beats[i]!;
    const spanMs = positions[i + 1]! - positionMs;
    // A section with no beats in it, or one that ends before it starts, has
    // no tempo.
    if (beatsUntilNext === 0 || spanMs <= 0) return null;
    markers.push({ positionMs, bpm: (beatsUntilNext * 60_000) / spanMs, beatsUntilNext });
  }

  return markers;
}
