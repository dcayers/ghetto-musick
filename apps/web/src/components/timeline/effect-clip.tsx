import {
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Button } from "react-aria-components";
import { ChevronDown, VolumeX } from "lucide-react";

import { cx } from "../primitives.js";
import { EFFECT_COLOR, EffectMark, EffectShape } from "./effect-mark.js";
import { EffectMenu, type EffectActions } from "./effect-menu.js";
import type { SetEffect } from "../../lib/set-effects-api.js";
import type { EffectGrab, PlacedEffect } from "../../lib/set-effects-layout.js";
import { effectDetail } from "../../lib/set-effect-text.js";
import { EFFECT_LABEL, spanText } from "../../lib/set-effects.js";
import { EFFECT_ROW_GAP, EFFECT_ROW_HEIGHT, type Lane } from "../../lib/timeline-lanes.js";

/** An edge's grip. */
const HANDLE_WIDTH = 8;
/** Below this the two grips would leave nothing in the middle to press. */
const HANDLES_INSIDE = 44;
/** The menu's button. */
const MENU_WIDTH = 20;
/** Below this the menu's button would take the room the icon and word need. */
const MENU_INSIDE = 92;
/** What the label shows as it narrows: the word, then what the clip does. */
const WORD_ROOM = 46;
const DETAIL_ROOM = 104;

/** A press on a clip or on one of its edges. The lanes follow the pointer from there. */
export type EffectGrabHandler = (
  event: ReactPointerEvent<HTMLElement>,
  effect: SetEffect,
  part: EffectGrab["part"],
) => void;

/**
 * One effect, over the stretch of its song it covers.
 *
 * Told apart three ways, as a mix is: its kind's hue, its kind's mark, and the
 * word. What it does follows the word where there is room, and is always in
 * the name and the tooltip. Selected is violet; sounding is the hue turned
 * solid, with the text gone black on it, which survives greyscale.
 */
