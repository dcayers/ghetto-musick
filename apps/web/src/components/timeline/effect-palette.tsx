import { ChipToolbar, type Chip } from "./chip-toolbar.js";
import { EffectMark } from "./effect-mark.js";
import type { EffectKind } from "../../lib/set-effects-api.js";
import { EFFECT_KINDS, EFFECT_LABEL } from "../../lib/set-effects.js";

/** The payload is an effect kind. */
export const EFFECT_MIME = "application/flowgraph-effect";

const CHIPS: readonly Chip[] = EFFECT_KINDS.map((kind) => ({
  id: kind,
  label: EFFECT_LABEL[kind],
  title: `${EFFECT_LABEL[kind]} — drag onto a song or a mix, or press to add it to the selected song at the cursor`,
  mark: <EffectMark kind={kind} />,
}));

/**
 * The effects, to drag onto a song.
 *
 * Pressing a chip adds it to the selected song at the cursor, which is the same
 * edit without the drag; each song's "Add effect" menu is the third way.
 */
export function EffectPalette({
  onPress,
  onDragStart,
  onDragEnd,
}: {
  onPress: (kind: EffectKind) => void;
  /** A browser hides a drag's payload until it is dropped, so it is told here too. */
  onDragStart: (kind: EffectKind) => void;
  onDragEnd: () => void;
}) {
  return (
    <ChipToolbar
      label="Effects"
      heading="Effects"
      chips={CHIPS}
      // The chips' ids are the kinds.
      onPress={(kind) => onPress(kind as EffectKind)}
      onDragStart={(kind, event) => {
        event.dataTransfer.setData(EFFECT_MIME, kind);
        onDragStart(kind as EffectKind);
      }}
      onDragEnd={onDragEnd}
    />
  );
}
