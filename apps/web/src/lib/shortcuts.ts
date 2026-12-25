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
  return isApplePlatform(platform)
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

/** The letter that, with the platform's command key, opens the command palette. */
export const COMMAND_PALETTE_KEY = "k";

/** The letter that opens the selected transition in the timeline, from the graph. */
export const EDIT_IN_TIMELINE_KEY = "e";

/** The letter that plays the selected transition on its own, in any view. A for audition. */
export const HEAR_MIX_KEY = "a";

/** The two that take the timeline's cursor from hot cue to hot cue. < and > are on them. */
export const PREVIOUS_CUE_KEY = ",";
export const NEXT_CUE_KEY = ".";

/** The letter that splits the song under the timeline's cursor. */
export const SPLIT_KEY = "s";

/** The letter that makes one song of its two parts again, with the cursor in either. */
export const JOIN_KEY = "j";

/** The letter that turns snapping off on the timeline, and back on. */
export const SNAP_KEY = "n";

/** The letter that fills the timeline's window with what is selected. */
export const ZOOM_TO_SELECTED_KEY = "z";

/** The letters that start and end the loop at the timeline's cursor, and the one that turns it on and off. */
export const LOOP_START_KEY = "i";
export const LOOP_END_KEY = "o";
export const LOOP_KEY = "l";

/** True on the platforms whose command key is ⌘ rather than Ctrl. */
export function isApplePlatform(platform: string): boolean {
  return /mac|iphone|ipad|ipod/i.test(platform);
}

