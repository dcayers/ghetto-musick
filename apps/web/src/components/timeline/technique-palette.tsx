import { LocateFixed, Maximize2, MoveHorizontal, ZoomIn, ZoomOut } from "lucide-react";

import { TECHNIQUE_MIME } from "../graph/technique-drag.js";
import { TechniqueMark } from "../primitives.js";
import { IconButton } from "../ui.js";
import { ChipToolbar, type Chip } from "./chip-toolbar.js";
import { TECHNIQUES } from "../../lib/workspace-data.js";
import { useTimelineEditor } from "../../state/timeline-editor.js";

const CHIPS: readonly Chip[] = Object.values(TECHNIQUES).map((spec) => ({
  id: spec.id,
  label: spec.label,
  title: `${spec.label} — drag onto a mix, or press to use it on the selected one`,
  mark: <TechniqueMark spec={spec} />,
}));

/**
 * The techniques, to drag onto a mix.
 *
 * Pressing a chip gives its technique to the selected mix, which is the same
 * edit without the drag; each mix's own menu is the third way, for one that is
 * not selected.
 */
export function TechniquePalette({
  onPress,
  onDragEnd,
}: {
  onPress: (technique: string) => void;
  onDragEnd: () => void;
}) {
  return (
    <ChipToolbar
      label="Techniques"
      heading="Mixes"
      chips={CHIPS}
      onPress={onPress}
      onDragStart={(technique, event) => event.dataTransfer.setData(TECHNIQUE_MIME, technique)}
      onDragEnd={onDragEnd}
    />
  );
}

/**
 * Whether the timeline goes along with Play. It stops by itself when the DJ
 * scrolls away, and this is the way back.
 */
export function FollowToggle({ onPress }: { onPress: () => void }) {
  const follow = useTimelineEditor((state) => state.follow);
  return (
    <IconButton
      icon={LocateFixed}
      label="Follow the playhead"
      isActive={follow === "on"}
      onPress={onPress}
    />
  );
}

/**
 * Closer, further, and the whole set. The keys are `+`, `-` and `0`.
 *
 * A long set does not fit at a size that can be read. The last button then
 * says what it does do, and so does its mark.
 */
export function ZoomControls({
  isFitted,
  isWhole,
  canZoomIn,
  onZoom,
  onFit,
}: {
  isFitted: boolean;
  /** False when the set is too long to be readable whole, and scrolls at its furthest out. */
  isWhole: boolean;
  canZoomIn: boolean;
  onZoom: (direction: -1 | 1) => void;
  onFit: () => void;
}) {
  return (
    <div role="group" aria-label="Timeline zoom" className="flex shrink-0 items-center">
      <IconButton
        icon={ZoomOut}
        label="Zoom out (−)"
        isDisabled={isFitted}
        onPress={() => onZoom(-1)}
      />
      <IconButton icon={ZoomIn} label="Zoom in (+)" isDisabled={!canZoomIn} onPress={() => onZoom(1)} />
      <IconButton
        icon={isWhole ? Maximize2 : MoveHorizontal}
        label={
          isWhole
            ? "Fit the whole set (0)"
            : "Zoom all the way out (0). The set is too long to show whole, so it scrolls"
        }
        isActive={isFitted}
        onPress={onFit}
      />
    </div>
  );
}
