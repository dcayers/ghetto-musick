import { useState, type FocusEvent } from "react";
import { Button, Input, TextField } from "react-aria-components";
import { FoldHorizontal, RotateCcw, SquareSplitHorizontal, X } from "lucide-react";

import { Field, Section } from "../ui.js";
import { focusClip } from "../timeline/focus-clip.js";
import { useTrackBeats } from "../timeline/use-song-marks.js";
import { useJoin } from "../timeline/use-join.js";
import { useSplit } from "../timeline/use-split.js";
import { usePlayedSlot } from "../use-played-slot.js";
import { clockTenths } from "../../lib/set-effect-text.js";
import { isFollowedByItself } from "../../lib/timeline-join.js";
import type { TimelineSlot } from "../../lib/timeline-layout.js";
import {
  UNTRIMMED,
  isTrimmed,
  movedPoints,
  parseTime,
  playsText,
  shortestStretch,
  trimSentence,
  typedPoint,
  type Stretch,
  type TrimEdge,
  type TrimPoints,
} from "../../lib/timeline-trim.js";
import type { WorkspaceSetItem, WorkspaceTrack } from "../../lib/workspace-data.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * How much of the track this place in the set plays.
 *
 * The only part of the track inspector that is not about the track: it is here
 * while one of the set's items is selected, and the same track further down
 * the set has its own.
 */
export function ClipSection({ item, track }: { item: WorkspaceSetItem; track: WorkspaceTrack }) {
  const slot = usePlayedSlot(item.id);
  if (slot === null) return null;
  // Keyed, so a time being typed for one clip is never kept for another.
  return <ClipSectionBody key={item.id} item={item} track={track} slot={slot} />;
}

function ClipSectionBody({
  item,
  track,
  slot,
}: {
  item: WorkspaceSetItem;
  track: WorkspaceTrack;
  slot: TimelineSlot;
}) {
  const trimSetItem = useWorkspace((state) => state.trimSetItem);
  const removeSetItem = useWorkspace((state) => state.removeSetItem);
  const announce = useWorkspace((state) => state.announce);
  const position = useWorkspace(
    (state) => state.set.items.findIndex((candidate) => candidate.id === item.id) + 1,
  );

  const stretch: Stretch = {
    inSeconds: slot.inSeconds,
    outSeconds: slot.inSeconds + slot.durationSeconds,
  };
  const stored: TrimPoints = {
    inSeconds: item.inSeconds ?? null,
    outSeconds: item.outSeconds ?? null,
  };
  const whole = track.durationSeconds;
  const grid = useTrackBeats(track);
  const split = useSplit((trackId) => (trackId === track.id ? grid : null));
  const join = useJoin();
  const hasNextPart = useWorkspace((state) => isFollowedByItself(state.set, item.id));

  /** Keeps a typed time. The reason when it cannot be, for beside the field. */
  function keep(edge: TrimEdge, typed: number): string | null {
    const seconds = typedPoint(typed, whole);
    if (seconds === null) return `${track.title} is ${clockTenths(whole!)} long.`;
    const least = shortestStretch(
      { audioSeconds: slot.audioSeconds, bpm: track.bpm, grid },
      edge === "in" ? stretch.outSeconds : stretch.inSeconds,
    );
    const next: Stretch =
      edge === "in"
        ? { ...stretch, inSeconds: seconds }
        : { ...stretch, outSeconds: seconds };
    // Where it ends is not known, so there is nothing to be too close to.
    const isEndOpen = edge === "in" && slot.assumed;
    if (!isEndOpen && next.outSeconds - next.inSeconds < least - 0.0005) {
      return `It has to play for at least ${clockTenths(least)}.`;
    }
    const isChanged = trimSetItem(
      item.id,
      // Without a length, no time typed is known to be the end.
      movedPoints(stored, stretch, next, { audioSeconds: whole ?? Infinity, bpm: track.bpm }),
    );
    if (isChanged) {
      announce(
        isEndOpen
          ? `${track.title} comes in at ${clockTenths(seconds)}.`
          : trimSentence(track.title, edge, next),
      );
    }
    return null;
  }

  return (
    <Section
      id="set-item"
      title="This clip"
      aside={<span className="text-ink-subtle text-meta tabular-nums">Position {position}</span>}
    >
      <dl>
        <TimeField label="In" value={clockTenths(slot.inSeconds)} onKeep={(at) => keep("in", at)} />
        <TimeField
          label="Out"
          // Where a song of unknown length ends is not a time to show.
          value={slot.assumed ? "" : clockTenths(stretch.outSeconds)}
          placeholder="its end"
          onKeep={(at) => keep("out", at)}
        />
        <Field
          label="Length"
          aside={
            isTrimmed(stored) && (
              <Button
                onPress={() => {
                  if (!trimSetItem(item.id, UNTRIMMED)) return;
                  announce(`${track.title} plays whole again.`);
                }}
                aria-label="Reset trim"
                className="text-ink-muted hover:text-ink flex items-baseline gap-1 text-label"
              >
                <RotateCcw size={11} aria-hidden="true" className="self-center" />
                Reset
              </Button>
            )
          }
        >
          <span className="tabular-nums">
            {slot.assumed ? "plays to its end, length not known" : playsText(stretch, whole)}
          </span>
        </Field>
      </dl>
      {/* On the timeline these are keys and items of the clip's menu, because
          most clips are too narrow for a button that is not in the way. */}
      <div className="mt-2 flex flex-wrap gap-1.5">
        <Button
          onPress={() => split(item.id)}
          className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex items-center gap-1 border px-2 py-1 text-label transition-colors"
        >
          <SquareSplitHorizontal size={11} aria-hidden="true" />
          Split at the cursor
        </Button>
        {hasNextPart && (
          <Button
            onPress={() => {
              join(item.id);
              // Done, this button goes with the second part, and the focus to the clip.
              const isLeft = isFollowedByItself(useWorkspace.getState().set, item.id);
              if (!isLeft) focusClip(item.id);
            }}
            className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control flex items-center gap-1 border px-2 py-1 text-label transition-colors"
          >
            <FoldHorizontal size={11} aria-hidden="true" />
            Join with the next part
          </Button>
        )}
        <Button
          onPress={() => {
            const { items } = useWorkspace.getState().set;
            const at = items.findIndex(({ id }) => id === item.id);
            const beside = items[at + 1] ?? items[at - 1];
            removeSetItem(item.id);
            // Refused, which has been said, it is still there and so is this.
            if (useWorkspace.getState().set.items.some(({ id }) => id === item.id)) return;
            announce(`${track.title} removed from position ${position} of the set.`);
            // This goes with the clip, and the focus goes where Delete on the
            // clip takes it: to the one next to it, or the empty set.
            focusClip(beside?.id ?? null);
          }}
          className="border-border text-ink-muted hover:border-danger hover:text-danger rounded-control flex items-center gap-1 border px-2 py-1 text-label transition-colors"
        >
          <X size={11} aria-hidden="true" />
          Remove from the set
        </Button>
      </div>
    </Section>
  );
}

