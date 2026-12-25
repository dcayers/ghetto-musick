import { memo, type CSSProperties } from "react";

import { cx } from "../primitives.js";
import { KeptInZoom, useZooming } from "./as-it-was.js";
import { usePartInView } from "./in-view.js";
import type { TrimClip } from "./use-trim.js";
import { cueLabel, isPlayed, type SongCue } from "../../lib/song-cues.js";
import { beatsOf } from "../../lib/song-grid.js";
import { HEADER_CLIP, cueMarks } from "../../lib/timeline-clip-face.js";
import { clipBox, onSetClock, outOf, type TimeScale } from "../../lib/timeline-lanes.js";
import { inkOn, lineColor } from "../../lib/track-analysis.js";

/** How much there is to press on either side of a tick two pixels wide. */
const REACH = 4;

/** Takes the cursor to a cue, and selects the clip it was pressed on. */
export type CuePress = (clip: TrimClip, cue: SongCue) => void;

/**
 * A song's hot cues on its clip: a tick at each, in the pad's own colour, and
 * the pad's number where there is room for it (`cueMarks`).
 *
 * Buttons beside the clip's own and not inside it, over the waveform and
 * nothing else. Only a press is theirs. A drag that starts on one is the
 * clip's, what is dropped on one falls through to the lane, and the grips are
 * above them. They are not tab stops, which would be eight for every song: the
 * keys go from cue to cue, and the clip's menu has every one by name.
 *
 * The colour is never what says which cue it is. The number does, and the
 * words, which are the button's name and its tooltip.
 */
export const CueMarks = memo(function CueMarks({
  clip,
  scale,
  onPress,
}: {
  clip: TrimClip;
  scale: TimeScale;
  onPress: CuePress;
}) {
  const { x: from, width } = clipBox(clip, scale);
  const part = usePartInView(from, width);
  const { isZooming } = useZooming();
  if (part === null) return null;
  const played = { inSeconds: clip.inSeconds, outSeconds: outOf(clip) };
  // Put together from all of them, so that which ones are drawn as one, and
  // which have room for a number, is the same wherever the window is.
  const marks = cueMarks(
    clip.cues
      .filter((cue) => isPlayed(cue, played))
      // Rounded on the set's clock, as the cursor is, so that one on a cue is
      // on its tick.
      .map((cue) => ({ cue, x: scale.toX(onSetClock(clip, cue.seconds)) - from })),
    width,
  ).filter(({ x }) => x >= part.from && x <= part.to);
  if (marks.length === 0) return null;
  const beats = beatsOf(clip);
  // On whole pixels, but in a zoom by how far along the clip they are, so that
  // they go with it as it gets wider or narrower. Then they are drawn again only
  // when two become one, or one two, or a number comes or goes.
  const left = (x: number, { seconds }: SongCue) =>
    isZooming
      ? `calc(${((seconds - clip.inSeconds) / clip.durationSeconds) * 100}% - ${REACH}px)`
      : x - REACH;
  const drawn = marks.map(({ cues, number }) => `${cues.map(({ id }) => id).join("+")} ${number}`);
  return (
    <span
      role="group"
      aria-label={`Hot cues in ${clip.title}`}
      // Where the waveform is, which starts lower under a title that has a
      // line to itself.
      className={cx(
        "pointer-events-none absolute inset-x-0 bottom-6 overflow-clip",
        width >= HEADER_CLIP ? "top-[37px]" : "top-11",
      )}
    >
      <KeptInZoom look={[clip, onPress, isZooming, drawn.join()]}>
        {marks.map(({ x, cues, number }) => {
          const [first] = cues;
          const labels = cues.map((cue) => cueLabel(cue, beats));
          const color = first!.color;
          return (
            <button
              key={first!.id}
              type="button"
              tabIndex={-1}
              aria-label={labels.join("; ")}
              title={labels.join("\n")}
              data-cue={cues.map(({ pad }) => pad).join(" ")}
              onClick={() => onPress(clip, first!)}
              className={cx(
                "pointer-events-auto absolute inset-y-0 flex cursor-pointer items-start outline-none",
                // Cased in the ground's own colour, so a tick is one over a
                // waveform of any colour.
                "before:bg-(--cue-line) before:absolute before:inset-y-0 before:left-1 before:w-0.5 before:shadow-[0_0_0_1px_var(--color-canvas)] before:content-['']",
                "hover:before:w-[3px]",
              )}
              style={
                {
                  left: left(x, first!),
                  minWidth: REACH * 2 + 2,
                  "--cue-line": color === null ? "var(--color-ink)" : lineColor(color),
                } as CSSProperties
              }
            >
              {number !== null && (
                <span
                  className={cx(
                    "relative ml-1 block h-3 min-w-[11px] rounded-r-[2px] px-0.5 text-center font-mono text-meta leading-3 font-semibold",
                    "shadow-[0_0_0_1px_var(--color-canvas)]",
                    color === null || inkOn(color) === "dark" ? "text-black" : "text-white",
                  )}
                  style={{ background: color ?? "var(--color-ink)" }}
                >
                  {number}
                </span>
              )}
            </button>
          );
        })}
      </KeptInZoom>
    </span>
  );
});
