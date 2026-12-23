import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Button,
  Dialog,
  Form,
  Header,
  Heading,
  Input,
  Label,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  Separator,
  TextField,
} from "react-aria-components";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Pencil, Plus, Trash2 } from "lucide-react";

import { cx } from "./primitives.js";
import { SWITCH_SET_COMMAND_ID } from "../lib/commands.js";
import type { SetSummary } from "../lib/set-api.js";
import { listSetVersions, setVersionsQueryKey } from "../lib/set-version-api.js";
import { useRegisterCommands } from "../state/commands.js";
import { useWorkspace } from "../state/workspace.js";
import { SET_LIST_KEY, useSetList, type SetChoice } from "../state/use-set-list.js";

/**
 * The set switcher — the set name on the top bar, and the menu behind it.
 *
 * DESIGN.md puts the set name at the left of the top bar, beside the save
 * state, and the bar has always drawn it as a menu trigger; until now the
 * menu held only the open set and a "New set…" that said it was not built.
 * It now lists every set in the workspace with its track count, marks the
 * open one, and opens, creates, renames and deletes sets.
 *
 * Which set is open is the store's (`switchSet`), never this component's, so
 * a command palette can switch sets without going through this menu and the
 * bar still agrees with it.
 *
 * The sets are a single-selection *section* of the menu rather than plain
 * items: the open set is then a `menuitemradio` with `aria-checked`, which is
 * what a screen reader needs to say "this is the one you are in" — the tick is
 * a shape it never reaches.
 */

const NEW_SET_KEY = "__new-set__";
const RENAME_SET_KEY = "__rename-set__";
const DELETE_SET_KEY = "__delete-set__";
const NO_SETS_KEY = "__no-sets__";
const LIST_FAILED_KEY = "__list-failed__";

/** Text longer than this is refused by the API (`createSetSchema`). */
const NAME_MAX = 200;

const ITEM =
  "text-ink-muted data-[focused]:bg-surface-raised data-[focused]:text-ink flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-body outline-none data-[disabled]:cursor-default data-[disabled]:opacity-60";

type NameDialog = "create" | "rename" | null;

function countLabel(count: number): string {
  return count === 1 ? "track" : "tracks";
}

