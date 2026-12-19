import { describe, expect, it } from "vitest";

import { matchCommand, matchCommands, matchField } from "./command-match.js";
import type { Command, CommandGroupId } from "./commands.js";

const command = (
  id: string,
  title: string,
  group: CommandGroupId = "view",
  extra: Partial<Command> = {},
): Command => ({ id, title, group, run: () => {}, ...extra });

const COMMANDS: readonly Command[] = [
  command("undo", "Undo", "edit"),
  command("redo", "Redo", "edit", { disabledReason: "Nothing to redo" }),
  command("export", "Export set to Serato…", "set", { keywords: ["crate", "download"] }),
  command("publish", "Publish the set", "set"),
  command("fit", "Fit graph to view", "view", { keywords: ["zoom", "frame"] }),
  command("minimap", "Hide graph overview", "view", { keywords: ["minimap", "map", "toggle"] }),
  command("search", "Search the library", "library"),
  command("keys", "Show keys and gestures", "help", { keywords: ["shortcuts"] }),
  command("sign-out", "Sign out…", "account"),
  command("canvas-track:1", "Around the World", "canvas-tracks", { detail: "Daft Punk" }),
  command("library-track:1", "Around the World", "library-tracks", { detail: "Daft Punk" }),
  command("library-track:2", "Teardrop", "library-tracks", { detail: "Massive Attack" }),
  command("library-track:3", "Déjà Vu", "library-tracks", { detail: "Beyoncé" }),
];

const titles = (query: string) =>
  matchCommands(query, COMMANDS).flatMap((section) =>
    section.matches.map((match) => match.command.id),
  );

describe("matchField", () => {
  it("matches a contiguous fragment and reports where", () => {
    expect(matchField("Around the World", "world")?.indices).toEqual([11, 12, 13, 14, 15]);
  });

  it("matches letters in order across words", () => {
    // F of Fit, V of View — word starts, not the first v anywhere.
    expect(matchField("Fit graph to view", "fv")?.indices).toEqual([0, 13]);
  });

  it("refuses letters out of order", () => {
    expect(matchField("Undo", "odu")).toBeNull();
  });

  it("ignores case and accents", () => {
    expect(matchField("Déjà Vu", "deja")?.indices).toEqual([0, 1, 2, 3]);
  });

  it("scores a run above the same letters scattered", () => {
    const run = matchField("Show graph overview", "graph")!;
    const scattered = matchField("Go read a pretty heading", "graph")!;
    expect(run.score).toBeGreaterThan(scattered.score);
  });

  it("scores a match at a word start above one mid-word", () => {
    const start = matchField("Fit graph to view", "view")!;
    const inside = matchField("Fit graph to overview", "view")!;
    expect(start.score).toBeGreaterThan(inside.score);
  });
});

describe("matchCommand", () => {
  it("needs every word of the query to match somewhere", () => {
    const track = COMMANDS.find((entry) => entry.id === "library-track:1")!;
    expect(matchCommand(track, "daft world")).not.toBeNull();
    expect(matchCommand(track, "daft teardrop")).toBeNull();
  });

  it("highlights only the title letters that matched", () => {
    const track = COMMANDS.find((entry) => entry.id === "library-track:1")!;
    // "daft" matched the artist, so only "world" lights up in the title.
    expect(matchCommand(track, "daft world")?.highlights).toEqual([11, 12, 13, 14, 15]);
  });

  it("finds a command by a keyword it does not show", () => {
    expect(titles("minimap")).toEqual(["minimap"]);
    expect(titles("crate")).toEqual(["export"]);
  });

  it("ranks a title match above the same word in a keyword", () => {
    const fit = command("a", "Fit graph to view", "view", { keywords: ["map"] });
    const map = command("b", "Show map", "view");
    const [first] = matchCommands("map", [fit, map])[0]!.matches;
    expect(first?.command.id).toBe("b");
  });
});

describe("matchCommands", () => {
  it("lists every command but the per-track ones when nothing is typed", () => {
    expect(titles("")).toEqual([
      "undo",
      "redo",
      "export",
      "publish",
      "fit",
      "minimap",
      "search",
      "keys",
      "sign-out",
    ]);
    expect(titles("   ")).toEqual(titles(""));
  });

  it("orders a group by each command's order before registration order", () => {
    // The legend registers before the canvas (children's effects run first),
    // and asks to come after it.
    const legend = command("legend", "Show the technique legend", "view", { order: 1 });
    const fit = command("fit", "Fit graph to view", "view");
    const ids = matchCommands("", [legend, fit])[0]!.matches.map((match) => match.command.id);
    expect(ids).toEqual(["fit", "legend"]);
  });

  it("keeps the groups in their declared order when nothing is typed", () => {
    expect(matchCommands("", COMMANDS).map((section) => section.group.id)).toEqual([
      "edit",
      "set",
      "view",
      "library",
      "help",
      "account",
    ]);
  });

  it("brings tracks in once something is typed", () => {
    expect(titles("around")).toEqual(["canvas-track:1", "library-track:1"]);
    expect(titles("beyonce")).toEqual(["library-track:3"]);
  });

  it("puts the section with the best match first", () => {
    const sections = matchCommands("teardrop", COMMANDS);
    expect(sections[0]?.group.id).toBe("library-tracks");
  });

  it("keeps a disabled command, so its reason can be read", () => {
    expect(titles("redo")).toEqual(["redo"]);
  });

  it("answers abbreviations", () => {
    expect(titles("fv")[0]).toBe("fit");
    expect(titles("so")[0]).toBe("sign-out");
  });

  it("caps a per-track group at its limit", () => {
    const many = Array.from({ length: 20 }, (_, index) =>
      command(`library-track:${index}`, `Track ${index}`, "library-tracks"),
    );
    const [section] = matchCommands("track", many);
    expect(section?.matches).toHaveLength(6);
  });

  it("returns nothing when nothing matches", () => {
    expect(matchCommands("zzzz", COMMANDS)).toEqual([]);
  });
});
