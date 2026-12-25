import type { PointerEvent as ReactPointerEvent } from "react";
import { Button } from "react-aria-components";
import { AlertTriangle, ChevronDown, Plus, Scissors } from "lucide-react";

import { TechniqueMark, cx } from "../primitives.js";
import type { Slot } from "../set-lane.js";
import { KeptInZoom } from "./as-it-was.js";
import { Readout } from "./readout.js";
import { TechniqueMenu } from "./technique-menu.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import type { MixSide } from "../../lib/set-effects-layout.js";
import type { Box, Lane } from "../../lib/timeline-lanes.js";
import {
  COMPACT_LABEL_WIDTH,
  MIX_HANDLE_WIDTH,
  mixLengthText,
  type MixControl,
  type MixSpan,
} from "../../lib/timeline-mix.js";
import { withSnap } from "../../lib/timeline-snap.js";
import {
  barCount,
  TECHNIQUE_COLOR,
  isUnsetBars,
  techniqueSpec,
  type TechniqueSpec,
  type WorkspaceTransition,
} from "../../lib/workspace-data.js";

/** Which end of a mix is being dragged: where the next track starts, or this one ends. */
export type MixEdge = "start" | "end";

/** The menu's button inside a label. */
const MENU_WIDTH = 24;
/** Kept between a label and the right edge of the window. */
const LABEL_MARGIN = 8;
/** Average advance of the label's 11px and 10px text, a little generously. */
const LABEL_CHAR = 6.2;
const META_CHAR = 5.7;

/** "Blend · 16 bars", or that the length has not been chosen. */
function lengthText(bars: number | null): string {
  return isUnsetBars(bars) ? "no length" : barCount(bars!);
}

/**
 * How wide a mix's label wants to be, on one line and on two.
 *
 * Estimated from the text rather than measured: it decides which of three
 * layouts to draw, and measuring would mean drawing first and choosing after.
 */
export function mixLabelWidths(
  transition: WorkspaceTransition | null,
  isCut: boolean,
): { full: number; stacked: number } {
  if (transition === null) return { full: 92, stacked: 60 };
  const word = techniqueSpec(transition.technique).label;
  const length = lengthText(transition.bars);
  const extras = (transition.warnings.length > 0 ? 24 : 0) + (isCut ? 88 : 0);
  return {
    full: Math.ceil(24 + (word.length + length.length + 3) * LABEL_CHAR + extras + MENU_WIDTH + 10),
    stacked: Math.ceil(
      Math.max(
        word.length * META_CHAR,
        length.length * META_CHAR + (isCut ? 14 : 0) + (transition.warnings.length > 0 ? 22 : 0),
      ) + 10,
    ),
  };
}

/* ---------------------------------------------------------------- shape -- */

/**
 * The mix itself, at exactly the overlap: the technique's hue and its dash.
 *
 * Inside it, what Play does across that time. Two levels crossing where it
 * blends, one line down the middle where it cuts.
 */
function MixShape({
  spec,
  width,
  height,
  isCut,
}: {
  spec: TechniqueSpec;
  width: number;
  height: number;
  isCut: boolean;
}) {
  const color = TECHNIQUE_COLOR[spec.family];
  const middle = width / 2;
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden="true"
      className="absolute inset-0"
    >
      {width < 6 ? (
        // Too thin for an outline to be anything but two lines on top of each
        // other: one stroke, still in the technique's dash.
        <line
          x1={middle}
          y1={1}
          x2={middle}
          y2={height - 1}
          stroke={color}
          strokeWidth={Math.max(2, width)}
          strokeDasharray={spec.dash ?? undefined}
        />
      ) : (
        <>
          <rect
            x={1}
            y={1}
            width={width - 2}
            height={height - 2}
            rx={4}
            fill={color}
            fillOpacity={0.16}
            stroke={color}
            strokeWidth={2}
            strokeDasharray={spec.dash ?? undefined}
          />
          {width >= 24 &&
            (isCut ? (
              <line
                x1={middle}
                y1={4}
                x2={middle}
                y2={height - 4}
                stroke={color}
                strokeOpacity={0.6}
                strokeWidth={1.5}
              />
            ) : (
              <g fill="none" stroke={color} strokeOpacity={0.4} strokeWidth={1.25}>
                {/* Equal power, as the player fades: the two cross high. */}
                <path d={`M3 5 Q${width * 0.62} 7 ${width - 3} ${height - 5}`} />
                <path d={`M3 ${height - 5} Q${width * 0.38} 7 ${width - 3} 5`} />
              </g>
            ))}
        </>
      )}
    </svg>
  );
}

