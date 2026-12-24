import { memo, type HTMLAttributes } from "react";
import { Button } from "react-aria-components";
import { Plus, X } from "lucide-react";

import { Bpm, CamelotKey, EnergyDots, Waveform, cx } from "../primitives.js";
import { AddEffectMenu } from "./effect-menu.js";
import { cardLabel, reorderDelta, type Slot } from "../set-lane.js";
import { clockText } from "../../lib/set-clock.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import type { Box, Lane, TimelineClip } from "../../lib/timeline-lanes.js";
import type { TimelineLayout } from "../../lib/timeline-layout.js";
import { formatDuration, peaksAreInvented } from "../../lib/workspace-data.js";

/** Below this the title goes under the number, on a line of its own, and the artist goes. */
const NARROW_CLIP = 96;
/** Below this the tempo and the key do not fit side by side. */
const STACKED_CLIP = 72;
/** What the bottom row has room for past the tempo and the key: the energy, then the length. */
const ENERGY_CLIP = 128;
const LENGTH_CLIP = 164;
/** Below this there is room for the number, the tempo and the key, and no words. */
const TINY_CLIP = 52;

/**
 * The waveform, kept from re-rendering while a mix is dragged: every clip
 * after it moves on every step, and none of them changes shape.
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

/** What a clip in the set can do that one half of a lone pair cannot. */
export interface ClipEditing {
  readonly dragProps: Pick<HTMLAttributes<HTMLElement>, "draggable" | "onDragStart" | "onDragEnd">;
  readonly isDragging: boolean;
  readonly onMove: (delta: -1 | 1) => void;
  readonly onRemove: () => void;
  readonly onAddEffect: (kind: EffectKind) => void;
}

/** The two round buttons in a clip's corner: a 24px target around an 18px mark. */
const CORNER_BUTTON = "group/corner grid size-6 place-items-center rounded-full outline-none";
const CORNER_MARK =
  "border-border bg-surface text-ink-subtle grid size-[18px] place-items-center rounded-full border transition-colors";

/**
 * One track on its deck, drawn for its whole length.
 *
 * The title and the readings stick to the left edge of what is on screen, so
 * a clip that is wider than the window still says what it is.
 */
export function TrackClip({
  slot,
  clip,
  layout,
  box,
  lane,
  total,
  hintId,
  isSelected,
  stickyLeft,
  editing,
  onSelect,
}: {
  slot: Slot;
  clip: TimelineClip;
  layout: TimelineLayout;
  box: Box;
  lane: Lane;
  total: number;
  /** The one shared description of the reorder keys; absent when they do nothing. */
  hintId: string | undefined;
  isSelected: boolean;
  /** Where the sticky text comes to rest: just clear of the gutter. */
  stickyLeft: number;
  editing: ClipEditing | null;
  onSelect: () => void;
}) {
  const { track, index } = slot;
  const isTiny = box.width < TINY_CLIP;
  const isNarrow = box.width < NARROW_CLIP;
  /** The number and one button are all the top row has room for. */
  const isAddBeside = box.width < STACKED_CLIP;
  const extra = [`${lane.label}`, `comes in at ${clockText(clip.startSeconds, layout)}`];
  if (clip.assumed) {
    extra.push(`length unknown, drawn at an assumed ${formatDuration(clip.durationSeconds)}`);
  }

  return (
    // The drag wrapper is a plain element: React Aria's `Button` does not
    // forward drag-and-drop props, nor `title` or `aria-keyshortcuts`.
    <div
      {...editing?.dragProps}
      title={
        editing === null
          ? track.title
          : `${track.title} — drag to move, or press Alt+Left / Alt+Right`
      }
      {...(editing === null ? {} : { "aria-keyshortcuts": "Alt+ArrowLeft Alt+ArrowRight" })}
      className={cx("group/clip rounded-card absolute", editing?.isDragging && "opacity-40")}
      style={{ left: box.x, width: box.width, top: lane.top, height: lane.height }}
    >
      <Button
        onPress={onSelect}
        aria-label={cardLabel(track, index + 1, total, extra)}
        {...(hintId === undefined ? {} : { "aria-describedby": hintId })}
        {...(isSelected ? { "aria-current": "true" as const } : {})}
        onKeyDown={(event) => {
          const delta = editing === null ? 0 : reorderDelta(event);
          if (delta === 0) return;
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
            editing !== null && !isNarrow && "pr-11",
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

        <span className="flex min-h-0 flex-1 items-center">
          {!isTiny && (
            <ClipWaveform
              trackId={track.id}
              bars={waveformBars(box.width)}
              energy={track.energy}
              muted={peaksAreInvented(track.source)}
              className="h-full max-h-9"
              {...(isSelected ? { color: "var(--color-waveform-active)" } : {})}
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
                  ? `Length unknown — drawn at an assumed ${formatDuration(clip.durationSeconds)}, the median of the set's known lengths`
                  : undefined
              }
            >
              {formatDuration(track.durationSeconds)}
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
                cx(
                  "transition-opacity group-focus-within/clip:opacity-100 group-hover/clip:opacity-100",
                  isSelected ? "opacity-100" : "opacity-0",
                  index === total - 1 ? "right-full" : "left-full",
                )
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
    </div>
  );
}
