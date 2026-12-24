import { describe, expect, it } from "vitest";

import {
  SHORTCUT_REFERENCE_KEY,
  commandShortcut,
  isCommandPaletteChord,
  modifierNames,
  shortcutGroups,
  type ToolShortcut,
} from "./shortcuts.js";

const TOOLS: readonly ToolShortcut[] = [
  { label: "Select", shortcut: "V" },
  { label: "Pan canvas", shortcut: "h" },
];

const keysOf = (groups: ReturnType<typeof shortcutGroups>) =>
  groups.flatMap((group) =>
    group.shortcuts.flatMap((shortcut) =>
      shortcut.inputs.flatMap((input) =>
        input.kind === "chord" ? [input.keys.join("+")] : [],
      ),
    ),
  );

describe("modifierNames", () => {
  it("prints Apple symbols on Apple platforms", () => {
    for (const platform of ["MacIntel", "macOS", "iPhone", "iPad"]) {
      expect(modifierNames(platform)).toEqual({
        mod: "⌘",
        alt: "⌥",
        shift: "⇧",
      });
    }
  });

  it("prints names everywhere else, including when the platform is unknown", () => {
    for (const platform of ["Win32", "Linux x86_64", "Windows", ""]) {
      expect(modifierNames(platform)).toEqual({
        mod: "Ctrl",
        alt: "Alt",
        shift: "Shift",
      });
    }
  });
});

describe("shortcutGroups", () => {
  it("lists the tool accelerators from the list it is given, upper-cased", () => {
    const tools = shortcutGroups(TOOLS, modifierNames("MacIntel")).find(
      (group) => group.id === "tools",
    );
    expect(tools?.shortcuts).toEqual([
      { inputs: [{ kind: "chord", keys: ["V"] }], action: "Select" },
      { inputs: [{ kind: "chord", keys: ["H"] }], action: "Pan canvas" },
    ]);
  });

  it("uses the platform's modifier names in every chord", () => {
    const mac = keysOf(shortcutGroups(TOOLS, modifierNames("MacIntel")));
    const pc = keysOf(shortcutGroups(TOOLS, modifierNames("Win32")));
    expect(mac).toContain("⌘+Z");
    expect(mac).toContain("⇧+⌘+Z");
    expect(mac).toContain("⌥+←");
    expect(pc).toContain("Ctrl+Z");
    expect(pc).toContain("Shift+Ctrl+Z");
    expect(pc).toContain("Alt+←");
    expect(pc.some((keys) => /[⌘⌥⇧]/.test(keys))).toBe(false);
  });

  it("names the gestures the critique found hinted nowhere", () => {
    const actions = shortcutGroups(TOOLS, modifierNames("MacIntel")).flatMap(
      (group) => group.shortcuts.map((shortcut) => shortcut.action),
    );
    expect(actions).toContain("Place it on the graph");
    expect(actions).toContain("Move the focused track earlier or later");
  });

  it("lists the key that plays the selected transition, and no tool has it", () => {
    const [input] = commandShortcut("hear-mix", modifierNames(""));
    expect(input).toEqual({ kind: "chord", keys: ["A"] });
    const taken = keysOf(shortcutGroups(TOOLS, modifierNames(""))).filter((keys) => keys === "A");
    expect(taken).toHaveLength(1);
  });

  it("lists the keys that play, in the words the reference has for them", () => {
    const names = modifierNames("Win32");
    const general = shortcutGroups(TOOLS, names).find((group) => group.id === "general");
    expect(general?.shortcuts.slice(0, 2)).toEqual([
      {
        inputs: [{ kind: "chord", keys: ["Space"] }],
        action: "Play from the cursor, or pause",
      },
      {
        inputs: [{ kind: "chord", keys: ["Shift", "Space"] }],
        action: "Play from the start of the selected song, mix or effect",
      },
    ]);
  });

  it("lists the key that opens the reference", () => {
    expect(keysOf(shortcutGroups(TOOLS, modifierNames("")))).toContain(
      SHORTCUT_REFERENCE_KEY,
    );
  });

  it("never lists the same action twice in one group", () => {
    for (const group of shortcutGroups(TOOLS, modifierNames(""))) {
      const actions = group.shortcuts.map((shortcut) => shortcut.action);
      expect(new Set(actions).size, group.id).toBe(actions.length);
    }
  });
});

describe("isCommandPaletteChord", () => {
  const press = (
    key: string,
    mods: Partial<
      Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>
    > = {},
  ) => ({
    key,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods,
  });

  it("is ⌘K on Apple platforms, whatever the case of the key", () => {
    expect(
      isCommandPaletteChord(press("k", { metaKey: true }), "MacIntel"),
    ).toBe(true);
    expect(
      isCommandPaletteChord(press("K", { metaKey: true }), "MacIntel"),
    ).toBe(true);
  });

  it("leaves Ctrl+K alone on a Mac, where it deletes to the end of a line", () => {
    expect(
      isCommandPaletteChord(press("k", { ctrlKey: true }), "MacIntel"),
    ).toBe(false);
  });

  it("is Ctrl+K everywhere else, and not the OS key", () => {
    expect(isCommandPaletteChord(press("k", { ctrlKey: true }), "Win32")).toBe(
      true,
    );
    expect(isCommandPaletteChord(press("k", { ctrlKey: true }), "")).toBe(true);
    expect(
      isCommandPaletteChord(press("k", { metaKey: true }), "Linux x86_64"),
    ).toBe(false);
  });

  it("ignores K alone, other letters, and chords with Shift or Alt", () => {
    expect(isCommandPaletteChord(press("k"), "MacIntel")).toBe(false);
    expect(
      isCommandPaletteChord(press("j", { metaKey: true }), "MacIntel"),
    ).toBe(false);
    expect(
      isCommandPaletteChord(
        press("k", { metaKey: true, shiftKey: true }),
        "MacIntel",
      ),
    ).toBe(false);
    expect(
      isCommandPaletteChord(
        press("k", { ctrlKey: true, altKey: true }),
        "Win32",
      ),
    ).toBe(false);
  });
});

describe("commandShortcut", () => {
  it("is what the reference lists, so the palette and the reference agree", () => {
    const names = modifierNames("MacIntel");
    const listed = shortcutGroups(TOOLS, names).flatMap(
      (group) => group.shortcuts,
    );
    const inputsFor = (action: string) =>
      listed.find((shortcut) => shortcut.action === action)?.inputs;
    expect(inputsFor("Undo")).toEqual(commandShortcut("undo", names));
    expect(inputsFor("Redo")).toEqual(commandShortcut("redo", names));
    expect(inputsFor("Show this reference")).toEqual(
      commandShortcut("shortcut-reference", names),
    );
    expect(inputsFor("Open the command palette")).toEqual(
      commandShortcut("command-palette", names),
    );
    // Listed beside the double-click that does the same.
    expect(inputsFor("Edit the selected transition in the timeline")).toEqual(
      expect.arrayContaining([...commandShortcut("edit-in-timeline", names)]),
    );
  });

  it("prints the palette chord with the platform's command key", () => {
    expect(
      commandShortcut("command-palette", modifierNames("MacIntel")),
    ).toEqual([{ kind: "chord", keys: ["⌘", "K"] }]);
    expect(commandShortcut("command-palette", modifierNames("Win32"))).toEqual([
      { kind: "chord", keys: ["Ctrl", "K"] },
    ]);
  });
});
