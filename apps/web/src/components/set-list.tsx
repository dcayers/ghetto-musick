import { useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import {
  Button,
  Cell,
  Column,
  Row,
  Table,
  TableBody,
  TableHeader,
  type Selection,
} from "react-aria-components";
import { AlertTriangle, CircleSlash, Cloud, CloudOff, Plus, X } from "lucide-react";

import {
  Bpm,
  CamelotKey,
  EmptyState,
  EnergyDots,
  Panel,
  TechniqueMark,
  Truncate,
  cx,
} from "./primitives.js";
import { HearMixButton } from "./hear-mix-button.js";
import { EffectsCell, PlayingMark } from "./set-list-effects.js";
import { usePlanSounds } from "./timeline/use-plan-sounds.js";
import { usePlannedOnly } from "./timeline/use-planned-only.js";
import { IconButton, Pill, type PillTone } from "./ui.js";
import { EFFECT_LABEL } from "../lib/set-effects.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { effectsByItem, type SongEffect } from "../lib/song-effects.js";
import {
  setListRows,
  type SetListRow,
  type SetListWarning,
  type SetListWarningSeverity,
} from "../lib/set-list.js";
import {
  barsClause,
  barsText,
  formatDuration,
  techniqueSpec,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { assumedLengthNote, clockText, setClock } from "../lib/set-clock.js";
import { useSetEffects } from "../state/set-effects.js";
import { useLayoutMode } from "../state/use-layout-mode.js";
import { selectedSetItem, useWorkspace } from "../state/workspace.js";

/**
 * List view — the open set as a table.
 *
 * The timeline answers "what happens, in order" as a lane of cards and a
 * curve; this answers it as rows, for scanning a set before a gig. It is also
 * the timeline's keyboard and screen-reader equivalent: every column is text a
 * reader can move through cell by cell, and every edit goes through the same
 * store actions the timeline uses, so undo covers both and neither keeps a
 * copy of the set.
 *
 * Order is the set's order. There are no sortable columns, because a sorted
 * set is a different set.
 */

const SEVERITY_TONE: Readonly<Record<SetListWarningSeverity, PillTone>> = {
  error: "danger",
  warning: "warn",
  notice: "neutral",
};

/** A glyph per severity, so the pill is shape and word as well as hue (§17). */
const SEVERITY_ICON: Readonly<Record<SetListWarningSeverity, typeof AlertTriangle>> = {
  error: CircleSlash,
  warning: AlertTriangle,
  notice: Cloud,
};

/**
 * Column header text.
 *
 * Section role, like every field label: uppercase, 10px, the one place the
 * system uses uppercase. `whitespace-nowrap` because a wrapped "Start" over a
 * 4rem column reads as two headers.
 */
const HEADER =
  "text-ink-subtle bg-surface sticky top-0 z-10 border-border-quiet border-b px-2 py-2 text-left text-section font-medium whitespace-nowrap uppercase";
const NUMERIC_HEADER = cx(HEADER, "text-right");
const CELL = "px-2 py-1.5 align-middle whitespace-nowrap";
const NUMERIC_CELL = cx(CELL, "text-right font-mono text-num tabular-nums");

const NO_EFFECTS: readonly SongEffect[] = [];

/** Beside the row of a track that was selected somewhere other than in the set. */
const NOT_PICKED = "not-picked";

export function SetList() {
  const set = useWorkspace((state) => state.set);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const pickedItemId = useWorkspace((state) => selectedSetItem(state)?.id ?? null);
  const selectTrack = useWorkspace((state) => state.selectTrack);
  const selectSetItem = useWorkspace((state) => state.selectSetItem);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const reorderSet = useWorkspace((state) => state.reorderSet);
  const removeSetItem = useWorkspace((state) => state.removeSetItem);
  const announce = useWorkspace((state) => state.announce);
  const setEffects = useSetEffects((state) => state.effects);
  const effects = useMemo(
    () => effectsByItem(setEffects, set, tracks, transitions),
    [setEffects, set, tracks, transitions],
  );
  const plannedOnly = usePlannedOnly();

  /*
   * Narrow screens fold the artist under the title rather than give it a
   * column. The table still scrolls sideways inside its panel below that, but
   * the one column a phone can spare is the one whose content already has a
   * natural place in another.
   */
  const compact = useLayoutMode() === "compact";
  const hintId = useId();

  const sounds = usePlanSounds();
  const rows = useMemo(
    () => setListRows(set, tracks, transitions, sounds),
    [set, tracks, transitions, sounds],
  );
  const clock = useMemo(() => setClock(set, tracks, transitions), [set, tracks, transitions]);

  /**
   * The row that is selected: the place in the set that was picked, here or on
   * the timeline. A track picked where there are no places to choose from, the
   * canvas or the library, is shown at the first of its own.
   */
  const selectedRow =
    selectedTrackId === null
      ? null
      : (rows.find((row) => row.itemId === pickedItemId) ??
        rows.find((row) => row.track.id === selectedTrackId) ??
        null);

  /*
   * Focus to restore after the rows re-render.
   *
   * Moving a row down makes React move its DOM node, and a moved node loses
   * focus to the body; removing a row takes its focus with it. Either way the
   * keyboard user would be dropped out of the table mid-edit, so the row that
   * should hold focus next is named here and focused once the table has
   * re-rendered.
   */
  const focusNext = useRef<string | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  useLayoutEffect(() => {
    const itemId = focusNext.current;
    if (itemId === null) return;
    focusNext.current = null;
    const element = tableRef.current?.querySelector<HTMLElement>(
      `[data-item-id="${CSS.escape(itemId)}"]`,
    );
    if (element && !element.contains(document.activeElement)) element.focus();
  }, [rows]);

  function select(keys: Selection) {
    const [key] = keys === "all" ? [] : [...keys];
    const row = key === undefined ? undefined : rows.find((entry) => entry.itemId === key);
    // `disallowEmptySelection` means this is never empty from the table
    // itself; a key with no row is a set edit racing the event.
    if (row) selectSetItem(row.itemId);
  }

  function move(row: SetListRow, delta: -1 | 1) {
    const target = rows[row.position - 1 + delta];
    if (!target) return;
    focusNext.current = row.itemId;
    reorderSet(row.setIndex, target.setIndex);
    // The timeline's own sentence, so the two surfaces announce one edit one way.
    announce(`${row.track.title} moved to position ${target.position} of ${rows.length}.`);
  }

  function remove(row: SetListRow) {
    // The row that takes its place, or the one before it at the end of the set.
    const neighbour = rows[row.position] ?? rows[row.position - 2] ?? null;
    focusNext.current = neighbour?.itemId ?? null;
    removeSetItem(row.itemId);
    announce(`${row.track.title} removed from position ${row.position} of the set.`);
  }

  function removeEffect(row: SetListRow, effect: SetEffect) {
    // Before the mark goes and takes focus with it. The row stays where it is,
    // so there is nothing to wait for.
    tableRef.current
      ?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(row.itemId)}"]`)
      ?.focus();
    useSetEffects.getState().remove(effect.id);
    // The timeline's own sentence, as above.
    announce(`${EFFECT_LABEL[effect.kind]} removed from ${row.track.title}.`);
  }

  /*
   * Capture phase, on a wrapper: React Aria's row and cell handlers stop the
   * keydowns they own, and Row passes no `onKeyDown` through. Alt+Arrow is
   * taken before the grid's own arrow navigation sees it, which would
   * otherwise move focus to the neighbouring row as well as moving the track.
   */
  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement)) return;

    /*
     * Escape lets go of the selection, as it does in the library. There it is
     * React Aria's own Escape, which `disallowEmptySelection` switches off
     * here, so it is taken by hand and cleared the library's way. Only from
     * inside the table itself: a menu or popover over the list is portalled
     * out of it, and its Escape is its own to close. With nothing selected the
     * key passes through untouched.
     */
    if (
      event.key === "Escape" &&
      !event.altKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      tableRef.current?.contains(event.target)
    ) {
      const store = useWorkspace.getState();
      const { selectedEffectId, selectEffect } = useSetEffects.getState();
      if (selectedEffectId !== null) {
        event.preventDefault();
        event.stopPropagation();
        selectEffect(null);
        return;
      }
      if (
        store.selectedTrackId === null &&
        store.selectedTransitionId === null &&
        store.multiSelectedTrackIds.length === 0
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      selectTrack(null);
      return;
    }

    const element = event.target.closest<HTMLElement>("[data-item-id]");
    const row = element ? rows.find((entry) => entry.itemId === element.dataset.itemId) : undefined;
    if (!row) return;

    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      event.stopPropagation();
      move(row, event.key === "ArrowUp" ? -1 : 1);
      return;
    }

    const bare = !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
    if (bare && (event.key === "Delete" || event.key === "Backspace")) {
      event.preventDefault();
      event.stopPropagation();
      // On an effect's mark the key is about the effect, as it is on its clip
      // in the timeline. The song would be a great deal more to lose.
      const effectId = event.target.closest<HTMLElement>("[data-effect-id]")?.dataset.effectId;
      const laid = effects.get(row.itemId)?.find(({ effect }) => effect.id === effectId);
      if (laid === undefined) remove(row);
      else removeEffect(row, laid.effect);
    }
  }

  return (
    <Panel
      className="min-h-0"
      flush
      title={
        <span className="flex items-baseline gap-2 whitespace-nowrap">
          Set List
          {rows.length > 0 && (
            <span className="text-ink-subtle text-body font-normal tabular-nums">
              {rows.length} track{rows.length === 1 ? "" : "s"} ·{" "}
              <span title={assumedLengthNote(clock)}>{clockText(clock.totalSeconds, clock)}</span>
            </span>
          )}
        </span>
      }
      actions={
        rows.length > 0 ? (
          // Visible as well as described: the keys are the only way to move
          // a row here, and a shortcut nobody can see is a shortcut nobody
          // uses. Hidden on a phone, where there is rarely a keyboard and the
          // header has no room; the description below still carries it.
          <span aria-hidden="true" className="text-ink-subtle hidden text-meta md:inline">
            Alt+↑↓ moves · Delete removes
          </span>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <EmptyState
          title="This set has no tracks yet"
          hint="Add tracks from the library with the set timeline's add control, or drag them onto the timeline. They appear here in set order."
        />
      ) : (
        <div className="min-h-0 flex-1 overflow-auto" onKeyDownCapture={onKeyDownCapture}>
          <span id={hintId} className="sr-only">
            Alt+Up or Alt+Down moves the focused track in the set. Delete removes it. On an effect,
            Delete removes the effect. Escape clears the selection.
          </span>
          <Table
            ref={tableRef}
            aria-label={`Set list, ${set.name}`}
            aria-describedby={hintId}
            selectionMode="single"
            // Arrow keys move the selection, as in the library: scanning a set
            // row by row should walk the inspector through it.
            selectionBehavior="replace"
            // Single selection otherwise toggles: a click on the row already
            // selected — say, the track just picked in the library — would
            // deselect it and empty the inspector. Selection moves, it is not
            // switched off; choosing a transition is what lets go of a row.
            disallowEmptySelection
            // A press on the row already shown as selected is not reported, and
            // one shown for its track alone has yet to be picked. The key that
            // is no row's makes that press a change.
            selectedKeys={
              selectedRow === null
                ? []
                : pickedItemId === null
                  ? [selectedRow.itemId, NOT_PICKED]
                  : [selectedRow.itemId]
            }
            onSelectionChange={select}
            className={cx(
              // Auto layout: every column but the two text ones sizes to its
              // content, and title and artist split what is left. A fixed
              // layout with widths that add up past a medium-width graph slot
              // gave the title column the remainder, which was one pixel.
              "w-full border-separate border-spacing-0 text-body",
              compact ? "min-w-[46rem]" : "min-w-[56rem]",
            )}
          >
            <TableHeader>
              <Column className={cx(HEADER, "text-center")}>
                <span aria-hidden="true">#</span>
                <span className="sr-only">Position</span>
              </Column>
              <Column className={NUMERIC_HEADER}>Start</Column>
              <Column isRowHeader className={cx(HEADER, !compact && "w-[60%]")}>
                Title
              </Column>
              {!compact && <Column className={cx(HEADER, "w-[40%]")}>Artist</Column>}
              <Column className={NUMERIC_HEADER}>BPM</Column>
              <Column className={HEADER}>Key</Column>
              <Column className={HEADER}>Energy</Column>
              <Column className={NUMERIC_HEADER}>Length</Column>
              <Column className={HEADER}>Effects</Column>
              <Column className={HEADER}>Into next</Column>
              <Column className={HEADER}>Warnings</Column>
              <Column className={HEADER}>
                <span className="sr-only">Remove</span>
              </Column>
            </TableHeader>
            <TableBody>
              {rows.map((row) => {
                const isSelected = row.itemId === selectedRow?.itemId;
                const next = rows[row.position];
                return (
                  <Row
                    key={row.itemId}
                    id={row.itemId}
                    data-item-id={row.itemId}
                    // Inset, because the scroller clips an outline drawn
                    // outside the row. Inline: the global focus rule is
                    // unlayered and outranks a utility.
                    style={{ outlineOffset: "-2px" }}
                    className={cx(
                      "group/row cursor-default outline-none transition-colors",
                      // A tint, never a saturated fill: a selected row still
                      // reads as a row. The position badge fills as well, so
                      // the state survives greyscale.
                      isSelected ? "bg-surface-selected" : "data-[hovered]:bg-surface-hover",
                    )}
                  >
                    <Cell className={cx(CELL, "border-border-quiet relative border-b text-center")}>
                      <PlayingMark setItemId={row.itemId} />
                      <span
                        className={cx(
                          "inline-grid size-[19px] place-items-center rounded-full border text-meta font-semibold tabular-nums",
                          isSelected
                            ? "border-accent bg-accent-strong text-white"
                            : "border-border bg-surface text-ink-muted",
                        )}
                      >
                        {row.position}
                      </span>
                    </Cell>
                    <Cell className={cx(NUMERIC_CELL, "border-border-quiet text-ink-muted border-b")}>
                      {row.startApproximate ? "≈" : ""}
                      {formatDuration(row.startSeconds)}
                    </Cell>
                    {/* `max-w-0` lets the cell shrink below its content in
                        an auto-layout table, so the title truncates instead
                        of pushing every column after it off the panel. On a
                        phone that would shrink it to nothing, so there it
                        takes a fixed width and the table scrolls sideways. */}
                    <Cell
                      className={cx(CELL, "border-border-quiet border-b", !compact && "max-w-0")}
                    >
                      <div className={compact ? "w-40" : undefined}>
                        <Truncate className="text-ink font-medium">{row.track.title}</Truncate>
                        {compact && (
                          <Truncate className="text-ink-muted text-label">{row.track.artist}</Truncate>
                        )}
                      </div>
                    </Cell>
                    {!compact && (
                      <Cell className={cx(CELL, "border-border-quiet text-ink-muted max-w-0 border-b")}>
                        <Truncate>{row.track.artist}</Truncate>
                      </Cell>
                    )}
                    <Cell className={cx(CELL, "border-border-quiet border-b text-right")}>
                      <Bpm value={row.track.bpm} />
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b")}>
                      <CamelotKey value={row.track.keySignature} />
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b")}>
                      <EnergyDots value={row.track.energy} size="5px" />
                    </Cell>
                    <Cell className={cx(NUMERIC_CELL, "border-border-quiet text-ink-muted border-b")}>
                      {row.playedSeconds === null && clock.assumedSeconds !== null ? (
                        <span
                          title={`Length unknown — counted at an assumed ${formatDuration(clock.assumedSeconds)}, so later start times are approximate`}
                        >
                          —
                        </span>
                      ) : (
                        <Length row={row} />
                      )}
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b py-0.5")}>
                      <EffectsCell
                        effects={effects.get(row.itemId) ?? NO_EFFECTS}
                        track={row.track}
                        plannedOnly={plannedOnly.get(row.itemId) ?? null}
                      />
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b py-0.5")}>
                      <TransitionCell
                        row={row}
                        nextTitle={next?.track.title ?? null}
                        nextPosition={next?.position ?? null}
                        selectedTransitionId={selectedTransitionId}
                        onSelect={selectTransition}
                        onAnnounce={announce}
                      />
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b whitespace-normal")}>
                      <Warnings warnings={row.warnings} />
                    </Cell>
                    <Cell className={cx(CELL, "border-border-quiet border-b py-0.5")}>
                      <IconButton
                        icon={X}
                        size={13}
                        tone="danger"
                        label={`Remove ${row.track.title} from the set`}
                        onPress={() => remove(row)}
                      />
                    </Cell>
                  </Row>
                );
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </Panel>
  );
}

/** How much of its track a row plays, over how long the track is when that is more. */
function Length({ row }: { row: SetListRow }) {
  const plays = formatDuration(row.playedSeconds);
  if (row.playedNote === null) return plays;
  return (
    <span title={row.playedNote} className="relative inline-flex flex-col items-end leading-tight">
      <span className="sr-only">{row.playedNote}</span>
      <span aria-hidden="true">{plays}</span>
      {row.track.durationSeconds !== null && (
        <span aria-hidden="true" className="text-ink-subtle text-meta">
          of {formatDuration(row.track.durationSeconds)}
        </span>
      )}
    </span>
  );
}

/**
 * The transition into the next row, as the timeline's block says it.
 *
 * The same three encodings — hue and dash from `TechniqueMark`, and the word —
 * plus the bar count, so the column reads down the set as a plan. A planned
 * transition is a control that opens it in the inspector, as the timeline's
 * block does; a missing one says so in words and points at the canvas.
 */
function TransitionCell({
  row,
  nextTitle,
  nextPosition,
  selectedTransitionId,
  onSelect,
  onAnnounce,
}: {
  row: SetListRow;
  nextTitle: string | null;
  nextPosition: number | null;
  selectedTransitionId: string | null;
  onSelect: (transitionId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const out = row.transitionOut;

  if (out.kind === "end" || nextTitle === null) {
    return <span className="text-ink-subtle text-label">End of set</span>;
  }

  if (out.kind === "same") {
    return (
      <span className="text-ink-muted text-label" title={out.sentence}>
        {out.text}
      </span>
    );
  }

  if (out.kind === "missing") {
    const label = `No transition from ${row.track.title} to ${nextTitle}`;
    return (
      <Button
        aria-label={label}
        onPress={() =>
          // Positions as well as titles, for the timeline's reason: a set may
          // list a track twice, and the live region repeats nothing it already
          // holds.
          onAnnounce(
            `No transition from ${row.track.title} to ${nextTitle}, positions ${row.position} and ${nextPosition ?? row.position + 1}. Connect the two nodes on the canvas to plan one.`,
          )
        }
        // Dashed reads as provisional, the timeline's empty slot in a row's
        // height. Hover goes to Hairline Strong, never violet: this is not a
        // selection.
        className="border-border text-ink-subtle hover:border-border-strong hover:text-ink rounded-control inline-flex max-w-full items-center gap-1 border border-dashed px-1.5 py-0.5 text-label outline-none transition-colors"
      >
        <Plus size={11} aria-hidden="true" />
        No transition
      </Button>
    );
  }

  return (
    <span className="flex items-center gap-1">
      <PlannedTransition
        transition={out.transition}
        fromTitle={row.track.title}
        toTitle={nextTitle}
        isSelected={out.transition.id === selectedTransitionId}
        onPress={() => onSelect(out.transition.id)}
      />
      <HearMixButton
        transitionId={out.transition.id}
        about={`${row.track.title} into ${nextTitle}`}
      />
    </span>
  );
}

function PlannedTransition({
  transition,
  fromTitle,
  toTitle,
  isSelected,
  onPress,
}: {
  transition: WorkspaceTransition;
  fromTitle: string;
  toTitle: string;
  isSelected: boolean;
  onPress: () => void;
}) {
  const spec = techniqueSpec(transition.technique);
  const warnings = transition.warnings.length;
  const label =
    `${spec.label} from ${fromTitle} to ${toTitle}${barsClause(transition.bars)}` +
    (warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : "");

  return (
    <Button
      aria-label={label}
      {...(isSelected ? { "aria-current": "true" as const } : {})}
      onPress={onPress}
      className={cx(
        "rounded-control inline-flex max-w-full items-center gap-1.5 border px-1.5 py-0.5 outline-none transition-colors",
        // The timeline block's triple signal, so a selected transition reads
        // the same in both views.
        isSelected
          ? "border-accent ring-accent bg-surface-selected ring-1"
          : "border-transparent hover:border-border-strong hover:bg-surface-overlay",
      )}
    >
      <TechniqueMark spec={spec} width={20} />
      <span className="text-ink min-w-0 truncate text-label font-medium" title={spec.label}>
        {spec.label}
      </span>
      <span className="text-ink-subtle shrink-0 font-mono text-meta tabular-nums">
        {barsText(transition.bars)}
      </span>
      {warnings > 0 && (
        <span className="text-warn flex shrink-0 items-center gap-0.5 font-mono text-meta tabular-nums">
          <AlertTriangle size={10} aria-hidden="true" />
          {warnings}
        </span>
      )}
    </Button>
  );
}

/**
 * The row's warnings, each a pill carrying a glyph and a word.
 *
 * The visible word is short so the column stays a column; the sentence the
 * domain wrote is what a reader hears and what the tooltip shows. No warnings
 * renders nothing — an empty cell is the honest mark for "nothing wrong".
 */
function Warnings({ warnings }: { warnings: readonly SetListWarning[] }) {
  if (warnings.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {warnings.map((warning) => {
        // Struck through where Play will pass the song over: the same cloud
        // for both would leave that to four more letters.
        const Icon =
          warning.code === "spotify-skipped" ? CloudOff : SEVERITY_ICON[warning.severity];
        return (
          <Pill key={warning.code} tone={SEVERITY_TONE[warning.severity]} title={warning.message}>
            <Icon size={10} aria-hidden="true" />
            <span aria-hidden="true">{warning.label}</span>
            <span className="sr-only">{warning.message}</span>
          </Pill>
        );
      })}
    </span>
  );
}
