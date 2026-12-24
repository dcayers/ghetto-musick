import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button,
  Dialog,
  Heading,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Modal,
  ModalOverlay,
  Popover,
  Select,
  SelectValue,
  TextField,
} from "react-aria-components";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Download } from "lucide-react";
import { Pill, type PillTone } from "./ui.js";
import { ApiError } from "../lib/api.js";
import {
  describeExport,
  exportCrate,
  previewCrateExport,
  type CrateEntry,
  type CrateExport,
  type CratePreview,
  type ExportSource,
} from "../lib/export-api.js";
import {
  getSetVersion,
  listSetVersions,
  setVersionsQueryKey,
  type SetVersionSummary,
} from "../lib/set-version-api.js";
import { leftOutOfCrate, trimmedCount } from "../lib/crate-notes.js";
import { useSetEffects } from "../state/set-effects.js";
import { hasOpenWork, useWorkspace } from "../state/workspace.js";
import { useRegisterCommands } from "../state/commands.js";

/**
 * Export the open set as a new Serato crate — plan §12.3 S2, ADR-0010.
 *
 * Two-phase, because PRODUCT.md's third principle is "earn every write to the
 * user's library": the dialog opens on a preview that has written nothing,
 * lists every track with what will become of it, and only then offers the
 * write. The write carries the preview's token, so if the set changed in
 * between the server refuses and the dialog shows the new preview instead.
 *
 * A crate is never overwritten. A taken name is shown before the write, and
 * the write button stays off until the name is changed.
 *
 * **What is exported defaults to the latest published version**, when the set
 * has one. PRODUCT.md: a set is a versioned snapshot, and a later edit must
 * never silently alter the plan used at a gig. A crate is the thing that
 * travels to the booth, so by default it is the plan that was frozen and
 * validated, named with its number so the DJ can tell which plan is loaded.
 * The live set stays one choice away, and the dialog says plainly which edits
 * each choice does and does not include. A set never published exports live,
 * because that is all there is.
 *
 * **The live set waits for changes to save**, as Publish does and in the same
 * words. A crate is made from what the server has, and while an edit is on its
 * way that is not what is on screen. A published version waits for nothing.
 */

export const DEMO_EXPORT_HINT =
  "The demo workspace is a fixed snapshot — sign in to a workspace of your own to export a crate.";

/** How long typing in the name field settles before the preview is redone. */
const RENAME_SETTLE_MS = 300;

/**
 * Every status carries a word, not just a hue — §17 forbids colour-only
 * meaning. `included` has no pill: the absence of a caveat is the message.
 */
const STATUS: Record<CrateEntry["status"], { label: string; tone: PillTone } | null> = {
  included: null,
  missing: { label: "File missing — still added", tone: "warn" },
  streaming: { label: "Streaming — left out", tone: "neutral" },
  "no-file": { label: "No file — left out", tone: "neutral" },
  repeat: { label: "Repeat — listed once", tone: "neutral" },
};

type Phase =
  | { kind: "loading" }
  /** `notice` explains why the preview was redone after a refused write. */
  | { kind: "ready"; preview: CratePreview; notice?: string }
  | { kind: "writing"; preview: CratePreview }
  | { kind: "done"; preview: CratePreview; result: CrateExport }
  | { kind: "failed"; message: string; preview: CratePreview | null };

