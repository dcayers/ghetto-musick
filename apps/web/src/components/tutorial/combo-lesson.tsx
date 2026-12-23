import { useCallback, useState } from "react";
import { Button, Input, Label, ListBox, ListBoxItem, NumberField, Popover, Select, SelectValue } from "react-aria-components";
import { ChevronDown } from "lucide-react";

import type { ChainStep, Recipe, RoutineStep } from "../../lib/tutorial/combo-engine.js";
import { EXAMPLE_RECIPES } from "../../lib/tutorial/combo-lessons.js";
import type { ComboRunner, ComboSnapshot } from "../../lib/tutorial/combo-runner.js";
import type { ComboOptions } from "../../lib/tutorial/combo-takes.js";
import { TEMPOS } from "../../lib/tutorial/lesson-runner.js";
import type { StepStatus } from "../../lib/tutorial/step-status.js";
import { TRANSITION_TEMPOS } from "../../lib/tutorial/transition-runner.js";
import { TRANSITIONS, transitionById } from "../../lib/tutorial/transitions.js";
import { cx } from "../primitives.js";
import { ComboScorecard, ComboTakesTable } from "./combo-results.js";
import { ComboStage } from "./combo-stage.js";
import { CheckList, PRIMARY_BUTTON, QUIET_BUTTON, Segmented, StepNote, TakeButton, TakeGateNote } from "./tutorial-controls.js";

/**
 * One "put it together" lesson: a routine of scratches, two transitions in a
 * row, or a transition at a length and tempo of the player's own. The page
 * is the same for all three; the last one also asks what to make.
 */

type OptionItem = { key: keyof ComboOptions; label: string };
const ROUTINE_OPTIONS: readonly OptionItem[] = [
  { key: "clicks", label: "Clicks" },
  { key: "exampleSound", label: "Sound of the example" },
  { key: "handsSound", label: "Make a scratch sound from my hands during my turn" },
];
const CHAIN_OPTIONS: readonly OptionItem[] = [
  { key: "tracks", label: "Play the two practice tracks in FlowGraph (turn off to blend in your DJ software)" },
  { key: "countInClicks", label: "Clicks in the count-in" },
  { key: "clickThrough", label: "Keep the clicks going all the way through" },
  { key: "guide", label: "Show the example's moves on the mixer during my turn" },
];

/** What is going on, in a sentence. */
function nowWords({ run, mode, audioError, crossfaderSeen }: ComboSnapshot): string {
  if (mode === "idle" || !run) return audioError;
  if (run.kind === "routine") {
    if (mode === "demo") return "Playing the example. The yellow marker is the record and the yellow block is the crossfader.";
    const unseen = run.usesFader && !crossfaderSeen ? " Move the crossfader once before the count-in ends, so FlowGraph can see it." : "";
    return `Your turn: wait for the count-in, then play the parts one after another without stopping.${unseen}`;
  }
  return mode === "demo"
    ? "Playing the example. The yellow marks move the faders and turn the knobs as the example does."
    : "Your turn. After the count-in, follow the yellow marks with your own faders and knobs.";
}

