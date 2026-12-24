import { MousePointerSquareDashed, PanelRightClose } from "lucide-react";
import { Panel, EmptyState } from "../primitives.js";
import { IconButton } from "../ui.js";
import { EffectGroupInspector } from "./effect-group-inspector.js";
import { EffectInspector, useSelectedEffects } from "./effect-inspector.js";
import { TrackInspector } from "./track-inspector.js";
import { TransitionInspector } from "./transition-inspector.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";

/**
 * The right column.
 *
 * Selecting an edge replaces the track details entirely rather than appending
 * a section (§10) — a transition is a different subject, not an attribute of
 * the track, and showing both at once is what makes an inspector feel like a
 * dump rather than a view of the thing you selected. An effect on the timeline
 * is a third such subject, and choosing one lets go of the other two. Several
 * effects are a subject of their own: what they are set to differs, and what
 * can be done to them does not.
 *
 * There is no loading state here on purpose. `LiveWorkspace` holds the whole
 * shell back until the store actually holds live data, so by the time this
 * mounts the selection reads straight out of the store. A skeleton would be
 * scaffolding for a frame that never renders.
 */
export function InspectorPanel() {
  const selectedTrackId = useWorkspace((state) => state.selectedTrackId);
  const selectedTransitionId = useWorkspace((state) => state.selectedTransitionId);
  const transitions = useWorkspace((state) => state.transitions);
  const togglePanel = useWorkspace((state) => state.togglePanel);

  const transition = selectedTransitionId
    ? (transitions.find((tx) => tx.id === selectedTransitionId) ?? null)
    : null;
  const track = useTrackById(selectedTrackId);
  const effects = useSelectedEffects();
  const [effect] = effects;

  return (
    <Panel
      title="Inspector"
      className="min-h-0"
      actions={
        // The layout leaves a restore rail behind; without this the rail can
        // never be reached in the first place.
        <IconButton
          icon={PanelRightClose}
          label="Hide inspector"
          size={14}
          onPress={() => togglePanel("inspector")}
        />
      }
    >
      {effects.length > 1 ? (
        <EffectGroupInspector effects={effects} />
      ) : effect ? (
        <EffectInspector effect={effect} />
      ) : transition ? (
        <TransitionInspector transition={transition} />
      ) : track ? (
        <TrackInspector track={track} />
      ) : (
        <EmptyState
          icon={<MousePointerSquareDashed size={22} aria-hidden="true" />}
          title="Select a track or transition"
          hint="Choosing a track opens its metadata, waveform, hot cues, and stems. Choosing a transition opens its technique, cue points, and compatibility."
        />
      )}
    </Panel>
  );
}