/* --------------------------------------------------------------- handle -- */

function EdgeHandle({
  edge,
  x,
  isBeside,
  isActive,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
}: {
  edge: MixEdge;
  x: number;
  /** True when it sits beside the label rather than on the block's own edge. */
  isBeside: boolean;
  isActive: boolean;
} & MixDragHandlers) {
  return (
    // Hidden from the accessibility tree: the arrow keys on the mix do this,
    // and the mix's own description says so.
    <div
      aria-hidden="true"
      data-mix-edge={edge}
      title="Drag to change the length of the mix"
      onPointerDown={(event) => onPointerDown(event, edge)}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      // `touch-none`, or a finger on the handle scrolls the timeline instead.
      className={cx(
        "group/edge absolute inset-y-0 z-10 flex cursor-ew-resize touch-none items-center",
        !isBeside ? "justify-center" : edge === "start" ? "justify-end pr-px" : "justify-start pl-px",
      )}
      style={{ left: x, width: MIX_HANDLE_WIDTH }}
    >
      <span
        className={cx(
          "h-7 w-[3px] rounded-full transition-colors",
          isActive ? "bg-ink" : "bg-border group-hover/edge:bg-ink",
        )}
      />
    </div>
  );
}

export interface MixDragHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>, edge: MixEdge) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
}

/* ---------------------------------------------------------------- block -- */

/**
 * The planned mix between two tracks, between the two decks.
 *
 * Drawn at exactly the time both are playing, so its width *is* its length.
 * Triple-encoded like the graph edge it is: hue, dash, and the technique as a
 * word. Where the word does not fit, it stays in the name and the tooltip.
 */
