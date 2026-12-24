import { Repeat, X } from "lucide-react";
import type { PressEvent } from "react-aria-components";

import { cx, Truncate } from "./primitives.js";
import { focusRuler } from "./timeline/focus-clip.js";
import { IconButton } from "./ui.js";
import { LOOP_KEY } from "../lib/shortcuts.js";
import { loopTimes } from "../lib/timeline-loop.js";
import { toggleLoop, usePlayback } from "../state/playback.js";
import { useWorkspace } from "../state/workspace.js";

/**
 * Clears the loop, and this with it. A pointer has no use for the focus, and
 * Space should play. Anyone else would have to start again from the top of the
 * page: they go to where a loop is set, or to Play where that is not on screen.
 */
function clear({ target, pointerType }: PressEvent): void {
  if (pointerType === "keyboard" || pointerType === "virtual") {
    const transport = target.closest('[aria-label="Playback"]');
    if (!focusRuler()) {
      transport?.querySelector<HTMLElement>('[aria-label="Play"], [aria-label="Pause"]')?.focus();
    }
  }
  usePlayback.getState().clearLoop();
  useWorkspace.getState().announce("Loop cleared.");
}

/**
 * The loop, in the transport: whether it is on, which stretch it is, and a way
 * to be rid of it. In every view, because Play goes round it in every view.
 *
 * Not while a mix is heard on its own, which has a loop of its own.
 */
export function LoopControl() {
  const loop = usePlayback((state) => (state.audition === null ? state.loop : null));
  if (loop === null) return null;
  const isLooped = loop.isOn && loop.refusal === null;
  // What stops it, or else what to expect of it.
  const note = !loop.isOn
    ? null
    : loop.refusal !== null
      ? loop.refusal
      : loop.isApproximate
        ? "Approximate: Spotify takes a moment to jump back."
        : null;
  return (
    <div
      role="group"
      aria-label="Loop"
      data-testid="loop-control"
      className="flex min-w-0 shrink-0 items-center gap-1"
    >
      <IconButton
        icon={Repeat}
        label={`${loop.isOn ? "Turn the loop off" : "Turn the loop on"} (${LOOP_KEY.toUpperCase()})`}
        isActive={loop.isOn}
        onPress={toggleLoop}
      />
      <span
        className={cx(
          "text-body whitespace-nowrap tabular-nums",
          isLooped ? "text-ink" : "text-ink-muted",
        )}
      >
        Loop {loopTimes(loop)}
        {!loop.isOn && ", off"}
      </span>
      {note !== null && (
        <span className={cx("max-w-80 min-w-0 text-label", loop.refusal === null ? "text-ink-muted" : "text-warn")} title={note}>
          <Truncate>{note}</Truncate>
        </span>
      )}
      <IconButton
        icon={X}
        label="Clear the loop"
        onPress={clear}
      />
    </div>
  );
}
