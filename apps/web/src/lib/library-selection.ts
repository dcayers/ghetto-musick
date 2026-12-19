import type { Collection, Key, Node } from "react-stately";

import type { WorkspaceTrack } from "./workspace-data.js";

/**
 * The library's multi-selection, as React Aria sees it.
 *
 * React Aria owns the selection model — Shift-click and Shift+Arrow extend a
 * range, Cmd/Ctrl-click and Cmd/Ctrl+Space toggle, Cmd/Ctrl+A selects every
 * visible track, Escape clears, and it announces each change through its own
 * live region. What it needs from us is a `Collection` to select over and a
 * keyboard delegate that knows the list's geometry. Both live here, apart
 * from the panel, so they can be asserted without a DOM.
 *
 * Neither is React Aria's own `ListCollection` or `ListKeyboardDelegate`:
 * those are built by rendering one element per item and by measuring rows in
 * the DOM, and the library is a windowed list of up to 50,000 tracks where
 * most rows are never mounted. These answer by index, in constant time.
 */

/** A track as a collection node. Built lazily: most are never asked for. */
function toNode(track: WorkspaceTrack, index: number, label: string): Node<WorkspaceTrack> {
  return {
    type: "item",
    key: track.id,
    value: track,
    level: 0,
    hasChildNodes: false,
    childNodes: [],
    rendered: null,
    textValue: label,
    "aria-label": label,
    index,
    parentKey: null,
    // Read without a guard by React Aria's row hooks (link props, actions):
    // a node built by hand, rather than from JSX, has to carry it.
    props: {},
  };
}

export class TrackCollection implements Collection<Node<WorkspaceTrack>> {
  private readonly indexByKey = new Map<Key, number>();
  private readonly nodes: Array<Node<WorkspaceTrack> | undefined>;

  /**
   * @param tracks The visible tracks, in display order.
   * @param label  A row's accessible name — also what React Aria reads out
   *               when it announces that the row was selected.
   */
  constructor(
    readonly tracks: readonly WorkspaceTrack[],
    private readonly label: (track: WorkspaceTrack) => string,
  ) {
    tracks.forEach((track, index) => this.indexByKey.set(track.id, index));
    this.nodes = new Array<Node<WorkspaceTrack> | undefined>(tracks.length);
  }

  get size(): number {
    return this.tracks.length;
  }

  /** Position in display order, or -1. */
  indexOf(key: Key): number {
    return this.indexByKey.get(key) ?? -1;
  }

  *getKeys(): Iterable<Key> {
    for (const track of this.tracks) yield track.id;
  }

  *[Symbol.iterator](): Iterator<Node<WorkspaceTrack>> {
    for (let index = 0; index < this.tracks.length; index += 1) yield this.at(index)!;
  }

  at(index: number): Node<WorkspaceTrack> | null {
    const track = this.tracks[index];
    if (track === undefined) return null;
    let node = this.nodes[index];
    if (node === undefined) {
      node = toNode(track, index, this.label(track));
      this.nodes[index] = node;
    }
    return node;
  }

  getItem(key: Key): Node<WorkspaceTrack> | null {
    const index = this.indexByKey.get(key);
    return index === undefined ? null : this.at(index);
  }

  getKeyBefore(key: Key): Key | null {
    const index = this.indexByKey.get(key);
    return index === undefined || index === 0 ? null : this.tracks[index - 1]!.id;
  }

  getKeyAfter(key: Key): Key | null {
    const index = this.indexByKey.get(key);
    return index === undefined ? null : (this.tracks[index + 1]?.id ?? null);
  }

  getFirstKey(): Key | null {
    return this.tracks[0]?.id ?? null;
  }

  getLastKey(): Key | null {
    return this.tracks.at(-1)?.id ?? null;
  }

  getChildren(): Iterable<Node<WorkspaceTrack>> {
    return [];
  }

  getTextValue(key: Key): string {
    return this.getItem(key)?.textValue ?? "";
  }
}

/**
 * Arrow, Page, Home/End and type-to-find over a `TrackCollection`.
 *
 * `pageSize` is read when a key is pressed rather than fixed at construction,
 * because the list's height follows the panel's and the window's.
 */
export class TrackKeyboardDelegate {
  constructor(
    private readonly collection: TrackCollection,
    private readonly pageSize: () => number,
  ) {}

  getKeyBelow(key: Key): Key | null {
    return this.collection.getKeyAfter(key);
  }

  getKeyAbove(key: Key): Key | null {
    return this.collection.getKeyBefore(key);
  }

  getKeyPageBelow(key: Key): Key | null {
    return this.step(key, Math.max(1, this.pageSize()));
  }

  getKeyPageAbove(key: Key): Key | null {
    return this.step(key, -Math.max(1, this.pageSize()));
  }

  getFirstKey(): Key | null {
    return this.collection.getFirstKey();
  }

  getLastKey(): Key | null {
    return this.collection.getLastKey();
  }

  /**
   * The next track whose title starts with what was typed, wrapping once.
   *
   * Titles, not the whole accessible name: the DJ types the start of what the
   * row shows first.
   */
  getKeyForSearch(search: string, fromKey?: Key | null): Key | null {
    const { tracks } = this.collection;
    if (tracks.length === 0) return null;
    const needle = search.toLocaleLowerCase();
    const start = fromKey == null ? 0 : Math.max(0, this.collection.indexOf(fromKey));
    for (let offset = 0; offset < tracks.length; offset += 1) {
      const track = tracks[(start + offset) % tracks.length]!;
      if (track.title.toLocaleLowerCase().startsWith(needle)) return track.id;
    }
    return null;
  }

