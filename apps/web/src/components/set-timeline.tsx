import { useId, useMemo } from "react";
import { Button } from "react-aria-components";
import {
  AlertTriangle,
  ChevronsDownUp,
  Maximize2,
  Minimize2,
  Plus,
  X,
} from "lucide-react";
import {
  Artwork,
  Bpm,
  CamelotKey,
  EmptyState,
  EnergyDots,
  Panel,
  TechniqueMark,
  Truncate,
  Waveform,
  cx,
} from "./primitives.js";
import { IconButton, Pill, SpotifyMark } from "./ui.js";
import { SetPublishControls } from "./set-versions.js";
import { MetricCurve, OverlayMetricSelect, curveLabel } from "./metric-curve.js";
import {
  AddSelectedToSetButton,
  OpenBoothButton,
  cardLabel,
  missingTransitionMessage,
  reorderDelta,
  useSetLaneEditing,
  useSetSlots,
  type Slot,
} from "./set-lane.js";
import { gapsIn, sameSong, type SameSong } from "../lib/same-song.js";
import { axisLabels, domainFor, metricValue } from "../lib/set-metrics.js";
import {
  barsClause,
  barsText,
  formatDuration,
  peaksAreInvented,
  techniqueSpec,
  transitionBetween,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { assumedLengthNote, clockText, setClock } from "../lib/set-clock.js";
import type { TimelineSlot } from "../lib/timeline-layout.js";
import { spotifyClause, spotifyNote, type SpotifyNote } from "../lib/track-source.js";
import { usePlanSounds } from "./timeline/use-plan-sounds.js";
import { useLayoutMode } from "../state/use-layout-mode.js";
import {
  PANEL_LIMITS,
  useIsItemCurrent,
  useIsItemSelected,
  useWorkspace,
} from "../state/workspace.js";
import { CardProgress } from "./playback-marks.js";

/**
 * Set timeline — the ordered playback view under the canvas.
 *
 * The graph answers "what could follow what"; this answers "what actually
 * happens, in order". The overlay curve is the reason the panel earns its
 * vertical space: a set reads as a shape over time, and the shape is only
 * visible when the metric is plotted against position rather than listed.
 */

/**
 * Lane geometry in pixels rather than Tailwind spacing.
 *
 * Every control point on the curve has to sit dead centre under its card.
 * Deriving both the flex row and the SVG x positions from these numbers is the
 * only way to guarantee that; a `gap-1.5` class would silently drift the moment
 * the root font size changed.
 *
 * One object rather than loose constants because the lane now has two settings,
 * and four things have to agree on which one is in force: the flex row, the
 * curve's control points, the boundary guides, and the block widths.
 */
interface LaneGeometry {
  readonly cardWidth: number;
  readonly transitionWidth: number;
  readonly gap: number;
  /** Card + its trailing transition block, i.e. the distance between two cards. */
  readonly step: number;
  readonly showCardDuration: boolean;
}

const LANE_DESK: LaneGeometry = {
  cardWidth: 150,
  transitionWidth: 68,
  gap: 2,
  step: 222,
  showCardDuration: true,
};

/**
 * Narrow screens: the card yields width, not the transition.
 *
 * Principle 2 decides which of the two gives way — the transition is the unit
 * of value, and the technique word is the whole reason the block is 68px wide.
 * The card drops its duration instead, which is the one figure already stated
 * elsewhere: the panel header carries the set total.
 */
const LANE_COMPACT: LaneGeometry = {
  cardWidth: 124,
  transitionWidth: 68,
  gap: 2,
  step: 196,
  showCardDuration: false,
};

const CHART_HEIGHT = 72;
/** The axis gutter, pinned outside the scroller so it stays legible while panning. */
const AXIS_WIDTH = 24;

function laneWidth(count: number, geo: LaneGeometry): number {
  if (count <= 0) return 0;
  return count * geo.cardWidth + (count - 1) * (geo.transitionWidth + geo.gap * 2);
}

const cardCenterX = (index: number, geo: LaneGeometry): number =>
  index * geo.step + geo.cardWidth / 2;

/** Centre of the transition block that follows card `index`. */
const boundaryX = (index: number, geo: LaneGeometry): number =>
  index * geo.step + geo.cardWidth + geo.gap + geo.transitionWidth / 2;

export function SetTimeline() {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const overlayMetric = useWorkspace((state) => state.overlayMetric);
  const isItemSelected = useIsItemSelected();
  const isItemCurrent = useIsItemCurrent();
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const selectSetItem = useWorkspace((state) => state.selectSetItem);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const togglePanel = useWorkspace((state) => state.togglePanel);
  const setPanelSize = useWorkspace((state) => state.setPanelSize);
  const panelHeight = useWorkspace((state) => state.panels.timeline.size);
  const announce = useWorkspace((state) => state.announce);
  const sounds = usePlanSounds();

  // Read from JS rather than a Tailwind variant: the curve's SVG `width` is an
  // attribute, so the two layouts have to be one value both the row and the
  // chart can see.
  const geo = useLayoutMode() === "compact" ? LANE_COMPACT : LANE_DESK;

  /**
   * One description node for the whole lane, not one per card.
   *
   * Every card carries the same reorder shortcut, so forty cards pointing at
   * forty copies of the same sentence is forty nodes the reader can land on.
   * `aria-describedby` is read after the name, which is where a shortcut
   * belongs — inside the name it was part of what the control is called.
   */
  const shortcutHintId = useId();

  const slots = useSetSlots();
  const clock = useMemo(() => setClock(set, tracks, transitions), [set, tracks, transitions]);
  const editing = useSetLaneEditing(slots);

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

  // Adjacent pairs the graph has no edge for. A reordered set can put two
  // tracks side by side that were never linked, and a planner needs to see it.
  const gaps = gapsIn(set, transitions);

  const isMaximized = panelHeight >= PANEL_LIMITS.timeline.max;

  return (
    <Panel
      className="min-h-0"
      title={
        <span className="flex items-baseline gap-2 whitespace-nowrap">
          Set Timeline
          {slots.length > 0 && (
            <span className="text-ink-subtle text-body font-normal tabular-nums">
              {slots.length} track{slots.length === 1 ? "" : "s"} ·{" "}
              <span title={assumedLengthNote(clock)}>{clockText(clock.totalSeconds, clock)}</span>
            </span>
          )}
          {gaps > 0 && (
            <Pill tone="warn" title="Adjacent tracks with no planned transition">
              {gaps} gap{gaps === 1 ? "" : "s"}
            </Pill>
          )}
        </span>
      }
      actions={
        <>
          <OpenBoothButton isDisabled={slots.length === 0} />

          {/* Publish and version history — plan §10.4. */}
          <SetPublishControls />

          <OverlayMetricSelect isDisabled={slots.length === 0} />

          <AddSelectedToSetButton />

          <IconButton
            icon={isMaximized ? Minimize2 : Maximize2}
            label={isMaximized ? "Restore timeline height" : "Maximize timeline"}
            isActive={isMaximized}
            onPress={() => {
              const next = isMaximized
                ? PANEL_LIMITS.timeline.initial
                : PANEL_LIMITS.timeline.max;
              setPanelSize("timeline", next);
              announce(isMaximized ? "Set timeline restored." : "Set timeline maximized.");
            }}
          />
          {/* Only where collapsing does something. The compact (<md) layout
              renders the timeline as a tab and ignores `panels.timeline.visible`,
              so pressing this there is invisible yet still persists a collapsed
              timeline into the next desktop session. `md` is the same query
              `useLayoutMode` reads, so the two can never disagree. */}
          <span className="hidden md:flex">
            <IconButton
              icon={ChevronsDownUp}
              label="Collapse set timeline"
              onPress={() => togglePanel("timeline")}
            />
          </span>
        </>
      }
    >
      {slots.length === 0 ? (
        <EmptyState
          title="No tracks in this set"
          hint="Drag tracks onto the canvas and order them to build the timeline."
        />
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* The gutter stays outside the horizontal scroller so it survives a
              pan, but it is a cell of the same flex row and its labels are the
              last item of a column laid out exactly like the lane's — same
              bottom padding, same CHART_HEIGHT band. Absolutely positioning it
              against the panel's bottom edge instead made it agree with the
              chart at exactly one panel height, because the chart was placed by
              `mt-auto` inside a scroller that clips whenever the cards do not
              fit. Sharing the layout removes the second box that could drift. */}
          <div
            className="text-ink-muted pointer-events-none flex shrink-0 flex-col justify-end pr-1.5 pb-7 text-right font-mono text-meta tabular-nums"
            style={{ width: AXIS_WIDTH }}
          >
            <div
              className="flex shrink-0 flex-col justify-between"
              style={{ height: CHART_HEIGHT }}
            >
              <span>{axis.top}</span>
              <span>{axis.bottom}</span>
            </div>
          </div>

          {/* Cards and curve share one scroller. Two synchronised scrollers
              would let the curve drift out of alignment with its cards, which
              is the one thing this panel cannot get wrong. */}
          <div
            className="h-full min-w-0 flex-1 overflow-x-auto overflow-y-hidden"
            {...editing.laneDropProps}
          >
            <div className="flex h-full w-max flex-col gap-2 pt-2 pr-1 pl-0.5">
              {/* The lane gets the leftover height and keeps its natural size
                  inside it (`min-h-0` so the cards cannot push the band down).
                  That is what fixes the band to CHART_HEIGHT above the bottom
                  edge at every panel height, which is what the gutter mirrors. */}
              <div className="min-h-0 flex-1">
                {/* Outside the flex row, so it is never a flex item. */}
                <span id={shortcutHintId} className="sr-only">
                  Alt+Left or Alt+Right moves this track in the set.
                </span>
                <div
                  className={cx(
                    "flex items-start rounded-md",
                    // Not colour alone: a dashed ring appears, which survives
                    // greyscale and any colour vision deficiency.
                    editing.isAdding && "outline-accent outline-2 outline-offset-4 outline-dashed",
                  )}
                  style={{ gap: geo.gap }}
                >
                  {slots.map((slot, position) => {
                    const next = slots[position + 1];
                    return (
                      <TrackSlotWithLink
                        key={slot.itemId}
                        slot={slot}
                        next={next}
                        geo={geo}
                        total={set.items.length}
                        shortcutHintId={shortcutHintId}
                        isSelected={isItemSelected(slot.itemId, slot.track.id)}
                        isCurrent={isItemCurrent(slot.itemId, slot.track.id)}
                        slotTimes={clock.slots[position]!}
                        spotify={spotifyNote(slot.track, sounds.get(slot.itemId) ?? null)}
                        isDropTarget={editing.isDropTarget(slot)}
                        isDragging={editing.isDragging(slot)}
                        transition={
                          next ? transitionBetween(transitions, slot.track.id, next.track.id) : null
                        }
                        same={
                          next
                            ? sameSong(
                                { trackId: slot.track.id, ...clock.slots[position]! },
                                { trackId: next.track.id, ...clock.slots[position + 1]! },
                                slot.track.title,
                              )
                            : null
                        }
                        selectedTransitionId={selectedTransitionId}
                        onSelect={selectSetItem}
                        onSelectTransition={selectTransition}
                        onAnnounce={announce}
                        onMove={editing.move}
                        onRemove={() => editing.remove(slot)}
                        dragProps={editing.cardDragProps(slot)}
                      />
                    );
                  })}
                </div>
              </div>

              {/* Opaque: a lane taller than the space left over slides behind
                  the band rather than through the curve. Flex items paint
                  atomically in order, so this later sibling covers it. */}
              <div className="bg-surface shrink-0 pb-7">
                <MetricCurve
                  entries={slots.map((slot, position) => ({
                    itemId: slot.itemId,
                    track: slot.track,
                    x: cardCenterX(position, geo),
                  }))}
                  width={laneWidth(slots.length, geo)}
                  height={CHART_HEIGHT}
                  metric={overlayMetric}
                  domain={domain}
                  isSelected={isItemSelected}
                  // One guide per track boundary, sitting under the transition
                  // block it belongs to.
                  guides={slots.slice(0, -1).map((_, position) => boundaryX(position, geo))}
                  label={curveLabel(overlayMetric, slots.length, "in set order")}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}

/**
 * One card and the block that links it to the next track.
 *
 * They are rendered together because the transition only exists as a function
 * of the pair — splitting them would require the lane to re-derive adjacency it
 * already knows.
 */
function TrackSlotWithLink({
  slot,
  next,
  geo,
  total,
  shortcutHintId,
  isSelected,
  isCurrent,
  slotTimes,
  spotify,
  isDropTarget,
  isDragging,
  transition,
  same,
  selectedTransitionId,
  onSelect,
  onSelectTransition,
  onAnnounce,
  onMove,
  onRemove,
  dragProps,
}: {
  slot: Slot;
  next: Slot | undefined;
  geo: LaneGeometry;
  total: number;
  /** The lane's one shared reorder-shortcut description. */
  shortcutHintId: string;
  isSelected: boolean;
  /** Selected, and the one of its song that is meant. */
  isCurrent: boolean;
  /** When it plays and how much of it, on the set's clock. */
  slotTimes: TimelineSlot;
  /** Set when the song's only audio is on Spotify, with what Play will do. */
  spotify: SpotifyNote | null;
  isDropTarget: boolean;
  isDragging: boolean;
  transition: WorkspaceTransition | null;
  /** What is heard there, where the next is the same song. */
  same: SameSong | null;
  selectedTransitionId: string | null;
  onSelect: (itemId: string) => void;
  onSelectTransition: (transitionId: string) => void;
  onAnnounce: (message: string) => void;
  onMove: (from: number, to: number, title: string) => void;
  onRemove: () => void;
  /** The shared lane's drag source and target, from `useSetLaneEditing`. */
  dragProps: ReturnType<ReturnType<typeof useSetLaneEditing>["cardDragProps"]>;
}) {
  const { track, index } = slot;
  // How long it plays in this set, which a trim makes less than the song.
  const plays = formatDuration(slotTimes.assumed ? null : slotTimes.durationSeconds);
  const isShorter = !slotTimes.assumed && slotTimes.durationSeconds !== track.durationSeconds;

  return (
    <>
      {/* The drag wrapper is a plain element on purpose: React Aria's `Button`
          deliberately does not forward drag-and-drop props, so the HTML5 source
          has to sit outside it. */}
      <div
        {...dragProps}
        // The keyboard reorder lives on the card's own key handler and was
        // named nowhere in the interface. React Aria's `Button` filters any
        // attribute outside its allow-list, so neither `title` nor
        // `aria-keyshortcuts` survives on the card itself — both go on the
        // draggable wrapper, which is the element the gesture belongs to. The
        // fact used to be repeated as `sr-only` text *inside* the button, which
        // appended a ten-word sentence to every card's accessible name; a
        // shortcut is metadata about a control, not part of what it is called.
        title={`${track.title} — drag to move, or press Alt+Left / Alt+Right`}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        className={cx(
          "relative h-[88px] shrink-0 rounded-lg",
          isDragging && "opacity-40",
          // Not colour alone: the drop target grows a dashed outline offset
          // clear of the card's own border.
          isDropTarget && "outline-accent outline-2 outline-offset-2 outline-dashed",
        )}
        style={{ width: geo.cardWidth }}
      >
        <CardProgress index={index} />
        <Button
          onPress={() => onSelect(slot.itemId)}
          aria-label={cardLabel(track, index + 1, total, [
            ...(isShorter ? [`plays ${plays}`] : []),
            ...(spotify === null ? [] : [spotifyClause(spotify)]),
          ])}
          aria-describedby={shortcutHintId}
          // `aria-current` rather than `aria-pressed`: the card is not a toggle,
          // it is the one item of the set currently in focus elsewhere.
          {...(isCurrent ? { "aria-current": "true" as const } : {})}
          onKeyDown={(event) => {
            const delta = reorderDelta(event);
            if (delta === 0) return;
            // Alt+Arrow is the pointer-free equivalent of the drag; the browser
            // would otherwise scroll the lane out from under the card.
            event.preventDefault();
            onMove(index, index + delta, track.title);
          }}
          className={cx(
            "bg-surface-raised flex h-full w-full flex-col gap-1 rounded-lg border p-1.5 text-left outline-none transition-colors",
            // Selection is not signalled by hue alone: the ring adds visible
            // weight, which survives any colour vision deficiency.
            isSelected
              ? "border-accent ring-accent bg-surface-selected ring-1"
              : "border-border hover:bg-surface-overlay hover:border-border-strong",
          )}
        >
          <div className="flex items-start gap-2">
            <div className="relative shrink-0">
              <Artwork seed={track.id} size="32px" />
              {/* Visible only. The position is stated at the head of the card's
                  own `aria-label`, so repeating it here would say it twice. */}
              <span
                aria-hidden="true"
                className={cx(
                  "absolute -top-1.5 -right-1.5 grid size-[19px] place-items-center rounded-full border text-meta font-semibold tabular-nums",
                  isSelected
                    ? "border-accent bg-accent-strong text-white"
                    : "border-border bg-surface text-ink-muted",
                )}
              >
                {index + 1}
              </span>
            </div>
            {/* The right gutter is the remove control's 24px box, which sits
                inside the card rather than overhanging it — an overhang would
                land on the transition block's own target. */}
            <div className="min-w-0 flex-1 pr-5">
              <Truncate className="text-ink text-label font-medium">{track.title}</Truncate>
              <Truncate className="text-ink-muted text-meta">{track.artist}</Truncate>
            </div>
          </div>

          <Waveform
            trackId={track.id}
            bars={24}
            energy={track.energy}
            muted={peaksAreInvented(track.source)}
            className="h-3"
            {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
          />

          <div className="mt-auto flex items-center gap-1.5">
            <Bpm value={track.bpm} />
            <CamelotKey value={track.keySignature} />
            <EnergyDots value={track.energy} size="4px" />
            {/* The cloud in its tag: a card has no room for the word beside
                its length. The card's name says it, and the List above it does. */}
            {spotify !== null && <SpotifyMark note={spotify} form="tag" isNamed />}
            {geo.showCardDuration && (
              <span className="text-ink-subtle ml-auto font-mono text-meta tabular-nums">
                {plays}
              </span>
            )}
          </div>
        </Button>

        {/* A sibling of the card, not a child: a button inside a button is
            neither valid nor operable.

            It used to be an 18px box revealed on hover, which meant it did not
            exist at all for touch and was below the 24px target floor even for
            a mouse. The box is now 24px and always present; the visible disc
            stays 18px inside it, and it stays quiet at rest and firms up on
            hover like every other control here, so the lane still is not a row
            of shouting delete crosses. */}
        <span
          className="absolute -top-1.5 right-0"
          title={`Remove ${track.title} from the set`}
        >
          <Button
            onPress={onRemove}
            aria-label={`Remove ${track.title} from the set`}
            className="group/remove grid size-6 place-items-center rounded-full outline-none"
          >
            <span className="border-border bg-surface text-ink-subtle group-hover/remove:border-danger group-hover/remove:text-danger grid size-[18px] place-items-center rounded-full border transition-colors">
              <X size={11} aria-hidden="true" />
            </span>
          </Button>
        </span>
      </div>

      {next &&
        (transition ? (
          <TransitionBlock
            transition={transition}
            fromTitle={track.title}
            toTitle={next.track.title}
            geo={geo}
            isSelected={transition.id === selectedTransitionId}
            onPress={() => onSelectTransition(transition.id)}
          />
        ) : same ? (
          // Nothing to press: no mix can be planned from a song into itself.
          <span
            title={same.sentence}
            style={{ width: geo.transitionWidth }}
            className="text-ink-subtle inline-flex h-[88px] shrink-0 items-center justify-center px-1 text-center text-label"
          >
            {same.text}
          </span>
        ) : (
          <AddTransitionBlock
            fromTitle={track.title}
            toTitle={next.track.title}
            geo={geo}
            onPress={() => {
              if (next) onAnnounce(missingTransitionMessage(slot, next));
            }}
          />
        ))}
    </>
  );
}

/**
 * The link between two adjacent tracks.
 *
 * Styled from the same `TechniqueMark` the inspector and the graph edge use, so
 * a filter sweep is recognisably the same object in all three surfaces — and it
 * carries all three encodings §17 requires: the family hue, the dash pattern
 * drawn as a real line, and the written technique.
 *
 * The block was a 20px disc holding only the hue and the dash. Neither survives
 * a glance at arm's length, and the word existed solely in the accessible name,
 * which meant the one surface that answers "what actually happens, in order"
 * never said what happens. It is now a card in its own right — 68×88, the whole
 * of it the target — because Principle 2 says the edge earns the screen space a
 * list tool would spend on a track.
 */
function TransitionBlock({
  transition,
  fromTitle,
  toTitle,
  geo,
  isSelected,
  onPress,
}: {
  transition: WorkspaceTransition;
  fromTitle: string;
  toTitle: string;
  geo: LaneGeometry;
  isSelected: boolean;
  onPress: () => void;
}) {
  const spec = techniqueSpec(transition.technique);
  const warnings = transition.warnings.length;

  // `barsClause` omits the clause rather than interpolating the value: a
  // template literal renders a null as the word "null", so this announced
  // "…, null bars" for every transition drawn and not yet given a length.
  const label =
    `${spec.label} from ${fromTitle} to ${toTitle}${barsClause(transition.bars)}` +
    (warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : "");

  return (
    // The tooltip sits on the wrapper because React Aria's `Button` filters
    // `title` out of the props it forwards to the DOM.
    <span className="inline-flex shrink-0" style={{ width: geo.transitionWidth }} title={label}>
      <Button
        onPress={onPress}
        {...(isSelected ? { "aria-current": "true" as const } : {})}
        aria-label={label}
        className={cx(
          // `px-1` leaves the 56px mark its full width inside a 68px block
          // once the hairline is counted — the mark and the block widths are
          // the two numbers that have to stay in step.
          "rounded-control flex h-[88px] w-full flex-col items-center justify-center gap-0.5 border px-1 outline-none transition-colors",
          // The same triple signal the track card carries, so a selected
          // transition and a selected track read as one state, not two.
          isSelected
            ? "border-accent ring-accent bg-surface-selected ring-1"
            : "border-border hover:bg-surface-overlay hover:border-border-strong",
        )}
      >
        <TechniqueMark spec={spec} width={56} />

        {/* Long names wrap on their own spaces and are never truncated: a
            clipped "Filter swe…" is not a technique, and the word is the only
            one of the three encodings that survives greyscale and distance.
            `line-clamp-3` is a backstop nothing in TECHNIQUES reaches. */}
        <span
          className="text-ink line-clamp-3 w-full text-center text-label font-medium"
          style={{
            // Curated labels wrap on their own spaces only. An *unmapped*
            // technique falls back to the raw id from the API — one unbreakable
            // token like `long_blend_with_filter`, ~134px inside a 58px content
            // box — so the one case that can overflow gets the one setting that
            // stops it painting over the neighbouring card. `line-clamp-3`
            // bounds the height, never the width.
            overflowWrap: spec.family === "unmapped" ? "anywhere" : "normal",
            hyphens: "none",
          }}
        >
          {spec.label}
        </span>

        {/* Bar counts are compared down the lane, so they are tab-aligned. */}
        <span className="text-ink-subtle font-mono text-meta tabular-nums">
          {barsText(transition.bars)}
        </span>

        {warnings > 0 && (
          // Hue, glyph and count — the warning was a floating glyph with no
          // number, so two warnings looked exactly like one.
          <span className="text-warn flex items-center gap-0.5 font-mono text-meta tabular-nums">
            <AlertTriangle size={10} aria-hidden="true" />
            {warnings}
          </span>
        )}
      </Button>
    </span>
  );
}

function AddTransitionBlock({
  fromTitle,
  toTitle,
  geo,
  onPress,
}: {
  fromTitle: string;
  toTitle: string;
  geo: LaneGeometry;
  onPress: () => void;
}) {
  const label = `Add a transition from ${fromTitle} to ${toTitle}`;
  return (
    <span className="inline-flex shrink-0" style={{ width: geo.transitionWidth }} title={label}>
      <Button
        onPress={onPress}
        aria-label={label}
        // Dashed reads as provisional at any zoom. Hover goes to Hairline
        // Strong, not to the accent: this slot is not a selection, and violet
        // that means anything other than selection corrupts the one voice.
        className="border-border text-ink-subtle hover:border-border-strong hover:text-ink rounded-control flex h-[88px] w-full flex-col items-center justify-center gap-1 border border-dashed px-1 outline-none transition-colors"
      >
        <Plus size={12} aria-hidden="true" />
        {/* The visible word, so an empty slot reads as an action rather than a
            dashed hole. The accessible name still opens with it. */}
        <span className="text-label">Add</span>
      </Button>
    </span>
  );
}
