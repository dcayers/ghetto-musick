import { LocateFixed, Maximize2, ZoomIn, ZoomOut } from "lucide-react";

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

/** Closer, further, and the whole set. The keys are `+`, `-` and `0`. */
export function ZoomControls({
  isFitted,
  canZoomIn,
  onZoom,
  onFit,
}: {
  isFitted: boolean;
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
      <IconButton icon={Maximize2} label="Fit the whole set (0)" isActive={isFitted} onPress={onFit} />
    </div>
  );
}
