import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { mountMirror } from "../../lib/tutorial/deck-mirror.js";
import type { DeckMirror } from "../../lib/tutorial/deck-mirror.js";
import { stepStatuses } from "../../lib/tutorial/step-status.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { readPlotStyle } from "../../lib/tutorial/trace-plot.js";
import { mountTransitionOverlay } from "../../lib/tutorial/transition-overlay.js";
import type { TransitionOverlay } from "../../lib/tutorial/transition-overlay.js";
import { drawTransitionPlot, plotHeight } from "../../lib/tutorial/transition-plot.js";
import { barCount } from "../../lib/tutorial/transition-runner.js";
import type { TransitionRunner, TransitionSnapshot } from "../../lib/tutorial/transition-runner.js";
import { cx } from "../primitives.js";
import { Swatch } from "./tutorial-controls.js";

/**
 * What moves in a transition lesson: the picture of the mixer, the bar and
 * beat being heard, and the transition drawn over the bars.
 *
 * Before a take the picture shows where each control should rest. While the
 * example plays, and during a take, a tick beside each fader and knob moves
 * as the example does: the picture's own target marks, set every frame.
 * Something to press or pull back is outlined just before its beat.
 *
 * All of it redraws every frame from the runner, outside React, as the
 * scratch stage does.
 */

