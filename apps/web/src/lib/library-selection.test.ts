import { describe, expect, it } from "vitest";

import {
  TrackCollection,
  TrackKeyboardDelegate,
  describePlacement,
  mirrorStoreSelection,
  primaryTrack,
  pruneSelection,
  readTrackList,
  selectedTracks,
} from "./library-selection.js";
import { TRACKS, type WorkspaceTrack } from "./workspace-data.js";

const BASE = TRACKS[0]!;

function track(id: string, title = id): WorkspaceTrack {
  return { ...BASE, id, title, artist: "Artist" };
}

const LIST = [
  track("a", "Acid Rain"),
  track("b", "Blue Monday"),
  track("c", "Bassline"),
  track("d", "Dreams"),
  track("e", "Energy Flash"),
];
const label = (entry: WorkspaceTrack) => `${entry.title}, ${entry.artist}`;
const collection = () => new TrackCollection(LIST, label);
const ids = (tracks: readonly WorkspaceTrack[]) => tracks.map((entry) => entry.id);

describe("TrackCollection", () => {
  it("answers in display order with lazily built nodes", () => {
    const list = collection();
    expect(list.size).toBe(5);
    expect([...list.getKeys()]).toEqual(["a", "b", "c", "d", "e"]);
    expect(list.getFirstKey()).toBe("a");
    expect(list.getLastKey()).toBe("e");
    expect(list.getKeyAfter("b")).toBe("c");
    expect(list.getKeyBefore("b")).toBe("a");
    expect(list.getKeyBefore("a")).toBeNull();
    expect(list.getKeyAfter("e")).toBeNull();
  });

  it("names each row the way it is announced", () => {
    const node = collection().getItem("d");
    expect(node?.index).toBe(3);
    expect(node?.textValue).toBe("Dreams, Artist");
    expect(collection().getTextValue("zz")).toBe("");
  });

  it("gives each node the props object React Aria's row hooks read", () => {
    // `useGridListItem` reads `node.props.href` unguarded; a node without
    // `props` blanked the whole app the first time the library had a row.
    expect(collection().getItem("a")?.props).toEqual({});
  });

  it("returns the same node object for repeated lookups", () => {
    const list = collection();
    expect(list.getItem("c")).toBe(list.at(2));
  });

  it("knows nothing about keys it does not hold", () => {
    const list = collection();
    expect(list.indexOf("zz")).toBe(-1);
    expect(list.getItem("zz")).toBeNull();
    expect(list.getKeyAfter("zz")).toBeNull();
  });

  it("handles an empty library", () => {
    const list = new TrackCollection([], label);
    expect(list.getFirstKey()).toBeNull();
    expect(list.getLastKey()).toBeNull();
    expect([...list]).toEqual([]);
  });
});

describe("TrackKeyboardDelegate", () => {
  const delegate = (page = 2) => new TrackKeyboardDelegate(collection(), () => page);

  it("moves one row with the arrows", () => {
    expect(delegate().getKeyBelow("a")).toBe("b");
    expect(delegate().getKeyAbove("a")).toBeNull();
  });

  it("moves a page and stops at either end", () => {
    expect(delegate(2).getKeyPageBelow("a")).toBe("c");
    expect(delegate(2).getKeyPageBelow("d")).toBe("e");
    expect(delegate(2).getKeyPageAbove("b")).toBe("a");
  });

  it("still moves when the list is too short to measure a page", () => {
    expect(delegate(0).getKeyPageBelow("a")).toBe("b");
  });

  it("reads the page size when the key is pressed", () => {
    let page = 1;
    const live = new TrackKeyboardDelegate(collection(), () => page);
    expect(live.getKeyPageBelow("a")).toBe("b");
    page = 3;
    expect(live.getKeyPageBelow("a")).toBe("d");
  });

  it("finds a title by its start, ignoring case", () => {
    expect(delegate().getKeyForSearch("dre")).toBe("d");
    expect(delegate().getKeyForSearch("ENERGY")).toBe("e");
    expect(delegate().getKeyForSearch("artist")).toBeNull();
  });

  it("searches on from the focused row and wraps around", () => {
    expect(delegate().getKeyForSearch("b", "b")).toBe("b");
    expect(delegate().getKeyForSearch("b", "c")).toBe("c");
    expect(delegate().getKeyForSearch("a", "d")).toBe("a");
  });
});

