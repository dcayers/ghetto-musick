import { describe, expect, it } from "vitest";

import { historyShortcut, isTextEntryTarget } from "./history-shortcuts.js";

const chord = (key: string, mods: Partial<Record<"meta" | "ctrl" | "shift" | "alt", boolean>> = {}) => ({
  key,
  metaKey: mods.meta ?? false,
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
});

describe("historyShortcut", () => {
  it("reads Cmd-Z and Ctrl-Z as undo", () => {
    expect(historyShortcut(chord("z", { meta: true }))).toBe("undo");
    expect(historyShortcut(chord("z", { ctrl: true }))).toBe("undo");
  });

  it("reads the shifted chord as redo, whichever case the key arrives in", () => {
    expect(historyShortcut(chord("Z", { meta: true, shift: true }))).toBe("redo");
    expect(historyShortcut(chord("z", { ctrl: true, shift: true }))).toBe("redo");
  });

  it("ignores a bare Z, Alt chords and other letters", () => {
    expect(historyShortcut(chord("z"))).toBeNull();
    expect(historyShortcut(chord("z", { shift: true }))).toBeNull();
    expect(historyShortcut(chord("z", { meta: true, alt: true }))).toBeNull();
    expect(historyShortcut(chord("y", { meta: true }))).toBeNull();
  });
});

describe("isTextEntryTarget", () => {
  it("treats a missing target as not a text field", () => {
    expect(isTextEntryTarget(null)).toBe(false);
  });
});