interface ChordEvent {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/**
 * Whether a key event is the command-palette chord: ⌘K on Apple platforms,
 * Ctrl+K everywhere else.
 *
 * Stricter than the history chord, which takes either modifier. On a Mac,
 * Ctrl+K is the Cocoa text system's "delete to end of line" in every text
 * field, so taking it there would steal an editing key from the DJ; ⌘K types
 * nothing anywhere. Off Apple platforms the Meta key belongs to the OS.
 */
export function isCommandPaletteChord(
  event: ChordEvent,
  platform: string,
): boolean {
  if (event.key.toLowerCase() !== COMMAND_PALETTE_KEY) return false;
  if (event.altKey || event.shiftKey) return false;
  return isApplePlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

/**
 * The actions that are both in this reference and in the command palette.
 *
 * Keyed so the palette can print the same keys the reference does without
 * restating them: each entry below is used by `shortcutGroups` *and* by the
 * command that performs the action, so the two cannot drift apart.
 */
export type CommandShortcutId =
  | "undo"
  | "redo"
  | "shortcut-reference"
  | "command-palette"
  | "edit-in-timeline"
  | "hear-mix"
  | "play"
  | "play-from-selected";

export function commandShortcut(
  id: CommandShortcutId,
  names: ModifierNames,
): readonly ShortcutInput[] {
  switch (id) {
    case "undo":
      return [chord(names.mod, "Z")];
    case "redo":
      return [chord(names.shift, names.mod, "Z")];
    case "shortcut-reference":
      return [chord(SHORTCUT_REFERENCE_KEY)];
    case "command-palette":
      return [chord(names.mod, COMMAND_PALETTE_KEY.toUpperCase())];
    case "edit-in-timeline":
      return [chord(EDIT_IN_TIMELINE_KEY.toUpperCase())];
    case "hear-mix":
      return [chord(HEAR_MIX_KEY.toUpperCase())];
    case "play":
      return [chord("Space")];
    case "play-from-selected":
      return [chord(names.shift, "Space")];
  }
}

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
          inputs: [
            gesture("Double-click a transition"),
            ...commandShortcut("edit-in-timeline", names),
          ],
          action: "Edit the selected transition in the timeline",
        },
        {
          inputs: [gesture("Drag a technique from the legend onto a transition")],
          action: "Change its technique",
        },
        {
          inputs: [chord(names.mod), gesture("click")],
          action: "Add a track to the selection",
        },
        {
          inputs: [chord("Delete"), chord("Backspace")],
          action: "Remove the selected track (with undo)",
        },
        { inputs: commandShortcut("undo", names), action: "Undo" },
        { inputs: commandShortcut("redo", names), action: "Redo" },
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
      // timeline/use-cursor.ts for the cursor, timeline/transition-block.tsx
      // for a mix's arrows, timeline-editor.tsx for the zoom keys and the
      // drags of tracks, mixes and techniques, timeline/snap-control.tsx for what
      // they snap to, timeline/use-loop.ts for the loop, timeline/use-trim.ts for a
      // track's in and out points, timeline/use-split.ts for cutting one in
      // two, timeline/use-join.ts for making it one again,
      // timeline/use-overview.ts for going about the set, and
      // timeline/use-effect-editing.ts, use-effect-box.ts and
      // use-effect-keys.ts for everything done to effects.
      id: "timeline",
      title: "Timeline",
      shortcuts: [
        {
          inputs: [gesture("Click the ruler"), gesture("drag along it")],
          action: "Place the cursor, where Play starts",
        },
        {
          inputs: [chord(SNAP_KEY.toUpperCase())],
          action: "Turn snapping off, or back on to bars or beats",
        },
        {
          inputs: [chord(names.alt), gesture("while dragging")],
          action: "Place it freely; with snapping off, snap it while the key is held",
        },
        {
          inputs: [chord(names.shift), gesture("drag along the ruler")],
          action: "Loop that part of the set; drag either end to move it",
        },
        {
          inputs: [chord(LOOP_START_KEY.toUpperCase()), chord(LOOP_END_KEY.toUpperCase())],
          action: "Start or end the loop at the cursor, as the loop button above the timeline does",
        },
        {
          inputs: [chord(LOOP_KEY.toUpperCase())],
          action: "Turn the loop on or off",
        },
        {
          inputs: [chord("←"), chord("→")],
          action: "Move the focused end of the loop by a beat, or by a bar with Snap to Bars",
        },
        { inputs: [chord("Esc")], action: "Clear the loop, from either of its ends" },
        {
          inputs: [chord("←"), chord("→")],
          action:
            "Move the cursor by a beat, or by a bar with Snap to Bars, from the ruler or the background",
        },
        {
          inputs: [chord("Home"), chord("End")],
          action: "Take the cursor to the start or the end of the set, from anywhere on the timeline",
        },
        {
          inputs: [chord(PREVIOUS_CUE_KEY), chord(NEXT_CUE_KEY)],
          action: "Take the cursor to the hot cue before or after it, in any song",
        },
        {
          inputs: [gesture("Click a hot cue on a song")],
          action: "Put the cursor on it",
        },
        {
          inputs: [chord("←"), chord("→")],
          action: "Make the focused mix one bar shorter or longer",
        },
        {
          inputs: [chord(names.shift, "←"), chord(names.shift, "→")],
          action: "Take it to the next of 4, 8, 16 and 32 bars",
        },
        {
          inputs: [gesture("Drag either edge of a mix")],
          action: "Change its length",
        },
        {
          inputs: [gesture("Drag a technique onto a mix")],
          action: "Change its technique, or add a mix where there is none",
        },
        {
          inputs: [gesture("Drag a track along the timeline")],
          action: "Move it to another place in the set",
        },
        {
          inputs: [gesture("Drag either edge of a track")],
          action: "Trim where it comes in or goes out",
        },
        {
          inputs: [chord("←"), chord("→")],
          action: "Move where the focused track comes in by a beat, or by a bar with Snap to Bars",
        },
        {
          inputs: [chord(names.shift, "←"), chord(names.shift, "→")],
          action: "Move where the focused track goes out by a beat, or by a bar with Snap to Bars",
        },
        {
          inputs: [chord(SPLIT_KEY.toUpperCase())],
          action: "Split the track in two at the cursor",
        },
        {
          inputs: [chord(JOIN_KEY.toUpperCase())],
          action: "Join two parts of a track again, with the cursor in either",
        },
        {
          inputs: [gesture("Drag an effect onto a song")],
          action: "Add it there",
        },
        {
          inputs: [gesture("Drag an effect onto a mix")],
          action: `Lay it over the whole mix, on the song going out; hold ${names.shift} for the one coming in`,
        },
        {
          inputs: [gesture("Drag an effect, or either of its edges")],
          action: "Move it, onto another song too, or change its length",
        },
        {
          inputs: [chord(names.alt), gesture("drag an effect")],
          action: "Copy it",
        },
        {
          inputs: [chord(names.shift), gesture("click"), chord(names.mod), gesture("click")],
          action: "Select an effect together with others, or let go of it",
        },
        {
          inputs: [chord(names.shift, "Enter")],
          action: "The same for the focused effect",
        },
        {
          inputs: [gesture("Drag over the empty part of an effects lane")],
          action: `Select every effect the box touches; hold ${names.shift} to keep what is selected`,
        },
        {
          inputs: [chord(names.mod, "A")],
          action: "Select every effect on the selected song, and again for every effect in the set",
        },
        { inputs: [chord("Esc")], action: "Let go of the selected effects" },
        {
          inputs: [chord(names.mod, "C"), chord(names.mod, "X")],
          action: "Copy or cut the selected effects",
        },
        {
          inputs: [chord(names.mod, "V")],
          action: "Paste them at the cursor, on the song it is in",
        },
        {
          inputs: [chord(names.mod, "D")],
          action: "Copy the selected effects to right after themselves",
        },
        {
          inputs: [chord("←"), chord("→")],
          action:
            "Move the focused effect by a beat, or by a bar with Snap to Bars, and all that are selected with it",
        },
        {
          inputs: [chord(names.shift, "←"), chord(names.shift, "→")],
          action: "Make the focused effect a beat shorter or longer, or a bar with Snap to Bars",
        },
        {
          inputs: [chord("Delete"), chord("Backspace")],
          action: "Remove the selected effects, or the selected track from the set (with undo)",
        },
        {
          inputs: [chord("Delete"), chord("Backspace")],
          action: "Ask whether to remove the selected mix",
        },
        {
          inputs: [chord(names.shift, "F10"), gesture("Right-click")],
          action: "Everything that can be done to a track or an effect",
        },
        {
          inputs: [chord("+"), chord("−"), chord(names.mod), gesture("scroll"), gesture("pinch")],
          action: "Zoom in or out",
        },
        {
          inputs: [chord(ZOOM_TO_SELECTED_KEY.toUpperCase())],
          action: "Zoom to the selected song, mix or effects. Again, or with none selected, to the loop",
        },
        { inputs: [chord("0")], action: "Zoom all the way out, to the whole set where it fits" },
        {
          inputs: [gesture("Click the overview"), gesture("drag its frame")],
          action: "Go to another part of a set that does not fit; drag an end of the frame to zoom",
        },
        {
          inputs: [chord("←"), chord("→"), chord("Page Up"), chord("Page Down")],
          action: "From the overview, move along the set by a quarter of the window, or by all of it",
        },
      ],
    },
    {
      // set-list.tsx — the table's capture-phase key handler. Up and down
      // rather than the timeline's left and right, because the list runs
      // down the screen.
      id: "list",
      title: "Set list",
      shortcuts: [
        {
          inputs: [chord("↑"), chord("↓")],
          action: "Move through the set, selecting each track",
        },
        {
          inputs: [chord(names.alt, "↑"), chord(names.alt, "↓")],
          action: "Move the focused track earlier or later",
        },
        {
          inputs: [chord("Delete"), chord("Backspace")],
          action: "Remove the focused track from the set (with undo)",
        },
        {
          inputs: [chord("Esc")],
          action: "Clear the selection",
        },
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
      // transport-keys.ts, booth-view.tsx, the reference's own listener,
      // command-palette.tsx and inspector/transition-commands.ts.
      id: "general",
      title: "General",
      shortcuts: [
        {
          inputs: commandShortcut("play", names),
          action: "Play from the cursor, or pause",
        },
        {
          inputs: commandShortcut("play-from-selected", names),
          action: "Play from the start of the selected song, mix or effect",
        },
        {
          inputs: commandShortcut("hear-mix", names),
          action: "Hear the selected transition on its own, or stop it",
        },
        { inputs: [chord("Esc")], action: "Leave booth view" },
        {
          inputs: commandShortcut("shortcut-reference", names),
          action: "Show this reference",
        },
        {
          inputs: commandShortcut("command-palette", names),
          action: "Open the command palette",
        },
      ],
    },
  ];
}
