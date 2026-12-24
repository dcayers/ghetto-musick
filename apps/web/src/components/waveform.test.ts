import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

import type { WaveformState } from "../lib/waveform-library.js";
import {
  TRACKS,
  waveformLabel,
  waveformNote,
  type WorkspaceTrack,
} from "../lib/workspace-data.js";
import { useWorkspace } from "../state/workspace.js";
import { Waveform } from "./primitives.js";
import { DetailWaveform } from "./ui.js";

/**
 * What the two waveforms draw: a song's own shape once its file has been read,
 * and the placeholder until then or for good.
 *
 * Rendered to text, with no browser. The one file that "has been read" is a
 * shape in the store, which is how any song looks on a second visit. Loud for
 * its first half and quiet for its second.
 */

vi.mock("../lib/waveform-store.js", async () => {
  const { fileKey } = await import("../lib/waveform-library.js");
  const half = (first: number, second: number) =>
    Uint8Array.from({ length: 1024 }, (_, index) => (index < 512 ? first : second));
  const shape = {
    fileKey: fileKey({ sizeBytes: 1, modified: "" }),
    peaks: { seconds: 100, peak: half(255, 51), rms: half(204, 25) },
  };
  return {
    IndexedDbShapeStore: class {
      get = async (trackIds: readonly string[]) =>
        new Map(trackIds.filter((id) => id === "read").map((id) => [id, shape]));
      put = async () => undefined;
    },
  };
});

const track = (id: string, changes: Partial<WorkspaceTrack> = {}): WorkspaceTrack => ({
  ...TRACKS[0]!,
  id,
  durationSeconds: 100,
  source: "local",
  isDemo: false,
  ...changes,
});

/** The height of each bar of the strokes in some markup, peaks first. */
function strokes(markup: string): number[][] {
  return [...markup.matchAll(/ d="([^"]*)"/g)].map(([, path]) =>
    [...path!.matchAll(/M\S+ (\S+?)V([\d.]+)/g)].map(([, top, bottom]) => Number(bottom) - Number(top)),
  );
}

const render = (props: Parameters<typeof Waveform>[0]) =>
  renderToStaticMarkup(createElement(Waveform, props));

const renderDetail = (props: Parameters<typeof DetailWaveform>[0]) =>
  renderToStaticMarkup(createElement(DetailWaveform, props));

beforeAll(async () => {
  useWorkspace.setState({
    tracks: [track("read"), track("not-read"), track("double", { durationSeconds: 200 })],
  });
  const { waveforms } = await import("../lib/waveform-hook.js");
  waveforms.peek("read");
  await vi.waitFor(() => expect(waveforms.get("read").status).toBe("ready"));
});

describe("the compact waveform", () => {
  it("draws the file's shape where it is known", () => {
    const markup = render({ trackId: "read", bars: 24 });
    const [peak, rms] = strokes(markup);

    expect(markup).toContain('data-peaks="real"');
    expect(markup).not.toContain("<rect");
    expect(peak).toHaveLength(24);
    expect(peak!.slice(0, 12)).toEqual(Array(12).fill(18));
    expect(peak!.at(-1)).toBeCloseTo(3.6);
    expect(rms![0]!).toBeLessThan(peak![0]!);
  });

  it("draws the placeholder where it is not, in the same box", () => {
    const real = render({ trackId: "read", bars: 24, className: "h-3" });
    const placeholder = render({ trackId: "not-read", bars: 24, className: "h-3" });

    expect(placeholder).toContain('data-peaks="placeholder"');
    expect(placeholder.match(/<rect/g)).toHaveLength(24);
    const box = (markup: string) =>
      markup.slice(0, markup.indexOf(">")).replace(/ data-peaks="\w+"/, "");
    expect(box(placeholder)).toBe(box(real));
  });

  it("keeps a track with no file on its placeholder, dimmed", () => {
    // Even if a shape is held under its id: the file has gone since.
    const markup = render({ trackId: "read", bars: 24, muted: true, energy: 5 });

    expect(markup).toContain('data-peaks="placeholder"');
    expect(markup).toContain("var(--color-waveform-muted)");
  });

  it("takes its colour as the placeholder does", () => {
    expect(render({ trackId: "read", energy: 4 })).toContain('stroke="var(--color-energy-4)"');
    expect(render({ trackId: "read", energy: 4, color: "red" })).toContain('stroke="red"');
  });
});

describe("the detail waveform", () => {
  it("draws the file's shape and is named as a waveform", () => {
    const markup = renderDetail({ trackId: "read", durationSeconds: 100, source: "local" });

    expect(markup).toContain('data-peaks="real"');
    expect(markup).toContain('aria-label="Waveform. No cue markers."');
  });

  it("puts the file where its own time is when the library has another length", () => {
    const markup = renderDetail({ trackId: "read", durationSeconds: 200, source: "local" });
    const [peak] = strokes(markup);

    // 100 seconds of file over 200 seconds of width: loud, quiet, then nothing.
    const quarter = peak!.length / 4;
    expect(peak![0]!).toBe(62);
    expect(peak![quarter + 1]!).toBeCloseTo(12.4);
    expect(peak![quarter * 2 + 1]!).toBe(0);
  });

  it("says placeholder on a track whose file has not been read, and on one with none", () => {
    for (const [trackId, source] of [
      ["not-read", "local"],
      ["read", "streaming"],
    ] as const) {
      const markup = renderDetail({ trackId, durationSeconds: 100, source });
      expect(markup).toContain('data-peaks="placeholder"');
      expect(markup).toContain('aria-label="Placeholder waveform. No cue markers."');
    }
  });
});

describe("saying what a waveform is", () => {
  const local = { source: "local", isDemo: false } as const;
  const ready: WaveformState = {
    status: "ready",
    peaks: { seconds: 1, peak: new Uint8Array(1), rms: new Uint8Array(1) },
  };

  it("claims to be the song's only once the file has been read", () => {
    expect(waveformNote(local, ready)).toBe("Read from this track's file.");
    for (const state of [
      { status: "unread" },
      { status: "reading" },
      { status: "failed", reason: "missing" },
      { status: "failed", reason: "unreadable" },
      { status: "failed", reason: "too-long" },
      { status: "failed", reason: "unreachable" },
    ] as const) {
      expect(waveformNote(local, state)).toMatch(/^Placeholder shape/);
    }
  });

  it("gives a track that has no file its own reason", () => {
    const notes = [
      { ...local, isDemo: true },
      { ...local, source: "streaming" as const },
      { ...local, source: "missing" as const },
      { ...local, source: null },
    ].map((without) => waveformNote(without, ready));

    expect(notes[1]).toContain("streamed");
    expect(notes[2]).toContain("missing");
    expect(new Set(notes).size).toBe(4);
    for (const note of notes) expect(note).toMatch(/^Placeholder shape\./);
  });

  it("counts the cue markers in the accessible name", () => {
    expect(waveformLabel("ready", 0)).toBe("Waveform. No cue markers.");
    expect(waveformLabel("ready", 1)).toBe("Waveform, 1 cue marker.");
    expect(waveformLabel("reading", 3)).toBe(
      "Placeholder waveform while the file is read, 3 cue markers.",
    );
    expect(waveformLabel("failed", 2)).toBe("Placeholder waveform, 2 cue markers.");
  });
});
