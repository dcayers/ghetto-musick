import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { mountMirror } from "../../lib/tutorial/deck-mirror.js";
import type { DeckMirror } from "../../lib/tutorial/deck-mirror.js";
import { exampleOpenness, mountOverlay } from "../../lib/tutorial/lesson-overlay.js";
import type { LessonOverlay } from "../../lib/tutorial/lesson-overlay.js";
import type { LessonRunner, RunnerSnapshot } from "../../lib/tutorial/lesson-runner.js";
import { stepStatuses } from "../../lib/tutorial/step-status.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { drawTrace, readPlotStyle } from "../../lib/tutorial/trace-plot.js";
import { CrossfaderCloseUp, moveCloseUp } from "./crossfader-close-up.js";
import { Swatch } from "./tutorial-controls.js";

/**
 * What moves: the picture of the deck, the crossfader close up, and the
 * scratch drawn over time.
 *
 * All three redraw every frame from the runner, outside React: a platter
 * sends about a thousand messages a second, and none of them should cost a
 * render. React owns only what changes when a lesson, a deck or a mode does.
 */

export type { StepStatus };

export function LessonStage({
  runner,
  snapshot,
  onStepStatus,
  children,
}: {
  runner: LessonRunner;
  snapshot: RunnerSnapshot;
  onStepStatus: (statuses: readonly StepStatus[]) => void;
  /** Shown under the trace: the scorecard for the take on it. */
  children?: ReactNode;
}) {
  const { lesson, deckId, mode, cal } = snapshot;
  const deckHost = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const zoomExample = useRef<SVGRectElement>(null);
  const zoomMine = useRef<SVGRectElement>(null);
  const mirror = useRef<DeckMirror | null>(null);
  const overlay = useRef<LessonOverlay | null>(null);
  const reportStatus = useRef(onStepStatus);
  useEffect(() => {
    reportStatus.current = onStepStatus;
  }, [onStepStatus]);

  // The picture: built once for the deck profile.
  useEffect(() => {
    const host = deckHost.current;
    if (!host) return;
    const mounted = mountMirror(host, runner.profile.layout, runner.deckState, {
      flipped: new Set(runner.profile.flipped ?? []),
      // The lesson draws its own platter markers, so the picture's are left out.
      platterMarks: false,
      ticksPerTurn: runner.profile.platter.ticksPerTurn,
    });
    mirror.current = mounted;
    return () => {
      mounted.destroy();
      mirror.current = null;
    };
  }, [runner]);

  // One deck and the mixer, the lesson's controls lit, and the lesson's own marks on top.
  useEffect(() => {
    const picture = mirror.current;
    if (!picture) return;
    const { resolved } = runner;
    picture.setView(resolved.deck.view);
    picture.setFocus(new Set(lesson.highlight.map(resolved.partOf)));
    const marks = mountOverlay(picture, runner, lesson);
    overlay.current = marks;
    return () => {
      marks.destroy();
      overlay.current = null;
    };
  }, [runner, lesson, deckId]);

  // Targets show while idle; during the example and a take they would only flicker.
  useEffect(() => {
    const targets = mode === "idle" ? runner.stepTargets() : [];
    mirror.current?.setTargets(
      targets.map(({ part, at, within }) => ({ part, at, ...(within === undefined ? {} : { within }) })),
      performance.now(),
    );
  }, [runner, lesson, deckId, mode, cal]);

  useEffect(() => {
    const plot = canvas.current;
    if (!plot) return;
    const look = readPlotStyle(plot);
    let request = 0;
    let statusKey = "";

    const frame = () => {
      const now = performance.now();
      const beat = runner.tick(now);
      const snap = runner.getSnapshot();
      const picture = mirror.current;
      const lessonBeat = beat === null ? null : runner.loopBeat(beat);

      // The platters are shown by the lesson's own markers, so they are not lit as well.
      picture?.draw((control) => control.cat !== "platter" && (control.held || now - control.lastAt < 350));
      overlay.current?.draw(lessonBeat);

      if (snap.lesson.fader) {
        const example = runner.exampleFaderAt(exampleOpenness(snap.lesson, lessonBeat));
        moveCloseUp(runner, zoomExample.current, zoomMine.current, example, runner.live.crossfader);
      }

      drawTrace(plot, look, {
        lesson: snap.lesson,
        live: runner.live,
        result: snap.result,
        mode: snap.mode,
        beat,
        loopBeat: runner.loopBeat,
        cal: snap.cal,
      });

      // Beside each step with a target: ready, not yet (with what to do), or not seen yet.
      const statuses =
        picture && snap.mode === "idle"
          ? stepStatuses(snap.lesson.steps.length, runner.stepTargets(), picture.check())
          : stepStatuses(snap.lesson.steps.length, [], []);
      const key = statuses.map((s) => `${s.state}:${s.text}`).join("|");
      if (key !== statusKey) {
        statusKey = key;
        reportStatus.current(statuses);
      }

      request = requestAnimationFrame(frame);
    };
    request = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(request);
  }, [runner]);

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <section aria-label="Your deck" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
        <div ref={deckHost} />
        {lesson.fader && (
          <CrossfaderCloseUp host={runner} cal={cal} example={zoomExample} mine={zoomMine} />
        )}
        <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-example)]" thick />
            the example: thick marker with a ring
          </li>
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-you)]" />
            your record and crossfader, live
          </li>
          <li>A tick beside a control shows where to put it. Anything you touch lights up.</li>
          {lesson.fader && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="border-ink inline-block w-4 border-t border-dashed" />
              where the sound starts
            </li>
          )}
        </ul>
      </section>

      <div className="flex min-w-0 flex-col gap-4">
      <section aria-label="The scratch over time" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
        <canvas
          ref={canvas}
          className="block h-[300px] w-full"
          role="img"
          aria-label="The scratch drawn over time: the example as one line, your take as another. The numbers are in the scorecard below."
        />
        <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
          <li>Left to right is time; a click falls on every numbered line.</li>
          <li>Up is the record moving forward.</li>
          {lesson.strokeParts && (
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="inline-block size-2.5 rounded-full border-[1.5px] border-[color:var(--color-lesson-you)]" />
              where your stroke broke in two
            </li>
          )}
          <li className="flex items-center gap-1.5">
            <span aria-hidden="true" className="border-ink-muted inline-block w-4 border-t border-dashed" />
            your take before
          </li>
        </ul>
      </section>
      {children}
      </div>
    </div>
  );
}
