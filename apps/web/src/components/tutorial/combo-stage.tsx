import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import type { Combo } from "../../lib/tutorial/combo-engine.js";
import { mountComboOverlay } from "../../lib/tutorial/combo-overlay.js";
import type { ComboOverlay } from "../../lib/tutorial/combo-overlay.js";
import { comboPlotHeight, drawComboPlot } from "../../lib/tutorial/combo-plot.js";
import type { ComboRunner, ComboSnapshot } from "../../lib/tutorial/combo-runner.js";
import { mountMirror } from "../../lib/tutorial/deck-mirror.js";
import type { DeckMirror } from "../../lib/tutorial/deck-mirror.js";
import { exampleOpenness } from "../../lib/tutorial/lesson-overlay.js";
import { stepStatuses } from "../../lib/tutorial/step-status.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { readPlotStyle } from "../../lib/tutorial/trace-plot.js";
import { cx } from "../primitives.js";
import { CrossfaderCloseUp, moveCloseUp } from "./crossfader-close-up.js";
import { Swatch } from "./tutorial-controls.js";

/**
 * What moves in a "put it together" lesson: the picture (a deck and the mixer
 * for a routine, the mixer alone for transitions), the bar and beat with what
 * comes next, and the lesson drawn over its bars.
 *
 * All of it redraws every frame from the runner, outside React, as the other
 * stages do.
 */

const setText = (el: HTMLElement | null, text: string) => {
  if (el && el.textContent !== text) el.textContent = text;
};

