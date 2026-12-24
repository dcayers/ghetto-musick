import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  Dialog,
  Header,
  Heading,
  Link,
  Menu,
  MenuItem,
  MenuSection,
  MenuTrigger,
  Modal,
  ModalOverlay,
  Popover,
  ToggleButton,
  ToggleButtonGroup,
} from "react-aria-components";
import {
  CircleUser,
  Clock,
  GraduationCap,
  List,
  LogIn,
  LogOut,
  Pause,
  Play,
  Redo2,
  Share2,
  Undo2,
  Waypoints,
} from "lucide-react";
import { Bpm, CamelotKey, cx } from "./primitives.js";
import { Hint, IconButton, Pill } from "./ui.js";
import { ExportCrateButton } from "./export-crate.js";
import { SetSwitcher } from "./set-switcher.js";
import { getSession, signOut } from "../lib/api.js";
import {
  everythingSaved,
  useCanRedo,
  useCanUndo,
  useRedoLabel,
  useUndoLabel,
  useWorkspace,
  type SaveState,
  type ViewMode,
} from "../state/workspace.js";
import { stepPlan, useHistoryShortcuts } from "../state/history-shortcuts.js";
import { useRegisterCommands } from "../state/commands.js";
import { usePlayback } from "../state/playback.js";
import { useSpotifyAccess } from "../state/use-spotify-access.js";
import { playBlocker, playBlockerFix } from "../lib/playback/plan.js";
import { commandShortcut, currentPlatform, modifierNames } from "../lib/shortcuts.js";

/**
 * Application top navigation.
 *
 * Reads the store directly rather than taking props. The bar renders the set
 * name, the view mode, and the save state — all of which other surfaces also
 * mutate, so routing them through a parent would give us two copies of the
 * same answer and a bar that lags whichever one it did not receive.
 */

const VIEWS: ReadonlyArray<{ id: ViewMode; label: string; icon: typeof Share2 }> = [
  { id: "graph", label: "Graph", icon: Share2 },
  { id: "timeline", label: "Timeline", icon: Clock },
  { id: "list", label: "List", icon: List },
];

/**
 * Save state carries a word, not just a hue — §17 forbids colour-only meaning,
 * and "is that dot amber or green" is exactly the failure mode.
 */
const SAVE_STATE: Record<SaveState, { label: string; tone: "neutral" | "ok" | "warn" }> = {
  saved: { label: "Saved", tone: "ok" },
  saving: { label: "Saving…", tone: "neutral" },
  unsaved: { label: "Unsaved", tone: "warn" },
};

/** The longest that signing out waits for edits that are on their way to the server. */
const SIGN_OUT_WAIT_MS = 10_000;

/** Tutorial mode's page. A path the server answers with the app, as it does for "/". */
const TUTORIAL_PATH = "/tutorial";

const TUTORIAL_COMMANDS = [
  {
    id: "open-tutorials",
    title: "Open tutorials",
    group: "help" as const,
    keywords: ["scratch", "lesson", "learn", "practice", "deck"],
    run: () => window.location.assign(TUTORIAL_PATH),
  },
];

const SIGN_OUT_KEY = "__sign-out__";
const SIGN_IN_KEY = "__sign-in__";

function isViewMode(value: string): value is ViewMode {
  return value === "graph" || value === "timeline" || value === "list";
}

