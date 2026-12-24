/**
 * Shapes kept in this browser, in IndexedDB.
 *
 * One record for each track, about 8 KB. They hold no title and no path, only
 * the track's id, the file's size and date, and the shape. Losing them costs
 * another read of each file, so nothing here is worth a message: a browser
 * with no database to give (a private window, say) is one that keeps nothing.
 */

import type { KeptShape, ShapeStore } from "./waveform-library.js";

const DATABASE = "flowgraph-waveforms";
const SHAPES = "shapes";

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IndexedDbShapeStore implements ShapeStore {
  private database: Promise<IDBDatabase> | null = null;

  async get(trackIds: readonly string[]): Promise<ReadonlyMap<string, KeptShape>> {
    const shapes = (await this.open()).transaction(SHAPES, "readonly").objectStore(SHAPES);
    const found = await Promise.all(
      trackIds.map((id) => result<KeptShape | undefined>(shapes.get(id))),
    );
    return new Map(
      trackIds.flatMap((id, index) => {
        const shape = found[index];
        return shape === undefined ? [] : [[id, shape] as const];
      }),
    );
  }

  async put(trackId: string, shape: KeptShape): Promise<void> {
    const shapes = (await this.open()).transaction(SHAPES, "readwrite").objectStore(SHAPES);
    await result(shapes.put(shape, trackId));
  }

  /** Opened the first time it is needed, and once. */
  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(SHAPES);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.database;
  }
}
