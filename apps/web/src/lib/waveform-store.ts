/**
 * Shapes kept in this browser, in IndexedDB.
 *
 * One record for each track, about 8 KB. They hold no title and no path, only
 * the track's id, the file's size and date, and the shape. Losing them costs
 * another read of each file, so nothing here is worth a message: a browser
 * with no database to give (a private window, say) is one that keeps nothing.
 *
 * The finer shapes are in a database of their own, which holds so many and lets
 * go of the oldest. One of its own and not a second store in the first, because
 * a new version of that would wait for every other tab that has the app open.
 */

import type { KeptShape, ShapeStore } from "./waveform-library.js";

const SHAPES = "shapes";
const BY_AGE = "by age";

/** As it is kept, with when that was. */
interface AgedShape extends KeptShape {
  readonly keptAt: number;
}

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export class IndexedDbShapeStore implements ShapeStore {
  private database: Promise<IDBDatabase> | null = null;

  /** `most` is how many it holds. One without a limit does not mind their age. */
  constructor(
    private readonly name = "flowgraph-waveforms",
    private readonly most = Number.POSITIVE_INFINITY,
  ) {}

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
    if (!Number.isFinite(this.most)) {
      await result(shapes.put(shape, trackId));
      return;
    }
    await result(shapes.put({ ...shape, keptAt: Date.now() } satisfies AgedShape, trackId));
    const extra = (await result(shapes.count())) - this.most;
    if (extra <= 0) return;
    const oldest = await result(shapes.index(BY_AGE).getAllKeys(null, extra));
    // The index hands out the songs, and not the ages they are found by.
    await Promise.all(oldest.map((id) => result(shapes.delete(id))));
  }

  /** Opened the first time it is needed, and once. */
  private open(): Promise<IDBDatabase> {
    this.database ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        const shapes = request.result.createObjectStore(SHAPES);
        if (Number.isFinite(this.most)) shapes.createIndex(BY_AGE, "keptAt");
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return this.database;
  }
}