export function ExportCrateButton({ className }: { className: string }) {
  const source = useWorkspace((state) => state.source);
  const setId = useWorkspace((state) => state.setId);
  const announce = useWorkspace((state) => state.announce);
  const [isOpen, setIsOpen] = useState(false);

  const available = source === "live" && setId !== null;

  // Registered here, where the dialog lives. The button is hidden below the
  // widest layout but stays mounted, so the palette is how a narrower screen
  // reaches export at all.
  useRegisterCommands(
    "export-crate",
    useMemo(
      () => [
        {
          id: "export-serato",
          title: "Export set to Serato…",
          group: "set" as const,
          keywords: ["crate", "download"],
          disabledReason: available ? null : "Sign in to export",
          run: () => setIsOpen(true),
        },
      ],
      [available],
    ),
  );

  return (
    <>
      <Button
        onPress={() => (available ? setIsOpen(true) : announce(DEMO_EXPORT_HINT))}
        // Voice control targets the visible word, so it leads (WCAG 2.5.3).
        aria-label={available ? "Export set to Serato" : `Export. ${DEMO_EXPORT_HINT}`}
        className={className}
      >
        <Download size={14} aria-hidden="true" />
        Export
      </Button>

      {isOpen && setId !== null && (
        <ExportCrateDialog setId={setId} onClose={() => setIsOpen(false)} />
      )}
    </>
  );
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/** The crate name a source gets until the DJ types one. Matches the API's default. */
function defaultName(
  source: ExportSource,
  setName: string,
  versions: readonly SetVersionSummary[],
): string {
  if (source === "live") return setName;
  const version = versions.find((candidate) => candidate.number === source);
  return `${version?.name ?? setName} v${source}`;
}

/** What the crate will be without: the effects and trims of what is being exported. */
function useLeftOut(
  setId: string,
  source: ExportSource,
  versions: readonly SetVersionSummary[],
  preview: CratePreview | null,
): string | null {
  const items = useWorkspace((state) => state.set.items);
  const liveEffects = useSetEffects((state) =>
    state.setId === setId && state.status === "ready" ? state.effects.length : null,
  );
  // The list of versions has a count of each one's effects and nothing of its
  // trims. Under the key the versions view reads it by, so it is fetched once.
  const detail = useQuery({
    queryKey: ["set-version", setId, source],
    queryFn: () => getSetVersion(setId, Number(source)),
    enabled: source !== "live",
    // A version never changes, so a fetched one never goes stale.
    staleTime: Number.POSITIVE_INFINITY,
  });
  // Said of the list it is over, which after another choice is the last one's
  // until its own arrives.
  if (preview === null || (preview.versionNumber ?? "live") !== source) return null;
  if (source === "live") {
    return leftOutOfCrate({
      subject: "this set",
      effects: liveEffects,
      trimmed: trimmedCount(items, preview.entries),
    });
  }
  return leftOutOfCrate({
    subject: "this version",
    effects: versions.find((version) => version.number === source)?.effectCount ?? null,
    trimmed: detail.data === undefined ? null : trimmedCount(detail.data.items, preview.entries),
  });
}

/** Identifies one preview request, so a result can be matched to what is on screen. */
const previewKey = (source: ExportSource, name: string) => `${String(source)}\u0000${name}`;

/**
 * The versions list, then the dialog. `initialSource` is given when the DJ
 * chose a version elsewhere (the published-versions view); otherwise the
 * dialog waits for the list so it can open on the latest version.
 *
 * `onClose` is told whether a crate was written. Backing out and finishing
 * are different endings, and a caller that opened this from somewhere else
 * needs to know which one it is returning from.
 */
export function ExportCrateDialog({
  setId,
  initialSource,
  onClose,
}: {
  setId: string;
  initialSource?: ExportSource;
  onClose: (exported: boolean) => void;
}) {
  const versions = useQuery({
    queryKey: setVersionsQueryKey(setId),
    queryFn: () => listSetVersions(setId),
  });

  // Without the list the default cannot be chosen honestly. If it cannot be
  // loaded, the live set is still exportable — say so rather than block.
  const list = versions.data ?? [];
  const resolved: ExportSource | null =
    initialSource ?? (versions.isPending ? null : (list[0]?.number ?? "live"));

  if (resolved === null) {
    return (
      <ExportModal busy={false} onClose={() => onClose(false)}>
        <p className="text-ink-muted mt-3 text-body">Preparing the preview…</p>
      </ExportModal>
    );
  }

  return (
    <ExportCrateForm
      setId={setId}
      versions={list}
      versionsFailed={versions.isError}
      initialSource={resolved}
      onClose={onClose}
    />
  );
}

function ExportModal({
  busy,
  onClose,
  children,
}: {
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-lg">
        <Dialog className="border-border bg-surface-overlay rounded-panel flex max-h-[80vh] flex-col border p-4 shadow-2xl outline-none">
          <Heading slot="title" className="text-ink text-title font-medium">
            Export to Serato
          </Heading>
          <p className="text-ink-muted mt-1 text-body">
            Writes a new crate. FlowGraph never changes an existing crate, your library
            database, or your audio files.
          </p>
          {children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function ExportCrateForm({
  setId,
  versions,
  versionsFailed,
  initialSource,
  onClose,
}: {
  setId: string;
  versions: readonly SetVersionSummary[];
  versionsFailed: boolean;
  initialSource: ExportSource;
  onClose: (exported: boolean) => void;
}) {
  const liveName = useWorkspace((state) => state.set.name);
  const announce = useWorkspace((state) => state.announce);

  const [source, setSource] = useState<ExportSource>(initialSource);
  const [name, setName] = useState(() => defaultName(initialSource, liveName, versions));
  // Once the DJ types a name, switching source keeps it; until then the name
  // follows the source, so a version's crate is never named like the live one.
  const nameEdited = useRef(false);
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  // The source and name the shown preview was made for. Writing is off while
  // the form says something else, so the crate written is the one on screen.
  const [previewed, setPreviewed] = useState<string | null>(null);
  const request = useRef(0);
  const hasPreviewed = useRef(false);
  const lastSource = useRef(source);

  // Not once the crate is being written or has been: it is the one that was
  // shown, whatever is changed after it.
  const isUnsaved = useWorkspace((state) => state.saveState !== "saved");
  const isWaiting =
    source === "live" && isUnsaved && phase.kind !== "writing" && phase.kind !== "done";
  const waitingId = useId();

  const loadPreview = useCallback(
    async (forSource: ExportSource, forName: string) => {
      const ticket = ++request.current;
      setPhase((current) =>
        current.kind === "ready" || current.kind === "failed" ? current : { kind: "loading" },
      );
      try {
        const preview = await previewCrateExport(setId, forSource, forName.trim() || undefined);
        if (ticket !== request.current) return; // a later change won
        setPreviewed(previewKey(forSource, forName));
        setPhase({ kind: "ready", preview });
      } catch (error) {
        if (ticket !== request.current) return;
        setPreviewed(previewKey(forSource, forName));
        setPhase({
          kind: "failed",
          message: errorMessage(error, "Could not prepare the crate preview."),
          preview: null,
        });
      }
    },
    [setId],
  );

  useEffect(() => {
    if (isWaiting) {
      // The list on screen, and one that is on its way, are of the set as it
      // was. It is asked for again, and at once, when this is over.
      request.current += 1;
      hasPreviewed.current = false;
      setPhase({ kind: "loading" });
      return;
    }
    // Immediately on open or a change of source; after typing, once it settles.
    const sourceChanged = lastSource.current !== source;
    lastSource.current = source;
    const delay = hasPreviewed.current && !sourceChanged ? RENAME_SETTLE_MS : 0;
    hasPreviewed.current = true;
    const timer = setTimeout(() => void loadPreview(source, name), delay);
    return () => clearTimeout(timer);
  }, [source, name, isWaiting, loadPreview]);

  const chooseSource = (next: ExportSource) => {
    if (next === source) return;
    setSource(next);
    if (!nameEdited.current) setName(defaultName(next, liveName, versions));
  };

  const preview =
    phase.kind === "ready" || phase.kind === "writing" || phase.kind === "done"
      ? phase.preview
      : phase.kind === "failed"
        ? phase.preview
        : null;

  const isCurrent = previewed === previewKey(source, name) && phase.kind !== "loading";
  const canWrite =
    phase.kind === "ready" &&
    !isWaiting &&
    isCurrent &&
    !phase.preview.nameTaken &&
    phase.preview.includedCount > 0;

  const write = async () => {
    // The button is off while anything is unsaved. This is for an edit made in
    // the moment before it is.
    if (phase.kind !== "ready" || (source === "live" && hasOpenWork())) return;
    const shown = phase.preview;
    setPhase({ kind: "writing", preview: shown });
    try {
      const result = await exportCrate(shown);
      setPhase({ kind: "done", preview: shown, result });
      announce(describeExport(result));
    } catch (error) {
      const message = errorMessage(error, "Could not write the crate.");
      // A stale preview or a name taken a moment ago: show the world as it is
      // now, with the reason, rather than leaving a write button over a plan
      // the server has already said it will not accept.
      if (error instanceof ApiError && error.status === 409) {
        try {
          const fresh = await previewCrateExport(setId, source, name.trim() || undefined);
          setPreviewed(previewKey(source, name));
          setPhase({ kind: "ready", preview: fresh, notice: message });
          return;
        } catch {
          // Fall through with the original message.
        }
      }
      setPhase({ kind: "failed", message, preview: shown });
    }
  };

  const leftOut = useLeftOut(setId, source, versions, preview);
  const busy = phase.kind === "writing";
  const done = phase.kind === "done";
  const close = () => onClose(done);

  return (
    <ExportModal busy={busy} onClose={close}>
      <SourcePicker
        source={source}
        versions={versions}
        versionsFailed={versionsFailed}
        isDisabled={busy || done}
        onChange={chooseSource}
      />

      <TextField
        value={name}
        onChange={(next) => {
          nameEdited.current = true;
          setName(next);
        }}
        isDisabled={busy || done}
        className="mt-3 flex flex-col gap-1"
      >
        <Label className="text-ink-subtle text-section font-medium uppercase">Crate name</Label>
        <Input className="border-border bg-surface-raised text-ink focus:border-accent rounded border px-1.5 py-1 text-body outline-none disabled:opacity-60" />
      </TextField>

      <div className="mt-2 min-h-[1.25rem] text-body" aria-live="polite">
        {isWaiting ? (
          <p id={waitingId} className="text-ink-muted">
            Waiting for changes to save
          </p>
        ) : (
          preview && <Destination preview={preview} />
        )}
      </div>

      {phase.kind === "failed" && (
        <p role="alert" className="border-danger/50 text-danger mt-2 rounded border px-2 py-1.5 text-body">
          {phase.message}
        </p>
      )}
      {phase.kind === "ready" && phase.notice !== undefined && (
        <p role="alert" className="border-warn/40 text-warn mt-2 rounded border px-2 py-1.5 text-body">
          {phase.notice} The preview below is current.
        </p>
      )}

      {done && (
        <p role="status" className="border-ok/40 text-ok mt-2 rounded border px-2 py-1.5 text-body">
          {describeExport(phase.result)}
        </p>
      )}

      {preview && (
        <EntryList preview={preview} leftOut={leftOut} />
      )}
      {phase.kind === "loading" && !isWaiting && (
        <p className="text-ink-muted mt-3 text-body">Preparing the preview…</p>
      )}

      <div className="mt-4 flex items-center justify-end gap-2">
        <Button
          onPress={close}
          isDisabled={busy}
          className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
        >
          {done ? "Done" : "Cancel"}
        </Button>
        {!done && (
          <Button
            onPress={() => void write()}
            isDisabled={!canWrite}
            {...(isWaiting ? { "aria-describedby": waitingId } : {})}
            className="border-border text-ink hover:border-accent hover:bg-accent-muted rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
          >
            {busy ? "Writing…" : "Write crate"}
          </Button>
        )}
      </div>
    </ExportModal>
  );
}

const publishedOn = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function versionLabel(version: SetVersionSummary, isLatest: boolean): string {
  const tracks = `${version.itemCount} track${version.itemCount === 1 ? "" : "s"}`;
  return (
    `Version ${version.number}${isLatest ? " (latest)" : ""} — ` +
    `${publishedOn.format(new Date(version.publishedAt))} · ${tracks}`
  );
}

/**
 * Live set or a published version. Shown only when there is a choice to make;
 * a set never published says so in a line instead, since a picker with one
 * option is a control that does nothing.
 */
function SourcePicker({
  source,
  versions,
  versionsFailed,
  isDisabled,
  onChange,
}: {
  source: ExportSource;
  versions: readonly SetVersionSummary[];
  versionsFailed: boolean;
  isDisabled: boolean;
  onChange: (source: ExportSource) => void;
}) {
  if (versions.length === 0) {
    return (
      <p className="text-ink-muted mt-3 text-body">
        {versionsFailed
          ? "Published versions could not be loaded, so this exports the live set."
          : "Exports the live set. Publish it to export a version that cannot change."}
      </p>
    );
  }

  const options = [
    ...versions.map((version, index) => ({
      id: String(version.number),
      label: versionLabel(version, index === 0),
    })),
    { id: "live", label: "Live set — as it is now" },
  ];

  return (
    <div className="mt-3 flex flex-col gap-1">
      <Select
        selectedKey={String(source)}
        onSelectionChange={(key) => {
          if (key === null) return;
          onChange(key === "live" ? "live" : Number(key));
        }}
        isDisabled={isDisabled}
        className="flex flex-col gap-1"
      >
        <Label className="text-ink-subtle text-section font-medium uppercase">Export from</Label>
        <Button className="border-border bg-surface-raised text-ink hover:border-border-strong focus:border-accent flex items-center justify-between gap-1.5 rounded border px-1.5 py-1 text-left text-body outline-none disabled:opacity-60">
          <SelectValue className="min-w-0 truncate" />
          <ChevronDown size={14} aria-hidden="true" className="shrink-0" />
        </Button>
        {/* Above the modal's z-[70]: the popover is portalled to the body. */}
        <Popover className="border-border bg-surface-overlay z-[80] min-w-[var(--trigger-width)] rounded-md border p-1 shadow-lg">
          <ListBox items={options} className="max-h-64 overflow-y-auto outline-none">
            {(option) => (
              <ListBoxItem
                id={option.id}
                textValue={option.label}
                className="text-ink-muted data-[selected]:text-accent-text data-[focused]:bg-surface-raised hover:bg-surface-raised cursor-pointer rounded px-2 py-1 text-body outline-none"
              >
                {option.label}
              </ListBoxItem>
            )}
          </ListBox>
        </Popover>
      </Select>
      <p className="text-ink-subtle text-meta">
        {source === "live"
          ? "Includes every edit, published or not."
          : "The running order exactly as published. Edits made since are not included."}
      </p>
    </div>
  );
}

/** Where the crate lands, and anything stopping it from landing there. */
function Destination({ preview }: { preview: CratePreview }) {
  if (preview.nameTaken) {
    return (
      <p className="text-warn">
        A crate named “{preview.crateName}” already exists. Choose another name — an
        existing crate is never overwritten.
      </p>
    );
  }
  return (
    <p className="text-ink-muted">
      Saves as <span className="text-ink font-mono">Subcrates/{preview.fileName}</span>
      {preview.nameAdjusted && " — the name was adjusted to be a safe filename"}.
    </p>
  );
}

function EntryList({
  preview,
  leftOut,
}: {
  preview: CratePreview;
  /** What the crate will be without, when what is being exported has some. */
  leftOut: string | null;
}) {
  const left = preview.skippedCount;
  const summary = [
    `${preview.includedCount} track${preview.includedCount === 1 ? "" : "s"} will be written`,
    preview.missingCount > 0 ? `${preview.missingCount} with a missing file` : null,
    left > 0 ? `${left} left out` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="mt-3 flex min-h-0 flex-col">
      <p className="text-ink-subtle text-section font-medium uppercase">{summary}</p>
      {leftOut !== null && <p className="text-ink-muted mt-1 text-body">{leftOut}</p>}
      {preview.entries.length === 0 ? (
        <p className="text-ink-muted mt-2 text-body">This set has no tracks yet.</p>
      ) : (
        <ol aria-label="Crate contents" className="border-border-quiet mt-2 min-h-0 overflow-y-auto rounded border">
          {preview.entries.map((entry) => {
            const status = STATUS[entry.status];
            return (
              <li
                key={`${entry.position}-${entry.trackId}`}
                className="border-border-quiet flex items-center gap-2 border-b px-2 py-1.5 text-body last:border-b-0"
              >
                <span className="text-ink-subtle w-5 shrink-0 text-right font-mono tabular-nums">
                  {entry.position}
                </span>
                <span className={status && status.tone === "neutral" ? "text-ink-muted min-w-0 flex-1 truncate" : "text-ink min-w-0 flex-1 truncate"}>
                  {entry.title} <span className="text-ink-subtle">— {entry.artist}</span>
                </span>
                {status && <Pill tone={status.tone}>{status.label}</Pill>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