export function TransitionBlock({
  from,
  to,
  transition,
  span,
  block,
  control,
  lane,
  cut,
  isSelected,
  isDropTarget,
  draggingEdge,
  snappedTo,
  clearLeft,
  shift,
  describedBy,
  drag,
  onSelect,
  onChooseTechnique,
  onAddEffect,
  onStep,
}: {
  from: Slot;
  to: Slot;
  /** With the length being dragged, while it is. */
  transition: WorkspaceTransition;
  span: MixSpan;
  /** Exactly the overlap. */
  block: Box;
  /** The press target and the handles around it. */
  control: MixControl;
  lane: Lane;
  /** Why Play makes a cut of this one, or null when it blends it. */
  cut: string | null;
  isSelected: boolean;
  isDropTarget: boolean;
  draggingEdge: MixEdge | null;
  /** What the held edge is at, or nearest to: "at the cursor". */
  snappedTo: string | null;
  /** Pixels at the left of the window that the lanes' names cover. */
  clearLeft: number;
  /** How far the lanes are moved over while an edge is held. */
  shift: number;
  describedBy: string;
  drag: MixDragHandlers;
  onSelect: () => void;
  onChooseTechnique: (technique: string) => void;
  /** Lays an effect over the whole mix. Null where there is no set to lay it in. */
  onAddEffect: ((kind: EffectKind, side: MixSide) => void) | null;
  onStep: (direction: -1 | 1, stride: "bar" | "stop") => void;
}) {
  const spec = techniqueSpec(transition.technique);
  const warnings = transition.warnings.length;
  const { size, body } = control;
  // Never let go of an edge that is being held, whatever happens to the room.
  const handles =
    control.handles ??
    (draggingEdge === null
      ? null
      : { startX: body.x - MIX_HANDLE_WIDTH, endX: body.x + body.width });
  // On the block's own edges, half of each grip is over the block.
  const isGripOver = handles !== null && handles.startX + MIX_HANDLE_WIDTH > body.x;
  // Longer than the two tracks have room for: drawn, and played, shorter.
  const isCapped = !isUnsetBars(transition.bars) && transition.bars! > span.longestBars;
  const name =
    `${spec.label} from ${from.track.title} to ${to.track.title}${isUnsetBars(transition.bars) ? ", length not set" : `, ${barCount(transition.bars!)}`}` +
    (warnings > 0 ? `, ${warnings} warning${warnings === 1 ? "" : "s"}` : "");
  const notes = [
    ...(isCapped
      ? [
          `Longer than these tracks have room for, so it is drawn at ${barCount(span.longestBars)}, half of the shorter one`,
        ]
      : []),
    ...(cut === null ? [] : [cut]),
  ];
  const title = [name, ...notes].join(". ");
  const menuLabel = `Change the technique from ${from.track.title} to ${to.track.title}`;

  const warningMark = warnings > 0 && (
    <span className="text-warn inline-flex items-center gap-px font-mono text-meta tabular-nums">
      <AlertTriangle size={9} />
      {warnings}
    </span>
  );

  return (
    <div
      data-mix={span.position}
      data-transition={transition.id}
      className="absolute z-10"
      style={{ left: body.x, width: body.width, top: lane.top, height: lane.height }}
    >
      <div
        className={cx(
          "rounded-control absolute inset-y-0",
          isSelected && "ring-accent bg-surface-selected ring-2",
        )}
        style={{ left: block.x - body.x, width: block.width }}
      >
        <MixShape spec={spec} width={block.width} height={lane.height} isCut={cut !== null} />
      </div>

      {/* The press target is the whole block, and the label where that is
          wider. It is empty: the label is drawn over it, because the label
          holds the menu's button and a button cannot hold another. */}
      <span className="absolute inset-0 flex" title={title}>
        <KeptInZoom look={[transition, span, title, describedBy, isSelected, isDropTarget]}>
          <Button
            data-mix-body=""
            onPress={onSelect}
            aria-label={title}
            aria-describedby={describedBy}
            {...(isSelected ? { "aria-current": "true" as const } : {})}
            onKeyDown={(event) => {
              if (event.altKey || event.metaKey || event.ctrlKey) return;
              const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (direction === 0) return;
              // The browser would scroll the timeline instead.
              event.preventDefault();
              onStep(direction, event.shiftKey ? "stop" : "bar");
            }}
            className={cx(
              "rounded-control w-full outline-none",
              isDropTarget && "outline-ink outline-2 outline-offset-2 outline-dashed",
            )}
          />
        </KeptInZoom>
      </span>

      {/* In the middle, or as near to it as is on screen: zoomed in, a mix is
          wider than the window, and its technique is what it is read by. */}
      <span
        className="pointer-events-none absolute inset-0 flex items-center justify-center"
        style={isGripOver ? { paddingInline: MIX_HANDLE_WIDTH / 2 } : undefined}
      >
        <KeptInZoom
          look={[transition, span, from, to, cut, size, isSelected, clearLeft, shift, onAddEffect === null]}
        >
          <span
            data-mix-label=""
            className={cx(
              "rounded-control sticky flex shrink-0 items-center justify-center border",
              isSelected ? "border-accent bg-surface-selected" : "border-border bg-surface",
              size === "full" ? "h-7 gap-1.5 pl-2" : "flex-col gap-px pt-1",
            )}
            style={{
              left: clearLeft - shift,
              right: LABEL_MARGIN + shift,
              ...(size === "compact" ? { width: COMPACT_LABEL_WIDTH } : {}),
            }}
          >
            <span
              aria-hidden="true"
              className={cx(
                "flex items-center justify-center",
                size === "full" ? "gap-1.5" : "flex-col gap-px",
                size === "stacked" && "px-1",
              )}
            >
              {size === "full" ? (
                <>
                  <TechniqueMark spec={spec} />
                  <span className="text-ink text-label font-medium whitespace-nowrap">
                    {spec.label}
                    <span className="text-ink-muted font-normal"> · {lengthText(transition.bars)}</span>
                  </span>
                  {cut !== null && (
                    <span className="text-ink-muted inline-flex items-center gap-1 text-meta whitespace-nowrap">
                      <Scissors size={10} />
                      plays as a cut
                    </span>
                  )}
                  {warningMark}
                </>
              ) : size === "stacked" ? (
                <>
                  <span className="text-ink text-meta leading-tight font-medium whitespace-nowrap">
                    {spec.label}
                  </span>
                  <span className="text-ink-muted inline-flex items-center gap-1 text-meta leading-tight whitespace-nowrap tabular-nums">
                    {lengthText(transition.bars)}
                    {cut !== null && <Scissors size={9} />}
                    {warningMark}
                  </span>
                </>
              ) : (
                <>
                  <TechniqueMark spec={spec} width={20} />
                  {/* The number alone: "bars" is in the name, and this is a
                      mix's width, not a sentence's. Absence stays a dash. */}
                  <span className="text-ink font-mono text-meta leading-tight tabular-nums">
                    {isUnsetBars(transition.bars) ? "—" : transition.bars}
                  </span>
                  {cut !== null && <Scissors size={9} className="text-ink-muted" />}
                  {warnings > 0 && <AlertTriangle size={9} className="text-warn" />}
                </>
              )}
            </span>

            <span className="pointer-events-auto flex" title={menuLabel}>
              <TechniqueMenu
                label={menuLabel}
                current={transition.technique}
                transitionId={transition.id}
                effects={
                  onAddEffect === null
                    ? null
                    : {
                        out: from.track.title,
                        in: to.track.title,
                        refusal:
                          span.endSeconds > span.startSeconds
                            ? null
                            : "This mix has no length yet, so there is nothing to lay one over.",
                        onAdd: onAddEffect,
                      }
                }
                onChoose={onChooseTechnique}
              >
                <Button
                  aria-label={menuLabel}
                  className="text-ink-muted hover:bg-surface-hover hover:text-ink rounded-control grid h-5 w-6 place-items-center outline-none transition-colors"
                >
                  <ChevronDown size={12} aria-hidden="true" />
                </Button>
              </TechniqueMenu>
            </span>
          </span>
        </KeptInZoom>
      </span>

      {handles !== null && (
        <>
          <EdgeHandle
            edge="start"
            x={handles.startX - body.x}
            isBeside={handles.startX + MIX_HANDLE_WIDTH <= body.x}
            isActive={draggingEdge === "start"}
            {...drag}
          />
          <EdgeHandle
            edge="end"
            x={handles.endX - body.x}
            isBeside={handles.endX >= body.x + body.width}
            isActive={draggingEdge === "end"}
            {...drag}
          />
        </>
      )}

      {/* The length under the pointer, over everything while it is dragged. */}
      {draggingEdge !== null && !isUnsetBars(transition.bars) && (
        <Readout
          testId="mix-length"
          clearLeft={clearLeft}
          text={withSnap(mixLengthText(transition.bars!, span.secondsPerBar), snappedTo)}
        />
      )}
    </div>
  );
}

