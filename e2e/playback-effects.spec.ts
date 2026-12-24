import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { AUDIO_TRACKS, swapInAudioLibrary } from "./fixture-library.js";

/**
 * Hearing effects on local files — ADR-0016.
 *
 * Everything here is real: WAV files on disk, read by the real import, served
 * by the real audio route, decoded by the browser and played through the
 * app's own Web Audio graph. Nobody listens, so the speakers are stood in
 * for: `connect` is wrapped so that whatever the app sends to them also goes
 * to an analyser, and the songs are made of pure tones, so "the bass is gone"
 * is a number.
 *
 * The effects are handed over through `setSetEffects`, as the timeline will
 * hand them over. The page imports the app's own module to do it, which the
 * dev server gives it as the same instance the app is running.
 */

const [FIRST, SECOND] = AUDIO_TRACKS;

const ACCOUNT = {
  name: "Effects Planner",
  email: `e2e-effects-${Date.now()}@example.test`,
  password: "an-end-to-end-passphrase",
};

/** The browser's own line for the session probe before sign-in; see `workspace.spec.ts`. */
const EXPECTED_CONSOLE_NOISE = [/401 \(Unauthorized\)/];

/** What the init script leaves on the page. */
interface Heard {
  contexts: AudioContext[];
  tap: AnalyserNode | null;
}

/**
 * Records every context the page makes, and listens in on what it plays.
 * Runs in the page, before any of its scripts.
 */
function listenIn(): void {
  const heard: Heard = { contexts: [], tap: null };
  (window as unknown as { __heard: Heard }).__heard = heard;
  const Native = window.AudioContext;
  window.AudioContext = class extends Native {
    constructor(options?: AudioContextOptions) {
      super(options);
      heard.contexts.push(this);
    }
  };
  const connect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => unknown;
  AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
    if (args[0] instanceof AudioDestinationNode && this.context instanceof Native) {
      if (heard.tap === null) {
        heard.tap = this.context.createAnalyser();
        heard.tap.fftSize = 8192;
        heard.tap.smoothingTimeConstant = 0;
      }
      connect.call(this, heard.tap);
    }
    return connect.apply(this, args);
  } as typeof AudioNode.prototype.connect;
}

/** How loud the page is playing each frequency right now, in dB. */
function levelsAt(page: Page, frequencies: readonly number[]): Promise<number[]> {
  return page.evaluate((wanted) => {
    const { tap } = (window as unknown as { __heard: Heard }).__heard;
    if (tap === null) return wanted.map(() => -200);
    const bins = new Float32Array(tap.frequencyBinCount);
    tap.getFloatFrequencyData(bins);
    const width = tap.context.sampleRate / tap.fftSize;
    return wanted.map((hz) => {
      const near = Math.round(hz / width);
      // The two bins either side: a tone rarely lands on one exactly.
      return Math.max(-200, ...bins.slice(Math.max(0, near - 2), near + 3));
    });
  }, frequencies);
}

const contextStates = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    (window as unknown as { __heard: Heard }).__heard.contexts.map((context) => context.state),
  );

/** Audible, and gone. A quarter-level tone reads about -20 dB. */
const HEARD = -40;
const GONE = -70;

test.describe.configure({ mode: "serial" });

