import type { KeyboardEvent, MouseEvent, PointerEvent as ReactPointerEvent } from "react";
import { Button } from "react-aria-components";
import { ChevronDown, VolumeX } from "lucide-react";

import { cx } from "../primitives.js";
import { EFFECT_COLOR, EffectMark, EffectShape } from "./effect-mark.js";
import { EffectMenu, type EffectActions } from "./effect-menu.js";
import { Readout } from "./readout.js";
import type { SetEffect } from "../../lib/set-effects-api.js";
import type { EffectGrab, PlacedEffect } from "../../lib/set-effects-layout.js";
import { effectDetail } from "../../lib/set-effect-text.js";
import { EFFECT_LABEL, spanText } from "../../lib/set-effects.js";
import type { Beats } from "../../lib/song-grid.js";
import { gripsBeside, type Grip, type Room } from "../../lib/timeline-clip-face.js";
import { effectCount } from "../../lib/timeline-group.js";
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
  room,
  lane,
  songTitle,
  beats,
  isSelected,
  isSounding,
  planned,
  isGhost = false,
  held = null,
  readout = null,
  stickyLeft,
  describedBy,
  onGrab,
  actions,
  onOpenMenu,
  onSelect,
  onKeyDown,
}: {
  placed: PlacedEffect;
  /** What is free in its row either side of it. */
  room: Room;
  lane: Lane;
  songTitle: string;
  /** Its song's, to count its length in. */
  beats: Beats;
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
  /** Where the sticky label comes to rest: just clear of the gutter. */
  stickyLeft: number;
  describedBy: string;
  onGrab: EffectGrabHandler;
  actions: EffectActions;
  /** Opens its menu at a point of the window, or at the clip where there is none. */
  onOpenMenu: (at: { readonly x: number; readonly y: number } | null) => void;
  /** A press on it, with whatever keys were held. */
  onSelect: (event: MouseEvent<HTMLElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
}) {
  const { effect, span, box, row, isCut, played } = placed;
  /** Not heard: its song is not played from a file, or not played this far. */
  const isSilent = planned !== null || played.unplayed !== null;
  const color = EFFECT_COLOR[effect.kind];
  const word = EFFECT_LABEL[effect.kind];
  const detail = effectDetail(effect);
  const notes = [
    ...(isCut ? [`Runs past the end of ${songTitle}, so it is drawn to the end`] : []),
    ...placed.notes,
    ...(planned === null ? [] : [planned]),
  ];
  const name = [`${word}: ${detail}, on ${songTitle} at ${spanText(effect, beats)}`, ...notes].join(
    ". ",
  );

  const isWide = box.width >= HANDLES_INSIDE;
  // On a clip too small to hold them they are beside it, and only on the
  // selected one, in as much of the row as is free: the next clip along keeps
  // all of itself to be pressed on.
  const hasHandles = !isGhost && (isWide || isSelected);
  const grips = isWide
    ? {
        start: { x: 0, width: HANDLE_WIDTH },
        end: { x: box.width - HANDLE_WIDTH, width: HANDLE_WIDTH },
      }
    : gripsBeside(box.width, room);
  // Narrower, its menu is on a right-click and in the timeline's toolbar.
  const hasMenu = !isGhost && box.width >= MENU_INSIDE;
  const labelRoom =
    box.width - (isWide ? HANDLE_WIDTH * 2 : 0) - (hasMenu ? MENU_WIDTH : 0) - (isSilent ? 14 : 0);
  const isLit = isSounding && !isGhost;
  const ink = isLit ? "text-black" : isSilent ? "text-ink-muted" : "text-ink";

  // A right-click on an edge is one on its clip, which the edge lies over.
  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    onOpenMenu({ x: event.clientX, y: event.clientY });
  };

  const wash = (percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;
  const surface = isSelected ? "var(--color-surface-selected)" : "var(--color-surface)";

  return (
    <div
      data-effect={effect.id}
      data-kind={effect.kind}
      data-sounding={isLit || undefined}
      data-planned={planned !== null || undefined}
      data-unplayed={played.unplayed ?? undefined}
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
          borderColor: isSelected ? "var(--color-accent)" : isLit ? color : wash(isSilent ? 30 : 60),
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
            background: isLit ? color : wash(isSilent ? 9 : 24),
            borderLeft: `${span.width < 3 ? span.width : 3}px solid ${!isSilent || isLit ? color : wash(45)}`,
          }}
        >
          {!isLit && !isSilent && span.width >= HANDLES_INSIDE && (
            <EffectShape effect={effect} color={color} />
          )}
        </span>
        {/* The end is not here: it is somewhere past the song's, or past where
            the song comes in or goes out. */}
        {played.isCutIn && (
          <span className="border-ink absolute inset-y-0 left-0 border-l-2 border-dashed" />
        )}
        {(isCut || played.isCutOut) && (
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
        onKeyDown={(event) => {
          if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            onOpenMenu(null);
          } else onKeyDown(event);
        }}
        onContextMenu={onContextMenu}
        aria-keyshortcuts="ArrowLeft ArrowRight Shift+ArrowLeft Shift+ArrowRight Shift+Enter Delete Shift+F10"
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
        style={isWide ? { paddingInline: `${HANDLE_WIDTH + 1}px ${hasMenu ? MENU_WIDTH + HANDLE_WIDTH : HANDLE_WIDTH}px` } : undefined}
        aria-hidden="true"
      >
        <span
          className={cx("flex min-w-0 items-center gap-1 text-meta", isWide && "sticky", ink)}
          style={{ left: stickyLeft }}
        >
          <span className="relative flex">
            <EffectMark
              kind={effect.kind}
              {...(isLit ? { color: "black" } : isSilent ? { color: "currentColor" } : {})}
            />
            {/* Struck through where the muted speaker does not fit beside it. */}
            {isSilent && !isWide && (
              <span className="bg-ink absolute top-1/2 -left-0.5 h-px w-4 -rotate-45" />
            )}
          </span>
          {labelRoom >= WORD_ROOM && <span className="font-medium">{word}</span>}
          {labelRoom >= DETAIL_ROOM && (
            <span className={cx("truncate", !isLit && "text-ink-muted")}>{detail}</span>
          )}
          {isSilent && isWide && <VolumeX size={11} className="shrink-0" />}
        </span>
      </span>

      {hasHandles &&
        (["start", "end"] as const).map((edge) => {
          const grip = grips[edge];
          return (
            grip !== null && (
              <EdgeHandle
                key={edge}
                edge={edge}
                grip={grip}
                isBeside={!isWide}
                isLit={isLit}
                isHeld={held === edge}
                effect={effect}
                onGrab={onGrab}
                onContextMenu={onContextMenu}
              />
            )
          );
        })}

      {hasMenu && (
        <span
          className="absolute inset-y-0 flex items-center"
          style={{ left: box.width - HANDLE_WIDTH - MENU_WIDTH }}
          title="Move, copy or remove this effect"
        >
          <EffectMenu
            label={actions.count > 1 ? effectCount(actions.count) : `${word} on ${songTitle}`}
            actions={actions}
          >
            <Button
              aria-label={`Change the ${word} on ${songTitle}`}
              className={cx(
                "rounded-control grid h-5 place-items-center outline-none transition-colors",
                isLit
                  ? "text-black hover:bg-black/15"
                  : "text-ink-muted hover:bg-surface-hover hover:text-ink",
              )}
              style={{ width: MENU_WIDTH }}
            >
              <ChevronDown size={12} aria-hidden="true" />
            </Button>
          </EffectMenu>
        </span>
      )}

      {readout !== null && <Readout text={readout} clearLeft={stickyLeft} testId="effect-readout" />}
    </div>
  );
}

function EdgeHandle({
  edge,
  grip,
  isBeside,
  isLit,
  isHeld,
  effect,
  onGrab,
  onContextMenu,
}: {
  edge: "start" | "end";
  grip: Grip;
  /** True when it is next to a clip too small to hold it. */
  isBeside: boolean;
  isLit: boolean;
  isHeld: boolean;
  effect: SetEffect;
  onGrab: EffectGrabHandler;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
}) {
  return (
    // Hidden from the accessibility tree: Shift with the arrow keys does this,
    // and the clip's own description says so.
    <div
      aria-hidden="true"
      data-effect-edge={edge}
      title={`Drag to change where it ${edge === "start" ? "starts" : "ends"}`}
      onPointerDown={(event) => onGrab(event, effect, edge)}
      onContextMenu={onContextMenu}
      // `touch-none`, or a finger on the grip scrolls the timeline instead.
      className="group/edge absolute inset-y-0 flex cursor-ew-resize touch-none items-center justify-center"
      style={{ left: grip.x, width: grip.width }}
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
