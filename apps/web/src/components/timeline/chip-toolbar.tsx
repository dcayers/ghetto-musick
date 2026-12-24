import { useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "react-aria-components";

export interface Chip {
  readonly id: string;
  readonly label: string;
  /** The tooltip, which says both ways to use it. */
  readonly title: string;
  readonly mark: ReactNode;
}

/**
 * A row of chips to drag onto the timeline, or to press.
 *
 * A toolbar, so a dozen chips are one tab stop and the arrow keys go between
 * them. The arrow keys are handled here rather than by React Aria's `Toolbar`.
 * That one hands focus arriving from outside to the chip that had it last,
 * whatever brought it, and focus moving under a press ends the drag before it
 * starts: the first drag of a different chip did nothing.
 */
export function ChipToolbar({
  label,
  heading,
  chips,
  onPress,
  onDragStart,
  onDragEnd,
}: {
  label: string;
  /** What the chips go on, written beside them. */
  heading: string;
  chips: readonly Chip[];
  onPress: (id: string) => void;
  onDragStart: (id: string, event: DragEvent<HTMLElement>) => void;
  /** Wherever the chip was let go, including somewhere it does nothing. */
  onDragEnd: () => void;
}) {
  /** The chip Tab comes to: the last one used. */
  const [current, setCurrent] = useState(0);

  function onKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const last = chips.length - 1;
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
    <div className="flex min-w-0 items-start gap-1.5">
      {/* Two of the techniques are named for the effect they are done with, so
          without this "Echo out" and "Echo" are two of the same thing. */}
      <span
        aria-hidden="true"
        className="text-ink-subtle flex h-7 w-12 shrink-0 items-center text-section uppercase"
      >
        {heading}
      </span>
      <div
        role="toolbar"
        aria-label={label}
        onKeyDown={onKeyDown}
        // One row that scrolls on a phone, where four rows of chips would take
        // the room the timeline needs; wrapped everywhere else, so none is out
        // of sight.
        className="flex min-w-0 gap-1 overflow-x-auto py-0.5 md:flex-wrap md:overflow-visible"
      >
        {chips.map((chip, index) => (
          // The drag wrapper is a plain element: React Aria's `Button` does not
          // forward drag-and-drop props, nor `title`.
          <span
            key={chip.id}
            draggable
            title={chip.title}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = "copy";
              onDragStart(chip.id, event);
            }}
            onDragEnd={onDragEnd}
            className="flex shrink-0 cursor-grab"
          >
            <Button
              excludeFromTabOrder={index !== current}
              onFocus={() => setCurrent(index)}
              onPress={() => onPress(chip.id)}
              className="border-border bg-surface-raised text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex h-6 cursor-grab items-center gap-1.5 border px-1.5 text-meta whitespace-nowrap outline-none transition-colors"
            >
              {chip.mark}
              {chip.label}
            </Button>
          </span>
        ))}
      </div>
    </div>
  );
}
