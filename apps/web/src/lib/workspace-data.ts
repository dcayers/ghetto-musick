/**
 * The workspace data vocabulary, and a demo snapshot that speaks it.
 *
 * Two sources produce these shapes: `lib/adapt.ts` maps live API responses
 * into them, and the snapshot at the bottom of this file supplies a populated
 * workspace for design work and for an account that has no tracks yet.
 *
 * Fields the API does not store are `null` rather than invented. The `Track`
 * table holds title, artist, bpm, key, and tags; it has no energy, genre,
 * year, duration, or file-availability column. Deriving plausible-looking
 * values for those from a track id would be worse than leaving them empty —
 * on a real library they would read as facts about the user's own music. The
 * primitives already render `null` as an em dash or an unfilled control, so
 * absence has a visual form.
 *
 * Everything the snapshot generates is deterministic — derived from a track id
 * — so a demo track looks the same across the library, the canvas, the
 * timeline, and the inspector, and across reloads.
 *
 * Three generators break the "null what does not exist" rule because the
 * surfaces that consume them need *a* shape to draw: `waveformPeaks`,
 * `hotCuesFor`, and `stemsFor`. None of them reads audio or a Serato marker,
 * so every value they produce is a placeholder and says so — `waveformLabel`
 * and `waveformNote` for the waveform, `status: "placeholder"` for a cue. The
 * waveform's is drawn only until the track's file has been read
 * (`waveform-library.ts`), and for good on a track that has none.
 * Principle 4 makes that disclosure the point: an invented peak or marker
 * rendered as though it were imported is a lie about the user's own library.
 *
 * Two of the three are gated on `track.isDemo` as well as disclosed, because
 * disclosure only settles what a drawn thing *is*, not whether it should be
 * drawn. A cue and a stem level are assertions about specific moments in a
 * DJ's own track, so on a real library record the generators return nothing:
 * the inspector lists the cues Serato stored in the file instead, and says
 * what it is waiting for where there are none. `waveformPeaks` is not gated:
 * the waveform is the surface those markers sit on rather than a claim about
 * a moment, and an inspector with a hole where it belongs reads as broken
 * rather than as honest. It carries the caption instead.
 */

import type { ScorableTrack, TransitionInput } from "@flowgraph/domain";

import {
  LARGEST_BYTES,
  LONGEST_MINUTES,
  type WaveformFailure,
  type WaveformState,
} from "./waveform-library.js";

/* ------------------------------------------------------------------ types -- */

/** Where a metadata value came from. Manual always wins (§9). */
export type Provenance = "manual" | "serato" | "analysis" | "spotify" | "ai";

/** Whether the audio is actually reachable. Streaming entries have no file. */
export type TrackSource = "local" | "streaming" | "missing";

/**
 * Where a hot cue came from.
 *
 * `placeholder` is what `hotCuesFor` generates from a demo track's id.
 * `imported` is a cue the Serato import read from the tags inside the audio
 * file; those come from the API (`lib/track-analysis-api.ts`), not from this
 * file. The suggested/approved pair is the approval step §9 asks for once
 * FlowGraph proposes markers of its own; they stay in the union so that work
 * has a vocabulary to land in.
 */
export type CueStatus = "imported" | "suggested" | "approved" | "placeholder";

export interface HotCue {
  readonly id: string;
  readonly index: number;
  readonly seconds: number;
  readonly label: string;
  readonly color: string;
  readonly status: CueStatus;
}

export interface Stem {
  readonly name: string;
  readonly level: number;
  readonly available: boolean;
}