export function EffectClip({
  placed,
  lane,
  songTitle,
  bpm,
  isSelected,
  isSounding,
  planned,
  isGhost = false,
  held = null,
  readout = null,
  step,
  stickyLeft,
  describedBy,
  onGrab,
  actions,
  onSelect,
  onKeyDown,
}: {
  placed: PlacedEffect;
  lane: Lane;
  songTitle: string;
  bpm: number | null;
  isSelected: boolean;
  isSounding: boolean;
  /** Why it will not be heard, or null when it will be. */
  planned: string | null;
  /** True for one that is only being tried out: a chip or a copy in mid-drag. */
  isGhost?: boolean;
  /** The part of it that is being dragged. */
  held?: EffectGrab["part"] | null;
  /** Where it is, over it, while it is dragged. */
  readout?: string | null;
  step: string;
  /** Where the sticky label comes to rest: just clear of the gutter. */
  stickyLeft: number;
  describedBy: string;
  onGrab: EffectGrabHandler;
  actions: EffectActions;
  onSelect: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const { effect, span, box, row, isCut } = placed;
  const color = EFFECT_COLOR[effect.kind];
  const word = EFFECT_LABEL[effect.kind];
  const detail = effectDetail(effect);
  const notes = [
    ...(isCut ? [`Runs past the end of ${songTitle}, so it is drawn to the end`] : []),
    ...(planned === null ? [] : [planned]),
  ];
  const name = [`${word}: ${detail}, on ${songTitle} at ${spanText(effect, bpm)}`, ...notes].join(
    ". ",
  );

  const isWide = box.width >= HANDLES_INSIDE;
  // On a clip too small to hold them they are beside it, and only on the
  // selected one: two short clips in a row would lay theirs over each other.
  const hasHandles = !isGhost && (isWide || isSelected);
  const isMenuInside = box.width >= MENU_INSIDE;
  const hasMenu = !isGhost && (isMenuInside || isSelected);
  const besideStart = isWide ? 0 : -HANDLE_WIDTH;
  const besideEnd = isWide ? box.width - HANDLE_WIDTH : box.width;
  const labelRoom =
    box.width - (isWide ? HANDLE_WIDTH * 2 : 0) - (isMenuInside ? MENU_WIDTH : 0) - (planned === null ? 0 : 14);
  const isLit = isSounding && !isGhost;
  const ink = isLit ? "text-black" : planned === null ? "text-ink" : "text-ink-muted";

  const wash = (percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  const surface = isSelected ? "var(--color-surface-selected)" : "var(--color-surface)";

  return (
    <div
      data-effect={effect.id}
      data-kind={effect.kind}
      data-sounding={isLit || undefined}
      data-planned={planned !== null || undefined}
      className={cx(
        "absolute",
        held !== null ? "z-30" : isSelected ? "z-20" : "z-10",
        // It is under the very pointer that is being asked what it is over.
        isGhost && "pointer-events-none",
      )}
      style={{
        left: box.x,
        width: box.width,
        top: lane.top + EFFECT_ROW_GAP + row * (EFFECT_ROW_HEIGHT + EFFECT_ROW_GAP),
        height: EFFECT_ROW_HEIGHT,
      }}
    >
      <div
        aria-hidden="true"
        className={cx(
          "rounded-control absolute inset-0 overflow-hidden border",
          // Dashed is provisional: nothing is saved until it is let go.
          isGhost && "border-dashed",
          isSelected && "ring-accent ring-2",
        )}
        style={{
          borderColor: isSelected ? "var(--color-accent)" : isLit ? color : wash(planned === null ? 60 : 30),
          background: surface,
        }}
      >
        {/* The hue is only ever over the stretch it really covers. A clip drawn
            wider than its length, to be pressed, says so by what is left bare. */}
        <span
          className="absolute inset-y-0"
          style={{
            left: span.x - box.x - 1,
            width: span.width,
            background: isLit ? color : wash(planned === null ? 24 : 9),
            borderLeft: `${span.width < 3 ? span.width : 3}px solid ${planned === null || isLit ? color : wash(45)}`,
          }}
        >
          {!isLit && planned === null && span.width >= HANDLES_INSIDE && (
            <EffectShape effect={effect} color={color} />
          )}
        </span>
        {isCut && (
          // The end is not here: it is somewhere past the song's.
          <span className="border-ink absolute inset-y-0 right-0 border-r-2 border-dashed" />
        )}
      </div>

      {/* A native button rather than React Aria's: that one keeps the pointer
          for itself while it is pressed, and the same press here is the start
          of a drag. The label is drawn over it, as on a mix. */}
      <button
        type="button"
        data-effect-body=""
        title={name}
        aria-label={name}
        aria-describedby={describedBy}
        aria-current={isSelected || undefined}
        tabIndex={isGhost ? -1 : undefined}
        onClick={onSelect}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => onGrab(event, effect, "body")}
        className={cx(
          "rounded-control hover:outline-border-strong absolute inset-0 hover:outline-1",
          held === "body" ? "cursor-grabbing" : "cursor-grab",
          // A finger pans the timeline until the clip is selected; then it
          // drags the clip.
          isSelected && "touch-none",
        )}
      />

      <span
        className={cx("pointer-events-none absolute inset-0 flex items-center", !isWide && "justify-center")}
        style={isWide ? { paddingInline: `${HANDLE_WIDTH + 1}px ${isMenuInside ? MENU_WIDTH + HANDLE_WIDTH : HANDLE_WIDTH}px` } : undefined}
        aria-hidden="true"
      >
        <span
          className={cx("flex min-w-0 items-center gap-1 text-meta", isWide && "sticky", ink)}
          style={{ left: stickyLeft }}
        >
          <span className="relative flex">
            <EffectMark
              kind={effect.kind}
              {...(isLit ? { color: "black" } : planned === null ? {} : { color: "currentColor" })}
            />
            {/* Struck through where the muted speaker does not fit beside it. */}
            {planned !== null && !isWide && (
              <span className="bg-ink absolute top-1/2 -left-0.5 h-px w-4 -rotate-45" />
            )}
          </span>
          {labelRoom >= WORD_ROOM && <span className="font-medium">{word}</span>}
          {labelRoom >= DETAIL_ROOM && (
            <span className={cx("truncate", !isLit && "text-ink-muted")}>{detail}</span>
          )}
          {planned !== null && isWide && <VolumeX size={11} className="shrink-0" />}
        </span>
      </span>

      {hasHandles && (
        <>
          <EdgeHandle
            edge="start"
            x={besideStart}
            isBeside={!isWide}
            isLit={isLit}
            isHeld={held === "start"}
            effect={effect}
            onGrab={onGrab}
          />
          <EdgeHandle
            edge="end"
            x={besideEnd}
            isBeside={!isWide}
            isLit={isLit}
            isHeld={held === "end"}
            effect={effect}
            onGrab={onGrab}
          />
        </>
      )}

      {hasMenu && (
        <span
          className="absolute inset-y-0 flex items-center"
          style={{ left: isMenuInside ? box.width - HANDLE_WIDTH - MENU_WIDTH : besideEnd + HANDLE_WIDTH }}
          title="Move, copy or remove this effect"
        >
          <EffectMenu label={`${word} on ${songTitle}`} step={step} actions={actions}>
            <Button
              aria-label={`Change the ${word} on ${songTitle}`}
              className={cx(
                "rounded-control grid h-5 place-items-center outline-none transition-colors",
                isLit && isMenuInside
                  ? "text-black hover:bg-black/15"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink",
                !isMenuInside && "border-border bg-surface border",
              )}
              style={{ width: MENU_WIDTH }}
            >
              <ChevronDown size={12} aria-hidden="true" />
            </Button>
          </EffectMenu>
        </span>
      )}

      {readout !== null && <Readout text={readout} clearLeft={stickyLeft} />}
    </div>
  );
}

/**
 * Where the clip is, over it while it is in hand.
 *
 * Centred on the clip, and moved over as far as it takes to stay in the
 * window. Most effects are laid near the start or the end of a song, and the
 * first song's start is against the edge.
 */
function Readout({ text, clearLeft }: { text: string; clearLeft: number }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const view = element?.closest('[data-testid="timeline-scroller"]')?.getBoundingClientRect();
    if (!element || view === undefined) return;
    element.style.translate = "-50% 0";
    const box = element.getBoundingClientRect();
    const over = Math.max(0, view.left + clearLeft - box.left) - Math.max(0, box.right - view.right + 8);
    element.style.translate = `calc(-50% + ${Math.round(over)}px) 0`;
  });
  return (
    <span
      ref={ref}
      aria-hidden="true"
      data-testid="effect-readout"
      className="border-border bg-surface-overlay text-ink rounded-control pointer-events-none absolute bottom-full left-1/2 z-30 mb-1 border px-2 py-1 font-mono text-label whitespace-nowrap tabular-nums shadow-lg"
    >
      {text}
    </span>
  );
}

function EdgeHandle({
  edge,
  x,
  isBeside,
  isLit,
  isHeld,
  effect,
  onGrab,
}: {
  edge: "start" | "end";
  x: number;
  /** True when it is next to a clip too small to hold it. */
  isBeside: boolean;
  isLit: boolean;
  isHeld: boolean;
  effect: SetEffect;
  onGrab: EffectGrabHandler;
}) {
  return (
    // Hidden from the accessibility tree: Shift with the arrow keys does this,
    // and the clip's own description says so.
    <div
      aria-hidden="true"
      data-effect-edge={edge}
      title={`Drag to change where it ${edge === "start" ? "starts" : "ends"}`}
      onPointerDown={(event) => onGrab(event, effect, edge)}
      // `touch-none`, or a finger on the grip scrolls the timeline instead.
      className="group/edge absolute inset-y-0 flex cursor-ew-resize touch-none items-center justify-center"
      style={{ left: x, width: HANDLE_WIDTH }}
    >
      <span
        className={cx(
          "h-3 w-[2px] rounded-full transition-colors",
          isLit && !isBeside
            ? "bg-black/60"
            : isHeld
              ? "bg-ink"
              : "bg-border-strong group-hover/edge:bg-ink",
        )}
      />
    </div>
  );
}
