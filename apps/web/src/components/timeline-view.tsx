import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, Dialog, DialogTrigger, Heading, Popover } from "react-aria-components";
import { AlertTriangle, Check, Clock, Cloud, X } from "lucide-react";
import { validateSet, type SetValidationIssue } from "@flowgraph/domain";

import {
  Bpm,
  CamelotKey,
  EmptyState,
  EnergyDots,
  Panel,
  TechniqueMark,
  Waveform,
  cx,
} from "./primitives.js";
import { Pill } from "./ui.js";
import { SetPublishControls } from "./set-versions.js";
import { CHART_PAD, MetricCurve, OverlayMetricSelect, curveLabel } from "./metric-curve.js";
import {
  AddSelectedToSetButton,
  OpenBoothButton,
  cardLabel,
  missingTransitionMessage,
  reorderDelta,
  useSetLaneEditing,
  useSetSlots,
  type SetLaneEditing,
  type Slot,
} from "./set-lane.js";
import { clockText, setClock } from "../lib/set-clock.js";
import { streamingOnlyMessage } from "../lib/set-list.js";
import { axisLabels, domainFor, metricLabel, metricValue } from "../lib/set-metrics.js";
import {
  CHIP_WIDTH,
  COMPACT_CHIP_WIDTH,
  bodyScale,
  cardBox,
  chipSizes,
  fitScale,
  laneWidth,
  mixCentreX,
  rulerTicks,
  type ChipSize,
  type TimelineLayout,
  type TimelineSlot,
} from "../lib/timeline-layout.js";
import {
  barsClause,
  barsText,
  formatDuration,
  isUnsetBars,
  peaksAreInvented,
  techniqueSpec,
  transitionBetween,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { useWorkspace } from "../state/workspace.js";
import { TimelinePlayhead } from "./playback-marks.js";

/**
 * The Timeline view — the set as it plays, against the clock.
 *
 * What the main area shows when the view switcher is on Timeline. The bottom
 * panel answers "what follows what"; this answers "what is playing at 34:00",
 * so a card's position and width come from time, not from its index. The
 * layout arithmetic lives in `lib/timeline-layout.ts`; everything a card *does*
 * comes from `set-lane.tsx`, which the bottom panel shares, so the two views
 * edit the set through the same store actions and announce the same words.
 *
 * Main path only. Branches and the alternate-path lane in the reference are
 * deferred, and there is deliberately no stub for them.
 */

/** Lane geometry, in pixels — every number the cards, chips and curve must agree on. */
const RULER_HEIGHT = 24;
const CHART_HEIGHT = 104;
const CARD_HEIGHT = 176;
const CHIP_HEIGHT = 68;
/** Shorter as well as narrower, so it clears a narrow card's wrapped metrics. */
const COMPACT_CHIP_HEIGHT = 52;
/** Room either side of the lane so the first card and the last label are not flush to an edge. */
const LANE_PAD = 16;
/** The gutter left of the scroller, carrying the curve's axis labels. */
const GUTTER_WIDTH = 52;

/** Below this a card drops its waveform and artist, which no longer fit. */
const NARROW_CARD = 72;

/** Width of an element, tracked. Zero until the first measurement. */
function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(Math.floor(entry.contentRect.width));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function TimelineView() {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const overlayMetric = useWorkspace((state) => state.overlayMetric);
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const selectTrack = useWorkspace((state) => state.selectTrack);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const announce = useWorkspace((state) => state.announce);

  const slots = useSetSlots();
  const editing = useSetLaneEditing(slots);
  const shortcutHintId = useId();
  const [scrollerRef, scrollerWidth] = useElementWidth<HTMLDivElement>();

  /** The planned transition out of each slot, or null where there is none. */
  const links = useMemo(
    () =>
      slots.map((slot, position) => {
        const next = slots[position + 1];
        return next ? transitionBetween(transitions, slot.track.id, next.track.id) : null;
      }),
    [slots, transitions],
  );

  // The set clock the List view and the bottom panel read too, so all three
  // state the same times.
  const layout = useMemo(() => setClock(set, tracks, transitions), [set, tracks, transitions]);

  // Fit the lane to the scroller, but never so tight that a short track
  // vanishes under the chips beside it: past that the lane scrolls instead.
  const pxPerSecond = fitScale(layout.totalSeconds, scrollerWidth - LANE_PAD * 2, bodyScale(layout));
  const width = laneWidth(layout, pxPerSecond);
  const sizes = chipSizes(layout, pxPerSecond);

  const boxes = layout.slots.map((timing, position) =>
    cardBox(timing, pxPerSecond, position === layout.slots.length - 1),
  );

  /**
   * The checks the domain already runs at publish time (§10.5), over the live
   * order — the same entries the API builds, so the header and a published
   * version's validation agree. Nothing here is a new rule.
   */
  const validation = useMemo(
    () =>
      validateSet(
        slots.map((slot, position) => ({
          trackId: slot.track.id,
          title: slot.track.title,
          bpm: slot.track.bpm,
          keySignature: slot.track.keySignature,
          fileMissing: slot.track.source === "missing",
          hasTransitionToNext: links[position] != null,
        })),
      ),
    [slots, links],
  );

  // Not a validation issue, so it is counted apart from them: see
  // `StreamingOnlyChip`.
  const streamingOnly = useMemo(
    () => slots.filter((slot) => slot.track.source === "streaming").map((slot) => slot.track.title),
    [slots],
  );

  const domain = useMemo(
    () =>
      domainFor(
        overlayMetric,
        slots
          .map((slot) => metricValue(slot.track, overlayMetric))
          .filter((value): value is number => value !== null),
      ),
    [slots, overlayMetric],
  );
  const axis = axisLabels(overlayMetric, domain);

  const total = set.items.length;
  const durationText = clockText(layout.totalSeconds, layout);

  return (
    <Panel
      flush
      wrapActions
      className="min-h-0"
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate">{set.name}</span>
          {slots.length > 0 && (
            <span className="text-ink-subtle shrink-0 text-body font-normal tabular-nums">
              {slots.length} track{slots.length === 1 ? "" : "s"} · {durationText}
            </span>
          )}
        </span>
      }
      actions={
        <>
          <OpenBoothButton isDisabled={slots.length === 0} />
          {/* Mounted here as well as in the bottom panel, which this view
              hides: the Publish command is registered by these controls, so
              without them the command palette would lose it. */}
          <SetPublishControls />
          <OverlayMetricSelect isDisabled={slots.length === 0} />
          <AddSelectedToSetButton />
        </>
      }
    >
      <SetChecks
        issues={validation.issues}
        streamingOnly={streamingOnly}
        layout={layout}
        hasPairs={slots.length > 1}
        isEmpty={slots.length === 0}
      />

      {slots.length === 0 ? (
        <EmptyState
          title="No tracks in this set"
          hint="Select a track in the library and add it with the button above, or drag it here."
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Outside the scroller, so the axis stays put while the lane pans.
              Its rows are the same fixed heights as the lane's. */}
          <div
            aria-hidden="true"
            className="border-border-quiet text-ink-muted flex shrink-0 flex-col border-r pt-2 pr-1.5 text-right"
            style={{ width: GUTTER_WIDTH }}
          >
            {/* The metric's name sits in the ruler's row, directly over the
                plot it names; the endpoints sit on the plot's own top and
                bottom lines so a value can be read across. */}
            <div
              className="text-ink-subtle flex items-end justify-end pb-0.5 text-section tracking-wide uppercase"
              style={{ height: RULER_HEIGHT }}
            >
              {metricLabel(overlayMetric)}
            </div>
            <div className="relative font-mono text-meta tabular-nums" style={{ height: CHART_HEIGHT }}>
              <span className="absolute right-0" style={{ top: CHART_PAD - 7 }}>
                {axis.top}
              </span>
              <span className="absolute right-0" style={{ top: CHART_HEIGHT - CHART_PAD - 7 }}>
                {axis.bottom}
              </span>
            </div>
          </div>

          <div
            ref={scrollerRef}
            className="min-h-0 min-w-0 flex-1 overflow-auto"
            {...editing.laneDropProps}
          >
            <div
              className="relative pt-2 pb-4"
              style={{ width: width + LANE_PAD * 2, paddingInline: LANE_PAD }}
            >
              <Ruler layout={layout} pxPerSecond={pxPerSecond} width={width} />
              <TimelinePlayhead pxPerSecond={pxPerSecond} offsetX={LANE_PAD} />

              <MetricCurve
                entries={slots.map((slot, position) => ({
                  itemId: slot.itemId,
                  track: slot.track,
                  x: boxes[position]!.x + boxes[position]!.width / 2,
                }))}
                width={width}
                height={CHART_HEIGHT}
                metric={overlayMetric}
                domain={domain}
                selectedTrackId={selectedTrackId}
                guides={layout.slots.slice(0, -1).map((timing) => mixCentreX(timing, pxPerSecond))}
                label={curveLabel(overlayMetric, slots.length, "against elapsed time")}
              />

              <span id={shortcutHintId} className="sr-only">
                Alt+Left or Alt+Right moves this track in the set.
              </span>

              {/* An ordered list because the order is the content: a screen
                  reader announces "list, 6 items" and each card's position. */}
              <ol
                aria-label="Running order"
                className={cx(
                  "relative mt-2 rounded-md",
                  // Not colour alone: a library drag grows a dashed ring.
                  editing.isAdding && "outline-accent outline-2 outline-offset-4 outline-dashed",
                )}
                style={{ height: CARD_HEIGHT, width }}
              >
                {slots.map((slot, position) => {
                  const next = slots[position + 1];
                  const link = links[position] ?? null;
                  return (
                    <li key={slot.itemId}>
                      <TrackCard
                        slot={slot}
                        timing={layout.slots[position]!}
                        layout={layout}
                        box={boxes[position]!}
                        total={total}
                        shortcutHintId={shortcutHintId}
                        isSelected={slot.track.id === selectedTrackId}
                        editing={editing}
                        onSelect={() => selectTrack(slot.track.id)}
                      />
                      {next && (
                        <TransitionChip
                          from={slot}
                          to={next}
                          transition={link}
                          centreX={mixCentreX(layout.slots[position]!, pxPerSecond)}
                          size={sizes[position] ?? "full"}
                          isSelected={link !== null && link.id === selectedTransitionId}
                          onPress={() => {
                            if (link) selectTransition(link.id);
                            else announce(missingTransitionMessage(slot, next));
                          }}
                        />
                      )}
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/* ---------------------------------------------------------------- ruler -- */

/**
 * Elapsed time across the top. A picture of what the header and every card's
 * name already state in words, so it is hidden from the accessibility tree.
 */
function Ruler({
  layout,
  pxPerSecond,
  width,
}: {
  layout: TimelineLayout;
  pxPerSecond: number;
  width: number;
}) {
  const ticks = rulerTicks(layout.totalSeconds, pxPerSecond);
  return (
    <div
      aria-hidden="true"
      data-testid="time-ruler"
      className="border-border-quiet relative border-b"
      style={{ height: RULER_HEIGHT, width }}
    >
      {ticks.map((seconds, index) => {
        const x = Math.round(seconds * pxPerSecond);
        const isFirst = index === 0;
        const isLast = index === ticks.length - 1 && index > 0;
        return (
          <span key={seconds} className="absolute top-0 bottom-0" style={{ left: x }}>
            <span className="bg-border-quiet absolute bottom-0 h-1.5 w-px" />
            <span
              className={cx(
                "text-ink-muted absolute top-0.5 font-mono text-meta whitespace-nowrap tabular-nums",
                isFirst ? "left-0" : isLast ? "right-0" : "-translate-x-1/2",
              )}
            >
              {clockText(seconds, layout)}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/* ----------------------------------------------------------------- card -- */

function TrackCard({
  slot,
  timing,
  layout,
  box,
  total,
  shortcutHintId,
  isSelected,
  editing,
  onSelect,
}: {
  slot: Slot;
  timing: TimelineSlot;
  layout: TimelineLayout;
  box: { x: number; width: number };
  total: number;
  shortcutHintId: string;
  isSelected: boolean;
  editing: SetLaneEditing;
  onSelect: () => void;
}) {
  const { track, index } = slot;
  const isNarrow = box.width < NARROW_CARD;
  const starts = clockText(timing.startSeconds, layout);
  const extra = [`comes in at ${starts}`];
  if (timing.assumed) {
    extra.push(`length unknown, drawn at an assumed ${formatDuration(timing.durationSeconds)}`);
  }

  return (
    // The drag wrapper is a plain element: React Aria's `Button` does not
    // forward drag-and-drop props, nor `title` or `aria-keyshortcuts`.
    <div
      {...editing.cardDragProps(slot)}
      title={`${track.title} — drag to move, or press Alt+Left / Alt+Right`}
      aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
      className={cx(
        "absolute top-0 rounded-card",
        editing.isDragging(slot) && "opacity-40",
        editing.isDropTarget(slot) && "outline-accent outline-2 outline-offset-2 outline-dashed",
      )}
      style={{ left: box.x, width: box.width, height: CARD_HEIGHT }}
    >
      <Button
        onPress={onSelect}
        aria-label={cardLabel(track, index + 1, total, extra)}
        aria-describedby={shortcutHintId}
        {...(isSelected ? { "aria-current": "true" as const } : {})}
        onKeyDown={(event) => {
          const delta = reorderDelta(event);
          if (delta === 0) return;
          // The browser would otherwise scroll the lane out from under the card.
          event.preventDefault();
          const card = event.currentTarget;
          editing.move(index, index + delta, track.title);
          // The card keeps focus across the move (it is keyed by set item),
          // but nothing scrolls it back into view at its new time.
          requestAnimationFrame(() => card.scrollIntoView({ block: "nearest", inline: "nearest" }));
        }}
        className={cx(
          "rounded-card flex h-full w-full flex-col gap-1 overflow-hidden border p-1.5 text-left outline-none transition-colors",
          // Dashed is provisional: the width rests on an assumed length.
          timing.assumed && "border-dashed",
          // Selection is the same triple signal the bottom panel's card
          // carries: border, tint and ring — never hue alone.
          isSelected
            ? "border-accent ring-accent bg-surface-selected ring-1"
            : "border-border bg-surface-raised hover:bg-surface-overlay hover:border-border-strong",
        )}
      >
        <span className="flex min-w-0 items-start gap-1.5 pr-5">
          {/* Visible only: the position heads the accessible name. */}
          <span
            aria-hidden="true"
            className={cx(
              "grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full border px-1 font-mono text-meta font-semibold tabular-nums",
              isSelected
                ? "border-accent bg-accent-strong text-white"
                : "border-border bg-surface text-ink-muted",
            )}
          >
            {index + 1}
          </span>
          <span className="min-w-0 flex-1">
            <span className="text-ink block truncate text-label font-medium">{track.title}</span>
            {!isNarrow && (
              <span className="text-ink-muted block truncate text-meta">{track.artist}</span>
            )}
          </span>
        </span>

        {/* The middle band, which the transition chips overlap at each edge. */}
        <span className="flex min-h-0 flex-1 items-center">
          {!isNarrow && (
            <Waveform
              trackId={track.id}
              bars={Math.max(12, Math.min(64, Math.round(box.width / 5)))}
              energy={track.energy}
              muted={peaksAreInvented(track.source)}
              className="h-8"
              {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
            />
          )}
        </span>

        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          <Bpm value={track.bpm} />
          <CamelotKey value={track.keySignature} />
          <span
            className="text-ink-subtle ml-auto font-mono text-meta tabular-nums"
            title={
              timing.assumed
                ? `Length unknown — drawn at an assumed ${formatDuration(timing.durationSeconds)}, the median of the set's known lengths`
                : undefined
            }
          >
            {formatDuration(track.durationSeconds)}
          </span>
        </span>
        <EnergyDots value={track.energy} size="5px" />
      </Button>

      {/* A sibling of the card: a button inside a button is neither valid nor
          operable. The same 24px target as the bottom panel's. */}
      <span className="absolute top-0.5 right-0" title={`Remove ${track.title} from the set`}>
        <Button
          onPress={() => editing.remove(slot)}
          aria-label={`Remove ${track.title} from the set`}
          className="group/remove grid size-6 place-items-center rounded-full outline-none"
        >
          <span className="border-border bg-surface text-ink-subtle group-hover/remove:border-danger group-hover/remove:text-danger grid size-[18px] place-items-center rounded-full border transition-colors">
            <X size={11} aria-hidden="true" />
          </span>
        </Button>
      </span>
    </div>
  );
}

/* ----------------------------------------------------------------- chip -- */

/**
 * The mix between two adjacent tracks, centred on the overlap.
 *
 * Triple-encoded like the edge it stands for — the family hue, the dash drawn
 * as a real line, and the technique as a word — plus the bar count. Where the
 * graph has no edge for the pair, the chip says so in words, dashed, and
 * pressing it says how to plan one.
 *
 * Where the mix is too tight for the full chip — a short track at a narrow
 * scale — it is drawn compact: the mark and the bar count, with the warning
 * glyph, and the technique's word only in its name and tooltip. Hue and dash
 * still tell techniques apart, so the compact chip does not rest on hue
 * alone either. Same button, same name, same place in the tab order.
 */
function TransitionChip({
  from,
  to,
  transition,
  centreX,
  size,
  isSelected,
  onPress,
}: {
  from: Slot;
  to: Slot;
  transition: WorkspaceTransition | null;
  centreX: number;
  size: ChipSize;
  isSelected: boolean;
  onPress: () => void;
}) {
  const isCompact = size === "compact";
  const chipWidth = isCompact ? COMPACT_CHIP_WIDTH : CHIP_WIDTH;
  const chipHeight = isCompact ? COMPACT_CHIP_HEIGHT : CHIP_HEIGHT;
  const style = {
    left: centreX - chipWidth / 2,
    top: (CARD_HEIGHT - chipHeight) / 2,
    width: chipWidth,
    height: chipHeight,
  };

  if (transition === null) {
    const label = `No transition from ${from.track.title} to ${to.track.title}`;
    return (
      <span className="absolute z-10 flex" style={style} title={label}>
        <Button
          onPress={onPress}
          aria-label={label}
          // Dashed is provisional; the glyph and the words carry it without
          // the hue. Hover firms the border, never to violet: nothing here is
          // a selection.
          className="bg-surface text-warn hover:border-border-strong rounded-control border-border flex w-full flex-col items-center justify-center gap-0.5 border border-dashed px-1 text-center outline-none transition-colors"
        >
          <AlertTriangle size={12} aria-hidden="true" />
          {!isCompact && <span className="text-meta leading-tight">No transition</span>}
        </Button>
      </span>
    );
  }

  const spec = techniqueSpec(transition.technique);
  const warnings = transition.warnings.length;
  const label =
    `${spec.label} from ${from.track.title} to ${to.track.title}${barsClause(transition.bars)}` +
    (warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : "");

  return (
    <span className="absolute z-10 flex" style={style} title={label}>
      <Button
        onPress={onPress}
        aria-label={label}
        {...(isSelected ? { "aria-current": "true" as const } : {})}
        className={cx(
          "rounded-control flex w-full flex-col items-center justify-center gap-0.5 border outline-none transition-colors",
          isCompact ? "px-0.5" : "px-1",
          isSelected
            ? "border-accent ring-accent bg-surface-selected ring-1"
            : "border-border bg-surface hover:bg-surface-overlay hover:border-border-strong",
        )}
      >
        {isCompact ? (
          <>
            <TechniqueMark spec={spec} width={20} />
            {/* The number alone: "bars" is in the name, and the chip is a
                mix's width, not a sentence's. Absence stays a dash. */}
            <span className="text-ink-subtle font-mono text-meta leading-tight tabular-nums">
              {isUnsetBars(transition.bars) ? "—" : transition.bars}
            </span>
            {warnings > 0 && (
              <span className="text-warn inline-flex items-center gap-px font-mono text-meta leading-tight tabular-nums">
                <AlertTriangle size={9} aria-hidden="true" />
                {warnings}
              </span>
            )}
          </>
        ) : (
          <>
            <TechniqueMark spec={spec} width={44} />
            {/* Wraps on its own spaces, never truncated: a clipped technique is
                not a technique. An unmapped raw id may break anywhere. */}
            <span
              className="text-ink line-clamp-2 w-full text-center text-meta leading-tight font-medium"
              style={{ overflowWrap: spec.family === "unmapped" ? "anywhere" : "normal" }}
            >
              {spec.label}
            </span>
            <span className="text-ink-subtle font-mono text-meta tabular-nums">
              {barsText(transition.bars)}
              {warnings > 0 && (
                <span className="text-warn ml-1 inline-flex items-center gap-0.5">
                  <AlertTriangle size={9} aria-hidden="true" />
                  {warnings}
                </span>
              )}
            </span>
          </>
        )}
      </Button>
    </span>
  );
}

/* --------------------------------------------------------------- checks -- */

/**
 * The set's checks, as chips: BPM, key, duration, and the issue count.
 *
 * The checks are `validateSet` and nothing else. There is no target-duration
 * rule in the domain yet (§10.5's duration tolerance needs a target the set
 * does not have), so the duration chip states the length and makes no claim.
 * The streaming note after them is not a check; it is the track's file state.
 */
function SetChecks({
  issues,
  streamingOnly,
  layout,
  hasPairs,
  isEmpty,
}: {
  issues: readonly SetValidationIssue[];
  /** Titles of the entries with no local file, one per entry. */
  streamingOnly: readonly string[];
  layout: TimelineLayout;
  hasPairs: boolean;
  isEmpty: boolean;
}) {
  if (isEmpty) return null;
  const tempo = issues.filter((issue) => issue.code === "tempo-jump").length;
  const keys = issues.filter((issue) => issue.code === "key-clash").length;
  const errors = issues.filter((issue) => issue.severity === "error").length;

  return (
    <div
      role="group"
      aria-label="Set checks"
      className="border-border-quiet flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-1.5"
    >
      {hasPairs && (
        <>
          <CheckChip
            name="BPM"
            count={tempo}
            ok="every tempo change is within pitch range"
            problem={(count) => `${count} tempo jump${count === 1 ? "" : "s"} beyond pitch range`}
          />
          <CheckChip
            name="Key"
            count={keys}
            ok="no harmonically distant pairs"
            problem={(count) => `${count} harmonically distant pair${count === 1 ? "" : "s"}`}
          />
        </>
      )}
      <Pill
        title={
          layout.assumedSeconds === null
            ? "No target length is set, so the length is not checked"
            : "Includes tracks of unknown length, counted at an assumed length"
        }
      >
        <Clock size={10} aria-hidden="true" />
        Duration
        <span className="font-mono tabular-nums">{clockText(layout.totalSeconds, layout)}</span>
      </Pill>
      <IssuesChip issues={issues} errors={errors} />
      {streamingOnly.length > 0 && <StreamingOnlyChip titles={streamingOnly} />}
    </div>
  );
}

/**
 * The entries with no local file, counted beside the issue chip.
 *
 * Not an issue: `validateSet` has nothing to say about a streaming entry, so
 * "No issues" stays true. But the List view prints "Streaming only" on those
 * rows, and a header that said nothing read as the two views disagreeing
 * about the same set. Same glyph, same words and the same sentence as the
 * list's pill, at the same neutral weight.
 */
function StreamingOnlyChip({ titles }: { titles: readonly string[] }) {
  const messages = titles.map((title) => streamingOnlyMessage({ title }));
  return (
    <Pill title={messages.join("\n")}>
      <Cloud size={10} aria-hidden="true" />
      <span aria-hidden="true">
        <span className="font-mono tabular-nums">{titles.length}</span> streaming only
      </span>
      <span className="sr-only">{messages.join(". ")}</span>
    </Pill>
  );
}

function CheckChip({
  name,
  count,
  ok,
  problem,
}: {
  name: string;
  count: number;
  ok: string;
  problem: (count: number) => string;
}) {
  const sentence = count === 0 ? ok : problem(count);
  return (
    <Pill tone={count === 0 ? "ok" : "warn"} title={`${name}: ${sentence}`}>
      {/* Glyph and word, never hue alone. */}
      {name}
      {count === 0 ? (
        <Check size={10} aria-hidden="true" />
      ) : (
        <>
          <AlertTriangle size={10} aria-hidden="true" />
          <span className="font-mono tabular-nums" aria-hidden="true">
            {count}
          </span>
        </>
      )}
      <span className="sr-only">: {sentence}</span>
    </Pill>
  );
}

/**
 * The issue count, which opens the list. The chips above say *whether*; this
 * says *what* and *where*, with the position the issue belongs to.
 */
function IssuesChip({
  issues,
  errors,
}: {
  issues: readonly SetValidationIssue[];
  errors: number;
}) {
  const count = issues.length;
  if (count === 0) {
    return (
      <Pill tone="ok">
        <Check size={10} aria-hidden="true" />
        No issues
      </Pill>
    );
  }

  const tone = errors > 0 ? "danger" : "warn";
  const text = `${count} issue${count === 1 ? "" : "s"}`;
  return (
    <DialogTrigger>
      <Button
        aria-label={`${text} — show the list`}
        className={cx(
          "inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-meta font-medium whitespace-nowrap outline-none transition-colors",
          tone === "danger"
            ? "border-danger/40 text-danger hover:border-danger"
            : "border-warn/40 text-warn hover:border-warn",
        )}
      >
        <AlertTriangle size={10} aria-hidden="true" />
        {text}
      </Button>
      <Popover
        placement="bottom start"
        className="border-border bg-surface-overlay max-w-[420px] min-w-[260px] rounded-lg border p-3 shadow-2xl"
      >
        <Dialog className="outline-none">
          <Heading slot="title" className="text-ink text-title font-medium">
            {text} in the running order
          </Heading>
          <ul className="mt-2 flex flex-col gap-1.5">
            {issues.map((issue, index) => (
              <IssueRow key={`${issue.code}-${issue.position}-${index}`} issue={issue} />
            ))}
          </ul>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function IssueRow({ issue }: { issue: SetValidationIssue }): ReactNode {
  return (
    <li className="flex items-baseline gap-2 text-body">
      <Pill tone={issue.severity === "error" ? "danger" : "warn"}>
        {issue.severity === "error" ? "Error" : "Warning"}
      </Pill>
      <span className="text-ink-subtle font-mono text-meta tabular-nums">#{issue.position + 1}</span>
      <span className="text-ink min-w-0">{issue.message}</span>
    </li>
  );
}
