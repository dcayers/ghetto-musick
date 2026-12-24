import { useEffect, useRef, useState, type JSX } from "react";
import {
  Button,
  Input,
  ListBox,
  ListBoxItem,
  NumberField,
  Popover,
  Select,
  SelectValue,
  TextField,
} from "react-aria-components";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  Clock,
  Pencil,
  Share2,
  Trash2,
} from "lucide-react";
import {
  harmonicRelation,
  harmonicScore,
  parseKey,
  type HarmonicRelation,
} from "@flowgraph/domain";
import {
  Artwork,
  Bpm,
  CamelotKey,
  EmptyState,
  EnergyDots,
  TechniqueMark,
  Truncate,
  cx,
} from "../primitives.js";
import { CueStatusPill, Field, Pill, Section } from "../ui.js";
import {
  TECHNIQUES,
  TECHNIQUE_FAMILY_LABEL,
  bpmDelta,
  formatDuration,
  resolveCue,
  techniqueSpec,
  type WorkspaceTrack,
  type WorkspaceTransition,
  type CueBinding,
} from "../../lib/workspace-data.js";
import { secondsPerBar } from "../../lib/timeline-layout.js";
import { useRemovalQuestion } from "../../state/removal-question.js";
import { useTrackById, useWorkspace } from "../../state/workspace.js";
import { editInTimeline, showInGraph } from "../graph/timeline-link.js";
import { HEADER_BUTTON, HearMix } from "./hear-mix.js";

/**
 * Transition inspector — §10.
 *
 * An edge is its own subject, so selecting one replaces the track inspector
 * rather than extending it. Everything here answers one question: is this mix
 * going to work, and if not, which of the four things that can be wrong is
 * wrong. The header therefore leads with the pair, not with the technique.
 */

/** Camelot relations in prose. The wheel notation is for the key chips. */
const RELATION_LABEL: Readonly<Record<HarmonicRelation, string>> = {
  identical: "Same key",
  adjacent: "Adjacent",
  relative: "Relative",
  diagonal: "Diagonal",
  "energy-boost": "Energy boost",
  distant: "Distant",
};

const RELATION_TONE: Readonly<Record<HarmonicRelation, "ok" | "warn" | "danger">> = {
  identical: "ok",
  adjacent: "ok",
  relative: "ok",
  diagonal: "warn",
  "energy-boost": "warn",
  distant: "danger",
};

const MIN_BARS = 1;
const MAX_BARS = 128;
/**
 * React Aria renders `NaN` as an empty number field.
 *
 * An unset bar length has to look unset. Seeding the control with a
 * plausible 16 made the row read "16 bars" for a transition the API stores
 * no length for at all — the same invented-metadata problem the track
 * fields avoid, just in an input instead of a cell.
 */
const NO_BARS = Number.NaN;

/**
 * Score → text colour.
 *
 * Decoration: the percentage sitting next to it is what carries the meaning,
 * which is what §17 requires of anything colour-coded.
 */
function scoreTone(value: number): string {
  if (value >= 0.8) return "text-ok";
  if (value >= 0.6) return "text-warn";
  return "text-danger";
}

export function TransitionInspector({ transition }: { transition: WorkspaceTransition }): JSX.Element {
  const from = useTrackById(transition.sourceTrackId);
  const to = useTrackById(transition.targetTrackId);

  if (from === null || to === null) {
    return (
      <EmptyState
        icon={<AlertTriangle size={22} aria-hidden="true" />}
        title="This transition points at a track that is no longer in the library"
        hint="Remove it from the graph, or restore the missing track and reselect the edge."
      />
    );
  }

  // Keyed by id: the notes draft and the remove confirmation are local state
  // seeded from the transition, and neither may survive a jump to a different
  // edge. Remounting beats syncing two pieces of state in an effect.
  return <TransitionBody key={transition.id} transition={transition} from={from} to={to} />;
}

/* ------------------------------------------------------------------ body -- */

