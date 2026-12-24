import { useId, type ReactNode } from "react";
import { Button, ToggleButton } from "react-aria-components";
import { Headphones, Repeat, Square } from "lucide-react";

import type { Audition } from "../../lib/playback/audition.js";
import {
  toggleAudition,
  useAuditionOf,
  useIsAuditioning,
  usePlayback,
} from "../../state/playback.js";
import { cx } from "../primitives.js";

const SHAPE =
  "rounded-control flex shrink-0 items-center gap-1.5 border px-2 py-1 text-label transition-colors disabled:opacity-40";
const OUTLINE = "border-border bg-surface-raised hover:border-border-strong";

/** The outline button of the inspector's header, which its controls share. */
export const HEADER_BUTTON = `${SHAPE} ${OUTLINE}`;

/**
 * Hears the selected mix without playing the set up to it.
 *
 * The button, whether it loops, and one line on what to expect. That line is
 * there before the press, because what it says is a surprise afterwards: a
 * planned blend that comes out as a cut sounds like the app ignoring the plan.
 */
export function HearMix({
  transitionId,
  beside,
}: {
  transitionId: string;
  /** Another control for the same row, at its far end. */
  beside?: ReactNode;
}) {
  const audition = useAuditionOf(transitionId);
  const isHearing = useIsAuditioning(transitionId);
  const looping = usePlayback((state) => state.looping);
  const setLooping = usePlayback((state) => state.setLooping);

  return (
    <HearMixControls
      audition={audition}
      isHearing={isHearing}
      looping={looping}
      onToggle={() => toggleAudition(transitionId)}
      onLoopingChange={setLooping}
      beside={beside}
    />
  );
}

/** `HearMix` without the store, so that each of its states can be drawn. */
export function HearMixControls({
  audition,
  isHearing,
  looping,
  onToggle,
  onLoopingChange,
  beside,
}: {
  audition: Audition | null;
  isHearing: boolean;
  looping: boolean;
  onToggle: () => void;
  onLoopingChange: (looping: boolean) => void;
  beside?: ReactNode;
}) {
  const lineId = useId();
  const blocker =
    audition === null ? "One of its songs is no longer in the library." : audition.blocker;
  // Never while it is on: whatever happens to the songs, Stop has to work.
  const isDisabled = blocker !== null && !isHearing;
  const line = blocker ?? audition?.note ?? null;

  return (
    <>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Button
          onPress={onToggle}
          isDisabled={isDisabled}
          {...(line !== null ? { "aria-describedby": lineId } : {})}
          className={cx(HEADER_BUTTON, "text-ink")}
        >
          {isHearing ? (
            <Square size={12} aria-hidden="true" className="text-ink-muted fill-current" />
          ) : (
            <Headphones size={12} aria-hidden="true" className="text-ink-muted" />
          )}
          {isHearing ? "Stop" : "Hear this mix"}
        </Button>
        <ToggleButton
          isSelected={looping}
          onChange={onLoopingChange}
          isDisabled={isDisabled}
          // On is a step up in ink and border. Not violet: a setting that is
          // on is not a selection.
          className={({ isSelected }) =>
            cx(
              SHAPE,
              isSelected ? "border-ink bg-surface-hover text-ink" : cx(OUTLINE, "text-ink-muted"),
            )
          }
        >
          <Repeat size={12} aria-hidden="true" />
          Loop
        </ToggleButton>
        {beside !== undefined && <span className="ml-auto flex">{beside}</span>}
      </div>
      {line !== null && (
        <p id={lineId} className="text-ink-muted mt-1.5 text-label">
          {line}
        </p>
      )}
    </>
  );
}
