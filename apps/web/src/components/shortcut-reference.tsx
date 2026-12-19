import { Fragment, useEffect, useMemo, useRef } from "react";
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
  currentPlatform,
  modifierNames,
  shortcutGroups,
  type ShortcutInput,
} from "../lib/shortcuts.js";
import { TOOLS, isTypingTarget } from "./canvas-tools.js";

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

/**
 * Opens the reference on `?`.
 *
 * Shift is allowed — it is how `?` is typed on most layouts — but the other
 * modifiers are not, and nothing fires while the DJ is typing into a field or
 * a list's typeahead, by the same test the tool rail uses. Not while the booth
 * is up either: the booth closes on Escape at the window, and a dialog over it
 * would have one Escape close both.
 */
export function useShortcutReferenceKey(open: () => void) {
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== SHORTCUT_REFERENCE_KEY) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (
        isTypingTarget(event.target) ||
        isTypingTarget(document.activeElement)
      )
        return;
      if (document.documentElement.dataset["density"] === "booth") return;
      event.preventDefault();
      openRef.current();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
