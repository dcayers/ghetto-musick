import { Button } from "react-aria-components";

import { effectCountText } from "../lib/set-effect-text.js";
import type { SetEffect } from "../lib/set-effects-api.js";
import { effectName } from "../lib/song-effects.js";
import type { WorkspaceTrack } from "../lib/workspace-data.js";
import { usePlayback } from "../state/playback.js";
import { useIsItemPlaying } from "../state/playing-now.js";
import { useSetEffects } from "../state/set-effects.js";
import { cx } from "./primitives.js";
import { EFFECT_COLOR, EffectMark } from "./timeline/effect-mark.js";
import { Hint } from "./ui.js";

/**
 * A song's effects in its row: how many, and a mark for each in the order they
 * are played.
 *
 * Each mark is a control that opens its clip in the inspector, as the planned
 * transition two columns along does. All of them and not the first few: this
 * is the view a screen reader reads the set in, and it has no "and 3 more".
 */
export function EffectsCell({
  effects,
  track,
  plannedOnly,
}: {
  effects: readonly SetEffect[];
  track: Pick<WorkspaceTrack, "title" | "bpm">;
  /** Why none of them will be heard, or null when they will be. */
  plannedOnly: string | null;
}) {
  const count = effectCountText(effects.length);
  if (count === null) return null;
  return (
    <span className="flex items-center gap-1">
      <span className="text-ink-muted font-mono text-meta tabular-nums">
        <span aria-hidden="true">{effects.length}</span>
        <span className="sr-only">{count}</span>
      </span>
      {/* Four to a line. A song with more of them makes its row taller, and
          not every row's column wider. The width is asked for outright: a
          table gives a column no more than its narrowest line needs, and
          that would be one mark. */}
      <span className="flex w-max max-w-24 flex-wrap">
        {effects.map((effect) => (
          <EffectButton
            key={effect.id}
            effect={effect}
            name={[
              effectName(effect, track.title, track.bpm),
              ...(plannedOnly === null ? [] : [plannedOnly]),
            ].join(". ")}
            isPlannedOnly={plannedOnly !== null}
          />
        ))}
      </span>
    </span>
  );
}

function EffectButton({
  effect,
  name,
  isPlannedOnly,
}: {
  effect: SetEffect;
  name: string;
  isPlannedOnly: boolean;
}) {
  const isSelected = useSetEffects((state) => state.selectedEffectId === effect.id);
  const isSounding = usePlayback((state) => state.soundingNow.effectIds.includes(effect.id));

  return (
    <Hint label={name}>
      <Button
        data-effect-id={effect.id}
        data-sounding={isSounding ? "" : undefined}
        aria-label={name}
        {...(isSelected ? { "aria-current": "true" as const } : {})}
        onPress={() => useSetEffects.getState().selectEffect(effect.id)}
        className={cx(
          "rounded-control grid size-6 place-items-center border transition-colors",
          isSelected
            ? "border-accent ring-accent bg-surface-selected ring-1"
            : "border-transparent hover:border-border-strong hover:bg-surface-overlay",
        )}
        // Solid hue under a black mark while it is heard: the clip's own look
        // on the timeline at that moment.
        style={isSounding ? { background: EFFECT_COLOR[effect.kind] } : {}}
      >
        <EffectMark
          kind={effect.kind}
          {...(isSounding
            ? { color: "black" }
            : isPlannedOnly
              ? { color: "var(--color-ink-subtle)" }
              : {})}
        />
      </Button>
    </Hint>
  );
}

/**
 * The bar at the front of the row of a song that can be heard.
 *
 * In ink, as the Timeline's playhead is, and never violet: the row that is
 * selected is very often another. Said as well as drawn, because this table is
 * how the set is read by someone who cannot see the lane.
 */
export function PlayingMark({ setItemId }: { setItemId: string }) {
  if (!useIsItemPlaying(setItemId)) return null;
  return (
    <span data-playing="" className="bg-ink absolute inset-y-0 left-0 w-1">
      <span className="sr-only">Playing</span>
    </span>
  );
}