function TransitionBody({
  transition,
  from,
  to,
}: {
  transition: WorkspaceTransition;
  from: WorkspaceTrack;
  to: WorkspaceTrack;
}) {
  const updateTransition = useWorkspace((state) => state.updateTransition);
  const removeTransition = useWorkspace((state) => state.removeTransition);
  const announce = useWorkspace((state) => state.announce);
  // The demo workspace is a fixed snapshot: edits there apply, and are not kept.
  const isLive = useWorkspace((state) => state.source === "live");

  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [draftNotes, setDraftNotes] = useState("");
  const [isConfirmingRemove, setIsConfirmingRemove] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  // Asked for from somewhere else: Delete with the mix selected on the timeline.
  const asked = useRemovalQuestion((state) => state.asked);
  const onAnswer = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (asked?.transitionId !== transition.id) return;
    onAnswer.current = asked.onAnswer;
    useRemovalQuestion.setState({ asked: null });
    setIsConfirmingRemove(true);
    // It may be open already, and then nothing new appears to take the focus.
    cancelRef.current?.focus();
  }, [asked, transition.id]);
  // Not by `autoFocus`: after a press made with Enter, React Aria puts that off
  // until every transition on the page has ended, and it may never come.
  useEffect(() => {
    if (isConfirmingRemove) cancelRef.current?.focus();
  }, [isConfirmingRemove]);
  const answer = () => {
    onAnswer.current?.();
    onAnswer.current = null;
  };

  const spec = techniqueSpec(transition.technique);
  // Two songs are connected once per technique, so one that another mix of
  // theirs has is not to be had here.
  const transitions = useWorkspace((state) => state.transitions);
  const taken = new Set(
    transitions
      .filter(
        (tx) =>
          tx.id !== transition.id &&
          tx.sourceTrackId === transition.sourceTrackId &&
          tx.targetTrackId === transition.targetTrackId,
      )
      .map((tx) => tx.technique),
  );

  const outBinding = resolveCue(from, transition.mixOutCueId);
  const inBinding = resolveCue(to, transition.mixInCueId);

  const delta = bpmDelta(from, to);
  const fromKey = parseKey(from.keySignature);
  const toKey = parseKey(to.keySignature);
  const relation = fromKey && toKey ? harmonicRelation(fromKey, toKey) : null;
  const harmonic = fromKey && toKey ? harmonicScore(fromKey, toKey) : null;
  // Null when either side is unscored: a delta against an unknown value is
  // not zero, and a "±0" pill would read as "these match".
  const energyDelta =
    to.energy === null || from.energy === null ? null : to.energy - from.energy;

  // The same bar length the set clock takes off the total for this mix. Left
  // blank rather than estimated when the outgoing tempo is unknown.
  const mixSeconds =
    from.bpm === null || transition.bars === null
      ? null
      : secondsPerBar(from.bpm) * transition.bars;

  function commitNotes(next: string) {
    setIsEditingNotes(false);
    if (next !== transition.notes) updateTransition(transition.id, { notes: next });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Sticky so the pair stays visible while the detail list scrolls — the
            whole inspector is meaningless without knowing which mix it is. */}
        <header className="bg-surface border-border-quiet sticky top-0 z-10 border-b p-3">
          <p className="text-ink-subtle text-section font-medium uppercase">Transition</p>
          <div className="mt-1.5 flex items-center gap-2">
            <TransitionEnd track={from} role="From" />
            <ArrowRight size={14} className="text-ink-subtle shrink-0" aria-hidden="true" />
            <TransitionEnd track={to} role="To" />
          </div>
          <HearMix
            transitionId={transition.id}
            beside={<OtherViewButton transitionId={transition.id} />}
          />
        </header>

        <Section id="tx-detail" title="Detail">
          <dl>
            <Field
              label="Technique"
              aside={
                <Select
                  aria-label="Transition technique"
                  selectedKey={transition.technique}
                  onSelectionChange={(key) => {
                    if (typeof key === "string") {
                      updateTransition(transition.id, { technique: key });
                    }
                  }}
                >
                  <Button className="border-border bg-surface-raised text-ink hover:border-border-strong flex items-center gap-1.5 rounded px-1.5 py-0.5 text-label outline-none">
                    <SelectValue />
                    <ChevronDown size={11} aria-hidden="true" className="shrink-0" />
                  </Button>
                  <Popover className="border-border bg-surface-overlay min-w-[var(--trigger-width)] rounded-md border p-1 shadow-lg">
                    <ListBox className="outline-none">
                      {Object.values(TECHNIQUES).map((entry) => (
                        <ListBoxItem
                          key={entry.id}
                          id={entry.id}
                          textValue={entry.label}
                          isDisabled={taken.has(entry.id)}
                          className="text-ink-muted data-[selected]:text-accent-text hover:bg-surface-raised data-[disabled]:text-ink-subtle flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-label outline-none data-[disabled]:cursor-default data-[disabled]:hover:bg-transparent"
                        >
                          <TechniqueMark spec={entry} />
                          {entry.label}
                          {taken.has(entry.id) && <span className="ml-auto pl-2">Already drawn</span>}
                        </ListBoxItem>
                      ))}
                    </ListBox>
                  </Popover>
                </Select>
              }
            >
              <span className="text-ink-subtle">{TECHNIQUE_FAMILY_LABEL[spec.family]}</span>
            </Field>

            <Field
              label="Duration"
              aside={
                <span className="flex items-center gap-1">
                  <NumberField
                    aria-label="Mix duration in bars"
                    value={transition.bars ?? NO_BARS}
                    minValue={MIN_BARS}
                    maxValue={MAX_BARS}
                    step={1}
                    onChange={(value) => {
                      // RAC hands back NaN for an emptied field. That is the
                      // DJ taking the length off again, and it is stored as
                      // null: a committed NaN would render the whole timeline
                      // as "NaN bars".
                      if (!Number.isFinite(value)) {
                        if (transition.bars !== null) {
                          updateTransition(transition.id, { bars: null });
                        }
                        return;
                      }
                      updateTransition(transition.id, {
                        bars: Math.min(MAX_BARS, Math.max(MIN_BARS, Math.round(value))),
                      });
                    }}
                  >
                    <Input className="border-border bg-surface-raised text-ink focus:border-accent w-11 rounded border px-1 py-0.5 text-right font-mono text-label tabular-nums outline-none" />
                  </NumberField>
                  <span className="text-ink-subtle text-meta">
                    {transition.bars === 1 ? "bar" : "bars"}
                  </span>
                </span>
              }
            >
              <span className="text-ink-subtle font-mono tabular-nums">
                {mixSeconds === null ? "—" : `≈ ${formatDuration(mixSeconds)}`}
              </span>
            </Field>

            <Field label="Mix-out cue">
              <CueValue binding={outBinding} />
            </Field>
            <Field label="Mix-in cue">
              <CueValue binding={inBinding} />
            </Field>

            <Field
              label="BPM"
              aside={
                delta === null ? (
                  <Pill>Unknown</Pill>
                ) : (
                  <Pill tone={delta === 0 ? "ok" : Math.abs(delta) <= 3 ? "warn" : "danger"}>
                    {delta > 0 ? "+" : ""}
                    {delta}
                  </Pill>
                )
              }
            >
              <span className="inline-flex items-center gap-1">
                <Bpm value={from.bpm} />
                <ArrowRight size={9} className="text-ink-subtle" aria-hidden="true" />
                <Bpm value={to.bpm} />
              </span>
            </Field>

            <Field
              label="Key"
              aside={
                relation === null ? (
                  <Pill>Unknown</Pill>
                ) : (
                  <Pill tone={RELATION_TONE[relation]}>{RELATION_LABEL[relation]}</Pill>
                )
              }
            >
              <span className="inline-flex items-center gap-1">
                <CamelotKey value={from.keySignature} />
                <ArrowRight size={9} className="text-ink-subtle" aria-hidden="true" />
                <CamelotKey value={to.keySignature} />
              </span>
            </Field>

            <Field label="Harmonic match">
              {harmonic === null ? (
                <span className="text-ink-subtle">—</span>
              ) : (
                <span className={cx("font-mono tabular-nums", scoreTone(harmonic))}>
                  {Math.round(harmonic * 100)}%
                </span>
              )}
            </Field>

            <Field
              label="Energy"
              {...(energyDelta !== null
                ? {
                    aside: (
                      <Pill
                        tone={
                          Math.abs(energyDelta) >= 3
                            ? "danger"
                            : Math.abs(energyDelta) >= 2
                              ? "warn"
                              : "neutral"
                        }
                      >
                        {energyDelta > 0 ? "+" : energyDelta < 0 ? "−" : "±"}
                        {Math.abs(energyDelta)}
                      </Pill>
                    ),
                  }
                : {})}
            >
              <span className="inline-flex items-center gap-1.5">
                <EnergyDots value={from.energy} size="5px" />
                <ArrowRight size={9} className="text-ink-subtle" aria-hidden="true" />
                <EnergyDots value={to.energy} size="5px" />
              </span>
            </Field>

            {/* §10 asks for provenance beside the number: a 72% the DJ wrote and
                a 72% the model guessed are not the same claim. */}
            <Field
              label="Confidence"
              aside={
                <Pill tone={transition.origin === "ai" ? "accent" : "neutral"}>
                  {transition.origin === "ai" ? "AI suggested" : "Manual"}
                </Pill>
              }
            >
              {transition.confidence === null ? (
                <span className="text-ink-subtle font-mono tabular-nums">—</span>
              ) : (
                <span
                  className={cx("font-mono tabular-nums", scoreTone(transition.confidence))}
                >
                  {Math.round(transition.confidence * 100)}%
                </span>
              )}
            </Field>
          </dl>
        </Section>

        <Section id="tx-fx" title="FX / Instructions">
          {transition.fx.length === 0 ? (
            <p className="text-ink-subtle text-label">No effects</p>
          ) : (
            <ul className="flex flex-wrap gap-1">
              {transition.fx.map((effect) => (
                <li key={effect}>
                  <Pill tone="info">{effect}</Pill>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section id="tx-notes" title="Notes">
          {isEditingNotes ? (
            <TextField
              aria-label="Transition notes"
              value={draftNotes}
              onChange={setDraftNotes}
              autoFocus
              // No "already handled" latch. Enter and Escape both unmount the
              // input, and a removed element never fires blur, so blur can only
              // mean the user clicked away mid-edit — which is a commit.
              onBlur={() => commitNotes(draftNotes.trim())}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commitNotes(draftNotes.trim());
                } else if (event.key === "Escape") {
                  setIsEditingNotes(false);
                }
              }}
              className="w-full"
            >
              <Input className="border-border bg-surface-raised text-ink focus:border-accent w-full rounded border px-1.5 py-1 text-label outline-none" />
            </TextField>
          ) : (
            <Button
              onPress={() => {
                setDraftNotes(transition.notes);
                setIsEditingNotes(true);
              }}
              aria-label="Edit transition notes"
              className="text-ink hover:text-accent-text border-border/0 hover:border-border flex w-full min-w-0 items-start justify-between gap-1 rounded border px-1.5 py-1 text-left text-label"
            >
              <span className="min-w-0 flex-1 whitespace-pre-wrap">
                {transition.notes || "Add a note"}
              </span>
              <Pencil size={11} className="text-ink-subtle mt-px shrink-0" aria-hidden="true" />
            </Button>
          )}
        </Section>

        {/* Warnings are the reason a 94% mix can still be the wrong call, so
            they are body text rather than a tooltip — §17 keeps them reachable
            by keyboard and on touch. */}
        <Section
          id="tx-warnings"
          title="Warnings"
          {...(transition.warnings.length > 0
            ? { aside: <Pill tone="warn">{transition.warnings.length}</Pill> }
            : {})}
        >
          {transition.warnings.length === 0 ? (
            <p className="text-ink-subtle text-label">Nothing flagged on this transition.</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {transition.warnings.map((warning) => (
                <li key={warning} className="text-warn flex items-start gap-1.5 text-label">
                  <AlertTriangle size={12} className="mt-px shrink-0" aria-hidden="true" />
                  <span className="min-w-0">{warning}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      <footer className="border-border-quiet bg-surface shrink-0 border-t p-3">
        {/* No Save button: every edit above is stored as it is made, and the
            save state beside the set's name is what reports it. */}
        <div className="flex items-center justify-end gap-2">
          {isConfirmingRemove ? (
            <>
              {/* Focus lands on Cancel, never on the destructive half. The
                  confirmation exists to make the removal deliberate, and
                  pre-arming Confirm turns a stray Return into a deleted edge. */}
              <Button
                ref={cancelRef}
                onPress={() => {
                  setIsConfirmingRemove(false);
                  answer();
                }}
                className="border-border text-ink-muted hover:bg-surface-raised hover:text-ink rounded-md border px-2.5 py-1 text-label"
              >
                Cancel
              </Button>
              <Button
                onPress={() => {
                  removeTransition(transition.id);
                  announce(`Removed the transition from ${from.title} to ${to.title}.`);
                  answer();
                }}
                className="border-danger text-danger hover:bg-danger/15 flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-label font-medium"
              >
                <Trash2 size={12} aria-hidden="true" />
                Confirm remove
              </Button>
            </>
          ) : (
            <Button
              onPress={() => setIsConfirmingRemove(true)}
              className="border-border text-ink-muted hover:border-danger/40 hover:text-danger flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-label"
            >
              <Trash2 size={12} aria-hidden="true" />
              Remove transition
            </Button>
          )}
        </div>

        <p className="text-ink-subtle mt-1.5 text-meta">
          {isConfirmingRemove
            ? "This deletes the edge from the graph. The two tracks stay put."
            : isLive
              ? "Edits are saved as you make them."
              : "Edits apply straight away. The demo workspace is not saved."}
        </p>
      </footer>
    </div>
  );
}

/* -------------------------------------------------------------- fragments -- */

/**
 * The same transition in the other view.
 *
 * From the timeline, its edge; from anywhere else, its block in the timeline.
 * One button in one place, so going there and back is two presses without
 * looking for the second.
 */
function OtherViewButton({ transitionId }: { transitionId: string }) {
  const inTimeline = useWorkspace((state) => state.view === "timeline");
  // The view switcher's own glyphs, so the button shows where it goes.
  const Icon = inTimeline ? Share2 : Clock;

  return (
    <Button
      onPress={() => (inTimeline ? showInGraph(transitionId) : editInTimeline(transitionId))}
      className={cx(HEADER_BUTTON, "text-ink")}
    >
      <Icon size={12} aria-hidden="true" className="text-ink-muted" />
      {inTimeline ? "Show in graph" : "Edit in timeline"}
    </Button>
  );
}

function TransitionEnd({ track, role }: { track: WorkspaceTrack; role: string }) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      <Artwork seed={track.id} size="32px" />
      <div className="min-w-0">
        {/* The arrow is the only visual cue for direction; without this a
            screen reader hears two titles and no ordering. */}
        <span className="sr-only">{role}: </span>
        <Truncate className="text-ink text-body font-medium">{track.title}</Truncate>
        <Truncate className="text-ink-muted text-label">{track.artist}</Truncate>
      </div>
    </div>
  );
}

/**
 * A cue binding, in whichever of its four states it is actually in.
 *
 * §7 treats a dangling marker id as a real state, not an error: cues live in
 * the track's GEOB tags and can be renumbered or deleted out from under a
 * transition that referenced them. That is worth amber. An id that was never
 * chosen is a different fact, and `createTransition` writes two of them — so
 * collapsing both to one warning greeted every freshly drawn edge with a pair
 * of alarms about work the DJ had just done correctly. A track with no cue
 * list at all is a third fact, and nothing about it is broken either.
 */
function CueValue({ binding }: { binding: CueBinding }) {
  if (binding.state === "unbound") {
    return (
      <span className="text-ink-subtle font-mono tabular-nums">
        —<span className="sr-only">No cue bound</span>
      </span>
    );
  }

  if (binding.state === "unavailable") {
    return (
      <span className="inline-flex items-baseline gap-1.5">
        <span className="text-ink-subtle font-mono tabular-nums">—</span>
        <span className="text-ink-subtle text-meta">No cues for this track</span>
      </span>
    );
  }

  if (binding.state === "dangling") {
    return (
      <span className="text-warn inline-flex items-center gap-1">
        <AlertTriangle size={11} aria-hidden="true" className="shrink-0" />
        Missing marker binding
        <span className="text-ink-subtle min-w-0 truncate font-mono">{binding.cueId}</span>
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="size-2.5 shrink-0 rounded-[2px]"
        style={{ background: binding.cue.color }}
      />
      <span className="truncate">{binding.cue.label}</span>
      <span className="text-ink-muted font-mono tabular-nums">
        {formatDuration(binding.cue.seconds)}
      </span>
      {/* The same mark the track inspector puts beside the same marker, from
          the same definition. Without it this surface presented
          `hash(trackId)` as a mix-out point of fact — the last place in the
          product still asserting a Serato origin for a generated value. */}
      <CueStatusPill status={binding.cue.status} />
    </span>
  );
}