test.describe("hearing effects on local files", () => {
  let context: BrowserContext;
  let page: Page;
  let restoreLibrary: () => void = () => undefined;
  const consoleErrors: string[] = [];

  const strip = () => page.getByRole("region", { name: "Playback" });
  const seconds = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      return usePlayback.getState().positionSeconds as number;
    }, "/src/state/playback.ts");
  const sounding = () =>
    page.evaluate(async (path) => {
      const { usePlayback } = await import(path);
      return usePlayback.getState().soundingNow as { effectIds: string[]; names: string[] };
    }, "/src/state/playback.ts");
  const seek = (to: number) =>
    page.evaluate(
      async ([path, position]) => {
        const { usePlayback } = await import(path as string);
        usePlayback.getState().seek(position);
      },
      ["/src/state/playback.ts", to] as const,
    );

  /**
   * Waits for these tones to be heard and those to be gone, all in one
   * reading. The analyser looks back over the last 170 ms, so just after a
   * change it holds some of the sound from before it: one tone having arrived
   * does not mean that another has left yet.
   */
  const expectTones = ({ heard = [], gone = [] }: { heard?: number[]; gone?: number[] }) =>
    expect(async () => {
      const levels = await levelsAt(page, [...heard, ...gone]);
      for (const level of levels.slice(0, heard.length)) expect(level).toBeGreaterThan(HEARD);
      for (const level of levels.slice(heard.length)) expect(level).toBeLessThan(GONE);
    }).toPass({ timeout: 15_000 });

  /** Lays effects over the set's songs. `on` is the song's place in the set. */
  const layOver = (effects: Array<Record<string, unknown> & { on: number }>) =>
    page.evaluate(
      async ([playback, workspace, clips]) => {
        const { setSetEffects } = await import(playback as string);
        const { useWorkspace } = await import(workspace as string);
        const { items } = useWorkspace.getState().set as { items: Array<{ id: string }> };
        setSetEffects(
          (clips as Array<{ on: number }>).map(({ on, ...clip }, index) => ({
            id: `clip-${index}`,
            setItemId: items[on]!.id,
            startSeconds: 0,
            durationSeconds: 60,
            ...clip,
          })),
        );
      },
      ["/src/state/playback.ts", "/src/state/workspace.ts", effects] as const,
    );

  test.beforeAll(async ({ browser }) => {
    const root = process.env.FLOWGRAPH_E2E_SERATO_ROOT;
    if (root === undefined) throw new Error("global setup exports the fixture library's location");
    restoreLibrary = swapInAudioLibrary(root);

    context = await browser.newContext();
    await context.addInitScript(listenIn);
    page = await context.newPage();
    page.on("console", (message) => {
      const text = message.text();
      if (message.type() === "error" && !EXPECTED_CONSOLE_NOISE.some((p) => p.test(text))) {
        consoleErrors.push(text);
      }
    });
    page.on("pageerror", (error) => consoleErrors.push(error.message));
  });

  test.afterAll(async () => {
    restoreLibrary();
    await context.close();
  });

  test("a set of two songs whose files are on this computer", async () => {
    await page.goto("/");
    await page.getByRole("button", { name: /create one/i }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(ACCOUNT.name);
    await page.getByRole("textbox", { name: "Email" }).fill(ACCOUNT.email);
    await page.getByRole("textbox", { name: "Password" }).fill(ACCOUNT.password);
    await page.getByRole("button", { name: /create account/i }).click();
    await page.getByRole("button", { name: /create a graph/i }).click();
    await page.getByRole("button", { name: /^import from serato$/i }).first().click();

    for (const { title } of AUDIO_TRACKS) {
      await page.getByText(title, { exact: false }).first().click();
      await page.getByRole("button", { name: new RegExp(`add ${title}.*to the set`, "i") }).click();
    }
    await expect(page.getByText(/^2 tracks ·/)).toBeVisible();
  });

  test("Play makes the audio graph, starts it, and the file is heard through it", async () => {
    // Nothing before the press: a browser would refuse to start it.
    expect(await contextStates(page)).toEqual([]);

    await page.getByRole("button", { name: "Play set" }).click();

    await expect(strip()).toContainText(FIRST.title);
    await expect.poll(() => contextStates(page)).toEqual(["running"]);
    await expect.poll(seconds).toBeGreaterThan(1);
    // Both ends of it, and nothing yet of the other song.
    await expectTones({ heard: [FIRST.lowHz, FIRST.highHz], gone: [SECOND.highHz] });
    // Nothing is laid over it, and nothing says there is.
    expect((await sounding()).names).toEqual([]);
  });

  test("an effect added while playing is heard at once, and named beside the song", async () => {
    await layOver([
      { on: 0, kind: "filter", params: { mode: "highpass", from: 0.7, to: 0.7 } },
    ]);

    await expectTones({ heard: [FIRST.highHz], gone: [FIRST.lowHz] });
    await expect(strip().getByText("High-pass")).toBeVisible();
    expect((await sounding()).effectIds).toEqual(["clip-0"]);

    // The other way round, with two at once: the bass back, the top killed.
    await layOver([
      { on: 0, kind: "eq", params: { lowDb: 0, midDb: 0, highDb: -26 } },
      { on: 0, kind: "gain", params: { from: 0.5, to: 0.5 } },
    ]);
    await expectTones({ heard: [FIRST.lowHz], gone: [FIRST.highHz] });
    await expect(strip().getByText("EQ · Level")).toBeVisible();

    await layOver([]);
    await expectTones({ heard: [FIRST.lowHz, FIRST.highHz] });
    await expect(strip().getByText("EQ · Level")).toBeHidden();
  });

  test("pausing holds the graph still, and playing carries on from there", async () => {
    await strip().getByRole("button", { name: "Pause", exact: true }).click();
    await expect.poll(() => contextStates(page)).toEqual(["suspended"]);
    const held = await seconds();

    await strip().getByRole("button", { name: "Play", exact: true }).click();
    await expect.poll(() => contextStates(page)).toEqual(["running"]);
    await expect.poll(seconds).toBeGreaterThan(held + 0.5);
    await expectTones({ heard: [FIRST.lowHz] });
  });

  test("a planned echo out stops the song at the middle and brings the next one in", async () => {
    // Four bars at 120 BPM: the last 8 of 20 seconds, with the middle at 16.
    await page.evaluate(async (path) => {
      const { useWorkspace } = await import(path);
      const { set, createTransition } = useWorkspace.getState();
      createTransition(set.items[0].trackId, set.items[1].trackId, "echo-out");
    }, "/src/state/workspace.ts");
    await expect
      .poll(() =>
        page.evaluate(async (path) => {
          const { useWorkspace } = await import(path);
          const { transitions, updateTransition } = useWorkspace.getState();
          const [transition] = transitions;
          // Its own id, once the server has given it one.
          if (!/^[0-9a-f-]{36}$/.test(transition?.id ?? "")) return null;
          if (transition.bars !== 4) updateTransition(transition.id, { bars: 4 });
          return transition.bars as number | null;
        }, "/src/state/workspace.ts"),
      )
      .toBe(4);

    // Far enough before the middle for a slow machine to look around.
    await seek(13);
    await expect(strip().getByText("Echo out")).toBeVisible();
    await expectTones({ heard: [FIRST.highHz], gone: [SECOND.highHz] });

    await expect.poll(seconds, { intervals: [100] }).toBeGreaterThan(16.2);
    await expectTones({ heard: [SECOND.highHz] });
    // The first song is still there, only as its echo, and dying away.
    const ringing = (await levelsAt(page, [FIRST.highHz]))[0]!;
    expect(ringing).toBeGreaterThan(GONE);
    await expect
      .poll(async () => (await levelsAt(page, [FIRST.highHz]))[0])
      .toBeLessThan(ringing - 10);
  });

  test("stopping puts the strip away and lets the graph sleep", async () => {
    await strip().getByRole("button", { name: "Stop playback" }).click();
    await expect(strip()).toBeHidden();
    await expect.poll(() => contextStates(page)).toEqual(["suspended"]);
  });

  /*
   * The rest is the app's own effect chain, run faster than real time by the
   * browser over a sound made for the purpose. Each answer is what comes out
   * of it, in dB beside what went in.
   */
  test("each effect does to the sound what it says", async () => {
    const heard = await page.evaluate(async (graph) => {
      const { EffectChain } = await import(graph);
      const { NO_EFFECTS, effectSettingsAt } = await import("/src/lib/playback/effects.ts" as string);
      const RATE = 48_000;

      /**
       * Two seconds of a tone with one effect over the first, and then the
       * level in each tenth of a second. The settings are pushed as the
       * transport pushes them: every 50 ms.
       */
      const render = async (hz: number, effect: Record<string, unknown> | null) => {
        const offline = new OfflineAudioContext(1, RATE * 2, RATE);
        const tone = offline.createOscillator();
        tone.frequency.value = hz;
        const quieter = offline.createGain();
        quieter.gain.value = 0.25;
        tone.connect(quieter);
        const chain = new EffectChain(offline, quieter, offline.destination);
        const clips = effect
          ? [{ id: "x", setItemId: "i", startSeconds: 0, durationSeconds: 1, ...effect }]
          : [];
        chain.setFader(1, true);
        chain.set(effectSettingsAt(clips, 0, 0.5) ?? NO_EFFECTS, true);
        for (let step = 1; step < 40; step += 1) {
          const at = step * 0.05;
          void offline.suspend(at).then(() => {
            chain.set(effectSettingsAt(clips, at, 0.5), false);
            // Silence after the clip, so that only a tail is left to hear.
            if (at >= 1) quieter.gain.value = 0;
            return offline.resume();
          });
        }
        tone.start();
        const samples = (await offline.startRendering()).getChannelData(0);
        const level = (from: number) => {
          const part = samples.subarray(from * RATE, (from + 0.1) * RATE);
          const power = part.reduce((sum, sample) => sum + sample * sample, 0) / part.length;
          return Math.max(-200, 10 * Math.log10(power / (0.25 ** 2 / 2)));
        };
        return { early: level(0.3), late: level(0.85), after: level(1.3) };
      };

      const eq = (lowDb: number, midDb: number, highDb: number) => ({
        kind: "eq",
        params: { lowDb, midDb, highDb },
      });
      const filter = (mode: string, from: number, to: number) => ({
        kind: "filter",
        params: { mode, from, to },
      });
      return {
        untouched: await render(100, null),
        highpass: await render(100, filter("highpass", 0, 0.8)),
        highpassAbove: await render(8000, filter("highpass", 0.4, 0.4)),
        highpassShut: await render(12_000, filter("highpass", 1, 1)),
        lowpass: await render(8000, filter("lowpass", 0.7, 0.7)),
        lowpassBelow: await render(100, filter("lowpass", 0.4, 0.4)),
        lowDown: await render(60, eq(-12, 0, 0)),
        lowKill: await render(60, eq(-26, 0, 0)),
        lowKillLeavesMid: await render(1000, eq(-26, 0, 0)),
        midKill: await render(800, eq(0, -26, 0)),
        midKillLeavesLow: await render(60, eq(0, -26, 0)),
        highKill: await render(10_000, eq(0, 0, -26)),
        highUp: await render(10_000, eq(0, 0, 6)),
        fade: await render(440, { kind: "gain", params: { from: 1, to: 0 } }),
        louder: await render(440, { kind: "gain", params: { from: 1.5, to: 1.5 } }),
        echo: await render(440, { kind: "echo", params: { beats: 0.5, feedback: 0.7, mix: 0.5 } }),
        reverb: await render(440, { kind: "reverb", params: { mix: 0.5, decaySeconds: 2 } }),
      };
    }, "/src/lib/playback/audio-graph.ts");

    // With nothing laid over it, what goes in is what comes out.
    expect(heard.untouched.early).toBeCloseTo(0, 1);
    expect(heard.untouched.after).toBeLessThan(-100);

    // Closing on the tone as it rises; leaving what is above it alone.
    expect(heard.highpass.early).toBeGreaterThan(-12);
    expect(heard.highpass.late).toBeLessThan(-60);
    expect(Math.abs(heard.highpassAbove.early)).toBeLessThan(1);
    expect(heard.highpassShut.early).toBeLessThan(-60);
    expect(heard.lowpass.early).toBeLessThan(-60);
    expect(Math.abs(heard.lowpassBelow.early)).toBeLessThan(1);

    // Turned down is quieter. Killed is silent, and only that band.
    expect(heard.lowDown.early).toBeCloseTo(-12, 0);
    expect(heard.lowKill.early).toBeLessThan(-60);
    expect(Math.abs(heard.lowKillLeavesMid.early)).toBeLessThan(2);
    expect(heard.midKill.early).toBeLessThan(-45);
    expect(Math.abs(heard.midKillLeavesLow.early)).toBeLessThan(2);
    expect(heard.highKill.early).toBeLessThan(-60);
    expect(heard.highUp.early).toBeCloseTo(6, 0);

    // 35% and 90% of the way down a straight line, give or take the 50 ms
    // steps it is moved in: it trails the line by less than one of them.
    const down = (progress: number) => 20 * Math.log10(1 - progress);
    expect(heard.fade.early).toBeLessThan(down(0.3));
    expect(heard.fade.early).toBeGreaterThan(down(0.4));
    expect(heard.fade.late).toBeLessThan(down(0.85));
    expect(heard.fade.late).toBeGreaterThan(down(0.95));
    expect(heard.louder.early).toBeCloseTo(20 * Math.log10(1.5), 1);

    // The song has stopped and these have not.
    expect(heard.echo.after).toBeGreaterThan(-20);
    expect(heard.reverb.after).toBeGreaterThan(-30);
  });

  test("the journey produced no unexpected console errors", () => {
    expect(consoleErrors).toEqual([]);
  });
});
