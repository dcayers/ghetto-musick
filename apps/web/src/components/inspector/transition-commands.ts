import { useMemo } from "react";

import type { Command } from "../../lib/commands.js";
import { commandShortcut, currentPlatform, modifierNames } from "../../lib/shortcuts.js";
import { useRegisterCommands } from "../../state/commands.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { editInTimeline, showInGraph } from "../graph/timeline-link.js";

/**
 * The selected transition's commands: its block in the timeline, its edge on
 * the graph.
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

  const commands = useMemo((): Command[] => {
    const shared = {
      group: "view" as const,
      ...(detail !== null ? { detail } : {}),
      disabledReason: id === null ? "Select a transition first" : null,
    };
    const list: Command[] = [];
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
  }, [view, id, detail]);

  useRegisterCommands("selected-transition", commands);
}
