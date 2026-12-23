import { useCallback, useEffect, useState } from "react";
import { Button } from "react-aria-components";

import type { CueLesson as Lesson } from "../../lib/tutorial/cue-engine.js";
import { CUE_TEMPOS } from "../../lib/tutorial/cue-runner.js";
import type { CueRunner, CueSnapshot } from "../../lib/tutorial/cue-runner.js";
import type { CueOptions } from "../../lib/tutorial/cue-takes.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { cx } from "../primitives.js";
import { CueScorecard, CueTakesTable } from "./cue-results.js";
import { CueStage } from "./cue-stage.js";
import { CheckList, PRIMARY_BUTTON, QUIET_BUTTON, Segmented, StepNote, TakeButton, TakeGateNote } from "./tutorial-controls.js";

/**
 * One cueing or timing lesson: its steps, the deck and the tempo, the buttons,
 * the picture and the bars, and the takes.
 *
 * "Watch the example" plays the lesson on the picture of the deck. "Your turn"
 * counts in and records which buttons go down and when or, in the tempo
 * lesson, what the slider and the platter do to a track FlowGraph plays. That
 * lesson cannot begin until the slider's place is known, so there "Your turn"
 * may first ask for it to be moved.
 */

type OptionItem = { key: keyof CueOptions; label: string };

/** The switches a lesson has. The lessons' own words name "Play my deck's sound in this page", so that label keeps them. */
function optionsFor(lesson: Lesson): OptionItem[] {
  const clicks: OptionItem[] = [
    { key: "countInClicks", label: "Clicks in the count-in" },
    { key: "clickThrough", label: "Keep clicking through the lesson" },
  ];
  if (lesson.kind === "tempo") {
    return [
      { key: "music", label: "Play both tracks in FlowGraph" },
      ...clicks,
      { key: "see", label: "Show me how the match is going, live" },
      { key: "answer", label: "Show me the answer: where the slider should be" },
    ];
  }
  const guide: OptionItem = { key: "guide", label: "Show the next press on the picture during my turn" };
  if (lesson.controls.includes("deck.loop")) return [{ key: "music", label: "Play the track in FlowGraph (your loop presses loop it)" }, ...clicks, guide];
  return [
    { key: "music", label: "Play the track that is already going" },
    { key: "mine", label: `Play my deck's sound in this page (${lesson.pads ? "each pad has its own note" : "a second track, started by your press"})` },
    ...clicks,
    guide,
  ];
}

const HARDER: readonly OptionItem[] = [{ key: "sameKick", label: "Give both tracks the same kick, as real ones have" }];

/** What is going on, in a sentence. */
function nowWords(runner: CueRunner, { lesson, mode, waiting, deckId, audioError }: CueSnapshot): string {
  const isTempo = lesson.kind === "tempo";
  if (waiting) {
    const label = runner.profile.decks.find((deck) => deck.id === deckId)?.label ?? deckId;
    return `Move the tempo slider of deck ${label} a little, then let go. Your turn starts as soon as FlowGraph sees where it is.`;
  }
  if (mode === "demo") {
    return isTempo
      ? "Playing the example. The yellow mark on the tempo slider moves as the example's hand does."
      : "Playing the example. Each button lights yellow as the example presses it.";
  }
  if (mode === "take") {
    return isTempo
      ? "Your turn. After the count-in your track joins in at the wrong tempo. Bring it into line."
      : "Your turn. After the count-in, press each button as its beat arrives.";
  }
  return audioError;
}