export interface WorkspaceTrack extends ScorableTrack {
  readonly id: string;
  readonly title: string;
  readonly artist: string;
  readonly bpm: number | null;
  readonly keySignature: string | null;
  /**
   * 1–5, matching the dot scale the whole UI renders, or null when unknown.
   *
   * Five steps everywhere — the database's check constraint, the contract and
   * `ScorableTrack.energy` agree — because every energy affordance in the app
   * is five dots. `scoreTransition` decays the energy component by
   * `|delta| / 5`, so the widest step, 1 to 5, bottoms out at 0.2 instead of
   * 0: the component's usable range is compressed, not wrong, and it carries
   * only 0.1 of the weighted mean either way.
   *
   * On a live track it is the DJ's own rating, set in the inspector, and null
   * until they give one. The domain already types it
   * `number | null | undefined`, so an unrated track simply drops that
   * component from the weighted mean.
   */
  readonly energy: number | null;
  /** Serato stores one; the inspector has no row for it yet. */
  readonly album: string | null;
  readonly genre: string | null;
  readonly year: number | null;
  readonly durationSeconds: number | null;
  readonly rating: number | null;
  readonly comment: string;
  readonly tags: readonly string[];
  /** Null when the workspace has no file record for the track at all. */
  readonly source: TrackSource | null;
  /**
   * The streaming service that has this track, when the library knows its id
   * there ("spotify"). Optional so a track built in a test or by the demo
   * need not say: absent reads as none.
   */
  readonly streamingProvider?: string | null;
  /**
   * Where a bar of the song starts, in seconds from the start of its audio, as
   * the DJ set it (ADR-0019). Absent reads as not set.
   */
  readonly firstBeatSeconds?: number | null;
  readonly hasStems: boolean;
  /**
   * When the track entered the workspace (ISO 8601), or null when nothing
   * recorded it. The demo fixture has no import history, so it is null there
   * rather than a date someone made up.
   */
  readonly addedAt: string | null;
  /**
   * Whether this record is a demo fixture rather than a row from the user's
   * own library.
   *
   * `hotCuesFor` and `stemsFor` are gated on it. They exist so the design
   * surfaces have a shape to lay out against, and a generated shape drawn
   * over a real Serato track is a claim about that DJ's own music — which is
   * precisely what Principle 4 exists to prevent. Disclosure was not enough
   * on its own: a marker labelled "Placeholder" is still four markers the DJ
   * did not set, sitting where their real ones belong.
   *
   * Required rather than optional, so a future adapter cannot acquire the
   * generators by forgetting a field. Only the snapshot at the bottom of this
   * file and the perf harness set it true.
   */
  readonly isDemo: boolean;
  /** Per-field origin, so the inspector can show why a value is what it is. */
  readonly provenance: Readonly<Record<string, Provenance>>;
}

/**
 * Whether the DJ set the tempo or the key, over whatever an import says of it
 * (ADR-0019).
 */
export const isSetByHand = (
  { provenance }: WorkspaceTrack,
  field: "bpm" | "keySignature",
): boolean => provenance[field] === "manual";

/** ", set by hand" for the end of a tempo or a key in words, or nothing. */
export const byHandClause = (track: WorkspaceTrack, field: "bpm" | "keySignature"): string =>
  isSetByHand(track, field) ? ", set by hand" : "";

/**
 * Transition techniques.
 *
 * `family` drives colour; the label and dash pattern are the non-colour cues
 * §7 requires alongside it.
 */
export type TechniqueFamily =
  | "blend"
  | "effect"
  | "filter"
  | "energy"
  | "cut"
  | "unmapped";

export interface TechniqueSpec {
  readonly id: string;
  readonly label: string;
  readonly family: TechniqueFamily;
  /** SVG dash array, or null for a solid stroke. */
  readonly dash: string | null;
}

export const TECHNIQUES: Readonly<Record<string, TechniqueSpec>> = {
  "long-blend": { id: "long-blend", label: "Long blend", family: "blend", dash: null },
  blend: { id: "blend", label: "Blend", family: "blend", dash: null },
  "filter-sweep": { id: "filter-sweep", label: "Filter sweep", family: "filter", dash: "6 3" },
  "echo-out": { id: "echo-out", label: "Echo out", family: "effect", dash: "2 4" },
  "reverb-tail": { id: "reverb-tail", label: "Reverb tail", family: "effect", dash: "2 4" },
  "loop-build": { id: "loop-build", label: "Loop build", family: "energy", dash: "10 4" },
  "genre-flip": { id: "genre-flip", label: "Genre flip", family: "energy", dash: "10 4" },
  backspin: { id: "backspin", label: "Backspin", family: "cut", dash: "1 5" },
  cut: { id: "cut", label: "Cut", family: "cut", dash: "1 5" },
  // These two complete `transitionTechniques` from @flowgraph/contracts. Without
  // a spec here the fallback in `techniqueSpec` draws them as an anonymous solid
  // blend and the inspector's picker cannot offer them back, so a transition
  // that arrives from the API using either can be seen but never re-selected.
  "acapella-over": { id: "acapella-over", label: "Acapella over", family: "effect", dash: "2 4" },
  // `custom` is the contract's escape hatch, not a move — an even dash reads as
  // "unspecified" rather than impersonating one of the real blends above.
  custom: { id: "custom", label: "Custom", family: "blend", dash: "3 3" },
};

export const TECHNIQUE_COLOR: Readonly<Record<TechniqueFamily, string>> = {
  blend: "var(--color-tx-blend)",
  effect: "var(--color-tx-effect)",
  filter: "var(--color-tx-filter)",
  energy: "var(--color-tx-energy)",
  cut: "var(--color-tx-cut)",
  // Unmapped Slate. The fallback below used to borrow `blend`, so a technique
  // with no spec rendered as Blend Cyan and two different things shared one
  // legend entry — the Legend Rule's exact failure mode.
  unmapped: "var(--color-tx-default)",
};

/**
 * Each family's name, as the legend and the inspector print it.
 *
 * Typed against the union so a sixth family cannot ship without a word: the
 * label is the greyscale-survivable third of the encoding, and a family the
 * legend cannot name is a hue the DJ has to guess at.
 */
