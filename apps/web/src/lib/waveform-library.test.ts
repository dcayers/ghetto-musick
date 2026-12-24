import { describe, expect, it, vi } from "vitest";

import {
  LARGEST_BYTES,
  WaveformError,
  WaveformLibrary,
  fileKey,
  type FileFacts,
  type KeptShape,
  type ShapeStore,
} from "./waveform-library.js";
import type { Peaks, Shape } from "./waveform-peaks.js";

const FACTS: FileFacts = { sizeBytes: 1000, modified: "Thu, 24 Dec 2026 10:00:00 GMT" };

const peaks = (level: number): Peaks => ({
  seconds: 300,
  peak: Uint8Array.of(level),
  rms: Uint8Array.of(level),
});

class FakeStore implements ShapeStore {
  readonly shapes = new Map<string, KeptShape>();
  readonly get = vi.fn(
    async (trackIds: readonly string[]) =>
      new Map(
        trackIds.flatMap((id) => {
          const shape = this.shapes.get(id);
          return shape === undefined ? [] : [[id, shape] as const];
        }),
      ),
  );
  readonly put = vi.fn(async (trackId: string, shape: KeptShape) => {
    this.shapes.set(trackId, shape);
  });
}

/** Everything that is due: promises, and what they start. */
const settle = () => new Promise((wake) => setTimeout(wake, 0));

/**
 * A library over files that are only described. Decoding waits for `decoded`
 * when `hold` is set; otherwise it is immediate.
 */
function harness({
  store = new FakeStore(),
  fineStore = new FakeStore(),
  hold = false,
} = {}) {
  const files = new Map<string, FileFacts | WaveformError>();
  const lengths = new Map<string, number | null>();
  const held: Array<() => void> = [];
  let decoding = 0;
  let mostAtOnce = 0;
  const analyse = vi.fn(async (_bytes: ArrayBuffer): Promise<Shape> => {
    decoding += 1;
    mostAtOnce = Math.max(mostAtOnce, decoding);
    if (hold) await new Promise<void>((resolve) => held.push(resolve));
    decoding -= 1;
    return { peaks: peaks(200), fine: peaks(201) };
  });
  const read = vi.fn(async (_trackId: string, _signal: AbortSignal) => new ArrayBuffer(8));
  const measure = vi.fn(async () => 300);
  const facts = vi.fn(async (trackId: string) => {
    const file = files.get(trackId) ?? FACTS;
    if (file instanceof WaveformError) throw file;
    return file;
  });
  const library = new WaveformLibrary({
    fileOf: (trackId) =>
      trackId.startsWith("streamed")
        ? null
        : { seconds: lengths.has(trackId) ? lengths.get(trackId)! : 300 },
    facts,
    measure,
    read,
    analyse,
    store,
    fineStore,
  });
  return {
    library,
    store,
    fineStore,
    files,
    lengths,
    analyse,
    read,
    facts,
    measure,
    mostAtOnce: () => mostAtOnce,
    decoded: async () => {
      held.shift()?.();
      await settle();
    },
  };
}

