import type { BlendAudio, TrackSound } from "./blend-audio.js";
import { defineChain, lessonFromRecipe, recipeFromAddress, recipeToAddress, scoreChain, scoreRoutine, summariseChain, summariseRoutine } from "./combo-engine.js";
import type { ChainResult, Combo, ComboSummary, Recipe, RecipeLesson, RoutineResult } from "./combo-engine.js";
import { EXAMPLE_RECIPES, ROUTINES, SHORTEST, chainById, routineById } from "./combo-lessons.js";
import {
  loadComboOptions,
  loadComboTakes,
  placesOf,
  saveComboOptions,
  saveComboTakes,
  thinRecord,
  withComboTakes,
} from "./combo-takes.js";
import type { ComboOptions, ComboTake, ComboTakeFile } from "./combo-takes.js";
import type { Box, DeckProfile, ResolvedBlend, ResolvedDeck } from "./deck-profile.js";
import { PANEL_CONTROLS, resolveBlend, resolvePanel } from "./deck-profile.js";
import { createDeckState, messageOf, place } from "./deck-state.js";
import type { DeckState } from "./deck-state.js";
import { COUNT_IN, TEMPOS } from "./lesson-runner.js";
import type { DeckStepTarget, RunMode } from "./lesson-runner.js";
import type { ScratchAudio } from "./scratch-audio.js";
import { GUESS_CUT_IN, createTickCounter, isFaderOpen } from "./scratch-engine.js";
import type { FaderCal, FaderSample, PlatterSample } from "./scratch-engine.js";
import { loadCutIns, previousOf, takesOf } from "./takes.js";
import type { StorageLike, TracePoint } from "./takes.js";
import { EQ_CENTRE, laneRole } from "./transition-engine.js";
import type { LaneControl, LaneKey, LaneSample, Side, TransitionControl } from "./transition-engine.js";
import { TRANSITION_TEMPOS, viewFor } from "./transition-runner.js";
import type { GuideTarget } from "./transition-runner.js";
import { TRANSITIONS } from "./transitions.js";

/**
 * Running a "put it together" lesson: the example, the count-in, the take,
 * and what is kept. The same shape as the other lessons' runners: no drawing
 * and no React, every MIDI message handed in, `tick` once a frame.
 *
 * Three kinds of lesson:
 *   routine  scratches one after another (a deck and the crossfader)
 *   chain    two transitions in a row (the mixer), the channels swapping roles
 *   own      one transition at a length and tempo of the player's choosing
 * The last two are both chains to the engine, one with a single transition in
 * it, so there are two ways to play here and not three.
 *
 * Read-only towards the deck: messages come in, nothing goes back.
 */

export type ComboKind = "routine" | "chain" | "own";

/** How far inside the cut-in the example's fader hand rests when open, as in the scratch lessons. */
const REST_INSIDE = 0.12;
/** How near the moving example counts as on it, while it is drawn on the picture. */
const guideWithin = (control: string): number => (control === "fader" ? 0.12 : 0.08);
const SIDES: readonly Side[] = ["out", "in"];
/** Two plain tracks: no lesson here uses an effect or a crossfader throw. */
const SOUND: TrackSound = { effect: null, riff: false, level: 0.8 };
const FIRST_RECIPE: Recipe = EXAMPLE_RECIPES[0]?.recipe ?? { technique: "blend", bars: 16, bpm: 124 };

export interface ComboSnapshot {
  readonly kind: ComboKind;
  /** The routine or chain on show; null while a recipe cannot be made into one. */
  readonly run: Combo | null;
  readonly name: string;
  readonly blurb: string;
  /** Where this lesson is in the page's address, after the `#`. */
  readonly address: string;
  /** What the player's own transition was made from. */
  readonly recipe: Recipe;
  /** What came of it, in words: the lesson, or why there is none and where to go instead. */
  readonly made: RecipeLesson | null;
  /** The deck being scratched, or the one whose track goes out first. */
  readonly deckId: string;
  readonly bpm: number;
  readonly mode: RunMode;
  /** This lesson's saved takes on this deck profile, oldest first. */
  readonly takes: readonly ComboTake[];
  readonly shownId: number | null;
  /** The scored take on show; set without `shownId` for a take in which nothing came through, which is not kept. */
  readonly summary: ComboSummary | null;
  readonly takesNote: string;
  readonly audioError: string;
  readonly options: ComboOptions;
  /** Where the chosen deck's sound starts on the crossfader. */
  readonly cal: FaderCal;
  /** The crossfader has moved in this visit, so a take can start from where it is. */
  readonly crossfaderSeen: boolean;
}