describe("selectedTracks", () => {
  it("lists the selection in display order, not click order", () => {
    expect(ids(selectedTracks(LIST, new Set(["d", "a", "c"])))).toEqual(["a", "c", "d"]);
  });

  it("treats select-all as every visible track", () => {
    expect(ids(selectedTracks(LIST, "all"))).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("leaves out keys that are not visible", () => {
    expect(ids(selectedTracks(LIST, new Set(["a", "hidden"])))).toEqual(["a"]);
    expect(selectedTracks(LIST, new Set())).toEqual([]);
  });
});

describe("pruneSelection", () => {
  it("returns the same set when every key is still visible", () => {
    const selection = new Set(["a", "b"]);
    expect(pruneSelection(selection, collection())).toBe(selection);
  });

  it("deselects rows a filter has hidden", () => {
    const pruned = pruneSelection(new Set(["a", "gone", "c"]), collection());
    expect([...pruned]).toEqual(["a", "c"]);
  });
});

describe("primaryTrack", () => {
  const selected = [LIST[1]!, LIST[2]!];

  it("prefers the row the DJ last touched", () => {
    expect(primaryTrack(selected, "c")).toBe("c");
  });

  it("falls back to the first selected row", () => {
    expect(primaryTrack(selected, "e")).toBe("b");
    expect(primaryTrack(selected, null)).toBe("b");
  });

  it("is null for an empty selection", () => {
    expect(primaryTrack([], "a")).toBeNull();
  });
});

describe("mirrorStoreSelection", () => {
  it("adopts a canvas group", () => {
    const next = mirrorStoreSelection(
      { selectedTrackId: "a", multiSelectedTrackIds: ["a", "b"] },
      new Set(["a"]),
    );
    expect([...(next ?? [])]).toEqual(["a", "b"]);
  });

  it("leaves an identical group alone", () => {
    expect(
      mirrorStoreSelection(
        { selectedTrackId: "b", multiSelectedTrackIds: ["a", "b"] },
        new Set(["b", "a"]),
      ),
    ).toBeNull();
  });

  it("follows a single selection made elsewhere", () => {
    const next = mirrorStoreSelection(
      { selectedTrackId: "d", multiSelectedTrackIds: [] },
      new Set(["a", "b"]),
    );
    expect([...(next ?? [])]).toEqual(["d"]);
  });

  it("keeps the library's group when the store names one of its rows", () => {
    expect(
      mirrorStoreSelection({ selectedTrackId: "b", multiSelectedTrackIds: [] }, new Set(["a", "b"])),
    ).toBeNull();
  });

  it("clears the rows when the store is cleared, so pressing one again selects it", () => {
    const next = mirrorStoreSelection(
      { selectedTrackId: null, multiSelectedTrackIds: [] },
      new Set(["a", "b"]),
    );
    expect(next?.size).toBe(0);
    expect(
      mirrorStoreSelection({ selectedTrackId: null, multiSelectedTrackIds: [] }, new Set()),
    ).toBeNull();
  });
});

describe("describePlacement", () => {
  it("names a single placed track", () => {
    expect(describePlacement(["Dreams"], [])).toBe("Placed Dreams on the canvas.");
  });

  it("counts several placed tracks and names the ones it skipped", () => {
    expect(describePlacement(["A", "B", "C"], ["Dreams"])).toBe(
      "Placed 3 tracks on the canvas. Skipped Dreams, which is already there.",
    );
    expect(describePlacement(["A", "B"], ["X", "Y", "Z"])).toBe(
      "Placed 2 tracks on the canvas. Skipped X, Y and Z, which are already there.",
    );
  });

  it("shortens a long skip list", () => {
    expect(describePlacement(["A"], ["P", "Q", "R", "S", "T"])).toBe(
      "Placed A on the canvas. Skipped P, Q and 3 more, which are already there.",
    );
  });

  it("says why nothing was placed", () => {
    expect(describePlacement([], ["Dreams"])).toBe(
      "Nothing to place: Dreams is already on the canvas.",
    );
    expect(describePlacement([], ["A", "B"])).toBe(
      "Nothing to place: A and B are already on the canvas.",
    );
  });
});

describe("readTrackList", () => {
  it("reads the ids a multi-row drag carried", () => {
    expect(readTrackList(JSON.stringify(["a", "b"]))).toEqual(["a", "b"]);
  });

  it("ignores anything that is not a list of ids", () => {
    expect(readTrackList("")).toBeNull();
    expect(readTrackList("not json")).toBeNull();
    expect(readTrackList(JSON.stringify({ ids: ["a"] }))).toBeNull();
    expect(readTrackList(JSON.stringify([1, 2]))).toBeNull();
    expect(readTrackList(JSON.stringify([1, "a"]))).toEqual(["a"]);
  });
});
