import {
  memo,
  type HTMLAttributes,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button, Tooltip, TooltipTrigger } from "react-aria-components";
import { MoreHorizontal, Plus, X } from "lucide-react";

import { Bpm, CamelotKey, EnergyDots, Waveform, cx } from "../primitives.js";
import { ClipMenu, type ClipActions } from "./clip-menu.js";
import { CueMarks, type CuePress } from "./cue-marks.js";
import { AddEffectMenu } from "./effect-menu.js";
import { Readout } from "./readout.js";
import type { TrimClip } from "./use-trim.js";
import { cardLabel, reorderDelta, type Slot } from "../set-lane.js";
import { ByHand } from "../tempo/by-hand.js";
import { openSetTempoFrom } from "../tempo/set-tempo.js";
import { clockText } from "../../lib/set-clock.js";
import { clockTenths } from "../../lib/set-effect-text.js";
import {
  ENERGY_CLIP,
  GRIP_WIDTH,
  LENGTH_CLIP,
  WHOLE_LENGTH_CLIP,
  clipFace,
  clipGrips,
  type ClipFace,
  type Grip,
  type Room,
} from "../../lib/timeline-clip-face.js";
import { barLines, barLinesText } from "../../lib/timeline-bar-lines.js";
import {
  outOf,
  type Box,
  type Lane,
  type TimeScale,
  type TimelineClip,
} from "../../lib/timeline-lanes.js";
import type { TimelineLayout } from "../../lib/timeline-layout.js";
import type { TrimEdge } from "../../lib/timeline-trim.js";
import type { SongGrid } from "../../lib/song-grid.js";
import { formatCueTime } from "../../lib/track-analysis.js";
import {
  byHandClause,
  formatDuration,
  isSetByHand,
  peaksAreInvented,
  type WorkspaceTrack,
} from "../../lib/workspace-data.js";

/** The right grip starts under the buttons in that corner. */
const BELOW_BUTTONS = 28;

/**
 * The waveform, kept from re-rendering while a mix or an edge is dragged:
 * every clip after it moves on every step, and none of them changes shape.
 */
const ClipWaveform = memo(Waveform);

/**
 * Bars for a clip's width, in steps rather than continuously. The peaks are
 * generated per count, so a count that followed the width would redraw a
 * different shape at every step of a zoom.
 */
function waveformBars(width: number): number {
  return width < 120 ? 24 : width < 320 ? 48 : width < 900 ? 96 : width < 1800 ? 192 : 512;
}

/**
 * A song's whole shape at the timeline's scale, for a box that shows part of
 * it. `left` is where its first second falls in that box, so a trim slides the
 * box over the shape and the shape itself is never drawn again.
 */