/**
 * One end of the clip, as a time to type. Kept on Enter and on leaving the
 * field, and put back on Escape. What cannot be kept is said beside it and
 * stays in the field to be put right.
 */
function TimeField({
  label,
  value,
  placeholder,
  onKeep,
}: {
  label: string;
  value: string;
  placeholder?: string;
  onKeep: (seconds: number) => string | null;
}) {
  /** What is being typed, or null while the field shows the clip. */
  const [typed, setTyped] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  /*
   * Coming to the field selects the time in it, so that typing one replaces it
   * rather than being added to it. The browser does this for Tab. A click it
   * does not: letting go of the button puts the caret where the pointer is and
   * the selection is gone, so for a click it is made again after that. For
   * every click, on a field that has the focus already as well, and only while
   * nothing was dragged over: that is a selection of its own.
   */
  const selection = {
    onFocus: (event: FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
    onClick: ({ currentTarget }: { readonly currentTarget: HTMLInputElement }) => {
      const { selectionStart, selectionEnd } = currentTarget;
      if (selectionStart === selectionEnd) currentTarget.select();
    },
  };

  function finish(): void {
    if (typed === null) return;
    if (typed.trim() === value || typed.trim() === "") {
      setTyped(null);
      setProblem(null);
      return;
    }
    const seconds = parseTime(typed);
    const reason = seconds === null ? "Type a time, such as 1:30." : onKeep(seconds);
    setProblem(reason);
    if (reason === null) setTyped(null);
  }

  return (
    <div className="grid grid-cols-[64px_minmax(0,1fr)] items-baseline gap-2 py-[3px]">
      <dt className="text-ink-subtle text-label" aria-hidden="true">
        {label}
      </dt>
      <dd className="flex min-w-0 flex-col items-end gap-0.5 text-right">
        <TextField
          aria-label={label === "In" ? "Comes in at" : "Goes out at"}
          value={typed ?? value}
          onChange={setTyped}
          onBlur={finish}
          isInvalid={problem !== null}
          {...(problem === null ? {} : { "aria-description": problem })}
          onKeyDown={(event) => {
            if (event.key === "Enter") finish();
            if (event.key === "Escape" && typed !== null) {
              setTyped(null);
              setProblem(null);
            } else {
              event.continuePropagation();
            }
          }}
        >
          <Input
            {...selection}
            {...(placeholder === undefined ? {} : { placeholder })}
            inputMode="decimal"
            className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent data-[invalid]:border-danger w-20 rounded border px-1.5 py-0.5 text-right font-mono text-label tabular-nums outline-none"
          />
        </TextField>
        {problem !== null && (
          <span role="alert" className="text-danger text-meta">
            {problem}
          </span>
        )}
      </dd>
    </div>
  );
}
