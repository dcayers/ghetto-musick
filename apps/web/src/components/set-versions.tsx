import { useMemo, useState } from "react";
import { Button, Dialog, Heading, Modal, ModalOverlay } from "react-aria-components";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, History, Scissors, Stamp, X } from "lucide-react";

import { Bpm, CamelotKey, SourceDot, TechniqueMark, Truncate, cx } from "./primitives.js";
import { ExportCrateDialog } from "./export-crate.js";
import { IconButton, Pill } from "./ui.js";
import {
  getSetVersion,
  isUnchangedSincePublish,
  listSetVersions,
  publishSet,
  setVersionsQueryKey,
  type SetValidationIssue,
  type SetVersionDetail,
  type SetVersionEffect,
  type SetVersionSummary,
  type SetVersionTransition,
} from "../lib/set-version-api.js";
import { assumedLengthNote, clockText } from "../lib/set-clock.js";
import { clockTenths, effectCountText, effectText } from "../lib/set-effect-text.js";
import type { PlayedSong } from "../lib/set-effects-layout.js";
import { playedEffect, playedSong } from "../lib/song-effects.js";
import { layoutTimeline, type TimelineSlot } from "../lib/timeline-layout.js";
import { sameSong, type SameSong } from "../lib/same-song.js";
import { isTrimmed, playsText } from "../lib/timeline-trim.js";
import { barsText, formatDuration, isUnsetBars, techniqueSpec } from "../lib/workspace-data.js";
import { everythingSaved, useWorkspace } from "../state/workspace.js";
import { useRegisterCommands } from "../state/commands.js";

/**
 * Publishing a set, and reading what was published — plan §10.4, §26.
 *
 * A published version is the plan that was played: PRODUCT.md's rule is that
 * a later edit must never silently alter it. So the history is shown as its
 * own read-only document — a list, with the snapshot's own titles, tempos and
 * techniques — rather than by loading an old version into the live timeline,
 * where it would look editable and its edits would land on the live set.
 *
 * A version can be exported to Serato from here, straight from the version
 * being read: it is the plan a DJ takes into the booth, so the crate should be
 * one action away from it.
 *
 * Lives in its own module so the timeline gains two controls and nothing else.
 */

const versionsKey = setVersionsQueryKey;
const versionKey = (setId: string | null, number: number | null) =>
  ["set-version", setId, number] as const;

const DEMO_HINT = "The demo workspace is a fixed snapshot — sign in to publish a set of your own.";

const publishedAt = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function issueCount(summary: { errorCount: number; warningCount: number }): string {
  const parts: string[] = [];
  if (summary.errorCount > 0) {
    parts.push(`${summary.errorCount} error${summary.errorCount === 1 ? "" : "s"}`);
  }
  if (summary.warningCount > 0) {
    parts.push(`${summary.warningCount} warning${summary.warningCount === 1 ? "" : "s"}`);
  }
  return parts.length === 0 ? "no issues" : parts.join(", ");
}

/** "3 tracks, 2 effects". Effects are named only when there are some. */
function contentCount(summary: { itemCount: number; effectCount: number | null }): string {
  const tracks = `${summary.itemCount} track${summary.itemCount === 1 ? "" : "s"}`;
  const effects = effectCountText(summary.effectCount);
  return effects === null ? tracks : `${tracks}, ${effects}`;
}

const publishKey = (setId: string | null) => ["publish-set", setId] as const;

/**
 * Publishing the open set: whether it can be published now, and doing it.
 *
 * Shared by the timeline's button and the palette's command, which are
 * mounted independently — the palette always, the button only while a
 * timeline is showing. The mutation is keyed so either one sees a publish the
 * other started (`useIsMutating`), and the button reads "publishing…" while a
 * palette publish is in flight. Its callbacks live in the mutation's own
 * options, so they run even if the caller unmounts before the server answers.
 */
