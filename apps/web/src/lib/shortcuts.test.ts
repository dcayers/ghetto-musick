import { describe, expect, it } from "vitest";

import {
  SHORTCUT_REFERENCE_KEY,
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
