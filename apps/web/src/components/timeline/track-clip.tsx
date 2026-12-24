import {
  memo,
  type HTMLAttributes,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button } from "react-aria-components";
import { MoreHorizontal, Plus, X } from "lucide-react";

import { Bpm, CamelotKey, EnergyDots, Waveform, cx } from "../primitives.js";
import { ClipMenu, type TrimActions } from "./clip-menu.js";
import { AddEffectMenu } from "./effect-menu.js";
import { Readout } from "./readout.js";
import { cardLabel, reorderDelta, type Slot } from "../set-lane.js";
import { clockText } from "../../lib/set-clock.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import { clockTenths } from "../../lib/set-effect-text.js";
import { outOf, type Box, type Lane, type TimelineClip } from "../../lib/timeline-lanes.js";
import type { TimelineLayout } from "../../lib/timeline-layout.js";
import type { TrimEdge } from "../../lib/timeline-trim.js";
import { formatDuration, peaksAreInvented, type WorkspaceTrack } from "../../lib/workspace-data.js";

/** Below this the title goes under the number, on a line of its own, and the artist goes. */
const NARROW_CLIP = 96;
/** Below this the tempo and the key do not fit side by side. */
const STACKED_CLIP = 72;
/** What the bottom row has room for past the tempo and the key: the energy, then the length. */
const ENERGY_CLIP = 128;
const LENGTH_CLIP = 164;
/** Room for how much of the song that is, as well. */
const WHOLE_LENGTH_CLIP = 220;
/** Below this the clip's menu is beside it, with whatever else does not fit. */
const MENU_CLIP = 140;
/** Below this there is room for the number, the tempo and the key, and no words. */
const TINY_CLIP = 52;

/** An edge's grip. */
const TRIM_HANDLE_WIDTH = 8;
/** The right one starts under the buttons in that corner. */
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
  /** What one press of a key moves a point by. */
  readonly step: string;
  readonly actions: TrimActions;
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
  readonly onMove: (delta: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onAddEffect: (kind: EffectKind) => void;
  readonly trim: ClipTrimming;
}

/** The two round buttons in a clip's corner: a 24px target around an 18px mark. */
const CORNER_BUTTON = "group/corner grid size-6 place-items-center rounded-full outline-none";
const CORNER_MARK =
  "border-border bg-surface text-ink-subtle grid size-[18px] place-items-center rounded-full border transition-colors";

/**
 * One track on its deck, drawn for as long as it plays.
 *
 * The title and the readings stick to the left edge of what is on screen, so
 * a clip that is wider than the window still says what it is.
 */