/** The take on show or being played. Mutated in place; read it every frame. */
export interface ComboLive {
  record: PlatterSample[];
  fader: FaderSample[];
  /** The cut-in the take on show was judged with. */
  cal: FaderCal | null;
  lanes: Partial<Record<LaneKey, LaneSample[]>>;
  /** The take before it at the same tempo, to draw faintly. */
  compare: ComboTake | null;
  /** The crossfader, 0 to 1 along its scale, once it has moved. */
  crossfader: number | null;
}

/** Where a beat is in the lesson. */
export interface ComboPlace {
  readonly text: string;
  /** What to do now, or what is coming. */
  readonly doing: string;
  /** The step being played, or -1. */
  readonly step: number;
}

export interface ComboRunner {
  readonly profile: DeckProfile;
  readonly deckState: DeckState;
  readonly live: ComboLive;
  /** The chosen deck. */
  readonly resolved: ResolvedDeck;
  readonly blend: ResolvedBlend;
  getSnapshot(): ComboSnapshot;
  subscribe(listener: () => void): () => void;
  /** Open a lesson by its address: a routine's or a chain's id, or "own" with a recipe after it. */
  pickLesson(address: string): void;
  /** Make a lesson from a transition the player describes, and open it. */
  pickRecipe(recipe: Recipe): void;
  setDeck(id: string): void;
  setBpm(bpm: number): void;
  setOptions(patch: Partial<ComboOptions>): void;
  start(mode: "demo" | "take"): Promise<void>;
  stop(): void;
  showTake(id: number): void;
  forgetTakes(): void;
  onMidi(data: ArrayLike<number>, timeStamp: number): void;
  /** Once a frame. Returns the beat being heard now, or null while idle. */
  tick(perfNow: number): number | null;
  beatAt(perfMs: number): number | null;
  /** The bar and beat, what is next, and which step it is. */
  placeAt(beat: number): ComboPlace;
  /** The steps' targets that apply now: the setup ones while idle, the ones for getting ready while in between. */
  stepTargets(beat: number | null): DeckStepTarget[];
  /** In a transition, where the example has each control at a beat. */
  guideTargets(beat: number): GuideTarget[];
  /** The part of the unit this lesson shows, and the parts it is about. */
  view(): Box;
  focus(): Set<string>;
  /** Which side each channel is on at a beat: the transition being played, or the one coming up. */
  rolesAt(beat: number | null): { readonly side: Side; readonly part: string; readonly words: string }[];
  recordDegrees(): number;
  exampleFaderAt(openness: number): number;
  cutInPlace(): number;
  drawn(part: string, value: number): number;
  summaryOf(take: ComboTake): ComboSummary | null;
  dispose(): void;
}

export interface ComboRunnerOptions {
  readonly profile: DeckProfile;
  readonly storage: StorageLike | null;
  /** Each makes its sound engine on first use. A press must have happened first, or the browser keeps it silent. */
  readonly createScratchAudio: () => Promise<ScratchAudio>;
  readonly createBlendAudio: () => Promise<BlendAudio>;
  /** The lesson to open on, by its address. */
  readonly lessonId?: string;
  readonly now?: () => number;
  readonly today?: () => Date;
}

const LANE_WORDS: Readonly<Record<LaneControl, string>> = { fader: "fader", low: "bass EQ", mid: "mid EQ", high: "high EQ", filter: "filter" };
const laneName = (own: LaneKey): string => {
  const [side, control] = own.split(".") as [Side, LaneControl];
  return `${side === "out" ? "outgoing" : "incoming"} ${LANE_WORDS[control]}`;
};

