import { beforeEach, describe, expect, it } from "vitest";

import { TRACKS, type WorkspaceTrack } from "../lib/workspace-data.js";
import { learnLength } from "./learned-lengths.js";
import { useWorkspace } from "./workspace.js";

const track = (id: string, durationSeconds: number | null): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  durationSeconds,
});
const lengths = () => useWorkspace.getState().tracks.map((each) => each.durationSeconds);
/** Lets what was learned reach the songs. */
const settle = () => Promise.resolve();

let run = 0;
/** Ids of its own for each test: what was learned is kept for as long as the page is. */
let id = (name: string) => name;

beforeEach(() => {
  run += 1;
  const here = run;
  id = (name) => `${name}-${here}`;
});

describe("learnLength", () => {
  it("gives a song the length its file has, and leaves the others", async () => {
    useWorkspace.setState({ tracks: [track(id("a"), null), track(id("b"), null)] });
    learnLength(id("a"), 201.5);
    await settle();
    expect(lengths()).toEqual([201.5, null]);
  });

  it("never replaces a length the library has", async () => {
    useWorkspace.setState({ tracks: [track(id("a"), 200)] });
    learnLength(id("a"), 180);
    await settle();
    learnLength(id("a"), 190);
    await settle();
    expect(lengths()).toEqual([200]);
  });

  it("changes the songs once for everything learned together", async () => {
    useWorkspace.setState({ tracks: [track(id("a"), null), track(id("b"), null)] });
    let changes = 0;
    const stop = useWorkspace.subscribe(() => (changes += 1));
    learnLength(id("a"), 100);
    learnLength(id("b"), 200);
    await settle();
    stop();
    expect(lengths()).toEqual([100, 200]);
    expect(changes).toBe(1);
  });

  it("takes a better reading, and not one that only differs by a hair", async () => {
    useWorkspace.setState({ tracks: [track(id("a"), null)] });
    learnLength(id("a"), 205);
    await settle();
    learnLength(id("a"), 200);
    await settle();
    expect(lengths()).toEqual([200]);
    learnLength(id("a"), 200.04);
    await settle();
    expect(lengths()).toEqual([200]);
  });

  it("puts it back when the library is read again without it", async () => {
    useWorkspace.setState({ tracks: [track(id("a"), null)] });
    learnLength(id("a"), 200);
    await settle();
    useWorkspace.setState({ tracks: [track(id("a"), null), track(id("b"), 90)] });
    expect(lengths()).toEqual([200, 90]);
    // Until the library has one of its own.
    useWorkspace.setState({ tracks: [track(id("a"), 199)] });
    expect(lengths()).toEqual([199]);
  });
});