describe("reading a song's shape", () => {
  it("reads the file once, however often it is asked for, and tells who is listening", async () => {
    const { library, analyse, store } = harness({ hold: true });
    const seen: string[] = [];
    library.subscribe("a", () => seen.push(library.get("a").status));
    library.want("a");
    library.want("a");
    await settle();
    expect(library.get("a").status).toBe("reading");
    expect(analyse).toHaveBeenCalledTimes(1);
    library.want("a");
    await settle();
    expect(analyse).toHaveBeenCalledTimes(1);
    expect(store.put).not.toHaveBeenCalled();
    expect(seen).toEqual(["reading"]);
  });

  it("decodes one file at a time", async () => {
    const { library, analyse, mostAtOnce, decoded } = harness({ hold: true });
    for (const trackId of ["a", "b", "c"]) library.want(trackId);
    await settle();
    for (let done = 0; done < 3; done += 1) await decoded();

    expect(analyse).toHaveBeenCalledTimes(3);
    expect(mostAtOnce()).toBe(1);
    expect(["a", "b", "c"].map((id) => library.get(id).status)).toEqual(Array(3).fill("ready"));
  });

  it("never asks about a track that has no file here", async () => {
    const { library, facts, store } = harness();
    library.peek("streamed-1");
    library.want("streamed-1");
    await settle();

    expect(facts).not.toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();
    expect(library.get("streamed-1").status).toBe("unread");
  });

  it("does not read a file that nobody is waiting for by the time its turn comes", async () => {
    const { library, read, decoded } = harness({ hold: true });
    library.want("a");
    const leave = library.want("b");
    await settle();
    leave();
    await decoded();

    expect(read.mock.calls.map(([trackId]) => trackId)).toEqual(["a"]);
    expect(library.get("b").status).toBe("unread");
  });

  it("calls off the fetch when the last one waiting leaves, and can start over", async () => {
    const { library, read } = harness();
    read.mockImplementationOnce(
      (_trackId, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    const leave = library.want("a");
    await settle();
    expect(library.get("a").status).toBe("reading");
    leave();
    await settle();
    expect(library.get("a").status).toBe("unread");

    library.want("a");
    await settle();
    expect(library.get("a").status).toBe("ready");
  });

  it("keeps what a decode finds even if everyone has left, because it cannot be stopped", async () => {
    const { library, store, decoded } = harness({ hold: true });
    const leave = library.want("a");
    await settle();
    leave();
    await decoded();

    expect(library.get("a").status).toBe("ready");
    expect(store.shapes.has("a")).toBe(true);
  });
});

describe("keeping shapes", () => {
  it("knows a file by its size and its date", () => {
    const key = fileKey(FACTS);
    expect(fileKey({ ...FACTS })).toBe(key);
    expect(fileKey({ ...FACTS, sizeBytes: 1001 })).not.toBe(key);
    expect(fileKey({ ...FACTS, modified: "Thu, 24 Dec 2026 10:00:01 GMT" })).not.toBe(key);
  });

  it("does not decode a file whose shape was kept on an earlier visit", async () => {
    const first = harness();
    first.library.want("a");
    await settle();
    expect(first.analyse).toHaveBeenCalledTimes(1);

    const second = harness({ store: first.store });
    second.library.want("a");
    await settle();
    expect(second.library.get("a").status).toBe("ready");
    expect(second.read).not.toHaveBeenCalled();
    expect(second.analyse).not.toHaveBeenCalled();
  });

  it("reads the file again when it is not the one the shape was kept for", async () => {
    const store = new FakeStore();
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, files, analyse } = harness({ store });
    files.set("a", { ...FACTS, sizeBytes: 2000 });
    library.want("a");
    await settle();

    expect(analyse).toHaveBeenCalledTimes(1);
    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(200) });
    expect(store.shapes.get("a")!.fileKey).toBe(fileKey({ ...FACTS, sizeBytes: 2000 }));
  });

  it("shows a kept shape at once, without waiting behind another song's decode", async () => {
    const store = new FakeStore();
    store.shapes.set("b", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library } = harness({ store, hold: true });
    library.want("a");
    library.want("b");
    await settle();

    expect(library.get("a").status).toBe("reading");
    expect(library.get("b").status).toBe("ready");
  });

  it("lets a list look without a file being opened, and asks the store once for all of it", async () => {
    const store = new FakeStore();
    store.shapes.set("b", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, facts } = harness({ store });
    for (const trackId of ["a", "b", "c", "a"]) library.peek(trackId);
    await settle();
    library.peek("a");
    await settle();

    expect(store.get.mock.calls).toEqual([[["a", "b", "c"]]]);
    expect(facts).not.toHaveBeenCalled();
    expect(library.get("b").status).toBe("ready");
    expect(library.get("a").status).toBe("unread");
  });

  it("goes on without a store that fails", async () => {
    const store = new FakeStore();
    store.get.mockRejectedValue(new Error("no database"));
    store.put.mockRejectedValue(new Error("no database"));
    const { library } = harness({ store });
    library.want("a");
    await settle();

    expect(library.get("a").status).toBe("ready");
  });

  it("holds a bounded number in memory, and never lets go of one that is on screen", async () => {
    const { library, analyse } = harness();
    library.subscribe("song-0", () => {});
    for (let index = 0; index < 260; index += 1) library.want(`song-${index}`);
    await vi.waitFor(() => expect(analyse).toHaveBeenCalledTimes(260));
    await settle();

    const held = Array.from({ length: 260 }, (_, index) => library.get(`song-${index}`).status);
    expect(held.filter((status) => status === "ready")).toHaveLength(200);
    expect(held[0]).toBe("ready");
    expect(held[1]).toBe("unread");
    expect(held[259]).toBe("ready");

    // Let go of, not forgotten: it comes back from the store.
    library.want("song-1");
    await settle();
    expect(library.get("song-1").status).toBe("ready");
    expect(analyse).toHaveBeenCalledTimes(260);
  });
});