export function TrackClip({
  slot,
  clip,
  layout,
  box,
  pxPerSecond,
  lane,
  total,
  hintId,
  isSelected,
  clearLeft,
  shift,
  editing,
  onSelect,
}: {
  slot: Slot;
  clip: TimelineClip;
  layout: TimelineLayout;
  box: Box;
  pxPerSecond: number;
  lane: Lane;
  total: number;
  /** The one shared description of the clip's keys; absent when they do nothing. */
  hintId: string | undefined;
  isSelected: boolean;
  /** Just clear of the gutter, in pixels from the window's left edge. */
  clearLeft: number;
  /** How far the lanes are drawn from where they are, while an edge is held. */
  shift: number;
  editing: ClipEditing | null;
  onSelect: () => void;
}) {
  const { track, index } = slot;
  const isTiny = box.width < TINY_CLIP;
  const isNarrow = box.width < NARROW_CLIP;
  /** The number and one button are all the top row has room for. */
  const isAddBeside = box.width < STACKED_CLIP;
  const isMenuBeside = box.width < MENU_CLIP;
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
  ];
  if (clip.assumed) {
    extra.push(`length unknown, drawn at an assumed ${formatDuration(clip.audioSeconds)}`);
  }

  // A clip too thin to hold its grips has them beside it, and only while it is
  // the selected one: two thin clips in a row would lay theirs over each other.
  const hasHandles = trim !== null && (!isTiny || isSelected || trim.held !== null);
  const isHandleBeside = isTiny;
  /** What does not fit on the clip goes to the side with room, clear of a grip there. */
  const beside = cx(
    "transition-opacity group-focus-within/clip:opacity-100 group-hover/clip:opacity-100",
    isSelected ? "opacity-100" : "opacity-0",
    index === total - 1
      ? cx("right-full", hasHandles && isHandleBeside && "mr-2")
      : cx("left-full", hasHandles && isHandleBeside && "ml-2"),
  );

  return (
    // Not itself draggable: a grip inside something draggable would start that
    // drag as well as its own.
    <div
      className={cx(
        "group/clip absolute",
        editing?.isDragging && "opacity-40",
        // What is beside a thin clip can be over the next one on its deck, when
        // the song between them is thin too. The numbers over a held edge go
        // over everything.
        trim !== null && trim.held !== null
          ? "z-30"
          : isSelected
            ? "z-[2]"
            : "focus-within:z-[3] hover:z-[3]",
      )}
      style={{ left: box.x, width: box.width, top: lane.top, height: lane.height }}
    >
      {/* The drag wrapper is a plain element: React Aria's `Button` does not
          forward drag-and-drop props, nor `title` or `aria-keyshortcuts`. */}
      <div
        {...editing?.dragProps}
        title={
          editing === null
            ? track.title
            : `${track.title} — drag to move, or press Alt+Left / Alt+Right. Drag an edge to trim`
        }
        {...(editing === null
          ? {}
          : {
              "aria-keyshortcuts":
                "ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Alt+ArrowLeft Alt+ArrowRight",
            })}
        data-clip-body=""
        className="rounded-card absolute inset-0"
      >
        <Button
          onPress={onSelect}
          aria-label={cardLabel(track, index + 1, total, extra)}
          {...(hintId === undefined ? {} : { "aria-describedby": hintId })}
          {...(isSelected ? { "aria-current": "true" as const } : {})}
          onKeyDown={(event) => {
            const delta = editing === null ? 0 : reorderDelta(event);
            if (delta === 0) {
              trim?.onKeyDown(event);
              return;
            }
            // The browser would otherwise scroll the lane out from under the clip.
            event.preventDefault();
            const card = event.currentTarget;
            editing!.onMove(delta);
            // The clip keeps focus across the move (it is keyed by set item),
            // but nothing scrolls it back into view at its new time.
            requestAnimationFrame(() => card.scrollIntoView({ block: "nearest", inline: "nearest" }));
          }}
          className={cx(
            // `overflow-clip`, not `hidden`: hidden makes the clip a scroll
            // container of its own, and the text inside would stick to that
            // instead of to the timeline.
            "rounded-card flex h-full w-full flex-col items-stretch gap-0.5 overflow-clip border text-left outline-none transition-colors",
            isTiny ? "p-1" : "p-1.5",
            // Dashed is provisional: the width rests on an assumed length.
            clip.assumed && "border-dashed",
            // Selection is the same triple signal the bottom panel's card
            // carries: border, tint and ring — never hue alone.
            isSelected
              ? "border-accent ring-accent bg-surface-selected ring-1"
              : "border-border bg-surface-raised hover:bg-surface-overlay hover:border-border-strong",
          )}
        >
          <span
            className={cx(
              "sticky flex w-fit max-w-full min-w-0 items-start",
              isNarrow ? "flex-col gap-0.5" : "gap-1.5",
              // Clear of the two buttons beside it.
              editing !== null && !isNarrow && (isMenuBeside ? "pr-11" : "pr-[68px]"),
            )}
            style={{ left: stickyLeft }}
            data-clip-title=""
          >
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
            {!isTiny && (
              <span className="max-w-full min-w-0">
                <span className="text-ink block truncate text-label font-medium">{track.title}</span>
                {!isNarrow && (
                  <span className="text-ink-muted block truncate text-meta">{track.artist}</span>
                )}
              </span>
            )}
          </span>

          {/* Out to the clip's own edges, so what is under a moment on the ruler
              is what is heard at it. The border is the pixel it starts after. */}
          <span className="relative -mx-1.5 min-h-0 flex-1">
            {!isTiny && (
              <SongWaveform
                track={track}
                left={-1 - Math.round(clip.inSeconds * pxPerSecond)}
                width={Math.round(clip.audioSeconds * pxPerSecond)}
                isSelected={isSelected}
              />
            )}
          </span>

          <span
            className={cx(
              "sticky flex w-fit max-w-full min-w-0 items-center",
              box.width < STACKED_CLIP ? "flex-col items-start leading-tight" : "gap-x-2",
            )}
            style={{ left: stickyLeft }}
          >
            <Bpm value={track.bpm} />
            <CamelotKey value={track.keySignature} />
            {box.width >= ENERGY_CLIP && <EnergyDots value={track.energy} size="5px" />}
            {box.width >= LENGTH_CLIP && (
              <span
                className="text-ink-subtle font-mono text-meta tabular-nums"
                title={
                  clip.assumed
                    ? `Length unknown — drawn at an assumed ${formatDuration(clip.audioSeconds)}, the median of the set's known lengths`
                    : undefined
                }
              >
                {formatDuration(played)}
                {isTrimmed && track.durationSeconds !== null && box.width >= WHOLE_LENGTH_CLIP && (
                  <span className="font-sans"> of {formatDuration(track.durationSeconds)}</span>
                )}
              </span>
            )}
          </span>
        </Button>

        {/* A sibling of the clip: a button inside a button is neither valid nor
            operable. The same 24px target as the bottom panel's. Under the
            number on a clip too narrow to hold the two side by side. */}
        {editing !== null && (
          <span
            className={cx("absolute", isTiny ? "top-6 left-0.5" : "top-0.5 right-0")}
            title={`Remove ${track.title} from the set`}
          >
            <Button
              onPress={editing.onRemove}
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
        )}

        {editing !== null && (
          <span
            className={cx(
              "absolute top-0.5",
              isAddBeside
                ? // Beside a clip too narrow to hold it, where its deck is always
                  // empty: the songs either side play on the other one. Out of
                  // sight until the clip is the one being worked on, or a long
                  // set would have a row of them belonging to nothing.
                  beside
                : "right-6",
            )}
            title={`Add an effect to ${track.title}`}
          >
            <AddEffectMenu label={`Add an effect to ${track.title}`} onChoose={editing.onAddEffect}>
              <Button aria-label={`Add an effect to ${track.title}`} className={CORNER_BUTTON}>
                <span
                  className={cx(
                    CORNER_MARK,
                    "group-hover/corner:border-border-strong group-hover/corner:text-ink",
                  )}
                >
                  <Plus size={11} aria-hidden="true" />
                </span>
              </Button>
            </AddEffectMenu>
          </span>
        )}

        {trim !== null && (
          <span
            className={cx(
              "absolute",
              isMenuBeside ? beside : "right-12",
              // Under the button above, where that one is beside the clip too.
              isAddBeside ? "top-[26px]" : "top-0.5",
            )}
            title={`Trim ${track.title}`}
          >
            <ClipMenu label={`Trim ${track.title}`} step={trim.step} actions={trim.actions}>
              <Button aria-label={`Trim ${track.title}`} className={CORNER_BUTTON}>
                <span
                  className={cx(
                    CORNER_MARK,
                    "group-hover/corner:border-border-strong group-hover/corner:text-ink",
                  )}
                >
                  <MoreHorizontal size={11} aria-hidden="true" />
                </span>
              </Button>
            </ClipMenu>
          </span>
        )}
      </div>

      {hasHandles &&
        (["in", "out"] as const).map((edge) => (
          <TrimHandle
            key={edge}
            edge={edge}
            trim={trim}
            isBeside={isHandleBeside}
            isQuiet={!isSelected}
            clearLeft={clearLeft}
          />
        ))}
    </div>
  );
}

