import { useMemo, useRef, useState, type JSX, type ReactNode } from "react";
import { Button, Group } from "react-aria-components";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Maximize2, Repeat, Star } from "lucide-react";
import { rankCandidates, type HarmonicRelation, type TransitionScore } from "@flowgraph/domain";
import { Artwork, Bpm, CamelotKey, SourceDot, Truncate, cx } from "../primitives.js";
import {
  CueStatusPill,
  DetailWaveform,
  EnergyRating,
  Field,
  IconButton,
  LevelSlider,
  MiniToggle,
  Pill,
  Section,
  SpotifyMark,
  StarRating,
  type WaveformCue,
} from "../ui.js";
import { usePlanSounds } from "../timeline/use-plan-sounds.js";
import { spotifyNote } from "../../lib/track-source.js";
import {
  CUE_MARK_COLOR,
  formatDuration,
  hotCuesFor,
  stemsFor,
  waveformNote,
  byHandClause,
  type HotCue,
  type WorkspaceTrack,
  type Provenance,
  type TrackSource,
} from "../../lib/workspace-data.js";
import {
  getTrackAnalysis,
  trackAnalysisQueryKey,
  type TrackAnalysis,
  type TrackCue,
} from "../../lib/track-analysis-api.js";
import {
  beatGridSummary,
  cueBeatLabel,
  cueSectionMessage,
  formatCueTime,
  inkOn,
} from "../../lib/track-analysis.js";
import { useWaveformState } from "../../lib/waveform-hook.js";
import { selectedSetItem, useWorkspace } from "../../state/workspace.js";
import { ByHand } from "../tempo/by-hand.js";
import { openSetTempoFrom, useSetTempo } from "../tempo/set-tempo.js";
import { ClipSection } from "./clip-section.js";

/**
 * Track inspector — §9.
 *
 * The densest surface in the app: a pinned identity header, the waveform, and
 * four collapsible sections. The caller owns the surrounding `Panel` and the
 * track/transition switch; this is only the scroll container.
 *
 * Almost everything here reads. There is no endpoint that writes track
 * metadata back to the library — Principle 3 makes that a write FlowGraph has
 * not earned — so rating, favourite, comment, markers and stems are rendered
 * as values with their origin, not as controls. The hot cues of a library
 * track are the ones Serato stored in the file; the import reads them and
 * this lists them. They were controls backed by
 * local state, which meant every edit was discarded the moment the selection
 * changed, with no message and a "Manual" provenance pill sitting beside it.
 *
 * Energy is the exception, and the reason is in that paragraph: it is not
 * library metadata. Serato has no such field, so there is nothing to write
 * back to and nothing a re-import could overwrite. It is the DJ's own rating,
 * stored by FlowGraph, and its control is a real one.
 *
 * Tempo, key and first beat are set in a dialog of their own, which this opens.
 * FlowGraph keeps them beside what an import says, and an import cannot take
 * them away (ADR-0019).
 */

/* ---------------------------------------------------------------- labels -- */

/**
 * Why none of the five metadata controls below can be operated.
 *
 * One string rather than five paraphrases: it is the same fact everywhere, and
 * it reaches the accessible name of every control it applies to.
 */
export const NOT_STORED_REASON =
  "Not stored yet — FlowGraph cannot write track metadata to your library.";

const SMALL_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-1.5 py-0.5 text-label transition-colors";

/** Every stem control is disabled, so nothing can reach this. */
const NO_OP = () => {};

/**
 * The demo snapshot's cue line. Its tracks are not files, so no import can
 * replace these markers; a library track never shows this sentence.
 */
const CUES_ARE_PLACEHOLDER =
  "Placeholder markers, generated from the track id. A demo track has no file to read Serato markers from.";
const CUES_LOADING = "Loading this track's markers…";
const CUES_FAILED = "Could not load this track's markers.";
const STEMS_ARE_PLACEHOLDER =
  "Placeholder stem levels, generated from the track id. Stem separation needs a local file and an analysis pass.";