function SongWaveform({
  track,
  left,
  width,
  isSelected = false,
}: {
  track: WorkspaceTrack;
  left: number;
  width: number;
  isSelected?: boolean;
}) {
  return (
    <span className="absolute inset-y-0 flex items-center" style={{ left, width }}>
      <ClipWaveform
        trackId={track.id}
        bars={waveformBars(width)}
        energy={track.energy}
        muted={peaksAreInvented(track.source)}
        className="h-full max-h-9"
        {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
      />
    </span>
  );
}

/** Which edge is held, and everything done to where a clip comes in and goes out. */
export interface ClipTrimming {
  /** True when some of the song is trimmed off. */
  readonly isTrimmed: boolean;
  readonly held: TrimEdge | null;
  /** The numbers over the held edge, once it has moved. */
  readonly readout: string | null;
  readonly onGrab: (event: ReactPointerEvent<HTMLElement>, edge: TrimEdge) => void;
  readonly handlers: Pick<
    HTMLAttributes<HTMLElement>,
    "onPointerMove" | "onPointerUp" | "onPointerCancel"
  >;
  readonly onKeyDown: (event: KeyboardEvent<Element>) => void;
}

/** What a clip in the set can do that one half of a lone pair cannot. */
export interface ClipEditing {
  readonly dragProps: Pick<HTMLAttributes<HTMLElement>, "draggable" | "onDragStart" | "onDragEnd">;
  readonly isDragging: boolean;
  /** Everything its menu does, which is everything that can be done to it. */
  readonly actions: ClipActions;
  /** Opens that menu at a point of the window, or at the clip where there is none. */
  readonly onOpenMenu: (at: { readonly x: number; readonly y: number } | null) => void;
  readonly trim: ClipTrimming;
}

/** The round buttons in a clip's corner: a 24px target around an 18px mark. */
const CORNER_BUTTON = "group/corner grid size-6 place-items-center rounded-full outline-none";
const CORNER_MARK =
  "border-border bg-surface text-ink-subtle grid size-[18px] place-items-center rounded-full border transition-colors";
const CORNER_HOVER = "group-hover/corner:border-border-strong group-hover/corner:text-ink";

/** The one in place of a tempo that is not known. */
const TEMPO_BUTTON =
  "border-border bg-surface text-ink-muted flex h-[18px] items-center rounded-full border px-1.5 text-meta whitespace-nowrap transition-colors group-focus-visible/corner:ring-2 group-focus-visible/corner:ring-accent";
const tempoButtonText = (clipWidth: number): string =>
  clipWidth >= LENGTH_CLIP ? "Set tempo" : "Set";

/**
 * One track on its deck, drawn for as long as it plays.
 *
 * What it shows goes by its own width (`clipFace`): the title first, and the
 * buttons only where they leave it readable. The whole of the clip is one
 * button that selects it, and anything else on it is its own round button with
 * an edge around it, so a press meant for the clip can do nothing to the set.
 *
 * The title and the readings stick to the left edge of what is on screen, so
 * a clip that is wider than the window still says what it is.
 */
export function TrackClip({
  slot,
  clip,
  layout,
  box,
  room,
  scale,
  lane,
  total,
  hintId,
  isSelected,
  isCurrent,
  clearLeft,
  shift,
  editing,
  onSelect,
  onCue,
}: {
  slot: Slot;
  clip: TrimClip;
  layout: TimelineLayout;
  box: Box;
  /** What is free on its deck either side of it. */
  room: Room;
  scale: TimeScale;
  lane: Lane;
  total: number;
  /** The one shared description of the clip's keys; absent when they do nothing. */
  hintId: string | undefined;
  isSelected: boolean;
  /** Selected, and the one of its song that is meant. */
  isCurrent: boolean;
  /** Just clear of the gutter, in pixels from the window's left edge. */
  clearLeft: number;
  /** How far the lanes are drawn from where they are, while an edge is held. */
  shift: number;
  editing: ClipEditing | null;
  onSelect: () => void;
  /** The same function at every render, or every mark is drawn again at each. */
  onCue: CuePress;
}) {
  const { track, index } = slot;
  const face = clipFace(box.width);
  const isAcross = face.title === "header" || face.title === "line";
  const trim = editing?.trim ?? null;
  // Where the sticky text comes to rest. The shift moves it with the rest.
  const stickyLeft = clearLeft - shift;
  const isTrimmed = trim?.isTrimmed ?? false;
  const played = clip.assumed ? null : clip.durationSeconds;
  const extra = [
    ...(isTrimmed
      ? [
          `plays ${clip.assumed ? "" : `${clockTenths(clip.durationSeconds)}, `}from ${clockTenths(clip.inSeconds)} to ${clip.assumed ? "its end" : clockTenths(outOf(clip))}`,
        ]
      : []),
    `${lane.label}`,
    `comes in at ${clockText(clip.startSeconds, layout)}`,
    ...(isSetByHand(track, "bpm") ? ["tempo set by hand"] : []),
    ...(isSetByHand(track, "keySignature") ? ["key set by hand"] : []),
  ];
  if (clip.assumed) {
    extra.push(`length unknown, drawn at an assumed ${formatDuration(clip.audioSeconds)}`);
  }

  const grips = clipGrips(box.width, room);
  // On a clip with little to spare they are there only while it is the
  // selected one: a row of thin clips would be a row of grips.
  const hasGrips = trim !== null && (isAcross || isSelected || trim.held !== null);
  /** Where an edge's grip is, or null where there is no room for one. */
  const gripAt = (edge: TrimEdge): Grip | null =>
    (edge === "in" ? grips.start : grips.end) ??
    // Never let go of an edge that is being held, whatever happens to the room.
    (trim?.held === edge
      ? { x: edge === "in" ? -GRIP_WIDTH : box.width, width: GRIP_WIDTH }
      : null);
  const menuLabel = `Actions for ${track.title}`;
  // Where the tempo would be. A song of the demo has no server to keep one.
  const canSetTempo = editing !== null && face.hasMenu && track.bpm === null && !track.isDemo;
  const onContextMenu = (event: ReactMouseEvent<HTMLElement>) => {
    // The menus that open from the clip are inside it to React, wherever they
    // are drawn. One in there is not on the clip.
    if (editing === null || !event.currentTarget.contains(event.target as Node)) return;
    event.preventDefault();
    editing.onOpenMenu({ x: event.clientX, y: event.clientY });
  };

  return (
    // Not itself draggable: a grip inside something draggable would start that
    // drag as well as its own.
    <div
      className={cx(
        "group/clip absolute",
        editing?.isDragging && "opacity-40",
        // The numbers over a held edge go over everything.
        trim !== null && trim.held !== null
          ? "z-30"
          : isSelected
            ? "z-[2]"
            : "focus-within:z-[3] hover:z-[3]",
      )}
      style={{ left: box.x, width: box.width, top: lane.top, height: lane.height }}
    >
      {/* The drag wrapper is a plain element: React Aria's `Button` does not
          forward drag-and-drop props, nor `aria-keyshortcuts`. */}
      <div
        {...editing?.dragProps}
        {...(editing === null
          ? {}
          : {
              "aria-keyshortcuts":
                "ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Alt+ArrowLeft Alt+ArrowRight Delete Shift+F10",
              onContextMenu,
            })}
        data-clip-body=""
        className="rounded-card absolute inset-0"
      >
        <TooltipTrigger delay={400} closeDelay={0} isDisabled={trim !== null && trim.held !== null}>
          <Button
            onPress={onSelect}
            aria-label={cardLabel(track, index + 1, total, extra)}
            {...(hintId === undefined ? {} : { "aria-describedby": hintId })}
            {...(isCurrent ? { "aria-current": "true" as const } : {})}
            onKeyDown={(event) => {
              if (editing === null) return;
              // The browser has a menu key of its own on some platforms, and
              // none on a Mac, so it is asked for by name.
              if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
                event.preventDefault();
                editing.onOpenMenu(null);
                return;
              }
              const delta = reorderDelta(event);
              if (delta === 0) {
                trim?.onKeyDown(event);
                return;
              }
              // The browser would otherwise scroll the lane out from under the clip.
              event.preventDefault();
              // Each move is an edit that is saved and can be undone, so a key
              // held down is one of them and not thirty a second.
              if (event.repeat) return;
              const card = event.currentTarget;
              (delta === -1 ? editing.actions.moveEarlier : editing.actions.moveLater)?.();
              // The clip keeps focus across the move (it is keyed by set item),
              // but nothing scrolls it back into view at its new time.
              requestAnimationFrame(() =>
                card.scrollIntoView({ block: "nearest", inline: "nearest" }),
              );
            }}
            className={cx(
              // `overflow-clip`, not `hidden`: hidden makes the clip a scroll
              // container of its own, and the text inside would stick to that
              // instead of to the timeline.
              "rounded-card flex h-full w-full flex-col items-stretch gap-0.5 overflow-clip border text-left outline-none transition-colors",
              // The tempo and the key have tooltips of their own everywhere
              // else, and here they would come up over the clip's.
              "[&>*]:pointer-events-none",
              isAcross ? "p-1.5" : "px-[3px] py-1",
              // Dashed is provisional: the width rests on an assumed length.
              clip.assumed && "border-dashed",
              // Selection is the same triple signal the bottom panel's card
              // carries: border, tint and ring — never hue alone.
              isSelected
                ? "border-accent ring-accent bg-surface-selected ring-1"
                : // Of the whole clip: over one of its marks it is still the
                  // clip that is hovered.
                  "border-border bg-surface-raised group-hover/clip:bg-surface-overlay group-hover/clip:border-border-strong",
            )}
          >
            {isAcross ? (
              <Across
                track={track}
                number={index + 1}
                clip={clip}
                face={face}
                width={box.width}
                pxPerSecond={scale.pxPerSecond}
                played={played}
                isTrimmed={isTrimmed}
                isSelected={isSelected}
                hasButtons={editing !== null}
                hasTempoButton={canSetTempo}
                stickyLeft={stickyLeft}
              />
            ) : (
              <Narrow track={track} number={index + 1} face={face} isSelected={isSelected} />
            )}
          </Button>
          <ClipTooltip
            track={track}
            clip={clip}
            layout={layout}
            isTrimmed={isTrimmed}
            isEditable={editing !== null}
            pxPerSecond={isAcross ? scale.pxPerSecond : null}
            placement={clip.deck === "a" ? "top" : "bottom"}
          />
        </TooltipTrigger>

        <CueMarks clip={clip} scale={scale} onPress={onCue} />

        {canSetTempo && (
          <span className="pointer-events-none absolute inset-x-1.5 bottom-0.5 flex">
            <Button
              aria-label={`Set the tempo of ${track.title}`}
              onPress={({ target }) => {
                const body = target.closest("[data-clip-body]");
                openSetTempoFrom(track.id, () => body?.querySelector("button") ?? null);
              }}
              className="group/corner pointer-events-auto sticky z-[11] flex h-6 items-center outline-none"
              style={{ left: stickyLeft }}
            >
              <span className={cx(TEMPO_BUTTON, CORNER_HOVER)}>{tempoButtonText(box.width)}</span>
            </Button>
          </span>
        )}

        {/* Siblings of the clip: a button inside a button is neither valid nor
            operable. The same 24px target as the bottom panel's. */}
        {editing !== null && face.hasMenu && (
          <span className="absolute top-0.5 right-0 flex">
            <span title={menuLabel}>
              <ClipMenu label={menuLabel} actions={editing.actions}>
                <Button aria-label={menuLabel} className={CORNER_BUTTON}>
                  <span className={cx(CORNER_MARK, CORNER_HOVER)}>
                    <MoreHorizontal size={11} aria-hidden="true" />
                  </span>
                </Button>
              </ClipMenu>
            </span>
            {face.hasButtons && (
              <>
                <span title={`Add an effect to ${track.title}`}>
                  <AddEffectMenu
                    label={`Add an effect to ${track.title}`}
                    onChoose={editing.actions.addEffect}
                  >
                    <Button aria-label={`Add an effect to ${track.title}`} className={CORNER_BUTTON}>
                      <span className={cx(CORNER_MARK, CORNER_HOVER)}>
                        <Plus size={11} aria-hidden="true" />
                      </span>
                    </Button>
                  </AddEffectMenu>
                </span>
                <span title={`Remove ${track.title} from the set`}>
                  <Button
                    onPress={({ pointerType }) =>
                      editing.actions.remove(pointerType === "keyboard" || pointerType === "virtual")
                    }
                    aria-label={`Remove ${track.title} from the set`}
                    className={CORNER_BUTTON}
                  >
                    <span
                      className={cx(
                        CORNER_MARK,
                        "group-hover/corner:border-danger group-hover/corner:text-danger",
                      )}
                    >
                      <X size={11} aria-hidden="true" />
                    </span>
                  </Button>
                </span>
              </>
            )}
          </span>
        )}
      </div>

      {hasGrips &&
        (["in", "out"] as const).map((edge) => {
          const grip = gripAt(edge);
          return (
            grip !== null && (
              <TrimHandle
                key={edge}
                edge={edge}
                grip={grip}
                trim={trim}
                top={edge === "out" && face.hasMenu ? BELOW_BUTTONS : 0}
                isHugging={!grips.isBeside && !isAcross}
                isQuiet={!isSelected}
                clearLeft={clearLeft}
                onContextMenu={onContextMenu}
              />
            )
          );
        })}
    </div>
  );
}

