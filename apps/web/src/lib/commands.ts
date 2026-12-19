/**
 * The command registry: what the command palette can do, and nothing else.
 *
 * The palette owns no behaviour. Every command is registered by the component
 * that already performs the action — the canvas registers "Fit graph to view"
 * because it owns the viewport, the export button registers "Export to
 * Serato" because it owns the export dialog — and is withdrawn when that
 * component unmounts. So the palette cannot list an action the workspace is
 * not currently able to take: with the graph view switched off there is no
 * canvas, and so no "Fit graph to view" to choose.
 *
 * This module is plain data and a subscription, with no React in it, so the
 * rules about ordering and replacement are testable on their own. The React
 * binding is `state/commands.ts`.
 */

import type { ShortcutInput } from "./shortcuts.js";

/**
 * The palette's sections, in the order they are shown.
 *
 * `queryOnly` groups appear only once the DJ has typed something: they hold
 * one command per track, and a library of five thousand tracks listed under an
 * empty search is a scroll, not a palette. `limit` caps how many of a group's
 * matches are shown, for the same reason.
 */
export const COMMAND_GROUPS = [
  { id: "edit", title: "Edit" },
  { id: "set", title: "Set" },
  { id: "view", title: "View" },
  { id: "library", title: "Library" },
  {
    id: "canvas-tracks",
    title: "Show on the canvas",
    queryOnly: true,
    limit: 6,
  },
  {
    id: "library-tracks",
    title: "Show in the library",
    queryOnly: true,
    limit: 6,
  },
  { id: "help", title: "Help" },
  { id: "account", title: "Account" },
] as const satisfies readonly CommandGroup[];

export interface CommandGroup {
  readonly id: string;
  readonly title: string;
  readonly queryOnly?: boolean;
  readonly limit?: number;
}

export type CommandGroupId = (typeof COMMAND_GROUPS)[number]["id"];

/**
 * The id reserved for switching sets.
 *
 * The set switcher is being built separately. When it lands, it registers one
 * command under this id in the "set" group — `useRegisterCommands("set-switcher",
 * [{ id: SWITCH_SET_COMMAND_ID, title: "Switch set…", group: "set", run }])`
 * from whichever component owns the switcher — and the palette lists it with
 * nothing else to change. Until then nothing registers it, so the palette does
 * not offer it: a "Switch set…" that opened nothing would be exactly the false
 * claim this registry exists to prevent.
 */
export const SWITCH_SET_COMMAND_ID = "switch-set";

export interface Command {
  /** Unique across the registry. The first source to register an id keeps it. */
  readonly id: string;
  /** What the command does, as an imperative: "Fit graph to view". */
  readonly title: string;
  readonly group: CommandGroupId;
  /** Secondary text shown after the title — a track's artist, say. Matched too. */
  readonly detail?: string;
  /** Other words the DJ might type for this: "zoom", "frame". Matched, never shown. */
  readonly keywords?: readonly string[];
  /** The command's accessible name, when the title alone would be ambiguous out of its section. */
  readonly label?: string;
  /**
   * Where the command sits in its group before anything is typed; lower comes
   * first, default 0, ties in registration order. Registration order alone is
   * React's effect order — children before parents — which is no order a DJ
   * would choose.
   */
  readonly order?: number;
  /** The keys that do the same thing outside the palette, from `lib/shortcuts.ts`. */
  readonly shortcut?: readonly ShortcutInput[];
  /**
   * Why the command cannot run right now, or absent when it can.
   *
   * A command that exists but is blocked — Undo with nothing to undo, Publish
   * while an edit is saving — is shown disabled with its reason rather than
   * hidden, so the DJ learns why instead of wondering where it went.
   */
  readonly disabledReason?: string | null;
  readonly run: () => void;
}

/**
 * Commands grouped by the component that registered them.
 *
 * A source replaces its whole list on every registration, which is how a
 * command's title or disabled reason stays current: the owner re-registers
 * when its state changes and the old entries go with it.
 */
export class CommandRegistry {
  readonly #sources = new Map<string, readonly Command[]>();
  readonly #listeners = new Set<() => void>();
  #snapshot: readonly Command[] = [];

  /**
   * Sets a source's commands. Returns a function that withdraws them.
   *
   * The withdrawal only removes what this call registered. Under StrictMode,
   * or when an owner re-registers before its previous cleanup has run, a
   * stale cleanup would otherwise delete the newer list.
   */
  register(source: string, commands: readonly Command[]): () => void {
    this.#sources.set(source, commands);
    this.#publish();
    return () => {
      if (this.#sources.get(source) !== commands) return;
      this.#sources.delete(source);
      this.#publish();
    };
  }

  /** Every registered command, in registration order. Stable between changes. */
  commands(): readonly Command[] {
    return this.#snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #publish(): void {
    const seen = new Set<string>();
    const next: Command[] = [];
    for (const commands of this.#sources.values()) {
      for (const command of commands) {
        // First registration wins. Two owners claiming one id is a bug in one
        // of them; listing both would put two identical rows in the palette,
        // and React keys would collide.
        if (seen.has(command.id)) continue;
        seen.add(command.id);
        next.push(command);
      }
    }
    this.#snapshot = next;
    for (const listener of this.#listeners) listener();
  }
}