export const TECHNIQUE_FAMILY_LABEL: Readonly<Record<TechniqueFamily, string>> = {
  blend: "Blend",
  effect: "Effect",
  filter: "Filter",
  energy: "Energy",
  cut: "Cut",
  unmapped: "Unmapped",
};

export function techniqueSpec(id: string): TechniqueSpec {
  return TECHNIQUES[id] ?? { id, label: id, family: "unmapped", dash: null };
}

export interface WorkspaceTransition extends TransitionInput {
  readonly id: string;
  readonly sourceTrackId: string;
  readonly targetTrackId: string;
  readonly technique: string;
  /**
   * The deterministic score for this pairing, 0–1, or null when none is
   * stored. Live transitions carry the API's `score`, which is null until a
   * scoring pass has run over the pair.
   */
  readonly confidence: number | null;
  /** Mix length, in bars — the unit DJs actually plan in. Null until chosen. */
  readonly bars: number | null;
  readonly mixOutCueId: string | null;
  readonly mixInCueId: string | null;
  readonly notes: string;
  readonly origin: "manual" | "ai";
  readonly provenance: Provenance;
  readonly warnings: readonly string[];
  readonly fx: readonly string[];
}

export interface WorkspaceGraphNode {
  readonly id: string;
  readonly trackId: string;
  readonly x: number;
  readonly y: number;
}

/**
 * One occurrence of a track in a set.
 *
 * Carries its own id because that is what remove and reorder address. A set
 * may play the same track twice (§10.4 calls these occurrences), so a track id
 * alone does not identify a position.
 */
export interface WorkspaceSetItem {
  readonly id: string;
  readonly trackId: string;
  /**
   * The item's own note, as the API stores it. Carried rather than dropped
   * because item ids do not survive a remove and restore, so undoing a removal
   * has to put the note back from a snapshot or silently destroy it.
   */
  readonly notes: string | null;
  /**
   * Where the set brings the song in and takes it out, in seconds from the
   * start of its audio (ADR-0018). Null or absent is that end of the song.
   * The clock works out what they come to: see `playedStretch`.
   */
  readonly inSeconds?: number | null;
  readonly outSeconds?: number | null;
}

export interface WorkspaceSet {
  readonly id: string;
  readonly name: string;
  /** Ordered. Adjacent pairs are looked up against `transitions`. */
  readonly items: readonly WorkspaceSetItem[];
  /**
   * The set's working tempo and key — what the top navigation reads out.
   *
   * Declared, not averaged. A set is *planned around* a tempo; averaging the
   * members would drift every time one is swapped, and averaging positions on
   * the Camelot wheel is meaningless (12A and 1A average to 6.5A, which is
   * across the wheel from both). Null when the plan has not stated one.
   */
  readonly targetBpm: number | null;
  readonly targetKey: string | null;
}

/** The set's running order as track ids, for adjacency lookups. */
export function setTrackIds(set: WorkspaceSet): string[] {
  return set.items.map((item) => item.trackId);
}

/* ------------------------------------------------------------- generators -- */

