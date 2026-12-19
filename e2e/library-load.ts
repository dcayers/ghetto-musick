import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { serializeRecords, type SeratoRecord } from "@flowgraph/serato";

import { MAX_LIBRARY_TRACKS } from "../apps/web/src/lib/track-paging.js";
import globalSetup from "./global-setup.js";

/**
 * Library load at scale: a seeded N-track workspace, loaded in a real browser.
 *
 *     pnpm perf:library                  # 5,000 tracks
 *     pnpm perf:library -- --tracks 250  # a small library, for a baseline
 *     pnpm perf:library -- --tracks 50100  # past the ceiling: the notice shows
 *
 * The library sorts and filters client-side over the whole list, so the web
 * app walks every page of `/v1/tracks` before it shows anything. This puts a
 * number on that walk — wall time, request count, bytes and the browser heap
 * it leaves behind — so the "load it all" decision is re-checkable rather than
 * remembered.
 *
 * It reuses the end-to-end stack (fresh Postgres, API, Vite on 3310/4310), so
 * it cannot run alongside `pnpm test:e2e`. The library is seeded through the
 * product's own path: a generated `_Serato_` database, imported by the API.
 */

function readArg(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = Number.parseInt(process.argv[index + 1] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

const TRACKS = readArg("tracks", 5000);
const KEYS = ["1A", "2A", "3A", "4A", "5A", "6A", "7A", "8A", "9A", "10A", "11A", "12A"];

const text = (tag: string, value: string): SeratoRecord => ({
  tag,
  value: { type: tag.startsWith("p") ? "path" : "text", value },
});

/** Streaming entries, as most of a real library is (ADR-0010): unique provider ids. */
function writeLibrary(seratoRoot: string, count: number): void {
  const records: SeratoRecord[] = [text("vrsn", "2.0/Serato Scratch LIVE Database")];
  for (let index = 0; index < count; index += 1) {
    records.push({
      tag: "otrk",
      value: {
        type: "container",
        children: [
          text("ttyp", "streaming"),
          text("pfil", `scaleTrack${index}.spotify`),
          text("tsng", `Scale track ${index}`),
          text("tart", `Artist ${index % 400}`),
          text("tgen", index % 2 === 0 ? "Melodic House" : "Techno"),
          text("tbpm", (118 + (index % 14)).toFixed(2)),
          text("tkey", KEYS[index % KEYS.length]!),
          text("tlen", "6:12"),
        ],
      },
    });
  }
  writeFileSync(join(seratoRoot, "database V2"), serializeRecords(records));
}

async function signUp(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: /create one/i }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Scale");
  await page.getByRole("textbox", { name: "Email" }).fill(`scale-${Date.now()}@example.test`);
  await page.getByRole("textbox", { name: "Password" }).fill("correct horse battery staple");
  await page.getByRole("button", { name: /create account/i }).click();
  await page.getByText(/this workspace has no graphs yet/i).waitFor();
}

async function main(): Promise<void> {
  const teardown = await globalSetup();
  const browser = await chromium.launch();

  try {
    const seratoRoot = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (!seratoRoot) throw new Error("global setup did not report a Serato root");
    writeLibrary(seratoRoot, TRACKS);

    const page = await browser.newPage({ baseURL: "http://localhost:3310" });
    await signUp(page);

    const graph = await page.request.post("/v1/graphs", { data: { name: "Scale" } });
    if (!graph.ok()) throw new Error(`graph create failed: ${graph.status()}`);

    const importStarted = performance.now();
    const run = await page.request.post("/v1/imports/serato", { data: {}, timeout: 600_000 });
    if (!run.ok()) throw new Error(`import failed: ${run.status()} ${await run.text()}`);
    const importMs = performance.now() - importStarted;

    // The walk on its own, outside the browser: what the API costs per page.
    const walk: number[] = [];
    let bytes = 0;
    let seen = 0;
    let cursor: string | null = null;
    const walkStarted = performance.now();
    do {
      const started = performance.now();
      const response = await page.request.get(
        `/v1/tracks?limit=100${cursor ? `&cursor=${cursor}` : ""}`,
      );
      const body = await response.body();
      walk.push(performance.now() - started);
      bytes += body.byteLength;
      const parsed = JSON.parse(body.toString()) as { items: unknown[]; nextCursor: string | null };
      seen += parsed.items.length;
      cursor = parsed.nextCursor;
    } while (cursor);
    const walkMs = performance.now() - walkStarted;

    // The app's own load: reload and time until the library reports its count.
    let trackRequests = 0;
    let lastTrackResponseAt = 0;
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === "/v1/tracks") {
        trackRequests += 1;
        lastTrackResponseAt = performance.now();
      }
    });

    const loadStarted = performance.now();
    await page.reload();
    const status = page.getByRole("status").filter({ hasText: /tracks shown/ });
    await status.waitFor({ state: "attached", timeout: 120_000 });
    // Settle on the final count: the status renders as soon as the shell does.
    let shown = 0;
    const deadline = performance.now() + 60_000;
    while (performance.now() < deadline) {
      shown = Number.parseInt((await status.textContent())?.match(/(\d+) tracks shown/)?.[1] ?? "0", 10);
      if (shown >= Math.min(TRACKS, MAX_LIBRARY_TRACKS)) break;
      await page.waitForTimeout(100);
    }
    const shownAt = performance.now();
    const banner = await page.getByText(/the library is longer/i).count();

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("Performance.enable");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const heap = metrics.find((metric) => metric.name === "JSHeapUsedSize")?.value ?? 0;

    const sortedWalk = [...walk].sort((a, b) => a - b);
    const ms = (value: number) => `${Math.round(value)} ms`;

    console.log(
      JSON.stringify(
        {
          seededTracks: TRACKS,
          importMs: Math.round(importMs),
          apiWalk: {
            pages: walk.length,
            tracks: seen,
            totalMs: Math.round(walkMs),
            medianPageMs: Math.round(sortedWalk[Math.floor(sortedWalk.length / 2)] ?? 0),
            worstPageMs: Math.round(sortedWalk.at(-1) ?? 0),
            payloadKiB: Math.round(bytes / 1024),
          },
          browser: {
            trackRequests,
            reloadToLastTracksResponse: ms(lastTrackResponseAt - loadStarted),
            reloadToCountShown: ms(shownAt - loadStarted),
            tracksShown: shown,
            truncationNoticeVisible: banner > 0,
            jsHeapUsedMiB: Math.round((heap / 1024 / 1024) * 10) / 10,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    await teardown();
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
