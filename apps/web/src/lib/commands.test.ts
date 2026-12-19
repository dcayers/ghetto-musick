import { describe, expect, it, vi } from "vitest";

import { COMMAND_GROUPS, CommandRegistry, type Command } from "./commands.js";

const command = (id: string, overrides: Partial<Command> = {}): Command => ({
  id,
  title: id,
  group: "view",
  run: () => {},
  ...overrides,
});

const ids = (registry: CommandRegistry) => registry.commands().map((entry) => entry.id);

describe("CommandRegistry", () => {
  it("lists each source's commands in the order the sources registered", () => {
    const registry = new CommandRegistry();
    registry.register("canvas", [command("fit"), command("minimap")]);
    registry.register("library", [command("search")]);
    expect(ids(registry)).toEqual(["fit", "minimap", "search"]);
  });

  it("replaces a source's whole list when it registers again", () => {
    const registry = new CommandRegistry();
    registry.register("canvas", [command("fit"), command("minimap")]);
    registry.register("canvas", [command("fit", { title: "Fit graph to view" })]);
    expect(registry.commands()).toHaveLength(1);
    expect(registry.commands()[0]?.title).toBe("Fit graph to view");
  });

  it("withdraws a source's commands when its owner unmounts", () => {
    const registry = new CommandRegistry();
    const withdraw = registry.register("canvas", [command("fit")]);
    registry.register("library", [command("search")]);
    withdraw();
    expect(ids(registry)).toEqual(["search"]);
  });

  it("does not let a stale withdrawal remove a newer registration", () => {
    // StrictMode, or an owner re-registering before its old effect cleaned up.
    const registry = new CommandRegistry();
    const stale = registry.register("canvas", [command("fit")]);
    registry.register("canvas", [command("fit"), command("minimap")]);
    stale();
    expect(ids(registry)).toEqual(["fit", "minimap"]);
  });

  it("keeps the first registration of an id and drops later duplicates", () => {
    const registry = new CommandRegistry();
    registry.register("first", [command("undo", { title: "Undo (first)" })]);
    registry.register("second", [command("undo", { title: "Undo (second)" }), command("redo")]);
    expect(registry.commands().map((entry) => entry.title)).toEqual(["Undo (first)", "redo"]);
  });

  it("notifies subscribers on every change and stops after unsubscribing", () => {
    const registry = new CommandRegistry();
    const listener = vi.fn();
    const unsubscribe = registry.subscribe(listener);
    const withdraw = registry.register("canvas", [command("fit")]);
    withdraw();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    registry.register("canvas", [command("fit")]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("returns the same snapshot until something changes", () => {
    // useSyncExternalStore re-renders forever on a snapshot that is new every read.
    const registry = new CommandRegistry();
    registry.register("canvas", [command("fit")]);
    const first = registry.commands();
    expect(registry.commands()).toBe(first);
    registry.register("library", [command("search")]);
    expect(registry.commands()).not.toBe(first);
  });
});

describe("COMMAND_GROUPS", () => {
  it("has unique ids", () => {
    const groupIds = COMMAND_GROUPS.map((group) => group.id);
    expect(new Set(groupIds).size).toBe(groupIds.length);
  });

  it("holds back the per-track groups until something is typed", () => {
    const queryOnly = COMMAND_GROUPS.filter((group) => "queryOnly" in group && group.queryOnly);
    expect(queryOnly.map((group) => group.id).sort()).toEqual(["canvas-tracks", "library-tracks"]);
  });
});
