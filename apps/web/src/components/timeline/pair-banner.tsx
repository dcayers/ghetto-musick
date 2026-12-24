import { Button } from "react-aria-components";
import { ArrowLeft } from "lucide-react";

/**
 * What is on the timeline when it is not the set: one pair, and why it is on
 * its own. Takes the place of the set's checks, which are not about it.
 */
export function PairBanner({
  id,
  from,
  to,
  reason,
  setName,
  onLeave,
}: {
  /** The pair's list and its mix are described by this. */
  id: string;
  from: string;
  to: string;
  reason: string;
  /** Null when there is no set to go back to. */
  setName: string | null;
  onLeave: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Editing one mix"
      className="border-border-quiet bg-surface-raised flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-1.5"
    >
      <p id={id} className="min-w-0 flex-[1_1_16rem] text-body">
        <span className="text-ink font-medium">
          Editing the mix from {from} to {to}.
        </span>{" "}
        <span className="text-ink-muted">{reason}</span>
      </p>
      {setName !== null && (
        <Button
          onPress={onLeave}
          className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex h-7 shrink-0 items-center gap-1.5 border px-2 text-body whitespace-nowrap outline-none transition-colors"
        >
          <ArrowLeft size={12} aria-hidden="true" />
          Back to the set
        </Button>
      )}
    </div>
  );
}
