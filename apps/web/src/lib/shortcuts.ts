/**
 * The shortcut reference: every key and gesture the workspace actually
 * answers to, in one list.
 *
 * Each entry here mirrors a handler somewhere else — the tool rail's
 * accelerators, the canvas's key handler, the timeline card's Alt+Arrow, the
 * library row's double-click. The tool letters are *passed in* from the rail's
 * own list rather than restated, because those five are the ones most likely
 * to change and the ones a stale reference would most confidently get wrong.
 * The rest are written out, and each names the file that owns the behaviour so
 * a change there has an obvious second place to look.
 *
 * Nothing is listed that the code does not do. A reference that promises a
 * shortcut the app ignores teaches the DJ to distrust the reference.
 */

/** One way to perform an action: a key chord, or a pointer gesture in words. */
export type ShortcutInput =
  | { readonly kind: "chord"; readonly keys: readonly string[] }
  | { readonly kind: "gesture"; readonly text: string };

export interface Shortcut {
  /** Alternatives — any one of them performs the action. */
  readonly inputs: readonly ShortcutInput[];
  readonly action: string;
}

export interface ShortcutGroup {
  readonly id: string;
  readonly title: string;
  readonly shortcuts: readonly Shortcut[];
}

/** The subset of a tool-rail entry the reference needs. */
export interface ToolShortcut {
  readonly label: string;
  readonly shortcut: string;
}

/** Platform-specific modifier names, so a Mac user reads ⌘ and ⌥ and nobody else does. */
export interface ModifierNames {
  readonly mod: string;
  readonly alt: string;
  readonly shift: string;
}

/**
 * Which modifier names to print.
 *
 * Takes the platform string rather than reading `navigator` itself so it can
 * be tested, and so a server render (there is none today) would not throw.
 */
export function modifierNames(platform: string): ModifierNames {
  const isApple = /mac|iphone|ipad|ipod/i.test(platform);
  return isApple
    ? { mod: "⌘", alt: "⌥", shift: "⇧" }
    : { mod: "Ctrl", alt: "Alt", shift: "Shift" };
}

/** The current platform, best effort. */
export function currentPlatform(): string {
  if (typeof navigator === "undefined") return "";
  const hinted = (
    navigator as Navigator & { userAgentData?: { platform?: string } }
  ).userAgentData?.platform;
  return hinted ?? navigator.platform ?? "";
}

const chord = (...keys: string[]): ShortcutInput => ({ kind: "chord", keys });
const gesture = (text: string): ShortcutInput => ({ kind: "gesture", text });

/** The key that opens the reference. Shared with the listener so the two cannot disagree. */
export const SHORTCUT_REFERENCE_KEY = "?";

export function shortcutGroups(
  tools: readonly ToolShortcut[],
  names: ModifierNames,
): ShortcutGroup[] {
  return [
    {
      // canvas-tools.tsx — the rail's accelerators. Bare letters only: any
      // modifier, or focus in a text field or list, leaves the key alone.
      id: "tools",
      title: "Canvas tools",
      shortcuts: tools.map((tool) => ({
        inputs: [chord(tool.shortcut.toUpperCase())],
        action: tool.label,
      })),
    },
    {
      // graph-canvas.tsx — `handleCanvasKeyDown` and React Flow's own
      // pointer defaults (pan on drag, zoom on scroll and double-click).
      id: "canvas",
      title: "Graph",
      shortcuts: [
        {
          inputs: [gesture("Drag from a track's edge to another track")],
          action: "Draw a transition",
        },
        {
          inputs: [chord("C"), gesture("then Enter on the target track")],
          action: "Draw a transition from the keyboard",
        },
        { inputs: [chord("Esc")], action: "Cancel a transition being drawn" },
        {
          inputs: [chord(names.mod), gesture("click")],
          action: "Add a track to the selection",
        },
        {
          inputs: [chord("Delete"), chord("Backspace")],
          action: "Remove the selected track (with undo)",
        },
        {
          inputs: [chord(names.mod, "Z")],
          action: "Undo",
        },
        {
          inputs: [chord(names.shift, names.mod, "Z")],
          action: "Redo",
        },
        { inputs: [gesture("Drag empty canvas")], action: "Pan" },
        {
          inputs: [gesture("Scroll"), gesture("double-click empty canvas")],
          action: "Zoom",
        },
      ],
    },
    {
      // library-panel.tsx — the row's double-click and its list key handler.
      id: "library",
      title: "Library",
      shortcuts: [
        {
          inputs: [gesture("Double-click a track")],
          action: "Place it on the graph",
        },
        {
          inputs: [gesture("Drag a track onto the graph")],
          action: "Place it where you drop it",
        },
        {
          inputs: [gesture("Drag a track onto the set")],
          action: "Add it to the set",
        },
        {
          inputs: [chord("↑"), chord("↓"), chord("Home"), chord("End")],
          action: "Move through the list",
        },
      ],
    },
    {
      // set-timeline.tsx — the card's `onKeyDown` and its drag handlers.
      id: "set",
      title: "Set",
      shortcuts: [
        {
          inputs: [chord(names.alt, "←"), chord(names.alt, "→")],
          action: "Move the focused track earlier or later",
        },
        { inputs: [gesture("Drag a track card")], action: "Reorder the set" },
      ],
    },
    {
      // workspace-layout.tsx — the splitter's own key handler.
      id: "panels",
      title: "Panels",
      shortcuts: [
        {
          inputs: [chord("←"), chord("→"), chord("↑"), chord("↓")],
          action: "Resize the focused divider",
        },
        {
          inputs: [chord("Home"), chord("End")],
          action: "Take it to its smallest or largest size",
        },
        {
          inputs: [gesture("Double-click a divider")],
          action: "Reset its size",
        },
      ],
    },
    {
      // ui.tsx — the inspector waveform's scrub handler.
      id: "inspector",
      title: "Inspector waveform",
      shortcuts: [
        {
          inputs: [chord("←"), chord("→")],
          action: "Step by 5 seconds",
        },
        {
          inputs: [chord("Page Up"), chord("Page Down")],
          action: "Step by 30 seconds",
        },
        {
          inputs: [chord("Home"), chord("End")],
          action: "Jump to the start or end",
        },
      ],
    },
    {
      // booth-view.tsx, and the reference's own listener.
      id: "general",
      title: "General",
      shortcuts: [
        { inputs: [chord("Esc")], action: "Leave booth view" },
        {
          inputs: [chord(SHORTCUT_REFERENCE_KEY)],
          action: "Show this reference",
        },
      ],
    },
  ];
}
