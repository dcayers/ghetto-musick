import { useId } from "react";
import { ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { Check, CircleDashed, MoveRight } from "lucide-react";

import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { cx } from "../primitives.js";

/**
 * The small controls every kind of lesson shares: the buttons, a choice out
 * of a few, the note beside a step, and a list of things to switch on or off.
 */

export const PRIMARY_BUTTON =
  "bg-accent-strong hover:bg-accent rounded-control min-h-target px-3 py-1.5 text-body font-medium text-white transition-colors disabled:opacity-40";
export const QUIET_BUTTON =
  "border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control min-h-target border px-3 py-1.5 text-body font-medium transition-colors disabled:opacity-40";

/**
 * One choice out of a few, shown all at once. The chosen one carries a ring
 * as well as the tint. `value` is null for a group the choice is not in: the
 * lessons are two groups, and only one of them holds the lesson on show.
 */
export function Segmented({
  label,
  value,
  options,
  onChange,
  isDisabled = false,
}: {
  label: string;
  value: string | null;
  options: readonly { id: string; label: string }[];
  onChange: (id: string) => void;
  isDisabled?: boolean;
}) {
  const labelId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span id={labelId} className="text-ink-subtle text-section font-medium uppercase">
        {label}
      </span>
      <ToggleButtonGroup
        aria-labelledby={labelId}
        selectionMode="single"
        disallowEmptySelection
        isDisabled={isDisabled}
        selectedKeys={value === null ? [] : [value]}
        onSelectionChange={(keys) => {
          const [next] = keys;
          if (typeof next === "string") onChange(next);
        }}
        className={cx("border-border bg-surface-raised flex flex-wrap items-center gap-0.5 rounded-lg border p-0.5", isDisabled && "opacity-60")}
      >
        {options.map((option) => (
          <ToggleButton
            key={option.id}
            id={option.id}
            className={({ isSelected }) =>
              cx(
                "min-h-7 rounded-md px-2.5 py-1 text-body transition-colors",
                isSelected ? "bg-accent-muted text-accent-text ring-accent/70 font-semibold ring-1" : "text-ink-muted hover:text-ink font-normal",
              )
            }
          >
            {option.label}
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
    </div>
  );
}

/** Beside a step with a target: ready, what to do, or not seen yet. A mark and words, never the colour alone. */
export function StepNote({ status }: { status: StepStatus | undefined }) {
  if (!status || status.state === "") return null;
  if (status.state === "met") {
    return (
      <span className="text-ok inline-flex items-center gap-1 text-label">
        <Check size={12} aria-hidden="true" />
        {status.text}
      </span>
    );
  }
  if (status.state === "wanted") {
    return (
      <span className="inline-flex items-center gap-1 text-label text-[color:var(--color-lesson-example)]">
        <MoveRight size={12} aria-hidden="true" />
        {status.text}
      </span>
    );
  }
  return (
    <span className="text-ink-muted inline-flex items-center gap-1 text-label">
      <CircleDashed size={12} aria-hidden="true" />
      {status.text}
    </span>
  );
}

/** A few things to switch on or off, under one heading. */
export function CheckList<K extends string>({
  legend,
  items,
  values,
  onChange,
}: {
  legend: string;
  items: readonly { key: K; label: string }[];
  values: Readonly<Record<K, boolean>>;
  onChange: (patch: Partial<Record<K, boolean>>) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="text-ink-subtle mb-1.5 text-section font-medium uppercase">{legend}</legend>
      {items.map(({ key, label }) => (
        <label key={key} className="text-ink-muted flex min-h-6 cursor-pointer items-center gap-2 text-body">
          <input
            type="checkbox"
            className="accent-accent size-3.5"
            checked={values[key]}
            onChange={(event) => onChange({ [key]: event.target.checked } as Partial<Record<K, boolean>>)}
          />
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export function Swatch({ className, thick = false }: { className: string; thick?: boolean }) {
  return <span aria-hidden="true" className={`inline-block w-4 rounded-full ${thick ? "h-1.5" : "h-0.5"} ${className}`} />;
}