/* ---------------------------------------------------------------- faces -- */

/** Visible only: the position heads the accessible name. */
function Position({ number, isSelected }: { number: number; isSelected: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cx(
        "grid h-[18px] min-w-[18px] shrink-0 place-items-center rounded-full border px-1 font-mono text-meta font-semibold tabular-nums",
        isSelected
          ? "border-accent bg-accent-strong text-white"
          : "border-border bg-surface text-ink-muted",
      )}
    >
      {number}
    </span>
  );
}

/** A clip wide enough to be read across: title, waveform, readings. */
function Across({
  track,
  number,
  clip,
  face,
  width,
  pxPerSecond,
  played,
  isTrimmed,
  isSelected,
  hasButtons,
  hasTempoButton,
  stickyLeft,
}: {
  track: WorkspaceTrack;
  number: number;
  clip: TrimClip;
  face: ClipFace;
  width: number;
  pxPerSecond: number;
  /** Null when the length is not known. */
  played: number | null;
  isTrimmed: boolean;
  isSelected: boolean;
  /** False where there is nothing in the corner to keep clear of. */
  hasButtons: boolean;
  /** True when the button that sets the tempo is drawn over where that would be. */
  hasTempoButton: boolean;
  stickyLeft: number;
}) {
  const isHeader = face.title === "header";
  const grid = clip.grid ?? null;
  const bars = grid?.isByHand ? null : barLines(grid, clip, pxPerSecond, 1);
  return (
    <>
      <span
        className={cx(
          "sticky flex w-fit max-w-full min-w-0 items-start",
          isHeader ? "gap-1.5" : "flex-col gap-0.5",
          // Clear of the buttons beside it.
          isHeader && hasButtons && (face.hasButtons ? "pr-[68px]" : "pr-5"),
        )}
        style={{ left: stickyLeft }}
        data-clip-title=""
      >
        <Position number={number} isSelected={isSelected} />
        <span className="max-w-full min-w-0">
          <span className="text-ink block truncate text-label font-medium">{track.title}</span>
          {isHeader && (
            <span className="text-ink-muted block truncate text-meta">{track.artist}</span>
          )}
        </span>
      </span>

      {/* Out to the clip's own edges, so what is under a moment on the ruler
          is what is heard at it. The border is the pixel it starts after. */}
      <span
        className="relative -mx-1.5 min-h-0 flex-1"
        style={bars === null ? undefined : { background: bars }}
      >
        {grid?.isByHand && <BarsByHand grid={grid} clip={clip} pxPerSecond={pxPerSecond} />}
        <SongWaveform
          track={track}
          left={-1 - Math.round(clip.inSeconds * pxPerSecond)}
          width={Math.round(clip.audioSeconds * pxPerSecond)}
          isSelected={isSelected}
        />
      </span>

      <span
        className="sticky flex w-fit max-w-full min-w-0 items-center gap-x-2"
        style={{ left: stickyLeft }}
      >
        {hasTempoButton ? (
          // Its room in the line. The button itself cannot be inside this one.
          <span aria-hidden="true" className={cx(TEMPO_BUTTON, "invisible")}>
            {tempoButtonText(width)}
          </span>
        ) : (
          <ByHand track={track} field="bpm">
            <Bpm value={track.bpm} />
          </ByHand>
        )}
        <ByHand track={track} field="keySignature">
          <CamelotKey value={track.keySignature} />
        </ByHand>
        {width >= ENERGY_CLIP && <EnergyDots value={track.energy} size="5px" />}
        {width >= LENGTH_CLIP && (
          <span className="text-ink-subtle font-mono text-meta tabular-nums">
            {formatDuration(played)}
            {isTrimmed && track.durationSeconds !== null && width >= WHOLE_LENGTH_CLIP && (
              <span className="font-sans"> of {formatDuration(track.durationSeconds)}</span>
            )}
          </span>
        )}
      </span>
    </>
  );
}