/**
 * Whether the track claims separated stems — the one real fact this section
 * has.
 *
 * `Stem.available` is derived from `track.hasStems`, and making the section
 * read-only dropped the line that rendered it, so the interface stopped saying
 * whether a track claims stems at all while the graph node kept showing its
 * Layers badge for the same track. Two surfaces, one fact, disagreeing.
 * Principle 4 is about surfacing what is known, not only about disclaiming
 * what is not.
 */
const STEMS_CLAIMED = "This track claims separated stems.";
const STEMS_NOT_CLAIMED = "This track claims no separated stems.";

/**
 * Why the stem controls cannot be operated.
 *
 * Not `NOT_STORED_REASON`: Solo and Mute are playback, not a metadata write,
 * so telling a screen-reader user that FlowGraph "cannot write track metadata
 * to your library" gives them a different — and wrong — answer from the one
 * the visible prose above the list gives a sighted user.
 */
const STEMS_UNAVAILABLE_REASON =
  "Stem separation needs a local file and an analysis pass; FlowGraph has not run one.";

const PROVENANCE_LABEL: Readonly<Record<Provenance, string>> = {
  manual: "Set by hand",
  serato: "Serato",
  analysis: "Analysis",
  spotify: "Spotify",
  ai: "AI",
};

/**
 * Manual is toned differently from the rest because it behaves differently:
 * §9 makes hand-entered values authoritative, so re-analysis and re-import
 * must leave them alone. Every other origin is overwritable.
 */
const PROVENANCE_TITLE: Readonly<Record<Provenance, string>> = {
  manual: "Entered by hand. Re-analysis and re-import will not overwrite this value.",
  serato: "Read from the Serato library. A manual edit takes precedence over it.",
  analysis: "Derived from the audio. A manual edit takes precedence over it.",
  spotify: "From the Spotify catalogue. A manual edit takes precedence over it.",
  ai: "Estimated by the model. A manual edit takes precedence over it.",
};

const SOURCE_SHORT: Readonly<Record<TrackSource, string>> = {
  local: "Local",
  streaming: "Streaming",
  missing: "File missing",
};

/** Matches the vocabulary `@flowgraph/domain` scores with. */
const RELATION_LABEL: Readonly<Record<HarmonicRelation, string>> = {
  identical: "Same key",
  adjacent: "Adjacent",
  relative: "Relative",
  diagonal: "Diagonal",
  "energy-boost": "Energy boost",
  distant: "Distant",
};

/**
 * Match strength band.
 *
 * Decoration only — the percentage beside the bar carries the value and the
 * bar's *length* carries the comparison, so neither depends on hue (§17).
 */
function confidenceBand(score: number): { readonly text: string; readonly fill: string } {
  if (score >= 0.8) return { text: "text-ok", fill: "var(--color-ok)" };
  if (score >= 0.55) return { text: "text-warn", fill: "var(--color-warn)" };
  return { text: "text-ink-muted", fill: "var(--color-ink-muted)" };
}

function ProvenanceMark({ source }: { source: Provenance | undefined }) {
  if (source === undefined) return null;
  return (
    <Pill tone={source === "manual" ? "accent" : "neutral"} title={PROVENANCE_TITLE[source]}>
      {PROVENANCE_LABEL[source]}
    </Pill>
  );
}

/* ------------------------------------------------------------------ shell -- */

export function TrackInspector({ track }: { track: WorkspaceTrack }): JSX.Element {
  // The playhead and the suggestion window are both positions inside *this*
  // track, so they are keyed by id: carrying a scroll offset or a 4:12
  // playhead across a selection change would point at the wrong record.
  // Keying here rather than at the call site means it holds however the caller
  // chooses to render us.
  return <InspectorBody key={track.id} track={track} />;
}

/* ------------------------------------------------------ suggestion window -- */

interface SuggestionRow {
  track: WorkspaceTrack;
  score: TransitionScore;
}

const COLLAPSED_SUGGESTIONS = 5;