export function ComboLesson({ runner, snapshot }: { runner: ComboRunner; snapshot: ComboSnapshot }) {
  const { profile } = runner;
  const { run, kind, mode, takes, bpm } = snapshot;
  const [stepStatus, setStepStatus] = useState<readonly StepStatus[]>([]);
  const [currentStep, setCurrentStep] = useState(-1);
  const running = mode !== "idle";

  const onStepStatus = useCallback((statuses: readonly StepStatus[]) => setStepStatus(statuses), []);
  const onCurrentStep = useCallback((index: number) => setCurrentStep(index), []);

  // Someone new to a lesson watches first; someone with takes behind them plays.
  const watchFirst = takes.length === 0;
  const tempos = kind === "own" ? [{ bpm, label: "As planned" }] : kind === "routine" ? TEMPOS : TRANSITION_TEMPOS;
  const isRoutine = run?.kind === "routine";
  const first = run?.kind === "chain" && run.legs.length > 1 ? " first" : "";

  return (
    <>
      <div>
        <h1 className="text-ink text-headline font-semibold">{snapshot.name}</h1>
        <p className="text-ink-muted mt-1 max-w-[70ch] text-body">{snapshot.blurb}</p>
        {kind === "own" && <RecipeForm runner={runner} snapshot={snapshot} />}
        {run && <Steps steps={run.steps} status={stepStatus} current={running ? currentStep : -1} />}
        {run?.kind === "chain" && <p className="text-ink-subtle mt-2 max-w-[70ch] text-label">{run.legs[0]?.lesson.note}</p>}
      </div>

      {run && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Segmented
              label={isRoutine ? "Deck" : "Decks"}
              value={snapshot.deckId}
              options={profile.decks.map((deck, index) => {
                const other = profile.decks[(index + 1) % profile.decks.length] ?? deck;
                return { id: deck.id, label: isRoutine ? deck.label : `${deck.label} out${first}, ${other.label} in` };
              })}
              onChange={(id) => runner.setDeck(id)}
              isDisabled={running}
            />
            <Segmented
              label="Tempo"
              value={String(bpm)}
              options={tempos.map((tempo) => ({ id: String(tempo.bpm), label: `${tempo.label} · ${tempo.bpm}` }))}
              onChange={(id) => runner.setBpm(Number(id))}
              isDisabled={running}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button onPress={() => void runner.start("demo")} isDisabled={running} className={watchFirst ? PRIMARY_BUTTON : QUIET_BUTTON}>
                Watch the example
              </Button>
              <TakeButton onPress={() => void runner.start("take")} isDisabled={running} className={watchFirst ? QUIET_BUTTON : PRIMARY_BUTTON} />
              <Button onPress={() => runner.stop()} isDisabled={!running} className={QUIET_BUTTON}>
                Stop
              </Button>
            </div>
          </div>

          <TakeGateNote />

          <p aria-live="polite" className={cx("min-h-[1.4em] text-body", snapshot.audioError && !running ? "text-danger" : "text-ink")}>
            {nowWords(snapshot)}
          </p>

          <ComboStage runner={runner} snapshot={snapshot} run={run} onStepStatus={onStepStatus} onCurrentStep={onCurrentStep}>
            <ComboScorecard snapshot={snapshot} />
            <CheckList
              legend={isRoutine ? "Sound" : "Sound and guide"}
              items={isRoutine ? ROUTINE_OPTIONS : CHAIN_OPTIONS}
              values={snapshot.options}
              onChange={(patch) => runner.setOptions(patch)}
            />
          </ComboStage>

          <ComboTakesTable runner={runner} snapshot={snapshot} />
        </>
      )}
    </>
  );
}

/** The steps, under a heading for each stretch of the lesson where it has more than one. Numbered from 1 under each. */
function Steps({ steps, status, current }: { steps: readonly (RoutineStep | ChainStep)[]; status: readonly StepStatus[]; current: number }) {
  const groups: { title: string; items: { step: RoutineStep | ChainStep; index: number }[] }[] = [];
  steps.forEach((step, index) => {
    const title = "group" in step ? step.group : "";
    const last = groups.at(-1);
    if (last?.title === title) last.items.push({ step, index });
    else groups.push({ title, items: [{ step, index }] });
  });
  return groups.map(({ title, items }) => (
    <div key={title} className="mt-2">
      {title && <h2 className="text-ink mt-3 text-title font-medium">{title}</h2>}
      <ol className="text-ink mt-1 flex max-w-[70ch] list-decimal flex-col gap-1.5 pl-5 text-body">
        {items.map(({ step, index }) => (
          <li
            key={index}
            aria-current={index === current ? "step" : undefined}
            // The step being played carries a rule down its side as well as heavier words.
            className={cx("border-l-2 pl-2", index === current ? "border-[color:var(--color-lesson-example)] font-semibold" : "border-transparent")}
          >
            {step.text} <StepNote status={status[index]} />
          </li>
        ))}
      </ol>
    </div>
  ));
}

/* ----------------------------------------------- the player's own recipe -- */

/** One lesson's technique each, named as the lesson is. */
const CHOICES = [...new Map(TRANSITIONS.map((t) => [t.technique, t.name]))].map(([id, name]) => ({ id, name }));
const FIELD = "border-border bg-surface-raised text-ink focus:border-accent min-h-target rounded-control border px-2 py-1 text-body";