/** `barLines` draws the bars of a grid that was read, and none for any other. */
const asDrawn = (grid: SongGrid | null): SongGrid | null =>
  grid?.isByHand ? { ...grid, isRead: true } : grid;

/**
 * The bars of a song that were counted from a first beat the DJ set: the same
 * lines, and dashed. They are as exact as whoever set it was, and a small error
 * in a tempo adds up over a song, which lines read from the file do not have.
 */
function BarsByHand({
  grid,
  clip,
  pxPerSecond,
}: {
  grid: SongGrid;
  clip: TrimClip;
  pxPerSecond: number;
}) {
  const bars = barLines(asDrawn(grid), clip, pxPerSecond, 1);
  return bars === null ? null : (
    <span
      aria-hidden="true"
      data-bars-by-hand=""
      className="absolute inset-0 [mask-image:repeating-linear-gradient(0deg,black_0_4px,transparent_4px_8px)]"
      style={{ background: bars }}
    />
  );
}

/** The tempo and the key with nothing around them, where there is room for no more. */
function Readings({ track }: { track: WorkspaceTrack }) {
  return (
    <>
      <span className="text-bpm">{track.bpm === null ? "—" : Math.round(track.bpm)}</span>{" "}
      <span className="text-key">{track.keySignature ?? "—"}</span>
    </>
  );
}

