import { useEffect, useMemo } from "react";

import type { Command } from "../../lib/commands.js";
import {
  HEAR_MIX_KEY,
  commandShortcut,
  currentPlatform,
  modifierNames,
} from "../../lib/shortcuts.js";
import { useRegisterCommands } from "../../state/commands.js";
import { toggleAudition, useAuditionOf, useIsAuditioning } from "../../state/playback.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { isTypingTarget } from "../canvas-tools.js";
import { editInTimeline, showInGraph } from "../graph/timeline-link.js";

/**
 * The selected transition's commands: hearing it on its own, its block in the
 * timeline, its edge on the graph.
 *
 * Registered from the always-mounted palette rather than from the inspector,
 * which a collapsed column or a closed drawer takes away while the transition
 * is still selected. Only the views it could go to are offered: "Edit in
 * timeline" while the timeline is showing would do nothing when chosen.
 */
export function useTransitionCommands(): void {
  const view = useWorkspace((state) => state.view);
  const transition = useWorkspace((state) =>
    state.selectedTransitionId === null
      ? null
      : (state.transitions.find((tx) => tx.id === state.selectedTransitionId) ?? null),
  );
  const from = useTrackById(transition?.sourceTrackId);
  const to = useTrackById(transition?.targetTrackId);

  const id = transition?.id ?? null;
  const detail = from && to ? `${from.title} → ${to.title}` : null;
  const isHearing = useIsAuditioning(id);
  const cannotHear = useAuditionOf(id)?.blocker != null && !isHearing;
  useHearMixKey();

  const commands = useMemo((): Command[] => {
    const shared = {
      group: "view" as const,
      ...(detail !== null ? { detail } : {}),
      disabledReason: id === null ? "Select a transition first" : null,
    };
    const list: Command[] = [
      {
        ...shared,
        id: "transition-hear",
        // With "Play set", which is the other thing there is to listen to.
        group: "set",
        title: isHearing ? "Stop hearing this mix" : "Hear this mix",
        keywords: ["audition", "play", "listen", "preview", "transition"],
        shortcut: commandShortcut("hear-mix", modifierNames(currentPlatform())),
        disabledReason:
          shared.disabledReason ?? (cannotHear ? "Neither song can be played" : null),
        run: () => {
          if (id !== null) toggleAudition(id);
        },
      },
    ];
    if (view !== "timeline") {
      list.push({
        ...shared,
        id: "transition-edit-in-timeline",
        title: "Edit transition in timeline",
        keywords: ["open", "mix", "edge", "block"],
        // The key is the canvas's, so it is only promised where it works.
        ...(view === "graph"
          ? { shortcut: commandShortcut("edit-in-timeline", modifierNames(currentPlatform())) }
          : {}),
        run: () => {
          if (id !== null) editInTimeline(id);
        },
      });
    }
    if (view !== "graph") {
      list.push({
        ...shared,
        id: "transition-show-in-graph",
        title: "Show transition in graph",
        keywords: ["edge", "canvas", "reveal"],
        run: () => {
          if (id !== null) showInGraph(id);
        },
      });
    }
    return list;
  }, [view, id, detail, isHearing, cannotHear]);

  useRegisterCommands("selected-transition", commands);
}

/**
 * A plays the selected transition on its own, and stops it again.
 *
 * In every view, because the transition stays selected across them. On the
 * graph the edge the focus is on wins over the selected one, as it does for E:
 * they differ while the DJ is tabbing across the labels, and there a key means
 * the one being read out. It is selected too, so the inspector shows what is
 * being heard.
 *
 * Stands down where the canvas's letters do (a field, a list's typeahead, a
 * dialog) and in the booth. Listened for in the capture phase, because React
 * Aria stops the keys pressed on its own controls from bubbling.
 */
function useHearMixKey(): void {
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== HEAR_MIX_KEY || event.repeat || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
      const { boothOpen, transitions, selectedTransitionId, selectTransition } =
        useWorkspace.getState();
      if (boothOpen) return;

      const focused =
        event.target instanceof Element
          ? event.target.closest("[data-id]")?.getAttribute("data-id")
          : undefined;
      const id = transitions.find((tx) => tx.id === focused)?.id ?? selectedTransitionId;
      if (id === null) return;
      event.preventDefault();
      if (id !== selectedTransitionId) selectTransition(id);
      toggleAudition(id);
    }
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, []);
}
