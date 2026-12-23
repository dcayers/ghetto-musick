import { createContext, useContext, useId, type ReactNode } from "react";
import { Button, ToggleButton, ToggleButtonGroup } from "react-aria-components";
import { Check, CircleDashed, MoveRight } from "lucide-react";

import type { TakeGate } from "../../lib/tutorial/midi.js";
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
 * Whether the page can hear a deck, for every lesson's "Your turn".
 *
 * A context because the answer is the page's, not a lesson's: one MIDI
 * listener serves all four kinds of lesson, and each draws its own buttons.
 * `noteId` ties the button to the sentence that says why it is off.
 */
const TakeGateContext = createContext<TakeGate & { readonly noteId: string }>({
  open: true,
  reason: null,
  noteId: "",
});

export function TakeGateProvider({ gate, children }: { gate: TakeGate; children: ReactNode }) {
  const noteId = useId();
  return <TakeGateContext.Provider value={{ ...gate, noteId }}>{children}</TakeGateContext.Provider>;
}

/**
 * "Your turn", off while the page cannot hear a deck.
 *
 * `isDisabled` is the lesson's own reason (something is already playing); the
 * gate is the page's. Either one shuts it.
 */
export function TakeButton({
  onPress,
  isDisabled,
  className,
}: {
  onPress: () => void;
  isDisabled: boolean;
  className: string;
}) {
  const gate = useContext(TakeGateContext);
  return (
    <Button
      onPress={onPress}
      isDisabled={isDisabled || !gate.open}
      className={className}
      {...(gate.reason !== null ? { "aria-describedby": gate.noteId } : {})}
    >
      Your turn
    </Button>
  );
}

/**
 * Why "Your turn" is off, under the buttons. Nothing while it is on.
 *
 * Not a live region: the connection banner at the top of the page already
 * announces the change, and saying it twice is noise.
 */
export function TakeGateNote() {
  const gate = useContext(TakeGateContext);
  if (gate.reason === null) return null;
  return (
    <p id={gate.noteId} className="text-ink-muted max-w-[70ch] text-body">
      {gate.reason}
    </p>
  );
}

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