describe("a file that cannot be read", () => {
  it("is remembered, and not tried again", async () => {
    const { library, analyse, facts } = harness();
    analyse.mockRejectedValueOnce(new DOMException("Unable to decode", "EncodingError"));
    library.want("a");
    await settle();
    expect(library.get("a")).toEqual({ status: "failed", reason: "unreadable" });

    const asked = facts.mock.calls.length;
    library.want("a");
    library.want("a");
    await settle();
    expect(analyse).toHaveBeenCalledTimes(1);
    expect(facts).toHaveBeenCalledTimes(asked);
  });

  it("does not hold up the songs behind it", async () => {
    const { library, analyse } = harness();
    analyse.mockRejectedValueOnce(new Error("no"));
    library.want("a");
    library.want("b");
    await settle();

    expect(library.get("a").status).toBe("failed");
    expect(library.get("b").status).toBe("ready");
  });

  it("is refused before it is fetched when it is too long, by either measure", async () => {
    const { library, lengths, files, read } = harness();
    lengths.set("mix", 15 * 60 + 1);
    lengths.set("extended", 15 * 60);
    files.set("huge", { ...FACTS, sizeBytes: LARGEST_BYTES + 1 });
    for (const trackId of ["mix", "extended", "huge"]) library.want(trackId);
    await settle();

    expect(library.get("mix")).toEqual({ status: "failed", reason: "too-long" });
    expect(library.get("huge")).toEqual({ status: "failed", reason: "too-long" });
    expect(library.get("extended").status).toBe("ready");
    expect(read.mock.calls.map(([trackId]) => trackId)).toEqual(["extended"]);
  });

  it("is measured first when the library does not know its length", async () => {
    const { library, measure, read, lengths } = harness();
    lengths.set("a", null);
    measure.mockResolvedValue(3600);
    library.want("a");
    library.want("b");
    await settle();

    expect(library.get("a")).toEqual({ status: "failed", reason: "too-long" });
    expect(measure).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.map(([trackId]) => trackId)).toEqual(["b"]);
  });

  it("is asked about again if it was only out of reach", async () => {
    const { library, files } = harness();
    files.set("a", new WaveformError("missing"));
    library.want("a");
    await settle();
    expect(library.get("a")).toEqual({ status: "failed", reason: "missing" });

    // The drive is plugged in, and the song comes back on screen.
    files.set("a", FACTS);
    library.want("a");
    await settle();
    expect(library.get("a").status).toBe("ready");
  });

  it("keeps the shape it had while it is out of reach", async () => {
    const store = new FakeStore();
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, files } = harness({ store });
    files.set("a", new WaveformError("missing"));
    library.want("a");
    await settle();

    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(50) });
  });
});