/**
 * A clip with no width to spare: its number, and its title in whichever way
 * holds the most of it. The waveform goes, because a dozen bars of one say
 * nothing that a dozen letters of the title would not say better.
 *
 * The clip is 96px tall whatever its length. Written down it, as on the spine
 * of a record, a title has room for a dozen letters where its width has room
 * for four.
 */
function Narrow({
  track,
  number,
  face,
  isSelected,
}: {
  track: WorkspaceTrack;
  number: number;
  face: ClipFace;
  isSelected: boolean;
}) {
  if (face.title === "none") return null;
  if (face.title === "wrapped") {
    return (
      <span className="flex min-h-0 flex-1 flex-col items-start gap-0.5" data-clip-title="">
        <Position number={number} isSelected={isSelected} />
        {/* A word longer than the line is broken rather than cut short: more of
            it can be read. */}
        <span className="text-ink line-clamp-3 text-label font-medium [overflow-wrap:anywhere] hyphens-auto">
          {track.title}
        </span>
        <span className="mt-auto font-mono text-meta whitespace-nowrap tabular-nums">
          <Readings track={track} />
        </span>
      </span>
    );
  }
  return (
    <span className="flex min-h-0 flex-1 flex-col items-center gap-1" data-clip-title="">
      <Position number={number} isSelected={isSelected} />
      {/* A column in this writing mode runs from right to left. */}
      <span className="flex min-h-0 flex-1 flex-col justify-center [writing-mode:vertical-rl]">
        <span className="text-ink max-h-full truncate text-label font-medium">{track.title}</span>
        {face.hasReadings && (
          <span className="max-h-full font-mono text-meta whitespace-nowrap tabular-nums">
            <Readings track={track} />
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * Everything a clip may have been too narrow to say.
 *
 * On hover and on keyboard focus. It accompanies the clip's name, which has
 * all of it already, and is out of the way of the pointer: what is under it is
 * the next thing to press.
 */
function ClipTooltip({
  track,
  clip,
  layout,
  isTrimmed,
  isEditable,
  pxPerSecond,
  placement,
}: {
  track: WorkspaceTrack;
  clip: TrimClip;
  layout: TimelineLayout;
  isTrimmed: boolean;
  isEditable: boolean;
  /** Null for a clip too narrow to have its waveform, and the lines behind it. */
  pxPerSecond: number | null;
  placement: "top" | "bottom";
}) {
  const whole = formatDuration(track.durationSeconds);
  const grid = clip.grid ?? null;
  const bars = [
    grid?.isByHand && track.firstBeatSeconds != null
      ? `Bars counted from ${formatCueTime(track.firstBeatSeconds * 1000)}, set by hand`
      : null,
    pxPerSecond === null ? null : barLinesText(asDrawn(grid), clip, pxPerSecond),
  ].filter((text) => text !== null);
  return (
    <Tooltip
      offset={6}
      placement={placement}
      className="border-border bg-surface-overlay text-ink rounded-control pointer-events-none z-50 max-w-72 border px-2 py-1.5 text-label shadow-lg"
    >
      <span className="block font-medium">{track.title}</span>
      <span className="text-ink-muted block">{track.artist}</span>
      <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="text-bpm font-mono tabular-nums">
          {track.bpm === null ? "—" : track.bpm.toFixed(1)}
          <span className="font-sans"> BPM{byHandClause(track, "bpm")}</span>
        </span>
        <span className="text-key font-mono tabular-nums">
          {track.keySignature ?? "—"}
          <span className="font-sans">{byHandClause(track, "keySignature")}</span>
        </span>
        <span>
          {clip.assumed
            ? `length not known, drawn at ${formatDuration(clip.audioSeconds)}`
            : isTrimmed
              ? `plays ${clockTenths(clip.durationSeconds)} of ${whole}`
              : `plays ${whole}`}
        </span>
        <span className="text-ink-muted">in at {clockText(clip.startSeconds, layout)}</span>
      </span>
      {bars.length > 0 && <span className="text-ink-muted mt-1 block">{bars.join(". ")}</span>}
      {isEditable && (
        <span className="text-ink-subtle mt-1 block text-meta">
          Drag to move it, or an edge to trim it. Right-click for more.
        </span>
      )}
    </Tooltip>
  );
}

/* ---------------------------------------------------------------- grips -- */

/**
 * One edge of a clip, to drag.
 *
 * On the clip, inside its edge, so a mix's own handles in the lane beside it
 * and a neighbour's clip are never under it. A press on one that goes nowhere
 * selects the clip, as a press on the rest of it does.
 */
function TrimHandle({
  edge,
  grip,
  trim,
  top,
  isHugging,
  isQuiet,
  clearLeft,
  onContextMenu,
}: {
  edge: TrimEdge;
  grip: Grip;
  trim: ClipTrimming;
  /** Pixels at the top left to the buttons in that corner. */
  top: number;
  /** True on a narrow clip, where the mark is against the edge and off the text. */
  isHugging: boolean;
  /** True until the clip is selected: the grip then shows under the pointer only. */
  isQuiet: boolean;
  clearLeft: number;
  /** A right-click on it is one on its clip, which it lies over. */
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
}) {
  const isHeld = trim.held === edge;
  return (
    // Hidden from the accessibility tree: the arrow keys on the clip do this,
    // and the clip's own description says so.
    <div
      aria-hidden="true"
      data-trim-edge={edge}
      title={`Drag to change where it ${edge === "in" ? "comes in" : "goes out"}`}
      onPointerDown={(event) => trim.onGrab(event, edge)}
      {...trim.handlers}
      onContextMenu={onContextMenu}
      // `touch-none`, or a finger on the grip scrolls the timeline instead.
      className={cx(
        "group/edge absolute bottom-0 flex cursor-ew-resize touch-none items-center",
        !isHugging ? "justify-center" : edge === "in" ? "justify-start" : "justify-end",
        isHeld ? "z-30" : "z-10",
      )}
      style={{ left: grip.x, width: grip.width, top }}
    >
      <span
        className={cx(
          "h-7 rounded-full transition-[background-color,opacity]",
          isHugging ? "w-[2px]" : "w-[3px]",
          isHeld ? "bg-ink" : "bg-border-strong group-hover/edge:bg-ink",
          isQuiet && !isHeld && "opacity-0 group-hover/clip:opacity-100",
        )}
        // Level with the other grip, though this one starts lower.
        style={{ marginTop: -top }}
      />
      {isHeld && trim.readout !== null && (
        <Readout text={trim.readout} clearLeft={clearLeft} testId="trim-readout" />
      )}
    </div>
  );
}

/**
 * The audio trimmed off either end of a clip, where it would be if it played.
 *
 * Only for the clip being worked on, and only a hint: dashed and faint, under
 * every clip, and nothing to press. It is there so that pulling an edge back
 * out is pulling it towards something.
 */
export function TrimmedAway({
  track,
  clip,
  box,
  lane,
  pxPerSecond,
}: {
  track: WorkspaceTrack;
  clip: TimelineClip;
  box: Box;
  lane: Lane;
  pxPerSecond: number;
}) {
  const before = Math.round(clip.inSeconds * pxPerSecond);
  // With the song's length not known, what is after the out point is not
  // either, and there may be nothing there.
  const whole = Math.round(clip.audioSeconds * pxPerSecond);
  const after = track.durationSeconds === null ? 0 : whole - before - box.width;
  const sides = [
    { edge: "in", x: box.x - before, width: before, left: 0 },
    { edge: "out", x: box.x + box.width, width: after, left: -before - box.width },
  ];
  return sides
    .filter(({ width }) => width > 1)
    .map(({ edge, x, width, left }) => (
      <div
        key={edge}
        aria-hidden="true"
        data-trimmed-away={edge}
        className="border-border-strong rounded-card pointer-events-none absolute overflow-clip border border-dashed opacity-45"
        style={{ left: x, width, top: lane.top, height: lane.height }}
      >
        <span className="absolute inset-x-0 top-1/2 h-9 -translate-y-1/2">
          <SongWaveform track={track} left={left - 1} width={whole} />
        </span>
      </div>
    ));
}
