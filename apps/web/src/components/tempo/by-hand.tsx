import type { ReactNode } from "react";
import { PencilLine } from "lucide-react";

import { isSetByHand, type WorkspaceTrack } from "../../lib/workspace-data.js";

const VALUE = { bpm: "Tempo", keySignature: "Key" } as const;

/**
 * A tempo or a key as it is shown, with a small pencil when the DJ set it by
 * hand (ADR-0019).
 *
 * The pencil is for the eye. What it stands next to is a part of something with
 * a name of its own, a row or a clip, and that says it in words.
 */
export function ByHand({
  track,
  field,
  children,
}: {
  track: WorkspaceTrack;
  field: keyof typeof VALUE;
  children: ReactNode;
}) {
  if (!isSetByHand(track, field)) return children;
  return (
    <span className="inline-flex items-center gap-0.5" title={`${VALUE[field]} set by hand`}>
      {children}
      <PencilLine
        size={9}
        className="text-ink-subtle shrink-0"
        aria-hidden="true"
        data-by-hand={field}
      />
    </span>
  );
}