describe("the finer shape of a song that is looked at closely", () => {
  /** What a drawing of it does while it is on screen. */
  const lookClosely = (library: WaveformLibrary, trackId: string) => {
    const heard = vi.fn();
    const stops = [
      library.subscribeFine(trackId, heard),
      library.want(trackId),
      library.wantFine(trackId),
    ];
    return { heard, leave: () => stops.forEach((stop) => stop()) };
  };

  it("comes out of the same decode as the other, and is not read for twice", async () => {
    const { library, analyse, read, fineStore } = harness();
    const { heard } = lookClosely(library, "a");
    await settle();
    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(200) });
    expect(library.getFine("a")).toEqual(peaks(201));
    expect(heard).toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
    expect(analyse).toHaveBeenCalledTimes(1);
    expect(fineStore.shapes.get("a")!.fileKey).toBe(fileKey(FACTS));
  });

  it("is kept for a song that was only seen from afar, so that zooming in reads nothing", async () => {
    const first = harness();
    first.library.want("a");
    await settle();
    // Nobody is drawing it, so it is not held in memory.
    expect(first.library.getFine("a")).toBeNull();

    for (const library of [first.library, harness(first).library]) {
      lookClosely(library, "a");
      await settle();
      expect(library.getFine("a")).toEqual(peaks(201));
    }
    expect(first.analyse).toHaveBeenCalledTimes(1);
  });

  it("takes one more decode where the song was read before there was one", async () => {
    const store = new FakeStore();
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, analyse, decoded } = harness({ store, hold: true });
    const seen: string[] = [];
    library.subscribe("a", () => seen.push(library.get("a").status));
    lookClosely(library, "a");
    await settle();
    expect(analyse).toHaveBeenCalledTimes(1);
    // It shows what it has the whole time.
    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(50) });
    await decoded();
    expect(library.getFine("a")).toEqual(peaks(201));
    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(50) });
    expect(new Set(seen)).toEqual(new Set(["ready"]));
  });

  it("waits its turn, and is not read for once nobody is looking", async () => {
    const store = new FakeStore();
    store.shapes.set("b", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, read, mostAtOnce, decoded } = harness({ store, hold: true });
    library.want("a");
    const { leave } = lookClosely(library, "b");
    const other = lookClosely(library, "a");
    await settle();
    leave();
    await decoded();
    await decoded();
    expect(read.mock.calls.map(([trackId]) => trackId)).toEqual(["a"]);
    expect(library.getFine("b")).toBeNull();
    expect(mostAtOnce()).toBe(1);
    other.leave();
  });

  it("is not another file's", async () => {
    const fineStore = new FakeStore();
    const old = fileKey({ ...FACTS, sizeBytes: 1 });
    fineStore.shapes.set("a", { fileKey: old, peaks: peaks(7) });
    const { library } = harness({ fineStore });
    lookClosely(library, "a");
    await settle();
    expect(library.getFine("a")).toEqual(peaks(201));
    expect(fineStore.shapes.get("a")!.fileKey).toBe(fileKey(FACTS));
  });

  it("is the new file's where one was replaced while it was out of reach", async () => {
    // Kept from another day, and the drive is not plugged in.
    const [store, fineStore] = [new FakeStore(), new FakeStore()];
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    fineStore.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(51) });
    const { library, files } = harness({ store, fineStore });
    files.set("a", new WaveformError("unreachable"));
    const { leave } = lookClosely(library, "a");
    await settle();
    expect(library.getFine("a")).toEqual(peaks(51));
    leave();

    // Back, as another export, and seen from afar first.
    const next = { ...FACTS, sizeBytes: FACTS.sizeBytes + 1 };
    files.set("a", next);
    library.want("a");
    await settle();
    expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(200) });
    expect(library.getFine("a")).toBeNull();
    lookClosely(library, "a");
    await settle();
    expect(library.getFine("a")).toEqual(peaks(201));
    expect(fineStore.shapes.get("a")!.fileKey).toBe(fileKey(next));
  });

  it("leaves the song its shape when the file cannot be decoded again, and asks once", async () => {
    const store = new FakeStore();
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, analyse } = harness({ store });
    analyse.mockRejectedValue(new Error("no"));
    for (let time = 0; time < 2; time += 1) {
      const { leave } = lookClosely(library, "a");
      await settle();
      expect(library.get("a")).toEqual({ status: "ready", peaks: peaks(50) });
      expect(library.getFine("a")).toBeNull();
      leave();
    }
    expect(analyse).toHaveBeenCalledTimes(1);
  });

  it("is tried again if the file was only out of reach", async () => {
    const store = new FakeStore();
    store.shapes.set("a", { fileKey: fileKey(FACTS), peaks: peaks(50) });
    const { library, read } = harness({ store });
    read.mockRejectedValueOnce(new WaveformError("unreachable"));
    const { leave } = lookClosely(library, "a");
    await settle();
    expect(library.getFine("a")).toBeNull();
    leave();
    lookClosely(library, "a");
    await settle();
    expect(library.getFine("a")).toEqual(peaks(201));
  });

  it("is not looked for where the song has no shape at all", async () => {
    const { library, read, fineStore } = harness();
    read.mockRejectedValue(new WaveformError("missing"));
    lookClosely(library, "a");
    lookClosely(library, "streamed-1");
    await settle();
    expect(library.get("a").status).toBe("failed");
    expect(read).toHaveBeenCalledTimes(1);
    expect(fineStore.get).not.toHaveBeenCalled();
  });

  it("is held for a few songs, and for every one that is on screen", async () => {
    const { library, analyse } = harness();
    lookClosely(library, "song-0");
    await settle();
    for (let index = 1; index < 40; index += 1) {
      const { leave } = lookClosely(library, `song-${index}`);
      await settle();
      leave();
    }
    const held = Array.from({ length: 40 }, (_, index) => library.getFine(`song-${index}`));
    expect(held.filter((shape) => shape !== null)).toHaveLength(24);
    expect(held[0]).not.toBeNull();
    expect(held[39]).not.toBeNull();

    // Let go of and not lost: it is read back, and not worked out again.
    lookClosely(library, "song-1");
    await settle();
    expect(library.getFine("song-1")).not.toBeNull();
    expect(analyse).toHaveBeenCalledTimes(40);
  });
});