function hash(seed: string): number {
  let value = 0;
  for (let i = 0; i < seed.length; i += 1) {
    value = (value * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return value;
}

/** Mulberry32 — small, fast, deterministic. */
function rng(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Whether a waveform should be drawn dimmed.
 *
 * One predicate, because three surfaces had three answers: the graph node and
 * the timeline card asked `source !== "local"`, the library row asked
 * `source === "missing"`, and the inspector's detail waveform hardcoded false.
 * That was survivable while every waveform was one flat violet; once the fill
 * started carrying the energy ramp it became a visible contradiction — the same
 * streaming track painting a bright energy hue in the library and a dim one on
 * the canvas, side by side on a wide layout, against DESIGN.md's commitment
 * that a track reads identically on all four surfaces.
 *
 * "No local file" is the reading, not "not read yet": a track with a file is on
 * its way to a real shape, and dimming it meanwhile would make a library flash
 * from dim to bright as it is worked through. A null source is "no file
 * record", which is not a file either.
 */
export function peaksAreInvented(source: TrackSource | null): boolean {
  return source !== "local";
}

/**
 * Accessible name for a waveform, stating what it is.
 *
 * The word for a made-up shape is "placeholder" — not "preview", "approximate"
 * or "sample", each of which claims a relationship to real audio that does not
 * exist. A shape read from the file is simply a waveform.
 */
export function waveformLabel(status: WaveformState["status"], cueCount: number): string {
  const what =
    status === "ready"
      ? "Waveform"
      : status === "reading"
        ? "Placeholder waveform while the file is read"
        : "Placeholder waveform";
  if (cueCount === 0) return `${what}. No cue markers.`;
  return `${what}, ${cueCount} cue marker${cueCount === 1 ? "" : "s"}.`;
}

const FAILURE_NOTE: Readonly<Record<WaveformFailure, string>> = {
  missing: "Placeholder shape. This track's file is not on this computer right now.",
  unreadable: "Placeholder shape. This browser could not read this track's file.",
  "too-long": `Placeholder shape. FlowGraph reads files of up to ${LONGEST_MINUTES} minutes and ${LARGEST_BYTES / 1024 / 1024} MB, and this one is over that.`,
  unreachable: "Placeholder shape. The server could not send this track's file.",
};

/**
 * The same in a sentence, for beneath the detail waveform, with the reason
 * where the shape is made up. The large graphic is the one that would be taken
 * for the song.
 */
export function waveformNote(
  track: Pick<WorkspaceTrack, "source" | "isDemo">,
  state: WaveformState,
): string {
  if (track.isDemo) return "Placeholder shape. A demo track has no audio file to read.";
  if (track.source === "missing") return "Placeholder shape. This track's file is missing.";
  if (track.source === "streaming") {
    return "Placeholder shape. This track is streamed, so there is no file here to read.";
  }
  if (track.source === null) return "Placeholder shape. This track has no audio file.";
  switch (state.status) {
    case "ready":
      return "Read from this track's file.";
    case "reading":
      return "Placeholder shape while FlowGraph reads this track's file.";
    case "unread":
      return "Placeholder shape. This track's file is waiting to be read.";
    case "failed":
      return FAILURE_NOTE[state.reason];
  }
}

/**
 * Placeholder peaks, 0–1, for a track whose file has not been read.
 *
 * Shaped like a DJ track rather than noise — quiet intro, build, sustained
 * body, outro — so the shape reads as music instead of static. It is still a
 * shape and not a measurement, and `waveformNote` says so.
 */
export function waveformPeaks(trackId: string, samples = 64): number[] {
  const random = rng(hash(trackId));
  return Array.from({ length: samples }, (_, index) => {
    const progress = index / Math.max(1, samples - 1);
    const envelope =
      progress < 0.12
        ? progress / 0.12
        : progress > 0.86
          ? Math.max(0.15, (1 - progress) / 0.14)
          : 0.75 + Math.sin(progress * Math.PI * 3) * 0.2;
    return Math.min(1, Math.max(0.06, envelope * (0.55 + random() * 0.55)));
  });
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null) return "—";
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  // A set runs past an hour; "78:12" is not a duration anyone reads correctly.
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}`
    : `${minutes}:${String(secs).padStart(2, "0")}`;
}

/**
 * One neutral ink for every marker, not a palette.
 *
 * The five colours this used to carry were `ok`, `warn`, `energy-5`,
 * `tx-blend` and `energy` written as raw hex — five legend entries spent on
 * decoration, and the only hex literals left in the interface. Every hue in
 * the theme is already an entry in some legend, so there is no free colour to
 * spend here; the marker's *number* is what distinguishes it, and the number
 * is already the accessible name.
 */
export const CUE_MARK_COLOR = "var(--color-ink-muted)";

/** Structural positions, generated — not names read from a marker. */
const CUE_LABELS = ["Intro", "Breakdown", "Drop", "Outro"] as const;

/**
 * Placeholder hot cues, for the demo snapshot only.
 *
 * Nothing here has been read from a Serato tag — a demo track is not a file —
 * so every marker is `status: "placeholder"` and the surfaces that render one
 * say so. A library track's real cues are read by the import and fetched with
 * `getTrackAnalysis`. Labelling these "Imported" is the
 * failure Principle 4 exists to prevent: it asserts a Serato origin for
 * `hash(trackId)`.
 *
 * The disclosure is necessary and it is not sufficient. On the demo snapshot
 * these four markers are the point — there is no other way to show what the
 * cue list will look like. On a track imported from the user's library they
 * are four cue points the DJ never set, occupying the place their real ones
 * will occupy, and no label makes that the right thing to draw.
 */
export function hotCuesFor(track: WorkspaceTrack): HotCue[] {
  // The generator only speaks for the demo. A real library record gets an
  // empty list and the inspector says why.
  if (!track.isDemo) return [];
  // Cue positions are fractions of the running time. Without a duration
  // there is nothing to take a fraction of, so the honest answer is none
  // rather than four cues at second zero.
  if (track.durationSeconds === null) return [];
  const duration = track.durationSeconds;
  const random = rng(hash(`${track.id}-cues`));
  return CUE_LABELS.map((label, index) => ({
    id: `${track.id}-cue-${index}`,
    index: index + 1,
    seconds: Math.round(duration * (0.06 + index * 0.27 + random() * 0.03)),
    label,
    color: CUE_MARK_COLOR,
    status: "placeholder",
  }));
}

/**
 * Placeholder stem levels, for the demo snapshot only.
 *
 * Stem separation is out of MVP scope, and nothing has analysed this audio.
 * `available` carries the one real fact — whether the track claims stems at
 * all — and the levels are a shape for the controls to sit on.
 *
 * Gated for the same reason as `hotCuesFor`: twenty disabled controls over
 * invented levels tell a DJ something about their own track that is not true.
 * `track.hasStems` survives the gate and is rendered on its own, so the
 * section still states the fact the library actually holds.
 */
export function stemsFor(track: WorkspaceTrack): Stem[] {
  if (!track.isDemo) return [];
  const random = rng(hash(`${track.id}-stems`));
  return ["Vocal", "Drums", "Bass", "Melody"].map((name) => ({
    name,
    level: Math.round((0.55 + random() * 0.4) * 100) / 100,
    available: track.hasStems,
  }));
}

/**
 * A cue id resolved against the track that should hold it.
 *
 * Four states, not two. The caller previously collapsed "never bound" and
 * "bound to a marker that is gone" into `null` and rendered both as an amber
 * warning — so every freshly drawn transition, which starts with both cue ids
 * null, opened with two warnings against work the DJ had just done. A track
 * with no cue list at all is a third case again: nothing is broken, there is
 * simply nothing to bind to.
 */
export type CueBinding =
  | { readonly state: "unbound" }
  | { readonly state: "bound"; readonly cue: HotCue }
  | { readonly state: "dangling"; readonly cueId: string }
  | { readonly state: "unavailable"; readonly cueId: string };

export function resolveCue(track: WorkspaceTrack, cueId: string | null): CueBinding {
  if (cueId === null) return { state: "unbound" };
  const cues = hotCuesFor(track);
  if (cues.length === 0) return { state: "unavailable", cueId };
  const cue = cues.find((entry) => entry.id === cueId);
  return cue === undefined ? { state: "dangling", cueId } : { state: "bound", cue };
}

/**
 * Bar counts — one predicate, and one place that words them.
 *
 * Unset arrives three ways: `null` from the API, `undefined`, and `NaN` from
 * the demo snapshot's explicit unset marker. The guard was hand-copied in four
 * places in two different shapes, and one of them interpolated the null
 * straight into an accessible name.
 */
export function isUnsetBars(bars: number | null | undefined): boolean {
  return bars === null || bars === undefined || Number.isNaN(bars);
}

/** "16 bars", and "1 bar". */
export function barCount(bars: number): string {
  return `${bars} bar${bars === 1 ? "" : "s"}`;
}

/** Accessible-name shape: omit the clause rather than voice the absence. */
export function barsClause(bars: number | null | undefined): string {
  return isUnsetBars(bars) ? "" : `, ${barCount(bars!)}`;
}

/** Visible shape: absence is an em dash, never a zero. */
export function barsText(bars: number | null | undefined): string {
  return isUnsetBars(bars) ? "— bars" : barCount(bars!);
}

/* ------------------------------------------------------------ the dataset -- */

interface Seed {
  id: string;
  title: string;
  artist: string;
  bpm: number;
  keySignature: string;
  energy: number;
  genre: string;
  year: number;
  duration: number;
  source: TrackSource;
  hasStems: boolean;
  comment: string;
  tags: string[];
}

/**
 * The eight tracks the graph is built from (§6).
 *
 * BPM and key are chosen so the authored paths survive the domain's own
 * `harmonicRelation`, which is what the inspector scores against: the main
 * path walks 6A → 7A → 8A → 9A → 9A → 10A, one step round the Camelot wheel
 * at a time. The deep branch sits at 7A beside Afterglow and rejoins at
 * Innerbloom's 8A. Only the peak branch through Opus (9A → 11A) is a distant
 * move, and it is the one transition that carries a key warning.
 */
const FEATURED: Seed[] = [
  {
    id: "trk-awake",
    title: "Awake",
    artist: "Solomun",
    bpm: 124,
    keySignature: "6A",
    energy: 2,
    genre: "Melodic House",
    year: 2019,
    duration: 508,
    source: "local",
    hasStems: true,
    comment: "Long intro — easy first mix. Hold the low end back until the kick lands.",
    tags: ["opener", "warmup"],
  },
  {
    id: "trk-afterglow",
    title: "Afterglow",
    artist: "Lane 8",
    bpm: 123,
    keySignature: "7A",
    energy: 3,
    genre: "Progressive House",
    year: 2021,
    duration: 462,
    source: "local",
    hasStems: true,
    comment: "Vocal sits high; duck the mids going in.",
    tags: ["vocal", "sunset"],
  },
  {
    id: "trk-innerbloom",
    title: "Innerbloom",
    artist: "RÜFÜS DU SOL",
    bpm: 122,
    keySignature: "8A",
    energy: 3,
    genre: "Melodic House",
    year: 2016,
    duration: 587,
    source: "local",
    hasStems: true,
    comment: "The centrepiece. Nine minutes — do not rush the exit.",
    tags: ["peak", "vocal", "signature"],
  },
  {
    id: "trk-night-drive",
    title: "Night Drive",
    artist: "Kölsch",
    bpm: 124,
    keySignature: "9A",
    energy: 4,
    genre: "Techno",
    year: 2018,
    duration: 441,
    source: "local",
    hasStems: false,
    comment: "Drives hard from the first bar. Good pivot into the back half.",
    tags: ["driving"],
  },
  {
    id: "trk-glue",
    title: "Glue",
    artist: "Bicep",
    bpm: 124,
    keySignature: "9A",
    energy: 4,
    genre: "Breakbeat",
    year: 2017,
    duration: 398,
    source: "local",
    hasStems: true,
    comment: "Breaks under a house set — the switch always lands.",
    tags: ["breaks", "peak"],
  },
  {
    id: "trk-losing-it",
    title: "Losing It",
    artist: "FISHER",
    bpm: 126,
    keySignature: "10A",
    energy: 5,
    genre: "Tech House",
    year: 2018,
    duration: 372,
    source: "local",
    hasStems: false,
    comment: "Closer. Everyone knows it — do not overplay the intro.",
    tags: ["closer", "peak"],
  },
  {
    id: "trk-the-less-i-know",
    title: "The Less I Know",
    artist: "TINLICKER",
    bpm: 121,
    keySignature: "7A",
    energy: 2,
    genre: "Melodic House",
    year: 2020,
    duration: 431,
    source: "streaming",
    hasStems: false,
    comment: "Deeper alternative if the room is not ready to lift yet.",
    tags: ["deep", "alternate"],
  },
  {
    id: "trk-opus",
    title: "Opus",
    artist: "Eric Prydz",
    bpm: 127,
    keySignature: "11A",
    energy: 5,
    genre: "Progressive House",
    year: 2015,
    duration: 546,
    source: "missing",
    hasStems: false,
    comment: "Peak-energy branch. File is not on this machine.",
    tags: ["peak", "alternate", "classic"],
  },
];

const FILLER_ARTISTS = [
  "Ben Böhmer",
  "Yotto",
  "Nora En Pure",
  "Jan Blomqvist",
  "Tale Of Us",
  "Adriatique",
  "Massano",
  "Anyma",
  "Mind Against",
  "Agents Of Time",
  "Stephan Bodzin",
  "Rodriguez Jr.",
];

const FILLER_TITLES = [
  "Beyond Beliefs",
  "Radiate",
  "Tempted",
  "Drifting",
  "Paralyzed",
  "Distant Shores",
  "Nightfall",
  "Slow Burn",
  "Undertow",
  "Static Bloom",
  "Hollow Coast",
  "Reverie",
  "Northbound",
  "Long Shadow",
  "Halcyon",
  "Weightless",
];

const GENRES = [
  "Melodic House",
  "Progressive House",
  "Afro House",
  "Deep House",
  "Techno",
  "Organic House",
  "Tech House",
];

/** §5 shows "126 tracks"; the eight featured plus generated filler. */
const TOTAL_TRACKS = 126;

function buildTrack(seed: Seed): WorkspaceTrack {
  return {
    id: seed.id,
    title: seed.title,
    artist: seed.artist,
    bpm: seed.bpm,
    keySignature: seed.keySignature,
    album: null,
    energy: seed.energy,
    genre: seed.genre,
    year: seed.year,
    durationSeconds: seed.duration,
    rating: 3 + (hash(`${seed.id}-rating`) % 3),
    comment: seed.comment,
    tags: seed.tags,
    source: seed.source,
    hasStems: seed.hasStems,
    isDemo: true,
    addedAt: null,
    provenance: {
      // A believable mixture: the DJ typed the comment, Serato holds the
      // library metadata, the analyser derived tempo and key.
      bpm: "analysis",
      keySignature: "analysis",
      genre: "serato",
      year: "spotify",
      energy: "ai",
      comment: "manual",
      rating: "manual",
      tags: "manual",
    },
  };
}

function buildFiller(index: number): WorkspaceTrack {
  const id = `trk-fill-${index}`;
  const random = rng(hash(id));
  const bpm = 118 + Math.floor(random() * 12);
  const keyNumber = 1 + Math.floor(random() * 12);
  const mode = random() > 0.35 ? "A" : "B";
  const energy = 1 + Math.floor(random() * 5);
  const local = random() > 0.28;

  return {
    id,
    title: FILLER_TITLES[index % FILLER_TITLES.length]!,
    artist: FILLER_ARTISTS[(index * 7) % FILLER_ARTISTS.length]!,
    bpm,
    keySignature: `${keyNumber}${mode}`,
    album: null,
    energy,
    genre: GENRES[index % GENRES.length]!,
    year: 2014 + Math.floor(random() * 12),
    durationSeconds: 330 + Math.floor(random() * 200),
    rating: 2 + Math.floor(random() * 4),
    comment: "",
    tags: [],
    source: local ? "local" : "streaming",
    hasStems: random() > 0.7,
    isDemo: true,
    addedAt: null,
    provenance: {
      bpm: "analysis",
      keySignature: "analysis",
      genre: "serato",
      year: "serato",
      energy: "ai",
    },
  };
}

export const TRACKS: readonly WorkspaceTrack[] = [
  ...FEATURED.map(buildTrack),
  ...Array.from({ length: TOTAL_TRACKS - FEATURED.length }, (_, index) => buildFiller(index)),
];

/**
 * Node positions.
 *
 * Hand-placed, not auto-laid-out. §6 asks for an intentional cluster with
 * visible alternative routes — a force layout or a grid would produce exactly
 * the evenly-distributed diagram it warns against. The main path runs left to
 * right along the middle; the two branches bow above and below it.
 */
export const NODES: readonly WorkspaceGraphNode[] = [
  { id: "node-awake", trackId: "trk-awake", x: 0, y: 120 },
  { id: "node-afterglow", trackId: "trk-afterglow", x: 230, y: 0 },
  { id: "node-the-less-i-know", trackId: "trk-the-less-i-know", x: 120, y: 350 },
  { id: "node-innerbloom", trackId: "trk-innerbloom", x: 430, y: 130 },
  { id: "node-night-drive", trackId: "trk-night-drive", x: 400, y: 330 },
  { id: "node-opus", trackId: "trk-opus", x: 700, y: -20 },
  { id: "node-glue", trackId: "trk-glue", x: 650, y: 360 },
  { id: "node-losing-it", trackId: "trk-losing-it", x: 720, y: 170 },
];

/**
 * Authored transitions.
 *
 * Five form the active set path; four are alternatives. Afterglow and Night
 * Drive are the two branch points §6 requires, and both branches rejoin — the
 * deep route through The Less I Know rejoins at Innerbloom, the peak route
 * through Opus rejoins at Losing It.
 *
 * Each `confidence` is the `scoreTransition` overall for its pair, rounded to
 * two places, and each `warnings` entry states something the tracks' own BPM,
 * key, energy, and source actually support. The inspector recomputes the score
 * live from the tracks, so authored metadata that disagrees with the domain
 * shows up on screen as the transition contradicting itself.
 */
export const TRANSITIONS: readonly WorkspaceTransition[] = [
  {
    id: "tx-awake-afterglow",
    sourceTrackId: "trk-awake",
    targetTrackId: "trk-afterglow",
    technique: "long-blend",
    confidence: 0.81,
    bars: 32,
    mixOutCueId: "trk-awake-cue-3",
    mixInCueId: "trk-afterglow-cue-0",
    // 6A → 7A is adjacent, not identical — the old note claimed "the same
    // pocket", which the wheel does not support.
    notes: "Ride the blend long — 6A into 7A is one step round the wheel.",
    origin: "manual",
    provenance: "manual",
    warnings: [],
    fx: ["High-pass out", "Low-pass in"],
  },
  {
    id: "tx-afterglow-innerbloom",
    sourceTrackId: "trk-afterglow",
    targetTrackId: "trk-innerbloom",
    technique: "filter-sweep",
    confidence: 0.86,
    bars: 16,
    mixOutCueId: "trk-afterglow-cue-3",
    mixInCueId: "trk-innerbloom-cue-0",
    notes: "Sweep the filter across the breakdown, drop on the one.",
    origin: "manual",
    provenance: "manual",
    warnings: [],
    fx: ["Filter sweep"],
  },
  {
    id: "tx-innerbloom-night-drive",
    sourceTrackId: "trk-innerbloom",
    targetTrackId: "trk-night-drive",
    technique: "echo-out",
    confidence: 0.79,
    bars: 8,
    mixOutCueId: "trk-innerbloom-cue-3",
    mixInCueId: "trk-night-drive-cue-0",
    notes: "Echo the vocal tail out; Night Drive starts hard so keep it short.",
    origin: "manual",
    provenance: "manual",
    warnings: ["Energy jump of 1 step"],
    fx: ["Echo", "Reverb tail"],
  },
  {
    id: "tx-night-drive-glue",
    sourceTrackId: "trk-night-drive",
    targetTrackId: "trk-glue",
    technique: "loop-build",
    confidence: 0.9,
    bars: 16,
    mixOutCueId: "trk-night-drive-cue-2",
    mixInCueId: "trk-glue-cue-1",
    notes: "Loop the last 4 bars twice, then let the breaks take over.",
    origin: "manual",
    provenance: "manual",
    // Both tracks are 9A at 124 BPM with the same energy — identical key, zero
    // tempo move. There is nothing here to warn about.
    warnings: [],
    fx: ["4-bar loop"],
  },
  {
    id: "tx-glue-losing-it",
    sourceTrackId: "trk-glue",
    targetTrackId: "trk-losing-it",
    technique: "genre-flip",
    confidence: 0.82,
    bars: 8,
    mixOutCueId: "trk-glue-cue-3",
    mixInCueId: "trk-losing-it-cue-2",
    notes: "Breaks into tech house — cut on the drop, do not blend.",
    origin: "manual",
    provenance: "manual",
    warnings: ["+2 BPM", "Energy jump of 1 step"],
    fx: [],
  },

  /* Alternatives ------------------------------------------------------- */
  {
    id: "tx-afterglow-the-less-i-know",
    sourceTrackId: "trk-afterglow",
    targetTrackId: "trk-the-less-i-know",
    technique: "reverb-tail",
    confidence: 0.83,
    bars: 32,
    // 7A → 7A at −2 BPM: identical key, well inside pitch tolerance.
    mixOutCueId: "trk-afterglow-cue-1",
    mixInCueId: "trk-the-less-i-know-cue-0",
    notes: "Keep it deep — use this if the floor has not filled yet.",
    origin: "manual",
    provenance: "manual",
    warnings: [],
    fx: ["Reverb tail"],
  },
  {
    id: "tx-the-less-i-know-innerbloom",
    sourceTrackId: "trk-the-less-i-know",
    targetTrackId: "trk-innerbloom",
    technique: "long-blend",
    confidence: 0.81,
    bars: 32,
    mixOutCueId: "trk-the-less-i-know-cue-3",
    mixInCueId: "trk-innerbloom-cue-0",
    // 7A → 8A is adjacent; the old note claimed "same key", which it is not.
    notes: "Rejoins the main path. 7A into 8A, so blend as long as you like.",
    origin: "manual",
    provenance: "manual",
    warnings: [],
    fx: [],
  },
  {
    id: "tx-night-drive-opus",
    sourceTrackId: "trk-night-drive",
    targetTrackId: "trk-opus",
    technique: "backspin",
    confidence: 0.56,
    bars: 4,
    mixOutCueId: "trk-night-drive-cue-3",
    mixInCueId: "trk-opus-cue-2",
    notes: "Hard cut into the peak route. Risky — only if the room is with you.",
    origin: "ai",
    provenance: "ai",
    // The one genuinely distant move in the file: 9A → 11A is two steps, which
    // `harmonicRelation` classifies as `distant`. The warning names the real
    // keys so it stays checkable against the tracks.
    warnings: ["Local file missing", "+3 BPM", "9A → 11A is a distant key"],
    fx: [],
  },
  {
    id: "tx-opus-losing-it",
    sourceTrackId: "trk-opus",
    targetTrackId: "trk-losing-it",
    technique: "filter-sweep",
    confidence: 0.86,
    bars: 16,
    mixOutCueId: "trk-opus-cue-3",
    mixInCueId: "trk-losing-it-cue-0",
    notes: "Rejoins the closer from the peak branch.",
    origin: "ai",
    provenance: "ai",
    // 11A → 10A at −1 BPM scores well; the only real problem is the file, which
    // scoring cannot see.
    warnings: ["Local file missing"],
    fx: ["Filter sweep"],
  },
];

/** The active set — six tracks, §4 and §12. */
export const ACTIVE_SET: WorkspaceSet = {
  id: "set-sunset-rooftop",
  name: "Sunset Rooftop Set",
  items: [
    "trk-awake",
    "trk-afterglow",
    "trk-innerbloom",
    "trk-night-drive",
    "trk-glue",
    "trk-losing-it",
  ].map((trackId) => ({ id: `item-${trackId}`, trackId, notes: null })),
  targetBpm: 124,
  targetKey: "8A",
};

/* --------------------------------------------------------------- derived -- */

/** Transition ids that lie on the active set path, in set order. */
export function activeSetTransitionIds(
  set: WorkspaceSet,
  transitions: readonly WorkspaceTransition[],
): string[] {
  const ids: string[] = [];
  const order = setTrackIds(set);
  for (let i = 0; i < order.length - 1; i += 1) {
    const from = order[i];
    const to = order[i + 1];
    const match = transitions.find(
      (tx) => tx.sourceTrackId === from && tx.targetTrackId === to,
    );
    if (match) ids.push(match.id);
  }
  return ids;
}

/**
 * The transition between two adjacent set tracks, or null.
 *
 * Null is a real state the timeline renders as "add transition" (§12) — a
 * reordered set can put two tracks side by side that were never linked.
 */
export function transitionBetween(
  transitions: readonly WorkspaceTransition[],
  fromTrackId: string,
  toTrackId: string,
): WorkspaceTransition | null {
  return (
    transitions.find(
      (tx) => tx.sourceTrackId === fromTrackId && tx.targetTrackId === toTrackId,
    ) ?? null
  );
}

/**
 * BPM delta across a transition, in whole BPM.
 *
 * Takes the two tracks rather than a transition id and an index to resolve it
 * against. It previously did the lookup itself, through a module-level map of
 * the demo snapshot — which meant it silently answered for the wrong workspace
 * as soon as one held live tracks. Every caller already has both endpoints.
 */
export function bpmDelta(
  from: WorkspaceTrack,
  to: WorkspaceTrack,
): number | null {
  if (from.bpm == null || to.bpm == null) return null;
  return Math.round((to.bpm - from.bpm) * 10) / 10;
}
