import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Dialog,
  Heading,
  Modal,
  ModalOverlay,
} from "react-aria-components";
import { X } from "lucide-react";
import {
  SHORTCUT_REFERENCE_KEY,
  commandShortcut,
  currentPlatform,
  modifierNames,
  shortcutGroups,
  type ShortcutInput,
} from "../lib/shortcuts.js";
import { useRegisterCommands } from "../state/commands.js";
import { isTextEntryTarget } from "../state/history-shortcuts.js";
import { useWorkspace } from "../state/workspace.js";
import { TOOLS } from "./canvas-tools.js";

/**
 * Every key and gesture the workspace answers to, behind `?`.
 *
 * The shortcuts were real and invisible: Alt+Arrow reorders the set,
 * double-clicking a library row places the track, C then Enter draws a
 * transition without a pointer — and the only way to learn any of them was to
 * read the source. This is the one place they are all written down, opened by
 * the key that conventionally opens exactly this, or by the keyboard button
 * in the canvas's framing cluster.
 *
 * A modal rather than a popover: it is read, not worked beside, and a modal is
 * what returns focus to whatever opened it when it closes.
 */
export function ShortcutReference({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}) {
  const groups = useMemo(
    () => shortcutGroups(TOOLS, modifierNames(currentPlatform())),
    [],
  );

  return (
    // Above the toast's z-[60], like the app's other modal, so nothing covers
    // a dialog that has taken the screen.
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      isDismissable
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4"
    >
      <Modal className="flex max-h-full w-full max-w-3xl">
        <Dialog
          aria-labelledby="shortcut-reference-title"
          className="border-border bg-surface-overlay rounded-panel flex max-h-full w-full flex-col border shadow-2xl outline-none"
        >
          <header className="border-border-quiet flex h-10 shrink-0 items-center justify-between border-b pr-1.5 pl-3">
            <Heading
              id="shortcut-reference-title"
              slot="title"
              className="text-ink text-title font-medium"
            >
              Keys and gestures
            </Heading>
            <Button
              slot="close"
              aria-label="Close"
              className="text-ink-muted hover:bg-surface-hover hover:text-ink rounded-control grid size-7 place-items-center transition-colors"
            >
              <X size={15} aria-hidden="true" />
            </Button>
          </header>

          {/* The dialog owns its overflow, so a short display scrolls the list
              and never the document. */}
          <div className="min-h-0 overflow-y-auto p-3">
            <div className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {groups.map((group) => (
                <section
                  key={group.id}
                  aria-labelledby={`shortcuts-${group.id}`}
                >
                  <h3
                    id={`shortcuts-${group.id}`}
                    className="text-ink-subtle mb-1.5 text-section font-medium uppercase"
                  >
                    {group.title}
                  </h3>
                  <dl className="flex flex-col gap-1">
                    {group.shortcuts.map((shortcut) => (
                      <div
                        key={`${group.id}-${shortcut.action}`}
                        className="flex items-baseline justify-between gap-3"
                      >
                        <dt className="text-ink-muted text-label">
                          {shortcut.action}
                        </dt>
                        <dd className="text-ink flex shrink-0 flex-wrap items-baseline justify-end gap-1 text-right text-label">
                          <ShortcutInputs inputs={shortcut.inputs} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * Alternatives joined by "or"; a chord followed by a gesture ("⌘ click", "C
 * then Enter…") is one input sequence and joins with a space.
 *
 * Shared with the command palette, so a key reads the same in both places.
 */
export function ShortcutInputs({
  inputs,
}: {
  inputs: readonly ShortcutInput[];
}) {
  return inputs.map((input, index) => {
    const previous = index > 0 ? inputs[index - 1] : undefined;
    // A gesture that follows a chord completes it rather than replacing it.
    const continues = previous?.kind === "chord" && input.kind === "gesture";
    return (
      <Fragment key={index}>
        {index > 0 && !continues && <span className="text-ink-subtle">or</span>}
        {input.kind === "chord" ? (
          <span className="flex items-baseline gap-0.5">
            {input.keys.map((key) => (
              <kbd
                key={key}
                className="border-border bg-surface-raised text-ink rounded-control min-w-5 border px-1 text-center font-mono text-meta"
              >
                {key}
              </kbd>
            ))}
          </span>
        ) : (
          <span className="text-ink-muted">{input.text}</span>
        )}
      </Fragment>
    );
  });
}

type Showing = Pick<ReturnType<typeof useWorkspace.getState>, "view" | "boothOpen">;

/**
 * Whether the shell answers `?`, and not the graph canvas.
 *
 * The canvas has a reference of its own, behind the keyboard button beside it,
 * and is there for as long as its view is. Under the booth it is out of reach.
 */
export const isReferenceShells = ({ view, boothOpen }: Showing): boolean =>
  boothOpen || view !== "graph";

/**
 * The reference for every view that has no button for it: the Timeline, the
 * List and the booth. One of these is mounted, by the shell.
 */
export function ShortcutReferenceHost() {
  const [isOpen, setIsOpen] = useState(false);
  const open = useCallback(() => setIsOpen(true), []);
  useShortcutReferenceKey(open, isReferenceShells);

  // The canvas registers the same command for as long as it is mounted.
  const hasCanvas = useWorkspace(({ view }) => view === "graph");
  const commands = useMemo(
    () =>
      hasCanvas
        ? []
        : [
            {
              id: "shortcut-reference",
              title: "Show keys and gestures",
              group: "help" as const,
              keywords: ["shortcuts", "keyboard", "help", "reference"],
              shortcut: commandShortcut(
                "shortcut-reference",
                modifierNames(currentPlatform()),
              ),
              run: open,
            },
          ],
    [hasCanvas, open],
  );
  useRegisterCommands("shortcut-reference", commands);

  return <ShortcutReference isOpen={isOpen} onOpenChange={setIsOpen} />;
}

const isReferenceCanvas = (showing: Showing): boolean => !isReferenceShells(showing);

/**
 * Opens the reference on `?`, wherever the focus is.
 *
 * Shift is allowed — it is how `?` is typed on most layouts — but the other
 * modifiers are not, and nothing fires while the DJ is typing into a field or
 * has a menu or a dialog open. A row of a list is not a field: it is where the
 * focus mostly is in the List view.
 *
 * Two of these can be mounted, the canvas's and the shell's, and `isOurs` is
 * which of them answers.
 */
export function useShortcutReferenceKey(
  open: () => void,
  isOurs: (showing: Showing) => boolean = isReferenceCanvas,
) {
  const latest = useRef({ open, isOurs });
  useEffect(() => {
    latest.current = { open, isOurs };
  }, [open, isOurs]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== SHORTCUT_REFERENCE_KEY || event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        isTextEntryTarget(event.target) ||
        isTextEntryTarget(document.activeElement)
      )
        return;
      if (!latest.current.isOurs(useWorkspace.getState())) return;
      event.preventDefault();
      latest.current.open();
    }
    // Capture, because React Aria stops every key on a control that listens
    // for one, and the clips on the timeline do.
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, []);
}
