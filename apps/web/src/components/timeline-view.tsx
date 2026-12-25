import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { validateSet } from "@flowgraph/domain";

import { EmptyState, Panel } from "./primitives.js";
import { SetPublishControls } from "./set-versions.js";
import { OverlayMetricSelect } from "./metric-curve.js";
import {
  AddSelectedToSetButton,
  OpenBoothButton,
  TRACK_MIME,
  useSetLaneEditing,
  useSetSlots,
  type Slot,
} from "./set-lane.js";
import { PairBanner } from "./timeline/pair-banner.js";
import { SetChecks } from "./timeline/set-checks.js";
import { GUTTER_WIDTH, TimelineEditor, type MixDraft } from "./timeline/timeline-editor.js";
import { EMPTY_SET } from "./timeline/use-clip-removal.js";
import { useMediums } from "./timeline/use-mediums.js";
import { usePlanSounds } from "./timeline/use-plan-sounds.js";
import { usePairFocus } from "./timeline/use-pair-focus.js";
import type { TrimDraft } from "./timeline/use-trim.js";
import { KEY_REST_MS, useSay } from "./timeline/use-say.js";
import type { TransitionTechnique } from "../lib/graph-api.js";
import { clockText, pairSet, setClock } from "../lib/set-clock.js";
import { cutReason, mixLengthText, stepBars, type MixSpan } from "../lib/timeline-mix.js";
import { outsideSetReason } from "../lib/timeline-pair.js";
import { isOnSpotify, spotifyNote } from "../lib/track-source.js";
import {
  TECHNIQUES,
  barCount,
  techniqueSpec,
  transitionBetween,
  type WorkspaceSet,
  type WorkspaceTransition,
} from "../lib/workspace-data.js";
import { useWorkspace } from "../state/workspace.js";

/**
 * The Timeline view — the set as it plays, against the clock, and the place to
 * work on its mixes.
 *
 * What the main area shows when the view switcher is on Timeline. The bottom
 * panel answers "what follows what"; this answers "what is playing at 34:00",
 * so a clip's position and width come from time, not from its index.
 *
 * Laid out as an audio editor is: a track per deck, the clips overlapping
 * where they are mixed, and the mix itself a block over that overlap whose
 * length and technique are changed by hand. This component resolves what is on
 * the timeline and makes the edits; `timeline/timeline-editor.tsx` draws it
 * and reads the gestures. What a set edit *does* still comes from
 * `set-lane.tsx`, which the bottom panel shares, so both change the set
 * through the same store actions and announce the same words.
 *
 * Main path only. Branches and the alternate-path lane in the reference are
 * deferred, and there is deliberately no stub for them.
 */