/**
 * "View All" ranks the whole library, and a real library is a thousand tracks.
 * Rendering that into a side panel is a thousand nodes the panel never shows,
 * so the expanded list windows in the same shape the library does: a spacer
 * sized to the full list, a translated slice, and a scroll offset.
 *
 * Row heights vary with warning count rather than being uniform, so the window
 * runs off a table of cumulative tops instead of a multiply. Heights are
 * derived from the data, never measured — the warning lines are clamped to one
 * line each, which is what makes the arithmetic exact. The collapsed top five
 * render in normal flow and let their warnings wrap in full.
 */
const SUGGESTION_OVERSCAN = 5;
/** The list's own scroll window. Explicit: an auto-height one inside the inspector's scroller collapses to nothing. */
const SUGGESTION_VIEWPORT = 320;
/** Title line, metric line, and the row's padding, at desk density. */
const SUGGESTION_ROW = 46;
const SUGGESTION_WARNING_ROW = 13;

function suggestionHeight(warnings: number): number {
  return SUGGESTION_ROW + warnings * SUGGESTION_WARNING_ROW;
}

/** The row containing `y`, by binary search over cumulative tops. */
function rowAt(tops: readonly number[], y: number): number {
  let low = 0;
  let high = tops.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (tops[mid]! <= y) low = mid;
    else high = mid - 1;
  }
  return Math.max(0, low);
}