export function TopNav() {
  const activeSet = useWorkspace((state) => state.set);
  const view = useWorkspace((state) => state.view);
  const setView = useWorkspace((state) => state.setView);
  const saveState = useWorkspace((state) => state.saveState);

  const canUndo = useCanUndo();
  const canRedo = useCanRedo();
  const undoLabel = useUndoLabel();
  const redoLabel = useRedoLabel();
  // Bound here because the bar owns the controls the chords stand for, and is
  // mounted exactly once for the life of the workspace.
  useHistoryShortcuts();
  useRegisterCommands("tutorials", TUTORIAL_COMMANDS);
  // Play has to know whether Spotify can be used before it is pressed.
  useSpotifyAccess();

  // The transport lives in its own store (`state/playback.ts`); the bar only
  // starts and pauses it. Everything else — the position, skipping, stop — is
  // on the strip that appears under the bar while something is playing.
  const isPlaying = usePlayback((state) => state.status === "playing");
  const isStopped = usePlayback((state) => state.status === "stopped");
  // Why Play cannot start: an empty set, or one with nothing that can be
  // played — no local file, and no Spotify track Spotify can be told to play. A
  // string or null, so the selector is stable across the transport's ticks.
  const playBlockedBy = usePlayback((state) => playBlocker(state.plan));
  const togglePlayback = usePlayback((state) => state.toggle);
  // A set that only the Spotify connection is stopping stays pressable: the
  // press says what to do, which a disabled button can only tell a screen
  // reader. Anything else that cannot play is disabled.
  const playFixable = usePlayback((state) => playBlockerFix(state.plan) !== null);
  const cannotPlay = isStopped && playBlockedBy !== null && !playFixable;
  const playbackCommands = useMemo(
    () => [
      {
        id: "toggle-playback",
        title: isPlaying ? "Pause playback" : "Play set",
        group: "set" as const,
        keywords: ["play", "pause", "listen", "audio", "transport", "hear"],
        disabledReason: cannotPlay ? `Cannot play: ${playBlockedBy}` : null,
        shortcut: commandShortcut("play", modifierNames(currentPlatform())),
        run: togglePlayback,
      },
    ],
    [isPlaying, cannotPlay, playBlockedBy, togglePlayback],
  );
  useRegisterCommands("playback", playbackCommands);

  const save = SAVE_STATE[saveState];

  /*
   * What the bar drops, and where.
   *
   * All three regions used to hold their content at `shrink-0` inside
   * shrinkable parents, so below roughly 1100px the overflow simply painted
   * under the next opaque sibling: at 390px the wordmark rendered beneath the
   * view switcher and only "Flow" survived. Nothing here is `shrink-0` unless
   * it is small enough to always fit; everything else leaves at a breakpoint
   * where the remaining budget stops covering it, and the set name — the one
   * elastic thing on the bar — truncates.
   *
   *   < 640  set name + save state · switcher glyphs only · undo, redo,
   *          Tutorials, Account — the four controls that do something, and
   *          the last of them holds sign-out, the only way out of the session
   *   ≥ 640  the switcher's words come back
   *   ≥ 768  Play
   *   ≥ 1024 the wordmark — identity costs ~160px, and below the laptop desk
   *          the set name and save state need it more
   *   ≥ 1280 set tempo and key, the divider, Export
   */
  return (
    <header className="border-border-quiet bg-surface flex h-14 shrink-0 items-center gap-3 border-b px-3">
      {/* Left and right both take `flex-1 basis-0` so the view switcher lands
          on the true centre of the bar rather than the centre of whatever is
          left over — otherwise it drifts as the set name grows. */}
      <div className="flex min-w-0 flex-1 basis-0 items-center gap-2">
        <span className="border-border-quiet text-ink mr-1 hidden shrink-0 items-center gap-3 border-r pr-8 text-wordmark font-semibold lg:flex">
          <Waypoints size={20} className="text-accent-text" aria-hidden="true" />
          FlowGraph
        </span>

        <SetSwitcher />

        {/* Announced politely: an autosave flipping to "Unsaved" is worth
            hearing, but not worth interrupting whatever is being read. */}
        <span role="status" aria-live="polite" className="shrink-0">
          <Pill tone={save.tone}>{save.label}</Pill>
        </span>
      </div>

      <ToggleButtonGroup
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[view]}
        onSelectionChange={(keys) => {
          const [next] = keys;
          // `disallowEmptySelection` guarantees one key, but the prop type is a
          // set of Key — narrow it instead of asserting.
          if (typeof next === "string" && isViewMode(next)) setView(next);
        }}
        aria-label="Workspace view"
        className="border-border bg-surface-raised flex shrink-0 items-center gap-0.5 rounded-lg border p-0.5"
      >
        {VIEWS.map(({ id, label, icon: Icon }) => (
          <ToggleButton
            key={id}
            id={id}
            // The word is what names the option below `sm`, where it is not
            // painted: the accessible name is the same string either way, so
            // hiding the glyph's label never changes what the control is
            // called.
            aria-label={label}
            className={({ isSelected }) =>
              cx(
                // Both overrides only bite once the word is gone: `min-h-7`
                // because a bare 14px glyph with `py-1` measures 22px, under
                // the 24px target floor, and the tighter padding because the
                // switcher is the fixed anchor and every pixel it gives back
                // is two the set name can keep. Above `sm` the text sets the
                // height and the padding returns.
                "flex min-h-7 items-center gap-1.5 rounded-md px-2 py-1 text-body transition-colors sm:min-h-0 sm:px-2.5",
                // Every option shows its label, so the label cannot be what
                // distinguishes the active one. The ring can: it is an outline
                // that is either present or absent, which survives greyscale
                // where `bg-accent-muted` (1.27:1 on this surface) does not.
                isSelected
                  ? "bg-accent-muted text-accent-text ring-accent/70 font-semibold ring-1"
                  : "text-ink-muted hover:text-ink font-normal",
              )
            }
          >
            <Icon size={14} aria-hidden="true" />
            <span className="hidden sm:inline">{label}</span>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>

      <div className="flex min-w-0 flex-1 basis-0 items-center justify-end gap-2">
        {/* Set aggregates and the secondary actions drop as the bar narrows.
            At 390px it cannot hold them, and a readout clipped to "KEY" with
            no value reads as broken — §16 says adapt rather than squeeze. All
            of them survive elsewhere: the set's tempo and key are on every
            node and card, Play is in the command palette, and Export is a
            desk-width action for now. */}
        <dl className="hidden items-center gap-3 xl:flex">
          <div className="flex items-center gap-1.5">
            <dt className="text-ink-subtle text-section font-medium uppercase">
              BPM
            </dt>
            {/* Reuses the shared primitives so a BPM reads the same here as on
                a node or a library row. One decimal: the bar is where a DJ
                checks the exact working tempo, and 124 vs 124.4 matters. */}
            <dd>
              <Bpm value={activeSet.targetBpm} decimals={1} />
            </dd>
          </div>
          {/* Omitted entirely when there is no key rather than shown as "Key —":
              an empty readout in the chrome reads as a broken field, whereas an
              absent one reads as "this set has no declared key". */}
          {activeSet.targetKey !== "" && (
            <div className="flex items-center gap-1.5">
              <dt className="text-ink-subtle text-section font-medium uppercase">
                Key
              </dt>
              <dd>
                <CamelotKey value={activeSet.targetKey} />
              </dd>
            </div>
          )}
        </dl>

        {/* Same reasoning as the menu separator, and the same diagnosis the
            zoom cluster reached when it deleted its own tick: at the retoned
            `--color-border` a 20px rule on the bar reads louder than the
            controls it divides. */}
        <span className="bg-border-quiet hidden h-5 w-px shrink-0 xl:block" aria-hidden="true" />

        {/* The 28px cluster is 118px wide and stays at every width: undo, redo,
            the way to the tutorials and sign-out are the four controls here
            that actually do something, and PRODUCT.md §9.9 makes undo a requirement rather than
            a convenience. Undo and redo name their target, because "Undo"
            alone does not say what is about to change. */}
        <div className="flex items-center gap-0.5">
          <IconButton
            icon={Undo2}
            label={canUndo && undoLabel ? `Undo ${undoLabel}` : "Undo — nothing to undo"}
            isDisabled={!canUndo}
            onPress={() => stepPlan("undo")}
          />
          <IconButton
            icon={Redo2}
            label={canRedo && redoLabel ? `Redo ${redoLabel}` : "Redo — nothing to redo"}
            isDisabled={!canRedo}
            onPress={() => stepPlan("redo")}
          />
          {/* A link, not a view: tutorial mode is its own page (see
              main.tsx). It sits in the cluster that stays at every width, so
              the lessons are never more than one press away, and it is in the
              command palette as well. */}
          <Hint label="Tutorials">
            <Link
              href={TUTORIAL_PATH}
              aria-label="Tutorials"
              className="text-ink-muted hover:bg-surface-hover hover:text-ink rounded-control grid size-7 shrink-0 place-items-center transition-colors"
            >
              <GraduationCap size={15} aria-hidden="true" />
            </Link>
          </Hint>
          <AccountMenu />
        </div>

        <ExportCrateButton className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control hidden items-center gap-1.5 border px-2.5 py-1.5 text-body transition-colors xl:flex" />

        <Button
          onPress={togglePlayback}
          isDisabled={cannotPlay}
          // Accessible name keeps the visible word first so voice control
          // ("click Play") still targets it — WCAG 2.5.3. When it cannot
          // start, the name says why, as Publish does.
          aria-label={
            isPlaying
              ? "Pause playback"
              : isStopped && playBlockedBy !== null
                ? `Play — ${playBlockedBy}`
                : "Play set"
          }
          /*
           * The same outline treatment Export uses, not a filled accent.
           *
           * It plays the set's local files now, but it is still neither the
           * selection nor the workspace's primary action, and violet means
           * selection (The One Voice Rule). The store announces what the
           * press did — which set, where a pause landed, what was skipped —
           * because a button that changes only its own glyph gives a
           * screen-reader user nothing to go on.
           */
          className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control hidden items-center gap-1.5 border px-2.5 py-1.5 text-body transition-colors disabled:opacity-50 md:flex"
        >
          {isPlaying ? (
            <Pause size={14} className="fill-current" aria-hidden="true" />
          ) : (
            <Play size={14} className="fill-current" aria-hidden="true" />
          )}
          {isPlaying ? "Pause" : "Play"}
        </Button>
      </div>
    </header>
  );
}

/**
 * Account menu — who is signed in, and the way out.
 *
 * This was a gear labelled Settings, holding one item: Sign out. There are no
 * settings to hold (plan §8.1's integration and Serato settings are not built),
 * so the gear was a claim about the product that the product could not back,
 * and the name sent anyone looking for sign-out to a word that does not mean
 * it. An account glyph says what is actually behind it. When real settings
 * arrive they will need their own surface, not a seat in this menu.
 *
 * It is the only exit from the session, so it keeps its place on the bar at
 * every width while the rest of the right-hand cluster drops away.
 */
function AccountMenu() {
  const announceFailure = useWorkspace((state) => state.announceFailure);
  const [isConfirming, setIsConfirming] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  // Nothing is shown about the account until the server has said who it is:
  // while this loads, or if it fails, the menu holds sign-out alone rather
  // than a placeholder name standing in for one it has not been told.
  const session = useQuery({ queryKey: ["account"], queryFn: getSession });
  const user = session.data;
  const isSignedOut = session.isSuccess && user === null;

  // The palette's Sign out opens this menu's confirmation, and is offered
  // whenever the menu itself offers sign-out.
  useRegisterCommands(
    "account",
    useMemo(
      () =>
        isSignedOut
          ? []
          : [
              {
                id: "sign-out",
                title: "Sign out…",
                group: "account" as const,
                keywords: ["log out", "logout", "session"],
                run: () => setIsConfirming(true),
              },
            ],
      [isSignedOut],
    ),
  );

  const confirmSignOut = async () => {
    setIsBusy(true);
    try {
      // Edits go to the server one after another, and none is taken from
      // somebody who has signed out. Not for ever: with a server that is away
      // the browser asks about them as the page is left.
      await Promise.race([
        everythingSaved(),
        new Promise((resolve) => setTimeout(resolve, SIGN_OUT_WAIT_MS)),
      ]);
      await signOut();
    } catch (cause) {
      // The session is still live, so the dialog has done its job and the
      // failure belongs on the workspace's one status channel, where it stays
      // until it is read. Closing first means the toast is not behind a scrim.
      setIsBusy(false);
      setIsConfirming(false);
      announceFailure(cause instanceof Error ? cause.message : "Could not sign out.");
      return;
    }

    /*
     * A full reload rather than clearing the query cache.
     *
     * The cookie is gone, but the store still holds this account's library,
     * graph and set, and nothing outside the session gate resets it — signing
     * in as someone else would render the previous account's tracks for a
     * frame. Reloading is the only exit that leaves nothing behind, and the
     * gate it lands on is the sign-in form.
     */
    window.location.reload();
  };

  const item =
    "text-ink-muted data-[focused]:bg-surface-raised data-[focused]:text-ink flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-body outline-none";

  return (
    <>
      <MenuTrigger>
        <Button
          aria-label="Account"
          className="text-ink-muted hover:bg-surface-hover hover:text-ink data-[pressed]:bg-surface-hover data-[pressed]:text-ink rounded-control grid size-7 shrink-0 place-items-center transition-colors"
        >
          <CircleUser size={15} aria-hidden="true" />
        </Button>

        <Popover
          placement="bottom end"
          className="border-border bg-surface-overlay max-w-[280px] min-w-[220px] rounded-lg border p-1 shadow-2xl"
        >
          <Menu
            aria-label="Account"
            className="outline-none"
            onAction={(key) => {
              if (key === SIGN_OUT_KEY) setIsConfirming(true);
              // The demo is reachable without an account. Reloading lands on
              // the session gate, which is the sign-in form — and the demo
              // keeps nothing, so there is nothing to lose by leaving it.
              if (key === SIGN_IN_KEY) window.location.reload();
            }}
          >
            {/* A section header rather than a disabled item: it is a fact
                about the menu, not an action, so it is read as the group's
                label and never lands in the arrow-key order. */}
            {user && (
              <MenuSection>
                {/* The two lines are separate spans, and a group label is
                    their text run together — without the hidden words it
                    reads "Ada Lovelaceada@…" as one name. */}
                <Header className="flex flex-col px-2 pt-1.5 pb-2">
                  <span className="sr-only">Signed in as </span>
                  {user.name !== "" && (
                    <span className="text-ink truncate text-body font-medium">
                      {user.name}
                      <span className="sr-only">, </span>
                    </span>
                  )}
                  <span className="text-ink-muted truncate text-body">{user.email}</span>
                </Header>
                <MenuItem id={SIGN_OUT_KEY} textValue="Sign out" className={item}>
                  <LogOut size={13} aria-hidden="true" />
                  {/* The ellipsis is the promise that a confirmation follows —
                      the same promise "New set…" makes in the set menu. */}
                  Sign out…
                </MenuItem>
              </MenuSection>
            )}

            {isSignedOut && (
              <MenuSection>
                <Header className="text-ink-muted px-2 pt-1.5 pb-2 text-body">
                  Not signed in
                </Header>
                <MenuItem id={SIGN_IN_KEY} textValue="Sign in" className={item}>
                  <LogIn size={13} aria-hidden="true" />
                  Sign in…
                </MenuItem>
              </MenuSection>
            )}

            {!user && !isSignedOut && (
              <MenuItem id={SIGN_OUT_KEY} textValue="Sign out" className={item}>
                <LogOut size={13} aria-hidden="true" />
                Sign out…
              </MenuItem>
            )}
          </Menu>
        </Popover>
      </MenuTrigger>

      {/* Above the toast's z-[60] and the booth's z-50, because a modal that
          something else covers is a modal that has not taken the screen. */}
      <ModalOverlay
        isOpen={isConfirming}
        onOpenChange={setIsConfirming}
        isDismissable={!isBusy}
        isKeyboardDismissDisabled={isBusy}
        className="bg-canvas/70 fixed inset-0 z-[70] grid place-items-center p-4 backdrop-blur-[1px]"
      >
        <Modal className="w-full max-w-sm">
          {/* `alertdialog` rather than `dialog`: the body states a consequence
              the reader has to weigh before answering, and the role is what
              makes a screen reader read it on open rather than only the
              title. */}
          <Dialog
            role="alertdialog"
            className="border-border bg-surface-overlay rounded-panel border p-4 shadow-2xl outline-none"
          >
            <Heading slot="title" className="text-ink text-title font-medium">
              Sign out of FlowGraph?
            </Heading>
            <p className="text-ink-muted mt-2 text-body">
              This ends the session on this machine and closes the workspace. Anything
              the bar still shows as Unsaved has not reached the server yet.
            </p>

            <div className="mt-4 flex items-center justify-end gap-2">
              <Button
                onPress={() => setIsConfirming(false)}
                isDisabled={isBusy}
                className="border-border text-ink-muted hover:border-border-strong hover:text-ink rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
              >
                Stay signed in
              </Button>
              {/* Danger is a hover state, never a resting fill: this is a
                  confirmation, not the loudest thing on the screen. */}
              <Button
                onPress={() => void confirmSignOut()}
                isDisabled={isBusy}
                className="border-border text-ink hover:bg-danger/15 hover:border-danger/50 hover:text-danger rounded-control border px-2.5 py-1.5 text-body transition-colors disabled:opacity-40"
              >
                {isBusy ? "Signing out…" : "Sign out"}
              </Button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    </>
  );
}