function usePublishSet() {
  const source = useWorkspace((state) => state.source);
  const setId = useWorkspace((state) => state.setId);
  const setName = useWorkspace((state) => state.set.name);
  const itemCount = useWorkspace((state) => state.set.items.length);
  const saveState = useWorkspace((state) => state.saveState);
  const announce = useWorkspace((state) => state.announce);
  const announceFailure = useWorkspace((state) => state.announceFailure);

  const queryClient = useQueryClient();
  const isAvailable = source === "live" && setId !== null;

  const versions = useQuery({
    queryKey: versionsKey(setId),
    queryFn: () => listSetVersions(setId!),
    enabled: isAvailable,
  });
  const latest = versions.data?.[0] ?? null;

  const publish = useMutation({
    mutationKey: publishKey(setId),
    // The controls are off while anything is unsaved. This is for an edit made
    // in the moment before they are: a version that is cut without it stays so.
    mutationFn: async () => {
      await everythingSaved();
      return publishSet(setId!);
    },
    onSuccess: (detail) => {
      queryClient.setQueryData(versionKey(setId, detail.version.number), detail);
      void queryClient.invalidateQueries({ queryKey: versionsKey(setId) });
      announce(
        `Published version ${detail.version.number} of ${detail.version.name} — ` +
          `${contentCount(detail.version)}, ${issueCount(detail.version)}.`,
      );
    },
    onError: (error) => {
      // Not a failure: the set is already published exactly as it stands.
      if (isUnchangedSincePublish(error)) {
        announce(error instanceof Error ? `${error.message}.` : "Nothing to publish.");
        return;
      }
      announceFailure(error instanceof Error ? error.message : "Could not publish the set.");
    },
  });
  const isPublishing = useIsMutating({ mutationKey: publishKey(setId) }) > 0;

  // A publish while an edit is still in flight would snapshot what the server
  // has, not what is on screen. "Saved" is said when nothing of any kind is
  // unsent or unanswered (`hasOpenWork`), and then the two are the same.
  const publishBlocker = !isAvailable
    ? DEMO_HINT
    : itemCount === 0
      ? "add tracks first"
      : saveState !== "saved"
        ? "waiting for changes to save"
        : isPublishing
          ? "publishing…"
          : null;

  return {
    setId,
    setName,
    isAvailable,
    versions,
    latest,
    nextNumber: (latest?.number ?? 0) + 1,
    publishBlocker,
    publish: publish.mutate,
  };
}

/**
 * The palette's "Publish the set", blocked for the same reasons and in the
 * same words as the timeline's button.
 *
 * Registered from the always-mounted palette, not from the button: the button
 * is absent whenever the bottom panel is collapsed or the Timeline/List view
 * has it step aside, and a DJ who can reach publishing from the palette only
 * sometimes cannot rely on it at all. Publishing has no dialog of its own, so
 * running the command does exactly what pressing the button does.
 */
export function useSetPublishCommands() {
  const { setName, nextNumber, publishBlocker, publish } = usePublishSet();

  useRegisterCommands(
    "set-publish",
    useMemo(
      () => [
        {
          id: "publish-set",
          title: "Publish the set",
          group: "set" as const,
          ...(publishBlocker === null ? { detail: `${setName} as version ${nextNumber}` } : {}),
          keywords: ["version", "snapshot", "freeze"],
          disabledReason:
            publishBlocker === null
              ? null
              : publishBlocker === DEMO_HINT
                ? "Sign in to publish"
                : publishBlocker.charAt(0).toUpperCase() + publishBlocker.slice(1),
          run: () => publish(),
        },
      ],
      [publishBlocker, setName, nextNumber, publish],
    ),
  );
}

/** The timeline's publish and history controls, plus the history dialog. */
export function SetPublishControls() {
  const { setId, setName, isAvailable, versions, latest, nextNumber, publishBlocker, publish } =
    usePublishSet();

  const [viewing, setViewing] = useState<number | null>(null);
  // The version being exported. The history closes first: one modal at a
  // time, and the export dialog is its own two-phase flow. Backing out of the
  // export reopens the history on the version it was opened from.
  const [exporting, setExporting] = useState<number | null>(null);

  const publishLabel =
    publishBlocker === null
      ? `Publish ${setName} as version ${nextNumber}`
      : `Publish — ${publishBlocker}`;

  const count = versions.data?.length ?? 0;
  const historyLabel = !isAvailable
    ? `Published versions. ${DEMO_HINT}`
    : count === 0
      ? "Published versions — none yet"
      : `Published versions — ${count}, latest is version ${latest?.number ?? count}`;

  return (
    <>
      <IconButton
        icon={Stamp}
        label={publishLabel}
        isDisabled={publishBlocker !== null}
        onPress={() => publish()}
      />
      <IconButton
        icon={History}
        label={historyLabel}
        isDisabled={!isAvailable || count === 0}
        onPress={() => setViewing(latest?.number ?? null)}
      />
      {/* Visible as well as named: the latest number is the one fact a DJ
          checks before a gig, and a tooltip is not something you glance at. */}
      {latest && (
        <Pill tone="neutral" title={`Latest published version: ${latest.number}`}>
          v{latest.number}
        </Pill>
      )}

      <SetVersionsDialog
        setId={setId}
        setName={setName}
        versions={versions.data ?? []}
        viewing={viewing}
        onView={setViewing}
        onExport={(number) => {
          setViewing(null);
          setExporting(number);
        }}
        onClose={() => setViewing(null)}
      />

      {exporting !== null && setId !== null && (
        <ExportCrateDialog
          setId={setId}
          initialSource={exporting}
          onClose={(exported) => {
            // Cancel means "not this", not "I am done with versions": the DJ
            // was reading a version when they pressed Export, so that is where
            // backing out lands. A written crate is the end of the errand.
            if (!exported) setViewing(exporting);
            setExporting(null);
          }}
        />
      )}
    </>
  );
}