function SuggestionItem({
  candidate,
  score,
  position,
  setSize,
  height,
}: {
  candidate: WorkspaceTrack;
  score: TransitionScore;
  position?: number;
  setSize?: number;
  /** Fixed height, in px, when the list is windowed; omitted in normal flow. */
  height?: number;
}) {
  const percent = Math.round(score.overall * 100);
  const band = confidenceBand(score.overall);
  const windowed = height !== undefined;

  return (
    <li
      className={cx("hover:bg-surface-raised rounded-md px-1 py-1", windowed && "overflow-hidden")}
      {...(height !== undefined ? { style: { height } } : {})}
      {...(position !== undefined ? { "aria-posinset": position } : {})}
      {...(setSize !== undefined ? { "aria-setsize": setSize } : {})}
    >
      <div className="flex items-center gap-2">
        <ArrowRight size={12} className="text-ink-subtle shrink-0" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <Truncate className="text-ink text-label">{candidate.title}</Truncate>
          <span className="mt-0.5 flex flex-wrap items-center gap-1">
            <ByHand track={candidate} field="bpm">
              <Bpm value={candidate.bpm} />
            </ByHand>
            <span className="sr-only">{byHandClause(candidate, "bpm")}</span>
            <ByHand track={candidate} field="keySignature">
              <CamelotKey value={candidate.keySignature} />
            </ByHand>
            <span className="sr-only">{byHandClause(candidate, "keySignature")}</span>
            {score.harmonicRelation !== null && (
              <Pill>{RELATION_LABEL[score.harmonicRelation]}</Pill>
            )}
          </span>
        </div>
        {/* Bar length is the scannable comparison, the digits are the value;
            the band colour only reinforces both. */}
        <span
          role="img"
          aria-label={`${percent} percent compatible`}
          className="flex shrink-0 items-center gap-1.5"
        >
          {/* `bg-meter-track`, not a border token. The retone lifted
              `border-strong` to #88889a, which put the trough at 1.30:1 under a
              low-confidence `ink-muted` fill and 1.81 under a high-confidence
              `ok` one — so the bar's *length* stopped being readable and the
              band collapsed to hue plus digits. A trough is a surface. */}
          <span className="bg-meter-track block h-1 w-8 overflow-hidden rounded-full">
            <span
              className="block h-full rounded-full"
              style={{ width: `${percent}%`, background: band.fill }}
            />
          </span>
          <span className={cx("font-mono text-label tabular-nums", band.text)}>{percent}%</span>
        </span>
      </div>

      {/* Text, not a title tooltip: a tooltip is unreachable by keyboard and on
          touch, and the warning is the reason a high score can still be a bad
          idea. Clamped to one line only in the windowed list, where a wrapping
          line would make the row taller than the table says it is; the string
          stays whole in the DOM, so nothing is lost to a screen reader. */}
      {score.warnings.length > 0 && (
        <ul className={cx("text-warn mt-0.5 pl-5 text-meta", windowed && "leading-[13px]")}>
          {score.warnings.map((warning) => (
            <li key={warning} className={cx(windowed && "truncate")}>
              {warning}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------- cues -- */

/**
 * The sentence that opens the section. The gap belongs to the list, not to
 * the sentence: with no list under it the sentence is the whole section, and
 * a trailing margin reads as something that failed to render.
 */
function CueLead({ hasList, children }: { hasList: boolean; children: ReactNode }) {
  return (
    <p className={cx("text-ink-subtle text-label leading-relaxed", hasList && "mb-2")}>
      {children}
    </p>
  );
}

/**
 * The demo snapshot's generated markers.
 *
 * Said before the list, not after it: these are generated from the track id,
 * and read as a DJ's own Serato cues otherwise.
 */
function PlaceholderCues({ cues }: { cues: readonly HotCue[] }) {
  return (
    <>
      <CueLead hasList={cues.length > 0}>{CUES_ARE_PLACEHOLDER}</CueLead>
      {cues.length > 0 && (
        <ul className="flex flex-col gap-1">
          {cues.map((cue, index) => (
            <li key={cue.id} className="flex flex-wrap items-center gap-1.5">
              {/* The chip's colour is one neutral ink for every marker; the
                  number inside it is the identity, so it is repeated for a
                  screen reader rather than left to the fill. */}
              <span className="sr-only">Hot cue {index + 1}: </span>
              <span
                aria-hidden="true"
                className="text-canvas grid size-5 shrink-0 place-items-center rounded-control text-meta font-semibold"
                style={{ background: cue.color }}
              >
                {index + 1}
              </span>
              <span className="text-ink-muted shrink-0 font-mono text-label tabular-nums">
                {formatDuration(cue.seconds)}
              </span>
              <span className="text-ink min-w-0 flex-1 truncate text-label">{cue.label}</span>
              <CueStatusPill status={cue.status} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/**
 * One cue point Serato stored in the file.
 *
 * The chip is the pad: its number is the pad's number on the controller, not
 * the row's place in the list, so a DJ who uses pads 1, 2 and 5 sees 1, 2 and
 * 5. Its colour is the one stored with the cue — the DJ's own data, which is
 * why this and the cue's mark on the Timeline are the only places in the
 * interface a hue comes from outside the theme — and the number over it
 * switches ink to stay legible on any of them.
 * The number is the identity either way; the colour only matches the pad.
 */
function ImportedCueRow({ cue }: { cue: TrackCue }) {
  const pad = cue.slot + 1;
  const beat = cueBeatLabel(cue.musicalPosition);
  const darkInk = cue.color === null || inkOn(cue.color) === "dark";
  return (
    <li className="flex items-center gap-1.5">
      <span className="sr-only">Hot cue {pad}: </span>
      <span
        aria-hidden="true"
        className={cx(
          "grid size-5 shrink-0 place-items-center rounded-control text-meta font-semibold",
          darkInk ? "text-canvas" : "text-ink",
        )}
        style={{ background: cue.color ?? CUE_MARK_COLOR }}
      >
        {pad}
      </span>
      <span className="text-ink-muted shrink-0 font-mono text-label tabular-nums">
        {formatCueTime(cue.positionMs)}
      </span>
      {/* Where it falls in the bar is what a transition is planned against,
          so it shares the line with the name rather than hiding behind it. */}
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 text-label">
        {cue.name && <span className="text-ink min-w-0 truncate">{cue.name}</span>}
        {beat !== null && <span className="text-ink-subtle shrink-0">{beat}</span>}
      </span>
      <CueStatusPill status="imported" />
    </li>
  );
}

/**
 * A library track's cues, in whichever state the read left them.
 *
 * Every state is a sentence, because "no cues" has five different causes and
 * a DJ does something different about each. The beat grid rides on the same
 * line: it is what the bar and beat beside each cue were counted against.
 */
function LibraryCues({
  analysis,
  isError,
  onRetry,
  source,
}: {
  analysis: TrackAnalysis | undefined;
  isError: boolean;
  onRetry: () => void;
  source: TrackSource | null;
}) {
  if (analysis === undefined) {
    if (!isError) return <CueLead hasList={false}>{CUES_LOADING}</CueLead>;
    return (
      <>
        <CueLead hasList>{CUES_FAILED}</CueLead>
        <Button
          onPress={onRetry}
          className="border-border text-ink-muted hover:bg-surface-raised hover:text-ink w-full rounded-md border px-2 py-1.5 text-label"
        >
          Try again
        </Button>
      </>
    );
  }

  const grid =
    analysis.status === "analysed"
      ? (beatGridSummary(analysis.beatGrid) ?? "It has no beat grid.")
      : null;

  return (
    <>
      <CueLead hasList={analysis.cues.length > 0}>
        {cueSectionMessage(analysis, source)}
        {grid !== null && ` ${grid}`}
      </CueLead>
      {analysis.cues.length > 0 && (
        <ul className="flex flex-col gap-1">
          {analysis.cues.map((cue) => (
            <ImportedCueRow key={cue.id} cue={cue} />
          ))}
        </ul>
      )}
    </>
  );
}

/* ------------------------------------------------------------------- body -- */

function InspectorBody({ track }: { track: WorkspaceTrack }) {
  const tracks = useWorkspace((state) => state.tracks);
  const setTrackEnergy = useWorkspace((state) => state.setTrackEnergy);
  const setTempoRef = useRef<HTMLButtonElement | null>(null);
  const waveform = useWaveformState(track.id);
  /** The place in the set this track was picked at, when it was picked in the set. */
  const item = useWorkspace(selectedSetItem);
  // What Play's plan says of it there. Picked anywhere else, the mark says
  // where the song is and no more.
  const sounds = usePlanSounds();
  const spotify = spotifyNote(
    track,
    item !== null && item.trackId === track.id ? (sounds.get(item.id) ?? null) : null,
  );

  const [position, setPosition] = useState(0);
  const [showAllSuggestions, setShowAllSuggestions] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);

  const placeholderCues = useMemo(() => hotCuesFor(track), [track]);
  const stems = useMemo(() => stemsFor(track), [track]);

  /**
   * The beat grid and cue points the Serato import read from this track's
   * file. Asked for per track rather than carried on every library row, and
   * not asked for at all on the demo snapshot, which is not on the server.
   */
  const analysis = useQuery({
    queryKey: trackAnalysisQueryKey(track.id),
    queryFn: () => getTrackAnalysis(track.id),
    enabled: !track.isDemo,
  });
  const importedCues = analysis.data?.cues;

  const waveformCues = useMemo<WaveformCue[]>(() => {
    if (track.isDemo) {
      return placeholderCues.map((cue, index) => ({
        seconds: cue.seconds,
        color: cue.color,
        label: `${index + 1}. ${cue.label}`,
      }));
    }
    // A marker is drawn as a fraction of the running time, so without one
    // there is nowhere to put it. The list below still has every cue.
    if (importedCues === undefined || track.durationSeconds === null) return [];
    return importedCues.map((cue) => ({
      seconds: cue.positionMs / 1000,
      // One ink on the waveform, as for every marker there: a pad colour such
      // as Serato's deep blue disappears as a hairline on this ground. The
      // list row carries the colour, where the chip is big enough to hold it.
      color: CUE_MARK_COLOR,
      label: `${cue.slot + 1}. ${cue.name || formatCueTime(cue.positionMs)}`,
    }));
  }, [track.isDemo, track.durationSeconds, placeholderCues, importedCues]);

  /**
   * Real candidates, scored by the domain package.
   *
   * `rankCandidates` returns the `ScorableTrack` it was handed, which has no
   * title — so the ids are resolved back to full tracks rather than the row
   * inventing a display shape of its own.
   */
  const suggestions = useMemo<SuggestionRow[]>(() => {
    const byId = new Map(tracks.map((entry) => [entry.id, entry]));
    return rankCandidates(track, tracks).flatMap((candidate) => {
      const full = byId.get(candidate.track.id);
      return full ? [{ track: full, score: candidate.score }] : [];
    });
  }, [track, tracks]);

  /** Cumulative row tops; `tops[n]` is the full list height. */
  const tops = useMemo(() => {
    const acc: number[] = [0];
    for (const row of suggestions) {
      acc.push(acc[acc.length - 1]! + suggestionHeight(row.score.warnings.length));
    }
    return acc;
  }, [suggestions]);

  const listHeight = tops[suggestions.length]!;
  // The stored offset outlives the list it was measured against: switching
  // sections or narrowing the library shrinks the content under a viewport
  // still scrolled down, and an unclamped start index slices out nothing.
  const windowTop = Math.min(scrollTop, Math.max(0, listHeight - SUGGESTION_VIEWPORT));
  const first = Math.max(0, rowAt(tops, windowTop) - SUGGESTION_OVERSCAN);
  const last = Math.min(
    suggestions.length,
    rowAt(tops, windowTop + SUGGESTION_VIEWPORT) + 1 + SUGGESTION_OVERSCAN,
  );
  // A list that already fits stays in normal flow, where its warnings wrap
  // instead of clamping. Windowing costs the wrap, so it is only paid for.
  const windowed = showAllSuggestions && listHeight > SUGGESTION_VIEWPORT;
  const flowRows = showAllSuggestions ? suggestions : suggestions.slice(0, COLLAPSED_SUGGESTIONS);

  /** Appended to every stem control's name so the reason survives the tooltip. */
  const stemSuffix = ` — ${STEMS_UNAVAILABLE_REASON}`;
  /**
   * Read from the track, not from the rows.
   *
   * It used to be `stems.some((stem) => stem.available)`, which was the same
   * answer only while there were always four rows to ask. `stemsFor` returns
   * none for a library track, and this is the one fact in the section that
   * survives that — the node's Layers badge reads the same field, and the two
   * must not disagree.
   */
  const hasStems = track.hasStems;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {/* Pinned: the sections below run long, and "which track am I editing"
          must never be a scroll away. Opaque, not translucent — the waveform
          would otherwise smear through it. */}
      <header className="bg-surface border-border-quiet sticky top-0 z-10 flex items-start gap-3 border-b p-3">
        <Artwork seed={track.id} size="48px" />
        <div className="min-w-0 flex-1">
          <Truncate className="text-ink text-title font-medium">{track.title}</Truncate>
          <Truncate className="text-ink-muted text-body">{track.artist}</Truncate>
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            {track.bpm === null && !track.isDemo ? (
              <Button
                onPress={() => openSetTempoFrom(track.id, () => setTempoRef.current)}
                aria-label={`Set the tempo of ${track.title}`}
                className={SMALL_BUTTON}
              >
                Set tempo
              </Button>
            ) : (
              <span className="flex items-baseline gap-1">
                <ByHand track={track} field="bpm">
                  <Bpm value={track.bpm} />
                </ByHand>
                {track.bpm !== null && (
                  <span className="text-bpm text-meta">
                    BPM<span className="sr-only">{byHandClause(track, "bpm")}</span>
                  </span>
                )}
              </span>
            )}
            <span>
              <ByHand track={track} field="keySignature">
                <CamelotKey value={track.keySignature} />
              </ByHand>
              <span className="sr-only">{byHandClause(track, "keySignature")}</span>
            </span>
            {spotify === null ? (
              <span className="text-ink-subtle flex items-center gap-1 text-meta">
                <SourceDot source={track.source} />
                {track.source === null ? "No file record" : SOURCE_SHORT[track.source]}
              </span>
            ) : (
              <SpotifyMark note={spotify} />
            )}
          </div>
        </div>
        {/* Disabled rather than removed: favourites are a real Serato field,
            and the visible word leads the name so it still reads as itself.
            The title sits on the wrapper because a disabled button emits no
            pointer events, so its own tooltip would never open. */}
        <span title={NOT_STORED_REASON} className="shrink-0">
          <IconButton icon={Star} label={`Favourite — ${NOT_STORED_REASON}`} isDisabled />
        </span>
      </header>

      {/* Outside the collapsible stack: the waveform is the track's identity as
          much as its title, and collapsing it would strip the cue markers every
          section below refers to. */}
      <div className="border-border-quiet border-b p-3">
        <DetailWaveform
          trackId={track.id}
          durationSeconds={track.durationSeconds}
          energy={track.energy}
          source={track.source}
          cues={waveformCues}
          positionSeconds={position}
          onSeek={setPosition}
        />
        <div className="text-ink-subtle mt-1.5 flex items-center justify-between gap-2 font-mono text-meta tabular-nums">
          <span>{formatDuration(position)}</span>
          <span>{formatDuration(track.durationSeconds)}</span>
        </div>
        {/* Whether that is the song's shape, stated where the graphic is big
            enough to be taken for it. */}
        <p className="text-ink-subtle mt-1 text-meta">{waveformNote(track, waveform)}</p>
      </div>

      {item !== null && item.trackId === track.id && <ClipSection item={item} track={track} />}

      <Section id="track-metadata" title="Metadata">
        <dl>
          <Field label="Key" aside={<ProvenanceMark source={track.provenance.keySignature} />}>
            <CamelotKey value={track.keySignature} />
          </Field>
          <Field label="BPM" aside={<ProvenanceMark source={track.provenance.bpm} />}>
            <Bpm value={track.bpm} decimals={1} />
          </Field>
          {track.firstBeatSeconds != null && (
            <Field label="First beat" aside={<ProvenanceMark source="manual" />}>
              <span className="font-mono tabular-nums">
                {formatCueTime(track.firstBeatSeconds * 1000)}
              </span>
            </Field>
          )}
          <Field label="Genre" aside={<ProvenanceMark source={track.provenance.genre} />}>
            {track.genre}
          </Field>
          <Field label="Year" aside={<ProvenanceMark source={track.provenance.year} />}>
            {track.year}
          </Field>
          <Field label="Duration">{formatDuration(track.durationSeconds)}</Field>
          <Field
            label="Energy"
            aside={
              <EnergyRating
                value={track.energy}
                onChange={(energy) => setTrackEnergy(track.id, energy)}
              />
            }
          >
            {/* The count in words beside the dots: five 10px dots are quick
                to press and slow to count. */}
            <span className="text-ink-subtle tabular-nums">
              {track.energy === null ? "Not rated" : `${track.energy} of 5`}
            </span>
          </Field>
          <Field label="Rating" aside={<ProvenanceMark source={track.provenance.rating} />}>
            <StarRating value={track.rating} unavailableReason={NOT_STORED_REASON} />
          </Field>
          <Field label="Comment" aside={<ProvenanceMark source={track.provenance.comment} />}>
            {/* An em dash, not "Add a comment": the second is a promise from a
                control that cannot add one. */}
            <span title={NOT_STORED_REASON}>{track.comment || "—"}</span>
          </Field>

          <Field label="Tags" aside={<ProvenanceMark source={track.provenance.tags} />}>
            {track.tags.length > 0 ? (
              <span className="inline-flex items-center gap-1">
                {track.tags.map((tag) => (
                  <Pill key={tag}>{tag}</Pill>
                ))}
              </span>
            ) : (
              "None"
            )}
          </Field>
        </dl>
        {!track.isDemo && (
          <Button
            ref={setTempoRef}
            onPress={() => useSetTempo.getState().open(track.id)}
            className={cx(SMALL_BUTTON, "mt-2 w-full py-1.5")}
          >
            Set tempo and key…
          </Button>
        )}
      </Section>

      <Section id="track-cues" title="Hot Cues">
        {track.isDemo ? (
          <PlaceholderCues cues={placeholderCues} />
        ) : (
          <LibraryCues
            analysis={analysis.data}
            isError={analysis.isError}
            onRetry={() => void analysis.refetch()}
            source={track.source}
          />
        )}
      </Section>

      <Section id="track-stems" title="Stems">
        {/* Both halves. The first sentence is the one thing here that is true
            of this particular track and comes from the library; the second is
            either what the rows below are, or — on a library track, where
            there are none — what has to happen before there are any. Dropping
            the first left the section saying the same thing about every track
            while the node's Layers badge went on claiming otherwise. */}
        <p className={cx("text-ink-subtle text-label leading-relaxed", stems.length > 0 && "mb-2")}>
          {hasStems ? STEMS_CLAIMED : STEMS_NOT_CLAIMED}{" "}
          {stems.length > 0 ? STEMS_ARE_PLACEHOLDER : STEMS_UNAVAILABLE_REASON}
        </p>
        {stems.length > 0 && (
          <ul className="flex flex-col gap-1.5">
            {stems.map((stem) => (
              <li key={stem.name}>
                {/* MiniToggle's visible glyph is one letter, so the row group
                    supplies the context around the per-control description. */}
                <Group aria-label={`${stem.name} stem`} className="flex items-center gap-1.5">
                  <span className="text-ink-muted w-12 shrink-0 truncate text-label">
                    {stem.name}
                  </span>
                  <MiniToggle
                    label="S"
                    description={`Solo ${stem.name.toLowerCase()} stem${stemSuffix}`}
                    isSelected={false}
                    onChange={NO_OP}
                    isDisabled
                  />
                  <MiniToggle
                    label="M"
                    description={`Mute ${stem.name.toLowerCase()} stem${stemSuffix}`}
                    isSelected={false}
                    onChange={NO_OP}
                    isDisabled
                    tone="warn"
                  />
                  <LevelSlider
                    label={`${stem.name} level${stemSuffix}`}
                    value={stem.level}
                    onChange={NO_OP}
                    isDisabled
                  />
                  <IconButton
                    icon={Repeat}
                    label={`Loop ${stem.name}${stemSuffix}`}
                    isActive={false}
                    isDisabled
                    size={12}
                  />
                  <IconButton
                    icon={Maximize2}
                    label={`Details for ${stem.name}${stemSuffix}`}
                    isActive={false}
                    isDisabled
                    size={12}
                  />
                </Group>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section id="track-suggestions" title="Suggested Transitions">
        {suggestions.length === 0 ? (
          <p className="text-ink-subtle text-label">No other tracks to compare against.</p>
        ) : (
          <>
            {windowed ? (
              <div
                onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
                style={{ height: SUGGESTION_VIEWPORT }}
                className="overflow-y-auto"
              >
                <div style={{ height: listHeight }}>
                  <ul
                    role="list"
                    aria-label="Suggested transitions"
                    style={{ transform: `translateY(${tops[first]!}px)` }}
                  >
                    {suggestions.slice(first, last).map(({ track: candidate, score }, offset) => (
                      <SuggestionItem
                        key={candidate.id}
                        candidate={candidate}
                        score={score}
                        // The window renders a slice, so position has to be
                        // stated rather than counted from the DOM.
                        position={first + offset + 1}
                        setSize={suggestions.length}
                        height={suggestionHeight(score.warnings.length)}
                      />
                    ))}
                  </ul>
                </div>
              </div>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {flowRows.map(({ track: candidate, score }) => (
                  <SuggestionItem key={candidate.id} candidate={candidate} score={score} />
                ))}
              </ul>
            )}

            <Button
              onPress={() => {
                setShowAllSuggestions((value) => !value);
                // A fresh window starts at the top; the previous offset would
                // translate the rows away from where the browser is looking.
                setScrollTop(0);
              }}
              className="border-border text-ink-muted hover:bg-surface-raised hover:text-ink mt-2 w-full rounded-md border px-2 py-1.5 text-label"
            >
              {showAllSuggestions
                ? `Show top ${COLLAPSED_SUGGESTIONS}`
                : `View All Suggestions (${suggestions.length})`}
            </Button>
          </>
        )}
      </Section>
    </div>
  );
}