/** The beat of the count-in as it is counted aloud: 1, 2, 3, 4. */
export const countIn = (beat: number): number => Math.max(1, Math.floor(beat) + COUNT_IN + 1);

export const summariseCombo = (result: RoutineResult | ChainResult, run: Combo): ComboSummary | null => {
  if (run.kind === "routine") return "parts" in result ? summariseRoutine(result, run) : null;
  return "legs" in result ? summariseChain(result, run) : null;
};

const isOwn = (address: string): boolean => address === "own" || address.startsWith("own?");
/** Whether a page address is one of these lessons. */
export const isComboAddress = (address: string): boolean => isOwn(address) || routineById(address) !== null || chainById(address) !== null;

/** Makes a sound engine once, when it is first wanted. */
function lazily<T extends { resume(): Promise<void>; close(): void }>(make: () => Promise<T>) {
  let engine: T | null = null;
  let starting: Promise<T> | null = null;
  let closed = false;
  return {
    get current(): T | null {
      return engine;
    },
    async ready(): Promise<T> {
      if (engine) {
        await engine.resume();
        return engine;
      }
      starting ??= make();
      try {
        const made = await starting;
        if (closed) made.close();
        else engine = made;
        return made;
      } finally {
        starting = null;
      }
    },
    close() {
      closed = true;
      engine?.close();
      engine = null;
    },
  };
}