/* ----------------------------------------------------------------- slot -- */

/**
 * Two neighbours with no transition between them.
 *
 * Dashed is provisional, as everywhere. Pressing it offers the techniques, and
 * a chip dropped on it does the same as choosing one.
 */
export function EmptyMixSlot({
  from,
  to,
  position,
  control,
  lane,
  isDropTarget,
  onChooseTechnique,
}: {
  from: Slot;
  to: Slot;
  position: number;
  control: MixControl;
  lane: Lane;
  isDropTarget: boolean;
  onChooseTechnique: (technique: string) => void;
}) {
  const pair = `from ${from.track.title} to ${to.track.title}`;
  return (
    <span
      data-mix={position}
      className="absolute z-10 flex"
      style={{
        left: control.body.x,
        width: control.body.width,
        top: lane.top + 6,
        height: lane.height - 12,
      }}
      title={`No transition ${pair}`}
    >
      <KeptInZoom look={[from, to, position, control.size, isDropTarget]}>
        <TechniqueMenu label={`Add a transition ${pair}`} current={null} onChoose={onChooseTechnique}>
          <Button
            data-mix-body=""
            aria-label={`No transition ${pair}. Add one`}
            // Hover firms the border, never to violet: nothing here is a
            // selection.
            className={cx(
              "rounded-control bg-surface text-ink-muted hover:border-border-strong hover:text-ink flex w-full items-center justify-center gap-1 border border-dashed px-1 text-meta outline-none transition-colors",
              isDropTarget ? "border-ink outline-ink outline-2 outline-offset-2 outline-dashed" : "border-border",
            )}
          >
            <Plus size={12} aria-hidden="true" className="shrink-0" />
            {control.size === "full" && <span className="whitespace-nowrap">Add a mix</span>}
            {control.size === "stacked" && <span>Mix</span>}
          </Button>
        </TechniqueMenu>
      </KeptInZoom>
    </span>
  );
}