function SetVersionsDialog({
  setId,
  setName,
  versions,
  viewing,
  onView,
  onExport,
  onClose,
}: {
  setId: string | null;
  setName: string;
  versions: readonly SetVersionSummary[];
  viewing: number | null;
  onView: (number: number) => void;
  onExport: (number: number) => void;
  onClose: () => void;
}) {
  const detail = useQuery({
    queryKey: versionKey(setId, viewing),
    queryFn: () => getSetVersion(setId!, viewing!),
    enabled: setId !== null && viewing !== null,
    // A version never changes, so a fetched one never goes stale.
    staleTime: Number.POSITIVE_INFINITY,
  });

  return (
    // Above the toast's z-[60] and the booth's z-50, like the other modal.
    <ModalOverlay
      isOpen={viewing !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-3xl">
        <Dialog className="border-border bg-surface-overlay rounded-panel flex max-h-[80vh] flex-col border shadow-2xl outline-none">
          <header className="border-border-quiet flex items-center justify-between gap-2 border-b px-4 py-3">
            <Heading slot="title" className="text-ink min-w-0 text-title font-medium">
              <Truncate>{`Published versions of ${setName}`}</Truncate>
            </Heading>
            <IconButton icon={X} label="Close published versions" onPress={onClose} />
          </header>

          <div className="flex min-h-0 flex-1">
            <nav aria-label="Versions" className="border-border-quiet w-44 shrink-0 overflow-y-auto border-r p-2">
              <ul className="flex flex-col gap-1">
                {versions.map((version) => {
                  const isCurrent = version.number === viewing;
                  return (
                    <li key={version.id}>
                      <Button
                        onPress={() => onView(version.number)}
                        {...(isCurrent ? { "aria-current": "true" as const } : {})}
                        aria-label={
                          `Version ${version.number}, published ` +
                          `${publishedAt.format(new Date(version.publishedAt))}, ` +
                          `${contentCount(version)}, ${issueCount(version)}`
                        }
                        className={cx(
                          "rounded-control flex w-full flex-col items-start gap-0.5 border px-2 py-1.5 text-left outline-none transition-colors",
                          isCurrent
                            ? "border-accent ring-accent bg-surface-selected ring-1"
                            : "border-transparent hover:bg-surface-raised",
                        )}
                      >
                        <span className="text-ink text-label font-medium">
                          Version {version.number}
                        </span>
                        <span className="text-ink-subtle text-meta tabular-nums">
                          {publishedAt.format(new Date(version.publishedAt))}
                        </span>
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </nav>

            <div className="min-w-0 flex-1 overflow-y-auto p-4">
              {detail.data ? (
                <VersionDetail detail={detail.data} onExport={onExport} />
              ) : detail.isError ? (
                <p className="text-danger text-body">
                  {detail.error instanceof Error ? detail.error.message : "Could not load this version."}
                </p>
              ) : (
                <p className="text-ink-subtle text-body">Loading version {viewing}…</p>
              )}
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** One version, read whole. Exported to be drawn without the dialog and its queries. */
export function VersionDetail({
  detail,
  onExport,
}: {
  detail: SetVersionDetail;
  onExport: (number: number) => void;
}) {
  const { version, items, transitions, effects, validation } = detail;
  const byFrom = new Map<number, SetVersionTransition>(
    transitions.map((transition) => [transition.fromPosition, transition]),
  );
  const effectCount = effectCountText(version.effectCount);
  // The same clock the live set is read against, run over the snapshot's own
  // lengths, tempos and mixes. A plain sum of the lengths left every planned
  // mix out, so a version ran longer here than the set it was published from.
  const clock = layoutTimeline(
    items.map((item, index) => {
      const bars = index < items.length - 1 ? byFrom.get(item.position)?.bars : null;
      return {
        trackId: item.trackId,
        durationSeconds: item.durationSeconds,
        inSeconds: item.inSeconds,
        outSeconds: item.outSeconds,
        bpm: item.bpm,
        mixBarsToNext: isUnsetBars(bars) ? null : (bars as number),
      };
    }),
  );

  return (
    <article aria-label={`Version ${version.number}`} className="flex flex-col gap-3">
      <div>
        <div className="flex items-start justify-between gap-2">
          <p className="text-ink min-w-0 text-title font-medium">
            Version {version.number} · {version.name}
          </p>
          <Button
            onPress={() => onExport(version.number)}
            // The visible words lead the name, so voice control finds it (WCAG 2.5.3).
            aria-label={`Export to Serato: version ${version.number}`}
            className="border-border text-ink hover:border-accent hover:bg-accent-muted rounded-control flex shrink-0 items-center gap-1.5 border px-2.5 py-1 text-body transition-colors"
          >
            <Download size={14} aria-hidden="true" />
            Export to Serato
          </Button>
        </div>
        <p className="text-ink-muted text-body tabular-nums">
          Published {publishedAt.format(new Date(version.publishedAt))} · {version.itemCount} track
          {version.itemCount === 1 ? "" : "s"} ·{" "}
          {effectCount !== null && `${effectCount} · `}
          <span title={assumedLengthNote(clock)}>{clockText(clock.totalSeconds, clock)}</span>
          {version.targetBpm !== null && ` · target ${Math.round(version.targetBpm)} BPM`}
          {version.targetKey !== null && ` · target key ${version.targetKey}`}
        </p>
        <p className="text-ink-subtle mt-1 text-meta">
          The set exactly as it was published. Later edits to the set or its tracks do not
          change it.
        </p>
      </div>

      <ValidationSummary issues={validation.issues} algorithmVersion={validation.algorithmVersion} />

      <ol className="flex flex-col">
        {items.map((item, index) => {
          const slot = clock.slots[index]!;
          const plays = slot.assumed ? null : slot.durationSeconds;
          const transition = byFrom.get(item.position);
          const isLast = item.position === items.length - 1;
          return (
            <li key={item.position} className="flex flex-col">
              <div className="border-border-quiet bg-surface-raised rounded-md border px-2 py-1.5">
                <div className="flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="text-ink-muted w-5 shrink-0 text-right font-mono text-meta tabular-nums"
                  >
                    {item.position + 1}
                  </span>
                  <SourceDot source={item.source} />
                  <div className="min-w-0 flex-1">
                    <span className="sr-only">Position {item.position + 1}: </span>
                    <Truncate className="text-ink text-label font-medium">{item.title}</Truncate>
                    <Truncate className="text-ink-muted text-meta">{item.artist}</Truncate>
                  </div>
                  <Bpm value={item.bpm} />
                  <CamelotKey value={item.keySignature} />
                  <span className="text-ink-subtle w-10 text-right font-mono text-meta tabular-nums">
                    {formatDuration(plays)}
                  </span>
                </div>
                {isTrimmed(item) && <TrimLine slot={slot} wholeSeconds={item.durationSeconds} />}
                <TrackEffects
                  title={item.title}
                  bpm={item.bpm}
                  song={playedSong(slot, item.durationSeconds)}
                  effects={
                    effects?.filter((effect) => effect.itemPosition === item.position) ?? []
                  }
                />
              </div>

              {!isLast && (
                <TransitionLine
                  transition={transition ?? null}
                  same={sameSong(
                    { trackId: item.trackId, ...slot },
                    { trackId: items[index + 1]!.trackId, ...clock.slots[index + 1]! },
                    item.title,
                  )}
                />
              )}
            </li>
          );
        })}
      </ol>
    </article>
  );
}

/** How much of a published track plays, where that is not all of it. */
function TrimLine({ slot, wholeSeconds }: { slot: TimelineSlot; wholeSeconds: number | null }) {
  const from = clockTenths(slot.inSeconds);
  const stretch = { inSeconds: slot.inSeconds, outSeconds: slot.inSeconds + slot.durationSeconds };
  return (
    <p className="text-ink-muted mt-0.5 pl-7 text-meta tabular-nums">
      {slot.assumed
        ? `Trimmed: from ${from} to its end`
        : `Trimmed: ${from} to ${clockTenths(stretch.outSeconds)}, ${playsText(stretch, wholeSeconds)}`}
    </p>
  );
}

/**
 * The effects on one published track, a line each.
 *
 * Inside the track's own box. Between the boxes is where the transition to the
 * next track is written, and an effect belongs to one track alone.
 *
 * One the trim cuts into, or cuts out, says so under it in the Timeline's
 * words. It was in the set when that was published, so it is still listed.
 */
function TrackEffects({
  title,
  bpm,
  song,
  effects,
}: {
  title: string;
  bpm: number | null;
  /** What of the track was played. */
  song: PlayedSong;
  effects: readonly SetVersionEffect[];
}) {
  if (effects.length === 0) return null;

  return (
    <ul
      aria-label={`Effects on ${title}`}
      className="border-border-quiet mt-1.5 flex flex-col gap-0.5 border-t pt-1.5 pl-7 text-meta"
    >
      {effects.map((effect, index) => {
        const { what, when, bars, settings } = effectText(effect, bpm);
        const { isPlayed, notes } = playedEffect(effect, title, song);
        return (
          // A version never changes, so a clip's place in the list is its name.
          <li key={index} className="text-ink-muted tabular-nums">
            <span className={isPlayed ? "text-ink" : undefined}>{what}</span>
            {` · ${when}${bars === null ? "" : ` · ${bars}`}`}
            <span className="text-ink-subtle">{` · ${settings}`}</span>
            {notes.map((note) => (
              <span key={note} className="text-ink flex items-start gap-1">
                <Scissors size={11} aria-hidden="true" className="mt-0.5 shrink-0" />
                {note}
              </span>
            ))}
          </li>
        );
      })}
    </ul>
  );
}

/** The link between two published items: the technique, the gap, or one song going on. */
function TransitionLine({
  transition,
  same,
}: {
  transition: SetVersionTransition | null;
  same: SameSong | null;
}) {
  if (same !== null) {
    return (
      <p title={same.sentence} className="text-ink-muted py-1 pl-9 text-meta">
        {same.text}
      </p>
    );
  }
  if (transition === null) {
    return (
      <p className="text-warn flex items-center gap-2 py-1 pl-9 text-meta">
        <span aria-hidden="true" className="border-warn/60 h-0 w-[18px] border-t border-dashed" />
        No transition planned
      </p>
    );
  }

  const spec = techniqueSpec(transition.technique);
  return (
    <p className="text-ink-muted flex items-center gap-2 py-1 pl-9 text-meta">
      <TechniqueMark spec={spec} />
      <span className="text-ink">{spec.label}</span>
      <span className="font-mono tabular-nums">{barsText(transition.bars)}</span>
      {transition.notes && <Truncate className="text-ink-subtle min-w-0">{transition.notes}</Truncate>}
    </p>
  );
}

function ValidationSummary({
  issues,
  algorithmVersion,
}: {
  issues: readonly SetValidationIssue[];
  algorithmVersion: number;
}) {
  if (issues.length === 0) {
    return (
      <p className="text-ok text-body">
        No validation issues when published{" "}
        <span className="text-ink-subtle">(rules v{algorithmVersion})</span>
      </p>
    );
  }

  return (
    <section aria-label="Validation when published" className="flex flex-col gap-1">
      <p className="text-ink-muted text-body">
        Validation when published{" "}
        <span className="text-ink-subtle">(rules v{algorithmVersion})</span>
      </p>
      <ul className="flex flex-col gap-1">
        {issues.map((issue, index) => (
          <li key={`${issue.code}-${issue.position}-${index}`} className="flex items-center gap-2 text-body">
            {/* Word and hue, never hue alone. */}
            <Pill tone={issue.severity === "error" ? "danger" : "warn"}>
              {issue.severity === "error" ? "Error" : "Warning"}
            </Pill>
            <span className="text-ink-subtle font-mono text-meta tabular-nums">
              #{issue.position + 1}
            </span>
            <span className="text-ink min-w-0">{issue.message}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
