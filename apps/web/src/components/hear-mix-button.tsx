import { Button } from "react-aria-components";

import type { Audition } from "../lib/playback/audition.js";
import { HEAR_MIX_KEY } from "../lib/shortcuts.js";
import { toggleAudition, useAuditionOf, useIsAuditioning } from "../state/playback.js";
import { HearMixIcon, hearMixState } from "./inspector/hear-mix.js";
import { cx } from "./primitives.js";
import { Hint } from "./ui.js";

const SQUARE =
  "text-ink-muted hover:text-ink rounded-control grid size-6 shrink-0 place-items-center border transition-colors disabled:opacity-40";

/** A 24px icon button that floats beside the thing it acts on. */
export const SMALL_ACTION = cx(
  SQUARE,
  "border-border bg-surface-raised hover:border-border-strong",
);

/** The same one in a row that already has a surface, where it is quiet until pointed at. */
const ROW_ACTION = cx(
  SQUARE,
  "border-transparent hover:bg-surface-overlay hover:border-border-strong",
);

/**
 * "Hear this mix", from the mix itself: its edge on the graph, its row in the
 * list. The inspector's button (`HearMix`) in a square.
 */
export function HearMixButton({
  transitionId,
  about,
}: {
  transitionId: string;
  /** Which mix it is, where several of these buttons are on screen at once. */
  about?: string;
}) {
  return (
    <HearMixIconButton
      audition={useAuditionOf(transitionId)}
      isHearing={useIsAuditioning(transitionId)}
      onToggle={() => toggleAudition(transitionId)}
      about={about}
    />
  );
}

/** `HearMixButton` without the store, so that each of its states can be drawn. */
export function HearMixIconButton({
  audition,
  isHearing,
  onToggle,
  about,
}: {
  audition: Audition | null;
  isHearing: boolean;
  onToggle: () => void;
  about?: string | undefined;
}) {
  const { label, isDisabled, line } = hearMixState(audition, isHearing);
  // Several on screen at once are in the rows of a list.
  const isInRow = about !== undefined;
  const name = isInRow ? `${label}: ${about}` : label;
  const className = isInRow ? ROW_ACTION : SMALL_ACTION;

  if (isDisabled) {
    // A disabled button gets no pointer events, so its tooltip would never
    // open: the reason rides on a wrapper's `title`, and on the name for
    // anyone not using a pointer.
    return (
      <span title={`${label}. ${line}`} className="inline-flex">
        <Button isDisabled aria-label={`${name}. ${line}`} className={className}>
          <HearMixIcon isHearing={false} />
        </Button>
      </span>
    );
  }

  // The key acts on the selected mix, which is only surely this one where there
  // is a single button. The tooltip opens on focus too and describes the
  // button, so what to expect of the mix is read out as well as shown.
  const hint = isInRow ? label : `${label} (${HEAR_MIX_KEY.toUpperCase()})`;
  return (
    <Hint label={line === null ? hint : `${hint}. ${line}`}>
      <Button onPress={onToggle} aria-label={name} className={className}>
        <HearMixIcon isHearing={isHearing} />
      </Button>
    </Hint>
  );
}
