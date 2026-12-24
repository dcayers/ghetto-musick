import { useEffect, useSyncExternalStore } from "react";

import { CommandRegistry, type Command } from "../lib/commands.js";

/**
 * The workspace's one command registry, and the React side of it.
 *
 * Module-level for the same reason the store is: there is one workspace per
 * document, and a provider would have to wrap the layout, the nav and the
 * canvas — all of which other work edits — to reach the components that
 * register.
 */
export const commandRegistry = new CommandRegistry();

/**
 * Registers `commands` under `source` for as long as the caller is mounted.
 *
 * Pass a memoised list: a new array re-registers, which is the point when the
 * commands changed and churn when they did not.
 */
export function useRegisterCommands(source: string, commands: readonly Command[]): void {
  useEffect(() => commandRegistry.register(source, commands), [source, commands]);
}

const subscribe = (listener: () => void) => commandRegistry.subscribe(listener);
const snapshot = () => commandRegistry.commands();

/** Every registered command, re-rendering when the list changes. */
export function useRegisteredCommands(): readonly Command[] {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/* --------------------------------------------------------- surface reveal -- */

/**
 * A surface a command may need on screen before it can act on it.
 *
 * "Show in the library" means nothing on a phone whose library tab is behind
 * the graph, or on a tablet whose library is a closed drawer. Which surface is
 * showing is local state in each layout (`workspace-layout.tsx`), so the
 * mounted layout registers how to bring one forward, and commands ask for it
 * by name rather than knowing which layout is up.
 */
export type Surface = "library" | "graph" | "inspector";

let revealer: ((surface: Surface) => void) | null = null;

/** Registers the mounted layout's way of bringing a surface forward. */
export function useSurfaceRevealer(reveal: (surface: Surface) => void): void {
  useEffect(() => {
    revealer = reveal;
    return () => {
      if (revealer === reveal) revealer = null;
    };
  }, [reveal]);
}

/** Brings a surface forward, if the layout needs to. A no-op where it is always showing. */
export function revealSurface(surface: Surface): void {
  revealer?.(surface);
}
