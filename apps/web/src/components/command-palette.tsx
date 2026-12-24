import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Autocomplete,
  Dialog,
  Header,
  Input,
  Menu,
  MenuItem,
  MenuSection,
  Modal,
  ModalOverlay,
  SearchField,
} from "react-aria-components";
import { Search } from "lucide-react";

import { matchCommands } from "../lib/command-match.js";
import type { Command } from "../lib/commands.js";
import {
  commandShortcut,
  currentPlatform,
  isCommandPaletteChord,
  modifierNames,
} from "../lib/shortcuts.js";
import { useRegisterCommands, useRegisteredCommands } from "../state/commands.js";
import { stepPlan } from "../state/history-shortcuts.js";
import {
  useCanRedo,
  useCanUndo,
  useRedoLabel,
  useUndoLabel,
  useWorkspace,
} from "../state/workspace.js";
import { cx } from "./primitives.js";
import { useLibraryCommands } from "./library/library-commands.js";
import { useSetPublishCommands } from "./set-versions.js";
import { ShortcutInputs } from "./shortcut-reference.js";
import { useTransitionCommands } from "./inspector/transition-commands.js";

/**
 * ⌘K / Ctrl+K: every action the workspace can take right now, by name.
 *
 * The palette lists what other components register (`state/commands.ts`) and
 * performs nothing itself, so it cannot offer an action the workspace has not
 * got. The exceptions — undo and redo, the library's commands, Publish — are
 * registered here because no one surface that owns them is always mounted.
 *
 * A modal dialog holding React Aria's Autocomplete: the search field keeps
 * focus while the arrow keys move a virtual highlight through the menu, which
 * is the combobox pattern screen readers expect for exactly this. A command
 * runs after the palette has closed and handed focus back, so a command that
 * moves focus — into the library's search, onto a track — is not overruled by
 * the dialog restoring it to wherever the DJ was before.
 */
export function CommandPalette() {
  const [isOpen, setOpen] = useState(false);
  const pending = useRef<Command | null>(null);

  useHistoryCommands();
  // The library's commands live here too: unlike the canvas, the library is
  // not always mounted, and every layout can bring it forward on request.
  useLibraryCommands();
  // And Publish: its button lives in the timeline panel, which a collapsed
  // panel, the Timeline/List views and the phone's tabs all take away.
  useSetPublishCommands();
  // And the selected transition's: it stays selected across all three views.
  useTransitionCommands();
  useCommandPaletteKey(() => setOpen((open) => !open));

  useEffect(() => {
    if (isOpen || pending.current === null) return;
    // A frame later, so React Aria's focus restoration (scheduled when the
    // dialog unmounted) lands first and the command's own focus move wins.
    // `pending` is cleared inside the frame, not before it: StrictMode runs
    // this effect twice, and the first run's frame is cancelled.
    const frame = requestAnimationFrame(() => {
      const command = pending.current;
      pending.current = null;
      command?.run();
    });
    return () => cancelAnimationFrame(frame);
  }, [isOpen]);

  return (
    // Above the toast's z-[60], like the app's other modals. Top-aligned rather
    // than centred: the list grows and shrinks as the DJ types, and a centred
    // box would move its own search field under the cursor.
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={setOpen}
      isDismissable
      className="bg-canvas/70 fixed inset-0 z-[70] flex items-start justify-center p-4 pt-[12vh]"
    >
      <Modal className="flex max-h-[min(32rem,76vh)] w-full max-w-xl">
        <Dialog
          aria-label="Command palette"
          data-command-palette=""
          className="border-border bg-surface-overlay rounded-panel flex max-h-full w-full flex-col border shadow-2xl outline-none"
        >
          <PaletteBody
            onRun={(command) => {
              pending.current = command;
              setOpen(false);
            }}
          />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * The search and the list. Mounted only while the palette is open, so every
 * opening starts from an empty query.
 */
function PaletteBody({ onRun }: { onRun: (command: Command) => void }) {
  const commands = useRegisteredCommands();
  const [query, setQuery] = useState("");
  const sections = useMemo(() => matchCommands(query, commands), [query, commands]);

  const byId = useMemo(() => new Map(commands.map((command) => [command.id, command])), [commands]);
  const disabledKeys = useMemo(
    () => commands.filter((command) => command.disabledReason).map((command) => command.id),
    [commands],
  );

  return (
    <Autocomplete inputValue={query} onInputChange={setQuery}>
      <div className="border-border-quiet shrink-0 border-b p-2">
        <SearchField aria-label="Search commands and tracks" autoFocus className="relative">
          <Search
            size={14}
            aria-hidden="true"
            className="text-ink-subtle pointer-events-none absolute top-1/2 left-2 -translate-y-1/2"
          />
          {/* The field's border is its focus indicator, as DESIGN.md asks of
              every input; theme.css keeps the global keyboard ring off text
              fields. The field always has focus while the palette is open. */}
          <Input
            placeholder="Type a command or a track…"
            className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent rounded-control w-full border py-1.5 pr-2 pl-7 text-body outline-none [&::-webkit-search-cancel-button]:hidden"
          />
        </SearchField>
      </div>

      <Menu
        aria-label="Commands"
        className="min-h-0 overflow-y-auto p-1 outline-none"
        disabledKeys={disabledKeys}
        onAction={(key) => {
          const command = byId.get(String(key));
          if (command && !command.disabledReason) onRun(command);
        }}
        renderEmptyState={() => (
          <p className="text-ink-muted px-2 py-3 text-body">
            Nothing matches “{query.trim()}”. The palette lists what the workspace can do right now,
            and the tracks in its library.
          </p>
        )}
      >
        {sections.map((section) => (
          <MenuSection key={section.group.id} id={section.group.id} className="mb-1 last:mb-0">
            <Header className="text-ink-subtle px-2 pt-1.5 pb-1 text-section font-medium uppercase">
              {section.group.title}
            </Header>
            {section.matches.map(({ command, highlights }) => (
              <MenuItem
                key={command.id}
                id={command.id}
                textValue={command.title}
                // A track's row reads "Title Artist"; out of its section a
                // screen reader needs the verb, so those carry a full name.
                {...(command.label !== undefined ? { "aria-label": command.label } : {})}
                className="text-ink-muted data-[focused]:bg-surface-raised data-[focused]:text-ink rounded-control flex cursor-pointer items-baseline gap-2 px-2 py-1.5 text-body outline-none data-[disabled]:cursor-default"
              >
                <span
                  className={cx(
                    "flex min-w-0 flex-1 items-baseline gap-2",
                    command.disabledReason && "opacity-40",
                  )}
                >
                  <span className="shrink-0">
                    <Highlighted text={command.title} indices={highlights} />
                  </span>
                  {command.detail !== undefined && (
                    <span className="text-ink-subtle min-w-0 truncate text-label">
                      {command.detail}
                    </span>
                  )}
                </span>
                {/* The reason is information, not a control, so it is not
                    dimmed with the command it explains. */}
                {command.disabledReason && (
                  <span className="text-ink-subtle shrink-0 text-label">
                    {command.disabledReason}
                  </span>
                )}
                {command.shortcut && (
                  <span
                    className={cx(
                      "flex shrink-0 items-baseline gap-1",
                      command.disabledReason && "opacity-40",
                    )}
                  >
                    <ShortcutInputs inputs={command.shortcut} />
                  </span>
                )}
              </MenuItem>
            ))}
          </MenuSection>
        ))}
      </Menu>
    </Autocomplete>
  );
}

/**
 * The title with its matched letters in a heavier weight.
 *
 * Weight, not the accent: violet means selection, and the matched letters are
 * not selected. Weight also survives the focused row's change of ink.
 */
function Highlighted({ text, indices }: { text: string; indices: readonly number[] }) {
  if (indices.length === 0) return text;
  const marked = new Set(indices);
  const runs: ReactNode[] = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i < text.length && marked.has(i) === marked.has(start)) continue;
    const run = text.slice(start, i);
    runs.push(
      marked.has(start) ? (
        <span key={start} className="text-ink font-semibold">
          {run}
        </span>
      ) : (
        run
      ),
    );
    start = i;
  }
  return runs;
}

