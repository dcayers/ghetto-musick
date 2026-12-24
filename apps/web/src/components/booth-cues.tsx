import { useState } from "react";
import { Button } from "react-aria-components";

import { boothCues, type BoothCue } from "../lib/booth.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import type { WorkspaceTrack } from "../lib/workspace-data.js";
import { usePlayback } from "../state/playback.js";
import { cx } from "./primitives.js";
import { EFFECT_COLOR, EffectMark } from "./timeline/effect-mark.js";

/**
 * Cues shown before the rest fold behind a control.
 *
 * Four is what a song's card has room for with "Played it" still on screen
 * under it. The rest are counted out loud and never just left off.
 */
const CUES_SHOWN = 4;

/**
 * The effects planned for a song, as cues to call out.
 *
 * Read and not worked: there is nothing to press but the control that shows
 * the rest, since rewriting a plan in the middle of playing it is what the
 * booth is kept clear of.
 */
export function BoothCues({
  track,
  effects,
  isFolded,
}: {
  track: WorkspaceTrack;
  /** In the order they come. */
  effects: readonly SetEffect[];
  /**
   * Whether a long list may push what is under it down the page. Not while
   * there is a button there to be hit without looking.
   */
  isFolded: boolean;
}) {
  // The same array until what is sounding changes, so not a render a tick.
  const soundingIds = usePlayback((state) => state.soundingNow.effectIds);
  const cues = boothCues(effects, track.bpm, soundingIds);
  return <BoothCueList key={track.id} title={track.title} cues={cues} isFolded={isFolded} />;
}

/** `BoothCues` without the store, so that each of its states can be drawn. */
export function BoothCueList({
  title,
  cues,
  isFolded,
}: {
  title: string;
  cues: readonly BoothCue[];
  isFolded: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  if (cues.length === 0) return null;
  const hidden = isFolded ? Math.max(0, cues.length - CUES_SHOWN) : 0;
  const shown = hidden > 0 && !showAll ? cues.slice(0, CUES_SHOWN) : cues;

  return (
    <div className="flex flex-col items-start gap-1">
      <ul aria-label={`Effects on ${title}`} className="flex flex-col gap-0.5">
        {shown.map((cue) => (
          <li
            key={cue.id}
            data-sounding={cue.isSounding ? "" : undefined}
            {...(cue.isSounding ? { "aria-current": "true" as const } : {})}
            className={cx(
              "rounded-control flex items-baseline gap-x-3 px-2 py-0.5 text-body",
              cue.isSounding ? "font-medium text-black" : "text-ink",
            )}
            // The clip's own look on the timeline while it is heard: its hue
            // solid, and black on it.
            style={cue.isSounding ? { background: EFFECT_COLOR[cue.kind] } : {}}
          >
            <span className={cx("font-mono tabular-nums", !cue.isSounding && "text-ink-muted")}>
              {cue.at}
            </span>
            {/* Sized by the type it stands in, which the density sets. */}
            <span className="shrink-0 self-center [&>svg]:size-[1em]">
              <EffectMark kind={cue.kind} {...(cue.isSounding ? { color: "black" } : {})} />
            </span>
            <span className="min-w-0">
              {cue.line}{" "}
              <span className={cx("whitespace-nowrap", !cue.isSounding && "text-ink-muted")}>
                · {cue.length}
              </span>
            </span>
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <Button
          onPress={() => setShowAll(!showAll)}
          aria-expanded={showAll}
          className="text-ink-muted hover:bg-surface-hover hover:text-ink border-border hover:border-border-strong rounded-control flex min-h-target items-center border-(length:--border-width-control) px-5 py-2 text-body transition-colors"
        >
          {showAll ? "Show fewer effects" : `Show ${hidden} more effect${hidden === 1 ? "" : "s"}`}
        </Button>
      )}
    </div>
  );
}