  private step(key: Key, by: number): Key | null {
    const index = this.collection.indexOf(key);
    if (index < 0) return null;
    const next = Math.max(0, Math.min(this.collection.size - 1, index + by));
    return this.collection.tracks[next]?.id ?? null;
  }
}

/**
 * The selected tracks among `visible`, in display order.
 *
 * Display order rather than click order, so a block placed on the canvas reads
 * in the same order the DJ sees in the list. `"all"` is Cmd/Ctrl+A.
 */
export function selectedTracks(
  visible: readonly WorkspaceTrack[],
  selection: ReadonlySet<Key> | "all",
): WorkspaceTrack[] {
  if (selection === "all") return [...visible];
  if (selection.size === 0) return [];
  return visible.filter((track) => selection.has(track.id));
}

/**
 * Drops keys that are no longer visible.
 *
 * A filter that hides a selected row also deselects it: a selection that
 * includes rows the DJ cannot see would place tracks they did not know were
 * part of it. Returns the same set when nothing changed, so a caller can skip
 * a state update.
 */
export function pruneSelection(
  selection: ReadonlySet<Key>,
  collection: TrackCollection,
): ReadonlySet<Key> {
  for (const key of selection) {
    if (collection.indexOf(key) < 0) {
      return new Set([...selection].filter((kept) => collection.indexOf(kept) >= 0));
    }
  }
  return selection;
}

/**
 * The one track the inspector should show for a library selection.
 *
 * The row the DJ last touched, if it is still selected; otherwise the first
 * selected row. Null for an empty selection — and the caller leaves the
 * inspector alone then, rather than emptying it.
 */
export function primaryTrack(
  selected: readonly WorkspaceTrack[],
  focusedKey: Key | null,
): string | null {
  if (focusedKey !== null && selected.some((track) => track.id === focusedKey)) {
    return String(focusedKey);
  }
  return selected[0]?.id ?? null;
}

/**
 * What the library's selection becomes when another surface selects.
 *
 * The canvas and the timeline write the store; the library mirrors them so
 * the four surfaces agree (§13). A canvas group becomes the library's group.
 * A single selection becomes a single row — unless that track is already one
 * of the selected rows, which is the library's own write coming back, or a
 * click on one member of a group the library is holding. Clearing the store —
 * a click on empty canvas, or a transition selected instead — clears the rows
 * too: a row left lit would claim a selection the inspector no longer shows,
 * and pressing it again would change nothing React Aria can see, so the
 * store would never hear about it.
 *
 * Returns null when nothing needs to change.
 */
export function mirrorStoreSelection(
  store: { selectedTrackId: string | null; multiSelectedTrackIds: readonly string[] },
  current: ReadonlySet<Key>,
): ReadonlySet<Key> | null {
  const group = store.multiSelectedTrackIds;
  if (group.length > 0) {
    const same = group.length === current.size && group.every((id) => current.has(id));
    return same ? null : new Set(group);
  }
  if (store.selectedTrackId === null) return current.size === 0 ? null : new Set();
  if (current.has(store.selectedTrackId)) return null;
  return new Set([store.selectedTrackId]);
}

/** "A", "A and B", "A, B and C", "A, B and 4 more". */
function listTitles(titles: readonly string[], limit = 3): string {
  if (titles.length <= limit) {
    return titles.length <= 1
      ? (titles[0] ?? "")
      : `${titles.slice(0, -1).join(", ")} and ${titles.at(-1)}`;
  }
  return `${titles.slice(0, limit - 1).join(", ")} and ${titles.length - (limit - 1)} more`;
}

/**
 * The sentence a multi-select place ends with.
 *
 * Says what happened and what did not, and why — a skipped track that went
 * unmentioned would look like a dropped one.
 */
export function describePlacement(placed: readonly string[], skipped: readonly string[]): string {
  const parts: string[] = [];
  if (placed.length > 0) {
    parts.push(
      placed.length === 1
        ? `Placed ${placed[0]} on the canvas.`
        : `Placed ${placed.length} tracks on the canvas.`,
    );
  }
  if (skipped.length > 0) {
    const already = skipped.length === 1 ? "is already on the canvas" : "are already on the canvas";
    parts.push(
      placed.length === 0
        ? `Nothing to place: ${listTitles(skipped)} ${already}.`
        : `Skipped ${listTitles(skipped)}, which ${skipped.length === 1 ? "is" : "are"} already there.`,
    );
  }
  return parts.join(" ");
}

/**
 * The drag type a multi-row drag carries, beside the single-track one.
 *
 * Both are set, so anything that only understands one track still receives
 * the row under the pointer.
 */
export const TRACK_LIST_MIME = "application/flowgraph-tracks";

/** The track ids a drag carried, or null when it carried no usable list. */
export function readTrackList(raw: string): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const ids = parsed.filter((value): value is string => typeof value === "string");
    return ids.length > 0 ? ids : null;
  } catch {
    return null;
  }
}