export function ComboStage({
  runner,
  snapshot,
  run,
  onStepStatus,
  onCurrentStep,
  children,
}: {
  runner: ComboRunner;
  snapshot: ComboSnapshot;
  run: Combo;
  onStepStatus: (statuses: readonly StepStatus[]) => void;
  /** The step the lesson is on now, or -1. */
  onCurrentStep: (index: number) => void;
  /** Shown under the graph: the scorecard for the take on it. */
  children?: ReactNode;
}) {
  const { deckId, cal } = snapshot;
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const counter = useRef<HTMLParagraphElement>(null);
  const doing = useRef<HTMLParagraphElement>(null);
  const zoomExample = useRef<SVGRectElement>(null);
  const zoomMine = useRef<SVGRectElement>(null);
  const mirror = useRef<DeckMirror | null>(null);
  const overlay = useRef<ComboOverlay | null>(null);
  const report = useRef({ onStepStatus, onCurrentStep });
  useEffect(() => {
    report.current = { onStepStatus, onCurrentStep };
  }, [onStepStatus, onCurrentStep]);

  // The picture: built once for the deck profile.
  useEffect(() => {
    const at = host.current;
    if (!at) return;
    const { profile } = runner;
    const mounted = mountMirror(at, profile.layout, runner.deckState, {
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

  // The part of the unit this lesson uses, its controls lit, and the lesson's own marks on top.
  useEffect(() => {
    const picture = mirror.current;
    if (!picture) return;
    picture.setView(runner.view());
    picture.setFocus(runner.focus());
    const mounted = mountComboOverlay(picture, runner);
    overlay.current = mounted;
    return () => {
      mounted.destroy();
      overlay.current = null;
    };
  }, [runner, run, deckId]);

  useEffect(() => {
    const plot = canvas.current;
    if (!plot) return;
    const look = readPlotStyle(plot);
    let request = 0;
    let statusKey = "";
    let currentStep = -2;
    let targetsKey = "";

    const frame = () => {
      request = requestAnimationFrame(frame);
      const now = performance.now();
      const beat = runner.tick(now);
      const snap = runner.getSnapshot();
      const picture = mirror.current;
      const playing = snap.run;
      if (!playing) return;

      // Where to put things: before starting, and between two transitions. Otherwise, where the example has them now.
      const wanted = runner.stepTargets(beat);
      const guided = beat !== null && wanted.length === 0 && (snap.mode === "demo" || snap.options.guide);
      const targets = guided ? runner.guideTargets(beat) : wanted;
      const key = JSON.stringify(targets.map((t) => [t.part, t.at, t.within]));
      if (picture) {
        if (key !== targetsKey) {
          targetsKey = key;
          picture.setTargets(targets.map(({ part, at, within }) => ({ part, at, ...(within === undefined ? {} : { within }) })), now);
        }
        // A routine's platters have the lesson's own markers, so they are not lit as well.
        picture.draw((control) => control.cat !== "platter" && (control.held || now - control.lastAt < 350));
      }
      overlay.current?.draw(beat);
      if (playing.kind === "routine") {
        moveCloseUp(runner, zoomExample.current, zoomMine.current, runner.exampleFaderAt(exampleOpenness(playing, beat)), runner.live.crossfader);
      }

      const at = beat === null ? { text: `${playing.bars} bars`, doing: "", step: -1 } : runner.placeAt(beat);
      setText(counter.current, at.text);
      setText(doing.current, at.doing);
      drawComboPlot(plot, look, { run: playing, live: runner.live, summary: snap.summary, mode: snap.mode, beat, cal: snap.cal });

      // Beside each step with a target: ready, not yet (with what to do), or not seen yet.
      const statuses = stepStatuses(playing.steps.length, picture ? wanted : [], picture?.check() ?? []);
      const said = statuses.map((s) => `${s.state}:${s.text}`).join("|");
      if (said !== statusKey) {
        statusKey = said;
        report.current.onStepStatus(statuses);
      }
      if (at.step !== currentStep) {
        currentStep = at.step;
        report.current.onCurrentStep(at.step);
      }
    };
    request = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(request);
  }, [runner]);

  const isRoutine = run.kind === "routine";
  const several = !isRoutine && run.legs.length > 1;

  return (
    <div className={cx("grid min-w-0 items-start gap-4", isRoutine ? "lg:grid-cols-2" : "lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]")}>
      <section aria-label={isRoutine ? "Your deck" : "Your mixer"} className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
        {/* The mixer is tall and narrow; left to fill a phone's width it would be two screens high. */}
        <div ref={host} className={isRoutine ? undefined : "mx-auto max-w-[300px]"} />
        {isRoutine && run.usesFader && <CrossfaderCloseUp host={runner} cal={cal} example={zoomExample} mine={zoomMine} />}
        <ul className="text-ink-subtle mt-2 flex flex-col gap-1 text-label">
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-example)]" thick />
            {isRoutine ? "the example: thick marker with a ring" : "the example: a tick beside each control, moving as the example does"}
          </li>
          <li className="flex items-center gap-1.5">
            <Swatch className="bg-[var(--color-lesson-you)]" />
            {isRoutine ? "your record and crossfader, live" : "your faders and knobs, live"}
          </li>
          {!isRoutine && <li>The tick turns green while your control is on it. Before a take it shows where the control should rest.</li>}
        </ul>
      </section>

      <div className="flex min-w-0 flex-col gap-4">
        <section aria-label="The lesson over its bars" className="border-border-quiet bg-surface rounded-panel min-w-0 border p-3">
          <div className="mb-2 flex min-h-[2.25rem] flex-wrap items-baseline gap-x-3">
            <p ref={counter} role="timer" aria-label="Bar and beat" className="text-ink font-mono text-headline font-semibold tabular-nums" />
            <p ref={doing} className="text-body text-[color:var(--color-lesson-example)]" />
          </div>
          <canvas
            ref={canvas}
            className="block w-full"
            style={{ height: comboPlotHeight(run) }}
            role="img"
            aria-label="The lesson drawn over its bars: the example as one line, your take as another. The numbers are in the scorecard below."
          />
          <ul className="text-ink-subtle mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label">
            <li>{isRoutine ? "Up is the record moving forward. A click falls on every line." : "Up is a fader up, or a knob turned right."}</li>
            {several && <li>The solid line is the channel that goes out first, all the way through. The dashed one is the channel that comes in first.</li>}
            {!isRoutine && !several && <li>Where a row has two lines, the dashed one is the incoming track's.</li>}
            <li className="flex items-center gap-1.5">
              <span aria-hidden="true" className={isRoutine ? "border-ink-muted inline-block w-4 border-t border-dashed" : "bg-ink-muted inline-block h-px w-4"} />
              your take before
            </li>
          </ul>
        </section>
        {children}
      </div>
    </div>
  );
}
