import { cx } from "../primitives.js";
import { Readout } from "./readout.js";
import type { useLoop } from "./use-loop.js";
import type { CursorClip } from "../../lib/timeline-cursor.js";
import type { TimeScale } from "../../lib/timeline-lanes.js";
import {
  loopEdgeText,
  loopMarkText,
  loopWords,
  type LoopEdge,
} from "../../lib/timeline-loop.js";
import { withSnap } from "../../lib/timeline-snap.js";
import { usePlayback } from "../../state/playback.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";
import { useWorkspace } from "../../state/workspace.js";

/** Wide enough to take hold of. Outside the loop, so that a short one still has both. */
const HANDLE_WIDTH = 12;

/** Marks a handle of the loop, whose arrow keys are its own and not the cursor's. */
const LOOP_HANDLE = { "data-loop-handle": "" } as const;

const toTenths = (seconds: number): number => Math.round(seconds * 10) / 10;

/**
 * The loop, as a band along the foot of the ruler with a handle at each end.
 *
 * On, it is filled and has a solid line along it. Off, it is an outline of
 * dashes, so the two are told apart without colour. In Ink: violet is what is
 * selected, and every other hue here names a technique.
 */
export function LoopBand({
  loop,
  scale,
  clips,
  endSeconds,
  clearLeft,
  moved = (seconds) => seconds,
}: {
  loop: ReturnType<typeof useLoop>;
  scale: TimeScale;
  clips: readonly CursorClip[];
  /** The end of the set, which is as far as it goes. */
  endSeconds: number;
  /** Pixels at the left of the window that the lanes' names cover. */
  clearLeft: number;
  /** Where the music at a moment goes under the edit in hand. */
  moved?: ((seconds: number) => number) | undefined;
}) {
  const kept = usePlayback((state) => state.loop);
  const draft = useTimelineEditor((state) => state.loopDraft);
  const mark = useTimelineEditor((state) => state.loopMark);
  const setId = useWorkspace((state) => state.setId);

  const shown = draft ?? kept;
  if (shown === null) {
    if (mark === null || mark.setId !== setId) return null;
    return (
      <span
        aria-hidden="true"
        data-testid="loop-mark"
        title={loopMarkText(mark.edge, mark.seconds)}
        className="border-ink absolute inset-y-0 z-20 w-1.5 border-dashed"
        style={
          mark.edge === "start"
            ? { left: scale.toX(mark.seconds), borderLeftWidth: 2 }
            : { left: scale.toX(mark.seconds) - 6, borderRightWidth: 2 }
        }
      />
    );
  }
  const from = draft === null ? moved(shown.startSeconds) : shown.startSeconds;
  const until = draft === null ? moved(shown.endSeconds) : shown.endSeconds;
  const isOn = kept?.isOn ?? true;
  const left = scale.toX(from);
  const width = Math.max(1, scale.toX(until) - left);
  const isLooped = isOn && draft?.isRefused !== true && (draft !== null || kept?.refusal === null);
  return (
    <>
      <span
        aria-hidden="true"
        data-testid="loop-band"
        data-on={isLooped}
        className={cx(
          "border-ink pointer-events-none absolute bottom-0 h-2",
          isLooped ? "bg-ink/25 border-b-2" : "border border-dashed",
        )}
        style={{ left, width }}
      >
        {draft !== null && (
          <Readout
            testId="loop-readout"
            clearLeft={clearLeft}
            isBelow
            text={
              draft.isRefused
                ? `${loopWords(shown, clips)} · too short`
                : withSnap(loopWords(shown, clips), draft.snap)
            }
          />
        )}
      </span>
      {/* While a new one is drawn there is nothing yet to take hold of. */}
      {kept !== null &&
        (["start", "end"] as const).map((edge) => (
          <Handle
            key={edge}
            edge={edge}
            loop={loop}
            seconds={edge === "start" ? from : until}
            x={edge === "start" ? left - HANDLE_WIDTH : left + width}
            isOn={isLooped}
            clips={clips}
            endSeconds={endSeconds}
          />
        ))}
    </>
  );
}

function Handle({
  edge,
  loop,
  seconds,
  x,
  isOn,
  clips,
  endSeconds,
}: {
  edge: LoopEdge;
  loop: ReturnType<typeof useLoop>;
  seconds: number;
  x: number;
  isOn: boolean;
  clips: readonly CursorClip[];
  endSeconds: number;
}) {
  return (
    <div
      {...LOOP_HANDLE}
      data-testid={`loop-${edge}`}
      role="slider"
      tabIndex={0}
      aria-label={`Loop ${edge}`}
      aria-valuemin={0}
      aria-valuemax={toTenths(endSeconds)}
      aria-valuenow={toTenths(seconds)}
      aria-valuetext={loopEdgeText(seconds, clips)}
      aria-keyshortcuts="ArrowLeft ArrowRight Escape"
      title={`Drag to move where the loop ${edge}s`}
      onPointerDown={(event) => loop.onHandlePress(event, edge)}
      {...loop.handlers}
      onKeyDown={(event) => loop.onHandleKey(event, edge)}
      className={cx(
        "absolute bottom-0 z-20 flex h-4 cursor-ew-resize touch-none items-end",
        edge === "start" ? "justify-end" : "justify-start",
      )}
      style={{ left: x, width: HANDLE_WIDTH }}
    >
      <span
        aria-hidden="true"
        className={cx(
          "h-full w-2 border",
          edge === "start" ? "rounded-l-sm" : "rounded-r-sm",
          isOn ? "border-ink bg-ink" : "border-ink bg-surface",
        )}
      />
    </div>
  );
}