/**
 * One edge of a clip, to drag.
 *
 * On the clip, inside its edge, so a mix's own handles in the lane beside it
 * and a neighbour's clip are never under it.
 */
function TrimHandle({
  edge,
  trim,
  isBeside,
  isQuiet,
  clearLeft,
}: {
  edge: TrimEdge;
  trim: ClipTrimming;
  isBeside: boolean;
  /** True until the clip is selected: the grip then shows under the pointer only. */
  isQuiet: boolean;
  clearLeft: number;
}) {
  const isHeld = trim.held === edge;
  const outside = isBeside ? -TRIM_HANDLE_WIDTH : 0;
  const top = edge === "out" && !isBeside ? BELOW_BUTTONS : 0;
  return (
    // Hidden from the accessibility tree: the arrow keys on the clip do this,
    // and the clip's own description says so.
    <div
      aria-hidden="true"
      data-trim-edge={edge}
      title={`Drag to change where it ${edge === "in" ? "comes in" : "goes out"}`}
      onPointerDown={(event) => trim.onGrab(event, edge)}
      {...trim.handlers}
      // `touch-none`, or a finger on the grip scrolls the timeline instead.
      className={cx(
        "group/edge absolute bottom-0 flex cursor-ew-resize touch-none items-center justify-center",
        isHeld ? "z-30" : "z-10",
      )}
      style={{
        width: TRIM_HANDLE_WIDTH,
        top,
        ...(edge === "in" ? { left: outside } : { right: outside }),
      }}
    >
      <span
        className={cx(
          "h-7 w-[3px] rounded-full transition-[background-color,opacity]",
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
