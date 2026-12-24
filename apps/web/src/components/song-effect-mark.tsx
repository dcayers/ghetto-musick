import type { EffectKind } from "../lib/set-effects-api.js";
import { EffectMark } from "./timeline/effect-mark.js";

/**
 * An effect's mark away from the Timeline: struck through, and out of its hue,
 * when the set does not play it, as its clip is there.
 */
export function SongEffectMark({
  kind,
  isPlayed,
  size = 12,
  color,
}: {
  kind: EffectKind;
  isPlayed: boolean;
  size?: number;
  /** In place of the kind's own hue. */
  color?: string | undefined;
}) {
  if (isPlayed) return <EffectMark kind={kind} size={size} {...(color === undefined ? {} : { color })} />;
  return (
    <span data-unplayed="" className="relative flex shrink-0">
      <EffectMark kind={kind} size={size} color="var(--color-ink-subtle)" />
      <span
        className="bg-ink absolute top-1/2 left-1/2 h-px -translate-x-1/2 -rotate-45"
        style={{ width: Math.round(size * 1.35) }}
      />
    </span>
  );
}