export function SetSwitcher() {
  const source = useWorkspace((state) => state.source);
  const openSet = useWorkspace((state) => state.set);
  const setId = useWorkspace((state) => state.setId);
  const switchingSetId = useWorkspace((state) => state.switchingSetId);
  const switchSet = useWorkspace((state) => state.switchSet);
  const announce = useWorkspace((state) => state.announce);
  const list = useSetList();
  const [dialog, setDialog] = useState<NameDialog>(null);
  // The set a delete was asked for, held as it was when the dialog opened.
  // The store swaps the open set the moment the delete lands, and a dialog
  // reading the open set would rename itself to the next one on its way out.
  const [deleting, setDeleting] = useState<SetChoice | null>(null);
  // Controlled so the palette's "Switch set…" can open the same menu the bar
  // does, rather than a second list of sets that could disagree with it.
  const [menuOpen, setMenuOpen] = useState(false);

  const live = source === "live";
  const { refetch } = list;
  // Counts move with every edit and another window may have added or deleted
  // a set, so the list is read again each time the menu opens — from the bar
  // or from the palette, which opens it without an `onOpenChange`.
  useEffect(() => {
    if (menuOpen && live) void refetch();
  }, [menuOpen, live, refetch]);

  const canRename = live && setId !== null;
  // Not while another set is on its way in: "the open set" is about to mean
  // a different one, and the confirmation would name the one being left.
  const canDelete = canRename && switchingSetId === null;
  const openItemCount = openSet.items.length;
  const askToDelete = useCallback(() => {
    if (setId !== null) setDeleting({ id: setId, name: openSet.name, itemCount: openItemCount });
  }, [setId, openSet.name, openItemCount]);

  // Registered here, beside the menu and dialogs they open. The switch itself
  // stays the store's, so the palette and the bar can never disagree.
  useRegisterCommands(
    "set-switcher",
    useMemo(
      () => [
        {
          id: SWITCH_SET_COMMAND_ID,
          title: "Switch set…",
          group: "set" as const,
          keywords: ["open", "change", "sets"],
          run: () => setMenuOpen(true),
        },
        {
          id: "new-set",
          title: "New set…",
          group: "set" as const,
          keywords: ["create", "add", "sets"],
          disabledReason: live ? null : "Sign in to create sets",
          run: () => setDialog("create"),
        },
        ...(canRename
          ? [
              {
                id: "rename-set",
                title: "Rename set…",
                group: "set" as const,
                keywords: ["name", "title"],
                run: () => setDialog("rename"),
              },
              {
                id: "delete-set",
                title: "Delete set…",
                group: "set" as const,
                keywords: ["remove", "discard", "trash"],
                disabledReason: canDelete ? null : "Wait for the set to finish opening",
                run: askToDelete,
              },
            ]
          : []),
      ],
      [live, canRename, canDelete, askToDelete],
    ),
  );
  const openChoice: SetChoice | null =
    live && setId === null
      ? null
      : { id: openSet.id, name: openSet.name, itemCount: openSet.items.length };
  // Until the list has been read — and in the demo, which has no API — the
  // open set is the whole list. It is never shown empty while one is open.
  const sets: readonly SetChoice[] = (live ? list.sets : undefined) ?? (openChoice ? [openChoice] : []);

  const opening =
    switchingSetId === null
      ? null
      : (sets.find((set) => set.id === switchingSetId)?.name ?? "set");
  const shown = opening === null ? openSet.name : `Opening ${opening}…`;

  return (
    <>
      <MenuTrigger
        isOpen={menuOpen}
        onOpenChange={setMenuOpen}
      >
        <Button
          className="text-ink-muted hover:bg-surface-raised hover:text-ink data-[pressed]:bg-surface-raised flex min-w-0 items-center gap-1 rounded-md px-2 py-1 text-body transition-colors"
          // Starts with the visible words so voice control ("click Warehouse")
          // still reaches it — WCAG 2.5.3.
          aria-label={`${shown} — switch set`}
        >
          <span className="max-w-[180px] truncate">{shown}</span>
          <ChevronDown size={13} className="shrink-0" aria-hidden="true" />
        </Button>

        <Popover
          placement="bottom start"
          className="border-border bg-surface-overlay max-w-[320px] min-w-[240px] rounded-lg border p-1 shadow-2xl"
        >
          <Menu
            aria-label="Sets"
            className="max-h-[min(60vh,420px)] overflow-y-auto outline-none"
            disabledKeys={[NO_SETS_KEY, LIST_FAILED_KEY, ...(canDelete ? [] : [DELETE_SET_KEY])]}
            onAction={(key) => {
              if (key === NEW_SET_KEY) {
                if (live) setDialog("create");
                else announce("The demo has one set, and nothing in it is saved. Sign in to create sets.");
                return;
              }
              if (key === RENAME_SET_KEY) {
                setDialog("rename");
                return;
              }
              if (key === DELETE_SET_KEY) {
                askToDelete();
                return;
              }
              if (typeof key === "string" && live) void switchSet(key);
            }}
          >
            <MenuSection
              selectionMode="single"
              selectedKeys={openChoice ? [openChoice.id] : []}
              // Choosing the open set again must not deselect it: there is
              // always exactly one open set, or none at all.
              disallowEmptySelection={openChoice !== null}
            >
              <Header className="text-ink-subtle text-section px-2 pt-1.5 pb-1 font-medium uppercase">
                Sets
              </Header>
              {sets.map((set) => (
                <MenuItem
                  key={set.id}
                  id={set.id}
                  textValue={set.name}
                  className={({ isSelected }) => cx(ITEM, isSelected && "text-ink font-medium")}
                >
                  {({ isSelected }) => (
                    <>
                      <span className="grid w-3.5 shrink-0 place-items-center" aria-hidden="true">
                        {isSelected && <Check size={13} className="text-accent-text" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{set.name}</span>
                      <span className="text-ink-subtle shrink-0 text-meta">
                        {set.id === switchingSetId ? (
                          "Opening…"
                        ) : (
                          <>
                            <span className="font-mono tabular-nums">{set.itemCount}</span>{" "}
                            {countLabel(set.itemCount)}
                          </>
                        )}
                      </span>
                    </>
                  )}
                </MenuItem>
              ))}
              {sets.length === 0 && (
                <MenuItem id={NO_SETS_KEY} textValue="No sets yet" className={ITEM}>
                  <span className="w-3.5 shrink-0" aria-hidden="true" />
                  No sets yet
                </MenuItem>
              )}
              {live && list.isError && (
                <MenuItem id={LIST_FAILED_KEY} textValue="Could not load the other sets" className={ITEM}>
                  <span className="w-3.5 shrink-0" aria-hidden="true" />
                  Could not load the other sets
                </MenuItem>
              )}
            </MenuSection>

            {/* Quiet: a rule inside a menu separates groups the layout has
                already separated, and identifies no control. */}
            <Separator className="bg-border-quiet my-1 h-px" />

            <MenuSection>
              <MenuItem id={NEW_SET_KEY} textValue="New set" className={ITEM}>
                <Plus size={13} aria-hidden="true" />
                {/* The ellipsis promises a dialog follows. */}
                New set…
              </MenuItem>
              {canRename ? (
                <MenuItem id={RENAME_SET_KEY} textValue="Rename set" className={ITEM}>
                  <Pencil size={13} aria-hidden="true" />
                  Rename set…
                </MenuItem>
              ) : null}
              {/* Last, and after the two that cannot lose anything. Danger is
                  the focused state, never the resting one, as on the sign-out
                  confirmation: the menu is not a warning. */}
              {canRename ? (
                <MenuItem
                  id={DELETE_SET_KEY}
                  textValue="Delete set"
                  className={cx(ITEM, "data-[focused]:text-danger")}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  Delete set…
                </MenuItem>
              ) : null}
            </MenuSection>
          </Menu>
        </Popover>
      </MenuTrigger>

      {dialog !== null && (
        <SetNameDialog
          mode={dialog}
          initialName={dialog === "rename" ? openSet.name : ""}
          onClose={() => setDialog(null)}
        />
      )}
      {deleting !== null && <DeleteSetDialog target={deleting} onClose={() => setDeleting(null)} />}
    </>
  );
}

/** "2 tracks", "1 version": a count with its noun. */
function counted(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/**
 * Confirms deleting a set.
 *
 * The one thing in this menu that loses work, and the server cannot give it
 * back: the versions published from the set go with it. So the dialog names
 * the set, counts what goes, says what stays, and starts with focus on the way
 * out. Nothing is typed to confirm — a set is rebuilt from the graph in
 * minutes, and a second deliberate press is in proportion to that.
 *
 * Closes on failure as well as success, like the naming dialog: the store's
 * standing failure sits beneath this scrim.
 */
function DeleteSetDialog({ target, onClose }: { target: SetChoice; onClose: () => void }) {
  const deleteSet = useWorkspace((state) => state.deleteSet);
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  // How many published versions go with it. The same query the history
  // button reads, so it is usually answered already.
  const versions = useQuery({
    queryKey: setVersionsQueryKey(target.id),
    queryFn: () => listSetVersions(target.id),
  });
  const published = versions.data?.length;

  const confirm = async () => {
    setBusy(true);
    if (await deleteSet(target.id)) {
      // Every surface that lists sets shares this entry, and it still names
      // the set until it is read again. Taken out here so no menu can offer a
      // set that is gone, then read again for the counts.
      queryClient.setQueryData<SetSummary[]>(SET_LIST_KEY, (sets) =>
        sets?.filter((set) => set.id !== target.id),
      );
      queryClient.removeQueries({ queryKey: setVersionsQueryKey(target.id) });
      void queryClient.invalidateQueries({ queryKey: SET_LIST_KEY });
    }
    onClose();
  };

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      // Above the toast's z-[60] and the booth's z-50, like every modal here.
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-sm">
        {/* `alertdialog`: the body is a consequence to weigh, and the role is
            what makes a screen reader read it on open. */}
        <Dialog
          role="alertdialog"
          className="border-border bg-surface-overlay rounded-panel border p-4 shadow-2xl outline-none"
        >
          <Heading slot="title" className="text-ink text-title font-medium break-words">
            Delete {target.name}?
          </Heading>
          <p className="text-ink-muted mt-2 text-body">
            This deletes the running order ({counted(target.itemCount, "track")})
            {published === undefined
              ? " and every version published from it"
              : published === 0
                ? ""
                : ` and the ${counted(published, "version")} published from it`}
            . It cannot be undone.
          </p>
          <p className="text-ink-muted mt-2 text-body">
            Your tracks, the graph and its transitions are not part of the set, and stay as they
            are.
          </p>

          <div className="mt-4 flex items-center justify-end gap-2">
            <Button
              onPress={onClose}
              isDisabled={busy}
              // The safe answer has the focus: Enter on a dialog that just
              // opened must not be the press that deletes.
              autoFocus
              className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
            >
              Keep set
            </Button>
            <Button
              onPress={() => void confirm()}
              isDisabled={busy}
              className="border-border text-ink hover:bg-danger/15 hover:border-danger/50 hover:text-danger rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
            >
              {busy ? "Deleting…" : "Delete set"}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/**
 * Names a new set, or renames the open one.
 *
 * Closes on failure as well as success. The store has already put a standing
 * failure on the status channel, and that channel sits beneath this scrim —
 * keeping the dialog open would hide the one message that says what went
 * wrong (the same call the sign-out confirmation makes).
 */
function SetNameDialog({
  mode,
  initialName,
  onClose,
}: {
  mode: "create" | "rename";
  initialName: string;
  onClose: () => void;
}) {
  const createSet = useWorkspace((state) => state.createSet);
  const renameSet = useWorkspace((state) => state.renameSet);
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);

  const trimmed = name.trim();
  const unchanged = mode === "rename" && trimmed === initialName.trim();
  const canSubmit = trimmed !== "" && !unchanged && !busy;

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    if (mode === "create") await createSet(trimmed);
    else await renameSet(trimmed);
    onClose();
  };

  const create = mode === "create";

  return (
    <ModalOverlay
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      // Above the toast's z-[60] and the booth's z-50, like every modal here.
      className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
    >
      <Modal className="w-full max-w-sm">
        <Dialog className="border-border bg-surface-overlay rounded-panel border p-4 shadow-2xl outline-none">
          <Heading slot="title" className="text-ink text-title font-medium">
            {create ? "New set" : "Rename set"}
          </Heading>
          <p className="text-ink-muted mt-1 text-body">
            {create
              ? "An empty running order, opened as soon as it is created. Every set in this workspace plans over the same graph — only the order is new."
              : "Changes the name everywhere the set appears. Published versions keep the name they were published under."}
          </p>

          <Form onSubmit={(event) => void submit(event)} className="mt-3 flex flex-col gap-4">
            <TextField
              value={name}
              onChange={setName}
              isDisabled={busy}
              isRequired
              maxLength={NAME_MAX}
              // The field is the only thing in the dialog to do; landing
              // anywhere else would cost every keyboard user a Tab.
              autoFocus
              className="flex flex-col gap-1"
            >
              <Label className="text-ink-subtle text-section font-medium uppercase">Set name</Label>
              <Input
                {...(create ? { placeholder: "Saturday, warehouse" } : {})}
                className="border-border bg-surface-raised text-ink placeholder:text-ink-subtle focus:border-accent rounded border px-1.5 py-1 text-body outline-none disabled:opacity-60"
              />
            </TextField>

            <div className="flex items-center justify-end gap-2">
              <Button
                onPress={onClose}
                isDisabled={busy}
                className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
              >
                Cancel
              </Button>
              <Button
                type="submit"
                isDisabled={!canSubmit}
                className="border-border text-ink hover:border-border-strong hover:bg-surface-hover rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
              >
                {create ? (busy ? "Creating…" : "Create set") : busy ? "Renaming…" : "Rename"}
              </Button>
            </div>
          </Form>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