export function createComboRunner({
  profile,
  storage,
  createScratchAudio,
  createBlendAudio,
  lessonId,
  now = () => performance.now(),
  today = () => new Date(),
}: ComboRunnerOptions): ComboRunner {
  const firstRun = ROUTINES[0];
  const firstDeck = profile.decks[0];
  if (!firstRun || !firstDeck) throw new Error(`${profile.name} has no deck to play a lesson on.`);

  const deckState = createDeckState(profile.map);
  const decks = profile.decks.map((deck) => ({ blend: resolveBlend(profile, deck.id), counter: createTickCounter() }));
  const flipped = new Set(profile.flipped ?? []);

  let kind: ComboKind = "routine";
  let run: Combo | null = firstRun;
  let recipe = FIRST_RECIPE;
  let made: RecipeLesson | null = null;
  let deck = decks[0] ?? { blend: resolveBlend(profile, firstDeck.id), counter: createTickCounter() };
  let bpm = TEMPOS[0]?.bpm ?? 60;
  let mode: RunMode = "idle";
  let beatSec = 60 / bpm;
  /** Audio-clock time of beat 0. */
  let startCtx = 0;
  let nextClick = 0;
  /** The example's fader cuts are scheduled on the audio clock up to this stretch. */
  let nextStretch = 0;
  /** Platter position that counts as where the record started. */
  let zeroTicks = 0;
  let result: RoutineResult | ChainResult | null = null;
  let shownId: number | null = null;
  let audioError = "";
  let starting = false;
  let disposed = false;

  const scratch = lazily(createScratchAudio);
  const mixer = lazily(createBlendAudio);
  /** The clock of the lesson being played. */
  let engine: ScratchAudio | BlendAudio | null = null;

  const loaded = loadComboTakes(storage);
  let takeFile: ComboTakeFile = loaded.file;
  let takesNote = loaded.note;
  // The hands' sound always starts off, as it does in the scratch lessons.
  let options: ComboOptions = { ...loadComboOptions(storage), handsSound: false };

  const live: ComboLive = { record: [], fader: [], cal: null, lanes: {}, compare: null, crossfader: null };

  const listeners = new Set<() => void>();
  let snapshot: ComboSnapshot | null = null;
  const emit = () => {
    snapshot = null;
    for (const listener of listeners) listener();
  };

  /* -------------------------------------------------------- the controls -- */

  const laneAddress = (key: LaneKey) => {
    const { side, role } = laneRole(key);
    return deck.blend[side][role];
  };
  const partOf = (control: TransitionControl): string => {
    const panel = PANEL_CONTROLS.find((name) => name === control);
    return panel ? resolvePanel(profile, panel).part : laneAddress(control as LaneKey).part;
  };
  const livePlace = (key: LaneKey): number | null => {
    const control = deckState.byId.get(laneAddress(key).controlId);
    return control ? place(control) : null;
  };

  // Where the sound starts is shown to FlowGraph in the scratch lessons. Read afresh whenever a lesson opens or starts.
  let cutIns = loadCutIns(storage)[profile.id] ?? {};
  const cal = (): FaderCal => cutIns[deck.blend.out.deck.id] ?? { closedEnd: deck.blend.out.deck.silentEnd, cutIn: GUESS_CUT_IN, guess: true };
  const cutInPlace = (): number => {
    const c = cal();
    return c.closedEnd === 1 ? 1 - c.cutIn : c.cutIn;
  };
  const exampleFaderAt = (openness: number): number => {
    const c = cal();
    const open = c.closedEnd === 1 ? cutInPlace() - REST_INSIDE : cutInPlace() + REST_INSIDE;
    return c.closedEnd + (open - c.closedEnd) * openness;
  };
  const deckHeard = (): boolean => live.crossfader === null || isFaderOpen(live.crossfader, cal());

  /* ------------------------------------------------------------ the takes -- */

  const takesKey = () => (run ? `${kind}:${run.id}` : "");
  const lessonTakes = () => takesOf(takeFile, profile.id, takesKey());

  const clearShown = () => {
    live.record = [];
    live.fader = [];
    live.cal = null;
    live.lanes = {};
    live.compare = null;
    result = null;
    shownId = null;
  };

  const readings = (points: readonly TracePoint[]): LaneSample[] => points.map(([beat, value]) => ({ beat, value }));

  const show = (take: ComboTake) => {
    clearShown();
    shownId = take.id;
    result = take.result;
    live.compare = previousOf(lessonTakes(), take);
    if (take.kind === "routine") {
      live.record = take.trace.map(([beat, deg]) => ({ beat, deg }));
      live.fader = readings(take.faderTrace);
      live.cal = take.cal;
    } else {
      live.lanes = Object.fromEntries(Object.entries(take.lanes).map(([key, points]) => [key, readings(points)]));
    }
  };

  /** Put a lesson on show, with its last take. */
  const open = (nextKind: ComboKind, nextRun: Combo | null, nextBpm: number) => {
    kind = nextKind;
    run = nextRun;
    bpm = nextBpm;
    cutIns = loadCutIns(storage)[profile.id] ?? {};
    clearShown();
    const latest = lessonTakes().at(-1);
    if (latest) show(latest);
    emit();
  };

  const pickLesson = (id: string) => {
    if (mode !== "idle" || starting) return;
    if (isOwn(id)) return pickRecipe(id.includes("?") ? recipeFromAddress(id.slice(id.indexOf("?") + 1)) : recipe);
    const routine = routineById(id);
    const next = routine ?? chainById(id);
    if (!next) return;
    made = null;
    const tempos = routine ? TEMPOS : TRANSITION_TEMPOS;
    // A tempo is kept from one lesson to the next of its kind.
    open(routine ? "routine" : "chain", next, tempos.some((t) => t.bpm === bpm) ? bpm : (tempos[0]?.bpm ?? 100));
  };

  function pickRecipe(next: Recipe): void {
    if (mode !== "idle" || starting) return;
    recipe = next;
    made = lessonFromRecipe(next, TRANSITIONS, SHORTEST);
    const { lesson } = made;
    const tempo = made.bpm ?? bpm;
    const chain = lesson ? defineChain({ id: lesson.id, name: `${lesson.name}, ${lesson.bars} bars at ${tempo}`, blurb: lesson.blurb, legs: [lesson] }) : null;
    open("own", chain, tempo);
  }

  /* ------------------------------------------------------------ the clock -- */

  const beatHeardAt = (perfMs: number): number => (engine ? (engine.heardTime(perfMs) - startCtx) / beatSec : 0);

  const clickWanted = (beat: number): boolean => {
    if (!run || beat >= run.beats) return false;
    if (run.kind === "routine") return options.clicks;
    return beat < 0 ? options.countInClicks : options.clickThrough;
  };

  /** The example's scratches, its fader cuts scheduled a little ahead so they land where the lesson puts them. */
  const playExample = (audio: ScratchAudio, routine: Combo) => {
    if (routine.kind !== "routine") return;
    const events: (readonly [number, 0 | 1])[] = [];
    for (let next = routine.faderStretches[nextStretch]; next && startCtx + next[0] * beatSec < audio.currentTime + 0.3; next = routine.faderStretches[nextStretch]) {
      events.push([startCtx + next[0] * beatSec, 1], [startCtx + next[1] * beatSec, 0]);
      nextStretch++;
    }
    audio.scheduleGate(events);
    const beat = (audio.currentTime - startCtx) / beatSec;
    const playing = options.exampleSound && beat >= 0 && beat < routine.beats;
    audio.setRecord(routine.position(beat), playing ? routine.velocity(beat) / beatSec : 0, playing ? 1 : 0);
  };

  /** Set the page's mixer to the example, or in a take to the real one. */
  const mixTo = (audio: BlendAudio, chain: Combo) => {
    if (chain.kind !== "chain") return;
    const beat = Math.max(0, (audio.currentTime - startCtx) / beatSec);
    audio.setTracksOn(options.tracks);
    // A track belongs to a channel, not to a role: the one that came in is the one that goes out next.
    for (const side of SIDES) {
      const placeOf = (control: LaneControl): number => {
        const key: LaneKey = `${side}.${control}`;
        const used = chain.laneKeys.includes(key);
        if (mode === "demo") return used ? chain.at(key, beat) : EQ_CENTRE;
        return livePlace(key) ?? (used ? chain.startAt(key) : EQ_CENTRE);
      };
      audio.mix(side, { fader: placeOf("fader"), low: placeOf("low"), high: placeOf("high"), filter: placeOf("filter") });
    }
  };

  /* ----------------------------------------------------- running a lesson -- */

  const stop = () => {
    mode = "idle";
    engine = null;
    mixer.current?.stopTracks();
    scratch.current?.setRecord(0, 0, 0);
    scratch.current?.setGate(true);
    emit();
  };

  const finishTake = () => {
    if (!run) return stop();
    const at = today();
    const head = { id: at.getTime(), at: at.toISOString(), lesson: run.id, deck: deck.blend.out.deck.id, bpm };
    let take: ComboTake;
    let came: boolean;
    if (run.kind === "routine") {
      const judged = live.cal ?? cal();
      const scored = scoreRoutine(live.record, run, beatSec * 1000, { samples: live.fader, cal: judged });
      came = scored.played;
      take = { ...head, kind: "routine", result: scored, cal: judged, trace: thinRecord(live.record), faderTrace: placesOf(live.fader) };
    } else {
      const scored = scoreChain(live.lanes, run, bpm);
      came = scored.legs.some((leg) => leg.moves.some((m) => m.touched));
      take = { ...head, kind: "chain", result: scored, lanes: Object.fromEntries(Object.entries(live.lanes).map(([key, samples]) => [key, placesOf(samples)])) };
    }
    result = take.result;
    // A take in which nothing came through is shown, and not kept.
    if (came) {
      takeFile = withComboTakes(takeFile, profile.id, takesKey(), [...lessonTakes(), take]);
      takesNote = saveComboTakes(storage, takeFile);
      shownId = take.id;
    }
    stop();
  };

  const onPlatter = (ticks: number, stamp: number) => {
    if (mode !== "take" || run?.kind !== "routine") return;
    const beat = beatHeardAt(stamp);
    // Until the count-in ends, wherever the record rests is the starting point.
    if (beat < -0.1) zeroTicks = ticks;
    const deg = (ticks - zeroTicks) / deck.blend.out.ticksPerDegree;
    if (beat >= -0.1 && beat <= run.beats + 0.3) live.record.push({ beat, deg });
    if (options.handsSound) scratch.current?.setRecord(deg, 0, 1);
  };

  const summaryOf = (take: ComboTake): ComboSummary | null => (run ? summariseCombo(take.result, run) : null);

  /* ------------------------------------------------------ where a beat is -- */

  const placeAt = (beat: number): ComboPlace => {
    if (!run) return { text: "", doing: "", step: -1 };
    if (beat < 0) return { text: `Count-in ${countIn(beat)}`, doing: run.kind === "routine" ? `first: ${run.partAt(0).name.toLowerCase()}` : "", step: -1 };
    if (beat >= run.beats) return { text: "Done", doing: "", step: -1 };
    const bar = (b: number) => Math.floor(b / 4) + 1;
    const count = (b: number) => `beat ${Math.floor(b % 4) + 1}`;
    if (run.kind === "routine") {
      const part = run.partAt(beat);
      const next = run.parts[part.index + 1]?.name.toLowerCase();
      const left = Math.ceil(part.end - beat);
      return {
        text: `Bar ${bar(beat)} of ${run.bars} · ${count(beat)}`,
        doing: `${part.name}${next ? (left <= 4 ? ` · ${next} in ${left}` : ` · then ${next}`) : ""}`,
        step: run.steps.findIndex((s) => s.part === part.index),
      };
    }
    const step = run.steps.findLastIndex((s) => s.during && beat >= s.during[0] - (s.lead ?? 0) && beat < s.during[1] + (s.lead ? 1 : 0));
    const at = run.whereAt(beat);
    if (at.gap) {
      const { resets } = at.gap;
      const left = Math.ceil((at.gap.to - beat) / 4);
      // In the example, the one it is turning. In a take, whatever is still to do.
      const todo =
        mode === "demo"
          ? resets.filter((r) => beat >= r.during[0] - 1 && beat <= r.during[1] + 1)
          : resets.filter((r) => {
              const v = livePlace(r.lane);
              return v === null || Math.abs(v - r.at) > r.within;
            });
      let doing = mode === "demo" ? "" : "ready";
      if (!resets.length) doing = "nothing to turn back";
      else if (todo.length) doing = `get ready: ${todo.map((r) => laneName(r.own)).join(", ")}`;
      return { text: `In between · ${left} bar${left === 1 ? "" : "s"} to go · ${count(at.beat)}`, doing, step };
    }
    const { leg } = at;
    const moving = leg.lesson.moves.filter((m) => at.beat >= m.from - 1 && at.beat <= m.to + 0.5).map((m) => m.label.toLowerCase());
    const which = run.legs.length > 1 ? `${leg.index ? "Second" : "First"} · ` : "";
    return { text: `${which}Bar ${bar(at.beat)} of ${leg.lesson.bars} · ${count(at.beat)}`, doing: moving.length ? `now: ${[...new Set(moving)].join(", ")}` : "", step };
  };

  /* --------------------------------------------------------------- opened -- */

  if (lessonId && isComboAddress(lessonId)) pickLesson(lessonId);
  else open(kind, run, bpm);

  return {
    profile,
    deckState,
    live,
    get resolved() {
      return deck.blend.out;
    },
    get blend() {
      return deck.blend;
    },

    getSnapshot() {
      snapshot ??= {
        kind,
        run,
        name: run?.name ?? "From your own set",
        blurb: run?.blurb ?? "Practise a transition at the length and tempo you planned it.",
        address: kind === "own" || !run ? `own?${recipeToAddress(recipe)}` : run.id,
        recipe,
        made,
        deckId: deck.blend.out.deck.id,
        bpm,
        mode,
        takes: lessonTakes(),
        shownId,
        summary: result && run ? summariseCombo(result, run) : null,
        takesNote,
        audioError,
        options,
        cal: cal(),
        crossfaderSeen: live.crossfader !== null,
      };
      return snapshot;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    pickLesson,
    pickRecipe,

    setDeck(id) {
      const next = decks.find((d) => d.blend.out.deck.id === id);
      if (!next || next === deck || mode !== "idle") return;
      deck = next;
      zeroTicks = deck.counter.position;
      emit();
    },

    setBpm(next) {
      // The player's own transition has the tempo it was planned at.
      const tempos = kind === "routine" ? TEMPOS : kind === "chain" ? TRANSITION_TEMPOS : [];
      if (mode !== "idle" || !tempos.some((t) => t.bpm === next)) return;
      bpm = next;
      emit();
    },

    setOptions(patch) {
      options = { ...options, ...patch };
      saveComboOptions(storage, options);
      if (patch.handsSound === false && mode === "take") scratch.current?.setRecord(0, 0, 0);
      emit();
    },

    async start(next) {
      if (mode !== "idle" || !run || starting) return;
      starting = true;
      const chosen = run;
      let audio: ScratchAudio | BlendAudio;
      try {
        audio = chosen.kind === "routine" ? await scratch.ready() : await mixer.ready();
      } catch (cause) {
        audioError = `Could not start the sound, and a lesson keeps time by it: ${cause instanceof Error ? cause.message : String(cause)}`;
        emit();
        return;
      } finally {
        starting = false;
      }
      if (disposed) return;
      audioError = "";
      mode = next;
      engine = audio;
      cutIns = loadCutIns(storage)[profile.id] ?? {};
      beatSec = 60 / bpm;
      startCtx = audio.currentTime + 0.2 + COUNT_IN * beatSec;
      nextClick = -COUNT_IN;
      nextStretch = 0;
      zeroTicks = deck.counter.position;
      if (next === "take") {
        // Keep the last take at this tempo on the graph, faintly, to play against.
        const before = lessonTakes().findLast((t) => t.bpm === bpm) ?? null;
        clearShown();
        live.compare = before;
        // A control only reports when it moves, so each starts from where it was last seen.
        if (chosen.kind === "routine") {
          live.cal = cal();
          if (live.crossfader !== null) live.fader.push({ beat: -COUNT_IN, value: live.crossfader });
        } else {
          for (const key of chosen.laneKeys) {
            const at = livePlace(key);
            live.lanes[key] = at === null ? [] : [{ beat: -COUNT_IN, value: at, seed: true }];
          }
        }
      }
      if (chosen.kind === "routine") scratch.current?.setGate(next === "demo" ? chosen.faderOpen(-1) : deckHeard());
      else {
        mixer.current?.setTracksOn(options.tracks);
        mixer.current?.startTracks(startCtx - COUNT_IN * beatSec, bpm, SOUND);
        mixer.current?.mixShared({ crossfader: 0.5, cutIn: { out: GUESS_CUT_IN, in: GUESS_CUT_IN }, depth: 0 });
      }
      emit();
    },

    stop() {
      if (mode !== "idle") stop();
    },

    showTake(id) {
      const take = lessonTakes().find((t) => t.id === id);
      if (!take || mode !== "idle") return;
      show(take);
      emit();
    },

    forgetTakes() {
      if (mode !== "idle" || !run) return;
      takeFile = withComboTakes(takeFile, profile.id, takesKey(), []);
      takesNote = saveComboTakes(storage, takeFile);
      clearShown();
      emit();
    },

    onMidi(data, timeStamp) {
      const message = messageOf(data);
      const owners = deckState.handle(message, now());
      if (message.type !== "cc" || !owners) return;
      for (const d of decks) {
        const { platter } = d.blend.out;
        if (message.channel === platter.channel && message.number === platter.number) {
          const ticks = d.counter.push(message.value);
          if (d === deck) onPlatter(ticks, timeStamp);
          return;
        }
      }
      const crossfader = owners.find((c) => c.id === deck.blend.out.crossfader.controlId);
      const across = crossfader ? place(crossfader) : null;
      if (across !== null) {
        const first = live.crossfader === null;
        live.crossfader = across;
        if (first) emit();
      }
      if (mode !== "take" || !run) return;
      const beat = beatHeardAt(timeStamp);
      if (beat > run.beats + 0.3) return;
      if (run.kind === "routine") {
        if (across === null) return;
        live.fader.push({ beat, value: across });
        scratch.current?.setGate(!run.usesFader || deckHeard());
        return;
      }
      for (const key of run.laneKeys) {
        const { controlId } = laneAddress(key);
        const control = owners.find((c) => c.id === controlId);
        const value = control ? place(control) : null;
        if (value !== null) (live.lanes[key] ??= []).push({ beat, value });
      }
    },

    tick(perfNow) {
      if (mode === "idle" || !engine || !run) return null;
      const beat = beatHeardAt(perfNow);
      while (startCtx + nextClick * beatSec < engine.currentTime + 0.15) {
        if (clickWanted(nextClick)) engine.click(startCtx + nextClick * beatSec, ((nextClick % 4) + 4) % 4 === 0);
        nextClick++;
      }
      if (run.kind === "chain") {
        if (mixer.current) mixTo(mixer.current, run);
      } else if (mode === "demo" && scratch.current) playExample(scratch.current, run);
      if (mode === "demo" && beat > run.beats + 0.7) {
        stop();
        return null;
      }
      if (mode === "take" && beat > run.beats + 0.35) {
        finishTake();
        return null;
      }
      return beat;
    },

    beatAt: (perfMs) => (mode === "idle" || !engine ? null : beatHeardAt(perfMs)),
    placeAt,

    stepTargets(beat) {
      const out: DeckStepTarget[] = [];
      if (run?.kind === "routine") {
        if (mode !== "idle") return out;
        const c = cal();
        run.steps.forEach((step, index) => {
          for (const t of step.targets ?? []) {
            // "faderRest": open, just inside where the sound starts; "faderShut": anywhere in the silent stretch.
            const at = t.at === "faderRest" ? exampleFaderAt(1) : t.at === "faderShut" ? c.closedEnd : t.at;
            const within = t.at === "faderShut" ? c.cutIn * 0.99 : t.within;
            out.push({ index, part: deck.blend.out.partOf(t.role), at, hint: t.hint, ...(within === undefined ? {} : { within }) });
          }
        });
      } else if (run) {
        const gap = mode === "take" && beat !== null && beat >= 0 ? run.whereAt(beat).gap : undefined;
        run.steps.forEach((step, index) => {
          if (mode === "idle" ? step.during : !gap || step.gap !== gap.index) return;
          for (const t of step.targets ?? []) if ("at" in t) out.push({ index, part: partOf(t.control), at: t.at, within: t.within, hint: t.hint });
        });
      }
      return out;
    },

    guideTargets(beat) {
      if (run?.kind !== "chain") return [];
      const { at, beats } = run;
      const b = Math.min(beats, Math.max(0, beat));
      return run.laneKeys.map((key) => ({ part: laneAddress(key).part, at: at(key, b), within: guideWithin(laneRole(key).control) }));
    },

    view() {
      if (run?.kind !== "chain") return deck.blend.out.deck.view;
      return viewFor(profile, [...run.laneKeys, ...run.steps.flatMap((s) => (s.targets ?? []).map((t) => t.control))].map(partOf));
    },

    focus() {
      const { partOf: roleOf } = deck.blend.out;
      if (run?.kind !== "chain") return new Set([roleOf("platter"), roleOf("crossfader"), roleOf("channelFader")]);
      return new Set([...run.laneKeys.map(partOf), roleOf("crossfader")]);
    },

    rolesAt(beat) {
      if (run?.kind !== "chain") return [];
      const at = run.whereAt(Math.min(run.beats - 0.01, Math.max(0, beat ?? 0)));
      const leg = at.leg ?? at.gap.next;
      return SIDES.map((lane) => {
        const side: Side = leg.key(`${lane}.fader`).startsWith("out.") ? "out" : "in";
        const words = at.gap ? (side === "out" ? "OUT NEXT" : "IN NEXT") : side === "out" ? "GOING OUT" : "COMING IN";
        return { side, part: deck.blend[lane].channelFader.part, words };
      });
    },

    recordDegrees: () => (deck.counter.position - zeroTicks) / deck.blend.out.ticksPerDegree,
    exampleFaderAt,
    cutInPlace,
    drawn: (part, value) => (flipped.has(part) ? 1 - value : value),
    summaryOf,

    dispose() {
      disposed = true;
      mode = "idle";
      listeners.clear();
      scratch.close();
      mixer.close();
    },
  };
}
