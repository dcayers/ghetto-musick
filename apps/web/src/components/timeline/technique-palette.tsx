import { useState, type KeyboardEvent } from "react";
import { Button } from "react-aria-components";
import { Maximize2, ZoomIn, ZoomOut } from "lucide-react";

import { TECHNIQUE_MIME } from "../graph/technique-drag.js";
import { TechniqueMark } from "../primitives.js";
import { IconButton } from "../ui.js";
import { TECHNIQUES } from "../../lib/workspace-data.js";

const SPECS = Object.values(TECHNIQUES);

/**
 * The techniques, to drag onto a mix.
 *
 * A toolbar, so eleven chips are one tab stop and the arrow keys go between
 * them. Pressing a chip gives its technique to the selected mix, which is the
 * same edit without the drag; each mix's own menu is the third way, for one
 * that is not selected.
 *
 * The arrow keys are handled here rather than by React Aria's `Toolbar`. That
 * one hands focus arriving from outside to the chip that had it last, whatever
 * brought it, and focus moving under a press ends the drag before it starts:
 * the first drag of a different technique did nothing.
 */
export function TechniquePalette({
  onPress,
  onDragEnd,
}: {
  onPress: (technique: string) => void;
  onDragEnd: () => void;
}) {
  /** The chip Tab comes to: the last one used. */
  const [current, setCurrent] = useState(0);

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const last = SPECS.length - 1;
    const next =
      event.key === "ArrowRight"
        ? Math.min(last, current + 1)
        : event.key === "ArrowLeft"
          ? Math.max(0, current - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    // The browser would scroll the row instead.
    event.preventDefault();
    event.currentTarget.querySelectorAll("button")[next]?.focus();
  }

  return (
    <div
      role="toolbar"
      aria-label="Techniques"
      onKeyDown={onKeyDown}
      // One row that scrolls on a phone, where four rows of chips would take
      // the room the timeline needs; wrapped everywhere else, so none is out
      // of sight.
      className="flex min-w-0 flex-1 gap-1 overflow-x-auto py-0.5 md:flex-wrap md:overflow-visible"
    >
      {SPECS.map((spec, index) => (
        // The drag wrapper is a plain element for the reason a clip's is.
        <span
          key={spec.id}
          draggable
          title={`${spec.label} — drag onto a mix, or press to use it on the selected one`}
          onDragStart={(event) => {
            event.dataTransfer.setData(TECHNIQUE_MIME, spec.id);
            event.dataTransfer.effectAllowed = "copy";
          }}
          onDragEnd={onDragEnd}
          className="flex shrink-0 cursor-grab"
        >
          <Button
            excludeFromTabOrder={index !== current}
            onFocus={() => setCurrent(index)}
            onPress={() => onPress(spec.id)}
            className="border-border bg-surface-raised text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex h-6 cursor-grab items-center gap-1.5 border px-1.5 text-meta whitespace-nowrap outline-none transition-colors"
          >
            <TechniqueMark spec={spec} />
            {spec.label}
          </Button>
        </span>
      ))}
    </div>
  );
}

/** Closer, further, and the whole set. The keys are `+`, `-` and `0`. */
export function ZoomControls({
  isFitted,
  canZoomIn,
  onZoom,
  onFit,
}: {
  isFitted: boolean;
  canZoomIn: boolean;
  onZoom: (direction: -1 | 1) => void;
  onFit: () => void;
}) {
  return (
    <div role="group" aria-label="Timeline zoom" className="flex shrink-0 items-center">
      <IconButton
        icon={ZoomOut}
        label="Zoom out (−)"
        isDisabled={isFitted}
        onPress={() => onZoom(-1)}
      />
      <IconButton icon={ZoomIn} label="Zoom in (+)" isDisabled={!canZoomIn} onPress={() => onZoom(1)} />
      <IconButton icon={Maximize2} label="Fit the whole set (0)" isActive={isFitted} onPress={onFit} />
    </div>
  );
}