export function TimelineView() {
  const set = useWorkspace((state) => state.set);
  const setId = useWorkspace((state) => state.setId);
  const source = useWorkspace((state) => state.source);
  const tracks = useWorkspace((state) => state.tracks);
  const transitions = useWorkspace((state) => state.transitions);
  const selectTransition = useWorkspace((state) => state.selectTransition);
  const createTransition = useWorkspace((state) => state.createTransition);
  const updateTransition = useWorkspace((state) => state.updateTransition);
  const addTrackToSet = useWorkspace((state) => state.addTrackToSet);
  const announce = useWorkspace((state) => state.announce);

  const setSlots = useSetSlots();
  const editing = useSetLaneEditing(setSlots);
  const reorderHintId = useId();
  const lengthHintId = useId();
  const effectHintId = useId();
  const pairId = useId();
  const [draft, setDraft] = useState<MixDraft | null>(null);
  const [trimDraft, setTrimDraft] = useState<TrimDraft | null>(null);

  const setOrder = useMemo(() => setSlots.map((slot) => slot.track.id), [setSlots]);
  const { pair, leave } = usePairFocus(setOrder);
  const hasSet = source !== "live" || setId !== null;
  const setName = hasSet ? set.name : null;

  /* ---------------------------------------------------- what is on it -- */

  /** The pair as a two-track set, so everything below draws it the same way. */
  const asSet = useMemo<WorkspaceSet | null>(
    () => (pair === null ? null : pairSet(set, pair)),
    [pair, set],
  );
  const slots = useMemo<readonly Slot[]>(
    () =>
      asSet === null
        ? setSlots
        : asSet.items.flatMap((item, index) => {
            const track = tracks.find((candidate) => candidate.id === item.trackId);
            return track ? [{ index, itemId: item.id, track }] : [];
          }),
    [asSet, setSlots, tracks],
  );

  /** The transition out of each slot as it is saved, or null where there is none. */
  const saved = useMemo(
    () =>
      slots.map((slot, position) => {
        const next = slots[position + 1];
        if (!next) return null;
        return pair ?? transitionBetween(transitions, slot.track.id, next.track.id);
      }),
    [slots, pair, transitions],
  );

  // While an edge is held, the plan as it would be: every time on the page,
  // the header's total included, answers to the length under the pointer.
  const drafted = draft === null || draft.bars === null ? null : (saved[draft.position] ?? null);
  const draftBars = draft?.bars ?? null;
  const planned = useMemo(() => {
    const withDraft = (tx: WorkspaceTransition) =>
      drafted !== null && tx.id === drafted.id ? { ...tx, bars: draftBars } : tx;
    return {
      links: saved.map((link) => (link === null ? null : withDraft(link))),
      transitions: drafted === null ? transitions : transitions.map(withDraft),
      pair: pair === null ? null : withDraft(pair),
    };
  }, [saved, transitions, pair, drafted, draftBars]);

  // The same for the edge of a clip.
  const trimmedItem = trimDraft?.itemId ?? null;
  const trimmedTo = trimDraft?.points ?? null;
  const plannedSet = useMemo<WorkspaceSet>(
    () =>
      trimmedTo === null
        ? set
        : {
            ...set,
            items: set.items.map((item) =>
              item.id === trimmedItem ? { ...item, ...trimmedTo } : item,
            ),
          },
    [set, trimmedItem, trimmedTo],
  );

  // The set clock the List view and the bottom panel read too, so all three
  // state the same times.
  const setLayout = useMemo(
    () => setClock(plannedSet, tracks, planned.transitions),
    [plannedSet, tracks, planned.transitions],
  );
  const pairLayout = useMemo(
    () =>
      asSet === null || planned.pair === null
        ? null
        : setClock(asSet, tracks, [planned.pair]),
    [asSet, tracks, planned.pair],
  );
  const layout = pairLayout ?? setLayout;

  const mediums = useMediums(slots, pair !== null);
  const cuts = slots.map((slot, position) => {
    const next = slots[position + 1];
    if (!next || !saved[position]) return null;
    return cutReason(
      { title: slot.track.title, medium: mediums[position] ?? null },
      { title: next.track.title, medium: mediums[position + 1] ?? null },
    );
  });

  /**
   * The checks the domain already runs at publish time (§10.5), over the live
   * order — the same entries the API builds, so the header and a published
   * version's validation agree. Nothing here is a new rule.
   */
  const validation = useMemo(
    () =>
      validateSet(
        setSlots.map((slot, position) => {
          const next = setSlots[position + 1];
          const item = set.items[slot.index];
          return {
            trackId: slot.track.id,
            title: slot.track.title,
            bpm: slot.track.bpm,
            keySignature: slot.track.keySignature,
            fileMissing: slot.track.source === "missing",
            hasTransitionToNext:
              next !== undefined &&
              transitionBetween(transitions, slot.track.id, next.track.id) !== null,
            inSeconds: item?.inSeconds ?? null,
            outSeconds: item?.outSeconds ?? null,
          };
        }),
      ),
    [setSlots, set.items, transitions],
  );

  // What Play needs Spotify for, clip by clip. A pair that is not in the set
  // has no plan to read, so its clips say the song is on Spotify and nothing
  // of whether Play will skip it.
  const sounds = usePlanSounds();
  const spotify = useMemo(
    () => slots.map((slot) => spotifyNote(slot.track, sounds.get(slot.itemId) ?? null)),
    [slots, sounds],
  );
  const onSpotify = useMemo(
    () =>
      setSlots.flatMap((slot) => {
        const note = spotifyNote(slot.track, sounds.get(slot.itemId) ?? null);
        return note === null ? [] : [{ title: slot.track.title, note }];
      }),
    [setSlots, sounds],
  );

  // Not a validation issue, so it is counted apart from them: see
  // `StreamingOnlyChip`. The songs on Spotify are counted by name beside it.
  const streamingOnly = useMemo(
    () =>
      setSlots
        .filter((slot) => slot.track.source === "streaming" && !isOnSpotify(slot.track))
        .map((slot) => slot.track.title),
    [setSlots],
  );

  /* ------------------------------------------------------------ edits -- */

  const say = useSay();

  function resize(span: MixSpan, bars: number, sayAfterMs = 0): void {
    const link = saved[span.position];
    const to = slots[span.position + 1];
    if (!link || !to) return;
    updateTransition(link.id, { bars });
    say(
      `${techniqueSpec(link.technique).label} into ${to.track.title}: ${mixLengthText(bars, span.secondsPerBar)}.`,
      sayAfterMs,
    );
  }

  function step(span: MixSpan, direction: -1 | 1, stride: "bar" | "stop"): void {
    const link = saved[span.position];
    if (!link) return;
    const bars = stepBars(link.bars, direction, stride, span.longestBars);
    if (bars !== null) {
      resize(span, bars, KEY_REST_MS);
      return;
    }
    say(
      direction === 1
        ? `${barCount(span.longestBars)} is the longest these two tracks have room for.`
        : "One bar is the shortest a mix can be.",
      KEY_REST_MS,
    );
  }

  function chooseTechnique(position: number, technique: string): boolean {
    const from = slots[position];
    const to = slots[position + 1];
    // The palette and the menu offer only these; a drop is data from outside.
    if (!from || !to || !(technique in TECHNIQUES)) return false;
    const { label } = techniqueSpec(technique);
    const between = `${from.track.title} to ${to.track.title}`;

    const link = saved[position];
    if (!link) {
      const { refused, placed } = createTransition(
        from.track.id,
        to.track.id,
        technique as TransitionTechnique,
      );
      const songs = [from.track, to.track].filter((track) => placed.includes(track.id));
      const onCanvas =
        songs.length === 0
          ? ""
          : ` ${songs.map((track) => track.title).join(" and ")} ${songs.length === 1 ? "is" : "are"} now on the canvas too.`;
      announce(refused ?? `${label} added from ${between}. Its length is not set yet.${onCanvas}`);
      return refused === null;
    }
    if (link.technique === technique) {
      announce(`The mix from ${between} is already ${label}.`);
      return false;
    }
    // The server keeps one transition per pair and technique, and would refuse
    // this one only after it had been drawn.
    const isTaken = transitions.some(
      (tx) =>
        tx.sourceTrackId === link.sourceTrackId &&
        tx.targetTrackId === link.targetTrackId &&
        tx.technique === technique,
    );
    if (isTaken) {
      announce(`There is already a separate ${label} from ${between}, so this one cannot be the same.`);
      return false;
    }
    updateTransition(link.id, { technique });
    announce(`The mix from ${between} is now ${label}.`);
    return false;
  }

  function insert(trackId: string, index: number): void {
    addTrackToSet(trackId, index);
    // With no set to add to, the store has said so, and nothing was added.
    if (!hasSet) return;
    const title = tracks.find((track) => track.id === trackId)?.title ?? "Track";
    announce(`${title} added to the set at position ${index + 1}.`);
  }

  /* ------------------------------------------------------------- pair -- */

  const contentRef = useRef<HTMLDivElement | null>(null);
  const returning = useRef(false);
  const isPair = pair !== null;

  function backToSet(): void {
    returning.current = true;
    leave();
    selectTransition(null);
  }

  useEffect(() => {
    if (isPair || !returning.current) return;
    returning.current = false;
    // The button that was pressed has gone, and focus would go with it. To the
    // first clip on screen, because the set comes back at the stretch it was
    // left at, and focus on another clip would scroll away from it.
    const clips = [
      ...(contentRef.current?.querySelectorAll<HTMLElement>("ol [data-clip-body]") ?? []),
    ];
    const view = clips[0]
      ?.closest('[data-testid="timeline-scroller"]')
      ?.getBoundingClientRect();
    const inSight = clips.find((clip) => {
      const { left, right } = clip.getBoundingClientRect();
      return view !== undefined && right > view.left + GUTTER_WIDTH && left < view.right;
    });
    (inSight ?? clips[0])
      ?.querySelector<HTMLElement>("button")
      ?.focus({ preventScroll: inSight !== undefined });
  }, [isPair]);

  /* ------------------------------------------------------------- draw -- */

  const from = slots[0];
  const to = slots[1];

  return (
    <Panel
      flush
      wrapActions
      className="min-h-0"
      title={
        <span className="flex min-w-0 items-baseline gap-2">
          <span className="truncate">{set.name}</span>
          {setSlots.length > 0 && (
            <span
              data-testid="set-total"
              className="text-ink-subtle shrink-0 text-body font-normal tabular-nums"
            >
              {setSlots.length} track{setSlots.length === 1 ? "" : "s"} ·{" "}
              {clockText(setLayout.totalSeconds, setLayout)}
            </span>
          )}
        </span>
      }
      actions={
        <>
          <OpenBoothButton isDisabled={setSlots.length === 0} />
          {/* Mounted here as well as in the bottom panel, which this view
              hides: the Publish command is registered by these controls, so
              without them the command palette would lose it. */}
          <SetPublishControls />
          <OverlayMetricSelect isDisabled={slots.length === 0} />
          <AddSelectedToSetButton />
        </>
      }
    >
      <div ref={contentRef} className="flex min-h-0 flex-1 flex-col">
        {pair !== null && from && to ? (
          <PairBanner
            id={pairId}
            from={from.track.title}
            to={to.track.title}
            reason={outsideSetReason(pair, setOrder, transitions, setName)}
            setName={setName}
            onLeave={backToSet}
          />
        ) : (
          <SetChecks
            issues={validation.issues}
            onSpotify={onSpotify}
            streamingOnly={streamingOnly}
            cuts={cuts.filter((cut): cut is string => cut !== null)}
            layout={setLayout}
            hasPairs={setSlots.length > 1}
            isEmpty={setSlots.length === 0}
          />
        )}

        {slots.length === 0 ? (
          <EmptySetDrop onDropTrack={(trackId) => insert(trackId, 0)} />
        ) : (
          <>
            <span id={reorderHintId} className="sr-only">
              Left or Right arrow moves where this track comes in by a beat. With Shift, it moves
              where it goes out. Alt+Left or Alt+Right moves the track in the set. Delete takes the
              selected track out of it. S splits the track the cursor is in, and J joins two parts
              of it again. Comma and full stop take the cursor to the hot cue before or after it.
              Shift+F10 opens a menu with all of these, the hot cues and the effects.
            </span>
            <span id={lengthHintId} className="sr-only">
              Left or Right arrow makes the mix one bar shorter or longer. With Shift, it goes to
              the next of 4, 8, 16 and 32 bars.
            </span>
            <span id={effectHintId} className="sr-only">
              Left or Right arrow moves this effect along its song. With Shift, it gets shorter or
              longer. Shift+Enter selects it together with others, which then move, copy and go as
              one. Delete removes it. Shift+F10 opens a menu that copies it, and moves it to another
              song.
            </span>
            <TimelineEditor
              // The set comes back as it was left, not at a zoom that was
              // chosen for two tracks.
              viewKey={
                pair === null
                  ? (setId ?? source)
                  : `pair:${pair.sourceTrackId}:${pair.targetTrackId}`
              }
              slots={slots}
              links={planned.links}
              layout={layout}
              cuts={cuts}
              spotify={spotify}
              total={isPair ? slots.length : set.items.length}
              order={isPair ? null : { move: editing.move, remove: editing.remove, insert }}
              draft={draft}
              onDraft={setDraft}
              trimDraft={trimDraft}
              onTrimDraft={setTrimDraft}
              onResize={(span, bars) => resize(span, bars)}
              onStep={step}
              onChooseTechnique={chooseTechnique}
              describedBy={{
                clip: reorderHintId,
                mix: isPair ? `${lengthHintId} ${pairId}` : lengthHintId,
                effect: effectHintId,
              }}
            />
          </>
        )}
      </div>
    </Panel>
  );
}

/** The set with nothing in it, which takes the first track as a drop. */
function EmptySetDrop({ onDropTrack }: { onDropTrack: (trackId: string) => void }) {
  const [isOver, setIsOver] = useState(false);
  const accepts = (event: DragEvent<HTMLElement>) => event.dataTransfer.types.includes(TRACK_MIME);
  return (
    <div
      // Not a tab stop: the focus comes here from the last song as it goes.
      {...EMPTY_SET}
      role="group"
      aria-label="No tracks in this set"
      tabIndex={-1}
      className="flex min-h-0 flex-1 p-3 -outline-offset-2"
      onDragOver={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setIsOver(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setIsOver(false);
      }}
      onDrop={(event) => {
        setIsOver(false);
        if (!accepts(event)) return;
        event.preventDefault();
        const trackId = event.dataTransfer.getData(TRACK_MIME);
        if (trackId) onDropTrack(trackId);
      }}
    >
      <div
        className={
          isOver
            ? "border-ink rounded-card flex flex-1 border border-dashed"
            : "rounded-card flex flex-1 border border-transparent"
        }
      >
        <EmptyState
          title="No tracks in this set"
          hint="Select a track in the library and add it with the button above, or drag it here."
        />
      </div>
    </div>
  );
}