/**
 * Opens and closes the palette on ⌘K (Ctrl+K off Apple platforms).
 *
 * **It fires from inside text fields.** That is the convention for an
 * app-level palette — Slack, Linear, GitHub and VS Code all open theirs from
 * a focused input — and the chord types nothing, so unlike `?` or a tool
 * letter there is no keystroke for the field to lose. The one text-editing
 * meaning K does have, Ctrl+K's delete-to-end-of-line on a Mac, is left alone
 * by matching only ⌘ there (`isCommandPaletteChord`). Taking it from fields
 * also matters here specifically: the library search is where a DJ's hands
 * are when they think of the next thing to do.
 *
 * It does not fire over another dialog or open menu — one modal at a time, and
 * Escape should never have two things to close — nor in the booth, for the
 * reason `?` and the history chords stand down there. Listened for in the
 * capture phase, because React Aria's fields stop the keydowns they handle
 * from bubbling, and ⌘K pressed in the palette's own field must close it.
 */
function useCommandPaletteKey(toggle: () => void) {
  const toggleRef = useRef(toggle);
  useEffect(() => {
    toggleRef.current = toggle;
  }, [toggle]);

  useEffect(() => {
    const platform = currentPlatform();
    function handleKeyDown(event: KeyboardEvent) {
      if (!isCommandPaletteChord(event, platform)) return;
      if (useWorkspace.getState().boothOpen) return;
      if (anotherOverlayIsOpen()) return;
      event.preventDefault();
      toggleRef.current();
    }
    window.addEventListener("keydown", handleKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true });
  }, []);
}

/** True while a dialog or menu other than the palette is showing. */
function anotherOverlayIsOpen(): boolean {
  for (const element of document.querySelectorAll(
    '[role="dialog"], [role="alertdialog"], [role="menu"]',
  )) {
    if (element.closest("[data-command-palette]") === null) return true;
  }
  return false;
}

/**
 * Undo and redo, named the way the top bar's buttons name them.
 *
 * Registered here rather than by the bar: they act on the store, which every
 * surface shares, and the palette is the one thing that is always mounted
 * beside it. The chords come from the shortcut reference's own entries.
 */
function useHistoryCommands() {
  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  const undoLabel = useUndoLabel();
  const redoLabel = useRedoLabel();

  const commands = useMemo((): Command[] => {
    const names = modifierNames(currentPlatform());
    return [
      {
        id: "undo",
        title: "Undo",
        group: "edit",
        ...(canUndo && undoLabel ? { detail: undoLabel } : {}),
        disabledReason: canUndo ? null : "Nothing to undo",
        shortcut: commandShortcut("undo", names),
        run: () => stepPlan("undo"),
      },
      {
        id: "redo",
        title: "Redo",
        group: "edit",
        ...(canRedo && redoLabel ? { detail: redoLabel } : {}),
        disabledReason: canRedo ? null : "Nothing to redo",
        shortcut: commandShortcut("redo", names),
        run: () => stepPlan("redo"),
      },
    ];
  }, [canUndo, canRedo, undoLabel, redoLabel]);

  useRegisterCommands("history", commands);
}