export function TransitionStage({
  runner,
  snapshot,
  onStepStatus,
  onCurrentStep,
  children,
}: {
  runner: TransitionRunner;
  snapshot: TransitionSnapshot;
  onStepStatus: (statuses: readonly StepStatus[]) => void;
  /** The step the take is on now, or -1. */
  onCurrentStep: (index: number) => void;
  /** Shown under the graph: the scorecard for the take on it. */
  children?: ReactNode;
}) {
  const { lesson, outDeckId } = snapshot;
  const mixerHost = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const counter = useRef<HTMLParagraphElement>(null);
  const doing = useRef<HTMLParagraphElement>(null);
  const mirror = useRef<DeckMirror | null>(null);
  const overlay = useRef<TransitionOverlay | null>(null);
  const report = useRef({ onStepStatus, onCurrentStep });
  useEffect(() => {
    report.current = { onStepStatus, onCurrentStep };
  }, [onStepStatus, onCurrentStep]);

  // The picture: built once for the deck profile.
  useEffect(() => {
    const host = mixerHost.current;
    if (!host) return;
    const { profile } = runner;
    const mounted = mountMirror(host, profile.layout, runner.deckState, {
      flipped: new Set(profile.flipped ?? []),
      platterMarks: false,
      ticksPerTurn: profile.platter.ticksPerTurn,
    });
    mirror.current = mounted;
    return () => {
      mounted.destroy();
      mirror.current = null;
    };
  }, [runner]);

  // The part of the unit this lesson uses, its controls lit, and which channel is going out and which coming in.
  useEffect(() => {
    const picture = mirror.current;
    if (!picture) return;
    picture.setView(runner.view());
    picture.setFocus(new Set(lesson.highlight.map(runner.partOf)));
    const mounted = mountTransitionOverlay(picture, runner);
    overlay.current = mounted;
    return () => {
      mounted.destroy();
      overlay.current = null;
    };
  }, [runner, lesson, outDeckId]);

  useEffect(() => {
    const plot = canvas.current;
    if (!plot) return;
    const look = readPlotStyle(plot);
    let request = 0;
    let statusKey = "";
    let currentStep = -2;
    let targetsFor = "";

    const frame = () => {
      const now = performance.now();
      const beat = runner.tick(now);
      const snap = runner.getSnapshot();
      const picture = mirror.current;
      const resting = snap.mode === "idle" ? runner.stepTargets() : [];

      if (picture) {
        // Idle: where each control should rest. Running: where the example has it now.
        const guided = beat !== null && (snap.mode === "demo" || snap.options.guide);
        if (guided) {
          picture.setTargets([...runner.guideTargets(beat), ...runner.dueParts(beat).map((part) => ({ part }))], now);
          targetsFor = "guide";
        } else {
          // Something with no resting place is outlined until it is as it should be.
          const own = resting.flatMap((t) => ("own" in t ? [t.own.state] : []));
          const want = snap.mode === "idle" ? `rest:${snap.lesson.id}:${snap.outDeckId}:${own.join()}` : "none";
          if (want !== targetsFor) {
            targetsFor = want;
            picture.setTargets(
              resting.flatMap((t) => {
                if ("own" in t) return t.own.state === "met" ? [] : [{ part: t.part }];
                return [{ part: t.part, at: t.at, ...(t.within === undefined ? {} : { within: t.within }) }];
              }),
              now,
            );
          }
        }
        const pressed = runner.examplePressed(beat);
        picture.draw((control) => control.held || now - control.lastAt < 350 || pressed.has(control.id));
        overlay.current?.draw(guided ? beat : null);
      }

      // The bar and beat: text, so it is only touched when it changes.
      const at = beat === null ? { text: `${snap.lesson.bars} bars`, doing: "" } : barCount(snap.lesson, beat);
      if (counter.current && counter.current.textContent !== at.text) counter.current.textContent = at.text;
      if (doing.current && doing.current.textContent !== at.doing) doing.current.textContent = at.doing;

      drawTransitionPlot(plot, look, { lesson: snap.lesson, live: runner.live, mode: snap.mode, beat });

      // Beside each step with a target: ready, not yet (with what to do), or not seen yet.
      const statuses = stepStatuses(snap.lesson.steps.length, picture ? resting : [], picture?.check() ?? []);
      const key = statuses.map((s) => `${s.state}:${s.text}`).join("|");
      if (key !== statusKey) {
        statusKey = key;
        report.current.onStepStatus(statuses);
      }
      const step = beat === null ? -1 : snap.lesson.stepAt(beat);
      if (step !== currentStep) {
        currentStep = step;
        report.current.onCurrentStep(step);
      }

      request = requestAnimationFrame(frame);
    };
    request = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(request);
  }, [runner]);

  const dashed = lesson.plot.some((row) => row.lanes.some(([, dash]) => dash.length > 0));

  // A lesson that uses a deck's buttons or its record shows them beside the mixer, so its picture needs more room.
  const wide = runner.view().w > 300;
  const pressing = lesson.presses !== undefined || lesson.spins !== undefined;

  return (
    <div className={cx("grid min-w-0 items-start gap-4", wide ? "lg:grid-cols-2" : "lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]")}>
      <section aria-label={wide ? "Your deck and mixer" : "Your mixer"} className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
        {/* The mixer is tall and narrow; left to fill a phone's width it would be two screens high. */}
        <div ref={mixerHost} className={wide ? undefined : "mx-auto max-w-[300px]"} />
        <ul className="text-ink-subtle mt-2 flex flex-col gap-1 text-label">
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-example)]" thick />
            the example: a tick beside each control, moving as the example does
          </li>
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-you)]" />
            your faders and knobs, live
          </li>
          {pressing && <li>An outline comes up around something to press or pull back, two beats before its time.</li>}
          <li>The tick turns green while your control is on it. Before a take it shows where the control should rest.</li>
        </ul>
      </section>

      <div className="flex min-w-0 flex-col gap-4">
        <section aria-label="The transition over the bars" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
          <div className="mb-2 flex min-h-[2.25rem] flex-wrap items-baseline gap-x-3">
            <p ref={counter} role="timer" aria-label="Bar and beat" className="text-ink font-mono text-headline font-semibold tabular-nums" />
            <p ref={doing} className="text-body text-[color:var(--color-lesson-example)]" />
          </div>
          <canvas
            ref={canvas}
            className="block w-full"
            style={{ height: plotHeight(lesson) }}
            role="img"
            aria-label="The transition drawn over the bars: the example as one line for each control, your take as another. The numbers are in the scorecard below."
          />
          <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
            <li>Left to right is the bars; a stronger line every four.</li>
            <li>Up is a fader up, or a knob turned right.</li>
            {dashed && (
              <li className="flex items-center gap-1.5">
                <span aria-hidden="true" className="border-ink-muted inline-block w-4 border-t-2 border-dashed" />
                the incoming track's knob
              </li>
            )}
            {lesson.presses && <li>A short mark is a button press, a bar is a paddle switched on: the example's above, yours below.</li>}
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className="bg-ink-muted inline-block h-px w-4" />
              your take before
            </li>
          </ul>
        </section>
        {children}
      </div>
    </div>
  );
}
