import type { ReactNode } from "react";
import {
  LocateFixed,
  Maximize2,
  MoveHorizontal,
  ScanSearch,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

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

/** Why it is off, over a button that is: one that cannot be pressed has no tooltip of its own. */
function WhyOff({ reason, children }: { reason: string | null; children: ReactNode }) {
  return (
    <span title={reason ?? undefined} className="inline-flex">
      {children}
    </span>
  );
}

/**
 * Closer, further, to what is selected, and the whole set. The keys are `+`,
 * `-`, `Z` and `0`.
 *
 * Each says what it does in terms of the music: from which press on there are
 * beats to be seen, and at both ends why it goes no further.
 *
 * A long set does not fit at a size that can be read. The last button then
 * says what it does do, and so does its mark.
 */
export function ZoomControls({
  isFitted,
  isWhole,
  canZoomIn,
  showsBeatsNext,
  canShowSelected,
  onZoom,
  onShowSelected,
  onFit,
}: {
  isFitted: boolean;
  /** False when the set is too long to be readable whole, and scrolls at its furthest out. */
  isWhole: boolean;
  canZoomIn: boolean;
  /** True when the next step in is the one that brings the beats. */
  showsBeatsNext: boolean;
  /** False with nothing selected and no loop. */
  canShowSelected: boolean;
  onZoom: (direction: -1 | 1) => void;
  onShowSelected: () => void;
  onFit: () => void;
}) {
  const out = !isFitted
    ? "Zoom out (−)"
    : isWhole
      ? "Zoom out (−). The whole set is showing"
      : "Zoom out (−). This is as far out as the songs can be read";
  const closer = !canZoomIn
    ? "Zoom in (+). This is as close as it goes"
    : showsBeatsNext
      ? "Zoom in (+). Beats show from here"
      : "Zoom in (+)";
  const toSelected = canShowSelected
    ? "Zoom to what is selected (Z)"
    : "Zoom to what is selected (Z). Select a song, a mix or an effect first, or set a loop";
  return (
    <div role="group" aria-label="Timeline zoom" className="flex shrink-0 items-center">
      <WhyOff reason={isFitted ? out : null}>
        <IconButton icon={ZoomOut} label={out} isDisabled={isFitted} onPress={() => onZoom(-1)} />
      </WhyOff>
      <WhyOff reason={canZoomIn ? null : closer}>
        <IconButton
          icon={ZoomIn}
          label={closer}
          isDisabled={!canZoomIn}
          onPress={() => onZoom(1)}
        />
      </WhyOff>
      <WhyOff reason={canShowSelected ? null : toSelected}>
        <IconButton
          icon={ScanSearch}
          label={toSelected}
          isDisabled={!canShowSelected}
          onPress={onShowSelected}
        />
      </WhyOff>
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