const numberOr = (value: unknown): number => (typeof value === "number" ? value : NaN);

/** What to practise: a technique, how many bars, and the tempo of the tracks. */
function RecipeForm({ runner, snapshot }: { runner: ComboRunner; snapshot: ComboSnapshot }) {
  const { recipe, made, mode } = snapshot;
  const running = mode !== "idle";
  const [draft, setDraft] = useState<Recipe>(recipe);
  // A recipe chosen elsewhere (an example, or the page's address) replaces what was typed.
  const [shown, setShown] = useState(recipe);
  if (shown !== recipe) {
    setShown(recipe);
    setDraft(recipe);
  }
  const change = (patch: Recipe) => setDraft((was) => ({ ...was, ...patch }));
  const example = EXAMPLE_RECIPES.find(({ recipe: r }) => r.technique === recipe.technique && r.bars === recipe.bars && r.bpm === recipe.bpm);
  const elsewhere = made?.elsewhere && transitionById(made.elsewhere.id);

  return (
    <section aria-label="The transition to practise" className="border-border-quiet bg-surface rounded-panel mt-3 flex max-w-[78ch] flex-col gap-3 border p-3">
      <Segmented
        label="Examples"
        value={example?.label ?? null}
        options={EXAMPLE_RECIPES.map(({ label }) => ({ id: label, label }))}
        onChange={(label) => {
          const chosen = EXAMPLE_RECIPES.find((e) => e.label === label);
          if (chosen) runner.pickRecipe(chosen.recipe);
        }}
        isDisabled={running}
      />
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const { technique, bars, bpm } = draft;
          const whole = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? n : null);
          runner.pickRecipe({ technique, bars: whole(bars), bpm: whole(bpm) });
        }}
      >
        <Select
          placeholder="Pick one"
          selectedKey={typeof draft.technique === "string" ? draft.technique : null}
          onSelectionChange={(key) => change({ technique: key })}
          isDisabled={running}
          className="flex flex-col gap-1"
        >
          <Label className="text-ink-subtle text-label">Technique</Label>
          <Button className={cx(FIELD, "hover:border-border-strong flex min-w-36 items-center justify-between gap-2 disabled:opacity-40")}>
            <SelectValue />
            <ChevronDown size={13} aria-hidden="true" className="shrink-0" />
          </Button>
          <Popover className="border-border bg-surface-overlay min-w-[var(--trigger-width)] rounded-md border p-1 shadow-lg">
            <ListBox className="outline-none">
              {CHOICES.map(({ id, name }) => (
                <ListBoxItem
                  key={id}
                  id={id}
                  textValue={name}
                  className="text-ink-muted data-[selected]:text-accent-text hover:bg-surface-raised data-[focused]:bg-surface-raised cursor-pointer rounded px-2 py-1 text-body outline-none"
                >
                  {name}
                </ListBoxItem>
              ))}
            </ListBox>
          </Popover>
        </Select>
        {(
          [
            ["bars", "Bars"],
            ["bpm", "Tempo (BPM)"],
          ] as const
        ).map(([key, label]) => (
          <NumberField key={key} value={numberOr(draft[key])} onChange={(value) => change({ [key]: value })} minValue={1} isDisabled={running} className="flex flex-col gap-1">
            <Label className="text-ink-subtle text-label">{label}</Label>
            <Input className={cx(FIELD, "w-24 font-mono tabular-nums disabled:opacity-40")} />
          </NumberField>
        ))}
        <Button type="submit" isDisabled={running} className={QUIET_BUTTON}>
          Make the lesson
        </Button>
      </form>
      {made && (
        <p aria-live="polite" className={cx("max-w-[70ch] text-body", made.problem ? "text-warn" : "text-ink-muted")}>
          {made.problem ?? made.note}
          {elsewhere && made.elsewhere && (
            <>
              {" "}
              <a href={`#${made.elsewhere.id}?bpm=${made.elsewhere.bpm}`} className="text-accent-text underline">
                Open the {elsewhere.name.toLowerCase()} lesson, {elsewhere.bars} bars at {made.elsewhere.bpm}
              </a>
            </>
          )}
        </p>
      )}
    </section>
  );
}
