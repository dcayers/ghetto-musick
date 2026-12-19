import { useMemo } from "react";
import { useReactFlow } from "@xyflow/react";

import type { Command } from "../../lib/commands.js";
import { commandShortcut, currentPlatform, modifierNames } from "../../lib/shortcuts.js";
import { revealSurface, useRegisterCommands } from "../../state/commands.js";
import { useWorkspace } from "../../state/workspace.js";

/**
 * The canvas's commands: framing, its chrome, and showing a track on it.
 *
 * Kept out of `graph-canvas.tsx` so the canvas passes its local state in one
 * call. Registered by the canvas because the canvas is what can do them: with
 * the graph view switched off there is no viewport to fit, and the palette
 * stops offering to fit it.
 */
export function useCanvasCommands({
  onFitView,
  showMiniMap,
  onToggleMiniMap,
  onShowShortcuts,
}: {
  onFitView: () => void;
  showMiniMap: boolean;
  onToggleMiniMap: () => void;
  onShowShortcuts: () => void;
}): void {
  const tracks = useWorkspace((state) => state.tracks);
  const graphNodes = useWorkspace((state) => state.nodes);
  const { fitView } = useReactFlow();

  const commands = useMemo((): Command[] => {
    const names = modifierNames(currentPlatform());
    const list: Command[] = [
      {
        id: "canvas-fit-view",
        title: "Fit graph to view",
        group: "view",
        keywords: ["zoom", "frame", "fit view", "whole graph"],
        run: () => {
          revealSurface("graph");
          onFitView();
        },
      },
      {
        id: "canvas-toggle-minimap",
        // The same words the framing cluster's button uses.
        title: showMiniMap ? "Hide graph overview" : "Show graph overview",
        group: "view",
        keywords: ["minimap", "map", "toggle"],
        run: onToggleMiniMap,
      },
      {
        id: "shortcut-reference",
        title: "Show keys and gestures",
        group: "help",
        keywords: ["shortcuts", "keyboard", "help", "reference"],
        shortcut: commandShortcut("shortcut-reference", names),
        run: onShowShortcuts,
      },
    ];

    const byId = new Map(tracks.map((track) => [track.id, track]));
    for (const node of graphNodes) {
      const track = byId.get(node.trackId);
      if (!track) continue;
      list.push({
        id: `canvas-track:${track.id}`,
        title: track.title,
        ...(track.artist ? { detail: track.artist } : {}),
        label: `Show ${track.title}${track.artist ? ` by ${track.artist}` : ""} on the canvas`,
        group: "canvas-tracks",
        run: () => {
          revealSurface("graph");
          useWorkspace.getState().selectTrack(track.id);
          // The same framing as the Focus selection button, then focus on the
          // node itself so the keyboard carries on from the track it asked for.
          // After the move: the canvas renders only what is in view, so the
          // node may not exist in the DOM until the viewport arrives.
          void fitView({
            nodes: [{ id: node.id }],
            padding: 1.2,
            maxZoom: 1.2,
            duration: 200,
          }).then(() => {
            requestAnimationFrame(() => {
              const element = document.querySelector<HTMLElement>(
                `.react-flow__node[data-id="${CSS.escape(node.id)}"]`,
              );
              element?.focus();
            });
          });
        },
      });
    }
    return list;
  }, [tracks, graphNodes, showMiniMap, onFitView, onToggleMiniMap, onShowShortcuts, fitView]);

  useRegisterCommands("canvas", commands);
}