export function CueLesson({ runner, snapshot }: { runner: CueRunner; snapshot: CueSnapshot }) {
  const { profile } = runner;
  const { lesson, mode, waiting, takes, options, audioError } = snapshot;
  const [stepStatus, setStepStatus] = useState<readonly StepStatus[]>([]);
  const [currentStep, setCurrentStep] = useState(-1);
  const busy = mode !== "idle" || waiting;
  const isTempo = lesson.kind === "tempo";

  const onStepStatus = useCallback((statuses: readonly StepStatus[]) => setStepStatus(statuses), []);
  const onCurrentStep = useCallback((index: number) => setCurrentStep(index), []);

  // Leaving the lesson ends it. Above all a turn still waiting for the slider: it must not begin once the page has moved on.
  useEffect(() => () => runner.stop(), [runner]);

  // Someone new to a lesson watches first; someone with takes behind them plays.
  const watchFirst = takes.length === 0;

  return (
    <>
      <div>
        <h1 className="text-ink text-headline font-semibold">{lesson.name}</h1>
        <p className="text-ink-muted mt-1 max-w-[70ch] text-body">{lesson.blurb}</p>
        <ol className="text-ink mt-2 flex max-w-[70ch] list-decimal flex-col gap-1.5 pl-5 text-body">
          {lesson.steps.map((step, index) => {
            const isCurrent = mode !== "idle" && index === currentStep;
            return (
              <li
                key={index}
                aria-current={isCurrent ? "step" : undefined}
                // The step being played carries a rule down its side as well as heavier words.
                className={cx("border-l-2 pl-2", isCurrent ? "border-[color:var(--color-lesson-example)] font-semibold" : "border-transparent")}
              >
                {step.text} <StepNote status={stepStatus[index]} />
              </li>
            );
          })}
        </ol>
        <p className="text-ink-subtle mt-2 max-w-[70ch] text-label">{lesson.note}</p>
        <details className="text-ink-muted mt-2 max-w-[70ch] text-body">
          <summary className="hover:text-ink cursor-pointer">Using this with Serato</summary>
          <p className="mt-1">{lesson.serato}</p>
        </details>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Segmented
          label="Deck"
          value={snapshot.deckId}
          options={profile.decks.map((deck) => ({ id: deck.id, label: deck.label }))}
          onChange={(id) => runner.setDeck(id)}
          isDisabled={busy}
        />
        <Segmented
          label="Tempo"
          value={String(snapshot.bpm)}
          options={CUE_TEMPOS.map((tempo) => ({ id: String(tempo.bpm), label: `${tempo.label} · ${tempo.bpm}` }))}
          onChange={(id) => runner.setBpm(Number(id))}
          isDisabled={busy}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button onPress={() => void runner.start("demo")} isDisabled={busy} className={watchFirst ? PRIMARY_BUTTON : QUIET_BUTTON}>
            Watch the example
          </Button>
          <TakeButton onPress={() => void runner.start("take")} isDisabled={busy} className={watchFirst ? QUIET_BUTTON : PRIMARY_BUTTON} />
          {isTempo && (
            <Button onPress={() => runner.finish()} isDisabled={!snapshot.canFinish} className={snapshot.canFinish ? PRIMARY_BUTTON : QUIET_BUTTON}>
              That's matched
            </Button>
          )}
          <Button onPress={() => runner.stop()} isDisabled={!busy} className={QUIET_BUTTON}>
            Stop
          </Button>
        </div>
      </div>

      <TakeGateNote />

      <p
        aria-live="polite"
        className={cx(
          "min-h-[1.4em]",
          // A turn that waits is easy to take for a button that did nothing, so this is said large.
          waiting ? "text-headline font-semibold text-[color:var(--color-lesson-example)]" : cx("text-body", audioError && !busy ? "text-danger" : "text-ink"),
        )}
      >
        {nowWords(runner, snapshot)}
      </p>

      <CueStage runner={runner} snapshot={snapshot} onStepStatus={onStepStatus} onCurrentStep={onCurrentStep}>
        <CueScorecard snapshot={snapshot} />
        <CheckList legend="Sound and guide" items={optionsFor(lesson)} values={options} onChange={(patch) => runner.setOptions(patch)} />
        {isTempo && (
          // The track is chosen when a run starts, so this cannot change in the middle of one.
          <fieldset disabled={busy} className={cx(busy && "opacity-60")}>
            <CheckList legend="Harder" items={HARDER} values={options} onChange={(patch) => runner.setOptions(patch)} />
          </fieldset>
        )}
      </CueStage>

      <CueTakesTable runner={runner} snapshot={snapshot} />
    </>
  );
}
