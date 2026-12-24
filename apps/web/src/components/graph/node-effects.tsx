import { useConnection } from "@xyflow/react";
import { Button } from "react-aria-components";

import { effectKinds, effectsSentence, type SongEffect } from "../../lib/song-effects.js";
import { cx } from "../primitives.js";
import { SongEffectMark } from "../song-effect-mark.js";
import { Hint } from "../ui.js";
import { editEffectInTimeline } from "./timeline-link.js";

/**
 * The effects the open set lays over a track, on its node.
 *
 * A mark for each kind and how many there are, in the footer's own pill. What
 * they are is said on hover and on focus, and pressing it opens the first of
 * them that is played in the timeline, which is where they are worked on.
 *
 * Beside the card's content and not in it: the content is decoration for the
 * node and kept from screen readers whole, and this is a control.
 */
export function NodeEffects({ effects }: { effects: readonly SongEffect[] }) {
  // A transition being dragged can be dropped anywhere on a card, and React
  // Flow asks what is under the pointer. While one is, this is not there.
  const isConnecting = useConnection((connection) => connection.inProgress);
  const sentence = effectsSentence(effects);
  const first = effects.find(({ isPlayed }) => isPlayed) ?? effects[0];
  if (sentence === null || first === undefined) return null;

  return (
    <Hint label={sentence}>
      <Button
        onPress={() => editEffectInTimeline(first.effect.id)}
        aria-label={`${sentence}. Open in the timeline`}
        className={cx(
          "nodrag nopan group/effects absolute right-1.5 bottom-[3px] z-[2] flex h-6 items-center",
          "group-data-[tool=connect]/canvas:pointer-events-none",
          isConnecting && "pointer-events-none",
        )}
      >
        <EffectCount
          effects={effects}
          className="border-border-quiet bg-surface-card group-data-[hovered]/effects:border-border-strong group-data-[hovered]/effects:text-ink rounded-full border px-1.5 py-px transition-colors"
        />
      </Button>
    </Hint>
  );
}

/**
 * One mark a kind, and the count: what is there, without what each one does.
 * A kind is struck through when a trim has cut out every effect of it.
 */
export function EffectCount({
  effects,
  size = 10,
  className,
}: {
  effects: readonly SongEffect[];
  size?: number;
  className?: string;
}) {
  return (
    <span className={cx("text-ink-muted flex shrink-0 items-center gap-1 text-meta", className)}>
      {effectKinds(effects).map(({ kind, isPlayed }) => (
        <SongEffectMark key={kind} kind={kind} isPlayed={isPlayed} size={size} />
      ))}
      <span className="font-mono tabular-nums">{effects.length}</span>
    </span>
  );
}
